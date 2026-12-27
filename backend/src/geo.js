'use strict';
const cfg = require('./config');
const { PLACES, searchLocalPlaces, nearestLocalPlace, normalizePlaceName } = require('./places');
const { haversineKm, ROAD_FACTOR } = require('./fare');

/**
 * Map services behind one small interface: search(q, near), reverse(lat, lng),
 * route(a, b, { vehicleType }).
 *
 * Routing always asks the provider for alternative road routes and picks the
 * SHORTEST by distance (providers return their fastest route first, which is
 * often a longer highway detour). Fare distance/duration come from that chosen
 * route, and overview=full keeps the drawn line on the actual roads.
 *
 * Provider order:
 *  1. Mapbox (Geocoding v6 + Directions v5) when MAPBOX_TOKEN is set in the backend environment.
 *     The token is read from the environment only and is never logged.
 *  2. OpenStreetMap's public Nominatim (search / reverse) and OSRM demo server (routes) when
 *     MAPBOX_TOKEN is unset, or if a Mapbox call fails. Both are free and need no API key, but
 *     their usage policies forbid heavy traffic.
 *  3. Offline landmarks / straight-line routes if every service is down.
 *
 * Mapbox temporary-geocoding results are not cached (Mapbox terms: temporary results may be
 * shown to the user but not stored); routes keep the existing short in-memory cache.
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
    congestion: 'unknown',
  };
}

/** Shortest route by distance; ties go to the faster one. Null if none usable. */
function shortestRoute(routes) {
  const usable = (routes || []).filter(
    (r) => r && Number.isFinite(r.distance) && r.distance > 0 &&
      r.geometry && Array.isArray(r.geometry.coordinates) && r.geometry.coordinates.length >= 2
  );
  if (!usable.length) return null;
  return usable.reduce((best, r) =>
    r.distance < best.distance ||
    (r.distance === best.distance && (r.duration ?? Infinity) < (best.duration ?? Infinity))
      ? r
      : best
  );
}

function congestionLevel(r) {
  const values = (r.legs || []).flatMap((l) => l.annotation?.congestion || []);
  if (!values.length) return 'unknown';
  const rank = { unknown: 0, low: 1, moderate: 2, heavy: 3, severe: 4 };
  const worst = values.reduce((a, v) => (rank[v] > rank[a] ? v : a), 'unknown');
  // Only colour the route when a meaningful share is congested.
  const bad = values.filter((v) => rank[v] >= 3).length / values.length;
  const mid = values.filter((v) => rank[v] === 2).length / values.length;
  if (bad >= 0.15) return worst;
  if (mid >= 0.25) return 'moderate';
  return values.some((v) => v === 'low') ? 'low' : 'unknown';
}

function roadRoute(r) {
  return {
    congestion: congestionLevel(r),
    distanceKm: round1(r.distance / 1000),
    durationMin: Math.max(1, Math.round((r.duration || 0) / 60)),
    points: decimate(
      r.geometry.coordinates.map(([lng, lat]) => [roundCoord(lat), roundCoord(lng)]),
      cfg.ROUTE_MAX_POINTS
    ),
    approximate: false,
  };
}

/**
 * Mapbox has no motorcycle/rickshaw profile: its cycling profile is for
 * bicycles (footpaths, wrong restrictions), so every Pryder vehicle uses the
 * driving profile. Bikes and rickshaws are not allowed on Pakistani motorways,
 * so for them Mapbox is told to exclude motorways; cars may use them.
 * The public OSRM demo server only serves the driving profile and does not
 * support exclude, so the fallback keeps alternatives + shortest only.
 */
function routingOptions(options = {}) {
  const vehicleType = ['bike', 'rickshaw', 'car'].includes(options.vehicleType) ? options.vehicleType : 'car';
  return { vehicleType, excludeMotorway: vehicleType !== 'car' };
}

const pinned = (lat, lng) => ({
  name: 'Pinned location',
  address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
  lat,
  lng,
});

