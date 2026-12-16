'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');

/**
 * Firebase Cloud Messaging (HTTP v1) sender with no dependencies.
 *
 * Turn it on by pointing FCM_SERVICE_ACCOUNT at the service-account JSON file you download from
 * Firebase console > Project settings > Service accounts > Generate new private key
 * (or put the JSON itself in FCM_SERVICE_ACCOUNT_JSON). Without it, push is simply disabled and
 * everything else keeps working.
 *
 * send() resolves to 'ok', 'invalid' (the device token is dead: delete it), 'disabled' or 'error'.
 */

const b64url = (input) => Buffer.from(input).toString('base64url');

function loadServiceAccount() {
  try {
    if (process.env.FCM_SERVICE_ACCOUNT_JSON) return JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON);
    const file = process.env.FCM_SERVICE_ACCOUNT || process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (file) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.warn(`Push notifications disabled: cannot read the service account (${err.message})`);
  }
  return null;
}

const disabled = { enabled: false, async send() { return 'disabled'; } };

function createPush(options = {}) {
  const account = options.serviceAccount === undefined ? loadServiceAccount() : options.serviceAccount;
  if (!account || !account.client_email || !account.private_key || !account.project_id) return disabled;

  const fetchImpl = options.fetch || globalThis.fetch;
  const tokenUri = account.token_uri || 'https://oauth2.googleapis.com/token';
  const sendUrl = `${options.fcmUrl || 'https://fcm.googleapis.com'}/v1/projects/${account.project_id}/messages:send`;
  let cached = null; // { token, expiresAt }

  async function accessToken() {
    if (cached && cached.expiresAt - 60 * 1000 > Date.now()) return cached.token;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(
      JSON.stringify({
        iss: account.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: tokenUri,
        iat: now,
        exp: now + 3600,
      })
    );
    const signature = crypto.createSign('RSA-SHA256').update(`${header}.${claims}`).sign(account.private_key).toString('base64url');
    const res = await fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${header}.${claims}.${signature}`,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const responseText = await res.text().catch(() => '');
      let detail = '';
      try {
        const parsed = JSON.parse(responseText);
        detail = parsed.error_description || parsed.error?.message || parsed.error || '';
      } catch (_) {
        detail = responseText;
      }
      // Never log the JWT assertion, access token, service-account JSON or device token.
      console.warn(`FCM OAuth token request rejected (HTTP ${res.status}): ${String(detail).slice(0, 500)}`);
      throw new Error(`FCM OAuth token request failed (HTTP ${res.status})`);
    }
    const json = await res.json();
    cached = { token: json.access_token, expiresAt: Date.now() + (json.expires_in || 3600) * 1000 };
    return cached.token;
  }

  async function send(deviceToken, { title, body, data = {} }) {
    try {
      const token = await accessToken();
      const res = await fetchImpl(sendUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            notification: { title, body },
            // FCM data values must all be strings.
            data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])),
            android: {
              priority: 'HIGH',
              notification: {
                // These ids must match the channels the app creates in mobile/lib/push.dart (the sound comes from the channel).
                channel_id: data.type === 'ride_call' ? 'pryder_private_calls' : data.type === 'driver_approaching' ? 'pryder_approach_v2' : 'pryder_ride_alerts_v2',
                sound: data.type === 'driver_approaching' ? 'pryder_driver_approaching' : data.type === 'ride_call' ? 'default' : 'pryder_ride_alert',
                priority: 'PRIORITY_MAX',
                visibility: 'PUBLIC',
                tag: data.type === 'new_request' && data.rideId ? `pryder-ride-${data.rideId}` : undefined,
              },
            },
            // iOS uses the bundled custom sound for the rider approach alert; other alerts use default.
            apns: { headers: { 'apns-priority': '10' }, payload: { aps: { sound: data.type === 'driver_approaching' ? 'pryder_driver_approaching.wav' : 'default' } } },
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return 'ok';
      const text = await res.text().catch(() => '');
      if (res.status === 404 || /UNREGISTERED/.test(text)) return 'invalid';
      if (res.status === 400 && /registration token|INVALID_ARGUMENT/i.test(text) && /token/i.test(text)) return 'invalid';
      if (res.status === 401) cached = null; // force a fresh access token next time
      let diagnostic = { status: res.status, message: '', reasons: [], fieldViolations: [] };
      try {
        const parsed = JSON.parse(text);
        const apiError = parsed.error || {};
        diagnostic.message = String(apiError.message || '').slice(0, 500);
        diagnostic.reasons = (apiError.details || [])
          .filter((item) => item && item['@type'] && item['@type'].includes('FcmError'))
          .map((item) => item.errorCode)
          .filter(Boolean);
        diagnostic.fieldViolations = (apiError.details || [])
          .filter((item) => item && item['@type'] && item['@type'].includes('BadRequest'))
          .flatMap((item) => item.fieldViolations || [])
          .slice(0, 10)
          .map((item) => ({ field: item.field, description: String(item.description || '').slice(0, 250) }));
      } catch (_) {
        diagnostic.message = String(text || 'No response body').slice(0, 500);
      }
      // Deliberately omit the request body and device token from logs.
      console.warn(`FCM send rejected: ${JSON.stringify({ ...diagnostic, messageType: data.type || 'unspecified' })}`);
      return 'error';
    } catch (err) {
      console.warn(`push failed (${err.message})`);
      return 'error';
    }
  }

  return { enabled: true, send };
}

module.exports = { createPush };
