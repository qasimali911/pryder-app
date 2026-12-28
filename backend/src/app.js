'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('./config');
const { HttpError } = require('./errors');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');
const { RATES, AC_CAR_FARE_MULTIPLIER, VIP_CAR_FARE_MULTIPLIER, quote, haversineKm, round1, ROAD_FACTOR } = require('./fare');
const { PLACES } = require('./places');
const { createGeo } = require('./geo');
const { createRealtime } = require('./realtime');
const { createPush } = require('./push');
const { createSupportAI } = require('./support-ai');
const { createAdminAI } = require('./admin-ai');
const v = require('./validate');
const wallet = require('./wallet');
const paymentVerify = require('./payment-verify');
const supply = require('./supply');

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000; // Pakistan Standard Time, UTC+5, no DST
const MAX_BODY_BYTES = 9 * 1024 * 1024; // allow compressed-size-limited driver document uploads

function createApp(store, opts = {}) {
  const secret = opts.secret || cfg.SECRET;
  const requestTtlMs = opts.requestTtlMs ?? cfg.REQUEST_TTL_MS;
  const db = store.data;
  db.accountDeletionRequests ||= [];
  db.sosAlerts ||= [];
  db.supportChats ||= [];
  db.rideMessages ||= [];
  db.passwordRecoveryEvents ||= [];
  const supportRepository = opts.supportRepository || null;
const coreRepository = opts.coreRepository || null;

  db.adminAuditLogs ||= [];
  function adminAuditEntry(pathname, params, body, user, result) {
    let action, targetType, targetId = params.id || null, summary, metadata = {};
    if (pathname.startsWith('/api/admin/rides/') && pathname.endsWith('/payment')) {
      action = `ride.payment.${body.status}`; targetType = 'ride';
      summary = `Ride payment marked ${body.status}.`; metadata = { status: body.status };
    } else if (pathname.startsWith('/api/admin/rides/') && pathname.endsWith('/payout')) {
      action = 'driver.payout.recorded'; targetType = 'ride';
      summary = 'Driver payout recorded.'; metadata = { amount: Number(result?.amount || 0), currency: 'PKR' };
    } else if (pathname.includes('/commission-payments/')) {
      action = `driver.commission_payment.${body.status}`; targetType = 'driver_commission_payment';
      targetId = params.pid || null; summary = `Driver commission payment ${body.status}.`;
      metadata = { status: body.status, driverId: params.id };
    } else if (pathname.startsWith('/api/admin/drivers/') && pathname.endsWith('/commission-settle')) {
      action = 'driver.commission_settlement.recorded'; targetType = 'driver';
      summary = 'Manual driver commission settlement recorded.';
      metadata = { amount: Number(body.amount || 0), currency: 'PKR' };
    } else if (pathname.includes('/wallet-topups/')) {
      action = `wallet.topup.${body.status}`; targetType = 'wallet_topup';
      targetId = params.tid || null; summary = `Wallet top-up ${body.status}.`;
      metadata = { status: body.status, userId: params.id };
    } else if (pathname.startsWith('/api/admin/users/') && pathname.endsWith('/wallet-adjust')) {
      action = 'wallet.admin_adjustment'; targetType = 'user';
      summary = 'Manual wallet adjustment recorded.';
      metadata = { amount: Number(body.amount || 0), currency: 'PKR' };
    } else if (pathname.startsWith('/api/admin/drivers/') && pathname.endsWith('/vip-approval')) {
      action = body.approved ? 'driver.vip.approved' : 'driver.vip.revoked'; targetType = 'driver';
      summary = body.approved ? 'Driver approved for VIP car rides.' : 'Driver VIP approval revoked.';
      metadata = { approved: body.approved === true };
    } else if (pathname.startsWith('/api/admin/drivers/') && pathname.endsWith('/verification')) {
      action = `driver.verification.${body.status}`; targetType = 'driver';
      summary = `Driver verification status changed to ${body.status}.`;
      metadata = { status: body.status };
    } else if (pathname.startsWith('/api/admin/sos/') && pathname.endsWith('/resolve')) {
      action = 'sos.resolved'; targetType = 'sos_alert';
      summary = 'SOS alert marked resolved.';
    } else if (pathname.startsWith('/api/admin/support/chats/') && pathname.endsWith('/messages')) {
      action = 'support.reply_sent'; targetType = 'support_conversation';
      summary = 'Admin sent a support reply.';
    } else if (pathname.startsWith('/api/admin/support/chats/') && pathname.endsWith('/close')) {
      action = 'support.conversation_closed'; targetType = 'support_conversation';
      summary = 'Support conversation closed.';
    } else {
      return null;
    }
    const reason = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    return {
      id: crypto.randomUUID(), adminId: user.id, adminUsername: user.username || 'admin',
      action, targetType, targetId, summary, reason: reason || null, metadata,
      createdAt: nowIso(),
    };
  }
  async function persistAdminAudit(entry) {
    if (!entry) return;
    db.adminAuditLogs.unshift(entry);
    if (db.adminAuditLogs.length > 500) db.adminAuditLogs.length = 500;
    if (coreRepository?.saveAdminAuditLog) await coreRepository.saveAdminAuditLog(entry);
  }
async function persistRide(ride) {
  if (coreRepository) {
    await coreRepository.saveRide(ride);
  }

  store.save();
}
  const supportAI = opts.supportAI || createSupportAI();
  const adminAI = opts.adminAI || createAdminAI();
  const earningOf = (fare) => Math.round(fare * (1 - cfg.COMMISSION_RATE));
  // Payment state is stored on each ride until the PostgreSQL migration is completed.
  for (const ride of db.rides) {
    ride.paymentMethod ||= 'cash';
    ride.paymentStatus ||= ride.status === 'completed' ? 'due' : 'unpaid';
    ride.paymentReference ??= null;
    ride.paymentConfirmedAt ??= null;
    ride.driverPayoutStatus ??= ride.paymentMethod === 'cash' ? 'not_applicable' : ride.paymentStatus === 'paid' ? 'pending' : 'awaiting_collection';
    ride.driverPayoutAmount ??= ride.paymentMethod === 'cash' ? 0 : earningOf(ride.fare);
  }
  const otpTickets = new Map();
  const otpStarts = new Map();
  const passwordResetTickets = new Map();
  const recoveryStarts = new Map();
  const otpConfigured = opts.phoneOtpEnabled ?? !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_VERIFY_SERVICE_SID && (process.env.TWILIO_AUTH_TOKEN || (process.env.TWILIO_API_KEY_SID && process.env.TWILIO_API_KEY_SECRET)));
  const privateDocsDir = path.join(__dirname, '..', 'private-documents');
  const routes = [];
  const adminUsername = opts.adminUsername || process.env.ADMIN_USERNAME || '';
  const adminPassword = opts.adminPassword || process.env.ADMIN_PASSWORD || '';
  const adminUser = adminUsername && adminPassword.length >= 12
    ? { id: '__admin__', role: 'admin', name: 'Platform Administrator', username: adminUsername, passwordHash: hashPassword(adminPassword), createdAt: new Date().toISOString() }
    : null;
  const loginAttempts = new Map(); // phone -> { count, resetAt }
  const adminLoginAttempts = new Map();
  const geo = opts.geo || createGeo();
  const geoHits = new Map(); // userId -> recent map-request timestamps
  const voiceCallAttempts = new Map(); // per-user masked-call rate limit
  const voiceCallLocks = new Map(); // per-ride: both participants tapping at once share one room

  const emailTokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');
  async function sendTransactionalEmail(to, subject, html) {
    if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM || !process.env.PUBLIC_API_URL) {
      throw new HttpError(503, 'Email service is not configured. Please contact PRYDER support.');
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject, html }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) {
      console.error('Transactional email delivery failed:', response.status);
      throw new HttpError(502, 'We could not send the email right now. Please try again later.');
    }
  }

  async function sendAdminNotificationEmail(subject, message) {
    const to = process.env.ADMIN_ALERT_EMAIL || 'pryderz027@gmail.com';
    if (!to || !process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return false;
    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [to], subject: `PRYDER · ${String(subject).slice(0, 120)}`, html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#172033"><h2>PRYDER operations alert</h2><p>${escapeHtml(message)}</p><p style="color:#667085;font-size:12px">Open the authenticated PRYDER Control dashboard to review details. This email does not perform or authorize an account, payment or safety action.</p></div>` }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`Admin email delivery failed (HTTP ${response.status})`);
    return true;
  }

  function emailLinkHtml(title, message) {
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font-family:Arial,sans-serif;background:#10131a;color:#f5f5f5;padding:32px"><main style="max-width:480px;margin:auto;background:#1b202b;padding:28px;border-radius:16px"><h2>${title}</h2><p>${message}</p><p>You can close this page after completing the step.</p></main></body></html>`;
  }

  function geoLimit(user) {
    const now = Date.now();
    const hits = (geoHits.get(user.id) || []).filter((t) => now - t < 60 * 1000);
    if (hits.length >= cfg.GEO_REQUESTS_PER_MIN) {
      throw new HttpError(429, 'Too many map requests. Please slow down.');
    }
    hits.push(now);
    geoHits.set(user.id, hits);
  }

  // ---------- instant updates: WebSocket nudges + push notifications ----------

  const hub = createRealtime({
    idleMs: opts.wsIdleMs,
    authenticate: (token) => {
      const payload = verifyToken(token, secret);
      const u = payload ? findUser(payload.uid) : null;
      return u && (payload.ver ?? 0) === (u.authVersion || 0) ? u.id : null;
    },
  });
  const push = opts.push || createPush();

  // Admin dashboard receives a lightweight invalidation event after any persisted change.
  // The event contains no personal data; the authenticated admin fetches a fresh snapshot.
  const originalStoreSave = store.save.bind(store);
  store.save = (...args) => {
    const result = originalStoreSave(...args);
    hub.sendToUser('__admin__', { type: 'ops_update', at: nowIso() });
    return result;
  };
  const lastRequestPush = new Map(); // driverId -> time of the last "new request" push
  const lastMoveNudge = new Map(); // rideId -> time of the last "driver moved" nudge
  const moveNudgeMs = opts.moveNudgeMs ?? 3000; // min gap between "driver moved" nudges (tests shrink it)
  const driverEtaRoutes = new Map(); // rideId -> latest road-route ETA from fresh driver GPS
  const lastEtaRouteRequest = new Map(); // rideId -> last route lookup time
  const approachingNotified = new Set(); // one rider proximity alert per accepted ride
  const APPROACHING_DISTANCE_KM = 0.5; // notify once inside 500 metres of pickup

  /** Tells the app to re-fetch. Messages never carry ride data, only "something changed". */
  function ping(userId, type, rideId) {
    if (userId) hub.sendToUser(userId, rideId ? { type, rideId } : { type });
  }

  /** Sends a push notification to every device a user registered, dropping dead tokens. */
  function notify(userId, { title, body, data = {} }) {
    const user = userId && findUser(userId);
    if (!push.enabled || !user || !user.pushTokens || !user.pushTokens.length) return;
    for (const device of [...user.pushTokens]) {
      push
        .send(device.token, { title, body, data })

.then(async (result) => {
  if (result === 'invalid') {
    user.pushTokens = user.pushTokens.filter((d) => d.token !== device.token);

    if (coreRepository) {
      await coreRepository.saveUser(user);
    }

    store.save();
  }
})

        .catch(() => {});
    }
  }

  // AC is a car-only feature. Drivers declare hasAirConditioning when they
  // register their car; riders set requiresAirConditioning when booking.
  // Existing drivers/rides without the field are treated as no-AC / any car.
  function parseAirConditioningFlag(value, vehicleType, message) {
    if (value === undefined) return false;
    if (typeof value !== 'boolean') throw new HttpError(400, message);
    if (value && vehicleType !== 'car') throw new HttpError(400, 'Air conditioning is only available for cars.');
    return value;
  }
  const driverHasAc = (u) => u.vehicleType === 'car' && u.hasAirConditioning === true;
  // VIP drivers declare offersVip (premium car); only an admin can set
  // vipApproved, and VIP always implies AC.
  const driverOffersVip = (u) => u.vehicleType === 'car' && u.offersVip === true;
  // VIP verification: admin checks the actual car before approving, so a VIP
  // applicant must submit the model year plus exterior and interior photos.
  // Photos live in the same private storage as KYC documents (vipCarPhotos)
  // and are only ever exposed to admin, never to riders.
  const VIP_CAR_PHOTO_KINDS = ['exterior', 'interior'];
  // Optional extra car pictures (front, back, sides, seats, dashboard...)
  // on top of the required exterior + interior. They never gate approval,
  // but changing them after approval resets it for a fresh admin check,
  // same as replacing a required photo.
  const VIP_EXTRA_CAR_PHOTO_MAX = 6;
  const vipPhotoSubmitted = (u, kind) => !!u.vipCarPhotos?.[kind]?.file;
  const vipExtraPhotos = (u) => (Array.isArray(u.vipCarPhotos?.extra) ? u.vipCarPhotos.extra.filter((m) => m?.id && m?.file) : []);
  // Safe summary for the driver themself and admin lists: submitted flags,
  // extra photo ids/timestamps and the limit. Never file paths or URLs.
  const vipCarPhotoSummary = (u) => ({
    exterior: vipPhotoSubmitted(u, 'exterior'),
    interior: vipPhotoSubmitted(u, 'interior'),
    extra: vipExtraPhotos(u).map((m) => ({ id: m.id, uploadedAt: m.uploadedAt })),
    extraMax: VIP_EXTRA_CAR_PHOTO_MAX,
  });
  const vipCheckReady = (u) => Number.isInteger(u.vehicleYear) && VIP_CAR_PHOTO_KINDS.every((kind) => vipPhotoSubmitted(u, kind));
  const vipStatusOf = (u) => {
    if (!driverOffersVip(u)) return 'not_vip';
    if (!vipCheckReady(u)) return 'pending_photos';
    return u.vipApproved === true && driverHasAc(u) ? 'approved' : 'pending_approval';
  };
  // Approved before photos existed? Eligibility pauses until photos + year
  // are submitted and admin approves again.
  const driverVipApproved = (u) => driverOffersVip(u) && u.vipApproved === true && driverHasAc(u) && vipCheckReady(u);
  function parseVehicleYear(value, required) {
    if (value === undefined || value === null || value === '') {
      if (required) throw new HttpError(400, 'Enter your car model year for VIP verification.');
      return null;
    }
    const year = typeof value === 'string' && /^\d{4}$/.test(value.trim()) ? Number(value.trim()) : value;
    const maxYear = new Date().getFullYear() + 1;
    if (!Number.isInteger(year) || year < 1990 || year > maxYear) {
      throw new HttpError(400, `Car model year must be between 1990 and ${maxYear}.`);
    }
    return year;
  }
  function parseOffersVip(value, vehicleType, hasAirConditioning) {
    if (value === undefined) return false;
    if (typeof value !== 'boolean') throw new HttpError(400, 'Tell us whether you offer VIP car service (true or false).');
    if (value && vehicleType !== 'car') throw new HttpError(400, 'VIP service is only available for cars.');
    if (value && !hasAirConditioning) throw new HttpError(400, 'VIP cars must have air conditioning.');
    return value;
  }
  // Car service tiers: 'normal' | 'ac' | 'vip'. Older rides only have
  // requiresAirConditioning, which maps to the AC tier.
  const SERVICE_TIERS = ['normal', 'ac', 'vip'];
  const rideTier = (ride) => (SERVICE_TIERS.includes(ride.serviceTier) ? ride.serviceTier : (ride.requiresAirConditioning === true ? 'ac' : 'normal'));
  const rideNeedsAc = (ride) => rideTier(ride) !== 'normal';
  const driverEligibleForTier = (u, ride) => {
    const tier = rideTier(ride);
    if (tier === 'vip') return driverVipApproved(u);
    if (tier === 'ac') return driverHasAc(u);
    return true;
  };

  function eligibleDrivers(ride) {
    return db.users
      .filter(
        (u) =>
          u.role === 'driver' &&
          u.online &&
          u.vehicleType === ride.vehicleType &&
          (ride.preferredDriverGender !== 'female' || u.gender === 'female') &&
          driverEligibleForTier(u, ride) &&
          !ride.excludedDrivers.includes(u.id) &&
          !supply.inCooldown(u, Date.now()) &&
          !driverActiveRide(u.id) &&
          (!u.location || haversineKm(u.location, ride.pickup) <= cfg.DRIVER_RADIUS_KM)
      )
      // Distance stays primary; same-zone drivers get a small 1 km bonus and
      // recent late-cancel strikes add a matching penalty (anti-cancel).
      .sort((a, b) => matchScore(a, ride) - matchScore(b, ride));
  }

  /** A ride is waiting for a driver: tell every matching driver right away. */
  function announceRequest(ride) {
    const drivers = eligibleDrivers(ride);
    const label = (rideTier(ride) === 'vip' ? 'VIP ' : rideTier(ride) === 'ac' ? 'AC ' : '') + RATES[ride.vehicleType].label.toLowerCase();
    drivers.forEach((d, i) => {
      ping(d.id, 'requests_changed');
      // Push only the 20 closest drivers, and never the same driver more than once per 15 seconds.
      if (i >= 20 || Date.now() - (lastRequestPush.get(d.id) || 0) < 15 * 1000) return;
      lastRequestPush.set(d.id, Date.now());
      notify(d.id, {
        title: `New ${label} ride request`,
        body: `${ride.pickup.name} to ${ride.dropoff.name}. You earn PKR ${earningOf(ride.fare)}.`,
        data: { type: 'new_request', rideId: ride.id },
      });
    });
  }

  /** The list of open requests shrank (taken, cancelled, expired): refresh the other drivers. */
  function refreshDriverQueues(vehicleType, exceptDriverId) {
    for (const u of db.users) {
      if (u.role === 'driver' && u.online && u.vehicleType === vehicleType && u.id !== exceptDriverId) {
        ping(u.id, 'requests_changed');
      }
    }
  }

  function notifyRiderDriverApproaching(ride, driver) {
    if (!ride || ride.status !== 'accepted' || !driver?.location || approachingNotified.has(ride.id)) return;
    const locationAge = driver.locationAt ? Date.now() - Date.parse(driver.locationAt) : Infinity;
    if (!Number.isFinite(locationAge) || locationAge > 90 * 1000) return; // never alert from stale GPS
    if (haversineKm(driver.location, ride.pickup) > APPROACHING_DISTANCE_KM) return;
    approachingNotified.add(ride.id);
    notify(ride.riderId, {
      title: 'Your driver is approaching',
      body: `${driver.name} is less than 500 metres from your pickup location.`,
      data: { type: 'driver_approaching', rideId: ride.id },
    });
  }

  function onAccepted(ride, driver) {
    refreshDriverEtaRoute(ride, driver).catch(() => {});
    ping(ride.riderId, 'ride_update', ride.id);
    notify(ride.riderId, {
      title: 'Driver found',
      body: `${driver.name} is on the way in a ${RATES[ride.vehicleType].label.toLowerCase()} (${driver.vehicleNumber}).`,
      data: { type: 'ride_update', rideId: ride.id },
    });
    notifyRiderDriverApproaching(ride, driver);
    refreshDriverQueues(ride.vehicleType, driver.id);
  }

  function onArrived(ride) {
    ping(ride.riderId, 'ride_update', ride.id);
    notify(ride.riderId, {
      title: 'Your driver has arrived',
      body: 'Open the app to share your trip PIN.', // the PIN itself is never put in a notification
      data: { type: 'ride_update', rideId: ride.id },
    });
  }

  function onStarted(ride) {
    ping(ride.riderId, 'ride_update', ride.id);
  }

  function onCompleted(ride) {
    ping(ride.riderId, 'ride_update', ride.id);
    notify(ride.riderId, {
      title: 'Trip complete',
      body: ride.paymentMethod === 'cash' ? `Please pay PKR ${ride.fare} in cash to your driver.` : ride.paymentMethod === 'wallet' ? (ride.paymentStatus === 'paid' ? `PKR ${ride.fare} was paid from your PRYDER wallet.` : `Part of your fare is still due. Open PRYDER to top up your wallet.`) : `Submit your ${ride.paymentMethod} transaction reference for PKR ${ride.fare}.`,
      data: { type: 'ride_update', rideId: ride.id },
    });
    lastMoveNudge.delete(ride.id);
    approachingNotified.delete(ride.id);
  }

  function onCancelled(ride, by) {
    if (by === 'rider') {
      if (ride.driverId) {
        ping(ride.driverId, 'ride_update', ride.id);
        notify(ride.driverId, {
          title: 'Ride cancelled',
          body: 'The rider cancelled this ride.',
          data: { type: 'ride_update', rideId: ride.id },
        });
      } else {
        refreshDriverQueues(ride.vehicleType);
      }
    } else {
      ping(ride.riderId, 'ride_update', ride.id);
      notify(ride.riderId, {
        title: 'Your driver cancelled',
        body: 'Sorry — we are finding you a new driver now. Your fare and wallet hold stay the same.',
        data: { type: 'ride_update', rideId: ride.id },
      });
      announceRequest(ride);
    }
    lastMoveNudge.delete(ride.id);
    approachingNotified.delete(ride.id);
  }

  function onExpired(ride) {
    ping(ride.riderId, 'ride_update', ride.id);
    notify(ride.riderId, {
      title: 'No driver found',
      body: 'No driver accepted in time. Please try again.',
      data: { type: 'ride_update', rideId: ride.id },
    });
    refreshDriverQueues(ride.vehicleType);
  }

  /** While a ride is live, let the rider's app know the driver moved (at most every 3 seconds). */
  function onDriverMoved(driver) {
    const ride = driverActiveRide(driver.id);
    if (!ride || ride.status === 'requested') return;
    refreshDriverEtaRoute(ride, driver).catch(() => {});
    if (Date.now() - (lastMoveNudge.get(ride.id) || 0) < moveNudgeMs) return;
    lastMoveNudge.set(ride.id, Date.now());
    ping(ride.riderId, 'ride_update', ride.id);
    notifyRiderDriverApproaching(ride, driver);
  }

  function checkTripDistance(km) {
    if (km < cfg.MIN_TRIP_KM) throw new HttpError(400, 'Pickup and drop-off are too close');
    if (km > cfg.MAX_TRIP_KM) throw new HttpError(400, `Trips over ${cfg.MAX_TRIP_KM} km are not supported`);
  }

  /** Validates both places, fetches the road route and prices every vehicle type. */
  async function planTrip(body) {
    const pickup = v.place(body.pickup, 'Pickup');
    const dropoff = v.place(body.dropoff, 'Drop-off');
    // Cheap straight-line check first, so absurd trips never reach the routing service.
    checkTripDistance(round1(haversineKm(pickup, dropoff) * ROAD_FACTOR));
    // Shortest road route for the chosen vehicle (bike/rickshaw avoid motorways);
    // fare distance below is priced from that chosen route. Fare estimates quote
    // every vehicle from this one route, defaulting to car when none is chosen.
    const plan = await geo.route(pickup, dropoff, { vehicleType: body.vehicleType });
    checkTripDistance(plan.distanceKm);
    return { pickup, dropoff, plan, q: quote(pickup, dropoff, plan) };
  }

  const nowIso = () => new Date().toISOString();
  const isActive = (r) => cfg.ACTIVE_STATUSES.includes(r.status);
  const findUser = (id) => id === '__admin__' ? adminUser : db.users.find((u) => u.id === id);
  const riderActiveRide = (uid) => db.rides.find((r) => r.riderId === uid && isActive(r));
  const driverActiveRide = (uid) => db.rides.find((r) => r.driverId === uid && isActive(r));

  // Cash commission: on cash rides the driver collects the full fare and owes the platform its share.
  const commissionOf = (fare) => Math.max(0, Math.round(fare) - earningOf(fare));
  const owedOf = (u) => Math.max(0, Math.round(Number(u.commissionOwed) || 0));
  // A driver is blocked from going online at the commission-debt limit, or
  // when the wallet balance drops below the configured minimum (negative by
  // default). Topping up settles commission debt first, then prepays balance.
  const commissionBlocked = (u) => owedOf(u) >= cfg.COMMISSION_DEBT_LIMIT || wallet.balanceOf(u) < cfg.DRIVER_WALLET_MIN_BALANCE;
  const commissionBlockedError = (u) => new HttpError(402, owedOf(u) >= cfg.COMMISSION_DEBT_LIMIT
    ? `You owe PRYDER PKR ${owedOf(u)} in cash-ride commission. Top up your PRYDER wallet to pay it and go online again (limit PKR ${cfg.COMMISSION_DEBT_LIMIT}).`
    : `Your PRYDER wallet balance is PKR ${wallet.balanceOf(u)}. Top up your wallet to go online again.`);
  const pendingCommissionPayments = (u) => (u.commissionPayments || []).filter((p) => p.status === 'pending_review');
  const commissionSummary = (u) => ({
    owed: owedOf(u),
    limit: cfg.COMMISSION_DEBT_LIMIT,
    rate: cfg.COMMISSION_RATE,
    blocked: commissionBlocked(u),
    pendingReview: pendingCommissionPayments(u).reduce((s, p) => s + p.amount, 0),
    walletBalance: wallet.balanceOf(u),
    walletMinBalance: cfg.DRIVER_WALLET_MIN_BALANCE,
    lowBalance: wallet.balanceOf(u) < cfg.WALLET_LOW_BALANCE,
  });
  // ---- anti-cancel + driver supply by zone (pricing unchanged) ----
  const strikeWindowMs = () => cfg.DRIVER_CANCEL_STRIKE_WINDOW_HOURS * 60 * 60 * 1000;
  const strikeCountOf = (u, nowMs = Date.now()) => supply.recentStrikes(u, nowMs, strikeWindowMs()).length;
  const cancelSummary = (u) => ({
    strikes: strikeCountOf(u),
    strikeLimit: cfg.DRIVER_CANCEL_STRIKE_LIMIT,
    strikeWindowHours: cfg.DRIVER_CANCEL_STRIKE_WINDOW_HOURS,
    graceMinutes: cfg.DRIVER_CANCEL_GRACE_MINUTES,
    cooldownUntil: supply.inCooldown(u, Date.now()) ? u.cancelCooldownUntil : null,
    priorityDelaySeconds: supply.priorityDelaySeconds(strikeCountOf(u)),
  });
  function matchScore(driver, ride) {
    if (!driver.location) return 1e9;
    const pickupZone = supply.zoneFor(ride.pickup);
    const driverZone = supply.zoneFor(driver.location);
    const sameZoneBonus = pickupZone && driverZone && pickupZone.id === driverZone.id ? 1 : 0;
    return supply.effectiveDistanceKm(haversineKm(driver.location, ride.pickup), strikeCountOf(driver)) - sameZoneBonus;
  }
  // Aggregate-only zone board for admin + driver hints. Exact driver
  // locations are never included; riders never see this.
  function supplyBoard() {
    const nowMs = Date.now();
    const zones = supply.ZONES.map((zone) => ({ ...zone, online: 0, available: 0, busy: 0, openRequests: 0 }));
    const byId = new Map(zones.map((z) => [z.id, z]));
    let outsideOnline = 0;
    for (const u of db.users) {
      if (u.role !== 'driver' || !u.online) continue;
      const zone = supply.zoneFor(u.location);
      if (!zone) { outsideOnline += 1; continue; }
      const row = byId.get(zone.id);
      row.online += 1;
      if (driverActiveRide(u.id)) row.busy += 1; else row.available += 1;
    }
    for (const r of db.rides) {
      if (r.status !== 'requested') continue;
      const zone = supply.zoneFor(r.pickup);
      if (zone) byId.get(zone.id).openRequests += 1;
    }
    for (const row of zones) {
      row.lowSupply = row.available < cfg.ZONE_LOW_SUPPLY_THRESHOLD;
      row.highDemand = row.openRequests > row.available;
      delete row.lat; delete row.lng; delete row.radiusKm;
    }
    const recentCancellations = db.users
      .filter((u) => u.role === 'driver')
      .flatMap((u) => (u.cancelStrikes || []).map((st) => ({
        driverId: u.id, driverName: u.name, rideId: st.rideId, at: st.at, reason: st.reason,
        strikesInWindow: strikeCountOf(u, nowMs),
        cooldownUntil: supply.inCooldown(u, nowMs) ? u.cancelCooldownUntil : null,
      })))
      .filter((c) => nowMs - Date.parse(c.at) < strikeWindowMs())
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 50);
    return {
      generatedAt: nowIso(),
      lowSupplyThreshold: cfg.ZONE_LOW_SUPPLY_THRESHOLD,
      zones, outsideOnline, recentCancellations,
      cooldownDrivers: db.users.filter((u) => u.role === 'driver' && supply.inCooldown(u, nowMs))
        .map((u) => ({ driverId: u.id, driverName: u.name, cooldownUntil: u.cancelCooldownUntil, strikes: strikeCountOf(u, nowMs) })),
    };
  }
  // Hint for an idle online driver: nearest zone that is low on drivers and
  // has more open requests than available drivers. No surge, no fare change.
  function supplyHintFor(driver) {
    if (!driver.location || driverActiveRide(driver.id)) return null;
    const board = supplyBoard();
    const myZone = supply.zoneFor(driver.location);
    const candidates = board.zones
      .filter((z) => z.lowSupply && z.highDemand && z.id !== myZone?.id)
      .map((z) => ({ zone: z, distanceKm: haversineKm(driver.location, supply.ZONES.find((x) => x.id === z.id)) }))
      .filter((c) => c.distanceKm <= 25)
      .sort((a, b) => a.distanceKm - b.distanceKm);
    if (!candidates.length) return null;
    const { zone, distanceKm } = candidates[0];
    return {
      zoneId: zone.id, zoneName: zone.name, city: zone.city,
      distanceKm: Math.round(distanceKm * 10) / 10,
      availableDrivers: zone.available, openRequests: zone.openRequests,
      message: `Drivers needed in ${zone.name} — ${zone.openRequests} open request(s), ${zone.available} available driver(s). Moving closer may get you a ride sooner.`,
    };
  }
  const payToAccounts = () => ({
    jazzcash: process.env.JAZZCASH_RECEIVER || '',
    easypaisa: process.env.EASYPAISA_RECEIVER || '',
    accountName: process.env.PAYMENT_ACCOUNT_NAME || '',
  });
  const walletView = (u) => ({
    ...wallet.walletSummary(u, { lowBalanceThreshold: cfg.WALLET_LOW_BALANCE }),
    payTo: payToAccounts(),
    topupMin: cfg.WALLET_TOPUP_MIN,
    topupMax: cfg.WALLET_TOPUP_MAX,
    commission: u.role === 'driver' ? commissionSummary(u) : null,
    transactions: (u.walletTransactions || []).slice(-50).reverse().map(wallet.publicTransaction),
    topups: (u.topupRequests || []).slice(-10).reverse().map(wallet.publicTopup),
  });
  // Refund a wallet hold exactly once (rider cancel / request expiry).
  function refundWalletHold(ride) {
    if (ride.paymentMethod !== 'wallet' || !ride.walletHeld || ride.walletRefunded) return null;
    const rider = findUser(ride.riderId);
    if (!rider) return null;
    ride.walletRefunded = true;
    ride.paymentStatus = 'refunded';
    return wallet.addEntry(rider, {
      type: 'ride_refund', amount: ride.walletHeld, rideId: ride.id,
      note: 'Wallet fare refunded — ride cancelled',
    });
  }
  const pktDay = (iso) => new Date(Date.parse(iso) + PKT_OFFSET_MS).toISOString().slice(0, 10);

  // Driver KYC is mandatory: all four documents must be present before admin approval.
  const REQUIRED_DRIVER_DOCUMENTS = ['cnicFront', 'cnicBack', 'license', 'vehicleRegistration'];
  const hasAllDriverDocuments = (driver) => REQUIRED_DRIVER_DOCUMENTS.every((key) => !!driver.documents?.[key]?.file);

  // ---------- response shapes ----------

  function ownProfile(u) {
    const out = { id: u.id, name: u.name, phone: u.phone, email: u.email || null, emailVerified: u.emailVerified === true, role: u.role, gender: u.gender || null, profilePhotoData: u.profilePhotoData || null, createdAt: u.createdAt, phoneVerified: !!u.phoneVerified, hasDriverProfile: !!u.vehicleType, driverVerificationStatus: u.vehicleType ? (u.verificationStatus || 'pending') : null, favouritePlaces: u.favouritePlaces || {}, wallet: wallet.walletSummary(u, { lowBalanceThreshold: cfg.WALLET_LOW_BALANCE }) };
    if (u.role === 'driver') {
      Object.assign(out, {
        vehicleType: u.vehicleType,
        vehicleNumber: u.vehicleNumber,
        vehicleModel: u.vehicleModel,
        vehicleYear: u.vehicleYear ?? null,
        hasAirConditioning: driverHasAc(u),
        offersVip: driverOffersVip(u),
        vipApproved: driverVipApproved(u),
        vipStatus: vipStatusOf(u),
        vipCarPhotos: vipCarPhotoSummary(u),
        licenseNumber: u.licenseNumber,
        online: u.online,
        location: u.location,
        rating: u.rating,
        ratingCount: u.ratingCount,
        completedRides: completedRidesOf(u.id),
        verificationStatus: u.verificationStatus || 'pending',
        documentsSubmitted: hasAllDriverDocuments(u),
        commission: commissionSummary(u),
        cancellation: cancelSummary(u),
        zone: supply.zoneFor(u.location) ? { id: supply.zoneFor(u.location).id, name: supply.zoneFor(u.location).name, city: supply.zoneFor(u.location).city } : null,
      });
    }
    return out;
  }

  const completedRidesOf = (driverId) => db.rides.filter((r) => r.driverId === driverId && r.status === 'completed').length;

  const driverCard = (u, live = false) => ({
    name: u.name,
    phone: '', // Never expose personal numbers in ride payloads.
    vehicleType: u.vehicleType,
    vehicleNumber: u.vehicleNumber,
    vehicleModel: u.vehicleModel,
    hasAirConditioning: driverHasAc(u),
    offersVip: driverOffersVip(u),
    vipApproved: driverVipApproved(u),
    rating: u.rating,
    ratingCount: u.ratingCount,
    completedRides: completedRidesOf(u.id),
    location: live ? u.location : null,
    locationUpdatedAt: live ? (u.locationAt || null) : null,
  });

  function etaRouteKey(ride, driver, target) {
    return `${ride.status}|${driver.location.lat.toFixed(3)},${driver.location.lng.toFixed(3)}|${target.lat.toFixed(4)},${target.lng.toFixed(4)}`;
  }

  async function refreshDriverEtaRoute(ride, driver) {
    if (!ride || !driver?.location || !['accepted', 'started'].includes(ride.status)) return;
    const target = ride.status === 'accepted' ? ride.pickup : ride.dropoff;
    const key = etaRouteKey(ride, driver, target);
    const previous = driverEtaRoutes.get(ride.id);
    if (previous?.key === key && Date.now() - previous.updatedAt < 30000) return;
    if (Date.now() - (lastEtaRouteRequest.get(ride.id) || 0) < 12000) return;
    lastEtaRouteRequest.set(ride.id, Date.now());
    try {
      const route = await geo.route(driver.location, target, { vehicleType: ride.vehicleType });
      if (!Number.isFinite(route?.durationMin) || route.durationMin < 1) return;
      // Do not publish a result if the driver moved or the ride changed while routing.
      const currentRide = db.rides.find((item) => item.id === ride.id);
      const currentDriver = findUser(driver.id);
      if (!currentRide || currentRide.status !== ride.status || !currentDriver?.location ||
          etaRouteKey(currentRide, currentDriver, currentRide.status === 'accepted' ? currentRide.pickup : currentRide.dropoff) !== key) return;
      driverEtaRoutes.set(ride.id, {
        key,
        minutes: route.durationMin,
        distanceKm: route.distanceKm,
        // Shortest road route driver -> pickup/drop-off (same geo.route
        // selection as rider quote, incl. cars). Points let the driver map
        // and external navigation follow Pryder's shortest route instead of
        // a maps app re-choosing its fastest route.
        points: route.points || [],
        congestion: route.congestion || 'unknown',
        approximate: route.approximate === true,
        updatedAt: Date.now(),
      });
      ping(ride.riderId, 'ride_update', ride.id);
    } catch (error) {
      console.warn('Driver-to-pickup ETA route failed:', error.message);
    }
  }

  function etaMinutes(ride, driver) {
    if (!driver || !driver.location || !driver.locationAt || Date.now() - Date.parse(driver.locationAt) > (cfg.LOCATION_FRESH_MS || 120000)) return null;
    let target = null;
    if (ride.status === 'accepted') target = ride.pickup;
    else if (ride.status === 'started') target = ride.dropoff;
    if (!target) return null;
    const routed = driverEtaRoutes.get(ride.id);
    if (routed && routed.key === etaRouteKey(ride, driver, target) && Date.now() - routed.updatedAt < 60000) {
      return routed.minutes;
    }
    const km = haversineKm(driver.location, target) * ROAD_FACTOR;
    return Math.max(1, Math.round((km / RATES[ride.vehicleType].speedKmh) * 60));
  }

  function rideView(ride, viewer, { withRoute = true } = {}) {
    // eslint-disable-next-line no-unused-vars
    const { riderId, driverId, pin, excludedDrivers, route: routePoints, riderRating, ...rest } = ride;
    const out = { ...rest };
    if (withRoute) out.route = routePoints || [];
    // Fresh shortest driver->target route for participants (driver map +
    // navigation waypoints). Only while accepted/started and <60s old.
    const etaRouted = driverEtaRoutes.get(ride.id);
    const etaDriver = driverId ? findUser(driverId) : null;
    if (withRoute && etaRouted && etaDriver?.location && ['accepted', 'started'].includes(ride.status) &&
        etaRouted.key === etaRouteKey(ride, etaDriver, ride.status === 'accepted' ? ride.pickup : ride.dropoff) &&
        Date.now() - etaRouted.updatedAt < 60000) {
      out.driverRoute = etaRouted.points || [];
      out.driverRouteDistanceKm = etaRouted.distanceKm ?? null;
      out.driverRouteCongestion = etaRouted.congestion || 'unknown';
    } else if (withRoute) {
      out.driverRoute = [];
    }
    if (viewer.role === 'rider') {
      out.locationShareActive = !!(ride.locationShare?.active && ride.status === 'started' && Date.parse(ride.locationShare.expiresAt) > Date.now());
      if (ride.status === 'accepted' || ride.status === 'arrived') out.pin = pin;
      if (driverId) {
        const driver = findUser(driverId);
        out.driver = { ...driverCard(driver, isActive(ride)), phone: '' };
        out.etaMin = etaMinutes(ride, driver);
      }
    } else {
      out.earning = earningOf(ride.fare);
      // Ratings are private to the person who gave them: a driver sees only the rating they gave the rider.
      out.rating = riderRating || null;
      const rider = findUser(riderId);
      if (driverId === viewer.id && rider) out.rider = { name: rider.name, phone: '', rating: rider.rating || 0, ratingCount: rider.ratingCount || 0 };
    }
    return out;
  }

  // ---------- plumbing ----------

  function route(method, pattern, optsOrHandler, maybeHandler) {
    const handler = typeof optsOrHandler === 'function' ? optsOrHandler : maybeHandler;
    const options = typeof optsOrHandler === 'function' ? {} : optsOrHandler;
    const keys = [];
    const re = new RegExp(
      '^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$'
    );
    routes.push({ method, re, keys, handler, auth: !!(options.auth || options.role), role: options.role });
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(new HttpError(413, 'Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch {
          reject(new HttpError(400, 'Body must be valid JSON'));
        }
      });
      req.on('error', reject);
    });
  }


