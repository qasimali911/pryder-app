
'use strict';

const supabase = require('../supabase');

function createSupabaseCoreRepository() {
  async function check(result) {
    if (result.error) {
      throw new Error(`Supabase database error: ${result.error.message}`);
    }
    return result.data || [];
  }

  const KYC_BUCKET = process.env.SUPABASE_KYC_BUCKET || 'pryder-driver-kyc';

  return {
    async uploadDriverDocument(storagePath, bytes, mimeType) {
      const { error } = await supabase.storage.from(KYC_BUCKET).upload(storagePath, bytes, {
        contentType: mimeType,
        upsert: true,
      });
      if (error) throw new Error(`Supabase KYC upload failed: ${error.message}`);
      return storagePath;
    },

    async downloadDriverDocument(storagePath) {
      const { data, error } = await supabase.storage.from(KYC_BUCKET).download(storagePath);
      if (error) throw new Error(`Supabase KYC download failed: ${error.message}`);
      return Buffer.from(await data.arrayBuffer());
    },

    async deleteDriverDocument(storagePath) {
      const { error } = await supabase.storage.from(KYC_BUCKET).remove([storagePath]);
      if (error) throw new Error(`Supabase KYC delete failed: ${error.message}`);
    },

    async createAccountDeletionRequest(request) {
      await check(await supabase.from('account_deletion_requests').insert({
        id: request.id,
        account_email: request.email,
        phone: request.phone,
        account_role: request.role,
        status: request.status,
        created_at: request.createdAt,
      }));
    },

    async saveUser(user) {
      const row = {
        id: user.id,
        data: user,
        created_at: user.createdAt || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      await check(
        await supabase
          .from('app_users')
          .upsert(row, { onConflict: 'id' })
      );
    },

    async savePasswordRecoveryEvent(event) {
      await check(await supabase.from('password_recovery_events').insert({
        id: event.id,
        user_id: event.userId,
        event_type: event.eventType,
        created_at: event.createdAt,
      }));
    },

    async saveRide(ride) {
      const now = new Date().toISOString();

      const row = {
        id: ride.id,
        rider_id: ride.riderId,
        driver_id: ride.driverId || null,
        status: ride.status,
        data: ride,
        created_at: ride.createdAt || now,
        updated_at: now,
      };

      await check(
        await supabase
          .from('rides')
          .upsert(row, { onConflict: 'id' })
      );
    },

    async saveSosAlert(alert) {
      const row = {
        id: alert.id,
        user_id: alert.userId,
        ride_id: alert.rideId || null,
        status: alert.status,
        data: alert,
        created_at: alert.createdAt || new Date().toISOString(),
      };

      await check(
        await supabase
          .from('sos_alerts')
          .upsert(row, { onConflict: 'id' })
      );
    },

    async saveAdminAuditLog(entry) {
      const row = {
        id: entry.id,
        admin_id: entry.adminId,
        admin_username: entry.adminUsername,
        action: entry.action,
        target_type: entry.targetType,
        target_id: entry.targetId || null,
        summary: entry.summary,
        reason: entry.reason || null,
        metadata: entry.metadata || {},
        created_at: entry.createdAt,
      };
      await check(await supabase.from('admin_audit_logs').insert(row));
    },

    async listAdminAuditLogs(limit = 100, before = null) {
      let query = supabase
        .from('admin_audit_logs')
        .select('id,admin_id,admin_username,action,target_type,target_id,summary,reason,metadata,created_at')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (before) query = query.lt('created_at', before);
      const rows = await check(await query);
      return rows.map(row => ({
        id: row.id,
        adminId: row.admin_id,
        adminUsername: row.admin_username,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        summary: row.summary,
        reason: row.reason,
        metadata: row.metadata || {},
        createdAt: row.created_at,
      }));
    },

    async loadAll() {
      const [users, rides, sosAlerts] = await Promise.all([
        supabase.from('app_users').select('id,data'),
        supabase.from('rides').select('id,data'),
        supabase.from('sos_alerts').select('id,data'),
      ]);

      return {
        users: await check(users).then(rows => rows.map(row => row.data)),
        rides: await check(rides).then(rows => rows.map(row => row.data)),
        sosAlerts: await check(sosAlerts).then(rows => rows.map(row => row.data)),
      };
    },

    async saveAll(db) {
      const users = db.users.map(user => ({
        id: user.id,
        data: user,
        created_at: user.createdAt || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }));

      const rides = db.rides.map(ride => ({
        id: ride.id,
        rider_id: ride.riderId,
        driver_id: ride.driverId || null,
        status: ride.status,
        data: ride,
        created_at: ride.createdAt || new Date().toISOString(),
        updated_at: ride.updatedAt || ride.createdAt || new Date().toISOString(),
      }));

      const sosAlerts = db.sosAlerts.map(alert => ({
        id: alert.id,
        user_id: alert.userId,
        ride_id: alert.rideId || null,
        status: alert.status,
        data: alert,
        created_at: alert.createdAt || new Date().toISOString(),
      }));

      if (users.length) {
        await check(await supabase.from('app_users').upsert(users, { onConflict: 'id' }));
      }

      if (rides.length) {
        await check(await supabase.from('rides').upsert(rides, { onConflict: 'id' }));
      }

      if (sosAlerts.length) {
        await check(await supabase.from('sos_alerts').upsert(sosAlerts, { onConflict: 'id' }));
      }
    },
  };
}

module.exports = { createSupabaseCoreRepository };
