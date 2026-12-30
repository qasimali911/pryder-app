'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createGeo, createOfflineGeo } = require('../src/geo');

const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
let cnicCounter = 0;
function nextCnic() { cnicCounter += 1; return String(4210100000000 + cnicCounter); }
const LAHORE = { lat: 31.5104, lng: 74.343 };

// ---------- API: search, reverse, nearby drivers, live tracking ----------

let server;
let base;
let n = 0;
let adminToken;
const TEST_DOC = 'data:image/png;base64,aGVsbG8=';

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
const phone = () => `0301${String(2000000 + ++n)}`;
async function rider() {
  return (await api('POST', '/api/auth/register', { role: 'rider', cnicNumber: nextCnic(), name: 'Map Rider', phone: phone(), email: `map-rider-${n}@example.com`, password: 'secret1', gender: 'male' })).body.token;
}
async function driver(vehicleType) {
  const cnicNumber = nextCnic();
  const registered = await api('POST', '/api/auth/register', {
    role: 'driver', cnicNumber, name: 'Map Driver', phone: phone(), email: `map-driver-${n}@example.com`, password: 'secret1', gender: 'male',
    vehicleType, vehicleNumber: 'MAP-123', licenseNumber: 'LIC12345',
  });
  const token = registered.body.token;
  const docs = { cnicFront: TEST_DOC, cnicBack: TEST_DOC, license: TEST_DOC, vehicleRegistration: TEST_DOC };
  await api('POST', '/api/driver/documents', { cnicNumber, documents: docs }, token);
  await api('POST', `/api/admin/drivers/${registered.body.user.id}/verification`, { status: 'approved' }, adminToken);
  return token;
}

test('geo search and reverse need a login and validate input', async () => {
  assert.equal((await api('GET', '/api/geo/search?q=clifton')).status, 401);
  const t = await rider();
  assert.equal((await api('GET', '/api/geo/search?q=c', undefined, t)).status, 400); // too short (<2 chars)
  assert.equal((await api('GET', '/api/geo/search?q=cl', undefined, t)).status, 200); // 2 chars is valid
  const found = (await api('GET', '/api/geo/search?q=clifton', undefined, t)).body.results;
  assert.equal(found[0].name, 'Clifton (Do Talwar)');
  assert.ok(Number.isFinite(found[0].lat));

  const rev = (await api('GET', `/api/geo/reverse?lat=${SADDAR.lat}&lng=${SADDAR.lng}`, undefined, t)).body.place;
  assert.equal(rev.name, 'Saddar');
  assert.equal((await api('GET', '/api/geo/reverse?lat=51.5&lng=-0.12', undefined, t)).status, 400); // outside Pakistan
  assert.equal((await api('GET', '/api/geo/reverse', undefined, t)).status, 400);
});

test('nearby drivers: only fresh, online, free drivers inside the radius, anonymous', async () => {
  const r = await rider();
  const near = await driver('bike');
  const far = await driver('car');
  const offline = await driver('rickshaw');
  const noGps = await driver('bike');

  await api('POST', '/api/driver/status', { online: true, lat: 24.856, lng: 67.021 }, near);
  await api('POST', '/api/driver/status', { online: true, lat: LAHORE.lat, lng: LAHORE.lng }, far); // 1000 km away
  await api('POST', '/api/driver/location', { lat: 24.855, lng: 67.02 }, offline); // has GPS but never went online
  await api('POST', '/api/driver/status', { online: true }, noGps); // online, no location

  const res = await api('GET', `/api/drivers/nearby?lat=${SADDAR.lat}&lng=${SADDAR.lng}`, undefined, r);
  assert.equal(res.status, 200);
  assert.equal(res.body.drivers.length, 1);
  const d = res.body.drivers[0];
  assert.equal(d.vehicleType, 'bike');
  assert.deepEqual(Object.keys(d).sort(), ['hasAirConditioning', 'lat', 'lng', 'vehicleType', 'vipApproved']); // no name, phone or id

  // driver-only role cannot use the rider endpoint
  assert.equal((await api('GET', `/api/drivers/nearby?lat=${SADDAR.lat}&lng=${SADDAR.lng}`, undefined, near)).status, 403);
});

