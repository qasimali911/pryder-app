'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');

const TEST_DOC = 'data:image/png;base64,aGVsbG8=';
const PHOTOS = { exterior: TEST_DOC, interior: TEST_DOC };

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
    cnicNumber: String(4210300000000 + counter),
    phone: `0302${String(1000000 + counter)}`,
    email: `vip-photo-${counter}@example.test`,
  };
}

async function signupDriver(name, extra = {}) {
  const id = identity();
  const r = await api('POST', '/api/auth/register', {
    role: 'driver', ...id, name, password: 'secret1', gender: 'male',
    vehicleType: 'car', vehicleNumber: 'VIP-123', vehicleModel: 'Toyota Corolla',
    licenseNumber: 'LIC12345', hasAirConditioning: true, ...extra,
  });
  return { ...r, cnicNumber: id.cnicNumber };
}

const meOf = async (token) => (await api('GET', '/api/me', undefined, token)).body.user;
const approveVip = (id) => api('POST', `/api/admin/drivers/${id}/vip-approval`, { approved: true }, adminToken);

test('VIP declaration requires a sensible model year', async () => {
  assert.equal((await signupDriver('VIP No Year', { offersVip: true })).status, 400);
  assert.equal((await signupDriver('VIP Old Year', { offersVip: true, vehicleYear: 1980 })).status, 400);
  assert.equal((await signupDriver('VIP Future Year', { offersVip: true, vehicleYear: new Date().getFullYear() + 5 })).status, 400);
  assert.equal((await signupDriver('VIP Bad Year', { offersVip: true, vehicleYear: 'abc' })).status, 400);

  const ok = await signupDriver('VIP Year OK', { offersVip: true, vehicleYear: '2022' });
  assert.equal(ok.status, 201);
  const me = await meOf(ok.body.token);
  assert.equal(me.vehicleYear, 2022);
  assert.equal(me.vipStatus, 'pending_photos');
  assert.equal(me.vipCarPhotos.exterior, false);
  assert.equal(me.vipCarPhotos.interior, false);
  assert.deepEqual(me.vipCarPhotos.extra, []);
  assert.equal(me.vipCarPhotos.extraMax, 6);

  // Non-VIP drivers need no year, but a supplied year is still validated.
  assert.equal((await signupDriver('Plain No Year')).status, 201);
  assert.equal((await signupDriver('Plain Bad Year', { vehicleYear: 1800 })).status, 400);
});

test('admin cannot approve VIP until year and both car photos are submitted', async () => {
  const { body } = await signupDriver('VIP Photos Gate', { offersVip: true, vehicleYear: 2023 });
  const token = body.token;
  const id = body.user.id;

  const blocked = await approveVip(id);
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error || blocked.body.message || '', /exterior car photo/);

  // One photo is not enough.
  const one = await api('POST', '/api/driver/vip-car-photos', { photos: { exterior: TEST_DOC } }, token);
  assert.equal(one.status, 200);
  assert.equal(one.body.vipStatus, 'pending_photos');
  assert.equal((await approveVip(id)).status, 409);

  const both = await api('POST', '/api/driver/vip-car-photos', { photos: { interior: TEST_DOC } }, token);
  assert.equal(both.status, 200);
  assert.equal(both.body.vipStatus, 'pending_approval');

  const approved = await approveVip(id);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.driver.vipApproved, true);
  assert.equal((await meOf(token)).vipStatus, 'approved');

  // Admin can view the actual car photos and year; riders never see them.
  const docs = await api('GET', `/api/admin/drivers/${id}/documents`, undefined, adminToken);
  assert.equal(docs.status, 200);
  assert.equal(docs.body.vehicleYear, 2023);
  assert.ok(docs.body.vipCarPhotos.exterior.dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(docs.body.vipCarPhotos.interior.dataUrl.startsWith('data:image/png;base64,'));
  assert.equal((await api('GET', `/api/admin/drivers/${id}/documents`, undefined, token)).status, 403);

  const adminUsers = await api('GET', '/api/admin/users', undefined, adminToken);
  const row = adminUsers.body.users.find((u) => u.id === id);
  assert.equal(row.vehicleYear, 2023);
  assert.equal(row.vipStatus, 'approved');
  assert.equal(row.vipCarPhotos.exterior, true);
  assert.equal(row.vipCarPhotos.interior, true);
  assert.deepEqual(row.vipCarPhotos.extra, []);
});