async function expireStaleRequests() {
  const cutoff = Date.now() - requestTtlMs;
  const expired = [];

  const walletSnapshots = [];
  for (const r of db.rides) {
    if (r.status === 'requested' && Date.parse(r.requestedAt || r.createdAt) < cutoff) {
      r.status = 'cancelled';
      r.cancelledBy = 'system';
      r.cancelledAt = nowIso();
      r.cancellationReason = 'No driver accepted within the request time limit.';
      if (r.paymentMethod === 'wallet' && r.walletHeld && !r.walletRefunded) {
        const rider = findUser(r.riderId);
        if (rider) walletSnapshots.push({ rider, balance: wallet.balanceOf(rider), ledger: (rider.walletTransactions || []).length, ride: r });
        refundWalletHold(r);
      }
      expired.push(r);
    }
  }

  if (expired.length) {
    try {
      if (coreRepository) {
        await Promise.all(expired.map(r => coreRepository.saveRide(r)));
        await Promise.all(walletSnapshots.map((snap) => coreRepository.saveUser(snap.rider)));
      }

      store.save();
      expired.forEach(onExpired);
    } catch (error) {
      for (const r of expired) {
        r.status = 'requested';
        delete r.cancelledBy;
        delete r.cancelledAt;
        if (r.walletRefunded) { r.walletRefunded = false; r.paymentStatus = 'held'; }
      }
      for (const snap of walletSnapshots) {
        snap.rider.walletBalance = snap.balance;
        snap.rider.walletTransactions.length = snap.ledger;
      }

      throw error;
    }
  }
}

  function getParticipantRide(id, user) {
    const ride = db.rides.find((r) => r.id === id);
    if (!ride || (ride.riderId !== user.id && ride.driverId !== user.id)) {
      throw new HttpError(404, 'Ride not found');
    }
    return ride;
  }

  function getDriverRide(id, user, expectedStatus, message) {
    const ride = db.rides.find((r) => r.id === id && r.driverId === user.id);
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (ride.status !== expectedStatus) throw new HttpError(409, message);
    return ride;
  }

  function twilioAuthHeader() {
    const user = process.env.TWILIO_API_KEY_SID || process.env.TWILIO_ACCOUNT_SID;
    const pass = process.env.TWILIO_API_KEY_SECRET || process.env.TWILIO_AUTH_TOKEN;
    return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  }

  async function twilioVerify(pathname, fields) {
    const url = `https://verify.twilio.com/v2/Services/${process.env.TWILIO_VERIFY_SERVICE_SID}/${pathname}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: twilioAuthHeader(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = response.status === 429 ? 'Too many verification requests. Please wait before trying again.' : 'Phone verification service could not complete the request. Check the number and try again.';
      throw new HttpError(response.status === 429 ? 429 : 502, message);
    }
    return data;
  }

  function phoneE164(localPhone) { return `+92${localPhone.slice(1)}`; }

  async function sendOrCheckPhoneOtp(action, fields) {
    if (opts.phoneVerify) return opts.phoneVerify(action, fields);
    return twilioVerify(action, fields);
  }

  function decodeDocument(dataUrl, label) {
    if (typeof dataUrl !== 'string') throw new HttpError(400, `${label} image is required`);
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) throw new HttpError(400, `${label} must be a JPEG, PNG or WebP image`);
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new HttpError(400, `${label} must be smaller than 2 MB`);
    return { bytes, mimeType: `image/${match[1]}`, extension: match[1] === 'jpeg' ? 'jpg' : match[1] };
  }

  // Proof of a commission transfer: a screenshot/photo or a PDF receipt, up to 2 MB.
  function decodeProof(dataUrl) {
    if (typeof dataUrl !== 'string') throw new HttpError(400, 'Upload a screenshot, photo or PDF of your transaction as proof');
    const match = /^data:(image\/jpeg|image\/png|image\/webp|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) throw new HttpError(400, 'Proof must be a JPEG, PNG or WebP image or a PDF');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new HttpError(400, 'Proof must be smaller than 2 MB');
    if (match[1] === 'application/pdf' && bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'That file is not a valid PDF');
    const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[match[1]];
    return { bytes, mimeType: match[1], extension };
  }

  // Never expose storage paths; clients only learn whether proof exists.
  const publicCommissionPayment = ({ proof, ...p }) => ({ ...p, hasProof: !!proof });

  // ---------- semi-auto payment verification ----------
  // OCR the uploaded receipt locally and auto-approve ONLY an exact
  // amount+reference+receiver+recent-date match with a unique reference and
  // a never-seen proof image. Everything else stays pending_review with
  // reasons for the admin exception queue. Never auto-rejects.
  async function storeProof(user, kind, id, proofDoc) {
    const hash = paymentVerify.proofHash(proofDoc.bytes);
    let proof;
    if (coreRepository?.uploadDriverDocument) {
      const file = `${kind}-proofs/${user.id}/${id}.${proofDoc.extension}`;
      await coreRepository.uploadDriverDocument(file, proofDoc.bytes, proofDoc.mimeType);
      proof = { file, storagePath: file, mimeType: proofDoc.mimeType, uploadedAt: nowIso(), hash };
    } else {
      fs.mkdirSync(privateDocsDir, { recursive: true });
      const file = `${kind}-${user.id}-${id}.${proofDoc.extension}`;
      fs.writeFileSync(path.join(privateDocsDir, file), proofDoc.bytes, { mode: 0o600 });
      proof = { file, mimeType: proofDoc.mimeType, uploadedAt: nowIso(), hash };
    }
    return proof;
  }

  const proofHashSeen = (hash) => !!hash && db.users.some((u) =>
    (u.topupRequests || []).some((t) => t.proof?.hash === hash && t.status !== 'rejected') ||
    (u.commissionPayments || []).some((pay) => pay.proof?.hash === hash && pay.status !== 'rejected'));

  async function verifyProof({ user, kind, amount, method, reference, proofDoc, proof }) {
    const accounts = payToAccounts();
    const { text, engine } = await paymentVerify.extractProofText(proofDoc.bytes, proofDoc.mimeType, { ocr: opts.paymentOcr });
    const verdict = paymentVerify.evaluatePayment({
      text, amount, reference,
      receiver: method === 'jazzcash' ? accounts.jazzcash : accounts.easypaisa,
      accountName: accounts.accountName,
      maxAgeDays: cfg.PAYMENT_PROOF_MAX_AGE_DAYS,
      duplicateProof: proofHashSeen(proof.hash),
    });
    const verification = {
      engine,
      outcome: verdict.autoApprove && cfg.PAYMENT_AUTO_APPROVE ? 'auto_approved' : 'needs_review',
      reasons: cfg.PAYMENT_AUTO_APPROVE ? verdict.reasons : [...verdict.reasons, 'auto_approve_disabled'],
      extracted: verdict.extracted,
      checkedAt: nowIso(),
    };
    await persistAdminAudit({
      id: crypto.randomUUID(), adminId: 'system', adminUsername: 'auto-verify',
      action: verification.outcome === 'auto_approved' ? 'payment.auto_approved' : 'payment.needs_review',
      targetType: kind, targetId: user.id,
      summary: verification.outcome === 'auto_approved'
        ? `Payment of PKR ${amount} auto-approved by exact receipt match (${kind}).`
        : `Payment of PKR ${amount} queued for admin review: ${verification.reasons.join(', ')} (${kind}).`,
      metadata: { amount, method, reasons: verification.reasons, engine, referenceSuffix: reference.slice(-4) },
      reason: '', createdAt: nowIso(),
    }).catch((e) => console.error('Auto-verify audit log failed:', e.message));
    return verification;
  }

  // Public account-deletion request page/API for Google Play compliance.
  route('POST', '/api/account-deletion-requests', async ({ body }) => {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) : '';
    const role = ['rider', 'driver', 'unknown'].includes(body.role) ? body.role : 'unknown';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter the email address linked to your PRYDER account.');
    if (phone.length < 6) throw new HttpError(400, 'Enter the phone number linked to your PRYDER account.');
    const request = { id: crypto.randomUUID(), email, phone, role, status: 'pending', createdAt: nowIso() };
    if (!coreRepository?.createAccountDeletionRequest) throw new HttpError(503, 'Account deletion service is temporarily unavailable. Please email PRYDER support.');
    try { await coreRepository.createAccountDeletionRequest(request); }
    catch (error) { console.error('Could not persist account deletion request:', error.message); throw new HttpError(503, 'We could not securely save your request. Please try again later or email PRYDER support.'); }
    db.accountDeletionRequests.push(request);
    if (db.accountDeletionRequests.length > 1000) db.accountDeletionRequests.splice(0, db.accountDeletionRequests.length - 1000);
    store.save();
    let notified = false;
    try { notified = await sendAdminNotificationEmail('Account deletion request', 'New account deletion request. Reference: ' + request.id + '. Account email: ' + email + '. Phone: ' + phone + '. Account type: ' + role + '. Verify ownership and process the request.'); }
    catch (error) { console.error('Account deletion notification failed:', error.message); }
    return { ok: true, requestId: request.id, notificationSent: notified, message: 'Your request has been recorded. PRYDER support will verify account ownership and contact you about the deletion.' };
  });

  // ---------- public routes ----------

  // push=false means FCM_SERVICE_ACCOUNT_JSON is missing or unreadable on this server (no secrets are exposed).
  route('GET', '/api/health', () => ({ ok: true, time: nowIso(), push: !!push.enabled, voiceCalling: !!(process.env.DAILY_API_KEY || '').trim() }));

  route('GET', '/api/meta', () => ({
    currency: 'PKR',
    commissionRate: cfg.COMMISSION_RATE,
    vehicleTypes: Object.entries(RATES).map(([id, r]) => ({ id, label: r.label, seats: r.seats })),
    acCarFareMultiplier: AC_CAR_FARE_MULTIPLIER,
    vipCarFareMultiplier: VIP_CAR_FARE_MULTIPLIER,
    places: PLACES,
  }));

  route('POST', '/api/fare/estimate', { auth: true }, async ({ user, body }) => {
    geoLimit(user);
    const { plan, q } = await planTrip(body);
    return { distanceKm: q.distanceKm, options: q.options, route: plan.points, approximate: plan.approximate, congestion: plan.congestion || 'unknown' };
  });

  // ---------- auth ----------

  route('GET', '/api/auth/otp/config', () => ({ enabled: otpConfigured || process.env.REQUIRE_PHONE_OTP === 'true' }));

  route('POST', '/api/auth/otp/start', async ({ body }) => {
    if (!otpConfigured) throw new HttpError(503, 'Phone OTP is not configured. The administrator must add Twilio Verify credentials.');
    const phone = v.normalizePhone(body.phone);
    if (db.users.some((u) => u.phone === phone)) throw new HttpError(409, 'An account with this phone number already exists');
    const recent = otpStarts.get(phone) || [];
    const valid = recent.filter((time) => Date.now() - time < 10 * 60 * 1000);
    if (valid.length >= 3) throw new HttpError(429, 'Too many codes requested. Try again in 10 minutes.');
    valid.push(Date.now()); otpStarts.set(phone, valid);
    await sendOrCheckPhoneOtp('Verifications', { To: phoneE164(phone), Channel: 'sms' });
    return { ok: true, message: 'Verification code sent by SMS.' };
  });

  route('POST', '/api/auth/otp/check', async ({ body }) => {
    if (!otpConfigured) throw new HttpError(503, 'Phone OTP is not configured.');
    const phone = v.normalizePhone(body.phone);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!/^\d{4,10}$/.test(code)) throw new HttpError(400, 'Enter the verification code from your SMS.');
    const result = await sendOrCheckPhoneOtp('VerificationCheck', { To: phoneE164(phone), Code: code });
    if (result.status !== 'approved') throw new HttpError(400, 'That verification code is incorrect or expired.');
    const ticket = crypto.randomBytes(32).toString('base64url');
    otpTickets.set(ticket, { phone, expiresAt: Date.now() + 10 * 60 * 1000 });
    return { verified: true, ticket };
  });

  route('POST', '/api/auth/register', async (ctx) => {
    const { body } = ctx;
    if (body.role !== 'rider' && body.role !== 'driver') {
      throw new HttpError(400, 'Role must be rider or driver');
    }
    const gender = typeof body.gender === 'string' ? body.gender.toLowerCase() : '';
    if (!['male', 'female'].includes(gender)) throw new HttpError(400, 'Choose male or female for your gender.');
    const user = {
      id: crypto.randomUUID(),
      role: body.role,
      name: v.cleanString(body.name, 'Name', 2, 60),
      gender,
      cnicNumber: v.cnic(body.cnicNumber),
      profilePhotoData: null,
      phone: v.normalizePhone(body.phone),
      email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
      emailVerified: false,
      passwordHash: null,
      createdAt: nowIso(),
    };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) || user.email.length > 254) {
      throw new HttpError(400, 'Enter a valid email address. A verified email is required for password recovery.');
    }
    if (otpConfigured || process.env.REQUIRE_PHONE_OTP === 'true') {
      const ticket = typeof body.otpTicket === 'string' ? body.otpTicket : '';
      const verified = otpTickets.get(ticket);
      if (!verified || verified.phone !== user.phone || verified.expiresAt < Date.now()) {
        throw new HttpError(403, 'Verify your mobile number by SMS before creating your account.');
      }
      otpTickets.delete(ticket);
      user.phoneVerified = true;
    } else {
      user.phoneVerified = false;
    }
    const pw = v.password(body.password);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) || user.email.length > 254) {
      throw new HttpError(400, 'Enter a valid email address. It will be used for password recovery.');
    }
    if (db.users.some((u) => (u.email || '').toLowerCase() === user.email)) {
      throw new HttpError(409, 'An account with this email address already exists');
    }
    if (db.users.some((u) => u.phone === user.phone)) {
      throw new HttpError(409, 'An account with this phone number already exists');
    }
    if (db.users.some((u) => u.cnicNumber && u.cnicNumber === user.cnicNumber)) {
      throw new HttpError(409, 'An account with this CNIC number already exists');
    }
    if (user.role === 'driver') {
      if (!cfg.VEHICLE_TYPES.includes(body.vehicleType)) {
        throw new HttpError(400, 'Choose a vehicle type: bike, rickshaw or car');
      }
      user.vehicleType = body.vehicleType;
      user.vehicleNumber = v.cleanString(body.vehicleNumber, 'Vehicle number', 3, 15).toUpperCase();
      user.vehicleModel = body.vehicleModel ? v.cleanString(body.vehicleModel, 'Vehicle model', 1, 40) : '';
      user.hasAirConditioning = parseAirConditioningFlag(body.hasAirConditioning, body.vehicleType, 'Tell us whether your car has air conditioning (true or false).');
      user.offersVip = parseOffersVip(body.offersVip, body.vehicleType, user.hasAirConditioning);
      user.vehicleYear = parseVehicleYear(body.vehicleYear, user.offersVip);
      user.vipApproved = false; // only an admin can approve VIP, never the driver
      user.licenseNumber = v.cleanString(body.licenseNumber, 'License number', 5, 25);
      user.online = false;
      user.verificationStatus = 'pending';
      user.location = null;
      user.rating = 0;
      user.ratingCount = 0;
    }
      user.passwordHash = hashPassword(pw);
    const verificationToken = crypto.randomBytes(32).toString('base64url');
    user.emailVerificationTokenHash = emailTokenHash(verificationToken);
    user.emailVerificationExpiresAt = Date.now() + 24 * 60 * 60 * 1000;

    // Save to Supabase before confirming registration.
    if (coreRepository) {
      try {
        await coreRepository.saveUser(user);
      } catch (error) {
        // PostgreSQL unique indexes backstop the in-memory duplicate checks under concurrent signups.
        if (error?.code === '23505' || /duplicate key|unique constraint/i.test(error?.message || '')) {
          throw new HttpError(409, 'An account with this phone number or CNIC already exists.');
        }
        throw error;
      }
    }

    db.users.push(user);
    store.save();
    const verifyUrl = `${process.env.PUBLIC_API_URL}/verify-email?token=${encodeURIComponent(verificationToken)}`;
    try {
      await sendTransactionalEmail(user.email, 'Verify your PRYDER email address',
        `<p>Welcome to PRYDER. Verify your email address to enable secure password recovery.</p><p><a href="${verifyUrl}">Verify email address</a></p><p>This link expires in 24 hours and can only be used once.</p>`);
    } catch (error) {
      // Keep the account, but recovery remains disabled until email verification is completed.
      console.error('PRYDER email verification email could not be sent:', error.message);
    }

    ctx.status = 201;
    return { token: signToken({ uid: user.id, ver: user.authVersion || 0, exp: Date.now() + cfg.TOKEN_TTL_MS }, secret), user: ownProfile(user) };
  });

  route('POST', '/api/auth/login', ({ body }) => {
    const identity = typeof (body.identity ?? body.phone) === 'string' ? String(body.identity ?? body.phone).trim() : '';
    const digits = identity.replace(/[\s-]/g, '');
    const isCnic = /^\d{13}$/.test(digits);
    let normalized;
    try { normalized = isCnic ? digits : v.normalizePhone(identity); }
    catch { normalized = identity.toLowerCase(); }
    const attemptKey = `${isCnic ? 'cnic' : 'login'}:${normalized}`;
    const attempt = loginAttempts.get(attemptKey);
    if (attempt && attempt.resetAt > Date.now() && attempt.count >= 10) {
      throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
    }
    const user = isCnic
      ? db.users.find((u) => u.cnicNumber === normalized)
      : db.users.find((u) => u.phone === normalized);
    if (!user || typeof body.password !== 'string' || !verifyPassword(body.password, user.passwordHash)) {
      const fresh = attempt && attempt.resetAt > Date.now() ? attempt : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      fresh.count += 1;
      loginAttempts.set(attemptKey, fresh);
      throw new HttpError(401, 'Invalid mobile/CNIC number or password');
    }
    loginAttempts.delete(attemptKey);
    return { token: signToken({ uid: user.id, ver: user.authVersion || 0, exp: Date.now() + cfg.TOKEN_TTL_MS }, secret), user: ownProfile(user) };
  });

  // Email-based recovery: only a previously verified email address can receive a reset link.
  route('POST', '/api/auth/password/forgot/start', async ({ body }) => {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new HttpError(400, 'Enter the email address registered to your PRYDER account.');
    }
    const recent = recoveryStarts.get(email) || [];
    const valid = recent.filter((time) => Date.now() - time < 10 * 60 * 1000);
    if (valid.length >= 3) throw new HttpError(429, 'Too many recovery requests. Try again in 10 minutes.');
    valid.push(Date.now()); recoveryStarts.set(email, valid);
    const user = db.users.find((u) => (u.email || '').toLowerCase() === email && u.emailVerified === true);
    // Identical response prevents account and email enumeration.
    if (user) {
      const token = crypto.randomBytes(32).toString('base64url');
      user.passwordResetTokenHash = emailTokenHash(token);
      user.passwordResetExpiresAt = Date.now() + 30 * 60 * 1000;
      if (coreRepository) await coreRepository.saveUser(user);
      store.save();
      const resetUrl = `${process.env.PUBLIC_API_URL}/reset-password?token=${encodeURIComponent(token)}`;
      await sendTransactionalEmail(user.email, 'Reset your PRYDER password',
        `<p>We received a request to reset your PRYDER password.</p><p><a href="${resetUrl}">Create a new password</a></p><p>This link expires in 30 minutes and can only be used once. If you did not request this, ignore this email.</p>`);
    }
    return { ok: true, message: 'If this verified email is registered, a password-reset link has been sent.' };
  });

  route('POST', '/api/auth/password/email-reset', async ({ body }) => {
    const token = typeof body.token === 'string' ? body.token : '';
    const newPassword = v.password(body.newPassword);
    if (!token || token.length > 200) throw new HttpError(400, 'This password-reset link is invalid or expired.');
    const tokenHash = emailTokenHash(token);
    const user = db.users.find((u) => u.passwordResetTokenHash === tokenHash);
    if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt < Date.now()) {
      throw new HttpError(401, 'This password-reset link is invalid or expired. Request a new link.');
    }
    user.passwordHash = hashPassword(newPassword);
    user.authVersion = (user.authVersion || 0) + 1;
    user.passwordUpdatedAt = nowIso();
    user.passwordResetAt = user.passwordUpdatedAt;
    user.passwordResetCount = (user.passwordResetCount || 0) + 1;
    delete user.passwordResetTokenHash;
    delete user.passwordResetExpiresAt;
    const event = { id: crypto.randomUUID(), userId: user.id, eventType: 'password_reset_completed', createdAt: user.passwordResetAt };
    db.passwordRecoveryEvents.push(event);
    if (coreRepository) {
      await coreRepository.saveUser(user);
      if (coreRepository.savePasswordRecoveryEvent) await coreRepository.savePasswordRecoveryEvent(event);
    }
    store.save();
    return { ok: true, message: 'Password updated. You can now log in using your mobile number or CNIC.' };
  });

  route('POST', '/api/admin/login', ({ body }) => {
    const attempt = adminLoginAttempts.get('admin');
    if (attempt && attempt.resetAt > Date.now() && attempt.count >= 5) throw new HttpError(429, 'Too many admin login attempts. Try again in 15 minutes.');
    if (!adminUser) throw new HttpError(503, 'Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD (at least 12 characters).');
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    if (username !== adminUser.username || typeof body.password !== 'string' || !verifyPassword(body.password, adminUser.passwordHash)) {
      const fresh = attempt && attempt.resetAt > Date.now() ? attempt : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      fresh.count += 1; adminLoginAttempts.set('admin', fresh);
      throw new HttpError(401, 'Invalid administrator username or password');
    }
    adminLoginAttempts.delete('admin');
    return { token: signToken({ uid: adminUser.id, exp: Date.now() + 8 * 60 * 60 * 1000 }, secret), admin: { name: adminUser.name, username: adminUser.username, role: 'admin' } };
  });

  // ---------- rider / driver support inbox ----------
  function publicSupportChat(chat) {
    return { id: chat.id, subject: chat.subject, category: chat.category, status: chat.status,
      createdAt: chat.createdAt, updatedAt: chat.updatedAt, aiStatus: chat.aiStatus || 'off', needsHuman: !!chat.needsHuman, priority: chat.priority || 'normal', aiSummary: chat.aiSummary || '',
      messages: chat.messages.map((m) => ({ id: m.id, senderRole: m.senderRole, senderName: m.senderName, text: m.text, createdAt: m.createdAt })) };
  }
  async function persistSupportChat(chat) {
    store.save();
    if (supportRepository) await supportRepository.save(chat);
  }
  async function notifyHumanSupport(chat) {
    const tokens = (process.env.ADMIN_FCM_TOKENS || '').split(',').map(t => t.trim()).filter(Boolean);
    const title = chat.priority === 'urgent' ? 'PRYDER urgent safety alert' : 'PRYDER support needs you';
    const body = `${chat.priority === 'urgent' ? 'URGENT · ' : ''}${chat.userRole}: ${chat.subject}`.slice(0, 160);
    if (push.enabled && tokens.length) {
      await Promise.all(tokens.map(token => push.send(token, { title, body, data: { type: 'support_escalation', chatId: chat.id, priority: chat.priority || 'normal' } })));
    }
    sendAdminNotificationEmail(title, `${chat.priority || 'normal'} priority support conversation needs human review. Open the dashboard Support inbox.`).catch(error => console.warn('Admin support email failed:', error.message));
  }
  async function supportMessage(chat, user, text) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean || clean.length > 2000) throw new HttpError(400, 'Message must contain 1–2000 characters');
    const message = { id: crypto.randomUUID(), senderId: user.id, senderRole: user.role, senderName: user.name, text: clean, createdAt: nowIso() };
    chat.messages.push(message); chat.updatedAt = message.createdAt;
    if (user.role === 'admin') { chat.status = 'answered'; chat.needsHuman = false; chat.aiStatus = 'human_replied'; }
    else { chat.status = 'open'; chat.needsHuman = false; chat.aiStatus = 'processing'; }
    await persistSupportChat(chat);
    if (user.role === 'admin') ping(chat.userId, 'support_update'); else ping('__admin__', 'ops_update');
    return message;
  }
  async function runSupportAI(chat) {
    const result = await supportAI.reply(chat);
    chat.priority = result.priority || 'normal';
    chat.aiSummary = result.summary || '';
    chat.needsHuman = !!result.escalated;
    chat.aiStatus = result.escalated ? 'escalated' : 'resolved';
    if (result.reply && !result.escalated) {
      const message = { id: crypto.randomUUID(), senderId: '__pryder_ai__', senderRole: 'assistant', senderName: 'PRYDER AI Support', text: result.reply, createdAt: nowIso() };
      chat.messages.push(message); chat.updatedAt = message.createdAt; chat.status = 'answered';
      await persistSupportChat(chat);
      ping(chat.userId, 'support_update');
    } else {
      chat.updatedAt = nowIso();
      await persistSupportChat(chat);
      await notifyHumanSupport(chat);
      ping('__admin__', 'ops_update');
    }
  }
  route('GET', '/api/support/chats', { auth: true }, ({ user }) => ({ chats: db.supportChats.filter(c => c.userId === user.id).sort((a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(publicSupportChat) }));
  route('POST', '/api/support/chats', { auth: true }, async ({ user, body }) => {
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0,100) : '';
    const category = ['ride','payment','account','safety','other'].includes(body.category) ? body.category : 'other';
    if (subject.length < 3) throw new HttpError(400, 'Enter a short subject for your issue');
    const chat = { id: crypto.randomUUID(), userId: user.id, userName: user.name, userPhone: user.phone, userRole: user.role, subject, category, status: 'open', aiStatus: 'processing', needsHuman: false, priority: 'normal', aiSummary: '', createdAt: nowIso(), updatedAt: nowIso(), messages: [] };
    db.supportChats.push(chat); await supportMessage(chat, user, body.message || 'Hello, I need help.'); await runSupportAI(chat);
    return { chat: publicSupportChat(chat) };
  });
  route('GET', '/api/support/chats/:id', { auth: true }, ({ user, params }) => {
    const chat = db.supportChats.find(c => c.id === params.id && c.userId === user.id);
    if (!chat) throw new HttpError(404, 'Support conversation not found');
    return { chat: publicSupportChat(chat) };
  });
  route('POST', '/api/support/chats/:id/messages', { auth: true }, async ({ user, params, body }) => {
    const chat = db.supportChats.find(c => c.id === params.id && c.userId === user.id);
    if (!chat) throw new HttpError(404, 'Support conversation not found');
    if (chat.status === 'closed') throw new HttpError(409, 'This conversation is closed. Open a new support request.');
    await supportMessage(chat, user, body.message); await runSupportAI(chat);
    return { chat: publicSupportChat(chat) };
  });
  route('GET', '/api/admin/support/chats', { role: 'admin' }, () => ({ chats: db.supportChats.slice().sort((a,b) => Date.parse(b.updatedAt)-Date.parse(a.updatedAt)).map(c => ({ ...publicSupportChat(c), userName:c.userName, userPhone:c.userPhone, userRole:c.userRole, userId:c.userId })) }));
  route('POST', '/api/admin/support/chats/:id/messages', { role: 'admin' }, async ({ user, params, body }) => {
    const chat = db.supportChats.find(c => c.id === params.id);
    if (!chat) throw new HttpError(404, 'Support conversation not found');
    await supportMessage(chat, user, body.message);
    return { chat: publicSupportChat(chat) };
  });
  route('POST', '/api/admin/support/chats/:id/close', { role: 'admin' }, async ({ params }) => {
    const chat = db.supportChats.find(c => c.id === params.id);
    if (!chat) throw new HttpError(404, 'Support conversation not found');
    chat.status = 'closed'; chat.needsHuman = false; chat.updatedAt = nowIso(); await persistSupportChat(chat); ping(chat.userId, 'support_update');
    return { chat: publicSupportChat(chat) };
  });

  route('GET', '/api/admin/audit-logs', { role: 'admin' }, async ({ query }) => {
    const limit = Math.max(1, Math.min(200, Number.parseInt(query.limit || '100', 10) || 100));
    const before = typeof query.before === 'string' && !Number.isNaN(Date.parse(query.before)) ? query.before : null;
    const logs = coreRepository?.listAdminAuditLogs
      ? await coreRepository.listAdminAuditLogs(limit, before)
      : db.adminAuditLogs.filter(entry => !before || Date.parse(entry.createdAt) < Date.parse(before)).slice(0, limit);
    return { logs, hasMore: logs.length === limit };
  });

  route('GET', '/api/admin/overview', { role: 'admin' }, () => {
    const completed = db.rides.filter((r) => r.status === 'completed');
    const settled = completed.filter((r) => r.paymentStatus === 'paid');
    const revenue = settled.reduce((sum, r) => sum + Math.round(Number(r.fare || 0) * cfg.COMMISSION_RATE), 0);
    return {
      users: db.users.length,
      riders: db.users.filter((u) => u.role === 'rider').length,
      drivers: db.users.filter((u) => u.role === 'driver').length,
      onlineDrivers: db.users.filter((u) => u.role === 'driver' && u.online).length,
      pendingDrivers: db.users.filter((u) => u.role === 'driver' && (u.verificationStatus || 'pending') === 'pending').length,
      openSosAlerts: db.sosAlerts.filter((a) => a.status === 'open').length,
      rides: db.rides.length,
      activeRides: db.rides.filter((r) => cfg.ACTIVE_STATUSES.includes(r.status)).length,
      completedRides: completed.length,
      cancelledRides: db.rides.filter((r) => r.status === 'cancelled').length,
      grossFares: completed.reduce((sum, r) => sum + Number(r.fare || 0), 0),
      collectedFares: settled.reduce((sum, r) => sum + Number(r.fare || 0), 0),
      platformRevenue: revenue,
      paidPayments: db.rides.filter((r) => r.paymentStatus === 'paid').length,
      pendingPayments: db.rides.filter((r) => ['due', 'awaiting_reference', 'pending_review'].includes(r.paymentStatus)).length,
    };
  });

  route('GET', '/api/admin/supply-zones', { role: 'admin' }, () => supplyBoard());

  route('GET', '/api/admin/monitoring', { role: 'admin' }, () => {
    const now = Date.now();
    const staleAfterMs = cfg.LOCATION_FRESH_MS;
    const activeRides = db.rides
      .filter((r) => cfg.ACTIVE_STATUSES.includes(r.status))
      .sort((a, b) => Date.parse(b.updatedAt || b.createdAt) - Date.parse(a.updatedAt || a.createdAt))
      .map((r) => {
        const driver = r.driverId ? findUser(r.driverId) : null;
        const rider = findUser(r.riderId);
        return {
          id: r.id, status: r.status, vehicleType: r.vehicleType, requiresAirConditioning: rideNeedsAc(r), serviceTier: rideTier(r),
          pickup: r.pickup?.name || '', dropoff: r.dropoff?.name || '',
          createdAt: r.createdAt, acceptedAt: r.acceptedAt || null,
          startedAt: r.startedAt || null,
          riderName: rider?.name || 'Unknown',
          driverId: driver?.id || null, driverName: driver?.name || null,
          driverOnline: !!driver?.online,
          driverLocationAt: driver?.locationAt || null,
        };
      });
    const drivers = db.users.filter((u) => u.role === 'driver').map((u) => {
      const ageMs = u.locationAt ? Math.max(0, now - Date.parse(u.locationAt)) : null;
      const activeRide = db.rides.find((r) => r.driverId === u.id && cfg.ACTIVE_STATUSES.includes(r.status));
      let gpsState = 'offline';
      if (u.online) gpsState = ageMs === null ? 'no_gps' : ageMs > staleAfterMs ? 'stale' : 'live';
      return {
        id: u.id, name: u.name, phone: u.phone,
        vehicleType: u.vehicleType || null, vehicleNumber: u.vehicleNumber || null,
        hasAirConditioning: driverHasAc(u), offersVip: driverOffersVip(u), vipApproved: driverVipApproved(u),
        online: !!u.online, verificationStatus: u.verificationStatus || 'pending',
        location: u.location || null, locationAt: u.locationAt || null,
        locationAgeSeconds: ageMs === null ? null : Math.floor(ageMs / 1000),
        gpsState, rating: u.rating ?? null, ratingCount: u.ratingCount || 0,
        activeRide: activeRide ? { id: activeRide.id, status: activeRide.status } : null,
        zone: supply.zoneFor(u.location)?.name || null,
        cancellation: cancelSummary(u),
      };
    });
    const openSos = db.sosAlerts.filter((a) => a.status === 'open')
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 20)
      .map((a) => ({ id: a.id, userName: a.userName, userRole: a.userRole, phone: a.phone, message: a.message, rideId: a.rideId, location: a.location, createdAt: a.createdAt }));
    const alerts = [];
    for (const d of drivers) {
      if (d.online && d.gpsState === 'no_gps') alerts.push({ id: `gps-none-${d.id}`, severity: 'warning', type: 'gps_missing', title: 'Driver has no GPS fix', detail: `${d.name} is online but has not reported a location.`, createdAt: null, driverId: d.id });
      else if (d.online && d.gpsState === 'stale') alerts.push({ id: `gps-stale-${d.id}`, severity: 'warning', type: 'gps_stale', title: 'Driver GPS is stale', detail: `${d.name}'s last location was ${Math.floor((d.locationAgeSeconds || 0) / 60)} min ago.`, createdAt: d.locationAt, driverId: d.id });
      if (d.online && d.verificationStatus !== 'approved') alerts.push({ id: `unapproved-${d.id}`, severity: 'critical', type: 'unapproved_online', title: 'Unapproved driver online', detail: `${d.name} is online with ${d.verificationStatus} verification.`, createdAt: null, driverId: d.id });
      if (d.activeRide && d.online && d.gpsState !== 'live') alerts.push({ id: `ride-gps-${d.id}`, severity: 'critical', type: 'active_ride_gps', title: 'Active ride without fresh GPS', detail: `${d.name} has an ${d.activeRide.status} ride but no fresh location.`, createdAt: d.locationAt, driverId: d.id, rideId: d.activeRide.id });
    }
    for (const a of openSos) alerts.push({ id: `sos-${a.id}`, severity: 'critical', type: 'sos', title: 'Emergency SOS received', detail: `${a.userName} (${a.userRole}) · ${a.message}`, createdAt: a.createdAt, sosId: a.id, rideId: a.rideId });
    for (const r of activeRides) {
      if (r.status === 'requested' && now - Date.parse(r.createdAt) > 5 * 60 * 1000) {
        alerts.push({ id: `waiting-${r.id}`, severity: 'warning', type: 'ride_waiting', title: 'Ride waiting for a driver', detail: `Ride ${r.id.slice(0, 8)} has been waiting more than 5 minutes.`, createdAt: r.createdAt, rideId: r.id });
      }
    }
    return {
      generatedAt: nowIso(), staleAfterSeconds: Math.floor(staleAfterMs / 1000),
      summary: {
        onlineDrivers: drivers.filter((d) => d.online).length,
        liveGpsDrivers: drivers.filter((d) => d.gpsState === 'live').length,
        staleGpsDrivers: drivers.filter((d) => d.gpsState === 'stale').length,
        missingGpsDrivers: drivers.filter((d) => d.gpsState === 'no_gps').length,
        activeRides: activeRides.length, openSos: openSos.length,
        criticalAlerts: alerts.filter((a) => a.severity === 'critical').length,
        warningAlerts: alerts.filter((a) => a.severity === 'warning').length,
      },
      drivers, activeRides, openSos,
      alerts: alerts.sort((a, b) => (a.severity === 'critical' ? -1 : 1) - (b.severity === 'critical' ? -1 : 1) || Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0)),
    };
  });


  // Read-only AI briefing: the model receives aggregate counts only, never names, phones,
  // transaction references, identity documents, precise locations or message contents.
  function adminAiSnapshot() {
    const completed = db.rides.filter(r => r.status === 'completed');
    const collected = completed.filter(r => r.paymentStatus === 'paid');
    const pendingPayments = completed.filter(r => ['due', 'awaiting_reference', 'pending_review'].includes(r.paymentStatus));
    const drivers = db.users.filter(u => u.role === 'driver');
    const openSos = db.sosAlerts.filter(a => a.status === 'open');
    const pendingCommission = drivers.reduce((sum, driver) => sum + (driver.commissionPayments || []).filter(p => p.status === 'pending_review').length, 0);
    const counts = {
      users: db.users.length, drivers: drivers.length,
      onlineDrivers: drivers.filter(d => d.online).length,
      pendingDriverApprovals: drivers.filter(d => (d.verificationStatus || 'pending') === 'pending').length,
      rides: db.rides.length, activeRides: db.rides.filter(r => cfg.ACTIVE_STATUSES.includes(r.status)).length,
      completedRides: completed.length, cancelledRides: db.rides.filter(r => r.status === 'cancelled').length,
      openSos: openSos.length, pendingPayments: pendingPayments.length,
      pendingDriverCommissionReviews: pendingCommission,
    };
    const finance = {
      completedFareTotal: completed.reduce((sum, r) => sum + Number(r.fare || 0), 0),
      collectedFareTotal: collected.reduce((sum, r) => sum + Number(r.fare || 0), 0),
      platformCommissionOnCollectedFares: collected.reduce((sum, r) => sum + Math.round(Number(r.fare || 0) * cfg.COMMISSION_RATE), 0),
    };
    const operationalFlags = [];
    if (openSos.length) operationalFlags.push(`${openSos.length} open SOS alert(s) require human attention`);
    if (pendingPayments.length) operationalFlags.push(`${pendingPayments.length} completed ride payment(s) await review or collection`);
    if (pendingCommission) operationalFlags.push(`${pendingCommission} driver commission payment(s) await review`);
    const unapprovedOnline = drivers.filter(d => d.online && (d.verificationStatus || 'pending') !== 'approved').length;
    if (unapprovedOnline) operationalFlags.push(`${unapprovedOnline} unapproved driver(s) are marked online`);
    return { generatedAt: nowIso(), counts, finance, operationalFlags };
  }
  route('POST', '/api/admin/ai/briefing', { role: 'admin' }, async () => {
    const briefing = await adminAI.generate(adminAiSnapshot());
    return { briefing };
  });
  route('POST', '/api/admin/ai/briefing/email', { role: 'admin' }, async () => {
    const recipient = process.env.ADMIN_ALERT_EMAIL || '';
    if (!recipient || !process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) {
      throw new HttpError(503, 'Configure ADMIN_ALERT_EMAIL, RESEND_API_KEY and EMAIL_FROM on the backend to send admin email reports.');
    }
    const briefing = await adminAI.generate(adminAiSnapshot());
    if (!briefing.enabled) throw new HttpError(503, 'Configure CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN to generate an AI briefing before emailing it.');
    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const content = [`<p>${escapeHtml(briefing.summary)}</p>`,
      '<h3>Priority items</h3><ul>' + briefing.priorities.map(p => `<li><b>${escapeHtml(p.severity.toUpperCase())} · ${escapeHtml(p.title)}</b> — ${escapeHtml(p.detail)}</li>`).join('') + '</ul>',
      '<h3>Suggested human reviews</h3><ul>' + briefing.recommendations.map(x => `<li>${escapeHtml(x)}</li>`).join('') + '</ul>'].join('');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [recipient], subject: 'PRYDER AI operations briefing', html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;padding:24px;color:#172033"><h2>PRYDER AI operations briefing</h2>${content}<p style="font-size:12px;color:#667085">AI recommendations are advisory only. Human approval remains required for payments, payouts, refunds, account enforcement and SOS resolution.</p></div>` }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new HttpError(502, 'Admin briefing email could not be delivered.');
    return { ok: true, recipient, generatedAt: briefing.generatedAt };
  });

  route('GET', '/api/admin/users', { role: 'admin' }, () => ({ users: db.users.map((u) => ({
    id: u.id, role: u.role, name: u.name, email: u.email || null, emailVerified: u.emailVerified === true, phone: u.phone, gender: u.gender || null, hasProfilePhoto: !!u.profilePhotoData, createdAt: u.createdAt,
    vehicleType: u.vehicleType || null, vehicleNumber: u.vehicleNumber || null,
    vehicleModel: u.vehicleModel || null, vehicleYear: u.vehicleYear ?? null, hasAirConditioning: driverHasAc(u), offersVip: driverOffersVip(u), vipApproved: driverVipApproved(u),
    vipStatus: vipStatusOf(u), vipCheckReady: vipCheckReady(u),
    vipCarPhotos: vipCarPhotoSummary(u),
    licenseNumber: u.licenseNumber || null,
    online: !!u.online, location: u.location || null, rating: u.rating ?? null, ratingCount: u.ratingCount ?? 0,
    phoneVerified: !!u.phoneVerified, cnicNumber: u.cnicNumber || null, documentsSubmitted: hasAllDriverDocuments(u),
    verificationStatus: u.role === 'driver' ? (u.verificationStatus || 'pending') : null,
    commission: u.role === 'driver' ? { ...commissionSummary(u), pending: pendingCommissionPayments(u).map(publicCommissionPayment) } : null,
    cancellation: u.role === 'driver' ? cancelSummary(u) : null,
    zone: u.role === 'driver' ? (supply.zoneFor(u.location)?.name || null) : null,
  })) }));

  route('GET', '/api/admin/rides', { role: 'admin' }, () => ({ rides: [...db.rides].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map((r) => {
    const rider = findUser(r.riderId); const driver = r.driverId ? findUser(r.driverId) : null;
    return { id: r.id, status: r.status, vehicleType: r.vehicleType, requiresAirConditioning: rideNeedsAc(r), serviceTier: rideTier(r), pickup: r.pickup?.name || '', dropoff: r.dropoff?.name || '', fare: r.fare, paymentMethod: r.paymentMethod || 'cash', paymentStatus: r.paymentStatus || 'unpaid', paymentReference: r.paymentReference || null, paymentConfirmedAt: r.paymentConfirmedAt || null, driverPayoutStatus: r.driverPayoutStatus || (r.paymentMethod === 'cash' ? 'not_applicable' : 'awaiting_collection'), driverPayoutAmount: r.driverPayoutAmount || earningOf(r.fare), driverPayoutReference: r.driverPayoutReference || null, driverPayoutPaidAt: r.driverPayoutPaidAt || null, createdAt: r.createdAt, completedAt: r.completedAt || null, riderName: rider?.name || 'Unknown', riderPhone: rider?.phone || '', driverName: driver?.name || '', driverPhone: driver?.phone || '' };
  }) }));

  route('POST', '/api/admin/rides/:id/payment', { role: 'admin' }, async ({ params, body }) => {
    const ride = db.rides.find((r) => r.id === params.id);
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (ride.status !== 'completed') throw new HttpError(409, 'Only completed rides can be settled');
    if (!['paid', 'rejected'].includes(body.status)) throw new HttpError(400, 'Payment status must be paid or rejected');
    if (body.status === 'paid' && !['cash', 'wallet'].includes(ride.paymentMethod) && !ride.paymentReference) {
      throw new HttpError(409, 'A wallet transaction reference is required before confirming payment');
    }
    const wasAlreadyPaid = ride.paymentStatus === 'paid';
    ride.paymentStatus = body.status;
    ride.paymentConfirmedAt = body.status === 'paid' ? nowIso() : null;
    ride.paymentReviewedBy = body.status === 'paid' ? 'admin' : null;
    ride.paymentReviewNote = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    if (ride.paymentMethod !== 'cash') {
      ride.driverPayoutAmount = body.status === 'paid' ? earningOf(ride.fare) : 0;
      ride.driverPayoutStatus = body.status === 'paid' ? 'pending' : 'awaiting_collection';
    }
    if (coreRepository) {
       await coreRepository.saveRide(ride);
     }

     store.save();

     // Notify the assigned driver only after an administrator verifies a wallet transfer.
     // The money is collected by PRYDER's merchant account; driver settlement is separate.
     if (body.status === 'paid' && !wasAlreadyPaid && ['jazzcash', 'easypaisa'].includes(ride.paymentMethod) && ride.driverId) {
       const provider = ride.paymentMethod === 'jazzcash' ? 'JazzCash' : 'Easypaisa';
       ping(ride.driverId, 'ride_update', ride.id);
       notify(ride.driverId, {
         title: 'Passenger payment confirmed',
         body: `${provider} payment of PKR ${ride.fare} has been verified by PRYDER. Your driver earnings will be settled separately.`,
         data: { type: 'payment_confirmed', rideId: ride.id },
       });
     }

     return { ok: true, paymentStatus: ride.paymentStatus, driverPayoutStatus: ride.driverPayoutStatus || 'not_applicable' };
  });

  route('POST', '/api/admin/rides/:id/payout', { role: 'admin' }, async ({ params, body }) => {
    const ride = db.rides.find((r) => r.id === params.id);
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (ride.status !== 'completed' || ride.paymentMethod === 'cash' || ride.paymentStatus !== 'paid') throw new HttpError(409, 'Only collected, non-cash rides can be paid out to a driver');
    if (!ride.driverId) throw new HttpError(409, 'This ride has no assigned driver');
    if (ride.driverPayoutStatus === 'paid') throw new HttpError(409, 'Driver payout has already been recorded');
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^[A-Za-z0-9-]{6,80}$/.test(reference)) throw new HttpError(400, 'Enter the payout transaction reference (6–80 letters or numbers)');
    const duplicate = db.rides.find((r) => r.id !== ride.id && r.driverPayoutReference && r.driverPayoutReference.toLowerCase() === reference.toLowerCase());
    if (duplicate) throw new HttpError(409, 'This payout reference has already been used');
    ride.driverPayoutStatus = 'paid';
    ride.driverPayoutAmount = earningOf(ride.fare);
    ride.driverPayoutReference = reference;
    ride.driverPayoutPaidAt = nowIso();
    ride.driverPayoutReviewedBy = 'admin';
    if (coreRepository) await coreRepository.saveRide(ride);
    store.save();
    ping(ride.driverId, 'ride_update', ride.id);
    return { ok: true, driverPayoutStatus: ride.driverPayoutStatus, amount: ride.driverPayoutAmount };
  });

  // Commission owed by drivers for cash rides.
  route('GET', '/api/admin/commission', { role: 'admin' }, () => ({
    limit: cfg.COMMISSION_DEBT_LIMIT,
    drivers: db.users
      .filter((u) => u.role === 'driver' && (owedOf(u) > 0 || pendingCommissionPayments(u).length))
      .map((u) => ({ id: u.id, name: u.name, phone: u.phone, ...commissionSummary(u), pending: pendingCommissionPayments(u).map(publicCommissionPayment) }))
      .sort((a, b) => b.owed - a.owed),
  }));

  // Apply a payment to a driver's balance (shared by "confirm submitted payment" and "record manual payment").
  async function applyCommissionPayment(driver, amount, entry) {
    const applied = Math.min(amount, owedOf(driver));
    driver.commissionOwed = owedOf(driver) - applied;
    driver.commissionPayments ||= [];
    driver.commissionPayments.push({ ...entry, amount: applied });
    if (coreRepository) await coreRepository.saveUser(driver);
    store.save();
    return applied;
  }

  route('POST', '/api/admin/drivers/:id/commission-payments/:pid', { role: 'admin' }, async ({ params, body }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    const payment = (driver.commissionPayments || []).find((p) => p.id === params.pid);
    if (!payment) throw new HttpError(404, 'Payment not found');
    if (payment.status !== 'pending_review') throw new HttpError(409, 'This payment was already reviewed');
    if (!['confirmed', 'rejected'].includes(body.status)) throw new HttpError(400, 'Status must be confirmed or rejected');
    payment.status = body.status;
    payment.reviewedAt = nowIso();
    payment.note = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    if (body.status === 'confirmed') {
      payment.amount = Math.min(payment.amount, owedOf(driver));
      driver.commissionOwed = owedOf(driver) - payment.amount;
    }
    if (coreRepository) await coreRepository.saveUser(driver);
    store.save();
    ping(driver.id, 'profile_changed');
    return { ok: true, commission: commissionSummary(driver) };
  });

  // The admin opens the driver's uploaded proof (image or PDF) before verifying a payment.
  route('GET', '/api/admin/drivers/:id/commission-payments/:pid/proof', { role: 'admin' }, async ({ params }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    const payment = (driver.commissionPayments || []).find((p) => p.id === params.pid);
    if (!payment) throw new HttpError(404, 'Payment not found');
    const meta = payment.proof;
    if (!meta) throw new HttpError(404, 'This payment has no proof attached');
    try {
      const bytes = coreRepository?.downloadDriverDocument
        ? await coreRepository.downloadDriverDocument(meta.storagePath || meta.file)
        : fs.readFileSync(path.join(privateDocsDir, meta.file));
      return { mimeType: meta.mimeType, uploadedAt: meta.uploadedAt, dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}` };
    } catch {
      throw new HttpError(404, 'The proof file could not be loaded');
    }
  });

  route('POST', '/api/admin/drivers/:id/commission-settle', { role: 'admin' }, async ({ params, body }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    const amount = Math.round(Number(body.amount));
    if (!Number.isFinite(amount) || amount < 1) throw new HttpError(400, 'Enter a payment amount in PKR');
    if (owedOf(driver) <= 0) throw new HttpError(409, 'This driver owes nothing');
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    await applyCommissionPayment(driver, amount, { id: crypto.randomUUID(), method: 'manual', reference: note || 'recorded by admin', status: 'confirmed', createdAt: nowIso(), reviewedAt: nowIso(), note });
    ping(driver.id, 'profile_changed');
    return { ok: true, commission: commissionSummary(driver) };
  });

  // ---------- Pryder wallet: admin top-up review + manual adjustment ----------

  route('GET', '/api/admin/wallet-topups', { role: 'admin' }, () => ({
    topups: db.users.flatMap((u) => (u.topupRequests || [])
      .filter((t) => t.status === 'pending_review')
      .map((t) => ({ userId: u.id, name: u.name, phone: u.phone, role: u.role, balance: wallet.balanceOf(u), commissionOwed: u.role === 'driver' ? owedOf(u) : 0, ...wallet.publicTopup(t) })))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  }));

  // Semi-auto verification board for the admin page: payments the system
  // auto-approved on an exact receipt match, and the exception queue that
  // still needs a human, each with its machine-readable reasons.
  route('GET', '/api/admin/payment-verifications', { role: 'admin' }, () => {
    const items = [];
    for (const u of db.users) {
      for (const t of u.topupRequests || []) {
        if (!t.verification && t.status !== 'pending_review') continue;
        items.push({ kind: 'wallet_topup', userId: u.id, name: u.name, phone: u.phone, role: u.role, ...wallet.publicTopup(t) });
      }
      for (const pay of u.commissionPayments || []) {
        if (!pay.verification && pay.status !== 'pending_review') continue;
        items.push({ kind: 'commission_payment', userId: u.id, name: u.name, phone: u.phone, role: u.role, ...publicCommissionPayment(pay) });
      }
    }
    const byNewest = (a, b) => Date.parse(b.reviewedAt || b.createdAt) - Date.parse(a.reviewedAt || a.createdAt);
    const autoApproved = items.filter((i) => i.reviewedBy === 'auto' && i.status === 'confirmed').sort(byNewest).slice(0, 50);
    const exceptions = items.filter((i) => i.status === 'pending_review')
      .map((i) => ({ ...i, reasons: i.verification?.reasons || ['no_proof_uploaded'] }))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    return {
      autoApproveEnabled: cfg.PAYMENT_AUTO_APPROVE,
      counts: { autoApproved: autoApproved.length, exceptions: exceptions.length },
      autoApproved, exceptions,
    };
  });

  // The admin opens a top-up receipt before verifying an exception.
  route('GET', '/api/admin/users/:id/wallet-topups/:tid/proof', { role: 'admin' }, async ({ params }) => {
    const target = findUser(params.id);
    if (!target) throw new HttpError(404, 'User not found');
    const topup = (target.topupRequests || []).find((t) => t.id === params.tid);
    if (!topup) throw new HttpError(404, 'Top-up request not found');
    const meta = topup.proof;
    if (!meta) throw new HttpError(404, 'This top-up has no proof attached');
    try {
      const bytes = coreRepository?.downloadDriverDocument
        ? await coreRepository.downloadDriverDocument(meta.storagePath || meta.file)
        : fs.readFileSync(path.join(privateDocsDir, meta.file));
      return { mimeType: meta.mimeType, uploadedAt: meta.uploadedAt, dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}` };
    } catch {
      throw new HttpError(404, 'The proof file could not be loaded');
    }
  });

  // Confirming a top-up credits the wallet exactly once: the status guard
  // makes a repeated review a 409, never a second credit. For drivers the
  // credit settles commission debt first (see wallet.creditWallet).
  route('POST', '/api/admin/users/:id/wallet-topups/:tid', { role: 'admin' }, async ({ params, body }) => {
    const target = findUser(params.id);
    if (!target || !['rider', 'driver'].includes(target.role)) throw new HttpError(404, 'User not found');
    wallet.ensureWallet(target);
    const topup = target.topupRequests.find((t) => t.id === params.tid);
    if (!topup) throw new HttpError(404, 'Top-up request not found');
    if (topup.status !== 'pending_review') throw new HttpError(409, 'This top-up was already reviewed');
    if (!['confirmed', 'rejected'].includes(body.status)) throw new HttpError(400, 'Status must be confirmed or rejected');
    topup.status = body.status;
    topup.reviewedAt = nowIso();
    topup.note = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    let appliedToCommission = 0;
    if (body.status === 'confirmed') {
      const result = wallet.creditWallet(target, topup.amount, {
        type: 'topup', method: topup.method, reference: topup.reference,
        note: `Wallet top-up via ${topup.method === 'jazzcash' ? 'JazzCash' : 'Easypaisa'}`,
        idempotencyKey: `topup:${topup.id}`,
      });
      appliedToCommission = result.appliedToCommission;
      topup.appliedToCommission = appliedToCommission;
    }
    if (coreRepository) await coreRepository.saveUser(target);
    store.save();
    ping(target.id, 'profile_changed');
    notify(target.id, {
      title: body.status === 'confirmed' ? 'Wallet topped up' : 'Top-up not confirmed',
      body: body.status === 'confirmed'
        ? `PKR ${topup.amount} was added to your PRYDER wallet${appliedToCommission ? ` (PKR ${appliedToCommission} paid your commission debt)` : ''}. Balance: PKR ${wallet.balanceOf(target)}.`
        : 'Your wallet top-up could not be verified. Please check the reference or contact PRYDER support.',
      data: { type: 'wallet_topup', topupId: topup.id },
    });
    return { ok: true, topup: wallet.publicTopup(topup), wallet: walletView(target) };
  });

  // Manual credit/debit by admin. A reason is mandatory and recorded in the
  // ledger and audit log; an idempotency key makes retries safe.
  route('POST', '/api/admin/users/:id/wallet-adjust', { role: 'admin' }, async ({ params, body }) => {
    const target = findUser(params.id);
    if (!target || !['rider', 'driver'].includes(target.role)) throw new HttpError(404, 'User not found');
    wallet.ensureWallet(target);
    const amount = Math.round(Number(body.amount));
    if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > cfg.WALLET_TOPUP_MAX) {
      throw new HttpError(400, `Enter a non-zero adjustment within PKR ${cfg.WALLET_TOPUP_MAX}`);
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : '';
    if (!reason) throw new HttpError(400, 'A reason is required for a manual wallet adjustment');
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    if (idempotencyKey && !/^[A-Za-z0-9-]{8,80}$/.test(idempotencyKey)) throw new HttpError(400, 'Invalid idempotency key');
    if (idempotencyKey && wallet.findByIdempotencyKey(target, `admin-adjust:${idempotencyKey}`)) {
      return { ok: true, duplicate: true, wallet: walletView(target) };
    }
    if (amount < 0 && target.role === 'rider' && wallet.balanceOf(target) + amount < 0) {
      throw new HttpError(400, `Rider balance is PKR ${wallet.balanceOf(target)}; it cannot go below zero`);
    }
    if (amount > 0) {
      wallet.creditWallet(target, amount, { type: 'admin_adjustment', method: 'manual', note: reason, idempotencyKey: idempotencyKey ? `admin-adjust:${idempotencyKey}` : null });
    } else {
      wallet.addEntry(target, { type: 'admin_adjustment', amount, method: 'manual', note: reason, idempotencyKey: idempotencyKey ? `admin-adjust:${idempotencyKey}` : null });
      if (target.role === 'driver' && commissionBlocked(target)) target.online = false;
    }
    if (coreRepository) await coreRepository.saveUser(target);
    store.save();
    ping(target.id, 'profile_changed');
    return { ok: true, wallet: walletView(target) };
  });

  route('POST', '/api/admin/drivers/:id/verification', { role: 'admin' }, async ({ params, body }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    if (!['approved', 'rejected', 'pending'].includes(body.status)) throw new HttpError(400, 'Status must be approved, rejected or pending');
    if (body.status === 'approved' && (!driver.cnicNumber || !hasAllDriverDocuments(driver))) {
      throw new HttpError(409, 'Driver must submit CNIC front and back, driving licence and vehicle registration before approval.');
    }
    driver.verificationStatus = body.status;
    if (body.status !== 'approved') driver.online = false;
    if (coreRepository) {
      await coreRepository.saveUser(driver);
    }

    store.save();
    return { ok: true, driver: { id: driver.id, verificationStatus: driver.verificationStatus, online: driver.online } };
  });

  // Admin approves/revokes a driver's VIP eligibility. The driver must have
  // declared offersVip (premium AC car) first; approval alone is not enough.
  route('POST', '/api/admin/drivers/:id/vip-approval', { role: 'admin' }, async ({ params, body }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    if (typeof body.approved !== 'boolean') throw new HttpError(400, 'Set approved to true or false.');
    if (body.approved && !driverOffersVip(driver)) throw new HttpError(409, 'This driver has not declared VIP service.');
    if (body.approved && !driverHasAc(driver)) throw new HttpError(409, 'VIP cars must have air conditioning.');
    if (body.approved && !vipCheckReady(driver)) {
      const missing = [
        ...(Number.isInteger(driver.vehicleYear) ? [] : ['model year']),
        ...(vipPhotoSubmitted(driver, 'exterior') ? [] : ['exterior car photo']),
        ...(vipPhotoSubmitted(driver, 'interior') ? [] : ['interior car photo']),
      ];
      throw new HttpError(409, `Check the car before approving VIP: driver still needs to submit ${missing.join(', ')}.`);
    }
    driver.vipApproved = body.approved;
    if (coreRepository) await coreRepository.saveUser(driver);
    store.save();
    ping(driver.id, 'profile_changed');
    return { ok: true, driver: { id: driver.id, offersVip: driverOffersVip(driver), vipApproved: driverVipApproved(driver), vipStatus: vipStatusOf(driver), hasAirConditioning: driverHasAc(driver) } };
  });

  route('GET', '/api/admin/drivers/:id/documents', { role: 'admin' }, async ({ params }) => {
    const driver = findUser(params.id);
    if (!driver || driver.role !== 'driver') throw new HttpError(404, 'Driver not found');
    const documents = {};
    for (const [kind, meta] of Object.entries(driver.documents || {})) {
      try {
        const bytes = coreRepository?.downloadDriverDocument
          ? await coreRepository.downloadDriverDocument(meta.storagePath || meta.file)
          : fs.readFileSync(path.join(privateDocsDir, meta.file));
        documents[kind] = { dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}`, uploadedAt: meta.uploadedAt };
      } catch { documents[kind] = { unavailable: true }; }
    }
    const vipCarPhotos = {};
    for (const kind of VIP_CAR_PHOTO_KINDS) {
      const meta = driver.vipCarPhotos?.[kind];
      if (!meta) continue;
      try {
        const bytes = coreRepository?.downloadDriverDocument
          ? await coreRepository.downloadDriverDocument(meta.storagePath || meta.file)
          : fs.readFileSync(path.join(privateDocsDir, meta.file));
        vipCarPhotos[kind] = { dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}`, uploadedAt: meta.uploadedAt };
      } catch { vipCarPhotos[kind] = { unavailable: true }; }
    }
    vipCarPhotos.extra = [];
    for (const meta of vipExtraPhotos(driver)) {
      try {
        const bytes = coreRepository?.downloadDriverDocument
          ? await coreRepository.downloadDriverDocument(meta.storagePath || meta.file)
          : fs.readFileSync(path.join(privateDocsDir, meta.file));
        vipCarPhotos.extra.push({ id: meta.id, dataUrl: `data:${meta.mimeType};base64,${bytes.toString('base64')}`, uploadedAt: meta.uploadedAt });
      } catch { vipCarPhotos.extra.push({ id: meta.id, unavailable: true }); }
    }
    return { cnicNumber: driver.cnicNumber || '', documents, vehicleYear: driver.vehicleYear ?? null, vipStatus: vipStatusOf(driver), vipCarPhotos };
  });

  route('GET', '/api/admin/sos', { role: 'admin' }, () => ({ alerts: [...db.sosAlerts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).map((a) => ({ ...a })) }));
