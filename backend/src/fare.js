'use strict';

// Fares are in PKR. These are starting values: tune them per city after you see real trips.
const RATES = {
  bike:     { label: 'Bike',     seats: 1, base: 40,  perKm: 20, perMin: 1,   min: 80,  speedKmh: 25 },
  rickshaw: { label: 'Rickshaw', seats: 3, base: 60,  perKm: 28, perMin: 1.5, min: 120, speedKmh: 20 },
  car:      { label: 'Car',      seats: 4, base: 100, perKm: 40, perMin: 3,   min: 200, speedKmh: 22 },
};

// Straight-line distance understates real road distance in cities.
const ROAD_FACTOR = 1.3;

const toRad = (deg) => (deg * Math.PI) / 180;
const round1 = (n) => Math.round(n * 10) / 10;

function haversineKm(a, b) {
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Road routing times are for cars. Bikes slip through traffic, rickshaws are slower.
const DURATION_FACTOR = { bike: 0.9, rickshaw: 1.3, car: 1.0 };

/**
 * Fare and duration for every vehicle type.
 * Pass `route` ({ distanceKm, durationMin }) from the routing service for real road numbers;
 * without it the distance is a straight-line estimate.
 */
function quote(pickup, dropoff, route) {
  const distanceKm = round1(route ? route.distanceKm : haversineKm(pickup, dropoff) * ROAD_FACTOR);
  const options = {};
  for (const [type, r] of Object.entries(RATES)) {
    const minutes = route ? route.durationMin * DURATION_FACTOR[type] : (distanceKm / r.speedKmh) * 60;
    const durationMin = Math.max(3, Math.round(minutes));
    const raw = r.base + r.perKm * distanceKm + r.perMin * durationMin;
    options[type] = {
      fare: Math.max(r.min, Math.round(raw / 10) * 10),
      durationMin,
    };
  }
  return { distanceKm, options };
}

module.exports = { RATES, quote, haversineKm, round1, ROAD_FACTOR };
