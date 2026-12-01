'use strict';
const cfg = require('./config');
const { PLACES } = require('./places');
const { haversineKm, ROAD_FACTOR } = require('./fare');

/**
 * Map services behind one small interface: search(q, near), reverse(lat, lng), route(a, b).
 *
 * Default provider: OpenStreetMap's public Nominatim (search / reverse) and OSRM demo server (routes).
 * Both are free and need no API key, but their usage policies forbid heavy traffic.
 * Fine for development and a small pilot. Before real launch, point NOMINATIM_URL / OSRM_URL at a paid
 * or self-hosted service (LocationIQ, Geoapify, MapTiler, Stadia, your own server...).
 *
 * Every lookup falls back to an offline answer if the service is down, so booking never breaks.
 */

const round1 = (n) => Math.round(n * 10) / 10;
const roundCoord = (n) => Math.round(n * 1e5) / 1e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decimate(points, max) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(points[Math.round(i * step)]);
  return out;
}

function straightRoute(a, b) {
  const distanceKm = round1(haversineKm(a, b) * ROAD_FACTOR);
  return {
    distanceKm,
    durationMin: Math.max(1, Math.round((distanceKm / 25) * 60)),
    points: [
      [a.lat, a.lng],
      [b.lat, b.lng],
    ],
    approximate: true,
  };
}

const pinned = (lat, lng) => ({
  name: 'Pinned location',
  address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
  lat,
  lng,
});

/** Works with no internet: searches the starter landmarks, draws straight-line routes. */
const offlineGeo = {
  async search(q) {
    const needle = q.toLowerCase();
    return PLACES.filter((p) => p.name.toLowerCase().includes(needle) || p.city.toLowerCase().includes(needle))
      .slice(0, 6)
      .map((p) => ({ name: p.name, address: `${p.name}, ${p.city}`, lat: p.lat, lng: p.lng }));
  },
  async reverse(lat, lng) {
    let best = null;
    let bestKm = Infinity;
    for (const p of PLACES) {
      const km = haversineKm({ lat, lng }, p);
      if (km < bestKm) {
        bestKm = km;
        best = p;
      }
    }
    if (best && bestKm <= 2) return { name: best.name, address: `${best.name}, ${best.city}`, lat, lng };
    return pinned(lat, lng);
  },
  async route(a, b) {
    return straightRoute(a, b);
  },
};

class TtlCache {
  constructor(max, ttlMs) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key, value) {
    this.map.set(key, { value, expires: Date.now() + this.ttlMs });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

function createGeo(options = {}) {
  if (process.env.GEO_PROVIDER === 'offline') return offlineGeo;

  const fetchImpl = options.fetch || globalThis.fetch;
  const nominatim = (options.nominatimUrl || process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
  const osrm = (options.osrmUrl || process.env.OSRM_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
  // Nominatim's policy requires a User-Agent that identifies your app. Put your contact email in it.
  const userAgent = options.userAgent || process.env.GEO_USER_AGENT || 'RideApp/1.0 (set GEO_USER_AGENT with your contact email)';
  const minGapMs = options.minGapMs ?? 1100; // Nominatim allows at most 1 request per second
  const timeoutMs = options.timeoutMs ?? 6000;
  const cache = new TtlCache(500, 10 * 60 * 1000);

  async function fetchJson(url) {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': userAgent, 'Accept-Language': 'en', Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // Runs Nominatim calls one at a time, at least minGapMs apart.
  let chain = Promise.resolve();
  let lastCall = 0;
  let waiting = 0;
  function throttled(fn) {
    if (waiting >= 15) return Promise.reject(new Error('geocoder queue is full'));
    waiting += 1;
    const run = chain.then(async () => {
      try {
        const wait = lastCall + minGapMs - Date.now();
        if (wait > 0) await sleep(wait);
        lastCall = Date.now();
        return await fn();
      } finally {
        waiting -= 1;
      }
    });
    chain = run.catch(() => {});
    return run;
  }

  const inArea = (p) => {
    const A = cfg.SERVICE_AREA;
    return Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= A.minLat && p.lat <= A.maxLat && p.lng >= A.minLng && p.lng <= A.maxLng;
  };

  return {
    async search(q, near) {
      const key = `s|${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ''}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const params = new URLSearchParams({ q, format: 'jsonv2', limit: '6', countrycodes: 'pk' });
      if (near) {
        // A bias, not a limit: results near the rider are ranked first.
        params.set('viewbox', [near.lng - 0.5, near.lat + 0.5, near.lng + 0.5, near.lat - 0.5].join(','));
      }
      try {
        const data = await throttled(() => fetchJson(`${nominatim}/search?${params}`));
        const results = data
          .map((r) => ({
            name: (r.name && String(r.name)) || String(r.display_name).split(',')[0].trim(),
            address: String(r.display_name),
            lat: Number(r.lat),
            lng: Number(r.lon),
          }))
          .filter(inArea);
        cache.set(key, results);
        return results;
      } catch (err) {
        console.warn(`geo search failed (${err.message}); using offline places`);
        return offlineGeo.search(q);
      }
    },

    async reverse(lat, lng) {
      const key = `r|${lat.toFixed(4)}|${lng.toFixed(4)}`;
      const cached = cache.get(key);
      if (cached) return { ...cached, lat, lng };
      try {
        const params = new URLSearchParams({ format: 'jsonv2', zoom: '18', lat: String(lat), lon: String(lng) });
        const data = await throttled(() => fetchJson(`${nominatim}/reverse?${params}`));
        if (data.error || !data.display_name) return pinned(lat, lng);
        const a = data.address || {};
        const street = [a.road || a.pedestrian || a.footway, a.neighbourhood || a.suburb || a.quarter].filter(Boolean).join(', ');
        const place = {
          name: (data.name && String(data.name)) || street || String(data.display_name).split(',')[0].trim(),
          address: String(data.display_name),
          lat,
          lng,
        };
        cache.set(key, place);
        return place;
      } catch (err) {
        console.warn(`geo reverse failed (${err.message})`);
        return offlineGeo.reverse(lat, lng);
      }
    },

    async route(a, b) {
      const key = `d|${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
      const cached = cache.get(key);
      if (cached) return cached;
      try {
        const url = `${osrm}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=simplified&geometries=geojson`;
        const data = await fetchJson(url);
        const r = data.routes && data.routes[0];
        if (data.code !== 'Ok' || !r) throw new Error(`no route (${data.code})`);
        const points = decimate(
          r.geometry.coordinates.map(([lng, lat]) => [roundCoord(lat), roundCoord(lng)]),
          cfg.ROUTE_MAX_POINTS
        );
        const result = {
          distanceKm: round1(r.distance / 1000),
          durationMin: Math.max(1, Math.round(r.duration / 60)),
          points,
          approximate: false,
        };
        cache.set(key, result);
        return result;
      } catch (err) {
        console.warn(`routing failed (${err.message}); using straight-line estimate`);
        return straightRoute(a, b);
      }
    },
  };
}

module.exports = { createGeo, createOfflineGeo: () => offlineGeo };
