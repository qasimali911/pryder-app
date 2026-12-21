'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');
const { createPush } = require('../src/push');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
let cnicCounter = 0;
function nextCnic() { cnicCounter += 1; return String(4210100000000 + cnicCounter); }
const NO_WS = typeof WebSocket === 'undefined' ? 'needs Node 22+ (global WebSocket client)' : false;

// ---------- test server helpers ----------

function fakePush() {
  return {
    enabled: true,
    calls: [],
    result: () => 'ok',
    async send(token, note) {
      this.calls.push({ token, ...note });
      return this.result(token);
    },
  };
}

async function startServer(t, options = {}) {
  const push = fakePush();
  const app = createApp(new Store(':memory:'), { geo: createOfflineGeo(), push, adminUsername: 'testadmin', adminPassword: 'a-very-long-test-password', ...options });
  const server = http.createServer(app);
  app.attach(server);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let n = 0;
  const adminLoginRes = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'testadmin', password: 'a-very-long-test-password' }) });
  const adminToken = (await adminLoginRes.json()).token;

  async function api(method, path, body, token) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    return { status: res.status, body: await res.json() };
  }
  const phone = () => `0302${String(3000000 + ++n)}`;
  const rider = async () =>
    (await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Rt Rider', phone: phone(), email: `rt-rider-${n}@example.com`, password: 'secret1', gender: 'male' })).body.token;
  const driver = async (vehicleType = 'car', online = true, at = SADDAR) => {
    const cnicNumber = nextCnic();
    const registered = await api('POST', '/api/auth/register', {
      role: 'driver', cnicNumber, name: 'Dt Driver', phone: phone(), email: `rt-driver-${n}@example.com`, password: 'secret1', gender: 'female',
      vehicleType, vehicleNumber: 'RT-123', licenseNumber: 'LIC12345',
    });
    const token = registered.body.token;
    const image = 'data:image/png;base64,aGVsbG8=';
    await api('POST', '/api/driver/documents', { cnicNumber, documents: { cnicFront: image, cnicBack: image, license: image, vehicleRegistration: image } }, token);
    await api('POST', `/api/admin/drivers/${registered.body.user.id}/verification`, { status: 'approved' }, adminToken);
    if (online) await api('POST', '/api/driver/status', { online: true, lat: at.lat, lng: at.lng }, token);
    return token;
  };
  const registerDevice = (token, name) => api('POST', '/api/devices', { token: `fcm-token-${name}-xxxxxxxxxxxxxxxxxxxx`, platform: 'android' }, token);

  function connect(token, { auth = true } = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
      const client = { ws, inbox: [], waiters: [], closed: null };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        const i = client.waiters.findIndex((w) => w.pred(msg));
        if (i >= 0) {
          const [w] = client.waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else client.inbox.push(msg);
      };
      ws.onclose = (e) => {
        client.closed = e.code;
        client.waiters.splice(0).forEach((w) => { clearTimeout(w.timer); w.resolve(null); });
      };
      ws.onerror = () => {};
      ws.onopen = async () => {
        if (auth) ws.send(JSON.stringify({ type: 'auth', token }));
        // wait for ready (or a close)
        const first = await client.next((m) => m.type === 'ready', 1000);
        client.first = first;
        resolve(client);
      };
      client.next = (pred, ms = 1000) => {
        const i = client.inbox.findIndex(pred);
        if (i >= 0) return Promise.resolve(client.inbox.splice(i, 1)[0]);
        if (client.closed !== null) return Promise.resolve(null);
        return new Promise((res) => {
          const w = { pred, resolve: res, timer: setTimeout(() => { client.waiters.splice(client.waiters.indexOf(w), 1); res(null); }, ms) };
          client.waiters.push(w);
        });
      };
      // true when nothing matching arrives within ms
      client.silent = async (pred = () => true, ms = 150) => (await client.next(pred, ms)) === null;
      setTimeout(() => reject(new Error('websocket did not open')), 3000);
    });
  }

  const close = () => { app.close(); server.closeAllConnections?.(); server.close(); };
  t.after(close);
  return { app, push, api, base, rider, driver, registerDevice, connect };
}

const type = (t) => (m) => m.type === t;

// ---------- WebSocket basics ----------

