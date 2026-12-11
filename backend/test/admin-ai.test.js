'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminAI } = require('../src/admin-ai');

test('admin AI reports disabled safely when no Gemini API key is configured', async () => {
  const ai = createAdminAI({ apiKey: '' });
  const result = await ai.generate({ counts: {}, finance: {}, operationalFlags: [] });
  assert.equal(result.enabled, false);
  assert.match(result.summary, /GEMINI_API_KEY/);
});

test('admin AI sends aggregate-only metrics to Gemini and validates the response shape', async () => {
  let requestUrl;
  let requestHeaders;
  let requestBody;
  const ai = createAdminAI({ apiKey: 'test-key', fetch: async (url, init) => {
    requestUrl = url;
    requestHeaders = init.headers;
    requestBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          summary: 'Two payments need review.',
          priorities: [
            { severity: 'high', title: 'Review pending payments', detail: 'Two records are awaiting review.' },
            { severity: 'danger', title: 'bad', detail: 'bad' },
          ],
          recommendations: ['Check merchant records before confirming payment.'],
        }) }] } }],
      }),
    };
  } });
  const result = await ai.generate({
    generatedAt: '2026-12-11T00:00:00Z',
    counts: { pendingPayments: 2 },
    finance: { collected: 100 },
    operationalFlags: ['pending review'],
    users: [{ name: 'Must not be sent' }],
    paymentReferences: ['private-reference'],
  });
  assert.match(requestUrl, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(requestHeaders['x-goog-api-key'], 'test-key');
  assert.equal(requestBody.generationConfig.responseMimeType, 'application/json');
  assert.equal(requestBody.contents[0].parts[0].text.includes('pendingPayments'), true);
  assert.equal(requestBody.contents[0].parts[0].text.includes('Must not be sent'), false);
  assert.equal(requestBody.contents[0].parts[0].text.includes('private-reference'), false);
  assert.equal(result.enabled, true);
  assert.equal(result.provider, 'Google Gemini');
  assert.equal(result.priorities.length, 2);
  assert.equal(result.priorities[1].severity, 'normal');
  assert.equal(result.recommendations.length, 1);
});

test('admin AI explains Gemini quota and access errors without inventing a report', async () => {
  const quotaAI = createAdminAI({ apiKey: 'test-key', fetch: async () => ({ ok: false, status: 429 }) });
  await assert.rejects(() => quotaAI.generate({ counts: {}, finance: {}, operationalFlags: [] }), /quota or rate limit.*429/i);

  const accessAI = createAdminAI({ apiKey: 'test-key', fetch: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(() => accessAI.generate({ counts: {}, finance: {}, operationalFlags: [] }), /access denied.*403/i);
});

test('admin AI rejects an empty Gemini candidate instead of returning a fabricated briefing', async () => {
  const ai = createAdminAI({ apiKey: 'test-key', fetch: async () => ({ ok: true, json: async () => ({ candidates: [] }) }) });
  await assert.rejects(() => ai.generate({ counts: {}, finance: {}, operationalFlags: [] }), /no usable text/i);
});
