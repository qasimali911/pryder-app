'use strict';
// Semi-auto payment verification: exact OCR match auto-approves and credits
// once; anything else queues for admin with reasons. OCR text is injected
// (opts.paymentOcr) so tests need no tesseract binary; the receipt text is
// chosen per-test via the proof bytes marker.
process.env.JAZZCASH_RECEIVER = '03001234567';
process.env.EASYPAISA_RECEIVER = '03459876543';
process.env.PAYMENT_ACCOUNT_NAME = 'Qasim Ali';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');
const { evaluatePayment, extractPdfText } = require('../src/payment-verify');

const today = new Date().toISOString().slice(0, 10);
const RECEIPTS = {
  good: (ref, amt) => `JazzCash Transaction Successful Amount PKR ${amt} To 03001234567 Qasim Ali Transaction ID ${ref} Date ${today}`,
  wrongAmount: (ref) => `JazzCash Transaction Successful Amount PKR 999 To 03001234567 Transaction ID ${ref} Date ${today}`,
  wrongReceiver: (ref, amt) => `Easypaisa Transaction Successful Amount PKR ${amt} To 03009999999 Transaction ID ${ref} Date ${today}`,
  old: (ref, amt) => `JazzCash Transaction Successful Amount PKR ${amt} To 03001234567 Transaction ID ${ref} Date 2020-01-01`,
  failed: (ref, amt) => `JazzCash Transaction Failed Amount PKR ${amt} To 03001234567 Transaction ID ${ref} Date ${today}`,
  masked: (ref, amt) => `JazzCash Transaction Successful Amount PKR ${amt} To ****4567 Qasim Ali Transaction ID ${ref} Date ${today}`,
  gibberish: () => 'blurry photo of a cat',
};
let nextReceipt = 'good';
let server, base, adminToken, n = 0;

