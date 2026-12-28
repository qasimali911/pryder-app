'use strict';
// Tiny grace / no-show windows so late cancels are reachable in milliseconds.
process.env.DRIVER_CANCEL_GRACE_MINUTES = '0.002'; // 120 ms
process.env.DRIVER_ARRIVED_WAIT_EXEMPT_MINUTES = '0.002'; // 120 ms

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');
const supply = require('../src/supply');

const SADDAR = { name: 'Saddar Peshawar', lat: 33.9975, lng: 71.5400 };
const HAYATABAD = { name: 'Hayatabad', lat: 33.9771, lng: 71.4338 };
const KDA = { name: 'KDA Kohat', lat: 33.6050, lng: 71.4650 };
const DOC = 'data:image/png;base64,aGVsbG8=';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const r = await api('POST', '/api/auth/register', { role, cnicNumber: cnic, name: `${role} ${n}`, phone: `0344${String(5000000 + n)}`, email: `s${n}-${Math.random().toString(36).slice(2)}@example.test`, password: 'secret1', gender: 'male', ...extra });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id, cnic };
}
async function onlineDriver(at = SADDAR) {
  const d = await signup('driver', { vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'T', licenseNumber: 'LIC12345' });
  await api('POST', '/api/driver/documents', { cnicNumber: d.cnic, documents: { cnicFront: DOC, cnicBack: DOC, license: DOC, vehicleRegistration: DOC } }, d.token);
  await api('POST', `/api/admin/drivers/${d.id}/verification`, { status: 'approved' }, adminToken);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: at.lat, lng: at.lng }, d.token)).status, 200);
  return d;
}
async function book(rider, pickup = SADDAR, dropoff = HAYATABAD, extra = {}) {
  const r = await api('POST', '/api/rides', { vehicleType: 'car', pickup, dropoff, ...extra }, rider.token);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.ride;
}

test('zones classify Peshawar/Kohat points and reject far-away points', () => {
  assert.equal(supply.zoneFor(SADDAR).id, 'peshawar-saddar-cantt');
  assert.equal(supply.zoneFor(HAYATABAD).id, 'peshawar-hayatabad');
  assert.equal(supply.zoneFor(KDA).id, 'kohat-kda');
  assert.equal(supply.zoneFor({ lat: 33.3823, lng: 71.3382 }).id, 'kohat-lachi');
  assert.equal(supply.zoneFor({ lat: 24.8546, lng: 67.0207 }), null); // Karachi: outside zones
  assert.equal(supply.zoneFor(null), null);
});

test('cancel assessment: grace and rider-no-show are exempt, late cancel strikes', () => {
  const now = Date.now();
  const ride = { status: 'accepted', acceptedAt: new Date(now - 60 * 1000).toISOString(), arrivedAt: null };
  assert.deepEqual(supply.assessDriverCancel(ride, now, { graceMs: 120000, arrivedWaitExemptMs: 300000 }),
    { strike: false, reason: 'within_grace' });
  assert.equal(supply.assessDriverCancel(ride, now + 120000, { graceMs: 120000, arrivedWaitExemptMs: 300000 }).strike, true);
  const arrived = { status: 'arrived', acceptedAt: new Date(now - 900000).toISOString(), arrivedAt: new Date(now - 360000).toISOString() };
  assert.deepEqual(supply.assessDriverCancel(arrived, now, { graceMs: 120000, arrivedWaitExemptMs: 300000 }),
    { strike: false, reason: 'rider_no_show_wait' });
  assert.equal(supply.priorityDelaySeconds(1), 30);
  assert.equal(supply.priorityDelaySeconds(9), 90);
});

