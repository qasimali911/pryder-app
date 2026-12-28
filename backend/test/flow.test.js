'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
let cnicCounter = 0;
function nextCnic() { cnicCounter += 1; return String(4210100000000 + cnicCounter); }

let server;
let base;
let phoneCounter = 0;
let adminToken;
const pushMessages = [];
const TEST_DOC = 'data:image/png;base64,aGVsbG8=';

test.before(async () => {
  const push = {
    enabled: true,
    async send(token, message) {
      pushMessages.push({ token, ...message });
      return 'ok';
    },
  };
  server = http.createServer(createApp(new Store(':memory:'), { geo: createOfflineGeo(), push, adminUsername: 'testadmin', adminPassword: 'a-very-long-test-password' }));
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

function nextPhone() {
  phoneCounter += 1;
  return `0300${String(1000000 + phoneCounter)}`;
}
function nextEmail() { return `pryder-test-${phoneCounter}-${Math.random().toString(36).slice(2)}@example.test`; }

async function signupRider(name = 'Ali Raza') {
  const r = await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name, phone: nextPhone(), email: nextEmail(), password: 'secret1', gender: 'male' });
  assert.equal(r.status, 201);
  return r.body.token;
}

async function approveTestDriver(token, cnicNumber) {
  const me = await api('GET', '/api/me', undefined, token);
  const documents = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  assert.equal((await api('POST', '/api/driver/documents', { cnicNumber, documents }, token)).status, 200);
  assert.equal((await api('POST', `/api/admin/drivers/${me.body.user.id}/verification`, { status: 'approved' }, adminToken)).status, 200);
}

async function signupDriver(vehicleType, name = 'Driver One', gender = 'male') {
  const cnicNumber = nextCnic();
  const r = await api('POST', '/api/auth/register', {
    role: 'driver', cnicNumber, name, phone: nextPhone(), email: nextEmail(), password: 'secret1', gender,
    vehicleType, vehicleNumber: 'ABC-123', vehicleModel: 'Test', licenseNumber: 'LIC12345',
  });
  assert.equal(r.status, 201);
  await approveTestDriver(r.body.token, cnicNumber);
  return r.body.token;
}

test('health and meta', async () => {
  const health = (await api('GET', '/api/health')).body;
  assert.equal(health.ok, true);
  assert.equal(typeof health.push, 'boolean');
  assert.equal(typeof health.voiceCalling, 'boolean'); // Daily configured? (no secret exposed)
  const meta = (await api('GET', '/api/meta')).body;
  assert.deepEqual(meta.vehicleTypes.map((t) => t.id).sort(), ['bike', 'car', 'rickshaw']);
  assert.ok(meta.places.length > 5);
});

test('registration validation', async () => {
  const phone = nextPhone();
  assert.equal((await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Bob', phone: '12345', email: nextEmail(), password: 'secret1' })).status, 400);
  assert.equal((await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Bob', phone, email: nextEmail(), password: '123' })).status, 400);
  assert.equal((await api('POST', '/api/auth/register', { role: 'driver', cnicNumber: nextCnic(), name: 'Bob', phone, email: nextEmail(), password: 'secret1' })).status, 400); // no vehicle
  const validCnic = nextCnic();
  const created = await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: validCnic, name: 'Bob', phone, email: nextEmail(), password: 'secret1', gender: 'male' });
  assert.equal(created.status, 201);
  assert.equal('cnicNumber' in created.body.user, false, 'CNIC must not be returned in the ordinary profile response');
  assert.equal((await api('GET', '/api/me', undefined, created.body.token)).body.user.cnicNumber, undefined);
  assert.equal((await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: 'bad-cnic', name: 'Bad CNIC', phone: nextPhone(), password: 'secret1', gender: 'male' })).status, 400);
  assert.equal((await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: validCnic, name: 'Duplicate CNIC', phone: nextPhone(), email: nextEmail(), password: 'secret1', gender: 'male' })).status, 409);
  // same number written differently is still a duplicate
  const intl = '+92 ' + phone.slice(1, 4) + ' ' + phone.slice(4);
  assert.equal((await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Bob', phone: intl, email: nextEmail(), password: 'secret1', gender: 'male' })).status, 409);
});