/** Built-in places first, then provider results, deduped by name + proximity. */
function mergePlaces(local, provider, limit = 8) {
  const out = [...local];
  for (const r of provider || []) {
    const dup = out.some(
      (o) => normalizePlaceName(o.name) === normalizePlaceName(r.name) &&
        Math.hypot((o.lat - r.lat) * 111, (o.lng - r.lng) * 96) < 1
    );
    if (!dup) out.push(r);
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** Works with no internet: searches the starter landmarks, draws straight-line routes. */
const offlineGeo = {
  async search(q, near) {
    const local = searchLocalPlaces(q, near);
    const needle = q.toLowerCase();
    const starter = PLACES.filter((p) => p.name.toLowerCase().includes(needle) || p.city.toLowerCase().includes(needle))
      .map((p) => ({ name: p.name, address: `${p.name}, ${p.city}`, lat: p.lat, lng: p.lng }));
    return mergePlaces(local, starter);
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
    return nearestLocalPlace(lat, lng) || pinned(lat, lng);
  },
  async route(a, b, _options) {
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
  const mapboxToken = options.mapboxToken ?? process.env.MAPBOX_TOKEN ?? '';
  const mapbox = (options.mapboxUrl || process.env.MAPBOX_URL || 'https://api.mapbox.com').replace(/\/$/, '');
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

  // ---- Mapbox (only used when MAPBOX_TOKEN is set) ----

  function mapboxPlace(feature) {
    const props = feature.properties || {};
    const coords = props.coordinates || {};
    const geometry = (feature.geometry && feature.geometry.coordinates) || [];
    const lng = Number(coords.longitude ?? geometry[0]);
    const lat = Number(coords.latitude ?? geometry[1]);
    const address = String(props.full_address || props.place_formatted || props.name || '');
    return {
      name: String(props.name || address.split(',')[0] || 'Pinned location').trim(),
      address,
      lat,
      lng,
    };
  }

  async function mapboxSearch(q, near) {
    const params = new URLSearchParams({
      q,
      country: 'pk',
      limit: '6',
      language: 'en',
      access_token: mapboxToken,
    });
    if (near) params.set('proximity', `${near.lng},${near.lat}`); // bias, not a limit
    const data = await fetchJson(`${mapbox}/search/geocode/v6/forward?${params}`);
    return (data.features || []).map(mapboxPlace).filter(inArea);
  }

  async function mapboxReverse(lat, lng) {
    const params = new URLSearchParams({
      longitude: String(lng),
      latitude: String(lat),
      limit: '1',
      language: 'en',
      access_token: mapboxToken,
    });
    const data = await fetchJson(`${mapbox}/search/geocode/v6/reverse?${params}`);
    const feature = data.features && data.features[0];
    if (!feature) return pinned(lat, lng);
    return { ...mapboxPlace(feature), lat, lng }; // keep the exact pin position
  }

  async function mapboxRoute(a, b, routing) {
    const params = new URLSearchParams({
      alternatives: 'true', // provider returns fastest first; we choose shortest below
      geometries: 'geojson',
      overview: 'full', // accurate road line, decimated to ROUTE_MAX_POINTS after
      annotations: 'congestion', // traffic colour for the route line
      access_token: mapboxToken,
    });
    if (routing.excludeMotorway) params.set('exclude', 'motorway');
    const data = await fetchJson(
      `${mapbox}/directions/v5/mapbox/driving-traffic/${a.lng},${a.lat};${b.lng},${b.lat}?${params}`
    );
    const r = data.code === 'Ok' ? shortestRoute(data.routes) : null;
    if (!r) throw new Error(`no route (${data.code})`);
    return roadRoute(r);
  }

  return {
    async search(q, near) {
      const local = searchLocalPlaces(q, near); // Kohat/Peshawar small areas providers miss
      const key = `s|${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ''}`;
      const cached = cache.get(key);
      if (cached) return mergePlaces(local, cached);
      if (mapboxToken) {
        try {
          return mergePlaces(local, await mapboxSearch(q, near)); // not cached: Mapbox temporary-geocoding terms
        } catch (err) {
          console.warn(`mapbox search failed (${err.message}); falling back to Nominatim`);
        }
      }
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
        return mergePlaces(local, results);
      } catch (err) {
        console.warn(`geo search failed (${err.message}); using offline places`);
        return offlineGeo.search(q, near);
      }
    },

    async reverse(lat, lng) {
      const key = `r|${lat.toFixed(4)}|${lng.toFixed(4)}`;
      const cached = cache.get(key);
      if (cached) return { ...cached, lat, lng };
      if (mapboxToken) {
        try {
          return await mapboxReverse(lat, lng); // not cached: Mapbox temporary-geocoding terms
        } catch (err) {
          console.warn(`mapbox reverse failed (${err.message}); falling back to Nominatim`);
        }
      }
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

    async route(a, b, options) {
      const routing = routingOptions(options);
      const key = `d|${routing.vehicleType}|${a.lat.toFixed(4)},${a.lng.toFixed(4)}|${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
      const cached = cache.get(key);
      if (cached) return cached;
      if (mapboxToken) {
        try {
          const result = await mapboxRoute(a, b, routing);
          cache.set(key, result);
          return result;
        } catch (err) {
          console.warn(`mapbox routing failed (${err.message}); falling back to OSRM`);
        }
      }
      try {
        const url = `${osrm}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?alternatives=true&overview=full&geometries=geojson`;
        const data = await fetchJson(url);
        const r = data.code === 'Ok' ? shortestRoute(data.routes) : null;
        if (!r) throw new Error(`no route (${data.code})`);
        const result = roadRoute(r);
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
