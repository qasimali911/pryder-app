'use strict';
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

// Semi-auto verification of JazzCash/Easypaisa payment screenshots.
//
// No paid API and no new dependency: images are OCR'd with a locally
// installed `tesseract` binary when the server has one (free, offline), and
// PDF receipts have their embedded text extracted directly. When neither
// works the payment simply stays in the admin queue — OCR can only ever
// auto-approve an exact match, it never auto-rejects.
//
// Auto-approve requires ALL of: success wording on the receipt, claimed
// amount present, claimed reference present verbatim, receiver account
// matching the configured PRYDER account, and a recent receipt date.
// Anything else is an exception for a human, with machine-readable reasons.
//
// Honest limit: OCR reads a screenshot, it cannot prove the screenshot is
// genuine. A determined user can edit an image. Duplicate reference/proof
// checks, audit logging and the admin exception queue are the mitigations;
// a JazzCash/Easypaisa merchant API webhook remains the real fix.

const proofHash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const digitsOnly = (s) => String(s || '').replace(/\D/g, '');
// Pakistani numbers appear as 03xx…, +92 3xx… or 92 3xx… on receipts.
function normalizePhone(s) {
  let d = digitsOnly(s);
  if (d.startsWith('92') && d.length === 12) d = `0${d.slice(2)}`;
  return d;
}
const normalizeRef = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function extractPdfText(bytes) {
  const raw = bytes.toString('latin1');
  const chunks = [raw];
  // Inflate FlateDecode streams; most generated receipts compress their text.
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRe.exec(raw)) !== null) {
    try { chunks.push(zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1')); } catch { /* not flate */ }
  }
  const texts = [];
  for (const chunk of chunks) {
    // Literal strings shown with Tj / TJ operators: (text) Tj, [(a) 10 (b)] TJ
    const litRe = /\((?:\\.|[^()\\])*\)/g;
    let lit;
    while ((lit = litRe.exec(chunk)) !== null) {
      texts.push(lit[0].slice(1, -1).replace(/\\([()\\])/g, '$1').replace(/\\n/g, ' '));
    }
  }
  return texts.join(' ').replace(/\s+/g, ' ').trim();
}

let tesseractChecked = false;
let tesseractAvailable = false;
function ocrImage(bytes) {
  const bin = process.env.TESSERACT_PATH || 'tesseract';
  if (!tesseractChecked || process.env.TESSERACT_PATH) {
    const probe = spawnSync(bin, ['--version'], { timeout: 5000 });
    tesseractAvailable = !probe.error && probe.status === 0;
    tesseractChecked = true;
  }
  if (!tesseractAvailable) return null;
  const run = spawnSync(bin, ['stdin', 'stdout', '--psm', '6', '-l', 'eng'], {
    input: bytes, timeout: 20000, maxBuffer: 4 * 1024 * 1024,
  });
  if (run.error || run.status !== 0) return null;
  const text = String(run.stdout || '').trim();
  return text || null;
}

/**
 * Extract text from a proof upload. Returns { text, engine } where text is
 * null when no local OCR is available (caller queues for admin).
 * opts.ocr may inject an extractor (tests, or a future local engine).
 */
async function extractProofText(bytes, mimeType, opts = {}) {
  if (typeof opts.ocr === 'function') {
    const text = await opts.ocr({ bytes, mimeType });
    return { text: text ? String(text) : null, engine: text ? 'injected' : 'unavailable' };
  }
  if (mimeType === 'application/pdf') {
    const text = extractPdfText(bytes);
    return { text: text || null, engine: text ? 'pdf-text' : 'unavailable' };
  }
  const text = ocrImage(bytes);
  return { text, engine: text ? 'tesseract' : 'unavailable' };
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function parseDates(text) {
  const dates = [];
  const push = (y, mo, d) => {
    const t = Date.UTC(y, mo, d, 12);
    if (!Number.isNaN(t) && new Date(t).getUTCDate() === d) dates.push(t);
  };
  // 28 Dec 2026 / Dec 28, 2026 / 28-December-2026
  for (const m of text.matchAll(/\b(\d{1,2})[\s/-]+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,/ -]+(\d{4})\b/gi)) {
    push(Number(m[3]), MONTHS[m[2].slice(0, 3).toLowerCase()], Number(m[1]));
  }
  for (const m of text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi)) {
    push(Number(m[3]), MONTHS[m[1].slice(0, 3).toLowerCase()], Number(m[2]));
  }
  // ISO 2026-12-28
  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) push(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Pakistani numeric dates are DD/MM/YYYY (also DD-MM-YYYY, DD.MM.YYYY).
  for (const m of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g)) {
    const d = Number(m[1]); const mo = Number(m[2]);
    if (d <= 31 && mo >= 1 && mo <= 12) push(Number(m[3]), mo - 1, d);
  }
  return dates;
}