test('login works and wrong password is rejected', async () => {
  const phone = nextPhone();
  await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Sara Khan', phone, email: nextEmail(), password: 'secret1', gender: 'female' });
  const ok = await api('POST', '/api/auth/login', { phone, password: 'secret1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.role, 'rider');
  assert.equal((await api('POST', '/api/auth/login', { phone, password: 'nope-nope' })).status, 401);
  assert.equal((await api('GET', '/api/me', undefined, ok.body.token)).body.user.name, 'Sara Khan');
});

test('profiles keep registration gender unchanged and save a validated profile photo', async () => {
  const token = await signupRider('Profile Test');
  const photo = 'data:image/jpeg;base64,ZmFrZQ==';
  const saved = await api('POST', '/api/me/profile', { name: 'Profile Updated', gender: 'female', profilePhotoData: photo }, token);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.user.name, 'Profile Updated');
  assert.equal(saved.body.user.gender, 'male');
  assert.equal(saved.body.user.profilePhotoData, photo);
  const me = await api('GET', '/api/me', undefined, token);
  assert.equal(me.body.user.gender, 'male');
  assert.equal((await api('POST', '/api/me/profile', { profilePhotoData: 'not-an-image' }, token)).status, 400);
});

test('auth and role guards', async () => {
  assert.equal((await api('GET', '/api/me')).status, 401);
  const rider = await signupRider();
  assert.equal((await api('GET', '/api/driver/requests', undefined, rider)).status, 403);
  const driver = await signupDriver('bike');
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON }, driver)).status, 403);
});

test('fare estimate covers all three vehicle types', async () => {
  assert.equal((await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON })).status, 401);
  const rider = await signupRider();
  const r = await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.ok(r.body.route.length >= 2);
  assert.equal(r.status, 200);
  const { bike, rickshaw, car } = r.body.options;
  assert.ok(bike.fare < rickshaw.fare && rickshaw.fare < car.fare);
  assert.equal((await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: SADDAR }, rider)).status, 400);
  assert.equal((await api('POST', '/api/fare/estimate', { pickup: SADDAR, dropoff: { lat: 51.5, lng: -0.12 } }, rider)).status, 400); // London
});

