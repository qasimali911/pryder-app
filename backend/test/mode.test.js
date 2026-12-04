'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
const TEST_DOC = 'data:image/png;base64,aGVsbG8=';
let server, base, adminToken, n = 0;

test.before(async () => {
  server = http.createServer(createApp(new Store(':memory:'), { geo: createOfflineGeo(), adminUsername: 'testadmin', adminPassword: 'a-very-long-test-password' }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await api('POST', '/api/admin/login', { username: 'testadmin', password: 'a-very-long-test-password' })).body.token;
});
test.after(() => server.close());

async function api(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}

async function signupRider() {
  n += 1;
  const cnic = String(4230300000000 + n);
  const r = await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: cnic, name: `Rider ${n}`, phone: `0322${String(3000000 + n)}`, email: `m${n}-${Math.random().toString(36).slice(2)}@example.test`, password: 'secret1', gender: 'male' });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id, cnic };
}
const VEHICLE = { vehicleType: 'bike', vehicleNumber: 'lea-1234', vehicleModel: 'Honda CD 70', licenseNumber: 'LIC-99887' };

test('a rider can add a vehicle, switch to driver mode, finish KYC, and switch back', async () => {
  const u = await signupRider();
  const me = (await api('GET', '/api/me', undefined, u.token)).body.user;
  assert.equal(me.role, 'rider');
  assert.equal(me.hasDriverProfile, false);

  // cannot become a driver without vehicle details; driver routes stay closed in rider mode
  assert.equal((await api('POST', '/api/me/mode', { mode: 'driver' }, u.token)).status, 409);
  assert.equal((await api('GET', '/api/driver/earnings', undefined, u.token)).status, 403);

  assert.equal((await api('POST', '/api/me/driver-profile', { ...VEHICLE, vehicleType: 'plane' }, u.token)).status, 400);
  const saved = await api('POST', '/api/me/driver-profile', VEHICLE, u.token);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.user.role, 'rider', 'saving details does not switch mode by itself');
  assert.equal(saved.body.user.hasDriverProfile, true);

  const sw = await api('POST', '/api/me/mode', { mode: 'driver' }, u.token);
  assert.equal(sw.status, 200);
  assert.equal(sw.body.user.role, 'driver');
  assert.equal(sw.body.user.vehicleNumber, 'LEA-1234');
  assert.equal(sw.body.user.verificationStatus, 'pending');
  assert.equal((await api('GET', '/api/driver/earnings', undefined, u.token)).status, 200);

  // same KYC rules as any driver: cannot go online before documents and approval
  assert.equal((await api('POST', '/api/driver/status', { online: true }, u.token)).status, 403);
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  assert.equal((await api('POST', '/api/driver/documents', { cnicNumber: u.cnic, documents }, u.token)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${u.id}/verification`, { status: 'approved' }, adminToken)).status, 200);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, u.token)).status, 200);

  // approved vehicle details can no longer be rewritten by the user
  assert.equal((await api('POST', '/api/me/driver-profile', { ...VEHICLE, vehicleType: 'car' }, u.token)).status, 409);

  // back to rider: goes offline, rider routes work, driver routes close
  const back = await api('POST', '/api/me/mode', { mode: 'rider' }, u.token);
  assert.equal(back.status, 200);
  assert.equal(back.body.user.role, 'rider');
  assert.equal(back.body.user.hasDriverProfile, true);
  assert.equal(back.body.user.driverVerificationStatus, 'approved');
  assert.equal((await api('GET', '/api/driver/earnings', undefined, u.token)).status, 403);
  assert.equal((await api('GET', '/api/drivers/nearby?lat=24.85&lng=67.02', undefined, u.token)).body.drivers.length, 0, 'no longer shown as an online driver');

  // verification survives: switching to driver again needs no new KYC
  const again = await api('POST', '/api/me/mode', { mode: 'driver' }, u.token);
  assert.equal(again.body.user.verificationStatus, 'approved');
});

test('mode switch is blocked during active rides in either mode', async () => {
  const dual = await signupRider();
  await api('POST', '/api/me/driver-profile', { ...VEHICLE, vehicleType: 'car' }, dual.token);
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };

  // active ride as a rider blocks driver mode
  const ride = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, dual.token);
  assert.equal(ride.status, 201);
  assert.equal((await api('POST', '/api/me/mode', { mode: 'driver' }, dual.token)).status, 409);
  assert.equal((await api('POST', `/api/rides/${ride.body.ride.id}/cancel`, {}, dual.token)).status, 200);

  // active ride as a driver blocks rider mode
  assert.equal((await api('POST', '/api/me/mode', { mode: 'driver' }, dual.token)).status, 200);
  await api('POST', '/api/driver/documents', { cnicNumber: dual.cnic, documents }, dual.token);
  await api('POST', `/api/admin/drivers/${dual.id}/verification`, { status: 'approved' }, adminToken);
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, dual.token);
  const rider = await signupRider();
  const r = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider.token);
  assert.equal((await api('POST', `/api/rides/${r.body.ride.id}/accept`, {}, dual.token)).status, 200);
  const blocked = await api('POST', '/api/me/mode', { mode: 'rider' }, dual.token);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /Finish your current ride/);
});

test('invalid modes and admin accounts are rejected', async () => {
  const u = await signupRider();
  assert.equal((await api('POST', '/api/me/mode', { mode: 'admin' }, u.token)).status, 400);
  assert.equal((await api('POST', '/api/me/mode', { mode: 'driver' })).status, 401);
});