test('websocket: auth, heartbeat (incl. a long 16-bit-length frame) and bad tokens', { skip: NO_WS }, async (t) => {
  const s = await startServer(t);
  const token = await s.rider();

  const ok = await s.connect(token);
  assert.equal(ok.first.type, 'ready');
  ok.ws.send(JSON.stringify({ type: 'ping', pad: 'x'.repeat(300) })); // forces the 126-byte length form
  assert.equal((await ok.next(type('pong'))).type, 'pong');

  const bad = await s.connect('not-a-token').catch(() => null);
  assert.equal(bad.first, null);
  assert.equal(bad.closed, 4401);

  const big = await s.connect(token);
  big.ws.send('x'.repeat(20 * 1024)); // over the 16 KB limit
  await big.next(() => false, 300);
  assert.equal(big.closed, 1009);

  assert.equal(s.app.hub.connections >= 1, true);
  ok.ws.close();
});

test('websocket: a plain HTTP request to /ws is refused', async (t) => {
  const s = await startServer(t);
  const res = await fetch(`${s.base}/ws`);
  assert.equal(res.status, 404); // not an upgrade: handled as a normal (unknown) route
});

// ---------- instant updates ----------

test('new requests reach only matching online drivers, instantly, with a push', { skip: NO_WS }, async (t) => {
  const s = await startServer(t);
  const car = await s.driver('car');
  const bike = await s.driver('bike');
  const offlineCar = await s.driver('car', false);
  const farCar = await s.driver('car', true, { lat: 31.5104, lng: 74.343 }); // Lahore, 1000 km away
  const rider = await s.rider();
  for (const [t, name] of [[car, 'car'], [bike, 'bike'], [offlineCar, 'offline'], [farCar, 'far']]) await s.registerDevice(t, name);

  const wsCar = await s.connect(car);
  const wsBike = await s.connect(bike);
  const wsOffline = await s.connect(offlineCar);
  const wsFar = await s.connect(farCar);

  const created = await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider);
  assert.equal(created.status, 201);

  assert.equal((await wsCar.next(type('requests_changed'))).type, 'requests_changed');
  for (const other of [wsBike, wsOffline, wsFar]) assert.equal(await other.silent(type('requests_changed')), true);

  assert.equal(s.push.calls.length, 1);
  assert.match(s.push.calls[0].token, /fcm-token-car-/);
  assert.equal(s.push.calls[0].title, 'New car ride request');
  assert.match(s.push.calls[0].body, /Saddar to Clifton/);
  assert.equal(s.push.calls[0].data.type, 'new_request');
});

test('accept, arrive, start, complete: rider is nudged and notified, other drivers refresh', { skip: NO_WS }, async (t) => {
  const s = await startServer(t);
  const a = await s.driver('car');
  const b = await s.driver('car');
  const rider = await s.rider();
  await s.registerDevice(rider, 'rider');
  const wsRider = await s.connect(rider);
  const wsB = await s.connect(b);

  const { ride } = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  await wsB.next(type('requests_changed')); // the new request
  s.push.calls.length = 0;

  await s.api('POST', `/api/rides/${ride.id}/accept`, {}, a);
  const upd = await wsRider.next(type('ride_update'));
  assert.equal(upd.rideId, ride.id);
  assert.equal(upd.status, undefined); // nudges never carry ride data
  assert.equal((await wsB.next(type('requests_changed'))).type, 'requests_changed'); // request is gone
  assert.equal(s.push.calls[0].title, 'Driver found');

  await s.api('POST', `/api/rides/${ride.id}/arrived`, {}, a);
  await wsRider.next(type('ride_update'));
  const arrivedPush = s.push.calls.find((c) => c.title === 'Your driver has arrived');
  assert.ok(arrivedPush);
  const pin = (await s.api('GET', `/api/rides/${ride.id}`, undefined, rider)).body.ride.pin;
  assert.equal(JSON.stringify(arrivedPush).includes(pin), false, 'the PIN must never be sent in a notification');

  await s.api('POST', `/api/rides/${ride.id}/start`, { pin }, a);
  assert.equal((await wsRider.next(type('ride_update'))).rideId, ride.id);
  await s.api('POST', `/api/rides/${ride.id}/complete`, {}, a);
  await wsRider.next(type('ride_update'));
  assert.ok(s.push.calls.some((c) => c.title === 'Trip complete' && /PKR \d+/.test(c.body)));
});

