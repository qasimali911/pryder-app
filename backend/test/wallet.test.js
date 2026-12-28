'use strict';
// Small debt limit so commission blocking is reachable in a few rides.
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
    role, gender: 'male', cnicNumber: cnic, name: `${role} ${n}`, phone: `0312${String(2000000 + n)}`,
    email: `w${n}-${Math.random().toString(36).slice(2)}@example.test`,
    password: 'test-password-123', ...extra,
  });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id, cnic };
}

async function newDriver() {
  const d = await signup('driver', { vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Test', licenseNumber: 'LIC12345' });
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  assert.equal((await api('POST', '/api/driver/documents', { cnicNumber: d.cnic, documents }, d.token)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${d.id}/verification`, { status: 'approved' }, adminToken)).status, 200);
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, d.token);
  return d;
}

const walletOf = async (u) => (await api('GET', '/api/wallet', undefined, u.token)).body.wallet;
const ref = () => `REF${Math.random().toString(36).slice(2, 10).toUpperCase()}`;

async function topUp(user, amount, { confirm = true } = {}) {
  const r = await api('POST', '/api/wallet/topup', { amount, method: 'jazzcash', reference: ref() }, user.token);
  assert.equal(r.status, 200);
  if (confirm) {
    const reviewed = await api('POST', `/api/admin/users/${user.id}/wallet-topups/${r.body.topup.id}`, { status: 'confirmed' }, adminToken);
    assert.equal(reviewed.status, 200);
    return reviewed.body;
  }
  return r.body;
}

async function bookRide(rider, paymentMethod = 'wallet', extra = {}) {
  return api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, paymentMethod, ...extra }, rider.token);
}

async function completeRide(rider, driver, rideId) {
  assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, driver.token)).status, 200);
  await api('POST', `/api/rides/${rideId}/arrived`, {}, driver.token);
  const pin = (await api('GET', '/api/rides/active', undefined, rider.token)).body.ride.pin;
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin }, driver.token)).status, 200);
  const done = await api('POST', `/api/rides/${rideId}/complete`, {}, driver.token);
  assert.equal(done.status, 200);
  return done.body;
}

test('top-up credits only after admin confirmation, exactly once', async () => {
  const rider = await signup('rider');
  const submitted = await topUp(rider, 1000, { confirm: false });
  assert.equal((await walletOf(rider)).balance, 0);
  assert.equal((await walletOf(rider)).pendingTopups, 1000);

  const pending = await api('GET', '/api/admin/wallet-topups', undefined, adminToken);
  assert.ok(pending.body.topups.some((t) => t.id === submitted.topup.id && t.userId === rider.id));

  const confirmed = await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${submitted.topup.id}`, { status: 'confirmed' }, adminToken);
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.wallet.balance, 1000);

  // Second review must not credit again.
  const again = await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${submitted.topup.id}`, { status: 'confirmed' }, adminToken);
  assert.equal(again.status, 409);
  assert.equal((await walletOf(rider)).balance, 1000);
});

test('rejected top-up credits nothing; duplicate reference and idempotent retry are safe', async () => {
  const rider = await signup('rider');
  const reference = ref();
  const first = await api('POST', '/api/wallet/topup', { amount: 500, method: 'easypaisa', reference, idempotencyKey: 'topup-key-1234' }, rider.token);
  assert.equal(first.status, 200);
  const retry = await api('POST', '/api/wallet/topup', { amount: 500, method: 'easypaisa', reference, idempotencyKey: 'topup-key-1234' }, rider.token);
  assert.equal(retry.body.duplicate, true);
  assert.equal(retry.body.topup.id, first.body.topup.id);

  const dupRef = await api('POST', '/api/wallet/topup', { amount: 500, method: 'easypaisa', reference }, rider.token);
  assert.equal(dupRef.status, 409);

  const rejected = await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${first.body.topup.id}`, { status: 'rejected' }, adminToken);
  assert.equal(rejected.status, 200);
  assert.equal((await walletOf(rider)).balance, 0);
});

test('wallet ride holds fare at booking, settles paid on completion, no commission debt', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  await topUp(rider, 5000);

  const created = await bookRide(rider, 'wallet', { idempotencyKey: 'booking-key-1234' });
  assert.equal(created.status, 201);
  const { id, fare } = created.body.ride;
  assert.equal(created.body.ride.paymentStatus, 'held');
  assert.equal(created.body.wallet.balance, 5000 - fare);

  // Retried booking returns the same ride without a second debit.
  const retry = await bookRide(rider, 'wallet', { idempotencyKey: 'booking-key-1234' });
  assert.equal(retry.body.duplicate, true);
  assert.equal(retry.body.ride.id, id);
  assert.equal((await walletOf(rider)).balance, 5000 - fare);

  const done = await completeRide(rider, driver, id);
  assert.equal(done.ride.paymentStatus, 'paid');
  assert.equal(done.ride.driverPayoutStatus, 'pending');
  assert.equal(done.commission.owed, 0);
  assert.equal((await walletOf(rider)).balance, 5000 - fare);

  const types = (await walletOf(rider)).transactions.map((t) => t.type);
  assert.ok(types.includes('topup') && types.includes('ride_hold'));
});

