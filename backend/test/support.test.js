'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { createOfflineGeo } = require('../src/geo');
let server, base, adminToken, riderToken, driverToken, riderId, chatId;
async function api(method, path, body, token) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  return { status: res.status, body: await res.json() };
}
test.before(async () => {
  server = http.createServer(createApp(new Store(':memory:'), { geo: createOfflineGeo(), adminUsername: 'opsadmin', adminPassword: 'a-very-long-test-password' }));
  await new Promise(resolve => server.listen(0, resolve)); base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await api('POST','/api/admin/login',{username:'opsadmin',password:'a-very-long-test-password'})).body.token;
  const rider = await api('POST','/api/auth/register',{role:'rider',cnicNumber:'4210112345673',name:'Support Rider',phone:'03009990001',email:'support-rider@example.com',password:'secret123',gender:'female'}); riderToken=rider.body.token; riderId=rider.body.user.id;
  const driver = await api('POST','/api/auth/register',{role:'driver',cnicNumber:'4210112345674',name:'Support Driver',phone:'03009990002',email:'support-driver@example.com',password:'secret123',gender:'male',vehicleType:'bike',vehicleNumber:'KHI-999',licenseNumber:'LIC99999'}); driverToken=driver.body.token;
});
test.after(() => server.close());
test('support chat is private, admin can reply, and rider can continue the thread', async () => {
  assert.equal((await api('GET','/api/support/chats')).status,401);
  assert.equal((await api('GET','/api/admin/support/chats',undefined,riderToken)).status,403);
  const created=await api('POST','/api/support/chats',{subject:'Payment problem',category:'payment',message:'My payment is not showing.'},riderToken);
  assert.equal(created.status,200); chatId=created.body.chat.id; assert.equal(created.body.chat.messages.length,1);
  assert.equal((await api('GET','/api/support/chats',undefined,driverToken)).body.chats.length,0);
  assert.equal((await api('GET','/api/support/chats/'+chatId,undefined,driverToken)).status,404);
  const inbox=await api('GET','/api/admin/support/chats',undefined,adminToken); assert.equal(inbox.status,200); assert.equal(inbox.body.chats.length,1); assert.equal(inbox.body.chats[0].userId,riderId);
  const reply=await api('POST',`/api/admin/support/chats/${chatId}/messages`,{message:'We are checking this for you.'},adminToken); assert.equal(reply.status,200); assert.equal(reply.body.chat.messages.length,2); assert.equal(reply.body.chat.status,'answered');
  const thread=await api('GET','/api/support/chats/'+chatId,undefined,riderToken); assert.equal(thread.body.chat.messages[1].senderRole,'admin');
  const follow=await api('POST',`/api/support/chats/${chatId}/messages`,{message:'Thank you.'},riderToken); assert.equal(follow.status,200); assert.equal(follow.body.chat.messages.length,3); assert.equal(follow.body.chat.status,'open');
  assert.equal((await api('POST',`/api/admin/support/chats/${chatId}/close`,{},adminToken)).body.chat.status,'closed');
  assert.equal((await api('POST',`/api/support/chats/${chatId}/messages`,{message:'One more thing'},riderToken)).status,409);
});
