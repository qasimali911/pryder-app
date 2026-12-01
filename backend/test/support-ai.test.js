'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupportAI } = require('../src/support-ai');

const chatWith = (text) => ({ messages: [{ senderRole: 'rider', senderName: 'Rider', text }] });

test('AI escalates safety concerns as urgent without calling the model', async () => {
  let called = false;
  const ai = createSupportAI({ apiKey: 'test', fetch: async () => { called = true; throw new Error('must not call'); } });
  const result = await ai.reply(chatWith('The driver is threatening me'));
  assert.equal(result.escalated, true);
  assert.equal(result.priority, 'urgent');
  assert.equal(called, false);
});

test('AI escalates payment disputes for human review', async () => {
  const ai = createSupportAI({ apiKey: 'test', fetch: async () => { throw new Error('must not call'); } });
  const result = await ai.reply(chatWith('I was charged twice, please refund me'));
  assert.equal(result.escalated, true);
  assert.equal(result.priority, 'high');
});

test('AI safely escalates when API key is missing', async () => {
  const ai = createSupportAI({ apiKey: '' });
  const result = await ai.reply(chatWith('What services do you offer?'));
  assert.equal(result.escalated, true);
  assert.match(result.summary, /not configured/i);
});

test('AI returns a validated informational response from the model', async () => {
  const ai = createSupportAI({ apiKey: 'test', fetch: async (_url, init) => {
    assert.match(init.headers.Authorization, /^Bearer test$/);
    return { ok: true, json: async () => ({ output: [{ content: [{ type: 'output_text', text: JSON.stringify({ reply: 'We offer rides and delivery.', escalate: false, priority: 'normal', summary: 'General service question' }) }] }] }) };
  } });
  const result = await ai.reply(chatWith('What services do you offer?'));
  assert.equal(result.escalated, false);
  assert.equal(result.reply, 'We offer rides and delivery.');
});
