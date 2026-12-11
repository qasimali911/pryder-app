'use strict';
// Each test file runs in its own process, so a small limit here keeps the test fast.
process.env.COMMISSION_DEBT_LIMIT = '40';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
const TEST_DOC = 'data:image/png;base64,aGVsbG8=';
const PROOF = 'data:image/png;base64,aGVsbG8=';
const PDF_PROOF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
const LIMIT = 40;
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
  const cnic = String(4220200000000 + n);
  const r = await api('POST', '/api/auth/register', {
    role, cnicNumber: cnic, name: `${role} ${n}`, phone: `0311${String(2000000 + n)}`, email: `c${n}-${Math.random().toString(36).slice(2)}@example.test`,
    password: 'secret1', gender: 'male', ...extra,
  });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id, cnic };
}

async function newDriver() {
  const d = await signup('driver', { vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Test', licenseNumber: 'LIC12345' });
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  assert.equal((await api('POST', '/api/driver/documents', { cnicNumber: d.cnic, documents }, d.token)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${d.id}/verification`, { status: 'approved' }, adminToken)).status, 200);
  return d;
}

/** Runs one full ride; returns the complete-response and the fare. */
async function ride(rider, driver, paymentMethod = 'cash') {
  const created = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, paymentMethod }, rider.token);
  assert.equal(created.status, 201);
  const { id, pin, fare } = created.body.ride;
  const accepted = await api('POST', `/api/rides/${id}/accept`, {}, driver.token);
  if (accepted.status !== 200) return { accepted };
  await api('POST', `/api/rides/${id}/arrived`, {}, driver.token);
  const start = await api('POST', `/api/rides/${id}/start`, { pin: pin ?? (await api('GET', `/api/rides/active`, undefined, rider.token)).body.ride.pin }, driver.token);
  assert.equal(start.status, 200);
  const done = await api('POST', `/api/rides/${id}/complete`, {}, driver.token);
  assert.equal(done.status, 200);
  return { accepted, done, fare, id };
}

const fivePct = (fare) => fare - Math.round(fare * 0.95);

test('cash rides add 5% to what the driver owes; wallet rides do not', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);

  assert.equal((await api('GET', '/api/me', undefined, driver.token)).body.user.commission.owed, 0);

  const wallet = await ride(rider, driver, 'jazzcash');
  assert.equal(wallet.done.body.commission.owed, 0, 'wallet ride must not create a debt');

  const cash = await ride(rider, driver, 'cash');
  assert.equal(cash.done.body.commission.owed, fivePct(cash.fare));
  const me = (await api('GET', '/api/me', undefined, driver.token)).body.user;
  assert.equal(me.commission.owed, fivePct(cash.fare));
  assert.equal(me.commission.limit, LIMIT);
  assert.equal((await api('GET', '/api/driver/earnings', undefined, driver.token)).body.commission.owed, fivePct(cash.fare));

  // confirming the cash receipt later must not double count
  await api('POST', `/api/rides/${cash.id}/cash-payment`, {}, driver.token);
  assert.equal((await api('GET', '/api/driver/commission', undefined, driver.token)).body.owed, fivePct(cash.fare));
});

test('at the limit the driver is forced offline, cannot go online or accept, until paid', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);

  let owed = 0, guard = 0;
  while (owed < LIMIT && guard++ < 50) {
    const r = await ride(rider, driver);
    owed = r.done.body.commission.owed;
    if (owed < LIMIT) assert.equal((await api('GET', '/api/me', undefined, driver.token)).body.user.online, true, 'still online below the limit');
  }
  assert.ok(owed >= LIMIT);

  const me = (await api('GET', '/api/me', undefined, driver.token)).body.user;
  assert.equal(me.online, false, 'taken offline when the limit is reached');
  assert.equal(me.commission.blocked, true);

  const goOnline = await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);
  assert.equal(goOnline.status, 402);
  assert.match(goOnline.body.error, /owe PRYDER/);

  // driver submits a wallet payment for the full amount; still blocked until the admin verifies it
  const pay = await api('POST', '/api/driver/commission/payment', { method: 'easypaisa', amount: owed, reference: 'TXN123456', proof: PDF_PROOF }, driver.token);
  assert.equal(pay.status, 200);
  assert.equal(pay.body.commission.pendingReview, owed);
  assert.equal((await api('POST', '/api/driver/status', { online: true }, driver.token)).status, 402);

  // same reference cannot be reused; cannot pay more than owed
  assert.equal((await api('POST', '/api/driver/commission/payment', { method: 'easypaisa', amount: 1, reference: 'TXN123456', proof: PROOF }, driver.token)).status, 400);

  // proof is mandatory, must be an image or PDF, and is never exposed by path
  assert.equal((await api('POST', '/api/driver/commission/payment', { method: 'easypaisa', amount: 1, reference: 'NOPROOF01' }, driver.token)).status, 400);
  assert.equal((await api('POST', '/api/driver/commission/payment', { method: 'easypaisa', amount: 1, reference: 'BADPROOF1', proof: 'data:text/html;base64,aGVsbG8=' }, driver.token)).status, 400);

  const list = (await api('GET', '/api/admin/commission', undefined, adminToken)).body;
  const row = list.drivers.find((d) => d.id === driver.id);
  assert.equal(row.owed, owed);
  assert.equal(row.pending.length, 1);

  assert.equal(row.pending[0].hasProof, true);
  assert.equal(row.pending[0].proof, undefined);
  const proofRes = await api('GET', `/api/admin/drivers/${driver.id}/commission-payments/${row.pending[0].id}/proof`, undefined, adminToken);
  assert.equal(proofRes.status, 200);
  assert.equal(proofRes.body.mimeType, 'application/pdf');
  assert.match(proofRes.body.dataUrl, /^data:application\/pdf;base64,/);
  assert.equal((await api('GET', `/api/admin/drivers/${driver.id}/commission-payments/${row.pending[0].id}/proof`, undefined, driver.token)).status, 403);

  assert.equal((await api('POST', `/api/admin/drivers/${driver.id}/commission-payments/${row.pending[0].id}`, { status: 'confirmed' }, adminToken)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${driver.id}/commission-payments/${row.pending[0].id}`, { status: 'confirmed' }, adminToken)).status, 409, 'cannot confirm twice');

  const after = (await api('GET', '/api/me', undefined, driver.token)).body.user;
  assert.equal(after.commission.owed, 0);
  assert.equal(after.commission.blocked, false);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token)).status, 200);
});

