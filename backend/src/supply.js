'use strict';
// Driver supply by zone + anti-cancel helpers.
//
// Zones are operational approximations, NOT official boundaries: each zone is
// a centre point taken from the built-in places dataset (places-local.json,
// OpenStreetMap) with a radius. A location belongs to the nearest zone centre
// within that zone's radius; anything further away is "outside zones" (null).
// No fare, surge or commission logic lives here — pricing is unchanged.
const { haversineKm } = require('./fare');

const ZONES = [
  { id: 'peshawar-saddar-cantt', city: 'Peshawar', name: 'Peshawar Saddar / Cantt', lat: 33.9975, lng: 71.5400, radiusKm: 5 },
  { id: 'peshawar-hayatabad', city: 'Peshawar', name: 'Hayatabad', lat: 33.9771, lng: 71.4338, radiusKm: 6 },
  { id: 'peshawar-university-town', city: 'Peshawar', name: 'University Town', lat: 33.9941, lng: 71.4967, radiusKm: 4 },
  { id: 'peshawar-ring-road', city: 'Peshawar', name: 'Ring Road / East Peshawar', lat: 33.9906, lng: 71.5953, radiusKm: 7 },
  { id: 'kohat-kda', city: 'Kohat', name: 'Kohat KDA', lat: 33.6050, lng: 71.4650, radiusKm: 4 },
  { id: 'kohat-city-cantt', city: 'Kohat', name: 'Kohat City / Cantt', lat: 33.5967, lng: 71.4400, radiusKm: 5 },
  { id: 'kohat-lachi', city: 'Kohat', name: 'Lachi', lat: 33.3823, lng: 71.3382, radiusKm: 12 },
  { id: 'kohat-gumbat', city: 'Kohat', name: 'Gumbat', lat: 33.4964, lng: 71.6748, radiusKm: 12 },
];

function validPoint(p) {
  return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
}

/** Nearest zone for a point, or null when outside every zone radius. */
function zoneFor(point) {
  if (!validPoint(point)) return null;
  let best = null;
  for (const zone of ZONES) {
    const distanceKm = haversineKm(point, zone);
    if (distanceKm <= zone.radiusKm && (!best || distanceKm < best.distanceKm)) {
      best = { ...zone, distanceKm: Math.round(distanceKm * 10) / 10 };
    }
  }
  return best;
}

// ---- anti-cancel ----
// A strike is recorded only for a *late* driver cancel: after the grace
// window since accept, and not after waiting at pickup long enough that the
// rider is a no-show. No money is ever charged for a strike; the penalty is
// matching priority (new requests reach the driver later / rank lower) and,
// after repeated strikes, a temporary cooldown offline.

function recentStrikes(driver, nowMs, windowMs) {
  return (driver.cancelStrikes || []).filter((s) => nowMs - Date.parse(s.at) < windowMs);
}

function cooldownUntilMs(driver) {
  const t = driver.cancelCooldownUntil ? Date.parse(driver.cancelCooldownUntil) : NaN;
  return Number.isFinite(t) ? t : 0;
}
const inCooldown = (driver, nowMs) => cooldownUntilMs(driver) > nowMs;

/**
 * Decide whether this driver cancel earns a strike.
 * Returns { strike, reason } where reason explains the decision.
 */
function assessDriverCancel(ride, nowMs, { graceMs, arrivedWaitExemptMs }) {
  const acceptedAt = ride.acceptedAt ? Date.parse(ride.acceptedAt) : NaN;
  if (ride.status === 'arrived' && ride.arrivedAt && nowMs - Date.parse(ride.arrivedAt) >= arrivedWaitExemptMs) {
    return { strike: false, reason: 'rider_no_show_wait' };
  }
  if (Number.isFinite(acceptedAt) && nowMs - acceptedAt <= graceMs) {
    return { strike: false, reason: 'within_grace' };
  }
  return { strike: true, reason: ride.status === 'arrived' ? 'late_cancel_after_arrival' : 'late_cancel' };
}

/** Seconds a struck driver waits before a brand-new request becomes visible. */
function priorityDelaySeconds(strikeCount) {
  return Math.min(90, Math.max(0, strikeCount) * 30);
}

/** Effective matching distance: real distance plus a per-strike penalty. */
function effectiveDistanceKm(distanceKm, strikeCount) {
  if (!Number.isFinite(distanceKm)) return 1e9;
  return distanceKm + Math.min(3, Math.max(0, strikeCount)) * 2;
}

module.exports = {
  ZONES, zoneFor, recentStrikes, cooldownUntilMs, inCooldown,
  assessDriverCancel, priorityDelaySeconds, effectiveDistanceKm,
};