test.before(async () => {
  server = http.createServer(createApp(new Store(':memory:'), {
    geo: createOfflineGeo(), adminUsername: 'testadmin', adminPassword: 'a-very-long-test-password',
    // The "screenshot" bytes carry ref/amount as marker text for the fake OCR.
    paymentOcr: async ({ bytes }) => {
      const marker = bytes.toString('utf8');
      const [ref, amt] = marker.split('|');
      return RECEIPTS[nextReceipt](ref, amt);
    },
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
async function signup(role) {
  n += 1;
  const r = await api('POST', '/api/auth/register', {
    role, gender: 'male', cnicNumber: String(4220200000000 + n), name: `${role} ${n}`,
    phone: `0312${String(3000000 + n)}`, email: `pv${n}-${Math.random().toString(36).slice(2)}@example.test`,
    password: 'test-password-123',
  });
  assert.equal(r.status, 201);
  return { token: r.body.token, id: r.body.user.id };
}
const ref = () => `TXN${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
const proofFor = (reference, amount, salt = '') =>
  `data:image/png;base64,${Buffer.from(`${reference}|${amount}|${salt}`).toString('base64')}`;
const walletOf = async (u) => (await api('GET', '/api/wallet', undefined, u.token)).body.wallet;

test('evaluatePayment: exact match approves, each mismatch queues with its reason', () => {
  const baseArgs = { amount: 500, reference: 'TXNABC123', receiver: '03001234567', accountName: 'Qasim Ali' };
  assert.equal(evaluatePayment({ ...baseArgs, text: RECEIPTS.good('TXNABC123', 500) }).autoApprove, true);
  assert.ok(evaluatePayment({ ...baseArgs, text: RECEIPTS.wrongAmount('TXNABC123') }).reasons.includes('amount_mismatch'));
  assert.ok(evaluatePayment({ ...baseArgs, text: RECEIPTS.wrongReceiver('TXNABC123', 500) }).reasons.includes('receiver_mismatch'));
  assert.ok(evaluatePayment({ ...baseArgs, text: RECEIPTS.old('TXNABC123', 500) }).reasons.includes('date_not_recent'));
  assert.ok(evaluatePayment({ ...baseArgs, text: RECEIPTS.failed('TXNABC123', 500) }).reasons.includes('payment_not_successful'));
  assert.ok(evaluatePayment({ ...baseArgs, text: null }).reasons.includes('ocr_unavailable'));
  assert.ok(evaluatePayment({ ...baseArgs, text: RECEIPTS.good('TXNABC123', 500), duplicateProof: true }).reasons.includes('duplicate_proof_image'));
  // Masked receiver + account name is trusted; without the name it is not.
  assert.equal(evaluatePayment({ ...baseArgs, text: RECEIPTS.masked('TXNABC123', 500) }).autoApprove, true);
  assert.ok(evaluatePayment({ ...baseArgs, accountName: '', text: RECEIPTS.masked('TXNABC123', 500) }).reasons.includes('receiver_masked_unconfirmed'));
  // Pakistani DD/MM/YYYY dates and +92 receiver format.
  const d = new Date();
  const ddmm = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  assert.equal(evaluatePayment({ ...baseArgs, text: `Easypaisa successful Rs. 500 to +92 300 1234567 ref TXNABC123 on ${ddmm}` }).autoApprove, true);
});

test('extractPdfText reads literal receipt text', () => {
  const pdf = Buffer.from('%PDF-1.4\nBT (Transaction Successful) Tj (Amount PKR 500) Tj ET\n%%EOF', 'latin1');
  assert.match(extractPdfText(pdf), /Transaction Successful/);
});

test('top-up with exact receipt auto-approves and credits exactly once', async () => {
  nextReceipt = 'good';
  const rider = await signup('rider');
  const reference = ref();
  const r = await api('POST', '/api/wallet/topup',
    { amount: 500, method: 'jazzcash', reference, proof: proofFor(reference, 500), idempotencyKey: `pv-${reference}` }, rider.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.autoApproved, true);
  assert.equal(r.body.topup.status, 'confirmed');
  assert.equal(r.body.topup.reviewedBy, 'auto');
  assert.equal((await walletOf(rider)).balance, 500);
  // Idempotent retry returns the same top-up, no second credit.
  const retry = await api('POST', '/api/wallet/topup',
    { amount: 500, method: 'jazzcash', reference, proof: proofFor(reference, 500), idempotencyKey: `pv-${reference}` }, rider.token);
  assert.equal(retry.body.duplicate, true);
  assert.equal((await walletOf(rider)).balance, 500);
  // Admin cannot re-confirm an auto-approved top-up.
  const review = await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${r.body.topup.id}`, { status: 'confirmed' }, adminToken);
  assert.equal(review.status, 409);
  assert.equal((await walletOf(rider)).balance, 500);
});

test('mismatched receipt queues as exception with reasons, no credit', async () => {
  nextReceipt = 'wrongAmount';
  const rider = await signup('rider');
  const reference = ref();
  const r = await api('POST', '/api/wallet/topup',
    { amount: 500, method: 'jazzcash', reference, proof: proofFor(reference, 500) }, rider.token);
  assert.equal(r.body.autoApproved, false);
  assert.equal(r.body.topup.status, 'pending_review');
  assert.ok(r.body.topup.verification.reasons.includes('amount_mismatch'));
  assert.equal((await walletOf(rider)).balance, 0);
  const board = await api('GET', '/api/admin/payment-verifications', undefined, adminToken);
  const ex = board.body.exceptions.find((e) => e.id === r.body.topup.id);
  assert.ok(ex && ex.reasons.includes('amount_mismatch'));
  assert.ok(board.body.autoApproved.length >= 1);
  // Admin can still confirm the exception manually.
  const review = await api('POST', `/api/admin/users/${rider.id}/wallet-topups/${r.body.topup.id}`, { status: 'confirmed' }, adminToken);
  assert.equal(review.status, 200);
  assert.equal((await walletOf(rider)).balance, 500);
});

test('same proof image reused by another user is flagged duplicate, not auto-approved', async () => {
  nextReceipt = 'good';
  const a = await signup('rider');
  const b = await signup('rider');
  const refA = ref(); const refB = ref();
  const sharedProof = proofFor(refA, 300); // identical bytes for both
  const ra = await api('POST', '/api/wallet/topup', { amount: 300, method: 'jazzcash', reference: refA, proof: sharedProof }, a.token);
  assert.equal(ra.body.autoApproved, true);
  // B claims a different reference but uploads A's screenshot bytes.
  const rb = await api('POST', '/api/wallet/topup', { amount: 300, method: 'jazzcash', reference: refB, proof: sharedProof }, b.token);
  assert.equal(rb.body.autoApproved, false);
  assert.ok(rb.body.topup.verification.reasons.includes('duplicate_proof_image'));
  assert.equal((await walletOf(b)).balance, 0);
});

test('top-up without proof still works and queues as no_proof_uploaded', async () => {
  const rider = await signup('rider');
  const r = await api('POST', '/api/wallet/topup', { amount: 200, method: 'easypaisa', reference: ref() }, rider.token);
  assert.equal(r.body.autoApproved, false);
  assert.equal(r.body.topup.status, 'pending_review');
  const board = await api('GET', '/api/admin/payment-verifications', undefined, adminToken);
  assert.ok(board.body.exceptions.find((e) => e.id === r.body.topup.id)?.reasons.includes('no_proof_uploaded'));
});

test('driver commission payment with exact receipt auto-approves and clears debt', async () => {
  nextReceipt = 'good';
  const SADDAR = { name: 'Saddar', lat: 24.8546, lng: 67.0207 };
  const CLIFTON = { name: 'Clifton', lat: 24.8138, lng: 67.03 };
  n += 1;
  const cnic = String(4220200000000 + n);
  const reg = await api('POST', '/api/auth/register', {
    role: 'driver', gender: 'male', cnicNumber: cnic, name: `driver ${n}`, phone: `0312${String(3000000 + n)}`,
    email: `pvd${n}-${Math.random().toString(36).slice(2)}@example.test`, password: 'test-password-123',
    vehicleType: 'car', vehicleNumber: 'ABC-123', vehicleModel: 'Test', licenseNumber: 'LIC12345',
  });
  assert.equal(reg.status, 201);
  const driver = { token: reg.body.token, id: reg.body.user.id };
  const doc = 'data:image/png;base64,aGVsbG8=';
  await api('POST', '/api/driver/documents', { cnicNumber: cnic, documents: { cnicFront: doc, cnicBack: doc, license: doc, vehicleRegistration: doc } }, driver.token);
  await api('POST', `/api/admin/drivers/${driver.id}/verification`, { status: 'approved' }, adminToken);
  await api('POST', '/api/driver/status', { online: true, lat: SADDAR.lat, lng: SADDAR.lng }, driver.token);
  const rider = await signup('rider');
  const created = await api('POST', '/api/rides', { vehicleType: 'car', pickup: SADDAR, dropoff: CLIFTON, paymentMethod: 'cash' }, rider.token);
  const { id, pin } = created.body.ride;
  await api('POST', `/api/rides/${id}/accept`, {}, driver.token);
  await api('POST', `/api/rides/${id}/arrived`, {}, driver.token);
  const start = await api('POST', `/api/rides/${id}/start`, { pin: pin ?? (await api('GET', '/api/rides/active', undefined, rider.token)).body.ride.pin }, driver.token);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const done = await api('POST', `/api/rides/${id}/complete`, {}, driver.token);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const owed = (await api('GET', '/api/driver/commission', undefined, driver.token)).body.owed;
  assert.ok(owed > 0);
  const reference = ref();
  const pay = await api('POST', '/api/driver/commission/payment',
    { amount: owed, method: 'jazzcash', reference, proof: proofFor(reference, owed) }, driver.token);
  assert.equal(pay.status, 200);
  assert.equal(pay.body.autoApproved, true);
  assert.equal(pay.body.commission.owed, 0);
  // Same reference again is rejected as duplicate.
  const again = await api('POST', '/api/driver/commission/payment',
    { amount: 1, method: 'jazzcash', reference, proof: proofFor(reference, 1, 'x') }, driver.token);
  assert.ok([400, 409].includes(again.status));
});