test('rejected payment leaves the balance; admin can record a partial manual payment', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);
  const r = await ride(rider, driver);
  const owed = r.done.body.commission.owed;
  assert.ok(owed > 1);

  await api('POST', '/api/driver/commission/payment', { method: 'jazzcash', amount: owed, reference: 'REJ-000001', proof: PROOF }, driver.token);
  const pid = (await api('GET', '/api/driver/commission', undefined, driver.token)).body.payments[0].id;
  assert.equal((await api('POST', `/api/admin/drivers/${driver.id}/commission-payments/${pid}`, { status: 'rejected' }, adminToken)).status, 200);
  assert.equal((await api('GET', '/api/driver/commission', undefined, driver.token)).body.owed, owed);

  const settle = await api('POST', `/api/admin/drivers/${driver.id}/commission-settle`, { amount: 1, note: 'cash at office' }, adminToken);
  assert.equal(settle.status, 200);
  assert.equal(settle.body.commission.owed, owed - 1);

  // validation and role guard
  assert.equal((await api('POST', '/api/driver/commission/payment', { method: 'jazzcash', amount: owed + 5, reference: 'TOO-MUCH-1', proof: PROOF }, driver.token)).status, 400);
  assert.equal((await api('POST', '/api/driver/commission/payment', { method: 'cash', amount: 1, reference: 'ABCDEF12', proof: PROOF }, driver.token)).status, 400);
  assert.equal((await api('GET', '/api/driver/commission', undefined, rider.token)).status, 403);
});