test('full ride lifecycle with vehicle matching, PIN, rating and earnings', async () => {
  const rider = await signupRider('Ali Raza');
  const carDriver = await signupDriver('car', 'Car Driver');
  const bikeDriver = await signupDriver('bike', 'Bike Driver');

  const created = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.equal(created.status, 201);
  const rideId = created.body.ride.id;
  const fare = created.body.ride.fare;
  assert.equal(created.body.ride.status, 'requested');

  // only one active ride per rider
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON }, rider)).status, 409);

  // offline drivers see nothing and cannot accept
  assert.deepEqual((await api('GET', '/api/driver/requests', undefined, carDriver)).body.requests, []);
  assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, carDriver)).status, 409);

  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, carDriver);
  await api('POST', '/api/driver/status', { online: true }, bikeDriver);

  // a bike driver must not see or take a car ride
  assert.deepEqual((await api('GET', '/api/driver/requests', undefined, bikeDriver)).body.requests, []);
  assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, bikeDriver)).status, 403);

  const reqs = (await api('GET', '/api/driver/requests', undefined, carDriver)).body.requests;
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].riderName, 'Ali');
  assert.equal(reqs[0].distanceToPickupKm, 0);

  const accepted = await api('POST', `/api/rides/${rideId}/accept`, {}, carDriver);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.ride.rider.name, 'Ali Raza');
  assert.equal(accepted.body.ride.rider.phone, '', 'driver ride payload must not reveal rider phone');
  assert.equal(accepted.body.ride.pin, undefined); // drivers never see the PIN

  const active = (await api('GET', '/api/rides/active', undefined, rider)).body.ride;
  assert.equal(active.status, 'accepted');
  assert.equal(active.driver.name, 'Car Driver');
  assert.equal(active.driver.phone, '', 'rider ride payload must not reveal driver phone');
  assert.match(active.pin, /^\d{4}$/);

  // Private rider/driver chat is enabled immediately after acceptance.
  const stranger = await signupRider('Unrelated Rider');
  assert.equal((await api('GET', `/api/rides/${rideId}/messages`, undefined, stranger)).status, 404);
  assert.equal((await api('POST', `/api/rides/${rideId}/call`, {}, stranger)).status, 404);
  const unconfiguredCall = await api('POST', `/api/rides/${rideId}/call`, {}, rider);
  assert.equal(unconfiguredCall.status, 503, 'in-app calling requires a Daily API key');
  assert.match(unconfiguredCall.body.error, /use ride chat/i, 'clear fallback when calling is not set up');
  const savedDaily = process.env.DAILY_API_KEY;
  const savedFetch = global.fetch;
  try {
    process.env.DAILY_API_KEY = 'daily-test-key';
    const calls = [];
    global.fetch = async (url, init) => {
      if (!String(url).startsWith('https://api.daily.co/')) return savedFetch(url, init);
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/rooms')) {
        const body = JSON.parse(init.body);
        assert.equal(body.privacy, 'private');
        assert.equal(body.properties.max_participants, 2);
        assert.equal(body.properties.start_video_off, true);
        assert.ok(!('enable_video' in body.properties), 'Daily has no enable_video room property');
        assert.ok(!('enable_recording' in body.properties), 'enable_recording is a mode string, not boolean');
        return { ok: true, json: async () => ({ name: body.name, url: `https://pryder.daily.co/${body.name}` }) };
      }
      if (String(url).endsWith('/meeting-tokens')) {
        const body = JSON.parse(init.body);
        assert.ok(body.properties.room_name.startsWith('pryder-'));
        assert.equal(body.properties.start_video_off, true);
        return { ok: true, json: async () => ({ token: `meeting-token-${body.properties.user_id}` }) };
      }
      if (init.method === 'GET') return { ok: true, json: async () => ({ name: String(url).split('/').pop(), url: 'https://pryder.daily.co/x' }) };
      if (init.method === 'DELETE') return { ok: true, json: async () => ({}) };
      throw new Error(`Unexpected Daily API request: ${url}`);
    };
    const callStarted = await api('POST', `/api/rides/${rideId}/call`, {}, rider);
    assert.equal(callStarted.status, 200);
    assert.equal(callStarted.body.startedByMe, true);
    assert.equal(callStarted.body.status, 'ringing');
    assert.match(callStarted.body.url, /^https:\/\/pryder\.daily\.co\//);
    assert.match(callStarted.body.token, /^meeting-token-/);
    const driverJoined = await api('POST', `/api/rides/${rideId}/call`, {}, carDriver);
    assert.equal(driverJoined.status, 200);
    assert.equal(driverJoined.body.startedByMe, false);
    assert.equal(driverJoined.body.url, callStarted.body.url, 'both ride participants join the same private room');
    assert.equal(calls.filter(x => x.url.endsWith('/rooms')).length, 1, 'one room is created for the call');
    assert.equal(calls.filter(x => x.url.endsWith('/meeting-tokens')).length, 2, 'each participant receives an individual token');
    assert.equal((await api('POST', `/api/rides/${rideId}/call/end`, {}, rider)).status, 200);
  } finally {
    global.fetch = savedFetch;
    if (savedDaily === undefined) delete process.env.DAILY_API_KEY; else process.env.DAILY_API_KEY = savedDaily;
  }
  const sent = await api('POST', `/api/rides/${rideId}/messages`, { message: 'I am at the pickup point.' }, rider);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.message, 'I am at the pickup point.');
  const inbox = await api('GET', `/api/rides/${rideId}/messages`, undefined, carDriver);
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.messages.length, 1);
  assert.equal(inbox.body.messages[0].senderRole, 'rider');
  assert.equal((await api('POST', `/api/rides/${rideId}/messages`, { message: '   ' }, carDriver)).status, 400);

  // order of steps is enforced
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: active.pin }, carDriver)).status, 409);
  assert.equal((await api('POST', `/api/rides/${rideId}/arrived`, {}, carDriver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: '0000' === active.pin ? '1111' : '0000' }, carDriver)).status, 400);
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: active.pin }, carDriver)).status, 200);

  // cannot go offline mid-ride
  assert.equal((await api('POST', '/api/driver/status', { online: false }, carDriver)).status, 409);

  assert.equal((await api('POST', `/api/rides/${rideId}/complete`, {}, carDriver)).body.ride.status, 'completed');
  assert.equal((await api('GET', '/api/rides/active', undefined, rider)).body.ride, null);

  // rating updates the driver's average once
  assert.equal((await api('POST', `/api/rides/${rideId}/rate`, { stars: 6 }, rider)).status, 400);
  assert.equal((await api('POST', `/api/rides/${rideId}/rate`, { stars: 5, comment: 'Great' }, rider)).status, 200);
  assert.equal((await api('POST', `/api/rides/${rideId}/rate`, { stars: 1 }, rider)).status, 409);
  assert.equal((await api('GET', '/api/me', undefined, carDriver)).body.user.rating, 5);

  const earnings = (await api('GET', '/api/driver/earnings', undefined, carDriver)).body;
  assert.equal(earnings.total.rides, 1);
  assert.equal(earnings.total.gross, fare);
  assert.equal(earnings.total.net, Math.round(fare * 0.95));
  assert.equal(earnings.today.rides, 1);

  assert.equal((await api('GET', '/api/rides/history', undefined, rider)).body.rides.length, 1);
  assert.equal((await api('GET', '/api/rides/history', undefined, carDriver)).body.rides.length, 1);
});

