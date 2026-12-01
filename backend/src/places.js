'use strict';

// Starter landmarks so the app works without a maps API key.
// Coordinates are approximate. Replace this with Google Places / Mapbox search later.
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

module.exports = { PLACES };
