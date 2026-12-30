'use strict';

// Starter landmarks so the app works without a maps API key.
// Coordinates are approximate.
const LOCAL = require('./places-local.json').places; // Kohat + Peshawar small areas (OpenStreetMap, ODbL)
const PLACES = [
  // Karachi
  { id: 'khi-saddar',   city: 'Karachi',   name: 'Saddar',                   lat: 24.8546, lng: 67.0207 },
  { id: 'khi-clifton',  city: 'Karachi',   name: 'Clifton (Do Talwar)',      lat: 24.8138, lng: 67.0300 },
  { id: 'khi-gulshan',  city: 'Karachi',   name: 'Gulshan-e-Iqbal',          lat: 24.9215, lng: 67.0920 },
  { id: 'khi-dha5',     city: 'Karachi',   name: 'DHA Phase 5',              lat: 24.8030, lng: 67.0540 },
  { id: 'khi-airport',  city: 'Karachi',   name: 'Jinnah International Airport', lat: 24.9065, lng: 67.1608 },
  // Lahore
  { id: 'lhe-liberty',  city: 'Lahore',    name: 'Liberty Market',           lat: 31.5104, lng: 74.3430 },
  { id: 'lhe-gulberg',  city: 'Lahore',    name: 'Gulberg III',              lat: 31.5100, lng: 74.3500 },
  { id: 'lhe-model',    city: 'Lahore',    name: 'Model Town',               lat: 31.4833, lng: 74.3167 },
  { id: 'lhe-johar',    city: 'Lahore',    name: 'Johar Town',               lat: 31.4697, lng: 74.2728 },
  { id: 'lhe-fort',     city: 'Lahore',    name: 'Lahore Fort',              lat: 31.5889, lng: 74.3149 },
  { id: 'lhe-airport',  city: 'Lahore',    name: 'Allama Iqbal Airport',     lat: 31.5216, lng: 74.4036 },
  // Islamabad / Rawalpindi
  { id: 'isb-f7',       city: 'Islamabad', name: 'F-7 Markaz',               lat: 33.7215, lng: 73.0560 },
  { id: 'isb-blue',     city: 'Islamabad', name: 'Blue Area',                lat: 33.7100, lng: 73.0600 },
  { id: 'isb-faisal',   city: 'Islamabad', name: 'Faisal Mosque',            lat: 33.7295, lng: 73.0372 },
  { id: 'isb-g11',      city: 'Islamabad', name: 'G-11 Markaz',              lat: 33.6683, lng: 72.9900 },
  { id: 'isb-centaurus',city: 'Islamabad', name: 'Centaurus Mall',           lat: 33.7077, lng: 73.0500 },
  { id: 'isb-airport',  city: 'Islamabad', name: 'Islamabad International Airport', lat: 33.5500, lng: 72.8250 },
];


// ---- built-in Kohat / Peshawar small-area search ----
// Mapbox/Nominatim miss many small localities (e.g. Miyakhel, Kohat), so geo
// search returns these first and merges provider results after them.

const normalize = (s) =>
  String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function scorePlace(place, query, tokens) {
  const names = [place.name, ...(place.aliases || [])].map(normalize);
  let best = 0;
  for (const name of names) {
    if (name === query) best = Math.max(best, 100);
    else if (name.startsWith(query)) best = Math.max(best, 90);
    else if (name.split(' ').some((w) => w.startsWith(query))) best = Math.max(best, 80);
    else if (name.includes(` ${query}`)) best = Math.max(best, 70); // word boundary: 'saddar' must not match Charsadda
    else if (name.replace(/ /g, '').startsWith(query.replace(/ /g, ''))) best = Math.max(best, 65); // 'miankhel' -> 'Mian Khel'
    else if (tokens.length > 1 && tokens.every((t) => name.split(' ').some((w) => w.startsWith(t)))) best = Math.max(best, 60);
    else if (name.includes(query)) best = Math.max(best, 55); // partial anywhere: 'versity' -> University Road
    else if (tokens.every((t) => name.includes(t))) best = Math.max(best, 50);
  }
  return best;
}

/** Built-in matches for a query, best first. Handles "kohat miyakhel" style queries. */
function searchLocalPlaces(q, near, limit = 6) {
  let query = normalize(q);
  if (query.length < 2) return [];
  let cityBoost = null;
  for (const city of ['kohat', 'peshawar']) {
    if (query === city) { cityBoost = city; query = ''; break; }
    if (query.startsWith(`${city} `) || query.endsWith(` ${city}`)) {
      cityBoost = city;
      query = query.replace(city, '').trim();
      break;
    }
  }
  const tokens0 = query ? query.split(' ') : [];
  if (!query && !cityBoost) return [];
  const tokens = tokens0;
  const scored = [];
  for (const place of LOCAL) {
    let score = query ? scorePlace(place, query, tokens) : 40;
    if (!score) continue;
    // Areas/gates/sectors beat POIs on partial matches; exact name (100) always wins.
    if (score < 100) {
      const areaTypes = ['city','town','suburb','neighbourhood','quarter','borough','village','hamlet','locality','gate','sector','phase','road','street','residential','landmark'];
      score += areaTypes.includes(place.type) ? 8 : -8;
    }
    if (cityBoost) score += normalize(place.city) === cityBoost ? 15 : -25;
    if (near) {
      const km = Math.hypot((place.lat - near.lat) * 111, (place.lng - near.lng) * 96);
      score -= Math.min(20, km / 5); // gentle proximity bias, exact name still wins
    }
    scored.push({ place, score });
  }
  scored.sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name));
  const results = scored.slice(0, limit).map(({ place }) => ({
    name: place.name,
    address: `${place.name}, ${place.city}, Khyber Pakhtunkhwa, Pakistan${place.approx ? ' (approx. area)' : ''}`,
    lat: place.lat,
    lng: place.lng,
  }));
  // Typing just the city name must return the city itself first.
  if (!query && cityBoost) {
    const city = cityBoost === 'kohat'
      ? { name: 'Kohat', address: 'Kohat, Khyber Pakhtunkhwa, Pakistan', lat: 33.5869, lng: 71.4429 }
      : { name: 'Peshawar', address: 'Peshawar, Khyber Pakhtunkhwa, Pakistan', lat: 34.0151, lng: 71.5249 };
    return [city, ...results.filter((r) => r.name !== city.name)].slice(0, limit);
  }
  return results;
}

/** Nearest built-in place within maxKm, or null. For reverse-geocode fallback. */
function nearestLocalPlace(lat, lng, maxKm = 1.5) {
  let best = null;
  let bestKm = Infinity;
  for (const place of LOCAL) {
    const km = Math.hypot((place.lat - lat) * 111, (place.lng - lng) * 96);
    if (km < bestKm) { bestKm = km; best = place; }
  }
  if (!best || bestKm > maxKm) return null;
  return { name: best.name, address: `${best.name}, ${best.city}, Khyber Pakhtunkhwa, Pakistan`, lat, lng };
}

module.exports = { PLACES, LOCAL_PLACES: LOCAL, searchLocalPlaces, nearestLocalPlace, normalizePlaceName: normalize };