test('existing VIP driver without photos is prompted and blocked until submitted', async () => {
  const { body } = await signupDriver('Legacy AC Driver');
  const token = body.token;
  const id = body.user.id;

  // Declaring VIP in profile without a year is rejected.
  assert.equal((await api('POST', '/api/me/profile', { name: 'Legacy AC Driver', offersVip: true }, token)).status, 400);
  const declared = await api('POST', '/api/me/profile', { name: 'Legacy AC Driver', offersVip: true, vehicleYear: 2021 }, token);
  assert.equal(declared.status, 200);
  assert.equal(declared.body.user.vipStatus, 'pending_photos');
  assert.equal((await approveVip(id)).status, 409);

  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: PHOTOS }, token)).status, 200);
  assert.equal((await approveVip(id)).status, 200);
  assert.equal((await meOf(token)).vipApproved, true);
});

test('replacing photos or changing the car resets VIP approval', async () => {
  const { body } = await signupDriver('VIP Reset Driver', { offersVip: true, vehicleYear: 2022 });
  const token = body.token;
  const id = body.user.id;
  await api('POST', '/api/driver/vip-car-photos', { photos: PHOTOS }, token);
  assert.equal((await approveVip(id)).status, 200);

  // New exterior photo: back to pending a fresh admin check.
  await api('POST', '/api/driver/vip-car-photos', { photos: { exterior: TEST_DOC } }, token);
  let me = await meOf(token);
  assert.equal(me.vipApproved, false);
  assert.equal(me.vipStatus, 'pending_approval');
  assert.equal((await approveVip(id)).status, 200);

  // Model year change resets approval.
  const yearChange = await api('POST', '/api/me/profile', { name: 'VIP Reset Driver', vehicleYear: 2020 }, token);
  assert.equal(yearChange.body.user.vipApproved, false);
  assert.equal((await approveVip(id)).status, 200);

  // Vehicle model change resets approval.
  const modelChange = await api('POST', '/api/me/profile', { name: 'VIP Reset Driver', vehicleModel: 'Honda Civic' }, token);
  assert.equal(modelChange.body.user.vipApproved, false);
  assert.equal((await approveVip(id)).status, 200);

  // Plate change resets approval.
  const plateChange = await api('POST', '/api/me/profile', { name: 'VIP Reset Driver', vehicleNumber: 'XYZ-999' }, token);
  assert.equal(plateChange.body.user.vipApproved, false);
  me = await meOf(token);
  assert.equal(me.vehicleNumber, 'XYZ-999');
});

test('non-VIP drivers are unaffected', async () => {
  const { body } = await signupDriver('Plain AC Driver');
  const token = body.token;
  const me = await meOf(token);
  assert.equal(me.vipStatus, 'not_vip');
  // Photo upload requires a VIP declaration.
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: PHOTOS }, token)).status, 409);
  // Invalid photo payloads are rejected for VIP drivers too.
  const vip = await signupDriver('VIP Bad Photo', { offersVip: true, vehicleYear: 2022 });
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: { exterior: 'not-an-image' } }, vip.body.token)).status, 400);
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: {} }, vip.body.token)).status, 400);
});

