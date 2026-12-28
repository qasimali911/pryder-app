'use strict';
const crypto = require('node:crypto');

// Phase 1 Pryder wallet: a PKR balance plus an append-only ledger stored on the
// user record (same pattern as commissionPayments). Every balance change goes
// through addEntry so history always explains the balance. Amounts are whole
// rupees; entry.amount is signed (credit positive, debit negative) and
// entry.balanceAfter is the balance immediately after that entry.

const LEDGER_CAP = 500;

function ensureWallet(u) {
  if (!Number.isFinite(Number(u.walletBalance))) u.walletBalance = 0;
  u.walletBalance = Math.round(Number(u.walletBalance));
  u.walletTransactions ||= [];
  u.topupRequests ||= [];
  return u;
}

const balanceOf = (u) => Math.round(Number(u.walletBalance) || 0);
const owedOf = (u) => Math.max(0, Math.round(Number(u.commissionOwed) || 0));

function addEntry(u, { type, amount, rideId = null, method = null, reference = null, note = '', idempotencyKey = null }) {
  ensureWallet(u);
  const signed = Math.round(amount);
  u.walletBalance = balanceOf(u) + signed;
  const entry = {
    id: crypto.randomUUID(),
    type,
    amount: signed,
    balanceAfter: u.walletBalance,
    rideId,
    method,
    reference,
    note: String(note || '').slice(0, 240),
    idempotencyKey,
    createdAt: new Date().toISOString(),
  };
  u.walletTransactions.push(entry);
  if (u.walletTransactions.length > LEDGER_CAP) {
    u.walletTransactions.splice(0, u.walletTransactions.length - LEDGER_CAP);
  }
  return entry;
}

/**
 * Credit money to a wallet. For a driver who owes cash-ride commission, the
 * credit first settles that debt (that is what driver top-ups are for); any
 * remainder stays as prepaid balance for future commission deductions.
 */
function creditWallet(u, amount, meta) {
  const entry = addEntry(u, { ...meta, amount: Math.abs(Math.round(amount)) });
  let appliedToCommission = 0;
  if (owedOf(u) > 0 && balanceOf(u) > 0) {
    appliedToCommission = Math.min(balanceOf(u), owedOf(u));
    u.commissionOwed = owedOf(u) - appliedToCommission;
    addEntry(u, {
      type: 'commission_debt_payment',
      amount: -appliedToCommission,
      method: meta.method || null,
      reference: meta.reference || null,
      note: 'Top-up applied to commission owed to PRYDER',
    });
  }
  return { entry, appliedToCommission, balance: balanceOf(u) };
}

/** Debit if funds allow. Returns the entry, or null when balance is short. */
function debitWallet(u, amount, meta, { allowNegative = false } = {}) {
  const value = Math.abs(Math.round(amount));
  if (!allowNegative && balanceOf(u) < value) return null;
  return addEntry(u, { ...meta, amount: -value });
}

const findByIdempotencyKey = (u, key) =>
  key ? (u.walletTransactions || []).find((t) => t.idempotencyKey === key) || null : null;

function walletSummary(u, { lowBalanceThreshold = 100 } = {}) {
  ensureWallet(u);
  const balance = balanceOf(u);
  return {
    balance,
    currency: 'PKR',
    lowBalance: balance < lowBalanceThreshold,
    pendingTopups: u.topupRequests
      .filter((t) => t.status === 'pending_review')
      .reduce((s, t) => s + t.amount, 0),
  };
}

const publicTransaction = (t) => ({
  id: t.id, type: t.type, amount: t.amount, balanceAfter: t.balanceAfter,
  rideId: t.rideId || null, method: t.method || null, reference: t.reference || null,
  note: t.note || '', createdAt: t.createdAt,
});

const publicTopup = (t) => ({
  id: t.id, amount: t.amount, method: t.method, reference: t.reference,
  status: t.status, createdAt: t.createdAt, reviewedAt: t.reviewedAt || null,
  note: t.note || '', appliedToCommission: t.appliedToCommission || 0,
  hasProof: !!t.proof, reviewedBy: t.reviewedBy || null,
  verification: t.verification || null,
});

module.exports = {
  ensureWallet, balanceOf, addEntry, creditWallet, debitWallet,
  findByIdempotencyKey, walletSummary, publicTransaction, publicTopup,
};