test('only female riders can request female-only matching; only female drivers can see and accept it', async () => {
  const maleRider = (await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Male Rider', phone: nextPhone(), email: nextEmail(), password: 'secret1', gender: 'male' })).body.token;
  const femaleRider = (await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Female Rider', phone: nextPhone(), email: nextEmail(), password: 'secret1', gender: 'female' })).body.token;
  const maleDriver = await signupDriver('bike', 'Male Driver');
  const femaleDriver = await signupDriver('bike', 'Female Driver', 'female');
  for (const token of [maleDriver, femaleDriver]) {
    assert.equal((await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, token)).status, 200);
  }
  assert.equal((await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON, preferredDriverGender: 'female' }, maleRider)).status, 403);
  const request = await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON, preferredDriverGender: 'female' }, femaleRider);
  assert.equal(request.status, 201);
  const maleQueue = await api('GET', '/api/driver/requests', undefined, maleDriver);
  const femaleQueue = await api('GET', '/api/driver/requests', undefined, femaleDriver);
  assert.equal(maleQueue.body.requests.some(r => r.id === request.body.ride.id), false);
  assert.equal(femaleQueue.body.requests.some(r => r.id === request.body.ride.id), true);
  assert.equal((await api('POST', `/api/rides/${request.body.ride.id}/accept`, {}, maleDriver)).status, 403);
  assert.equal((await api('POST', `/api/rides/${request.body.ride.id}/accept`, {}, femaleDriver)).status, 200);
});

test('rider can cancel a request', async () => {
  const rider = await signupRider();
  const driver = await signupDriver('rickshaw');
  await api('POST', '/api/driver/status', { online: true }, driver);
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'rickshaw', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  assert.equal((await api('POST', `/api/rides/${ride.id}/cancel`, {}, rider)).body.status, 'cancelled');
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, driver)).status, 409);
  assert.equal((await api('POST', `/api/rides/${ride.id}/cancel`, {}, rider)).status, 409);
});

test('driver cancel puts the ride back for other drivers', async () => {
  const rider = await signupRider();
  const first = await signupDriver('bike', 'First');
  const second = await signupDriver('bike', 'Second');
  await api('POST', '/api/driver/status', { online: true }, first);
  await api('POST', '/api/driver/status', { online: true }, second);
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;

  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, first)).status, 200);
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, second)).status, 409); // already taken
  assert.equal((await api('POST', `/api/rides/${ride.id}/cancel`, {}, first)).body.status, 'requested');

  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, first)).status, 403); // cannot re-take
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, second)).status, 200);
  assert.equal((await api('GET', '/api/rides/active', undefined, rider)).body.ride.driver.name, 'Second');
});

test('strangers cannot read someone else\'s ride', async () => {
  const rider = await signupRider();
  const other = await signupRider();
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  assert.equal((await api('GET', `/api/rides/${ride.id}`, undefined, other)).status, 404);
  assert.equal((await api('GET', `/api/rides/${ride.id}`, undefined, rider)).status, 200);
});

test('unaccepted requests expire', async () => {
  const quick = http.createServer(createApp(new Store(':memory:'), { requestTtlMs: 30, geo: createOfflineGeo() }));
  await new Promise((r) => quick.listen(0, r));
  const url = `http://127.0.0.1:${quick.address().port}`;
  const call = async (method, path, body, token) =>
    (await fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    })).json();
  const { token } = await call('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Zed Ali', phone: '03111234567', email: nextEmail(), password: 'secret1', gender: 'male' });
  const { ride } = await call('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, token);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await call('GET', `/api/rides/${ride.id}`, undefined, token)).ride.status, 'cancelled');
  quick.close();
});