test('rider sees the driver moving, with ETA; location disappears after the trip', async () => {
  const r = await rider();
  const d = await driver('car');
  await api('POST', '/api/driver/status', { online: true, lat: 24.9, lng: 67.1 }, d);
  const { ride } = (await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON }, r)).body;
  assert.ok(ride.route.length >= 2);

  await api('POST', `/api/rides/${ride.id}/accept`, {}, d);
  let view = (await api('GET', `/api/rides/${ride.id}`, undefined, r)).body.ride;
  assert.deepEqual(view.driver.location, { lat: 24.9, lng: 67.1 });
  assert.ok(view.etaMin >= 1);

  await api('POST', '/api/driver/location', { lat: 24.8547, lng: 67.0208 }, d); // driver reaches the pickup
  view = (await api('GET', `/api/rides/${ride.id}`, undefined, r)).body.ride;
  assert.deepEqual(view.driver.location, { lat: 24.8547, lng: 67.0208 });
  assert.equal(view.etaMin, 1);

  assert.equal((await api('POST', '/api/driver/location', { lat: 0, lng: 0 }, d)).status, 400);

  await api('POST', `/api/rides/${ride.id}/arrived`, {}, d);
  const pin = (await api('GET', `/api/rides/${ride.id}`, undefined, r)).body.ride.pin;
  await api('POST', `/api/rides/${ride.id}/start`, { pin }, d);
  await api('POST', `/api/rides/${ride.id}/complete`, {}, d);

  view = (await api('GET', `/api/rides/${ride.id}`, undefined, r)).body.ride;
  assert.equal(view.driver.location, null); // no tracking after the trip
  assert.equal(view.etaMin, null);

  // history stays light: no route geometry
  const hist = (await api('GET', '/api/rides/history', undefined, r)).body.rides[0];
  assert.equal(hist.route, undefined);
});

test('map lookups are rate limited per user', async () => {
  const t = await rider();
  let last;
  for (let i = 0; i < 61; i += 1) last = await api('GET', '/api/geo/search?q=clifton', undefined, t);
  assert.equal(last.status, 429);
});

// ---------- the OpenStreetMap adapter (with a fake fetch, no network) ----------

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    const out = handler(String(url));
    if (out instanceof Error) throw out;
    return { ok: out.ok ?? true, status: out.status ?? 200, json: async () => out.json };
  };
  fn.calls = calls;
  return fn;
}