test('cancellations: rider cancel tells the driver, driver cancel re-announces the request', { skip: NO_WS }, async (t) => {
  const s = await startServer(t);
  const a = await s.driver('car');
  const b = await s.driver('car');
  const rider = await s.rider();
  await s.registerDevice(a, 'a');
  await s.registerDevice(rider, 'rider');
  const wsA = await s.connect(a);
  const wsB = await s.connect(b);
  const wsRider = await s.connect(rider);

  // driver cancels: rider is told, and only the OTHER driver gets the request again
  const first = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body.ride;
  await s.api('POST', `/api/rides/${first.id}/accept`, {}, a);
  await wsRider.next(type('ride_update'));
  wsA.inbox.length = 0;
  wsB.inbox.length = 0;
  s.push.calls.length = 0;
  await s.api('POST', `/api/rides/${first.id}/cancel`, {}, a);
  assert.equal((await wsRider.next(type('ride_update'))).rideId, first.id);
  assert.ok(s.push.calls.some((c) => c.title === 'Your driver cancelled'));
  assert.equal((await wsB.next(type('requests_changed'))).type, 'requests_changed');
  assert.equal(await wsA.silent(type('requests_changed')), true); // the driver who cancelled is excluded

  // rider cancels after another driver accepted: that driver is told
  await s.api('POST', `/api/rides/${first.id}/accept`, {}, b);
  await wsRider.next(type('ride_update'));
  const wsB2 = wsB;
  wsB2.inbox.length = 0;
  await s.api('POST', `/api/rides/${first.id}/cancel`, {}, rider);
  assert.equal((await wsB2.next(type('ride_update'))).rideId, first.id);
});

test('unaccepted requests expire on a timer and the rider is told without polling', { skip: NO_WS }, async (t) => {
  const s = await startServer(t, { requestTtlMs: 30, sweepMs: 20 });
  const rider = await s.rider();
  await s.registerDevice(rider, 'rider');
  const wsRider = await s.connect(rider);
  const { ride } = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  const msg = await wsRider.next(type('ride_update'), 1500);
  assert.equal(msg.rideId, ride.id);
  assert.ok(s.push.calls.some((c) => c.title === 'No driver found'));
  assert.equal((await s.api('GET', `/api/rides/${ride.id}`, undefined, rider)).body.ride.status, 'cancelled');
});

test('rider receives one distinct approaching alert when the assigned driver is within 500 metres', async (t) => {
  const s = await startServer(t);
  const d = await s.driver('car'); // test driver starts at the pickup coordinates
  const rider = await s.rider();
  await s.registerDevice(rider, 'approach-rider');
  const { ride } = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  await s.api('POST', `/api/rides/${ride.id}/accept`, {}, d);
  const approaching = s.push.calls.filter((c) => c.data.type === 'driver_approaching');
  assert.equal(approaching.length, 1);
  assert.equal(approaching[0].title, 'Your driver is approaching');
  assert.match(approaching[0].body, /500 metres/);
  // More GPS updates inside the geofence must not produce repeated approach alerts.
  await s.api('POST', '/api/driver/location', { lat: SADDAR.lat + 0.001, lng: SADDAR.lng }, d);
  assert.equal(s.push.calls.filter((c) => c.data.type === 'driver_approaching').length, 1);
});

test('driver movement nudges the rider, at most once per throttle window', { skip: NO_WS }, async (t) => {
  // Shrink the production 3s throttle so the after-window case stays fast.
  const throttleMs = 600;
  const s = await startServer(t, { moveNudgeMs: throttleMs });
  const d = await s.driver('car');
  const rider = await s.rider();
  const wsRider = await s.connect(rider);
  const { ride } = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, rider)).body;
  await s.api('POST', `/api/rides/${ride.id}/accept`, {}, d);
  // Accepting pings the rider, and the async ETA-route refresh pings again
  // when it resolves. Drain every pending ride_update until the socket is
  // quiet, so only movement nudges can satisfy the assertions below —
  // otherwise a late ETA ping lands in the silent() window and looks like
  // a throttle failure.
  for (let i = 0; i < 20 && (await wsRider.next(type('ride_update'), 250)) !== null; i += 1) { /* drain */ }

  const movedAt = Date.now();
  await s.api('POST', '/api/driver/location', { lat: 24.86, lng: 67.02 }, d);
  assert.equal((await wsRider.next(type('ride_update'))).rideId, ride.id); // first movement nudges

  await s.api('POST', '/api/driver/location', { lat: 24.859, lng: 67.021 }, d);
  assert.equal(await wsRider.silent(type('ride_update'), 200), true); // inside the window: throttled

  const waitMs = movedAt + throttleMs + 150 - Date.now();
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  await s.api('POST', '/api/driver/location', { lat: 24.858, lng: 67.022 }, d);
  assert.equal((await wsRider.next(type('ride_update'))).rideId, ride.id); // after the window: nudges again
});