test('wallet payment reference is captured only after a completed ride', async () => {
  const rider = await signupRider('Wallet Rider');
  const driver = await signupDriver('car', 'Wallet Driver');
  const created = await api('POST', '/api/rides', {
    vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, paymentMethod: 'jazzcash',
  }, rider);
  assert.equal(created.status, 201);
  const ride = created.body.ride;
  assert.equal(ride.paymentMethod, 'jazzcash');
  assert.equal(ride.paymentStatus, 'unpaid');
  assert.equal((await api('POST', `/api/rides/${ride.id}/payment-reference`, { reference: 'JC12345678' }, rider)).status, 409);
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, driver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${ride.id}/arrived`, {}, driver)).status, 200);
  const activeRide = await api('GET', `/api/rides/${ride.id}`, undefined, rider);
  assert.equal((await api('POST', `/api/rides/${ride.id}/start`, { pin: activeRide.body.ride.pin }, driver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${ride.id}/complete`, {}, driver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${ride.id}/payment-reference`, { reference: 'JC12345678' }, rider)).status, 200);
  const after = await api('GET', `/api/rides/${ride.id}`, undefined, rider);
  assert.equal(after.body.ride.paymentStatus, 'pending_review');
  assert.equal(after.body.ride.paymentReference, 'JC12345678');
});

test('driver receives one confirmation notification after JazzCash and Easypaisa payments are verified', async () => {
  pushMessages.length = 0;
  const driver = await signupDriver('car', 'Payment Driver');
  const deviceToken = 'test-fcm-token-driver-12345678901234567890';
  assert.equal((await api('POST', '/api/devices', { token: deviceToken, platform: 'android' }, driver)).status, 200);

  for (const [paymentMethod, provider, reference] of [
    ['easypaisa', 'Easypaisa', 'EP12345679'],
    ['jazzcash', 'JazzCash', 'JC12345679'],
  ]) {
    const rider = await signupRider(`${provider} Payment Rider`);
    const created = await api('POST', '/api/rides', {
      vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, paymentMethod,
    }, rider);
    const rideId = created.body.ride.id;
    await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
    assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, driver)).status, 200);
    assert.equal((await api('POST', `/api/rides/${rideId}/arrived`, {}, driver)).status, 200);
    const active = (await api('GET', `/api/rides/${rideId}`, undefined, rider)).body.ride;
    assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: active.pin }, driver)).status, 200);
    assert.equal((await api('POST', `/api/rides/${rideId}/complete`, {}, driver)).status, 200);
    assert.equal((await api('POST', `/api/rides/${rideId}/payment-reference`, { reference }, rider)).status, 200);

    const confirmed = await api('POST', `/api/admin/rides/${rideId}/payment`, { status: 'paid' }, adminToken);
    assert.equal(confirmed.status, 200);
    const alert = pushMessages.find((message) =>
      message.token === deviceToken && message.data?.type === 'payment_confirmed' && message.data?.rideId === rideId);
    assert.ok(alert, `${provider} confirmation must notify the assigned driver`);
    assert.equal(alert.title, 'Passenger payment confirmed');
    assert.match(alert.body, new RegExp(`${provider} payment of PKR`));
    assert.match(alert.body, /settled separately/);

    // Repeated admin saves must not send duplicate success alerts.
    assert.equal((await api('POST', `/api/admin/rides/${rideId}/payment`, { status: 'paid' }, adminToken)).status, 200);
    assert.equal(pushMessages.filter((message) =>
      message.token === deviceToken && message.data?.type === 'payment_confirmed' && message.data?.rideId === rideId).length, 1);
  }
});
test('driver and rider can negotiate a fare and only an accepted offer changes the fare', async () => {
  const rider = await signupRider('Fare Rider');
  const driver = await signupDriver('car', 'Fare Driver');
  const created = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider);
  const rideId = created.body.ride.id;
  const baseFare = created.body.ride.fare;
  assert.equal(created.body.ride.baseFare, baseFare);
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
  assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, driver)).status, 200);

  const proposedFare = baseFare + 100;
  const proposed = await api('POST', `/api/rides/${rideId}/fare-negotiation`, { action: 'propose', amount: proposedFare }, driver);
  assert.equal(proposed.status, 200);
  assert.equal(proposed.body.ride.fare, baseFare, 'fare must not change before rider approval');
  assert.equal(proposed.body.ride.fareNegotiation.amount, proposedFare);
  const riderView = await api('GET', `/api/rides/${rideId}`, undefined, rider);
  assert.equal(riderView.body.ride.fareNegotiation.amount, proposedFare, 'rider sees driver offer');

  const counterFare = baseFare + 50;
  const counter = await api('POST', `/api/rides/${rideId}/fare-negotiation`, { action: 'counter', amount: counterFare }, rider);
  assert.equal(counter.status, 200);
  assert.equal(counter.body.ride.fare, baseFare);
  assert.equal(counter.body.ride.fareNegotiation.offeredBy, 'rider');
  const accepted = await api('POST', `/api/rides/${rideId}/fare-negotiation`, { action: 'accept' }, driver);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.ride.fare, counterFare);
  assert.equal(accepted.body.ride.earning, Math.round(counterFare * 0.95));
  assert.equal(accepted.body.ride.fareNegotiation.status, 'accepted');

  await api('POST', `/api/rides/${rideId}/arrived`, {}, driver);
  const pin = (await api('GET', `/api/rides/${rideId}`, undefined, rider)).body.ride.pin;
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin }, driver)).status, 200);
});

test('riders can manage trusted contacts and share a private live location during a ride', async () => {
  const rider = await signupRider('Trusted Rider');
  const driver = await signupDriver('car', 'Trusted Test Driver');
  const added = await api('POST', '/api/me/trusted-contacts', { name: 'Emergency Contact', phone: nextPhone() }, rider);
  assert.equal(added.status, 200);
  assert.equal(added.body.contacts.length, 1);
  const contact = added.body.contacts[0];
  assert.equal((await api('GET', '/api/me/trusted-contacts', undefined, rider)).body.contacts.length, 1);
  assert.equal((await api('GET', '/api/me/trusted-contacts', undefined, driver)).status, 403);

  const requested = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider);
  const rideId = requested.body.ride.id;
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
  await api('POST', `/api/rides/${rideId}/accept`, {}, driver);
  const active = (await api('GET', '/api/rides/active', undefined, rider)).body.ride;
  await api('POST', `/api/rides/${rideId}/arrived`, {}, driver);
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: active.pin }, driver)).status, 200);

  const started = await api('POST', `/api/rides/${rideId}/share/start`, { contactIds: [contact.id] }, rider);
  assert.equal(started.status, 200);
  const shareUrl = new URL(started.body.shareUrl);
  const token = shareUrl.pathname.split('/').pop();
  assert.ok(token.length >= 30);
  assert.equal((await api('GET', `/api/public/ride-share/${token}`)).body.active, true);
  const sharePage = await fetch(base + shareUrl.pathname);
  assert.equal(sharePage.status, 200);
  assert.match(sharePage.headers.get('content-type'), /text\/html/);
  assert.equal((await api('POST', `/api/rides/${rideId}/share/location`, { lat: SADDAR.lat, lng: SADDAR.lng }, driver)).status, 403);
  assert.equal((await api('POST', `/api/rides/${rideId}/share/location`, { lat: SADDAR.lat, lng: SADDAR.lng }, rider)).status, 200);
  const publicLocation = await api('GET', `/api/public/ride-share/${token}`);
  assert.equal(publicLocation.body.location.lat, SADDAR.lat);
  assert.equal(publicLocation.body.location.lng, SADDAR.lng);

  assert.equal((await api('POST', `/api/rides/${rideId}/share/stop`, {}, rider)).status, 200);
  assert.equal((await api('GET', `/api/public/ride-share/${token}`)).body.active, false);
  assert.equal((await api('POST', `/api/me/trusted-contacts/${contact.id}/delete`, {}, rider)).body.contacts.length, 0);
});

test('login accepts formatted CNIC and verified-email password recovery is one-time', async () => {
  const { hashPassword } = require('../src/auth');
  const recoveryStore = new Store(':memory:');
  const recoveryPhone = '03009990000';
  const recoveryCnic = '4210101234567';
  const email = 'recovery@example.test';
  const { createHash, randomBytes } = require('node:crypto');
  const rawToken = randomBytes(32).toString('base64url');
  recoveryStore.data.users.push({
    id: '00000000-0000-4000-8000-000000000123', role: 'rider', name: 'Recovery User',
    phone: recoveryPhone, cnicNumber: recoveryCnic, email, emailVerified: true,
    passwordHash: hashPassword('oldpass1'), createdAt: new Date().toISOString(),
    passwordResetTokenHash: createHash('sha256').update(rawToken).digest('hex'),
    passwordResetExpiresAt: Date.now() + 30 * 60 * 1000,
  });
  const recoveryServer = http.createServer(createApp(recoveryStore, { geo: createOfflineGeo() }));
  await new Promise((resolve) => recoveryServer.listen(0, resolve));
  const recoveryBase = `http://127.0.0.1:${recoveryServer.address().port}`;
  async function recoveryApi(method, path, body) {
    const response = await fetch(recoveryBase + path, {
      method, headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    return { status: response.status, body: await response.json() };
  }
  try {
    const cnicLogin = await recoveryApi('POST', '/api/auth/login', { identity: '42101-0123456-7', password: 'oldpass1' });
    assert.equal(cnicLogin.status, 200);
    const reset = await recoveryApi('POST', '/api/auth/password/email-reset', { token: rawToken, newPassword: 'newpass2' });
    assert.equal(reset.status, 200);
    assert.equal(recoveryStore.data.passwordRecoveryEvents.length, 1);
    assert.equal(recoveryStore.data.users[0].passwordResetCount, 1);
    assert.equal((await recoveryApi('POST', '/api/auth/password/email-reset', { token: rawToken, newPassword: 'anotherpass' })).status, 401);
    assert.equal((await recoveryApi('POST', '/api/auth/login', { identity: recoveryPhone, password: 'oldpass1' })).status, 401);
    assert.equal((await recoveryApi('POST', '/api/auth/login', { identity: recoveryPhone, password: 'newpass2' })).status, 200);
    const unverified = await recoveryApi('POST', '/api/auth/password/forgot/start', { email: 'notverified@example.test' });
    assert.equal(unverified.status, 200);
    assert.match(unverified.body.message, /If this verified email is registered/);
  } finally { await new Promise((resolve) => recoveryServer.close(resolve)); }
});

// ---------- driver decline, two-way ratings with comments, chat pictures, completed-ride count ----------

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function completedTrip(vehicleType = 'bike') {
  const rider = await signupRider('Rate Rider');
  const driver = await signupDriver(vehicleType, 'Rate Driver');
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
  const { ride } = (await api('POST', '/api/rides', { vehicleType, pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  const accepted = (await api('POST', `/api/rides/${ride.id}/accept`, {}, driver)).body.ride;
  return { rider, driver, ride, accepted };
}

async function finishTrip({ rider, driver, ride }) {
  const pin = (await api('GET', '/api/rides/active', undefined, rider)).body.ride.pin;
  await api('POST', `/api/rides/${ride.id}/arrived`, {}, driver);
  await api('POST', `/api/rides/${ride.id}/start`, { pin }, driver);
  assert.equal((await api('POST', `/api/rides/${ride.id}/complete`, {}, driver)).status, 200);
}

test('driver can decline a request: it disappears for them but stays open for other drivers', async () => {
  const rider = await signupRider();
  const first = await signupDriver('rickshaw', 'Decliner');
  const second = await signupDriver('rickshaw', 'Taker');
  await api('POST', '/api/driver/status', { online: true }, first);
  await api('POST', '/api/driver/status', { online: true }, second);
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'rickshaw', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  assert.equal((await api('GET', '/api/driver/requests', undefined, first)).body.requests.some((r) => r.id === ride.id), true);

  assert.equal((await api('POST', `/api/rides/${ride.id}/decline`, {}, rider)).status, 403); // riders cannot decline
  assert.equal((await api('POST', `/api/rides/${ride.id}/decline`, {}, first)).status, 200);
  assert.equal((await api('GET', '/api/driver/requests', undefined, first)).body.requests.some((r) => r.id === ride.id), false);
  assert.equal((await api('GET', '/api/driver/requests', undefined, second)).body.requests.some((r) => r.id === ride.id), true);
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, first)).status, 403);
  assert.equal((await api('POST', `/api/rides/${ride.id}/accept`, {}, second)).status, 200);
  assert.equal((await api('POST', `/api/rides/${ride.id}/decline`, {}, second)).status, 409); // already taken
});

test('rider sees how many rides the driver has completed', async () => {
  const trip = await completedTrip();
  const before = (await api('GET', '/api/rides/active', undefined, trip.rider)).body.ride;
  assert.equal(before.driver.completedRides, 0);
  await finishTrip(trip);

  const rider2 = await signupRider('Second Rider');
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, trip.driver);
  const next = (await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON }, rider2)).body.ride;
  await api('POST', `/api/rides/${next.id}/accept`, {}, trip.driver);
  const view = (await api('GET', '/api/rides/active', undefined, rider2)).body.ride;
  assert.equal(view.driver.completedRides, 1);
});

