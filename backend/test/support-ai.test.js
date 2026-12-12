'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupportAI } = require('../src/support-ai');

const chatWith = (text) => ({ messages: [{ senderRole: 'rider', senderName: 'Rider', text }] });
const cloudflareReply = (content) => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content } }] }),
});
const makeAI = (fetch) => createSupportAI({
  apiToken: 'test-token',
  accountId: 'test-account',
  fetch,
});

test('AI escalates safety concerns as urgent without calling the model', async () => {
  let called = false;
  const ai = makeAI(async () => { called = true; throw new Error('must not call'); });
  const result = await ai.reply(chatWith('The driver is threatening me'));
  assert.equal(result.escalated, true);
  assert.equal(result.priority, 'urgent');
  assert.equal(called, false);
});

test('AI escalates personal payment disputes for human review', async () => {
  const ai = makeAI(async () => { throw new Error('must not call'); });
  const result = await ai.reply(chatWith('I was charged twice, please refund me'));
  assert.equal(result.escalated, true);
  assert.equal(result.priority, 'high');
});

test('AI safely escalates when Cloudflare credentials are missing', async () => {
  const ai = createSupportAI({ apiToken: '', accountId: '' });
  const result = await ai.reply(chatWith('What services do you offer?'));
  assert.equal(result.escalated, true);
  assert.match(result.summary, /not configured/i);
});

test('AI returns a validated informational response from Cloudflare JSON', async () => {
  const ai = makeAI(async (_url, init) => {
    assert.match(init.headers.Authorization, /^Bearer test-token$/);
    return cloudflareReply(JSON.stringify({
      reply: 'We offer rides and delivery.',
      escalate: false,
      priority: 'normal',
      summary: 'General service question',
    }));
  });
  const result = await ai.reply(chatWith('What services do you offer?'));
  assert.equal(result.escalated, false);
  assert.equal(result.reply, 'We offer rides and delivery.');
});

test('AI accepts a plain-text Cloudflare answer instead of escalating on JSON parse failure', async () => {
  const ai = makeAI(async () => cloudflareReply('PRYDER AI Support: You can book a ride from the home screen.'));
  const result = await ai.reply(chatWith('How do I book a ride?'));
  assert.equal(result.escalated, false);
  assert.equal(result.reply, 'You can book a ride from the home screen.');
});

test('AI recovers JSON wrapped in a short model preamble', async () => {
  const ai = makeAI(async () => cloudflareReply('PRYDER AI response: {"reply":"Open the app and choose Ride.","escalate":false}'));
  const result = await ai.reply(chatWith('How do I request a ride?'));
  assert.equal(result.escalated, false);
  assert.equal(result.reply, 'Open the app and choose Ride.');
});

test('AI escalates when Cloudflare is unavailable', async () => {
  const ai = makeAI(async () => ({ ok: false, status: 429 }));
  const result = await ai.reply(chatWith('What services do you offer?'));
  assert.equal(result.escalated, true);
  assert.match(result.summary, /unavailable/i);
});