route('POST', '/api/admin/sos/:id/resolve', { role: 'admin' }, async ({ user, params, body }) => {
    const alert = db.sosAlerts.find((a) => a.id === params.id);
    if (!alert) throw new HttpError(404, 'SOS alert not found');
    alert.status = 'resolved'; alert.resolvedAt = nowIso(); alert.resolvedBy = user.username;
    alert.resolutionNote = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : '';
    if (coreRepository) {
      await coreRepository.saveSosAlert(alert);
    }

    store.save();
    return { ok: true, alert };
  });

  route('GET', '/api/me', { auth: true }, ({ user }) => ({ user: ownProfile(user) }));

  // ---------- one account, two modes: riders can start driving ----------

  // Adds vehicle details to a rider's account. KYC documents are then uploaded in driver mode, as for any new driver.
  route('POST', '/api/me/driver-profile', { auth: true }, async ({ user, body }) => {
    if (user.role !== 'rider' && user.role !== 'driver') throw new HttpError(403, 'Only rider or driver accounts can do this');
    if (user.vehicleType && user.verificationStatus === 'approved') {
      throw new HttpError(409, 'Your vehicle is already verified. Contact support to change it.');
    }
    if (!cfg.VEHICLE_TYPES.includes(body.vehicleType)) throw new HttpError(400, 'Choose a vehicle type: bike, rickshaw or car');
    const previousVehicle = { type: user.vehicleType, number: user.vehicleNumber, model: user.vehicleModel, year: user.vehicleYear ?? null };
    const vehicleNumber = v.cleanString(body.vehicleNumber, 'Vehicle number', 3, 15).toUpperCase();
    const vehicleModel = body.vehicleModel ? v.cleanString(body.vehicleModel, 'Vehicle model', 1, 40) : '';
    const hasAirConditioning = parseAirConditioningFlag(body.hasAirConditioning, body.vehicleType, 'Tell us whether your car has air conditioning (true or false).');
    const offersVip = parseOffersVip(body.offersVip, body.vehicleType, hasAirConditioning);
    const vehicleYear = body.vehicleYear === undefined && Number.isInteger(user.vehicleYear)
      ? user.vehicleYear
      : parseVehicleYear(body.vehicleYear, offersVip);
    const licenseNumber = v.cleanString(body.licenseNumber, 'License number', 5, 25);
    user.vehicleType = body.vehicleType;
    user.vehicleNumber = vehicleNumber;
    user.vehicleModel = vehicleModel;
    user.hasAirConditioning = hasAirConditioning;
    user.offersVip = offersVip;
    user.vehicleYear = vehicleYear;
    if (!user.offersVip) user.vipApproved = false;
    // A different car than the one admin checked needs a fresh VIP check.
    if (previousVehicle.type && (previousVehicle.type !== user.vehicleType || previousVehicle.number !== user.vehicleNumber
      || (previousVehicle.model || '') !== user.vehicleModel || previousVehicle.year !== user.vehicleYear)) {
      user.vipApproved = false;
    }
    user.vipApproved = user.vipApproved === true;
    user.licenseNumber = licenseNumber;
    user.verificationStatus ||= 'pending';
    user.online = false;
    user.location ||= null;
    user.rating ??= 0;
    user.ratingCount ??= 0;
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { user: ownProfile(user) };
  });

  // Flips the account between rider and driver mode. All role checks use the current mode.
  route('POST', '/api/me/mode', { auth: true }, async ({ user, body }) => {
    if (user.role !== 'rider' && user.role !== 'driver') throw new HttpError(403, 'Only rider or driver accounts can do this');
    if (body.mode !== 'rider' && body.mode !== 'driver') throw new HttpError(400, 'Mode must be rider or driver');
    if (body.mode === user.role) return { user: ownProfile(user) };
    if (body.mode === 'driver') {
      if (!user.vehicleType) throw new HttpError(409, 'Add your vehicle details before switching to driver mode.');
      if (riderActiveRide(user.id)) throw new HttpError(409, 'Finish or cancel your current ride before switching to driver mode.');
    } else {
      if (driverActiveRide(user.id)) throw new HttpError(409, 'Finish your current ride before switching to rider mode.');
      user.online = false;
    }
    user.role = body.mode;
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { user: ownProfile(user) };
  });

 route('POST', '/api/me/profile', { auth: true }, async ({ user, body }) => {
    // Validate VIP year before mutating anything.
    if (body.offersVip === true) {
      const effectiveYear = body.vehicleYear !== undefined ? parseVehicleYear(body.vehicleYear, false) : user.vehicleYear;
      if (!Number.isInteger(effectiveYear)) throw new HttpError(400, 'Enter your car model year for VIP verification.');
    } else if (body.vehicleYear !== undefined) {
      parseVehicleYear(body.vehicleYear, false);
    }
    if (body.name !== undefined) user.name = v.cleanString(body.name, 'Name', 2, 60);
    // Existing car drivers (registered before the AC/VIP options) can declare them here.
    if (body.hasAirConditioning !== undefined) {
      user.hasAirConditioning = parseAirConditioningFlag(body.hasAirConditioning, user.vehicleType, 'Tell us whether your car has air conditioning (true or false).');
      if (!user.hasAirConditioning) { user.offersVip = false; user.vipApproved = false; } // VIP implies AC
    }
    if (body.offersVip !== undefined) {
      const offersVip = parseOffersVip(body.offersVip, user.vehicleType, user.hasAirConditioning === true);
      if (!offersVip) user.vipApproved = false; // re-declaring VIP needs fresh admin approval
      user.offersVip = offersVip;
    }
    // Vehicle identity edits: changing the checked car resets VIP approval.
    let vehicleChanged = false;
    if (body.vehicleYear !== undefined) {
      const year = parseVehicleYear(body.vehicleYear, false);
      if (year !== (user.vehicleYear ?? null)) vehicleChanged = true;
      user.vehicleYear = year;
    }
    if (body.vehicleModel !== undefined) {
      const model = body.vehicleModel ? v.cleanString(body.vehicleModel, 'Vehicle model', 1, 40) : '';
      if (model !== (user.vehicleModel || '')) vehicleChanged = true;
      user.vehicleModel = model;
    }
    if (body.vehicleNumber !== undefined) {
      const number = v.cleanString(body.vehicleNumber, 'Vehicle number', 3, 15).toUpperCase();
      if (number !== user.vehicleNumber) vehicleChanged = true;
      user.vehicleNumber = number;
    }
    if (vehicleChanged) user.vipApproved = false;
    if (body.profilePhotoData !== undefined) {
      const photo = body.profilePhotoData;
      if (photo === null || photo === '') user.profilePhotoData = null;
      else if (typeof photo !== 'string' || photo.length > 1500000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo)) {
        throw new HttpError(400, 'Profile photo must be a JPEG, PNG or WebP image smaller than about 1 MB.');
      } else user.profilePhotoData = photo;
    }
    if (coreRepository) {
      await coreRepository.saveUser(user);
    }

    store.save();
    return { user: ownProfile(user) };
  });

  route('GET', '/api/me/favourite-places', { role: 'rider' }, ({ user }) => ({ places: user.favouritePlaces || {} }));

  route('POST', '/api/me/favourite-places', { role: 'rider' }, async ({ user, body }) => {
    const slot = body.slot;
    if (!['home', 'work'].includes(slot)) throw new HttpError(400, 'Choose Home or Work.');
    user.favouritePlaces ||= {};
    if (body.place === null) delete user.favouritePlaces[slot];
    else user.favouritePlaces[slot] = v.place(body.place, 'Favourite location');
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { places: user.favouritePlaces };
  });

  route('GET', '/api/me/trusted-contacts', { role: 'rider' }, ({ user }) => ({ contacts: user.trustedContacts || [] }));

  route('POST', '/api/me/trusted-contacts', { role: 'rider' }, async ({ user, body }) => {
    const name = v.cleanString(body.name, 'Contact name', 2, 60);
    const phone = v.normalizePhone(body.phone);
    user.trustedContacts ||= [];
    if (user.trustedContacts.length >= 5) throw new HttpError(409, 'You can save up to 5 trusted contacts.');
    if (user.trustedContacts.some(c => c.phone === phone)) throw new HttpError(409, 'This phone number is already saved.');
    const contact = { id: crypto.randomUUID(), name, phone, createdAt: nowIso() };
    user.trustedContacts.push(contact);
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { contact, contacts: user.trustedContacts };
  });

  route('POST', '/api/me/trusted-contacts/:id/delete', { role: 'rider' }, async ({ user, params }) => {
    user.trustedContacts ||= [];
    user.trustedContacts = user.trustedContacts.filter(c => c.id !== params.id);
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { contacts: user.trustedContacts };
  });

  route('POST', '/api/rides/:id/share/start', { role: 'rider' }, async ({ user, params, body }) => {
    const ride = db.rides.find(r => r.id === params.id && r.riderId === user.id);
    if (!ride || ride.status !== 'started') throw new HttpError(409, 'Live location can only be shared during an active ride.');
    const ids = Array.isArray(body.contactIds) ? [...new Set(body.contactIds)].slice(0, 5) : [];
    const contacts = (user.trustedContacts || []).filter(c => ids.includes(c.id));
    if (!contacts.length || contacts.length !== ids.length) throw new HttpError(400, 'Select at least one saved trusted contact.');
    const token = crypto.randomBytes(32).toString('base64url');
    ride.locationShare = { tokenHash: crypto.createHash('sha256').update(token).digest('hex'), active: true, startedAt: nowIso(), expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(), contactIds: ids, location: null };
    await persistRide(ride);
    const base = (process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${cfg.PORT}`).replace(/\/$/, '');
    const shareUrl = `${base}/share/${token}`;
    return { shareUrl, contacts: contacts.map(({id,name,phone}) => ({id,name,phone})), expiresAt: ride.locationShare.expiresAt };
  });

  route('POST', '/api/rides/:id/share/location', { role: 'rider' }, async ({ user, params, body }) => {
    const ride = db.rides.find(r => r.id === params.id && r.riderId === user.id);
    if (!ride || ride.status !== 'started' || !ride.locationShare?.active || Date.parse(ride.locationShare.expiresAt) < Date.now()) throw new HttpError(409, 'Live location sharing is not active.');
    const location = v.latLng(body, 'Location');
    ride.locationShare.location = { ...location, updatedAt: nowIso() };
    await persistRide(ride);
    return { ok: true };
  });

  route('POST', '/api/rides/:id/share/stop', { role: 'rider' }, async ({ user, params }) => {
    const ride = db.rides.find(r => r.id === params.id && r.riderId === user.id);
    if (!ride || !ride.locationShare) return { ok: true };
    ride.locationShare.active = false;
    ride.locationShare.stoppedAt = nowIso();
    await persistRide(ride);
    return { ok: true };
  });

  route('GET', '/api/public/ride-share/:token', ({ params }) => {
    const hash = crypto.createHash('sha256').update(params.token).digest('hex');
    const ride = db.rides.find(r => r.locationShare?.tokenHash === hash);
    const share = ride?.locationShare;
    if (!ride || !share || !share.active || ride.status !== 'started' || Date.parse(share.expiresAt) < Date.now()) return { active: false, message: 'Location sharing has ended.' };
    if (!share.location) return { active: true, location: null, message: 'Waiting for the rider’s GPS location.' };
    return { active: true, location: share.location };
  });

  // ---------- push notification devices ----------

route('POST', '/api/devices', { auth: true }, async ({ user, body }) => {
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (token.length < 20 || token.length > 4096) throw new HttpError(400, 'Invalid device token');
    const platform = ['android', 'ios', 'web'].includes(body.platform) ? body.platform : 'android';
    // A phone belongs to whoever logged in last.
    for (const u of db.users) {
      if (u.pushTokens) u.pushTokens = u.pushTokens.filter((d) => d.token !== token);
    }
    user.pushTokens = [...(user.pushTokens || []), { token, platform, at: nowIso() }].slice(-5);
 if (coreRepository) {
   await coreRepository.saveUser(user);
 }

 store.save();
 return { ok: true };
  });

route('POST', '/api/devices/remove', { auth: true }, async ({ user, body }) => {
    if (typeof body.token === 'string' && user.pushTokens) {
     user.pushTokens = user.pushTokens.filter((d) => d.token !== body.token);

     if (coreRepository) {
       await coreRepository.saveUser(user);
     }

     store.save();
    }
    return { ok: true };
  });

  // ---------- maps ----------

  route('GET', '/api/geo/search', { auth: true }, async ({ user, query }) => {
    geoLimit(user);
    const q = String(query.q || '').trim();
    if (q.length < 3 || q.length > 100) throw new HttpError(400, 'Type at least 3 characters to search');
    const near = query.lat !== undefined && query.lng !== undefined ? v.latLng(query, 'Location') : null;
    return { results: await geo.search(q, near) };
  });

  route('GET', '/api/geo/reverse', { auth: true }, async ({ user, query }) => {
    geoLimit(user);
    const { lat, lng } = v.latLng(query, 'Location');
    return { place: await geo.reverse(lat, lng) };
  });

  // Anonymous positions of free drivers around a point, for the rider's map.
  route('GET', '/api/drivers/nearby', { role: 'rider' }, ({ query }) => {
    const center = v.latLng(query, 'Location');
    const cutoff = Date.now() - cfg.LOCATION_FRESH_MS;
    const drivers = db.users
      .filter(
        (u) =>
          u.role === 'driver' &&
          u.online &&
          u.location &&
          u.locationAt &&
          Date.parse(u.locationAt) >= cutoff &&
          !driverActiveRide(u.id)
      )
      .map((u) => ({ vehicleType: u.vehicleType, hasAirConditioning: driverHasAc(u), vipApproved: driverVipApproved(u), lat: u.location.lat, lng: u.location.lng, km: haversineKm(center, u.location) }))
      .filter((d) => d.km <= cfg.NEARBY_RADIUS_KM)
      .sort((a, b) => a.km - b.km)
      .slice(0, 30)
      .map((d) => ({ vehicleType: d.vehicleType, hasAirConditioning: d.hasAirConditioning, vipApproved: d.vipApproved, lat: Math.round(d.lat * 1e4) / 1e4, lng: Math.round(d.lng * 1e4) / 1e4 }));
    return { drivers };
  });

  // ---------- rider ----------

  route('POST', '/api/rides', { role: 'rider' }, async (ctx) => {
    const { user, body } = ctx;
    // Idempotent booking: a retried request (double tap, slow network) returns
    // the ride already created instead of booking — or debiting — twice.
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    if (idempotencyKey && !/^[A-Za-z0-9-]{8,80}$/.test(idempotencyKey)) throw new HttpError(400, 'Invalid idempotency key');
    if (idempotencyKey) {
      const existing = db.rides.find((r) => r.riderId === user.id && r.idempotencyKey === idempotencyKey);
      if (existing) return { ride: rideView(existing, user), wallet: walletView(user), duplicate: true };
    }
    if (riderActiveRide(user.id)) throw new HttpError(409, 'You already have an active ride');
    if (!cfg.VEHICLE_TYPES.includes(body.vehicleType)) {
      throw new HttpError(400, 'Choose a vehicle type: bike, rickshaw or car');
    }
    const paymentMethod = body.paymentMethod || 'cash';
    if (body.preferredDriverGender !== undefined && !['any', 'female'].includes(body.preferredDriverGender)) throw new HttpError(400, 'Choose any driver or female drivers only.');
    if (body.preferredDriverGender === 'female' && user.gender !== 'female') throw new HttpError(403, 'Only female riders can request female drivers only.');
    const requiresAirConditioning = parseAirConditioningFlag(body.requiresAirConditioning, body.vehicleType, 'Choose a normal, AC or VIP car.');
    if (body.serviceTier !== undefined && !SERVICE_TIERS.includes(body.serviceTier)) throw new HttpError(400, 'Choose a normal, AC or VIP car.');
    const serviceTier = body.serviceTier ?? (requiresAirConditioning ? 'ac' : 'normal');
    if (serviceTier !== 'normal' && body.vehicleType !== 'car') throw new HttpError(400, 'AC and VIP tiers are only available for cars.');
    if (body.requiresAirConditioning !== undefined && requiresAirConditioning !== (serviceTier !== 'normal')) {
      throw new HttpError(400, 'Choose a normal, AC or VIP car.');
    }
    if (!['cash', 'jazzcash', 'easypaisa', 'wallet'].includes(paymentMethod)) throw new HttpError(400, 'Choose cash, PRYDER wallet, JazzCash or Easypaisa');
    geoLimit(user);
    const { pickup, dropoff, plan, q } = await planTrip(body);
    // The route lookup is async: check again in case a second request slipped in meanwhile.
    if (riderActiveRide(user.id)) throw new HttpError(409, 'You already have an active ride');

    const ride = {
      id: crypto.randomUUID(),
      riderId: user.id,
      driverId: null,
      status: 'requested',
      vehicleType: body.vehicleType,
      pickup,
      dropoff,
      distanceKm: q.distanceKm,
      durationMin: q.options[body.vehicleType].durationMin,
      route: plan.points,
      routeCongestion: plan.congestion || 'unknown',
      routeApproximate: plan.approximate,
      fare: q.options[serviceTier === 'vip' ? 'car_vip' : serviceTier === 'ac' ? 'car_ac' : body.vehicleType].fare,
      baseFare: q.options[serviceTier === 'vip' ? 'car_vip' : serviceTier === 'ac' ? 'car_ac' : body.vehicleType].fare,
      fareNegotiation: null,
      fareNegotiationHistory: [],
      paymentMethod,
      idempotencyKey: idempotencyKey || null,
      walletHeld: 0,
      walletRefunded: false,
      preferredDriverGender: body.preferredDriverGender === 'female' ? 'female' : 'any',
      requiresAirConditioning: serviceTier !== 'normal',
      serviceTier,
      paymentStatus: paymentMethod === 'wallet' ? 'held' : 'unpaid',
      paymentReference: null,
      paymentConfirmedAt: null,
      paymentAccount: paymentMethod === 'jazzcash' ? (process.env.JAZZCASH_RECEIVER || '') : paymentMethod === 'easypaisa' ? (process.env.EASYPAISA_RECEIVER || '') : '',
      paymentAccountName: process.env.PAYMENT_ACCOUNT_NAME || '',
      pin: String(crypto.randomInt(1000, 10000)),
      excludedDrivers: [],
      rating: null,
      driverCancellations: [],
      createdAt: nowIso(),
      requestedAt: nowIso(),
      acceptedAt: null,
      arrivedAt: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      cancelledBy: null,
    };
   // Wallet rides are paid up front as a hold: the fare leaves the rider's
   // balance now, is refunded in full on cancel/expiry, and is settled
   // against the final fare on completion.
   if (paymentMethod === 'wallet') {
     if (wallet.balanceOf(user) < ride.fare) {
       throw new HttpError(402, `Your PRYDER wallet balance is PKR ${wallet.balanceOf(user)}. Top up at least PKR ${ride.fare - wallet.balanceOf(user)} to book this ride, or choose cash.`);
     }
     ride.walletHeld = ride.fare;
     wallet.debitWallet(user, ride.fare, { type: 'ride_hold', rideId: ride.id, note: 'Wallet fare held for ride' });
   }
   db.rides.push(ride);

   // Save the new ride to Supabase.
   if (coreRepository) {
     try {
       await coreRepository.saveRide(ride);
       if (paymentMethod === 'wallet') await coreRepository.saveUser(user);
     } catch (error) {
       db.rides = db.rides.filter(r => r.id !== ride.id);
       if (paymentMethod === 'wallet') {
         wallet.addEntry(user, { type: 'ride_refund', amount: ride.walletHeld, rideId: ride.id, note: 'Wallet hold reversed — booking failed' });
         ride.walletRefunded = true;
       }
       throw error;
     }
   }

   store.save();
   announceRequest(ride);
   ctx.status = 201;
    return { ride: rideView(ride, user), wallet: walletView(user) };
  });

  route('POST', '/api/rides/:id/fare-negotiation', { auth: true }, async ({ user, params, body }) => {
    const ride = getParticipantRide(params.id, user);
    if (!['accepted', 'arrived'].includes(ride.status)) {
      throw new HttpError(409, 'Fare negotiation is available after a driver accepts and before the trip starts.');
    }
    const action = String(body.action || '');
    const isDriver = user.role === 'driver';
    if (isDriver && ride.driverId !== user.id) throw new HttpError(403, 'Only the assigned driver can negotiate this fare.');
    if (!isDriver && ride.riderId !== user.id) throw new HttpError(403, 'Only the rider can negotiate this fare.');

    let offer = ride.fareNegotiation;
    if (offer?.status === 'pending' && Date.parse(offer.expiresAt) <= Date.now()) {
      offer.status = 'expired';
      ride.fareNegotiationHistory ||= [];
      ride.fareNegotiationHistory.push({ ...offer });
      ride.fareNegotiation = null;
      offer = null;
    }

    const amount = Number(body.amount);
    const validAmount = Number.isSafeInteger(amount) && amount >= 1 && amount <= Math.min(100000, (ride.baseFare || ride.fare) * 3);
    const makeOffer = (nextAmount, offeredBy, round) => ({
      amount: nextAmount,
      offeredBy,
      status: 'pending',
      round,
      createdAt: nowIso(),
      expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    });
    const archiveOffer = (status) => {
      if (!offer) return;
      ride.fareNegotiationHistory ||= [];
      ride.fareNegotiationHistory.push({ ...offer, status, resolvedAt: nowIso() });
    };
    const counter = () => {
      if (!validAmount) throw new HttpError(400, 'Enter a valid fare in PKR.');
      if ((offer?.round || 0) >= 6) throw new HttpError(409, 'The negotiation limit has been reached.');
      archiveOffer('countered');
      ride.fareNegotiation = makeOffer(amount, isDriver ? 'driver' : 'rider', (offer?.round || 0) + 1);
    };

    if (action === 'propose') {
      if (!isDriver) throw new HttpError(403, 'Only the driver can make the first fare proposal.');
      if (offer?.status === 'pending') throw new HttpError(409, 'A fare offer is already waiting for the rider.');
      if (!validAmount || amount <= ride.fare) throw new HttpError(400, 'Enter a fare higher than the current fare.');
      ride.fareNegotiation = makeOffer(amount, 'driver', 1);
    } else if (action === 'counter') {
      if (!offer || offer.status !== 'pending' || offer.offeredBy === (isDriver ? 'driver' : 'rider')) {
        throw new HttpError(409, 'There is no other party\'s pending offer to counter.');
      }
      counter();
    } else if (action === 'accept' || action === 'reject') {
      if (!offer || offer.status !== 'pending' || offer.offeredBy === (isDriver ? 'driver' : 'rider')) {
        throw new HttpError(409, 'There is no other party\'s pending offer to respond to.');
      }
      archiveOffer(action === 'accept' ? 'accepted' : 'rejected');
      if (action === 'accept') ride.fare = offer.amount;
      ride.fareNegotiation = { ...offer, status: action === 'accept' ? 'accepted' : 'rejected', resolvedAt: nowIso() };
    } else {
      throw new HttpError(400, 'Choose propose, counter, accept or reject.');
    }

    await persistRide(ride);
    ping(ride.riderId, 'ride_update', ride.id);
    ping(ride.driverId, 'ride_update', ride.id);
    const recipient = isDriver ? ride.riderId : ride.driverId;
    if (recipient) {
      const message = ['propose', 'counter'].includes(action)
        ? `${isDriver ? 'Your driver' : 'The rider'} ${action === 'counter' ? 'made a counter-offer' : 'proposed a fare'} of PKR ${amount}. Open PRYDER to respond.`
        : action === 'accept' ? `The fare offer was accepted. The agreed fare is now PKR ${ride.fare}.`
        : 'The fare offer was rejected. The current fare remains unchanged.';
      notify(recipient, {
        title: 'Fare negotiation update',
        body: message,
        data: { type: 'ride_update', rideId: ride.id },
      });
    }
    return { ride: rideView(ride, user) };
  });

route('POST', '/api/rides/:id/payment-reference', { role: 'rider' }, async ({ user, params, body }) => {
    const ride = getParticipantRide(params.id, user);
    if (ride.status !== 'completed') throw new HttpError(409, 'Submit payment details after the ride is completed');
    if (!['jazzcash', 'easypaisa'].includes(ride.paymentMethod)) throw new HttpError(409, 'This ride does not use a wallet payment');
    if (ride.paymentStatus === 'paid') throw new HttpError(409, 'This ride is already marked paid');
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^[A-Za-z0-9-]{6,80}$/.test(reference)) throw new HttpError(400, 'Enter a valid wallet transaction reference (6–80 letters or numbers)');
    const duplicate = db.rides.find((r) => r.id !== ride.id && r.paymentReference && r.paymentStatus !== 'rejected' && r.paymentReference.toLowerCase() === reference.toLowerCase());
    if (duplicate) throw new HttpError(409, 'This transaction reference has already been submitted for another ride');
    ride.paymentReference = reference;
    ride.paymentStatus = 'pending_review';
    if (coreRepository) {
      await coreRepository.saveRide(ride);
    }

    store.save();
    return { ok: true, paymentStatus: ride.paymentStatus };
  });

  // Both people on a trip can rate each other once it is completed: the rider rates the driver
  // and the driver rates the rider. Each rating can carry a short comment.
  route('POST', '/api/rides/:id/rate', { auth: true }, async ({ user, params, body }) => {
    if (user.role !== 'rider' && user.role !== 'driver') throw new HttpError(403, 'Not allowed');
    const ride = getParticipantRide(params.id, user);
    if (ride.status !== 'completed') throw new HttpError(409, 'You can rate a ride after it is completed');
    const stars = Number(body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, 'Stars must be 1 to 5');
    const comment = typeof body.comment === 'string' ? body.comment.trim().slice(0, 300) : '';
    const isRider = ride.riderId === user.id;
    const target = findUser(isRider ? ride.driverId : ride.riderId);
    if (isRider) {
      if (ride.rating) throw new HttpError(409, 'You already rated this ride');
      ride.rating = { stars, comment, at: nowIso() };
    } else {
      if (ride.riderRating) throw new HttpError(409, 'You already rated this ride');
      ride.riderRating = { stars, comment, at: nowIso() };
    }
    if (target) {
      const count = Number(target.ratingCount) || 0;
      const avg = Number(target.rating) || 0;
      target.rating = Math.round(((avg * count + stars) / (count + 1)) * 100) / 100;
      target.ratingCount = count + 1;
    }
    if (coreRepository) {
      await coreRepository.saveRide(ride);
      if (target) await coreRepository.saveUser(target);
    }
    store.save();
    return { ride: rideView(ride, user) };
  });

  // ---------- shared ride routes ----------

  route('GET', '/api/rides/active', { auth: true }, ({ user }) => {
    const ride = user.role === 'rider' ? riderActiveRide(user.id) : driverActiveRide(user.id);
    return { ride: ride ? rideView(ride, user) : null };
  });

  route('GET', '/api/rides/history', { auth: true }, ({ user }) => {
    const mine = db.rides
      .filter((r) => (user.role === 'rider' ? r.riderId === user.id : r.driverId === user.id))
      .filter((r) => !isActive(r))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 50);
    return { rides: mine.map((r) => rideView(r, user, { withRoute: false })) };
  });

  route('GET', '/api/rides/:id', { auth: true }, ({ user, params }) => ({
    ride: rideView(getParticipantRide(params.id, user), user),
  }));

  // Private rider/driver conversation. Only the two participants can read or send;
  // chat opens after acceptance and closes when the ride ends.
  route('GET', '/api/rides/:id/messages', { auth: true }, ({ user, params }) => {
    const ride = getParticipantRide(params.id, user);
    if (!ride.driverId || !['accepted', 'arrived', 'started'].includes(ride.status)) {
      throw new HttpError(409, 'Chat is available after a driver accepts and until the trip ends.');
    }
    // Pictures are fetched one by one (see the /image route) so the message list stays small.
    const messages = db.rideMessages
      .filter((m) => m.rideId === ride.id)
      .slice(-200)
      .map(({ image, ...m }) => ({ ...m, hasImage: !!image }));
    return { messages };
  });

  route('GET', '/api/rides/:id/messages/:mid/image', { auth: true }, ({ user, params }) => {
    const ride = getParticipantRide(params.id, user);
    const item = db.rideMessages.find((m) => m.id === params.mid && m.rideId === ride.id);
    if (!item || !item.image) throw new HttpError(404, 'Picture not found');
    return { image: item.image };
  });

  // Daily internet voice calling. The Daily API key stays on the backend;
  // mobile clients receive only short-lived, participant-scoped meeting tokens.
  async function dailyRequest(pathname, payload, method = 'POST') {
    // Trim: a key pasted into Render with a trailing space/newline would
    // otherwise be sent verbatim and rejected by Daily as unauthorised,
    // while /api/health still reported voiceCalling:true.
    const apiKey = (process.env.DAILY_API_KEY || '').trim();
    if (!apiKey) throw new HttpError(503, 'In-app calling is not set up yet. Please use ride chat for now.');
    let response;
    try {
      response = await (opts.dailyFetch || fetch)(`https://api.daily.co/v1${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
        signal: AbortSignal.timeout(15000),
      });
    } catch (_) {
      throw new HttpError(502, 'PRYDER could not connect to the voice service. Please try again. (voice error DAILY_NETWORK)');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      // Safe diagnostics only: Daily status + its error/info text (never the
      // key). The short code in the message lets a phone screenshot identify
      // the failing step: 401/403 = key rejected, 400 = bad room/token
      // payload, 404 = room gone, 429 = Daily rate limit.
      const stage = pathname.startsWith('/rooms') ? 'ROOMS' : pathname.startsWith('/meeting-tokens') ? 'TOKEN' : 'API';
      console.error('Daily voice API failed:', method, pathname, response.status,
        String(data.error || 'unknown error').slice(0, 200),
        String(data.info || '').slice(0, 300));
      const err = new HttpError(502, `The in-app call could not be prepared. Please try again or use ride chat. (voice error DAILY_${response.status}_${stage})`);
      err.dailyStatus = response.status;
      throw err;
    }
    return data;
  }

  async function dailyMeetingToken(ride, user) {
    const call = ride.voiceCall;
    const tokenExpiresAt = Math.floor(Date.now() / 1000) + 10 * 60;
    const result = await dailyRequest('/meeting-tokens', {
      properties: {
        room_name: call.roomName,
        user_id: String(user.id).slice(0, 36),
        user_name: String(user.name || (user.role === 'rider' ? 'Rider' : 'Driver')).slice(0, 80),
        exp: tokenExpiresAt,
        is_owner: false,
        start_video_off: true,
        start_audio_off: false,
      },
    });
    if (!result.token) throw new HttpError(502, 'The voice service did not return a secure call token.');
    return { url: call.roomUrl, token: result.token, otherName: user.id === ride.riderId ? (findUser(ride.driverId)?.name || 'Driver') : (findUser(ride.riderId)?.name || 'Rider') };
  }

  route('POST', '/api/rides/:id/call', { auth: true }, async ({ user, params }) => {
    const ride = getParticipantRide(params.id, user);
    if (!ride.driverId || !['accepted', 'arrived', 'started'].includes(ride.status)) {
      throw new HttpError(409, 'In-app calling is available after a driver accepts and until the trip ends.');
    }
    const now = Date.now();
    const recent = (voiceCallAttempts.get(user.id) || []).filter(t => now - t < 5 * 60 * 1000);
    if (recent.length >= 5) throw new HttpError(429, 'Please wait before starting or joining another call.');

    // Serialize per ride: if rider and driver tap Private call at the same
    // moment, both used to create separate Daily rooms and each joined
    // alone (call "connected", nobody there). The second tap now waits and
    // joins the first tap's room.
    const runCall = async () => {
    const existing = ride.voiceCall;
    let callExpired = !existing || existing.status === 'ended' || Date.parse(existing.expiresAt || '') <= now;
    if (!callExpired) {
      // The stored room may be gone on Daily's side (deleted/expired) while
      // our record still looks live; a token for a missing room joins
      // nothing. Verify, and recreate only on a definite 404.
      try {
        await dailyRequest(`/rooms/${encodeURIComponent(existing.roomName)}`, null, 'GET');
      } catch (e) {
        if (e.dailyStatus === 404) callExpired = true; else throw e;
      }
    }
    if (callExpired) {
      const roomName = `pryder-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
      const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
      const room = await dailyRequest('/rooms', {
        name: roomName,
        privacy: 'private',
        properties: {
          exp: Math.floor((now + 60 * 60 * 1000) / 1000),
          eject_at_room_exp: true,
          max_participants: 2,
          // NOTE: Daily has no `enable_video` room property and
          // `enable_recording` takes a mode string/array, not a boolean;
          // sending those made room creation rejectable (400) even with a
          // valid API key. Audio-only is start_video_off + the app joining
          // with camera disabled; recording is off unless a mode is set.
          start_video_off: true,
          start_audio_off: false,
          enable_knocking: false,
          enable_prejoin_ui: false,
          enable_screenshare: false,
          enable_chat: false,
        },
      });
      if (!room.url) throw new HttpError(502, 'The voice service did not return a call room.');
      ride.voiceCall = {
        id: crypto.randomUUID(),
        roomName,
        roomUrl: room.url,
        startedBy: user.id,
        status: 'ringing',
        createdAt: nowIso(),
        expiresAt,
      };
      await persistRide(ride);
      const otherId = user.id === ride.riderId ? ride.driverId : ride.riderId;
      const callerLabel = user.role === 'rider' ? 'Your rider is calling' : 'Your driver is calling';
      ping(otherId, 'ride_call', ride.id);
      notify(otherId, {
        title: 'Incoming PRYDER call',
        body: `${callerLabel}. Open the active ride and tap Private call to answer.`,
        data: { type: 'ride_call', rideId: ride.id },
      });
    }

    recent.push(now);
    voiceCallAttempts.set(user.id, recent);
    return { ...(await dailyMeetingToken(ride, user)), status: ride.voiceCall.status, startedByMe: ride.voiceCall.startedBy === user.id };
    };
    const task = (voiceCallLocks.get(ride.id) || Promise.resolve()).catch(() => {}).then(runCall);
    voiceCallLocks.set(ride.id, task);
    try { return await task; }
    finally { if (voiceCallLocks.get(ride.id) === task) voiceCallLocks.delete(ride.id); }
  });

  route('POST', '/api/rides/:id/call/end', { auth: true }, async ({ user, params }) => {
    const ride = getParticipantRide(params.id, user);
    const call = ride.voiceCall;
    if (!call || call.status === 'ended') return { ended: true };
    call.status = 'ended';
    call.endedAt = nowIso();
    await persistRide(ride);
    const otherId = user.id === ride.riderId ? ride.driverId : ride.riderId;
    ping(otherId, 'ride_call_ended', ride.id);
    // Deleting the private room invalidates outstanding meeting tokens and ends
    // the remote participant's media session. Cleanup is best-effort.
    try { await dailyRequest(`/rooms/${encodeURIComponent(call.roomName)}`, null, 'DELETE'); } catch (_) {}
    return { ended: true };
  });

  const CHAT_IMAGE_MAX_BYTES = 1.5 * 1024 * 1024;
  const CHAT_IMAGES_PER_RIDE = 15;
  route('POST', '/api/rides/:id/messages', { auth: true }, async ({ user, params, body }) => {
    const ride = getParticipantRide(params.id, user);
    if (!ride.driverId || !['accepted', 'arrived', 'started'].includes(ride.status)) {
      throw new HttpError(409, 'Chat is available after a driver accepts and until the trip ends.');
    }
    const message = String(body.message || '').trim();
    let image = null;
    if (body.image !== undefined && body.image !== null && body.image !== '') {
      const match = typeof body.image === 'string' ? /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.image) : null;
      if (!match) throw new HttpError(400, 'Pictures must be JPEG, PNG or WebP images.');
      const size = Buffer.from(match[2], 'base64').length;
      if (!size || size > CHAT_IMAGE_MAX_BYTES) throw new HttpError(400, 'Pictures must be smaller than 1.5 MB.');
      if (db.rideMessages.filter((m) => m.rideId === ride.id && m.image).length >= CHAT_IMAGES_PER_RIDE) {
        throw new HttpError(429, 'Picture limit reached for this ride.');
      }
      image = body.image;
    }
    if ((!message && !image) || message.length > 1000) throw new HttpError(400, 'Message must contain 1–1000 characters.');
    const item = { id: crypto.randomUUID(), rideId: ride.id, senderId: user.id, senderRole: user.role, senderName: user.name, message, createdAt: nowIso() };
    if (image) item.image = image;
    db.rideMessages.push(item);
    if (db.rideMessages.length > 10000) db.rideMessages.splice(0, db.rideMessages.length - 10000);
    store.save();
    const otherId = user.id === ride.riderId ? ride.driverId : ride.riderId;
    ping(otherId, 'ride_chat', ride.id);
    notify(otherId, { title: `New message from ${user.role === 'rider' ? 'your rider' : 'your driver'}`, body: image ? 'Sent you a picture. Open PRYDER to see it.' : 'Open PRYDER to read it.', data: { type: 'ride_chat', rideId: ride.id } });
    const { image: _omit, ...publicItem } = item;
    return { message: { ...publicItem, hasImage: !!image } };
  });

  /** Chat pictures are only useful during the trip: free the space once it is over. */
  function purgeChatImages(rideId) {
    for (const m of db.rideMessages) {
      if (m.rideId === rideId && m.image) {
        delete m.image;
        if (!m.message) m.message = '[Picture removed after the trip]';
      }
    }
  }

route('POST', '/api/rides/:id/cancel', { auth: true }, async ({ user, params, body }) => {
    // A driver who already cancelled this ride (double tap, slow network, retry) gets success, not "Ride not found".
    const existing = db.rides.find((r) => r.id === params.id);
    if (existing && user.role !== 'rider' && existing.driverId !== user.id && (existing.excludedDrivers || []).includes(user.id)) {
      return { ok: true, status: existing.status, alreadyCancelled: true };
    }
    const ride = getParticipantRide(params.id, user);
    ride.excludedDrivers ||= [];
    // Remember the old state so a failed save leaves the ride exactly as it was.
    const before = {
      status: ride.status, driverId: ride.driverId, acceptedAt: ride.acceptedAt, arrivedAt: ride.arrivedAt,
      cancelledBy: ride.cancelledBy, cancelledAt: ride.cancelledAt, cancellationReason: ride.cancellationReason, excludedDrivers: [...ride.excludedDrivers],
      paymentStatus: ride.paymentStatus, walletRefunded: ride.walletRefunded,
    };
    const riderWallet = user.role === 'rider'
      ? { balance: wallet.balanceOf(user), ledger: (user.walletTransactions || []).length }
      : null;
    let cancelOutcome = null;
    const driverBefore = user.role === 'driver'
      ? { strikes: [...(user.cancelStrikes || [])], cooldownUntil: user.cancelCooldownUntil || null, online: user.online }
      : null;
    if (user.role === 'rider') {
      if (!['requested', 'accepted', 'arrived'].includes(ride.status)) {
        throw new HttpError(409, 'This ride can no longer be cancelled');
      }
      ride.status = 'cancelled';
      ride.cancelledBy = 'rider';
      ride.cancelledAt = nowIso();
      const reason = typeof body.reason === 'string' ? body.reason.trim().replace(/\s+/g, ' ').slice(0, 240) : '';
      ride.cancellationReason = reason || null;
      refundWalletHold(ride);
      purgeChatImages(ride.id);
    } else {
      if (!['accepted', 'arrived'].includes(ride.status)) {
        throw new HttpError(409, 'This ride can no longer be cancelled');
      }
      // Anti-cancel: late cancels earn a strike (priority penalty, then a
      // cooldown after repeated strikes). No money is charged. Grace-window
      // cancels and rider-no-show waits are exempt. The ride is re-queued
      // for other drivers and the rider's wallet hold is left untouched.
      const nowMs = Date.now();
      const assessment = supply.assessDriverCancel(ride, nowMs, {
        graceMs: cfg.DRIVER_CANCEL_GRACE_MINUTES * 60 * 1000,
        arrivedWaitExemptMs: cfg.DRIVER_ARRIVED_WAIT_EXEMPT_MINUTES * 60 * 1000,
      });
      const reason = typeof body.reason === 'string' ? body.reason.trim().replace(/\s+/g, ' ').slice(0, 240) : '';
      ride.driverCancellations ||= [];
      ride.driverCancellations.push({ driverId: user.id, at: nowIso(), strike: assessment.strike, reason: reason || assessment.reason });
      let cooldownStarted = false;
      if (assessment.strike) {
        user.cancelStrikes = [...(user.cancelStrikes || []), { rideId: ride.id, at: nowIso(), reason: assessment.reason }].slice(-50);
        if (strikeCountOf(user, nowMs) >= cfg.DRIVER_CANCEL_STRIKE_LIMIT && !supply.inCooldown(user, nowMs)) {
          user.cancelCooldownUntil = new Date(nowMs + cfg.DRIVER_CANCEL_COOLDOWN_MINUTES * 60 * 1000).toISOString();
          user.online = false;
          cooldownStarted = true;
        }
      }
      cancelOutcome = { strike: assessment.strike, reason: assessment.reason, ...cancelSummary(user), cooldownStarted };
      // Put the ride back in the queue for other drivers, with a fresh
      // request clock so it does not expire while rematching.
      ride.excludedDrivers.push(user.id);
      ride.status = 'requested';
      ride.driverId = null;
      ride.acceptedAt = null;
      ride.arrivedAt = null;
      ride.requestedAt = nowIso();
    }
    try {
      await persistRide(ride);
      if (riderWallet && ride.walletRefunded && coreRepository) await coreRepository.saveUser(user);
      if (driverBefore && coreRepository) await coreRepository.saveUser(user);
    } catch (error) {
      Object.assign(ride, before);
      if (driverBefore) {
        user.cancelStrikes = driverBefore.strikes;
        user.cancelCooldownUntil = driverBefore.cooldownUntil;
        user.online = driverBefore.online;
      }
      if (riderWallet) {
        user.walletBalance = riderWallet.balance;
        user.walletTransactions.length = riderWallet.ledger;
      }
      throw error;
    }
    // The ride is cancelled and saved. A failing notification must never turn that into an error for the user.
    if (cancelOutcome?.strike) {
      // Admin visibility: strike + cooldown land in the audit log.
      persistAdminAudit({
        id: crypto.randomUUID(), adminId: null, adminUsername: 'system',
        action: cancelOutcome.cooldownStarted ? 'driver.cancel_cooldown' : 'driver.cancel_strike',
        targetType: 'driver', targetId: user.id,
        summary: cancelOutcome.cooldownStarted
          ? `Driver put offline for ${cfg.DRIVER_CANCEL_COOLDOWN_MINUTES} min after ${cancelOutcome.strikes} late cancels in ${cfg.DRIVER_CANCEL_STRIKE_WINDOW_HOURS}h.`
          : `Driver late-cancel strike ${cancelOutcome.strikes}/${cfg.DRIVER_CANCEL_STRIKE_LIMIT} (${cancelOutcome.reason}).`,
        reason: null,
        metadata: { rideId: ride.id, strikes: cancelOutcome.strikes, cooldownUntil: cancelOutcome.cooldownUntil },
        createdAt: nowIso(),
      }).then(() => store.save()).catch((e) => console.error('Cancel audit log failed:', e.message));
      notify(user.id, {
        title: cancelOutcome.cooldownStarted ? 'You are offline for a cooldown' : 'Late cancellation recorded',
        body: cancelOutcome.cooldownStarted
          ? `You cancelled ${cancelOutcome.strikes} accepted rides late. You can go online again after ${new Date(cancelOutcome.cooldownUntil).toLocaleTimeString()}.`
          : `Cancelling after accepting affects your ride priority (${cancelOutcome.strikes}/${cfg.DRIVER_CANCEL_STRIKE_LIMIT} strikes). No fee was charged.`,
        data: { type: 'cancel_strike', rideId: ride.id },
      });
    }
    try {
      onCancelled(ride, user.role);
    } catch (error) {
      console.error('Cancel notifications failed:', error.message);
    }
    return { ok: true, status: ride.status, refunded: ride.walletRefunded === true, wallet: user.role === 'rider' ? walletView(user) : undefined, cancellation: cancelOutcome || undefined };
  });

 route('POST', '/api/sos', { auth: true }, async ({ user, body }) => {
    const now = Date.now();
    const previous = db.sosAlerts.some((a) => a.userId === user.id && now - Date.parse(a.createdAt) < 60 * 1000);
    if (previous) throw new HttpError(429, 'An SOS alert was already sent recently. Please wait before sending another.');
    if (!['rider', 'driver'].includes(user.role)) throw new HttpError(403, 'Only riders and drivers can send SOS alerts.');
    let ride = body.rideId ? db.rides.find((r) => r.id === body.rideId) : (user.role === 'driver' ? driverActiveRide(user.id) : riderActiveRide(user.id));
    if (body.rideId && !ride) throw new HttpError(404, 'Ride not found');
    if (ride && (!isActive(ride) || (ride.riderId !== user.id && ride.driverId !== user.id))) throw new HttpError(403, 'SOS can only be attached to your active ride.');
    const location = body.lat !== undefined && body.lng !== undefined ? v.latLng(body, 'SOS location') : (user.location || ride?.pickup || null);
    if (!location) throw new HttpError(400, 'Current GPS location is required to send an SOS alert.');
    const alert = {
      id: crypto.randomUUID(), userId: user.id, userRole: user.role, userName: user.name, phone: user.phone,
      rideId: ride?.id || null, rideStatus: ride?.status || null, location,
      message: typeof body.message === 'string' ? body.message.trim().slice(0, 240) : 'Emergency assistance requested',
      status: 'open', createdAt: nowIso(),
    };
    // Save the SOS alert to Supabase first.
    if (coreRepository) {
      await coreRepository.saveSosAlert(alert);
    }

    db.sosAlerts.push(alert);
    store.save();
    sendAdminNotificationEmail('Urgent SOS alert', 'A new SOS alert has been received. Open the authenticated PRYDER Control dashboard and respond using your safety procedures.').catch(error => console.warn('Admin SOS email failed:', error.message));
    if (ride) {
      const otherId = ride.riderId === user.id ? ride.driverId : ride.riderId;
      if (otherId) {
        ping(otherId, 'sos_alert', ride.id);
        notify(otherId, { title: 'Emergency alert on your ride', body: 'A ride participant has requested emergency assistance.', data: { type: 'sos_alert', rideId: ride.id } });
      }
    }
    return { ok: true, alertId: alert.id, message: 'SOS alert sent to the platform operations dashboard.' };
  });

  // ---------- driver ----------

  // Stores one private driver image (KYC document or VIP car photo) in the
  // same private storage, replacing any previous file for that kind.
  async function deletePrivateDriverImage(meta) {
    if (!meta) return;
    if (coreRepository?.uploadDriverDocument) {
      const oldPath = meta.storagePath || meta.file;
      if (oldPath && coreRepository.deleteDriverDocument) {
        try { await coreRepository.deleteDriverDocument(oldPath); } catch (error) { console.error('Could not remove replaced driver image:', error.message); }
      }
    } else if (meta.file) {
      try { fs.unlinkSync(path.join(privateDocsDir, meta.file)); } catch {}
    }
  }

  // Stores the image bytes and returns its metadata; the caller decides
  // where the metadata lives (a named slot, or the extra-photos list).
  async function storePrivateImageFile(user, kind, dataUrl, label) {
    const doc = decodeDocument(dataUrl, label);
    if (coreRepository?.uploadDriverDocument) {
      const file = `${user.id}/${kind}-${crypto.randomUUID()}.${doc.extension}`;
      await coreRepository.uploadDriverDocument(file, doc.bytes, doc.mimeType);
      return { file, storagePath: file, mimeType: doc.mimeType, uploadedAt: nowIso() };
    }
    fs.mkdirSync(privateDocsDir, { recursive: true });
    const localFile = `${user.id}-${kind}-${crypto.randomUUID()}.${doc.extension}`;
    fs.writeFileSync(path.join(privateDocsDir, localFile), doc.bytes, { mode: 0o600 });
    return { file: localFile, mimeType: doc.mimeType, uploadedAt: nowIso() };
  }

  async function storePrivateDriverImage(user, collection, kind, dataUrl, label) {
    const old = user[collection]?.[kind];
    user[collection][kind] = await storePrivateImageFile(user, kind, dataUrl, label);
    await deletePrivateDriverImage(old);
  }

  route('POST', '/api/driver/documents', { role: 'driver' }, async ({ user, body }) => {
    const cnic = v.cnic(body.cnicNumber);
    if (user.cnicNumber && user.cnicNumber !== cnic) {
      throw new HttpError(409, 'The CNIC number must match the one used during registration.');
    }
    const allowed = ['cnicFront', 'cnicBack', 'license', 'vehicleRegistration'];
    const submitted = body.documents && typeof body.documents === 'object' ? body.documents : {};
    const entries = Object.entries(submitted).filter(([key]) => allowed.includes(key));
    const missing = allowed.filter((key) => !submitted[key]);
    if (missing.length) throw new HttpError(400, 'Please upload all four required documents: CNIC front, CNIC back, driving licence and vehicle registration.');
    user.documents ||= {};
    for (const [kind, dataUrl] of entries) {
      await storePrivateDriverImage(user, 'documents', kind, dataUrl, kind);
    }
    user.cnicNumber = cnic;
    if (user.verificationStatus !== 'pending') user.verificationStatus = 'pending';
    user.online = false;
    if (coreRepository) {
      await coreRepository.saveUser(user);
    }

    store.save();
    return { ok: true, documentsSubmitted: hasAllDriverDocuments(user), verificationStatus: user.verificationStatus || 'pending', message: 'Your application is waiting for KYC approval. You can go online and receive rides after the PRYDER admin team verifies your documents.' };
  });

  // VIP car photos for admin verification: exterior + interior of the actual
  // car are required; drivers may also add up to VIP_EXTRA_CAR_PHOTO_MAX
  // optional extra pictures (photos.extra, an array of image data URLs).
  // Adding/replacing/removing any car photo resets VIP approval pending a
  // fresh admin check.
  route('POST', '/api/driver/vip-car-photos', { role: 'driver' }, async ({ user, body }) => {
    if (!driverOffersVip(user)) throw new HttpError(409, 'Declare VIP service on your car before uploading VIP car photos.');
    const submitted = body.photos && typeof body.photos === 'object' ? body.photos : {};
    const entries = Object.entries(submitted).filter(([key, value]) => VIP_CAR_PHOTO_KINDS.includes(key) && value);
    const extra = submitted.extra === undefined ? [] : submitted.extra;
    if (!Array.isArray(extra)) throw new HttpError(400, 'Extra car pictures must be a list of images.');
    if (!entries.length && !extra.length) throw new HttpError(400, 'Upload an exterior and an interior photo of your car, or add extra car pictures.');
    if (vipExtraPhotos(user).length + extra.length > VIP_EXTRA_CAR_PHOTO_MAX) {
      throw new HttpError(400, `You can add up to ${VIP_EXTRA_CAR_PHOTO_MAX} extra car pictures. Remove one before adding more.`);
    }
    // Validate every image before storing any, so a bad file changes nothing.
    for (const [kind, dataUrl] of entries) decodeDocument(dataUrl, `${kind} car photo`);
    extra.forEach((dataUrl, i) => decodeDocument(dataUrl, `extra car picture ${i + 1}`));
    user.vipCarPhotos ||= {};
    for (const [kind, dataUrl] of entries) {
      await storePrivateDriverImage(user, 'vipCarPhotos', kind, dataUrl, `${kind} car photo`);
    }
    if (extra.length) {
      user.vipCarPhotos.extra = vipExtraPhotos(user);
      for (const dataUrl of extra) {
        const meta = await storePrivateImageFile(user, 'extra', dataUrl, 'extra car picture');
        user.vipCarPhotos.extra.push({ id: crypto.randomUUID(), ...meta });
      }
    }
    user.vipApproved = false; // admin must check the new photos
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { ok: true, vipStatus: vipStatusOf(user), vipCarPhotos: vipCarPhotoSummary(user) };
  });

  // Remove or replace one optional extra car picture (own photos only).
  route('POST', '/api/driver/vip-car-photos/extra/:id/delete', { role: 'driver' }, async ({ user, params }) => {
    const extra = vipExtraPhotos(user);
    const index = extra.findIndex((m) => m.id === params.id);
    if (index === -1) throw new HttpError(404, 'Extra car picture not found.');
    const [removed] = extra.splice(index, 1);
    user.vipCarPhotos.extra = extra;
    await deletePrivateDriverImage(removed);
    user.vipApproved = false; // car photos changed: fresh admin check
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { ok: true, vipStatus: vipStatusOf(user), vipCarPhotos: vipCarPhotoSummary(user) };
  });

  route('POST', '/api/driver/vip-car-photos/extra/:id/replace', { role: 'driver' }, async ({ user, params, body }) => {
    if (!driverOffersVip(user)) throw new HttpError(409, 'Declare VIP service on your car before uploading VIP car photos.');
    const extra = vipExtraPhotos(user);
    const index = extra.findIndex((m) => m.id === params.id);
    if (index === -1) throw new HttpError(404, 'Extra car picture not found.');
    decodeDocument(body.photo, 'extra car picture'); // validate before storing
    const old = extra[index];
    const meta = await storePrivateImageFile(user, 'extra', body.photo, 'extra car picture');
    extra[index] = { id: old.id, ...meta };
    user.vipCarPhotos.extra = extra;
    await deletePrivateDriverImage(old);
    user.vipApproved = false; // car photos changed: fresh admin check
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    return { ok: true, vipStatus: vipStatusOf(user), vipCarPhotos: vipCarPhotoSummary(user) };
  });

route('POST', '/api/driver/status', { role: 'driver' }, async ({ user, body }) => {
    const online = body.online === true;
    if (online && user.verificationStatus !== 'approved') {
      const submitted = hasAllDriverDocuments(user);
      const message = submitted
        ? 'Your application is waiting for KYC approval. You can go online after the PRYDER admin team verifies your documents.'
        : 'Complete and submit all required KYC documents. You can go online only after admin approval.';
      throw new HttpError(403, message);
    }
    if (online && !hasAllDriverDocuments(user)) {
      throw new HttpError(403, 'Upload all required KYC documents and wait for admin approval before going online.');
    }
    if (online && commissionBlocked(user)) throw commissionBlockedError(user);
    if (online && supply.inCooldown(user, Date.now())) {
      throw new HttpError(403, `You are in a cancellation cooldown until ${new Date(user.cancelCooldownUntil).toLocaleTimeString()} after repeated late cancels. You can go online again after that.`);
    }
    if (!online && driverActiveRide(user.id)) {
      throw new HttpError(409, 'Finish your current ride before going offline');
    }
    if (body.lat !== undefined || body.lng !== undefined) {
      user.location = v.latLng(body, 'Location');
      user.locationAt = nowIso();
    }
    user.online = online;
  if (coreRepository) {
    await coreRepository.saveUser(user);
  }

  store.save();
  return { user: ownProfile(user) };
  });

  route('POST', '/api/driver/location', { role: 'driver' }, async ({ user, body }) => {
    user.location = v.latLng(body, 'Location');
    user.locationAt = nowIso();
    if (coreRepository) {
      await coreRepository.saveUser(user);
    }

    store.save();
    onDriverMoved(user);
    return { ok: true };
  });

  route('GET', '/api/driver/requests', { role: 'driver' }, ({ user }) => {
    if (!user.online || commissionBlocked(user) || driverActiveRide(user.id) || supply.inCooldown(user, Date.now())) {
      return { requests: [], supplyHint: null, cancellation: cancelSummary(user) };
    }
    // Anti-cancel priority penalty: struck drivers see brand-new requests
    // later (30s per strike, max 90s), so reliable drivers get first pick.
    const delayMs = supply.priorityDelaySeconds(strikeCountOf(user)) * 1000;
    const requests = db.rides
      .filter(
        (r) =>
          r.status === 'requested' &&
          Date.now() - Date.parse(r.requestedAt || r.createdAt) >= delayMs &&
          r.vehicleType === user.vehicleType &&
          (r.preferredDriverGender !== 'female' || user.gender === 'female') &&
          driverEligibleForTier(user, r) &&
          !r.excludedDrivers.includes(user.id)
      )
      .map((r) => ({
        id: r.id,
        vehicleType: r.vehicleType,
        requiresAirConditioning: rideNeedsAc(r),
        serviceTier: rideTier(r),
        pickup: r.pickup,
        dropoff: r.dropoff,
        distanceKm: r.distanceKm,
        durationMin: r.durationMin,
        fare: r.fare,
        earning: earningOf(r.fare),
        riderName: (findUser(r.riderId)?.name || 'Rider').split(' ')[0],
        distanceToPickupKm: user.location ? round1(haversineKm(user.location, r.pickup)) : null,
        createdAt: r.createdAt,
      }))
      .filter((r) => r.distanceToPickupKm === null || r.distanceToPickupKm <= cfg.DRIVER_RADIUS_KM)
      .sort((a, b) =>
        a.distanceToPickupKm !== null && b.distanceToPickupKm !== null
          ? a.distanceToPickupKm - b.distanceToPickupKm
          : Date.parse(a.createdAt) - Date.parse(b.createdAt)
      )
      .slice(0, 20);
    return { requests, supplyHint: supplyHintFor(user), cancellation: cancelSummary(user) };
  });


  // ---------- Pryder wallet (rider + driver) ----------

  route('GET', '/api/wallet', { auth: true }, ({ user }) => {
    if (!['rider', 'driver'].includes(user.role)) throw new HttpError(403, 'Not allowed');
    wallet.ensureWallet(user);
    return { wallet: walletView(user) };
  });

  // Manual top-up (Phase 1): the user sends JazzCash/Easypaisa to the PRYDER
  // account and submits the reference; balance is credited only after an
  // admin confirms it. Duplicate references and idempotent retries are safe.
  route('POST', '/api/wallet/topup', { auth: true }, async ({ user, body }) => {
    if (!['rider', 'driver'].includes(user.role)) throw new HttpError(403, 'Not allowed');
    wallet.ensureWallet(user);
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
    if (idempotencyKey && !/^[A-Za-z0-9-]{8,80}$/.test(idempotencyKey)) throw new HttpError(400, 'Invalid idempotency key');
    if (idempotencyKey) {
      const existing = user.topupRequests.find((t) => t.idempotencyKey === idempotencyKey);
      if (existing) return { ok: true, duplicate: true, topup: wallet.publicTopup(existing), wallet: walletView(user) };
    }
    const method = body.method;
    if (!['jazzcash', 'easypaisa'].includes(method)) throw new HttpError(400, 'Choose JazzCash or Easypaisa');
    const amount = Math.round(Number(body.amount));
    if (!Number.isFinite(amount) || amount < cfg.WALLET_TOPUP_MIN || amount > cfg.WALLET_TOPUP_MAX) {
      throw new HttpError(400, `Top up between PKR ${cfg.WALLET_TOPUP_MIN} and PKR ${cfg.WALLET_TOPUP_MAX}`);
    }
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^[A-Za-z0-9-]{6,80}$/.test(reference)) throw new HttpError(400, 'Enter a valid transaction reference (6–80 letters or numbers)');
    const refKey = reference.toLowerCase();
    const duplicate = db.users.some((u) =>
      (u.topupRequests || []).some((t) => t.reference.toLowerCase() === refKey && t.status !== 'rejected') ||
      (u.commissionPayments || []).some((pay) => pay.reference.toLowerCase() === refKey && pay.status !== 'rejected')) ||
      db.rides.some((r) => r.paymentReference && r.paymentReference.toLowerCase() === refKey && r.paymentStatus !== 'rejected');
    if (duplicate) throw new HttpError(409, 'This transaction reference was already submitted.');
    // Optional receipt screenshot: semi-auto verification can credit the
    // wallet immediately on an exact OCR match; otherwise admin review.
    const topup = {
      id: crypto.randomUUID(), amount, method, reference,
      status: 'pending_review', createdAt: nowIso(), reviewedAt: null, note: '',
      idempotencyKey: idempotencyKey || null, appliedToCommission: 0,
      proof: null, verification: null, reviewedBy: null,
    };
    if (body.proof != null) {
      const proofDoc = decodeProof(body.proof);
      topup.proof = await storeProof(user, 'topup', topup.id, proofDoc);
      topup.verification = await verifyProof({ user, kind: 'wallet_topup', amount, method, reference, proofDoc, proof: topup.proof });
    }
    let autoApproved = false;
    if (topup.verification?.outcome === 'auto_approved') {
      // Credit exactly once: status flips before credit and the ledger entry
      // carries the same idempotency key an admin confirmation would use.
      topup.status = 'confirmed';
      topup.reviewedAt = nowIso();
      topup.reviewedBy = 'auto';
      const result = wallet.creditWallet(user, amount, {
        type: 'topup', method, reference,
        note: `Wallet top-up via ${method === 'jazzcash' ? 'JazzCash' : 'Easypaisa'} (auto-verified receipt)`,
        idempotencyKey: `topup:${topup.id}`,
      });
      topup.appliedToCommission = result.appliedToCommission;
      autoApproved = true;
    }
    user.topupRequests.push(topup);
    if (user.topupRequests.length > 100) user.topupRequests.splice(0, user.topupRequests.length - 100);
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    if (autoApproved) {
      ping(user.id, 'profile_changed');
      notify(user.id, {
        title: 'Wallet topped up',
        body: `PKR ${amount} was added to your PRYDER wallet${topup.appliedToCommission ? ` (PKR ${topup.appliedToCommission} paid your commission debt)` : ''}. Balance: PKR ${wallet.balanceOf(user)}.`,
        data: { type: 'wallet_topup', topupId: topup.id },
      });
    }
    return { ok: true, autoApproved, topup: wallet.publicTopup(topup), wallet: walletView(user), message: autoApproved ? 'Receipt verified automatically. Your wallet has been topped up.' : 'Top-up submitted. Your balance updates once PRYDER verifies the transfer.' };
  });

  // ---------- driver commission (cash rides) ----------

  route('GET', '/api/driver/commission', { role: 'driver' }, ({ user }) => ({
    ...commissionSummary(user),
    payTo: payToAccounts(),
    payments: (user.commissionPayments || []).slice(-10).reverse().map(publicCommissionPayment),
  }));

  // The driver sends the amount and wallet reference; an admin verifies it before the balance drops.
  route('POST', '/api/driver/commission/payment', { role: 'driver' }, async ({ user, body }) => {
    const owed = owedOf(user);
    if (owed <= 0) throw new HttpError(409, 'You do not owe any commission.');
    const method = body.method;
    if (!['jazzcash', 'easypaisa'].includes(method)) throw new HttpError(400, 'Choose JazzCash or Easypaisa');
    const amount = Math.round(Number(body.amount));
    if (!Number.isFinite(amount) || amount < 1) throw new HttpError(400, 'Enter the amount you paid in PKR');
    const pendingTotal = pendingCommissionPayments(user).reduce((s, p) => s + p.amount, 0);
    if (amount + pendingTotal > owed) throw new HttpError(400, `You only owe PKR ${owed}${pendingTotal ? ` (PKR ${pendingTotal} is already waiting for review)` : ''}.`);
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!/^[A-Za-z0-9-]{6,80}$/.test(reference)) throw new HttpError(400, 'Enter a valid wallet transaction reference (6–80 letters or numbers)');
    if (db.users.some((u) => (u.commissionPayments || []).some((p) => p.reference.toLowerCase() === reference.toLowerCase() && p.status !== 'rejected'))) {
      throw new HttpError(409, 'This transaction reference was already submitted.');
    }
    const proofDoc = decodeProof(body.proof);
    const paymentId = crypto.randomUUID();
    const proof = await storeProof(user, 'commission', paymentId, proofDoc);
    const verification = await verifyProof({ user, kind: 'commission_payment', amount, method, reference, proofDoc, proof });
    const payment = { id: paymentId, amount, method, reference, status: 'pending_review', createdAt: nowIso(), proof, verification, reviewedBy: null };
    let autoApproved = false;
    if (verification.outcome === 'auto_approved') {
      payment.status = 'confirmed';
      payment.reviewedAt = nowIso();
      payment.reviewedBy = 'auto';
      payment.amount = Math.min(amount, owedOf(user));
      user.commissionOwed = owedOf(user) - payment.amount;
      autoApproved = true;
    }
    user.commissionPayments ||= [];
    user.commissionPayments.push(payment);
    if (user.commissionPayments.length > 100) user.commissionPayments.splice(0, user.commissionPayments.length - 100);
    if (coreRepository) await coreRepository.saveUser(user);
    store.save();
    if (autoApproved) ping(user.id, 'profile_changed');
    return { ok: true, autoApproved, payment: publicCommissionPayment(payment), commission: commissionSummary(user), message: autoApproved ? 'Receipt verified automatically. Your commission balance has been reduced.' : 'Payment and proof submitted. Your balance drops once PRYDER verifies the transfer.' };
  });

  route('GET', '/api/driver/earnings', { role: 'driver' }, ({ user }) => {
    const done = db.rides.filter((r) => r.driverId === user.id && r.status === 'completed');
    const today = pktDay(nowIso());
    const sum = (list) => ({
      rides: list.length,
      gross: list.reduce((s, r) => s + r.fare, 0),
      net: list.reduce((s, r) => s + earningOf(r.fare), 0),
    });
    const collectedWallet = done.filter((r) => r.paymentMethod !== 'cash' && r.paymentStatus === 'paid');
    const pendingPayout = collectedWallet.filter((r) => r.driverPayoutStatus !== 'paid');
    const paidOut = collectedWallet.filter((r) => r.driverPayoutStatus === 'paid');
    const payoutValue = (list) => list.reduce((s, r) => s + earningOf(r.fare), 0);
    return {
      today: sum(done.filter((r) => pktDay(r.completedAt) === today)),
      total: sum(done),
      payouts: { pending: payoutValue(pendingPayout), paid: payoutValue(paidOut), pendingRides: pendingPayout.length, paidRides: paidOut.length },
      commission: commissionSummary(user),
    };
  });

  // A driver does not want a request: hide it from them for good, other drivers still see it.
  route('POST', '/api/rides/:id/decline', { role: 'driver' }, async ({ user, params }) => {
    const ride = db.rides.find((r) => r.id === params.id);
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (ride.status !== 'requested') throw new HttpError(409, 'This ride is no longer available');
    if (ride.vehicleType !== user.vehicleType) throw new HttpError(403, 'This ride needs a different vehicle type');
    if (!ride.excludedDrivers.includes(user.id)) ride.excludedDrivers.push(user.id);
    await persistRide(ride);
    return { ok: true };
  });

 route('POST', '/api/rides/:id/accept', { role: 'driver' }, async ({ user, params }) => {
    const ride = db.rides.find((r) => r.id === params.id);
    if (!ride) throw new HttpError(404, 'Ride not found');
    if (commissionBlocked(user)) throw commissionBlockedError(user);
    if (supply.inCooldown(user, Date.now())) throw new HttpError(403, 'You are in a cancellation cooldown and cannot accept rides yet.');
    if (!user.online) throw new HttpError(409, 'Go online before accepting rides');
    if (driverActiveRide(user.id)) throw new HttpError(409, 'You already have an active ride');
    if (ride.status !== 'requested') throw new HttpError(409, 'This ride is no longer available');
    if (ride.vehicleType !== user.vehicleType) throw new HttpError(403, 'This ride needs a different vehicle type');
    if (ride.preferredDriverGender === 'female' && user.gender !== 'female') throw new HttpError(403, 'This rider requested a female driver only.');
    if (rideTier(ride) === 'vip' && !driverVipApproved(user)) throw new HttpError(403, 'This rider requested a VIP car. Only admin-approved VIP drivers can accept it.');
    if (rideTier(ride) === 'ac' && !driverHasAc(user)) throw new HttpError(403, 'This rider requested an air-conditioned car.');
    if (ride.excludedDrivers.includes(user.id)) throw new HttpError(403, 'You cancelled this ride earlier');
    ride.status = 'accepted';
    ride.driverId = user.id;
    ride.acceptedAt = nowIso();
  await persistRide(ride);
    onAccepted(ride, user);
    return { ride: rideView(ride, user) };
  });

  route('POST', '/api/rides/:id/arrived', { role: 'driver' }, async ({ user, params }) => {
    const ride = getDriverRide(params.id, user, 'accepted', 'Ride is not in the accepted state');
    ride.status = 'arrived';
    ride.arrivedAt = nowIso();
  await persistRide(ride);
    onArrived(ride);
    return { ride: rideView(ride, user) };
  });

  route('POST', '/api/rides/:id/start', { role: 'driver' }, async ({ user, params, body }) => {
    const ride = getDriverRide(params.id, user, 'arrived', 'Mark yourself as arrived before starting the trip');
    if (ride.fareNegotiation?.status === 'pending' && Date.parse(ride.fareNegotiation.expiresAt) > Date.now()) throw new HttpError(409, 'Wait for the rider to resolve the pending fare negotiation before starting.');
    if (String(body.pin ?? '') !== ride.pin) {
      throw new HttpError(400, 'Incorrect PIN. Ask the rider for their 4-digit PIN.');
    }
    ride.status = 'started';
    ride.startedAt = nowIso();
    await persistRide(ride);
    onStarted(ride);
    return { ride: rideView(ride, user) };
  });

  route('POST', '/api/rides/:id/complete', { role: 'driver' }, async ({ user, params }) => {
    const ride = getDriverRide(params.id, user, 'started', 'The trip has not started yet');
    ride.status = 'completed';
    ride.completedAt = nowIso();
    purgeChatImages(ride.id);
    if (ride.locationShare) { ride.locationShare.active = false; ride.locationShare.stoppedAt = nowIso(); }
    ride.paymentStatus = ride.paymentMethod === 'cash' ? 'due' : ride.paymentMethod === 'wallet' ? 'paid' : 'awaiting_reference';
    if (ride.paymentMethod === 'wallet' && !ride.walletSettled) {
      // Settle the hold against the final fare (it may have been negotiated):
      // refund the difference, or debit the extra; any shortfall stays due.
      ride.walletSettled = true;
      ride.commissionAmount = commissionOf(ride.fare);
      ride.commissionAccrued = true;
      const rider = findUser(ride.riderId);
      const held = ride.walletHeld || 0;
      const diff = ride.fare - held;
      let shortfall = 0;
      if (rider && diff < 0) {
        wallet.addEntry(rider, { type: 'ride_refund', amount: -diff, rideId: ride.id, note: 'Wallet fare difference refunded' });
      } else if (rider && diff > 0) {
        const extra = Math.min(wallet.balanceOf(rider), diff);
        if (extra > 0) wallet.debitWallet(rider, extra, { type: 'ride_payment', rideId: ride.id, note: 'Extra wallet fare after negotiation' });
        shortfall = diff - extra;
      }
      ride.walletShortfall = shortfall;
      ride.paymentStatus = shortfall > 0 ? 'due' : 'paid';
      ride.paymentConfirmedAt = shortfall > 0 ? null : nowIso();
      ride.driverPayoutStatus = 'pending';
      ride.driverPayoutAmount = earningOf(ride.fare);
      if (rider && coreRepository) await coreRepository.saveUser(rider);
    }
    // Cash ride: the driver holds the whole fare, so the platform's 5% is
    // deducted from the driver's prepaid wallet first; only the shortfall
    // becomes commission debt.
    if (ride.paymentMethod === 'cash' && !ride.commissionAccrued) {
      ride.commissionAmount = commissionOf(ride.fare);
      ride.commissionAccrued = true;
      const fromWallet = Math.min(Math.max(wallet.balanceOf(user), 0), ride.commissionAmount);
      if (fromWallet > 0) {
        wallet.debitWallet(user, fromWallet, { type: 'commission_deduction', rideId: ride.id, note: 'Commission deducted from wallet for cash ride' });
      }
      ride.commissionPaidFromWallet = fromWallet;
      user.commissionOwed = owedOf(user) + (ride.commissionAmount - fromWallet);
      // At the limit the driver is taken offline once this trip is over.
      if (commissionBlocked(user)) user.online = false;
      if (coreRepository) await coreRepository.saveUser(user);
    }
    await persistRide(ride);
    onCompleted(ride);
    return { ride: rideView(ride, user), commission: commissionSummary(user), wallet: walletView(user) };
  });

 route('POST', '/api/rides/:id/cash-payment', { role: 'driver' }, async ({ user, params }) => {
    const ride = getDriverRide(params.id, user, 'completed', 'Cash can be confirmed after the ride is completed');
    if (ride.paymentMethod !== 'cash') throw new HttpError(409, 'This ride was not booked with cash');
    ride.paymentStatus = 'paid';
    ride.paymentConfirmedAt = nowIso();
    ride.paymentConfirmedBy = user.id;
if (coreRepository) {
  await coreRepository.saveRide(ride);
}

store.save();
ping(ride.riderId, 'ride_update', ride.id);
    return { ok: true, paymentStatus: ride.paymentStatus };
  });

  // ---------- dispatcher ----------

  async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const send = (status, payload) => {
      const text = JSON.stringify(payload);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(text);
    };

    try {
      const url = new URL(req.url, 'http://localhost');
      const sendHtml = (status, html) => {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(html);
      };
      if (req.method === 'GET' && url.pathname === '/delete-account') {
        const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Delete your PRYDER account</title><style>*{box-sizing:border-box}body{margin:0;padding:24px;font-family:Arial,sans-serif;background:#0d1418;color:#edf5f2}.card{max-width:520px;margin:32px auto;background:#172329;border:1px solid #29413f;border-radius:20px;padding:28px}h1{font-size:26px}p{color:#bdcbc7;line-height:1.55}.brand{color:#55dfb0;font-weight:700;letter-spacing:2px}.field{display:block;margin:18px 0;font-size:14px}input,select{display:block;width:100%;margin-top:8px;padding:13px;border:1px solid #49615d;border-radius:10px;background:#0d171a;color:#fff;font-size:16px}button{width:100%;padding:14px;border:0;border-radius:10px;background:#55dfb0;color:#06251c;font-size:16px;font-weight:700}button:disabled{opacity:.6}small{color:#aabbb5}.status{margin-top:16px;padding:12px;border-radius:10px}.ok{background:#153b30;color:#c9f8e6}.err{background:#492526;color:#ffe0e0}a{color:#66e4bc}</style></head><body><main class="card"><div class="brand">PRYDER</div><h1>Request account deletion</h1><p>Use this page to request deletion of your PRYDER account and associated personal data. Enter the contact details registered to your account so our support team can verify ownership.</p><form id="deleteForm"><label class="field">Account email address<input name="email" type="email" autocomplete="email" required maxlength="254" placeholder="you@example.com"></label><label class="field">Registered phone number<input name="phone" type="tel" autocomplete="tel" required minlength="6" maxlength="40" placeholder="Your PRYDER phone number"></label><label class="field">Account type<select name="role"><option value="unknown">Not sure</option><option value="rider">Rider</option><option value="driver">Driver</option></select></label><p><small>Submitting this form does not immediately delete your account. PRYDER will verify account ownership and then process the request. Some records may be retained where required by law, such as transaction, tax, fraud-prevention or safety records.</small></p><button id="submitButton" type="submit">Submit deletion request</button></form><div id="status" role="status" aria-live="polite"></div><p><small>Questions? Email <a href="mailto:pryderz027@gmail.com">pryderz027@gmail.com</a>.</small></p></main><script>const form=document.getElementById('deleteForm'),button=document.getElementById('submitButton'),statusBox=document.getElementById('status');form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;button.textContent='Submitting…';statusBox.className='status';const data=Object.fromEntries(new FormData(form).entries());try{const response=await fetch('/api/account-deletion-requests',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw new Error(result.error||'Unable to submit your request.');statusBox.className='status ok';statusBox.textContent=result.message+' Reference: '+result.requestId+'.';form.reset();}catch(error){statusBox.className='status err';statusBox.textContent=error.message||'Network error. Please try again.';}finally{button.disabled=false;button.textContent='Submit deletion request';}});</script></body></html>`;
        return sendHtml(200, page);
      }
      if (req.method === 'GET' && url.pathname === '/verify-email') {
        const token = url.searchParams.get('token') || '';
        const tokenHash = emailTokenHash(token);
        const user = db.users.find((u) => u.emailVerificationTokenHash === tokenHash);
        if (!user || !user.emailVerificationExpiresAt || user.emailVerificationExpiresAt < Date.now()) {
          return sendHtml(400, emailLinkHtml('Verification link expired', 'Please register again or contact PRYDER support to update your email.'));
        }
        user.emailVerified = true;
        user.emailVerifiedAt = nowIso();
        delete user.emailVerificationTokenHash;
        delete user.emailVerificationExpiresAt;
        if (coreRepository) await coreRepository.saveUser(user);
        store.save();
        return sendHtml(200, emailLinkHtml('Email verified', 'Your PRYDER email is verified. You can now use it to reset your password.'));
      }
      if (req.method === 'GET' && url.pathname === '/reset-password') {
        const token = url.searchParams.get('token') || '';
        if (!token || token.length > 200) return sendHtml(400, emailLinkHtml('Invalid reset link', 'Request a new password-reset link from the PRYDER app.'));
        const safeToken = token.replace(/[^A-Za-z0-9_-]/g, '');
        return sendHtml(200, `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reset PRYDER password</title></head><body style="font-family:Arial,sans-serif;background:#10131a;color:#f5f5f5;padding:24px"><main style="max-width:440px;margin:auto;background:#1b202b;padding:26px;border-radius:16px"><h2>Create a new password</h2><form id="f"><label>New password<br><input id="p" type="password" minlength="8" required style="width:100%;padding:12px;margin:8px 0 16px"></label><label>Confirm password<br><input id="c" type="password" minlength="8" required style="width:100%;padding:12px;margin:8px 0 16px"></label><button style="padding:12px 20px">Save new password</button></form><p id="m"></p></main><script>const token=${JSON.stringify(safeToken)};document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();const p=document.getElementById('p').value,c=document.getElementById('c').value,m=document.getElementById('m');if(p!==c){m.textContent='Passwords do not match.';return;}try{const r=await fetch('/api/auth/password/email-reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,newPassword:p})});const d=await r.json();m.textContent=r.ok?'Password updated. Return to PRYDER and log in with your mobile number or CNIC.':(d.error||'Unable to reset password.');}catch(_){m.textContent='Network error. Please try again.';}});</script></body></html>`);
      }
      if (req.method === 'GET' && url.pathname === '/admin') {
        const page = fs.readFileSync(path.join(__dirname, '..', 'admin', 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(page);
      }
      const sharePage = /^\/share\/([A-Za-z0-9_-]{30,})$/.exec(url.pathname);
      if (req.method === 'GET' && sharePage) {
        const page = `<!doctype html><html><head><meta name=viewport content="width=device-width,initial-scale=1"><title>PRYDER live ride location</title><link rel=stylesheet href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"><style>body{font-family:Arial,sans-serif;margin:0;background:#101b22;color:#eef6f4}header{padding:18px;background:#173b35}main{padding:18px}#map{height:60vh;border-radius:14px;background:#26343b}.muted{color:#a9bfba}a{color:#54dfb1}</style></head><body><header><b>PRYDER · LIVE RIDE LOCATION</b></header><main><h2>Ride in progress</h2><p class=muted id=state>Loading secure location…</p><div id=map></div><p id=updated class=muted></p><p><a id=external target=_blank rel=noopener>Open location in maps</a></p><p class=muted>Location is shared temporarily by the rider and stops when the ride ends or sharing is turned off.</p></main><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><script>const token=${JSON.stringify(sharePage[1])};const map=L.map('map').setView([24.8607,67.0011],13);L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);let marker;async function refresh(){try{const r=await fetch('/api/public/ride-share/'+token,{cache:'no-store'});const d=await r.json();if(!r.ok||!d.active){if(marker){map.removeLayer(marker);marker=null;}document.getElementById('state').textContent=d.message||'Location sharing has ended.';return;}if(!d.location){document.getElementById('state').textContent=d.message||'Waiting for GPS location…';return;}const p=[d.location.lat,d.location.lng];if(!marker)marker=L.marker(p).addTo(map).bindPopup('Rider location');else marker.setLatLng(p);map.setView(p,16);document.getElementById('state').textContent='Live location is updating';document.getElementById('updated').textContent='Last updated: '+new Date(d.location.updatedAt).toLocaleTimeString();document.getElementById('external').href='https://www.openstreetmap.org/?mlat='+p[0]+'&mlon='+p[1]+'#map=17/'+p[0]+'/'+p[1];}catch(e){document.getElementById('state').textContent='Unable to refresh location. Please try again.';}}refresh();setInterval(refresh,10000);</script></body></html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(page);
      }
      expireStaleRequests().catch((error) => {
        console.error('Ride expiry save failed:', error.message);
      });

      let matched = null;
      let params = {};
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) {
          matched = r;
          params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
          break;
        }
      }
      if (!matched) throw new HttpError(404, 'Not found');

      let user = null;
      if (matched.auth) {
        const header = req.headers.authorization || '';
        const payload = header.startsWith('Bearer ') ? verifyToken(header.slice(7), secret) : null;
        user = payload ? findUser(payload.uid) : null;
        if (!user || (payload.ver ?? 0) !== (user.authVersion || 0)) throw new HttpError(401, 'Please log in again');
        if (matched.role && user.role !== matched.role) {
          throw new HttpError(403, `This action is only for ${matched.role}s`);
        }
      }

      const body = req.method === 'POST' ? await readBody(req) : {};
      const ctx = { user, params, query: Object.fromEntries(url.searchParams), body, status: 200 };
      const result = await matched.handler(ctx);
      if (matched.role === 'admin' && req.method === 'POST' &&
          !url.pathname.startsWith('/api/admin/login') &&
          !url.pathname.startsWith('/api/admin/ai/')) {
        const entry = adminAuditEntry(url.pathname, params, body, user, result);
        if (entry) {
          try {
            await persistAdminAudit(entry);
          } catch (auditError) {
            console.error('Admin activity log write failed:', auditError.message);
            if (result && typeof result === 'object') result.auditLogWarning = true;
          }
        }
      }
      send(ctx.status, result);
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message });
      console.error(err);
      send(500, { error: 'Something went wrong on our side' });
    }
  }

  // Requests must expire even when nobody is calling the API.
  const sweep = setInterval(() => {
    expireStaleRequests().catch((error) => {
      console.error('Ride expiry save failed:', error.message);
    });
  }, opts.sweepMs ?? 15 * 1000);
  sweep.unref();

  /** Call once with the http server so it also serves WebSockets on /ws. */
  handler.attach = (server) => server.on('upgrade', (req, socket) => hub.handleUpgrade(req, socket));
  handler.close = () => {
    clearInterval(sweep);
    hub.closeAll();
  };
  handler.hub = hub;
  handler.push = push;
  handler.supportAI = { enabled: supportAI.enabled, model: supportAI.model };
  handler.supabaseSupportEnabled = !!supportRepository;
  return handler;
}

module.exports = { createApp };