test('driver can rate the rider with a comment; both ratings are private and update averages', async () => {
  const trip = await completedTrip();
  // cannot rate before the trip is completed
  assert.equal((await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 5 }, trip.driver)).status, 409);
  await finishTrip(trip);

  assert.equal((await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 0 }, trip.driver)).status, 400);
  const stranger = await signupRider('Stranger');
  assert.equal((await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 5 }, stranger)).status, 404);

  const driverRated = await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 4, comment: '  Polite and on time  ' }, trip.driver);
  assert.equal(driverRated.status, 200);
  assert.equal(driverRated.body.ride.rating.stars, 4);
  assert.equal(driverRated.body.ride.rating.comment, 'Polite and on time');
  assert.equal((await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 1 }, trip.driver)).status, 409); // only once

  const riderRated = await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 5, comment: 'Smooth ride' }, trip.rider);
  assert.equal(riderRated.status, 200);
  assert.equal(riderRated.body.ride.rating.comment, 'Smooth ride');
  assert.equal('riderRating' in riderRated.body.ride, false, 'a rider never sees what the driver wrote about them');
  assert.equal((await api('POST', `/api/rides/${trip.ride.id}/rate`, { stars: 1 }, trip.rider)).status, 409);

  // each side only sees the rating they gave
  const driverView = (await api('GET', `/api/rides/${trip.ride.id}`, undefined, trip.driver)).body.ride;
  assert.equal(driverView.rating.comment, 'Polite and on time');

  assert.equal((await api('GET', '/api/me', undefined, trip.driver)).body.user.rating, 5); // rated by rider
  assert.equal((await api('GET', '/api/me', undefined, trip.driver)).body.user.completedRides, 1);
  // the rider's own average is now available to the next driver
  const rider2Driver = await signupDriver('bike', 'Next Driver');
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, rider2Driver);
  const again = (await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON }, trip.rider)).body.ride;
  const accepted = (await api('POST', `/api/rides/${again.id}/accept`, {}, rider2Driver)).body.ride;
  assert.equal(accepted.rider.rating, 4);
  assert.equal(accepted.rider.ratingCount, 1);
});

