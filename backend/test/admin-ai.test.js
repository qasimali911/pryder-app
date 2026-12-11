'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminAI } = require('../src/admin-ai');

test('admin AI reports disabled safely when no API key is configured', async () => {
  const ai = createAdminAI({ apiKey: '' });
  const result = await ai.generate({ counts: {}, finance: {}, operationalFlags: [] });
  assert.equal(result.enabled, false);
  assert.match(result.summary, /not configured/i);
});

test('admin AI sends aggregate-only metrics and validates the response shape', async () => {
  let requestBody;
  const ai = createAdminAI({ apiKey: 'test-key', fetch: async (_url, init) => {
    requestBody = JSON.parse(init.body);
    return { ok: true, json: async () => ({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({
      summary: 'Two payments need review.',
      priorities: [{ severity: 'high', title: 'Review pending payments', detail: 'Two records are awaiting review.' }, { severity: 'danger', title: 'bad', detail: 'bad' }],
      recommendations: ['Check merchant records before confirming payment.'],
    }) }] }] }) };
  } });
  const result = await ai.generate({ generatedAt: '2026-12-11T00:00:00Z', counts: { pendingPayments: 2 }, finance: { collected: 100 }, operationalFlags: ['pending review'] });
  assert.equal(requestBody.input[1].content.includes('pendingPayments'), true);
  assert.equal(requestBody.input[1].content.includes('customerName'), false);
  assert.equal(result.enabled, true);
  assert.equal(result.priorities.length, 2);
  assert.equal(result.priorities[1].severity, 'normal');
  assert.equal(result.recommendations.length, 1);
});

test('admin AI surfaces provider errors without inventing a report', async () => {
  const ai = createAdminAI({ apiKey: 'test-key', fetch: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(() => ai.generate({ counts: {}, finance: {}, operationalFlags: [] }), /HTTP 503/);
});
