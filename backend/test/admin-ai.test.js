'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAdminAI } = require('../src/admin-ai');

const emptySnapshot = { counts: {}, finance: {}, operationalFlags: [] };

test('admin AI reports disabled safely when Cloudflare credentials are missing', async () => {
  const ai = createAdminAI({ apiToken: '', accountId: '' });
  const result = await ai.generate(emptySnapshot);
  assert.equal(result.enabled, false);
  assert.match(result.summary, /CLOUDFLARE_ACCOUNT_ID/);
});

test('admin AI sends aggregate-only metrics to Cloudflare and validates the response', async () => {
  let requestUrl;
  let requestHeaders;
  let requestBody;
  const ai = createAdminAI({
    apiToken: 'test-token',
    accountId: 'test-account',
    fetch: async (url, init) => {
      requestUrl = url;
      requestHeaders = init.headers;
      requestBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({
            summary: 'Two payments need review.',
            priorities: [
              { severity: 'high', title: 'Review pending payments', detail: 'Two records are awaiting review.' },
              { severity: 'danger', title: 'Invalid severity', detail: 'This will be normalized.' },
            ],
            recommendations: ['Check merchant records before confirming payment.'],
          }) } }],
        }),
      };
    },
  });
  const result = await ai.generate({
    generatedAt: '2026-12-11T00:00:00Z',
    counts: { pendingPayments: 2 },
    finance: { collected: 100 },
    operationalFlags: ['pending review'],
    users: [{ name: 'Must not be sent' }],
    paymentReferences: ['private-reference'],
  });
  assert.equal(requestUrl, 'https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1/chat/completions');
  assert.equal(requestHeaders.Authorization, 'Bearer test-token');
  assert.equal(requestBody.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(requestBody.messages[0].role, 'system');
  const sentMetrics = requestBody.messages[1].content;
  assert.match(sentMetrics, /pendingPayments/);
  assert.doesNotMatch(sentMetrics, /Must not be sent|private-reference/);
  assert.equal(result.enabled, true);
  assert.equal(result.provider, 'Cloudflare Workers AI');
  assert.equal(result.priorities.length, 2);
  assert.equal(result.priorities[1].severity, 'normal');
  assert.equal(result.recommendations.length, 1);
});

test('admin AI explains Cloudflare quota and credential errors', async () => {
  const quotaAI = createAdminAI({ apiToken: 'test-token', accountId: 'test-account', fetch: async () => ({ ok: false, status: 429 }) });
  await assert.rejects(() => quotaAI.generate(emptySnapshot), /free daily allowance.*429/i);

  const authAI = createAdminAI({ apiToken: 'test-token', accountId: 'test-account', fetch: async () => ({ ok: false, status: 401 }) });
  await assert.rejects(() => authAI.generate(emptySnapshot), /access denied.*401/i);

  const permissionAI = createAdminAI({ apiToken: 'test-token', accountId: 'test-account', fetch: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(() => permissionAI.generate(emptySnapshot), /access denied.*403/i);
});

test('admin AI rejects an empty or malformed Cloudflare response instead of fabricating a briefing', async () => {
  const emptyAI = createAdminAI({ apiToken: 'test-token', accountId: 'test-account', fetch: async () => ({ ok: true, json: async () => ({ choices: [] }) }) });
  await assert.rejects(() => emptyAI.generate(emptySnapshot), /no usable text/i);

  const malformedAI = createAdminAI({ apiToken: 'test-token', accountId: 'test-account', fetch: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }) });
  await assert.rejects(() => malformedAI.generate(emptySnapshot), /invalid JSON/i);
});
