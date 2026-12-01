'use strict';

/** Server-only Supabase REST repository for support conversations. Uses the service-role key;
 * never expose this module or key to the mobile app/browser. */
function createSupabaseSupportRepository(options = {}) {
  const url = (options.url || process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = options.key || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key) return null;
  const fetchImpl = options.fetch || globalThis.fetch;
  const endpoint = `${url}/rest/v1/support_conversations`;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  async function request(path = '', init = {}) {
    const response = await fetchImpl(`${endpoint}${path}`, { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
  const details = await response.text();
  throw new Error(`Supabase support storage failed (HTTP ${response.status}): ${details}`);
}
    if (response.status === 204) return null;
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  return {
    enabled: true,
    async loadAll() {
      const rows = await request('?select=data&order=updated_at.desc');
      return (rows || []).map((row) => row.data).filter((chat) => chat && chat.id);
    },
    async save(chat) {
      await request('?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id: chat.id, user_id: chat.userId, updated_at: chat.updatedAt, data: chat }) });
    },
  };
}
module.exports = { createSupabaseSupportRepository };