test('adapter: search parses Nominatim, sends a User-Agent, restricts to Pakistan and caches', async () => {
  const f = fakeFetch(() => ({
    json: [
      { name: 'Liberty Market', display_name: 'Liberty Market, Gulberg, Lahore, Punjab, Pakistan', lat: '31.5104', lon: '74.3430' },
      { name: '', display_name: '12 Main Street, Lahore, Pakistan', lat: '31.5', lon: '74.3' },
      { name: 'Somewhere in London', display_name: 'London, UK', lat: '51.5', lon: '-0.12' }, // outside the service area
    ],
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0, userAgent: 'TestApp/1.0 (test@example.com)' });
  const res = await geo.search('liberty', { lat: 31.5, lng: 74.3 });
  assert.deepEqual(res.map((r) => r.name), ['Liberty Market', '12 Main Street']);
  assert.equal(res[0].lat, 31.5104);
  assert.match(f.calls[0].url, /countrycodes=pk/);
  assert.match(f.calls[0].url, /viewbox=/);
  assert.equal(f.calls[0].init.headers['User-Agent'], 'TestApp/1.0 (test@example.com)');
  await geo.search('liberty', { lat: 31.5, lng: 74.3 });
  assert.equal(f.calls.length, 1); // second call came from the cache
});

test('adapter: search falls back to offline places when the service fails (and does not cache that)', async () => {
  let fail = true;
  const f = fakeFetch(() => (fail ? new Error('boom') : { json: [{ name: 'Real', display_name: 'Real, Pakistan', lat: '24.9', lng: '67', lon: '67.0' }] }));
  const geo = createGeo({ fetch: f, minGapMs: 0 });
  const down = await geo.search('clifton');
  assert.equal(down[0].name, 'Clifton (Do Talwar)');
  fail = false;
  assert.equal((await geo.search('clifton'))[0].name, 'Real'); // recovered, nothing stale was cached
});

test('adapter: reverse builds a readable name and keeps the pin position', async () => {
  const f = fakeFetch(() => ({
    json: { name: '', display_name: 'Khayaban-e-Shahbaz, Phase 6, DHA, Karachi, Pakistan', address: { road: 'Khayaban-e-Shahbaz', suburb: 'DHA Phase 6' } },
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0 });
  const place = await geo.reverse(24.8, 67.05);
  assert.equal(place.name, 'Khayaban-e-Shahbaz, DHA Phase 6');
  assert.equal(place.lat, 24.8);
  assert.equal(place.lng, 67.05);

  const none = await createGeo({ fetch: fakeFetch(() => ({ json: { error: 'Unable to geocode' } })), minGapMs: 0 }).reverse(28.0, 70.0);
  assert.equal(none.name, 'Pinned location');
});

test('adapter: route converts OSRM geojson to [lat, lng], rounds, and limits points', async () => {
  const coords = Array.from({ length: 1000 }, (_, i) => [67.0 + i * 0.0001, 24.8 + i * 0.0001]); // [lng, lat]
  const f = fakeFetch(() => ({ json: { code: 'Ok', routes: [{ distance: 6123, duration: 905, geometry: { coordinates: coords } }] } }));
  const geo = createGeo({ fetch: f, minGapMs: 0 });
  const r = await geo.route(SADDAR, CLIFTON);
  assert.equal(r.distanceKm, 6.1);
  assert.equal(r.durationMin, 15);
  assert.equal(r.approximate, false);
  assert.equal(r.points.length, 300);
  assert.deepEqual(r.points[0], [24.8, 67.0]); // lat first
  assert.match(f.calls[0].url, /driving\/67\.0207,24\.8546;67\.03,24\.8138\?alternatives=true&overview=full&geometries=geojson/);
});

test('adapter: route falls back to a straight line when routing fails', async () => {
  const geo = createGeo({ fetch: fakeFetch(() => ({ ok: false, status: 503, json: {} })), minGapMs: 0 });
  const r = await geo.route(SADDAR, CLIFTON);
  assert.equal(r.approximate, true);
  assert.equal(r.points.length, 2);
  assert.ok(r.distanceKm > 3 && r.distanceKm < 10);
});

test('adapter: searches are spaced out to respect the 1 request/second policy', async () => {
  const f = fakeFetch(() => ({ json: [] }));
  const geo = createGeo({ fetch: f, minGapMs: 120 });
  const t0 = Date.now();
  await Promise.all([geo.search('aaa'), geo.search('bbb'), geo.search('ccc')]);
  assert.ok(Date.now() - t0 >= 220, `took only ${Date.now() - t0} ms`);
  assert.equal(f.calls.length, 3);
});

// ---------- the Mapbox adapter (mocked fetch, no network, fake token) ----------

const MAPBOX_FEATURE = {
  properties: {
    name: 'Saddar Bazaar',
    full_address: 'Saddar Bazaar, Peshawar, Khyber Pakhtunkhwa, Pakistan',
    coordinates: { longitude: 71.5785, latitude: 33.9968 },
  },
  geometry: { coordinates: [71.5785, 33.9968] },
};

test('mapbox: search uses Geocoding v6, Pakistan + proximity bias, filters outside area', async () => {
  const f = fakeFetch(() => ({
    json: {
      features: [
        MAPBOX_FEATURE,
        { properties: { name: 'London', full_address: 'London, UK', coordinates: { longitude: -0.12, latitude: 51.5 } }, geometry: { coordinates: [-0.12, 51.5] } },
      ],
    },
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const res = await geo.search('saddar', { lat: 34.0, lng: 71.57 });
  assert.equal(res[0].name, 'Saddar'); // built-in exact area first
  const bazaar = res.find((r) => r.name === 'Saddar Bazaar'); // Mapbox result merged in
  assert.equal(bazaar.lat, 33.9968);
  assert.equal(bazaar.lng, 71.5785);
  assert.match(f.calls[0].url, /api\.mapbox\.com\/search\/geocode\/v6\/forward/);
  assert.match(f.calls[0].url, /country=pk/);
  assert.match(f.calls[0].url, /proximity=71\.57%2C34/);
  assert.match(f.calls[0].url, /access_token=pk\.test-token/);
  await geo.search('saddar', { lat: 34.0, lng: 71.57 });
  assert.equal(f.calls.length, 2); // Mapbox geocode results are not cached (temporary terms)
});

test('mapbox: reverse keeps the exact pin position; no feature means pinned', async () => {
  const f = fakeFetch(() => ({ json: { features: [MAPBOX_FEATURE] } }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const place = await geo.reverse(33.996, 71.578);
  assert.equal(place.name, 'Saddar Bazaar');
  assert.equal(place.lat, 33.996);
  assert.equal(place.lng, 71.578);
  assert.match(f.calls[0].url, /search\/geocode\/v6\/reverse/);
  assert.match(f.calls[0].url, /longitude=71\.578/);
  assert.match(f.calls[0].url, /latitude=33\.996/);

  const none = await createGeo({
    fetch: fakeFetch(() => ({ json: { features: [] } })),
    minGapMs: 0,
    mapboxToken: 'pk.test-token',
  }).reverse(33.996, 71.578);
  assert.equal(none.name, 'Pinned location');
});

test('mapbox: route uses Directions v5 and converts geojson to [lat, lng]', async () => {
  const coords = Array.from({ length: 1000 }, (_, i) => [71.57 + i * 0.0001, 34.0 + i * 0.0001]);
  const f = fakeFetch(() => ({ json: { code: 'Ok', routes: [{ distance: 6123, duration: 905, geometry: { coordinates: coords } }] } }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const r = await geo.route({ lat: 34.0, lng: 71.57 }, { lat: 34.05, lng: 71.62 });
  assert.equal(r.distanceKm, 6.1);
  assert.equal(r.durationMin, 15);
  assert.equal(r.approximate, false);
  assert.equal(r.points.length, 300);
  assert.deepEqual(r.points[0], [34.0, 71.57]);
  assert.match(f.calls[0].url, /directions\/v5\/mapbox\/driving-traffic\/71\.57,34;71\.62,34\.05/);
});

test('routing: shortest alternative wins over the fastest first route (Mapbox + OSRM)', async () => {
  // Provider order is fastest-first: a longer highway route, then a shorter road route.
  const routes = [
    { distance: 9000, duration: 600, geometry: { coordinates: [[71.57, 34.0], [71.65, 34.08], [71.62, 34.05]] } },
    { distance: 6200, duration: 900, geometry: { coordinates: [[71.57, 34.0], [71.59, 34.02], [71.62, 34.05]] } },
    { distance: 7800, duration: 720, geometry: { coordinates: [[71.57, 34.0], [71.62, 34.05]] } },
  ];
  const a = { lat: 34.0, lng: 71.57 };
  const b = { lat: 34.05, lng: 71.62 };

  const mf = fakeFetch(() => ({ json: { code: 'Ok', routes } }));
  const mapbox = createGeo({ fetch: mf, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const mr = await mapbox.route(a, b);
  assert.equal(mr.distanceKm, 6.2); // fare distance is the shortest route's, not routes[0]
  assert.equal(mr.durationMin, 15);
  assert.deepEqual(mr.points[1], [34.02, 71.59]); // geometry of the shortest route
  assert.match(mf.calls[0].url, /alternatives=true/);
  assert.match(mf.calls[0].url, /overview=full/);
  assert.doesNotMatch(mf.calls[0].url, /exclude=/); // car may use motorways

  const of = fakeFetch(() => ({ json: { code: 'Ok', routes } }));
  const osrm = createGeo({ fetch: of, minGapMs: 0, mapboxToken: '' });
  const or = await osrm.route(a, b);
  assert.equal(or.distanceKm, 6.2);
  assert.match(of.calls[0].url, /alternatives=true&overview=full/);
});

test('routing: bike/rickshaw exclude motorways on Mapbox; cache is per vehicle', async () => {
  const f = fakeFetch(() => ({
    json: { code: 'Ok', routes: [{ distance: 5000, duration: 600, geometry: { coordinates: [[71.57, 34.0], [71.62, 34.05]] } }] },
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const a = { lat: 34.0, lng: 71.57 };
  const b = { lat: 34.05, lng: 71.62 };
  await geo.route(a, b, { vehicleType: 'bike' });
  assert.match(f.calls[0].url, /exclude=motorway/);
  await geo.route(a, b, { vehicleType: 'rickshaw' });
  assert.match(f.calls[1].url, /exclude=motorway/);
  await geo.route(a, b, { vehicleType: 'car' });
  assert.doesNotMatch(f.calls[2].url, /exclude=/);
  assert.equal(f.calls.length, 3); // bike route was not served from cache for the car
  await geo.route(a, b, { vehicleType: 'car' });
  assert.equal(f.calls.length, 3); // same vehicle + endpoints is cached
});

test('routing: fare quote prices the chosen shortest distance', async () => {
  const { quote } = require('../src/fare');
  const f = fakeFetch(() => ({
    json: {
      code: 'Ok',
      routes: [
        { distance: 9000, duration: 600, geometry: { coordinates: [[71.57, 34.0], [71.62, 34.05]] } },
        { distance: 6200, duration: 900, geometry: { coordinates: [[71.57, 34.0], [71.62, 34.05]] } },
      ],
    },
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const a = { lat: 34.0, lng: 71.57 };
  const b = { lat: 34.05, lng: 71.62 };
  const plan = await geo.route(a, b, { vehicleType: 'bike' });
  const q = quote(a, b, plan);
  assert.equal(q.distanceKm, 6.2);
  assert.ok(q.options.bike.fare < quote(a, b, { distanceKm: 9.0, durationMin: 10 }).options.bike.fare);
});

test('mapbox: failure falls back to Nominatim/OSRM; no token never calls Mapbox', async () => {
  const f = fakeFetch((url) => {
    if (url.includes('api.mapbox.com')) return { ok: false, status: 401, json: {} };
    if (url.includes('/search?')) return { json: [{ name: 'Real', display_name: 'Real, Pakistan', lat: '24.9', lon: '67.0' }] };
    return { json: { code: 'Ok', routes: [{ distance: 5000, duration: 600, geometry: { coordinates: [[67.0, 24.85], [67.03, 24.81]] } }] } };
  });
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.bad-token' });
  assert.equal((await geo.search('real'))[0].name, 'Real');
  assert.equal((await geo.route(SADDAR, CLIFTON)).distanceKm, 5);
  assert.ok(f.calls.some((c) => c.url.includes('nominatim')));
  assert.ok(f.calls.some((c) => c.url.includes('project-osrm')));

  const noToken = fakeFetch(() => ({ json: [] }));
  await createGeo({ fetch: noToken, minGapMs: 0, mapboxToken: '' }).search('clifton');
  assert.ok(noToken.calls.every((c) => !c.url.includes('mapbox')));
});


// ---------- built-in Kohat / Peshawar small areas ----------

test('built-in places: small areas providers miss are found, with city in the query', async () => {
  const geo = createOfflineGeo();
  assert.equal((await geo.search('kohat miyakhel'))[0].name, 'Miyakhel');
  assert.equal((await geo.search('miyakhel'))[0].address, 'Miyakhel, Kohat, Khyber Pakhtunkhwa, Pakistan');
  assert.equal((await geo.search('KDA'))[0].name, 'KDA');
  assert.equal((await geo.search('jangal khel'))[0].name, 'Jangal Khel');
  assert.equal((await geo.search('bilitang'))[0].name, 'Billitang'); // census spelling alias
  assert.equal((await geo.search('shakardara'))[0].name, 'Shakardara');
  assert.equal((await geo.search('saddar peshawar'))[0].name, 'Saddar');
  assert.equal((await geo.search('hayatabad'))[0].name, 'Hayatabad');
  assert.ok((await geo.search('kohat')).some((r) => r.name === 'Kohat'));
});

test('built-in places: dataset covers both districts with valid coordinates', () => {
  const { LOCAL_PLACES } = require('../src/places');
  const kohat = LOCAL_PLACES.filter((p) => p.city === 'Kohat');
  const peshawar = LOCAL_PLACES.filter((p) => p.city === 'Peshawar');
  assert.ok(kohat.length >= 250, `Kohat places: ${kohat.length}`);
  assert.ok(peshawar.length >= 900, `Peshawar places: ${peshawar.length}`);
  for (const p of LOCAL_PLACES) {
    assert.ok(p.lat > 33 && p.lat < 34.3 && p.lng > 71 && p.lng < 72, `${p.name} coords`);
  }
});

test('built-in places: merged first with provider results and deduped', async () => {
  const f = fakeFetch(() => ({
    json: [
      { name: 'Miyakhel', display_name: 'Miyakhel, Kohat, Pakistan', lat: '33.5558', lon: '71.4398' }, // duplicate of built-in
      { name: 'Kohat', display_name: 'Kohat, Khyber Pakhtunkhwa, Pakistan', lat: '33.5967', lon: '71.4400' },
    ],
  }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: '' });
  const res = await geo.search('miyakhel');
  assert.equal(res[0].name, 'Miyakhel');
  assert.equal(res.filter((r) => r.name === 'Miyakhel').length, 1);
  assert.ok(res.some((r) => r.name === 'Kohat'));
});

test('built-in places: reverse fallback names the nearest small area', async () => {
  const place = await createOfflineGeo().reverse(33.556, 71.440);
  assert.ok(['Miyakhel', 'Mian Gaan Colony', 'Umar Colony'].includes(place.name));
  assert.equal(place.lat, 33.556);
});

test('built-in places: granular gates, sectors and phases are searchable', async () => {
  const geo = createOfflineGeo();
  assert.equal((await geo.search('kda gate 1'))[0].name, 'KDA Gate 1');
  assert.equal((await geo.search('kda gate 2'))[0].name, 'KDA Gate 2');
  assert.equal((await geo.search('gate 3 kda'))[0].name, 'KDA Gate 3');
  assert.match((await geo.search('kda gate 1'))[0].address, /approx/); // estimated, labelled
  assert.doesNotMatch((await geo.search('kda gate 2'))[0].address, /approx/); // exact OSM
  assert.equal((await geo.search('kda sector 9'))[0].name, 'KDA Sector 9');
  assert.equal((await geo.search('hayatabad phase 6'))[0].name, 'Hayatabad Phase 6');
  assert.equal((await geo.search('phase 7 hayatabad'))[0].name, 'Hayatabad Phase 7');
  assert.equal((await geo.search('f5 hayatabad'))[0].name, 'Sector F-5 Hayatabad');
  assert.equal((await geo.search('dha peshawar'))[0].name, 'DHA Peshawar');
  assert.equal((await geo.search('bahria town'))[0].name, 'Bahria Town Peshawar');
});

test('built-in places: POI landmarks included, exact small area still first', async () => {
  const geo = createOfflineGeo();
  const { LOCAL_PLACES } = require('../src/places');
  assert.ok(LOCAL_PLACES.length >= 1200, `places: ${LOCAL_PLACES.length}`);
  for (const type of ['school', 'hospital', 'market', 'mosque', 'bus_stop', 'gate', 'phase']) {
    assert.ok(LOCAL_PLACES.some((p) => p.type === type), type);
  }
  assert.equal((await geo.search('hayatabad medical complex'))[0].name, 'Hayatabad Medical Complex');
  assert.equal((await geo.search('bilal market'))[0].name, 'Bilal Market Hayatabad');
  assert.equal((await geo.search('kda'))[0].name, 'KDA'); // area beats KDA POIs
});

test('routing: congestion annotation colours the route', async () => {
  const routes = [{
    distance: 5000, duration: 900,
    geometry: { coordinates: [[71.57, 34.0], [71.62, 34.05]] },
    legs: [{ annotation: { congestion: ['low', 'heavy', 'heavy', 'moderate'] } }],
  }];
  const f = fakeFetch(() => ({ json: { code: 'Ok', routes } }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const r = await geo.route({ lat: 34.0, lng: 71.57 }, { lat: 34.05, lng: 71.62 });
  assert.equal(r.congestion, 'heavy');
  assert.match(f.calls[0].url, /annotations=congestion/);
});

test('routing: car (Normal/AC/VIP tier rides) also gets shortest, not fastest', async () => {
  const routes = [
    { distance: 12000, duration: 600, geometry: { coordinates: [[71.57, 34.0], [71.70, 34.10], [71.62, 34.05]] } },
    { distance: 8000, duration: 1000, geometry: { coordinates: [[71.57, 34.0], [71.59, 34.02], [71.62, 34.05]] } },
  ];
  const f = fakeFetch(() => ({ json: { code: 'Ok', routes } }));
  const geo = createGeo({ fetch: f, minGapMs: 0, mapboxToken: 'pk.test-token' });
  const r = await geo.route({ lat: 34.0, lng: 71.57 }, { lat: 34.05, lng: 71.62 }, { vehicleType: 'car' });
  assert.equal(r.distanceKm, 8);
  assert.match(f.calls[0].url, /driving-traffic/);
  assert.match(f.calls[0].url, /alternatives=true/);
  assert.doesNotMatch(f.calls[0].url, /exclude=/);
});