test('ride chat accepts pictures, rejects bad ones, and removes them after the trip', async () => {
  const trip = await completedTrip();
  const url = `/api/rides/${trip.ride.id}/messages`;

  assert.equal((await api('POST', url, { image: 'data:text/html;base64,AAAA' }, trip.rider)).status, 400);
  assert.equal((await api('POST', url, { image: 'not-an-image' }, trip.rider)).status, 400);
  const huge = 'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024, 1).toString('base64');
  assert.equal((await api('POST', url, { image: huge }, trip.rider)).status, 400);

  const sent = await api('POST', url, { message: 'I am by the blue gate', image: TINY_PNG }, trip.rider);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.hasImage, true);
  assert.equal('image' in sent.body.message, false);
  const pictureOnly = await api('POST', url, { image: TINY_PNG }, trip.driver);
  assert.equal(pictureOnly.status, 200);

  const list = (await api('GET', url, undefined, trip.driver)).body.messages;
  assert.equal(list.length, 2);
  assert.ok(list.every((m) => m.hasImage === true && !('image' in m)), 'the list never carries picture data');

  const one = await api('GET', `${url}/${sent.body.message.id}/image`, undefined, trip.driver);
  assert.equal(one.status, 200);
  assert.equal(one.body.image, TINY_PNG);
  const stranger = await signupRider('Nosy');
  assert.equal((await api('GET', `${url}/${sent.body.message.id}/image`, undefined, stranger)).status, 404);

  await finishTrip(trip);
  // chat is closed once the trip is over
  assert.equal((await api('GET', url, undefined, trip.driver)).status, 409);
});