// ---------- device tokens ----------

test('devices: validation, moving a phone between accounts, removal, dead tokens pruned', async (t) => {
  const s = await startServer(t);
  const a = await s.rider();
  const b = await s.rider();
  const d = await s.driver('car');
  const phoneToken = 'shared-phone-token-xxxxxxxxxxxxxxxx';
  const driverCalls = () => s.push.calls.filter((c) => /fcm-token-driver/.test(c.token));

  assert.equal((await s.api('POST', '/api/devices', { token: 'short' }, a)).status, 400);
  assert.equal((await s.api('POST', '/api/devices', { token: phoneToken })).status, 401);
  assert.equal((await s.api('POST', '/api/devices', { token: phoneToken }, a)).status, 200);
  assert.equal((await s.api('POST', '/api/devices', { token: phoneToken }, b)).status, 200); // same phone, new login

  // the phone now belongs to b, so a's ride events must not reach it
  const ride = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, a)).body.ride;
  await s.api('POST', `/api/rides/${ride.id}/accept`, {}, d);
  assert.equal(s.push.calls.some((c) => c.token === phoneToken), false);

  // logging out removes the device
  await s.api('POST', '/api/devices/remove', { token: phoneToken }, b);
  await s.api('POST', `/api/rides/${ride.id}/cancel`, {}, a);

  // a dead token reported by Firebase is deleted after the first failed push
  await s.registerDevice(d, 'driver');
  s.push.result = () => 'invalid';
  const cancelWithDriverAssigned = async () => {
    const r = (await s.api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, b)).body.ride;
    await s.api('POST', `/api/rides/${r.id}/accept`, {}, d);
    await s.api('POST', `/api/rides/${r.id}/cancel`, {}, b); // pushes "Ride cancelled" to the driver
    await new Promise((resolve) => setTimeout(resolve, 50));
  };
  await cancelWithDriverAssigned();
  assert.equal(driverCalls().length, 1);
  await cancelWithDriverAssigned();
  assert.equal(driverCalls().length, 1, 'the dead token should have been removed, so no second push');
});

// ---------- the Firebase sender ----------

test('push: signs a valid service-account JWT, caches the token, sends the FCM payload, maps errors', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const account = { client_email: 'svc@demo.iam.gserviceaccount.com', private_key: privateKey, project_id: 'demo-project', token_uri: 'https://oauth.test/token' };

  const calls = [];
  let fcmStatus = 200;
  const fetchFake = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url) === 'https://oauth.test/token') {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const [h, c, sig] = assertion.split('.');
      assert.equal(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(sig, 'base64url')), true, 'bad JWT signature');
      const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
      assert.equal(claims.iss, account.client_email);
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
      return { ok: true, status: 200, json: async () => ({ access_token: 'ya29.fake', expires_in: 3600 }) };
    }
    return { ok: fcmStatus === 200, status: fcmStatus, text: async () => (fcmStatus === 404 ? '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}' : '{}'), json: async () => ({}) };
  };

  const push = createPush({ serviceAccount: account, fetch: fetchFake, fcmUrl: 'https://fcm.test' });
  assert.equal(push.enabled, true);

  assert.equal(await push.send('device-1', { title: 'Hi', body: 'There', data: { rideId: 42, type: 'x' } }), 'ok');
  const sent = calls.find((c) => c.url.startsWith('https://fcm.test'));
  assert.equal(sent.url, 'https://fcm.test/v1/projects/demo-project/messages:send');
  assert.equal(sent.init.headers.Authorization, 'Bearer ya29.fake');
  const message = JSON.parse(sent.init.body).message;
  assert.equal(message.token, 'device-1');
  assert.deepEqual(message.notification, { title: 'Hi', body: 'There' });
  assert.deepEqual(message.data, { rideId: '42', type: 'x' }); // all strings
  assert.equal(message.android.priority, 'HIGH');

  await push.send('device-2', { title: 'a', body: 'b' });
  assert.equal(calls.filter((c) => c.url === 'https://oauth.test/token').length, 1, 'access token should be cached');

  fcmStatus = 404;
  assert.equal(await push.send('dead', { title: 'a', body: 'b' }), 'invalid');
  fcmStatus = 500;
  assert.equal(await push.send('x', { title: 'a', body: 'b' }), 'error');

  assert.equal((await createPush({ serviceAccount: null }).send('t', { title: 'a', body: 'b' })), 'disabled');
});