test('VIP drivers can add up to 6 optional extra car pictures', async () => {
  const { body } = await signupDriver('VIP Extra Photos', { offersVip: true, vehicleYear: 2023 });
  const token = body.token;
  const id = body.user.id;

  // Extra pictures alone do not satisfy the required exterior + interior.
  const extraOnly = await api('POST', '/api/driver/vip-car-photos', { photos: { extra: [TEST_DOC, TEST_DOC] } }, token);
  assert.equal(extraOnly.status, 200);
  assert.equal(extraOnly.body.vipStatus, 'pending_photos');
  assert.equal(extraOnly.body.vipCarPhotos.extra.length, 2);
  assert.ok(extraOnly.body.vipCarPhotos.extra.every((m) => m.id && !m.file && !m.dataUrl));
  assert.equal((await approveVip(id)).status, 409);

  await api('POST', '/api/driver/vip-car-photos', { photos: PHOTOS }, token);
  assert.equal((await approveVip(id)).status, 200);

  // Fill up to the limit of 6, then one more is rejected and changes nothing.
  const fill = await api('POST', '/api/driver/vip-car-photos', { photos: { extra: [TEST_DOC, TEST_DOC, TEST_DOC, TEST_DOC] } }, token);
  assert.equal(fill.status, 200);
  assert.equal(fill.body.vipCarPhotos.extra.length, 6);
  // Adding extra pictures after approval resets it for a fresh admin check.
  assert.equal((await meOf(token)).vipApproved, false);
  assert.equal((await meOf(token)).vipStatus, 'pending_approval');
  const over = await api('POST', '/api/driver/vip-car-photos', { photos: { extra: [TEST_DOC] } }, token);
  assert.equal(over.status, 400);
  assert.match(over.body.error || over.body.message || '', /up to 6 extra car pictures/);
  assert.equal((await meOf(token)).vipCarPhotos.extra.length, 6);
  // A batch that would cross the limit is rejected whole.
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: { extra: [TEST_DOC, TEST_DOC] } }, token)).status, 400);
  // Invalid extra image / non-list extra are rejected.
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: { extra: ['not-an-image'] } }, token)).status, 400);
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: { extra: TEST_DOC } }, token)).status, 400);

  // Admin sees the extra gallery; the driver and riders never get URLs.
  const docs = await api('GET', `/api/admin/drivers/${id}/documents`, undefined, adminToken);
  assert.equal(docs.body.vipCarPhotos.extra.length, 6);
  assert.ok(docs.body.vipCarPhotos.extra.every((m) => m.dataUrl.startsWith('data:image/png;base64,')));
  assert.equal((await api('GET', `/api/admin/drivers/${id}/documents`, undefined, token)).status, 403);
  const me = await meOf(token);
  assert.ok(!JSON.stringify(me.vipCarPhotos).includes('data:image'));
  assert.ok(!JSON.stringify(me.vipCarPhotos).includes('.png'));

  // Replace one extra picture (same id), delete another; both reset approval.
  assert.equal((await approveVip(id)).status, 200);
  const firstId = me.vipCarPhotos.extra[0].id;
  const replaced = await api('POST', `/api/driver/vip-car-photos/extra/${firstId}/replace`, { photo: TEST_DOC }, token);
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.vipCarPhotos.extra.length, 6);
  assert.equal(replaced.body.vipCarPhotos.extra[0].id, firstId);
  assert.equal((await meOf(token)).vipApproved, false);
  assert.equal((await approveVip(id)).status, 200);

  const secondId = me.vipCarPhotos.extra[1].id;
  const deleted = await api('POST', `/api/driver/vip-car-photos/extra/${secondId}/delete`, {}, token);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.vipCarPhotos.extra.length, 5);
  assert.equal((await meOf(token)).vipApproved, false);

  // Unknown ids and other drivers' pictures cannot be touched.
  assert.equal((await api('POST', '/api/driver/vip-car-photos/extra/nope/delete', {}, token)).status, 404);
  const other = await signupDriver('VIP Extra Other', { offersVip: true, vehicleYear: 2022 });
  assert.equal((await api('POST', `/api/driver/vip-car-photos/extra/${firstId}/delete`, {}, other.body.token)).status, 404);
  assert.equal((await api('POST', `/api/driver/vip-car-photos/extra/${firstId}/replace`, { photo: TEST_DOC }, other.body.token)).status, 404);
  assert.equal((await meOf(token)).vipCarPhotos.extra.length, 5);

  // Non-VIP drivers cannot add extra pictures.
  const plain = await signupDriver('Plain Extra');
  assert.equal((await api('POST', '/api/driver/vip-car-photos', { photos: { extra: [TEST_DOC] } }, plain.body.token)).status, 409);
});
