'use strict';

require('dotenv').config();

const http = require('node:http');
const cfg = require('./src/config');
const { Store } = require('./src/store');
const { createApp } = require('./src/app');
const { createSupabaseSupportRepository } = require('./src/supabase-support');
const { createSupabaseCoreRepository } = require('./src/supabase-core');

async function start() {
  const store = new Store(cfg.DATA_FILE);

  const coreRepository = createSupabaseCoreRepository();
  const supportRepository = createSupabaseSupportRepository();

  try {
    // Load users, rides and SOS alerts before starting the API.
    const remoteData = await coreRepository.loadAll();

    store.data.users = remoteData.users;
    store.data.rides = remoteData.rides;
    store.data.sosAlerts = remoteData.sosAlerts;

    console.log(
      `Supabase core storage: connected (${remoteData.users.length} users, ${remoteData.rides.length} rides, ${remoteData.sosAlerts.length} SOS alerts)`
    );

    // Keep the existing support-chat integration.
    if (supportRepository) {
      const localChats = store.data.supportChats || [];
      const remoteChats = await supportRepository.loadAll();
      const byId = new Map(remoteChats.map(chat => [chat.id, chat]));

      for (const chat of localChats) {
        if (!byId.has(chat.id)) {
          await supportRepository.save(chat);
          byId.set(chat.id, chat);
        }
      }

      store.data.supportChats = [...byId.values()];

      console.log(
        `Supabase support storage: connected (${store.data.supportChats.length} conversations)`
      );
    } else {
      console.log('Supabase support storage: off');
    }
  } catch (error) {
    console.error(`Supabase startup failed: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const app = createApp(store, {
    supportRepository,
    coreRepository,
  });

  const server = http.createServer(app);
  app.attach(server);

  server.listen(cfg.PORT, '0.0.0.0', () => {
    console.log(`Ride API listening on http://localhost:${cfg.PORT}`);
    console.log('Primary database: Supabase PostgreSQL');
    console.log(`PRYDER AI support: ${app.supportAI.enabled ? 'on' : 'off'}`);
    console.log(`Push notifications: ${app.push.enabled ? 'on' : 'off'}`);
  });
}

start().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
