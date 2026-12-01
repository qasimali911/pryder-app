'use strict';

// One-time migration: copy locally stored driver KYC images into the private
// Supabase Storage bucket and update app_users.data metadata.
// Run from backend/ while private-documents/ from the original project exists.
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = process.env.SUPABASE_KYC_BUCKET || 'pryder-driver-kyc';
if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in backend/.env');

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const docsDir = path.join(__dirname, '..', 'private-documents');

async function main() {
  if (!fs.existsSync(docsDir)) throw new Error(`Local KYC folder not found: ${docsDir}`);
  const { data: users, error } = await supabase.from('app_users').select('id,data');
  if (error) throw error;
  let migrated = 0;
  let missing = 0;
  for (const row of users || []) {
    const user = row.data || {};
    if (user.role !== 'driver' || !user.documents) continue;
    let changed = false;
    for (const [kind, meta] of Object.entries(user.documents)) {
      if (!meta || meta.storagePath) continue;
      const filename = path.basename(String(meta.file || ''));
      if (!filename) continue;
      const localPath = path.join(docsDir, filename);
      if (!fs.existsSync(localPath)) { missing++; continue; }
      const storagePath = `${user.id}/${filename}`;
      const bytes = fs.readFileSync(localPath);
      const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, bytes, {
        contentType: meta.mimeType || 'application/octet-stream',
        upsert: true,
      });
      if (uploadError) throw new Error(`Upload failed for driver ${user.id}, ${kind}: ${uploadError.message}`);
      user.documents[kind] = { ...meta, file: storagePath, storagePath };
      changed = true;
      migrated++;
    }
    if (changed) {
      const { error: updateError } = await supabase.from('app_users').update({ data: user }).eq('id', row.id);
      if (updateError) throw new Error(`Could not update driver ${user.id}: ${updateError.message}`);
    }
  }
  console.log(`KYC migration finished. Files uploaded: ${migrated}. Local files missing: ${missing}.`);
  if (missing) console.warn('Some previously referenced local documents were not found. Ask those drivers to upload the documents again.');
}

main().catch((error) => { console.error(error.message || error); process.exitCode = 1; });