test('manual Raast customer payment is verified by admin before driver payout', async () => {
  const rider = await signupRider('Raast Customer');
  const driver = await signupDriver('bike', 'Raast Driver');
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver);
  const created = await api('POST', '/api/rides', { vehicleType: 'bike', pickup: SADDAR, dropoff: CLIFTON, paymentMethod: 'jazzcash' }, rider);
  assert.equal(created.status, 201);
  const rideId = created.body.ride.id;
  const fare = created.body.ride.fare;
  assert.equal((await api('POST', `/api/rides/${rideId}/accept`, {}, driver)).status, 200);
  const activeForRider = (await api('GET', '/api/rides/active', undefined, rider)).body.ride;
  assert.ok(activeForRider.pin, 'rider receives the trip PIN after driver acceptance');
  assert.equal((await api('POST', `/api/rides/${rideId}/arrived`, {}, driver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${rideId}/start`, { pin: activeForRider.pin }, driver)).status, 200);
  assert.equal((await api('POST', `/api/rides/${rideId}/complete`, {}, driver)).status, 200);

  const reference = 'RAAST12345678';
  const submitted = await api('POST', `/api/rides/${rideId}/payment-reference`, { reference }, rider);
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.paymentStatus, 'pending_review');
  assert.equal((await api('GET', '/api/admin/rides', undefined, adminToken)).body.rides.find(r => r.id === rideId).paymentStatus, 'pending_review');

  const verified = await api('POST', `/api/admin/rides/${rideId}/payment`, { status: 'paid', note: 'Verified in merchant account' }, adminToken);
  assert.equal(verified.status, 200);
  assert.equal(verified.body.driverPayoutStatus, 'pending');

  const earnings = (await api('GET', '/api/driver/earnings', undefined, driver)).body;
  assert.equal(earnings.payouts.pending, Math.round(fare * 0.95));
  assert.equal(earnings.payouts.paid, 0);

  const payout = await api('POST', `/api/admin/rides/${rideId}/payout`, { reference: 'DRVPAY123456' }, adminToken);
  assert.equal(payout.status, 200);
  assert.equal(payout.body.driverPayoutStatus, 'paid');
  assert.equal(payout.body.amount, Math.round(fare * 0.95));
  assert.equal((await api('POST', `/api/admin/rides/${rideId}/payout`, { reference: 'DRVPAY123456' }, adminToken)).status, 409);

  const after = (await api('GET', '/api/driver/earnings', undefined, driver)).body;
  assert.equal(after.payouts.pending, 0);
  assert.equal(after.payouts.paid, Math.round(fare * 0.95));
});