function parseAmounts(text) {
  const amounts = new Set();
  const add = (s) => {
    const n = Math.round(Number(String(s).replace(/,/g, '')));
    if (Number.isFinite(n) && n > 0) amounts.add(n);
  };
  // Labelled amounts first: PKR 1,500 / Rs. 1500 / Amount: 1,500.00
  for (const m of text.matchAll(/(?:PKR|Rs\.?|Rupees?)\s*[:.]?\s*([\d,]+(?:\.\d{1,2})?)/gi)) add(m[1]);
  for (const m of text.matchAll(/(?:amount|paid|sent|transferred|total)\s*[:\-]?\s*(?:PKR|Rs\.?)?\s*([\d,]+(?:\.\d{1,2})?)/gi)) add(m[1]);
  return [...amounts];
}

/**
 * Judge one claimed payment against OCR text.
 * Returns { autoApprove, reasons[], extracted{...} } — reasons empty only
 * on an exact match. Never throws on bad input.
 */
function evaluatePayment({ text, amount, reference, receiver, accountName = '', now = Date.now(), maxAgeDays = 7, duplicateProof = false, duplicateReference = false }) {
  const reasons = [];
  const extracted = { amounts: [], referenceFound: false, receiverFound: false, date: null, successWording: false };
  if (duplicateReference) reasons.push('duplicate_reference');
  if (duplicateProof) reasons.push('duplicate_proof_image');
  if (!text) {
    reasons.push('ocr_unavailable');
    return { autoApprove: false, reasons, extracted };
  }
  const lower = text.toLowerCase();
  if (/\b(failed|unsuccessful|declined|reversed|pending|processing)\b/.test(lower)) reasons.push('payment_not_successful');
  extracted.successWording = /\b(successful|success|completed|transferred|sent successfully|paid|received)\b/.test(lower);
  if (!extracted.successWording && !reasons.includes('payment_not_successful')) reasons.push('success_wording_not_found');

  extracted.amounts = parseAmounts(text);
  if (!extracted.amounts.length) reasons.push('amount_not_found');
  else if (!extracted.amounts.includes(Math.round(Number(amount)))) reasons.push('amount_mismatch');

  extracted.referenceFound = normalizeRef(text).includes(normalizeRef(reference)) && normalizeRef(reference).length >= 6;
  if (!extracted.referenceFound) reasons.push('reference_not_found');

  const receiverDigits = normalizePhone(receiver);
  if (!receiverDigits) {
    reasons.push('receiver_not_configured');
  } else if ((text.match(/\+?\d[\d\s-]{8,}\d/g) || []).some((seq) => normalizePhone(seq) === receiverDigits || digitsOnly(seq).includes(receiverDigits))) {
    extracted.receiverFound = true;
  } else {
    // Masked receiver (****1234): only trusted with the account name beside it.
    const masked = [...text.matchAll(/\*{2,}[\s-]*(\d{4})\b/g)].map((m) => m[1]);
    const nameTokens = String(accountName || '').toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 3);
    const nameFound = nameTokens.length > 0 && nameTokens.every((t) => lower.includes(t));
    if (masked.includes(receiverDigits.slice(-4)) && nameFound) extracted.receiverFound = true;
    else reasons.push(masked.length ? 'receiver_masked_unconfirmed' : 'receiver_mismatch');
  }

  const dates = parseDates(text);
  if (!dates.length) reasons.push('date_not_found');
  else {
    const newest = Math.max(...dates);
    extracted.date = new Date(newest).toISOString().slice(0, 10);
    const ageDays = (now - newest) / 86400000;
    if (ageDays > maxAgeDays || ageDays < -1) reasons.push('date_not_recent');
  }

  return { autoApprove: reasons.length === 0, reasons, extracted };
}

module.exports = { proofHash, extractProofText, extractPdfText, evaluatePayment, parseAmounts, parseDates, normalizePhone };
