'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');
const { AC_CAR_FARE_MULTIPLIER, VIP_CAR_FARE_MULTIPLIER } = require('../src/fare');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
const TEST_DOC = 'data:image/png;base64,aGVsbG8=';

let server;
let base;
let adminToken;
let counter = 0;

test.before(async () => {
  server = http.createServer(createApp(new Store(':memory:'), {
    geo: createOfflineGeo(),
    adminUsername: 'testadmin',
    adminPassword: 'a-very-long-test-password',
  }));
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

function identity() {
  counter += 1;
  return {
    cnicNumber: String(4210200000000 + counter),
    phone: `0301${String(1000000 + counter)}`,
    email: `ac-test-${counter}@example.test`,
  };
}

async function signupRider(name = 'AC Rider') {
  const r = await api('POST', '/api/auth/register', { role: 'rider', ...identity(), name, password: 'secret1', gender: 'male' });
  assert.equal(r.status, 201);
  return r.body.token;
}

async function approveDriver(token, cnicNumber) {
  const me = await api('GET', '/api/me', undefined, token);
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  assert.equal((await api('POST', '/api/driver/documents', { cnicNumber, documents }, token)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${me.body.user.id}/verification`, { status: 'approved' }, adminToken)).status, 200);
}

async function signupCarDriver(name, hasAirConditioning, offersVip) {
  const id = identity();
  const r = await api('POST', '/api/auth/register', {
    role: 'driver', ...id, name, password: 'secret1', gender: 'male',
    vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Suzuki Cultus',
    licenseNumber: 'LIC12345',
    ...(hasAirConditioning === undefined ? {} : { hasAirConditioning }),
    ...(offersVip === undefined ? {} : { offersVip }),
    ...(offersVip ? { vehicleYear: 2022 } : {}),
  });
  assert.equal(r.status, 201);
  if (offersVip) {
    const photos = { exterior: TEST_DOC, interior: TEST_DOC };
    assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos }, r.body.token)).status, 200);
  }
  await approveDriver(r.body.token, id.cnicNumber);
  assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, r.body.token)).status, 200);
  return r.body.token;
}

test('driver AC declaration is stored, defaults to false, and is car-only', async () => {
  const acDriver = await signupCarDriver('AC Driver', true);
  assert.equal((await api('GET', '/api/me', undefined, acDriver)).body.user.hasAirConditioning, true);

  // Existing/legacy registration without the field: treated as no AC.
  const plainDriver = await signupCarDriver('Plain Driver', undefined);
  assert.equal((await api('GET', '/api/me', undefined, plainDriver)).body.user.hasAirConditioning, false);

  const bikeWithAc = await api('POST', '/api/auth/register', {
    role: 'driver', ...identity(), name: 'Bike AC', password: 'secret1', gender: 'male',
    vehicleType: 'bike', vehicleNumber: 'ABC-123', vehicleModel: 'Honda', licenseNumber: 'LIC12345',
    hasAirConditioning: true,
  });
  assert.equal(bikeWithAc.status, 400);

  const badType = await api('POST', '/api/auth/register', {
    role: 'driver', ...identity(), name: 'Bad AC', password: 'secret1', gender: 'male',
    vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Cultus', licenseNumber: 'LIC12345',
    hasAirConditioning: 'yes',
  });
  assert.equal(badType.status, 400);
});

test('fare estimate includes an AC car premium', async () => {
  const rider = await signupRider();
  const r = await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.equal(r.status, 200);
  assert.ok(r.body.options.car_ac, 'car_ac option present');
  assert.ok(r.body.options.car_ac.fare > r.body.options.car.fare);
  assert.equal(
    r.body.options.car_ac.fare,
    Math.max(200, Math.round((r.body.options.car.fare * AC_CAR_FARE_MULTIPLIER) / 10) * 10),
  );
  assert.equal(r.body.options.car_ac.durationMin, r.body.options.car.durationMin);
});

test('AC request is only offered to AC drivers, with the AC fare', async () => {
  const rider = await signupRider();
  const acDriver = await signupCarDriver('AC Match Driver', true);
  const plainDriver = await signupCarDriver('Plain Match Driver', false);

  // A normal car request goes to any car driver.
  const normal = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.equal(normal.status, 201);
  assert.equal(normal.body.ride.requiresAirConditioning, false);
  for (const token of [acDriver, plainDriver]) {
    const queue = await api('GET', '/api/driver/requests', undefined, token);
    assert.equal(queue.body.requests.some((x) => x.id === normal.body.ride.id), true);
  }
  assert.equal((await api('POST', `/api/rides/${normal.body.ride.id}/cancel`, {}, rider)).status, 200);

  // Validation: AC only for cars, and only as a boolean.
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON, requiresAirConditioning: true }, rider)).status, 400);
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, requiresAirConditioning: 'yes' }, rider)).status, 400);

  const estimate = await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON }, rider);
  const acRide = await api('POST', '/api/rides', {
    vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, requiresAirConditioning: true,
  }, rider);
  assert.equal(acRide.status, 201);
  assert.equal(acRide.body.ride.requiresAirConditioning, true);
  assert.equal(acRide.body.ride.fare, estimate.body.options.car_ac.fare);
  assert.ok(acRide.body.ride.fare > estimate.body.options.car.fare);

  const plainQueue = await api('GET', '/api/driver/requests', undefined, plainDriver);
  assert.equal(plainQueue.body.requests.some((x) => x.id === acRide.body.ride.id), false);
  const acQueue = await api('GET', '/api/driver/requests', undefined, acDriver);
  const offered = acQueue.body.requests.find((x) => x.id === acRide.body.ride.id);
  assert.ok(offered);
  assert.equal(offered.requiresAirConditioning, true);

  // Accept guard: a non-AC driver cannot take it even if they know the id.
  assert.equal((await api('POST', `/api/rides/${acRide.body.ride.id}/accept`, {}, plainDriver)).status, 403);
  assert.equal((await api('POST', `/api/rides/${acRide.body.ride.id}/accept`, {}, acDriver)).status, 200);

  // The rider sees that their driver has AC.
  const active = await api('GET', '/api/rides/active', undefined, rider);
  assert.equal(active.body.ride.driver.hasAirConditioning, true);
});

test('rider-to-driver switch stores AC, and existing car drivers can update it in profile', async () => {
  const rider = await signupRider('Switch Rider');
  const saved = await api('POST', '/api/me/driver-profile', {
    vehicleType: 'car', vehicleNumber: 'XYZ-789', vehicleModel: 'Toyota Corolla',
    hasAirConditioning: true, licenseNumber: 'LIC99999',
  }, rider);
  assert.equal(saved.status, 200);
  const switched = await api('POST', '/api/me/mode', { mode: 'driver' }, rider);
  assert.equal(switched.status, 200);
  assert.equal(switched.body.user.hasAirConditioning, true);

  const plainDriver = await signupCarDriver('Upgrade Driver', false);
  const updated = await api('POST', '/api/me/profile', { name: 'Upgrade Driver', hasAirConditioning: true }, plainDriver);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.user.hasAirConditioning, true);
  assert.equal((await api('POST', '/api/me/profile', { name: 'Upgrade Driver', hasAirConditioning: 'yes' }, plainDriver)).status, 400);
});

test('VIP declaration requires an AC car and never self-approves', async () => {
  const vipDriver = await signupCarDriver('VIP Hopeful', true, true);
  const me = (await api('GET', '/api/me', undefined, vipDriver)).body.user;
  assert.equal(me.offersVip, true);
  assert.equal(me.vipApproved, false);

  // VIP without AC is rejected.
  const noAcVip = await api('POST', '/api/auth/register', {
    role: 'driver', ...identity(), name: 'No AC VIP', password: 'secret1', gender: 'male',
    vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Cultus', licenseNumber: 'LIC12345',
    hasAirConditioning: false, offersVip: true,
  });
  assert.equal(noAcVip.status, 400);

  // VIP on a bike is rejected.
  const bikeVip = await api('POST', '/api/auth/register', {
    role: 'driver', ...identity(), name: 'Bike VIP', password: 'secret1', gender: 'male',
    vehicleType: 'bike', vehicleNumber: 'ABC-123', vehicleModel: 'Honda', licenseNumber: 'LIC12345',
    offersVip: true,
  });
  assert.equal(bikeVip.status, 400);

  // A driver cannot approve their own VIP status at registration.
  const selfApprovedId = identity();
  const selfApproved = await api('POST', '/api/auth/register', {
    role: 'driver', ...selfApprovedId, name: 'Self Approved', password: 'secret1', gender: 'male',
    vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Cultus', licenseNumber: 'LIC12345',
    hasAirConditioning: true, offersVip: true, vehicleYear: 2022, vipApproved: true,
  });
  assert.equal(selfApproved.status, 201);
  assert.equal(selfApproved.body.user.vipApproved, false);
});

test('fare ordering is normal < AC < VIP', async () => {
  const rider = await signupRider();
  const r = await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.equal(r.status, 200);
  assert.ok(r.body.options.car.fare < r.body.options.car_ac.fare);
  assert.ok(r.body.options.car_ac.fare < r.body.options.car_vip.fare);
  assert.equal(
    r.body.options.car_vip.fare,
    Math.max(200, Math.round((r.body.options.car.fare * VIP_CAR_FARE_MULTIPLIER) / 10) * 10),
  );
});

test('VIP request only goes to admin-approved VIP AC drivers', async () => {
  const rider = await signupRider();
  const approvedVip = await signupCarDriver('Approved VIP', true, true);
  const unapprovedVip = await signupCarDriver('Unapproved VIP', true, true);
  const acOnly = await signupCarDriver('AC Only', true, false);
  const plain = await signupCarDriver('Plain Car', false, false);

  // Admin approval: only for drivers who declared VIP.
  const acOnlyId = (await api('GET', '/api/me', undefined, acOnly)).body.user.id;
  assert.equal((await api('POST', `/api/admin/drivers/${acOnlyId}/vip-approval`, { approved: true }, adminToken)).status, 409);
  const approvedId = (await api('GET', '/api/me', undefined, approvedVip)).body.user.id;
  const approval = await api('POST', `/api/admin/drivers/${approvedId}/vip-approval`, { approved: true }, adminToken);
  assert.equal(approval.status, 200);
  assert.equal(approval.body.driver.vipApproved, true);
  assert.equal((await api('GET', '/api/me', undefined, approvedVip)).body.user.vipApproved, true);

  // Validation: VIP tier is car-only and must be a known tier.
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON, serviceTier: 'vip' }, rider)).status, 400);
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, serviceTier: 'luxury' }, rider)).status, 400);
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, serviceTier: 'vip', requiresAirConditioning: false }, rider)).status, 400);

  const estimate = await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON }, rider);
  const vipRide = await api('POST', '/api/rides', {
    vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, serviceTier: 'vip',
  }, rider);
  assert.equal(vipRide.status, 201);
  assert.equal(vipRide.body.ride.serviceTier, 'vip');
  assert.equal(vipRide.body.ride.requiresAirConditioning, true);
  assert.equal(vipRide.body.ride.fare, estimate.body.options.car_vip.fare);

  for (const token of [unapprovedVip, acOnly, plain]) {
    const queue = await api('GET', '/api/driver/requests', undefined, token);
    assert.equal(queue.body.requests.some((x) => x.id === vipRide.body.ride.id), false);
    assert.equal((await api('POST', `/api/rides/${vipRide.body.ride.id}/accept`, {}, token)).status, 403);
  }
  const vipQueue = await api('GET', '/api/driver/requests', undefined, approvedVip);
  const offered = vipQueue.body.requests.find((x) => x.id === vipRide.body.ride.id);
  assert.ok(offered);
  assert.equal(offered.serviceTier, 'vip');
  assert.equal((await api('POST', `/api/rides/${vipRide.body.ride.id}/accept`, {}, approvedVip)).status, 200);

  const active = await api('GET', '/api/rides/active', undefined, rider);
  assert.equal(active.body.ride.driver.vipApproved, true);
  assert.equal(active.body.ride.driver.hasAirConditioning, true);
});

test('revoking VIP approval and turning AC off both remove VIP eligibility', async () => {
  const rider = await signupRider();
  const vipDriver = await signupCarDriver('Revoked VIP', true, true);
  const vipId = (await api('GET', '/api/me', undefined, vipDriver)).body.user.id;
  assert.equal((await api('POST', `/api/admin/drivers/${vipId}/vip-approval`, { approved: true }, adminToken)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${vipId}/vip-approval`, { approved: false }, adminToken)).status, 200);
  assert.equal((await api('GET', '/api/me', undefined, vipDriver)).body.user.vipApproved, false);

  const vipRide = await api('POST', '/api/rides', {
    vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, serviceTier: 'vip',
  }, rider);
  assert.equal(vipRide.status, 201);
  const queue = await api('GET', '/api/driver/requests', undefined, vipDriver);
  assert.equal(queue.body.requests.some((x) => x.id === vipRide.body.ride.id), false);
  assert.equal((await api('POST', `/api/rides/${vipRide.body.ride.id}/accept`, {}, vipDriver)).status, 403);
  assert.equal((await api('POST', `/api/rides/${vipRide.body.ride.id}/cancel`, {}, rider)).status, 200);

  // Turning AC off in profile clears the VIP declaration and approval.
  assert.equal((await api('POST', `/api/admin/drivers/${vipId}/vip-approval`, { approved: true }, adminToken)).status, 200);
  const updated = await api('POST', '/api/me/profile', { name: 'Revoked VIP', hasAirConditioning: false }, vipDriver);
  assert.equal(updated.status, 200);
  assert.equal(updated.body.user.hasAirConditioning, false);
  assert.equal(updated.body.user.offersVip, false);
  assert.equal(updated.body.user.vipApproved, false);
});
