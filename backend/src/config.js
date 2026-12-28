'use strict';
const path = require('node:path');

const DEFAULT_SECRET = 'dev-only-secret-change-me';

const config = {
  PORT: Number(process.env.PORT) || 3000,
  SECRET: process.env.AUTH_SECRET || DEFAULT_SECRET,
  DATA_FILE: process.env.DATA_FILE || path.join(__dirname, '..', 'data.json'),

  // Share of each fare the platform keeps. Drivers see fare * (1 - rate) as their earning.
  COMMISSION_RATE: 0.05,

  // Cash rides: the driver keeps the whole fare, so the platform's share becomes a debt.
  // Once the unpaid total reaches this amount (PKR) the driver cannot go online until it is paid.
  COMMISSION_DEBT_LIMIT: Number(process.env.COMMISSION_DEBT_LIMIT) || 1000,

  // Pryder wallet (Phase 1, manual top-ups). A driver whose wallet balance is
  // below this (PKR) cannot go online; default 0 means a negative balance
  // blocks, while commission debt keeps its own limit above. Raise it via env
  // to require a minimum prepaid balance.
  DRIVER_WALLET_MIN_BALANCE: Number(process.env.DRIVER_WALLET_MIN_BALANCE) || 0,
  WALLET_LOW_BALANCE: Number(process.env.WALLET_LOW_BALANCE) || 100,
  WALLET_TOPUP_MIN: Number(process.env.WALLET_TOPUP_MIN) || 50,
  WALLET_TOPUP_MAX: Number(process.env.WALLET_TOPUP_MAX) || 50000,

  // Semi-auto payment verification: OCR the uploaded JazzCash/Easypaisa
  // screenshot locally (tesseract/PDF text) and auto-approve only an exact
  // amount+reference+receiver+recent-date match. Set
  // PAYMENT_AUTO_APPROVE=false as a kill switch back to fully manual review.
  PAYMENT_AUTO_APPROVE: process.env.PAYMENT_AUTO_APPROVE !== 'false',
  PAYMENT_PROOF_MAX_AGE_DAYS: Number(process.env.PAYMENT_PROOF_MAX_AGE_DAYS) || 7,

  // Anti-cancel: a driver cancelling later than the grace window after
  // accepting earns a strike (no money charged). Repeated strikes inside the
  // window put the driver offline for a cooldown. Cancelling after waiting
  // at pickup at least the exempt wait (rider no-show) never earns a strike.
  DRIVER_CANCEL_GRACE_MINUTES: Number(process.env.DRIVER_CANCEL_GRACE_MINUTES) || 2,
  DRIVER_CANCEL_STRIKE_LIMIT: Number(process.env.DRIVER_CANCEL_STRIKE_LIMIT) || 3,
  DRIVER_CANCEL_STRIKE_WINDOW_HOURS: Number(process.env.DRIVER_CANCEL_STRIKE_WINDOW_HOURS) || 24,
  DRIVER_CANCEL_COOLDOWN_MINUTES: Number(process.env.DRIVER_CANCEL_COOLDOWN_MINUTES) || 60,
  DRIVER_ARRIVED_WAIT_EXEMPT_MINUTES: Number(process.env.DRIVER_ARRIVED_WAIT_EXEMPT_MINUTES) || 5,
  // Driver supply by zone: a zone is flagged low-supply when its available
  // (online, not on a ride) drivers are below this count. Hint only, no surge.
  ZONE_LOW_SUPPLY_THRESHOLD: Number(process.env.ZONE_LOW_SUPPLY_THRESHOLD) || 2,

  TOKEN_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  REQUEST_TTL_MS: 10 * 60 * 1000, // unaccepted requests expire after 10 minutes
  DRIVER_RADIUS_KM: 15, // drivers with a known location only see requests this close
  NEARBY_RADIUS_KM: 5, // radius of the "drivers near you" map for riders
  LOCATION_FRESH_MS: 2 * 60 * 1000, // a driver location older than this is not shown to riders
  GEO_REQUESTS_PER_MIN: 60, // per-user cap on map lookups (search / reverse / estimate)
  ROUTE_MAX_POINTS: 300,

  VEHICLE_TYPES: ['bike', 'rickshaw', 'car'],
  ACTIVE_STATUSES: ['requested', 'accepted', 'arrived', 'started'],

  // Rough bounding box of Pakistan.
  SERVICE_AREA: { minLat: 23.5, maxLat: 37.2, minLng: 60.8, maxLng: 77.9 },
  MAX_TRIP_KM: 150,
  MIN_TRIP_KM: 0.3,
};

if (process.env.NODE_ENV === 'production' && config.SECRET === DEFAULT_SECRET) {
  throw new Error('Set AUTH_SECRET to a long random string before running in production.');
}

module.exports = config;
