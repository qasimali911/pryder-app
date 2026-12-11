# PRYDER backend deployment (Supabase + Render)

## Important architecture note
The Supabase URL is the database/API gateway, **not** the PRYDER ride API. The Flutter web and Android apps call the Node.js API in `backend/` for login, rides, trusted contacts, support, SOS, admin and WebSockets. Deploy that Node.js service as a Render **Web Service**, then build the web app and APK with its HTTPS URL as `API_URL`.

## Supabase status checked for this project
- Project ref: `awezqyvtxvymopsencqb` (`pryder-production`)
- Project state at check: `ACTIVE_HEALTHY`
- Existing public tables include `app_users`, `rides`, `sos_alerts`, `support_conversations`, `driver_locations`, `driver_verification_documents`, `payments`, and `push_device_tokens`.
- `app_users` currently contains one row. No user passwords or keys are included in this document.
- Existing migration history includes the support, normalized integration, user identity uniqueness and private KYC storage migrations.

## Deploy on Render
1. Push this project folder to a private GitHub repository (do not commit `.env`, `data.json`, `private-documents/`, Firebase service-account JSON, or any secret keys).
2. In Render choose **New → Web Service**, connect that repository, and set:
   - Root Directory: `backend`
   - Runtime: Node
   - Build Command: `npm ci`
   - Start Command: `npm start`
   - Health Check Path: `/api/health`
3. Add environment variables in Render (never in Flutter or the web bundle):
   - `NODE_ENV` = `production`
   - `AUTH_SECRET` = generate a unique random secret
   - `ADMIN_USERNAME` = choose your admin username
   - `ADMIN_PASSWORD` = choose a unique password of at least 12 characters
   - `SUPABASE_URL` = `https://awezqyvtxvymopsencqb.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = obtain the project's server-side service-role key from Supabase Dashboard → Project Settings → API Keys. Keep it only in Render. If Supabase gives you a new `sb_secret_...` key, the current code expects the legacy `service_role` key format unless `backend/supabase.js` is updated to use the new secret key; use the service-role key compatible with this code for now.
   - `SUPABASE_KYC_BUCKET` = `pryder-driver-kyc`
   - `OPENAI_API_KEY` = optional; leave unset if not using AI support.
4. Deploy. Wait for the service to become Live. Open `https://pryder-api-sg.onrender.com/api/health`; it must return JSON containing `ok: true`.
5. Check Render logs for `Supabase core storage: connected` and `Ride API listening`. If it exits with `Supabase startup failed`, use the exact error in the Render logs to diagnose the database/key/table problem.

## Build the clients against the deployed API
Use the exact HTTPS URL from the Render service, not the Supabase URL:

```powershell
cd mobile
flutter build apk --release --dart-define=API_URL=https://pryder-api-sg.onrender.com
flutter build web --release --dart-define=API_URL=https://pryder-api-sg.onrender.com
```

The APK is at `mobile/build/app/outputs/flutter-apk/app-release.apk`; the web build is in `mobile/build/web`.

The app now refuses to make a release build silently use localhost if `API_URL` was omitted. Debug builds retain localhost defaults for local development. HTTP requests allow up to 90 seconds to accommodate a cold start on a free hosting instance; an always-on backend is recommended for a ride-hailing production service.

## Security and operations
- Never put `SUPABASE_SERVICE_ROLE_KEY` (or any Supabase secret/service-role key) in the APK, browser, GitHub, screenshots, or chat. It bypasses RLS and belongs only in the backend environment.
- The 5% platform commission is unchanged.
- Existing database rows are preserved; this guide does not drop or recreate tables.
- Free Render instances can sleep when idle and cold starts can delay requests. A paid always-on instance is recommended before launch.
