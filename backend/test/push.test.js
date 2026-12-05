'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createPush } = require('../src/push');

test('FCM new-ride push uses the high-priority PRYDER sound channel', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const requests = [];
  const serviceAccount = {
    project_id: 'pryder-test',
    client_email: 'fcm-test@pryder-test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  const push = createPush({
    serviceAccount,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return { ok: true, json: async () => ({ access_token: 'test-access-token', expires_in: 3600 }) };
      }
      return { ok: true, json: async () => ({ name: 'projects/pryder-test/messages/123' }) };
    },
  });

  assert.equal(push.enabled, true);
  assert.equal(await push.send('test-device-token', {
    title: 'New bike ride request',
    body: 'Pickup to destination. You earn PKR 250.',
    data: { type: 'new_request', rideId: 'ride-123' },
  }), 'ok');

  const message = JSON.parse(requests[1].options.body).message;
  assert.equal(message.android.priority, 'HIGH');
  assert.equal(message.android.notification.channel_id, 'pryder_ride_requests');
  assert.equal(message.android.notification.sound, 'pryder_ride_alert');
  assert.equal(message.android.notification.priority, 'PRIORITY_MAX');
  assert.equal(message.android.notification.tag, 'pryder-ride-ride-123');
  assert.equal(message.data.type, 'new_request');
});


test('FCM driver-approaching push uses a separate rider sound channel', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const requests = [];
  const serviceAccount = {
    project_id: 'pryder-test',
    client_email: 'fcm-test@pryder-test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  const push = createPush({
    serviceAccount,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (String(url).includes('oauth2.googleapis.com/token')) return { ok: true, json: async () => ({ access_token: 'test-access-token', expires_in: 3600 }) };
      return { ok: true, json: async () => ({ name: 'projects/pryder-test/messages/456' }) };
    },
  });
  assert.equal(await push.send('rider-device-token', {
    title: 'Your driver is approaching',
    body: 'Your driver is less than 500 metres from pickup.',
    data: { type: 'driver_approaching', rideId: 'ride-456' },
  }), 'ok');
  const message = JSON.parse(requests[1].options.body).message;
  assert.equal(message.android.notification.channel_id, 'pryder_driver_approaching');
  assert.equal(message.android.notification.sound, 'pryder_driver_approaching');
  assert.equal(message.apns.payload.aps.sound, 'pryder_driver_approaching.wav');
});
