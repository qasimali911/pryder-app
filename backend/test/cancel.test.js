'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
const DOC = 'data:image/png;base64,aGVsbG8=';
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

async function signup(role, extra = {}) {
  n += 1;
  const cnic = String(4240000000000 + n);
  const r = await api('POST', '/api/auth/register', { role, cnicNumber: cnic, name: `${role} ${n}`, phone: `0344${String(4000000 + n)}`, email: `x${n}-${Math.random().toString(36).slice(2)}@example.test`, password: 'secret1', gender: 'male', ...extra });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id, cnic };
}
async function onlineDriver() {
  const d = await signup('driver', { vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'T', licenseNumber: 'LIC12345' });
  await api('POST', '/api/driver/documents', { cnicNumber: d.cnic, documents: { cnicFront: DOC, cnicBack: DOC, license: DOC, vehicleRegistration: DOC } }, d.token);
  await api('POST', `/api/admin/drivers/${d.id}/verification`, { status: 'approved' }, adminToken);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, d.token)).status, 200);
  return d;
}

test('a driver cancelling twice (double tap / retry) never sees an error', async () => {
  const rider = await signup('rider');
  const driver = await onlineDriver();
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider.token)).body;
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token)).status, 200);

  const first = await api('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
  assert.equal(first.status, 200);
  assert.equal(first.body.status, 'requested');
  const again = await api('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
  assert.equal(again.status, 200, 'second cancel is accepted, not a 404');
  assert.equal(again.body.alreadyCancelled, true);

  // the driver is free, and the ride is back with the rider and hidden from this driver
  assert.equal((await api('GET', '/api/rides/active', undefined, driver.token)).body.ride, null);
  assert.equal((await api('GET', '/api/driver/requests', undefined, driver.token)).body.requests.length, 0);
  assert.equal((await api('GET', '/api/rides/active', undefined, rider.token)).body.ride.status, 'requested');
});

test('a driver who never had the ride still cannot cancel it', async () => {
  const rider = await signup('rider');
  const driver = await onlineDriver();
  const stranger = await onlineDriver();
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider.token)).body;
  await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token);
  assert.equal((await api('POST', `/api/rides/${ride.id}/cancel`, {}, stranger.token)).status, 404);
  assert.equal((await api('GET', '/api/rides/active', undefined, rider.token)).body.ride.status, 'accepted');
});

test('driver can cancel after arriving at pickup and the rider is re-queued', async () => {
  const rider = await signup('rider');
  const driver = await onlineDriver();
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider.token)).body;
  await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token);
  await api('POST', `/api/rides/${ride.id}/arrived`, {}, driver.token);
  const c = await api('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
  assert.equal(c.status, 200);
  assert.equal(c.body.status, 'requested');
  assert.ok(!(await api('GET', '/api/rides/active', undefined, rider.token)).body.ride.driver);
});