test('late driver cancel: strike, ride re-queued, wallet hold untouched, admin sees it', async () => {
  const rider = await signup('rider');
  const driver = await onlineDriver();
  const other = await onlineDriver();
  // Fund the rider wallet and book a wallet ride (hold taken at booking).
  const top = await api('POST', '/api/wallet/topup', { amount: 5000, method: 'jazzcash', reference: `REF${Date.now()}` }, rider.token);
  await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${top.body.topup.id}`, { status: 'confirmed' }, adminToken);
  const ride = await book(rider, SADDAR, HAYATABAD, { paymentMethod: 'wallet' });
  const balanceAfterHold = (await api('GET', '/api/wallet', undefined, rider.token)).body.wallet.balance;
  assert.equal(balanceAfterHold, 5000 - ride.fare);

  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token)).status, 200);
  await sleep(200); // past the 120 ms grace window
  const cancel = await api('POST', `/api/rides/${ride.id}/cancel`, { reason: 'changed my mind' }, driver.token);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, 'requested', 'ride is re-queued, not cancelled');
  assert.equal(cancel.body.cancellation.strike, true);
  assert.equal(cancel.body.cancellation.strikes, 1);
  assert.equal(cancel.body.refunded, false);

  // Wallet hold is exactly as before: no refund, no extra charge.
  assert.equal((await api('GET', '/api/wallet', undefined, rider.token)).body.wallet.balance, balanceAfterHold);
  const active = (await api('GET', '/api/rides/active', undefined, rider.token)).body.ride;
  assert.equal(active.status, 'requested');
  assert.equal(active.walletHeld, ride.fare);
  assert.equal(active.walletRefunded, false);

  // Another driver can take the re-queued ride; the canceller cannot see it.
  assert.ok((await api('GET', '/api/driver/requests', undefined, other.token)).body.requests.some((r) => r.id === ride.id));
  assert.ok(!(await api('GET', '/api/driver/requests', undefined, driver.token)).body.requests.some((r) => r.id === ride.id));

  // Admin visibility: supply board + audit log.
  const board = (await api('GET', '/api/admin/supply-zones', undefined, adminToken)).body;
  assert.ok(board.recentCancellations.some((c) => c.driverId === driver.id && c.rideId === ride.id));
  const logs = (await api('GET', '/api/admin/audit-logs', undefined, adminToken)).body.logs;
  assert.ok(logs.some((l) => l.action === 'driver.cancel_strike' && l.targetId === driver.id));
  // Aggregates only: no exact driver coordinates on the board.
  assert.ok(board.zones.every((z) => z.lat === undefined && z.lng === undefined));
});

test('driver who waited at pickup (rider no-show) cancels without a strike', async () => {
  const rider = await signup('rider');
  const driver = await onlineDriver();
  const ride = await book(rider);
  await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token);
  await api('POST', `/api/rides/${ride.id}/arrived`, {}, driver.token);
  await sleep(200); // waited past the exempt window
  const cancel = await api('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
  assert.equal(cancel.body.cancellation.strike, false);
  assert.equal(cancel.body.cancellation.reason, 'rider_no_show_wait');
  assert.equal(cancel.body.status, 'requested');
});

test('three late cancels in 24h put the driver into cooldown offline', async () => {
  const driver = await onlineDriver();
  let last;
  for (let i = 0; i < 3; i += 1) {
    const rider = await signup('rider');
    const ride = await book(rider);
    assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, driver.token)).status, 200);
    await sleep(200);
    last = await api('POST', `/api/rides/${ride.id}/cancel`, {}, driver.token);
    assert.equal(last.body.cancellation.strike, true);
    await api('POST', `/api/rides/${ride.id}/cancel`, {}, rider.token); // rider clears the re-queued ride
  }
  assert.equal(last.body.cancellation.strikes, 3);
  assert.equal(last.body.cancellation.cooldownStarted, true);
  assert.ok(last.body.cancellation.cooldownUntil);
  // Offline, cannot go back online or see requests during cooldown.
  const me = (await api('GET', '/api/me', undefined, driver.token)).body.user;
  assert.equal(me.online, false);
  assert.equal(me.cancellation.strikes, 3);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token)).status, 403);
  assert.deepEqual((await api('GET', '/api/driver/requests', undefined, driver.token)).body.requests, []);
  const board = (await api('GET', '/api/admin/supply-zones', undefined, adminToken)).body;
  assert.ok(board.cooldownDrivers.some((d) => d.driverId === driver.id));
});

test('supply board counts zones, flags low supply, and hints idle drivers', async () => {
  const kdaDriver = await onlineDriver(KDA);
  const rider = await signup('rider');
  // Open request in Hayatabad, where no test driver is waiting.
  const ride = await book(rider, HAYATABAD, SADDAR);
  const board = (await api('GET', '/api/admin/supply-zones', undefined, adminToken)).body;
  const kda = board.zones.find((z) => z.id === 'kohat-kda');
  assert.ok(kda.online >= 1 && kda.available >= 1, JSON.stringify(kda));
  const hayatabad = board.zones.find((z) => z.id === 'peshawar-hayatabad');
  assert.ok(hayatabad.openRequests >= 1);
  assert.equal(hayatabad.lowSupply, hayatabad.available < board.lowSupplyThreshold);
  assert.equal(hayatabad.highDemand, hayatabad.openRequests > hayatabad.available);
  // A Saddar driver is hinted toward the low-supply, high-demand zone.
  const saddarDriver = await onlineDriver(SADDAR);
  const res = (await api('GET', '/api/driver/requests', undefined, saddarDriver.token)).body;
  if (hayatabad.lowSupply && hayatabad.highDemand) {
    assert.ok(res.supplyHint, 'expected a supply hint');
    assert.match(res.supplyHint.message, /Drivers needed in/);
  }
  await api('POST', `/api/rides/${ride.id}/cancel`, {}, rider.token);
  assert.ok(kdaDriver.id);
});
