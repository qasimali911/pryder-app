'use strict';
const cfg = require('./config');
const { HttpError } = require('./errors');

const bad = (message) => new HttpError(400, message);

/** Accepts 03001234567, +92 300 1234567, 923001234567 and returns 03001234567. */
function normalizePhone(input) {
  if (typeof input !== 'string') throw bad('Phone number is required');
  let p = input.replace(/[\s\-()]/g, '');
  if (p.startsWith('+92')) p = `0${p.slice(3)}`;
  else if (p.startsWith('0092')) p = `0${p.slice(4)}`;
  else if (p.startsWith('92') && p.length === 12) p = `0${p.slice(2)}`;
  if (!/^03\d{9}$/.test(p)) throw bad('Enter a valid Pakistani mobile number, e.g. 0300 1234567');
  return p;
}

function cleanString(value, field, min, max) {
  if (typeof value !== 'string') throw bad(`${field} is required`);
  const s = value.trim().replace(/\s+/g, ' ');
  if (s.length < min || s.length > max) throw bad(`${field} must be ${min}-${max} characters`);
  return s;
}

/** Pakistan CNIC: accept 13 digits, optionally formatted as 5-7-1. Store digits only. */
function cnic(value) {
  if (typeof value !== 'string') throw bad('CNIC number is required');
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{13}$/.test(digits)) throw bad('Enter a valid 13-digit CNIC number.');
  return digits;
}

function password(value) {
  if (typeof value !== 'string' || value.length < 6 || value.length > 100) {
    throw bad('Password must be at least 6 characters');
  }
  return value;
}

function latLng(obj, field) {
  const lat = Number(obj?.lat);
  const lng = Number(obj?.lng);
  const A = cfg.SERVICE_AREA;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw bad(`${field} needs lat and lng`);
  if (lat < A.minLat || lat > A.maxLat || lng < A.minLng || lng > A.maxLng) {
    throw bad(`${field} is outside the service area (Pakistan)`);
  }
  return { lat, lng };
}

function place(obj, field) {
  if (!obj || typeof obj !== 'object') throw bad(`${field} is required`);
  const { lat, lng } = latLng(obj, field);
  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 100)
      : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  return { name, lat, lng };
}

module.exports = { normalizePhone, cleanString, cnic, password, latLng, place };