test('insufficient wallet balance cannot book; cancel refunds the hold in full', async () => {
  const rider = await signup('rider');
  const broke = await bookRide(rider, 'wallet');
  assert.equal(broke.status, 402);

  await topUp(rider, 5000);
  const created = await bookRide(rider, 'wallet');
  assert.equal(created.status, 201);
  const fare = created.body.ride.fare;
  assert.equal((await walletOf(rider)).balance, 5000 - fare);

  const cancelled = await api('POST', `/api/rides/${created.body.ride.id}/cancel`, { reason: 'changed plans' }, rider.token);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.refunded, true);
  assert.equal((await walletOf(rider)).balance, 5000);
  assert.ok((await walletOf(rider)).transactions.some((t) => t.type === 'ride_refund' && t.amount === fare));
});

test('driver top-up settles commission debt first, remainder stays as balance', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  // Cash ride creates commission debt.
  const created = await bookRide(rider, 'cash');
  const done = await completeRide(rider, driver, created.body.ride.id);
  const owed = done.commission.owed;
  assert.ok(owed > 0);

  const reviewed = await topUp(driver, owed + 300);
  assert.equal(reviewed.topup.appliedToCommission, owed);
  assert.equal(reviewed.wallet.balance, 300);
  assert.equal(reviewed.wallet.commission.owed, 0);
  const types = reviewed.wallet.transactions.map((t) => t.type);
  assert.ok(types.includes('topup') && types.includes('commission_debt_payment'));
});

test('cash-ride commission deducts from prepaid wallet before becoming debt', async () => {
  const rider = await signup('rider');
  const driver = await newDriver();
  await topUp(driver, 1000);
  const created = await bookRide(rider, 'cash');
  const done = await completeRide(rider, driver, created.body.ride.id);
  assert.equal(done.commission.owed, 0);
  assert.ok(done.wallet.balance < 1000);
  assert.ok(done.wallet.transactions.some((t) => t.type === 'commission_deduction'));
});

test('admin adjustment needs a reason, is idempotent, and negative driver balance blocks online', async () => {
  const driver = await newDriver();
  const noReason = await api('POST', `/api/admin/users/${driver.id}/wallet-adjust`, { amount: 200 }, adminToken);
  assert.equal(noReason.status, 400);

  const credit = await api('POST', `/api/admin/users/${driver.id}/wallet-adjust`,
    { amount: 200, reason: 'goodwill credit', idempotencyKey: 'adjust-key-1234' }, adminToken);
  assert.equal(credit.body.wallet.balance, 200);
  const retry = await api('POST', `/api/admin/users/${driver.id}/wallet-adjust`,
    { amount: 200, reason: 'goodwill credit', idempotencyKey: 'adjust-key-1234' }, adminToken);
  assert.equal(retry.body.duplicate, true);
  assert.equal(retry.body.wallet.balance, 200);

  const debit = await api('POST', `/api/admin/users/${driver.id}/wallet-adjust`,
    { amount: -250, reason: 'chargeback' }, adminToken);
  assert.equal(debit.body.wallet.balance, -50);
  const online = await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);
  assert.equal(online.status, 402);

  await topUp(driver, 500);
  assert.equal((await walletOf(driver)).balance, 450);
  const backOnline = await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);
  assert.equal(backOnline.status, 200);
});

test('rider balance cannot be adjusted below zero; ledger explains every balance', async () => {
  const rider = await signup('rider');
  await topUp(rider, 300);
  const tooMuch = await api('POST', `/api/admin/users/${rider.id}/wallet-adjust`,
    { amount: -400, reason: 'correction' }, adminToken);
  assert.equal(tooMuch.status, 400);

  const w = await walletOf(rider);
  // Newest first: each entry's balanceAfter chains to the previous entry.
  for (let i = 0; i < w.transactions.length - 1; i += 1) {
    assert.equal(w.transactions[i].balanceAfter - w.transactions[i].amount, w.transactions[i + 1].balanceAfter);
  }
  assert.equal(w.transactions[0].balanceAfter, w.balance);
});
