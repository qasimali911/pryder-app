# Ride: ride booking for Pakistan

A ride-booking app with two sides:

- **Riders** sign up, search any address or drop a pin on the map, see free drivers nearby, choose bike / rickshaw / car, see the road route and fare, request, watch the driver arrive in real time, get a trip PIN, pay cash, rate.
- **Drivers** choose one of three signup options (**bike**, **rickshaw** or **car**), go online with GPS, see only requests for their vehicle type on a map, accept, navigate, collect cash and see their earnings.

```
backend/   Node.js API (no dependencies, JSON-file storage)   -> automated tests
mobile/    Flutter app (Android, iOS, and Chrome for testing)  -> not compiled by me, see "Testing"
```

## Run it

**1. Backend** (Node 20+)

```bash
cd backend
npm test        # 33 automated tests
npm start       # http://localhost:3000
```

**2. Mobile app** (Flutter SDK)

```bash
cd mobile
flutter pub get
flutter run -d chrome --web-port 5000        # quickest way to try it
```

For Android / iOS, run `./setup.sh` once (Git Bash on Windows). This also generates the PRYDER Android and iOS launcher icons from `mobile/assets/pryder_app_icon.png` using `flutter_launcher_icons`. If you already generated the Android/iOS folders, run `cd mobile`, `flutter pub get`, then `dart run flutter_launcher_icons` before building the APK. It creates `android/` + `ios/` and adds the permissions the app needs: internet, **GPS location**, and plain HTTP to your dev server. If you already ran `flutter create` yourself, add these by hand:

- `android/app/src/main/AndroidManifest.xml`: inside `<manifest>` add `INTERNET`, `ACCESS_FINE_LOCATION` and `ACCESS_COARSE_LOCATION` permissions, and `android:usesCleartextTraffic="true"` on `<application>`.
- `ios/Runner/Info.plist`: add `NSLocationWhenInUseUsageDescription` (and `NSAllowsLocalNetworking` under `NSAppTransportSecurity`).

The app finds the backend by itself: `localhost:3000` in Chrome and the iOS simulator, `10.0.2.2:3000` on the Android emulator. For a real phone use `--dart-define=API_URL=http://<your computer's LAN IP>:3000`.

## Profiles, photos, gender and female-driver matching

Both rider and driver registration forms require a gender selection (male or female) and a valid 13-digit Pakistan CNIC number (dashes are optional). CNIC values are stored with the account and are not included in public driver cards or ordinary profile responses. CNIC numbers must be unique across rider and driver accounts. Driver document submission must use the same CNIC supplied at registration.  After signing in, tap the person icon in the top bar to open **My profile**, edit the name and gender, and upload a profile photo from the phone gallery. Photos are resized/compressed in the app and validated by the backend before being saved with the account. Driver profiles also show their vehicle, verification status and rating.

The admin dashboard's Drivers and Users tables show the account gender and whether a profile photo has been uploaded. Any rider can choose **Female drivers only** when requesting a ride. The backend filters the request queue and independently checks the driver's gender again when accepting, so male drivers cannot see or accept a female-only request. If no eligible female driver is available, the request remains unassigned; the rider can wait or cancel and choose any driver; the app does not silently substitute a male driver. Gender is self-declared at present, not identity-verified; admins should review it as part of driver onboarding.

## Rider–driver fare negotiation

After a driver accepts a ride, the driver can propose a higher fare from the active ride screen. The rider sees the offer in their own app and can accept, reject, or send a counter-offer. The driver can then accept, reject, or counter the rider's offer. The fare stored on the ride changes only after the other participant accepts; until then the original base fare remains payable. Both apps refresh through the existing realtime ride updates, and push notifications are sent when configured.

Offers expire after 2 minutes, are limited to 3× the original base fare, and allow at most six negotiation rounds. A ride cannot start while an offer is still awaiting a response. The final accepted fare is used for payment, ride history and earnings, and the platform commission remains 5%. The negotiation data is stored inside the existing ride record in Supabase; no new Supabase table or migration is required.

## Maps and GPS

| Feature | How |
|---|---|
| Map tiles | OpenStreetMap through `flutter_map` (no API key) |
| Address search | Backend proxies OpenStreetMap Nominatim, Pakistan only, results near the rider ranked first |
| Drop a pin | Move the map under a fixed pin, the backend turns it into a street name |
| Current location | `geolocator` (Android, iOS and the browser) |
| Road routes + distance | Backend asks OSRM, the fare uses the real road distance and time |
| Drivers near you | Rider's map shows free drivers within 5 km, anonymous (no name, phone or id) |
| Live tracking | Driver sends GPS every few seconds while online, the rider sees the vehicle move with an ETA, only during an active ride |
| Navigation | Driver taps "Navigate" to open Google Maps (two-wheeler mode for bikes) |

If a map service is down, the backend falls back to the built-in landmark list and straight-line routes, so booking keeps working.

**Important before launch.** OpenStreetMap's public servers (tiles, Nominatim, OSRM demo) are free but their usage policies don't allow a commercial app with real traffic. Use them for development and a small pilot. For launch, switch to a paid or self-hosted provider:
- Native Mapbox SDK map (Android/iOS): with `--dart-define=MAPBOX_PUBLIC_TOKEN=pk.YOUR_TOKEN` the ride/driver maps use `mapbox_maps_flutter` (smooth vector map, Streets light / Dark night following auto theme, animated traffic-coloured route, driver arrow, demand/waiting zones, ETA badge). Web and no-token builds keep the flutter_map fallback below. Requires Flutter 3.44.2+ / Dart 3.12+ (mapbox_maps_flutter 3.36+; older 2.x fails on AGP 9 with `Could not find method kotlin()`). Native setup: Android minSdk 24 already set; iOS deployment target 15.0 already set in Podfile — on iOS the 3.x plugin ships via Swift Package Manager only (no CocoaPods), so build on a Mac with Flutter 3.44.2+ where SPM is on by default. Mapbox bills mobile SDK by monthly active users (25k free) separate from tile/search/route quotas.
- Tiles (fallback): build with `--dart-define=MAPBOX_PUBLIC_TOKEN=pk.YOUR_PUBLIC_TOKEN` to use Mapbox tiles matching the app theme (Streets light by day, Dark at night; the app auto-switches theme by local time, 06:00–18:59 light, with an Auto/Light/Dark override in Profile) through the existing flutter_map layer; attribution switches to © Mapbox © OpenStreetMap automatically. Without the token the app falls back to OpenStreetMap tiles. Use a public (pk.…) token, ideally restricted in the Mapbox dashboard — never a secret (sk.…) token, and never commit it.
- Search, reverse lookup and routing: set `MAPBOX_TOKEN` in the backend environment (Render) to switch to Mapbox Geocoding + Directions; no app update needed. If the token is unset or a Mapbox call fails, the backend falls back to Nominatim/OSRM, then offline places.
- Or point `NOMINATIM_URL` / `OSRM_URL` at a paid or self-hosted Nominatim/OSRM-compatible service.
- Set `GEO_USER_AGENT` to something that includes your contact email (Nominatim requires it).
- Set `GEO_PROVIDER=offline` to run without any internet map services (tests use this).

## Instant updates and driver ride-request push notifications

Requests and ride changes use two layers:

**1. Live connection (WebSocket).** Works while the app is open. Matching online drivers see new requests immediately and the app refreshes the request queue.

**2. Firebase Cloud Messaging (FCM).** Required for alerts when a driver switches to another app, locks the screen, or leaves PRYDER in the background. The backend only sends new-ride alerts to eligible drivers who are online, match the requested vehicle type and driver-gender preference, have no active ride, and are among the 20 closest matching drivers. It also rate-limits repeat alerts per driver.

The Android app creates a high-importance notification channel named **PRYDER Ride Requests**. New requests use the included original **PRYDER Signature Rise** chime, vibration and heads-up notification. The same sound is used when a ride arrives while the app is in the foreground. Android notification permission must be allowed. Android channel sound is controlled by the phone's notification settings; after a channel is created, Android may require the user to change its sound in system settings or reinstall/clear app data to replace the channel sound.

**Rider approaching alert:** after a driver accepts a ride, PRYDER checks the driver's fresh GPS position. Once the assigned driver is within **500 metres** of the pickup, the rider receives one **Your driver is approaching** push alert with a separate original chime (`pryder_driver_approaching.wav`). It can trigger on acceptance if the driver is already within that distance, or later when the driver's GPS crosses the threshold. Stale GPS positions (older than 90 seconds) do not trigger it. The rider alert is sent once per ride to avoid repeated noise. The app also shows the local notification when PRYDER is open.

The mobile setup script copies both sound files into Android resources and the rider-approach sound into the iOS Runner bundle. Android uses a separate **PRYDER Driver Approaching** channel. iOS custom sound delivery requires the app to be built with the sound bundled and Firebase APNs configured.

### One-time Firebase setup

1. Open https://console.firebase.google.com/ and create a Firebase project (Google Analytics can be disabled).
2. In Firebase Project settings → General → Your apps, register an Android app with the exact package/application ID from `mobile/android/app/build.gradle` (or `build.gradle.kts`). The generated setup script currently creates `com.example.ride_app`; if your existing Android project has a different application ID, use that exact ID.
3. Download `google-services.json` for the Android app and keep it private. Read these values from it:
   - `project_info.project_id` → `FIREBASE_PROJECT_ID`
   - `project_info.project_number` → `FIREBASE_SENDER_ID`
   - `client[0].client_info.mobilesdk_app_id` → `FIREBASE_APP_ID`
   - `client[0].api_key[0].current_key` → `FIREBASE_API_KEY`
4. Firebase Project settings → Service accounts → Generate new private key. Download the service-account JSON. Do not commit it to GitHub or put it in the APK.
5. In Render, open the PRYDER backend service → Environment. Add `FCM_SERVICE_ACCOUNT_JSON` and paste the complete service-account JSON as its value. This is a private backend secret. Save and redeploy. The backend should log `Push notifications: on` at startup. Alternatively for local development only, set `FCM_SERVICE_ACCOUNT` to a path to the downloaded JSON file.
6. In Windows PowerShell, from `mobile/`, run the one-time setup script if Android files have not yet been generated:
   ```powershell
   bash setup.sh
   ```
   It copies both notification WAV files into Android's `res/raw`, bundles the rider-approach sound for iOS, and sets the default FCM channel ID in the Android manifest.
7. Build the Android release APK with the four Firebase values (use the actual values from your Firebase app):
   ```powershell
   flutter clean
   flutter pub get
   flutter build apk --release `
     --dart-define=API_URL=https://pryder-api-sg.onrender.com `
     --dart-define=FIREBASE_PROJECT_ID=YOUR_PROJECT_ID `
     --dart-define=FIREBASE_SENDER_ID=YOUR_PROJECT_NUMBER `
     --dart-define=FIREBASE_APP_ID=YOUR_MOBILESDK_APP_ID `
     --dart-define=FIREBASE_API_KEY=YOUR_API_KEY
   ```
8. Install the newly built APK, sign in as a driver, allow notifications, switch the driver to **Online**, then press Home or lock the phone. Request a ride from a second device/account. The driver should receive a PRYDER Ride Requests notification with the signature chime. Tap it to reopen PRYDER.

The output APK is `build/app/outputs/flutter-apk/app-release.apk`.

### Important operating-system limits

- Push notifications cannot be guaranteed if the phone has no internet, notifications are disabled, the app is force-stopped from Android Settings, or the manufacturer blocks background activity.
- On Xiaomi, Oppo, Vivo, Huawei and Realme devices, drivers may need to allow auto-start and set PRYDER battery usage to **Unrestricted**.
- The driver must remain online in PRYDER's backend. Going offline stops new-ride matching and alerts.
- Firebase push works on Android with this setup. iOS requires an APNs authentication key uploaded to Firebase, the Push Notifications capability and additional native configuration.
- This project currently configures mobile FCM only; background browser notifications on the web require a Firebase Web app, VAPID key and web service worker, which are not included in this update. WebSocket updates still work while the web app remains open.
- Push is optional until Firebase is configured. Without the Firebase mobile values and backend service-account secret, the app only receives live updates while it is open.

### Suggested alert sounds

- **PRYDER Signature Rise (included):** short rising four-note chime with a two-note response; distinctive without sounding like an emergency siren.
- **Double digital chime:** two crisp, familiar notes; good for a quieter notification profile.
- **Warm marimba triple ping:** softer and premium-sounding, useful for drivers who receive frequent requests.

Use a short original notification tone rather than a commercial song: it is easier to recognize, less distracting while driving, and avoids music licensing issues. Keep alert volume and vibration configurable in Android notification settings.

## Testing the whole flow

You need two logged-in users at once, so use two browser windows (the second one in Incognito) or an emulator plus Chrome.

1. **Driver:** sign up with Car (or Bike / Rickshaw), allow location, switch **online**.
2. **Rider:** sign up, allow location, search a destination, pick a vehicle, **Request**.
3. **Driver:** accept the request, tap "I've arrived".
4. **Rider:** read the 4-digit PIN. **Driver:** enter it, start, then complete.

**Testing from outside Pakistan:** the service area is limited to Pakistan, so a GPS position elsewhere (your PC in Europe, or the default Android emulator spot in California) is rejected with a clear message. Then:
- Riders: search a Pakistani address or use **Choose on map** and zoom to Karachi / Lahore / Islamabad.
- Drivers: tap the location line and set your area by search or map, then go online.
- Android emulator: set a fake location in its Extended controls (`...` button, Location), for example Karachi 24.8607, 67.0011.

Tracking tip: a browser driver window must stay open and visible. Browsers pause background tabs, which stops GPS updates.

## How a ride works

| Step | Rider | Driver |
|---|---|---|
| 1 | Request a ride (route and fare calculated by the server) | Online, sees requests for their vehicle type only, nearest first |
| 2 | Waits ("finding your car...") | Accepts |
| 3 | Sees driver, plate, rating, ETA, and the vehicle moving on the map | Taps "I've arrived" |
| 4 | Tells the driver the PIN | Enters PIN, taps "Start trip" |
| 5 | Pays cash, rates driver | Taps "Complete trip", earnings update |

Rules enforced by the server: one active ride per rider and per driver; a driver can only take rides for their own vehicle type; the PIN is never sent to drivers; if a driver cancels, the ride returns to the queue; unaccepted requests expire after 10 minutes; all positions must be inside Pakistan; map lookups are limited to 60 per minute per user; a driver's location is shared with a rider only while their ride is active.

Fares (PKR) are in `backend/src/fare.js` and the 5% commission in `backend/src/config.js`. They are placeholders: tune them for your city.

## API summary

All routes are under `/api`. Send `Authorization: Bearer <token>` after login.

| Route | Who | What |
|---|---|---|
| `POST /auth/register` | anyone | `role: rider` or `driver` (+ required `cnicNumber`; drivers also send `vehicleType: bike/rickshaw/car`, `vehicleNumber`, `licenseNumber`) |
| `POST /auth/login` | anyone | phone + password |
| `GET /meta` | anyone | vehicle types and starter places |
| `GET /geo/search?q=&lat=&lng=` | logged in | address / landmark search |
| `GET /geo/reverse?lat=&lng=` | logged in | street name for a map position |
| `POST /fare/estimate` | logged in | road route + fares for all three vehicle types |
| `GET /drivers/nearby?lat=&lng=` | rider | anonymous free drivers within 5 km |
| `WS /ws` | logged in | live updates. First message `{"type":"auth","token":...}`, then `ride_update` / `requests_changed` nudges |
| `POST /devices`, `POST /devices/remove` | logged in | register / remove this phone's push token |
| `POST /rides` | rider | request a ride |
| `GET /rides/active`, `/rides/history`, `/rides/:id` | both | ride includes `route`, driver's live `location` and `etaMin` while active |
| `POST /rides/:id/cancel` | both | |
| `POST /rides/:id/rate` | rider | 1 to 5 stars |
| `POST /driver/status` | driver | go online / offline (+ location) |
| `POST /driver/location` | driver | live GPS position |
| `GET /driver/requests` | driver | open requests for their vehicle type |
| `POST /rides/:id/accept` `/arrived` `/start` `/complete` | driver | trip steps |
| `GET /driver/earnings` | driver | today and all-time |

## What is NOT done yet

This is a working foundation, not a launch-ready product.

**Needed before real users**
- **Production map services** (see above) and a Google Maps / Mapbox style autocomplete if you want faster, better address search.
- **Background GPS for drivers.** Location updates only work while the app is open on screen. Android and iOS need a foreground service / background location mode so tracking continues when the screen is off or the driver switches to Google Maps for navigation.
- **Scaling the live connection.** All WebSocket connections live inside one server process. For more than one server, add a message bus (Redis pub/sub) so an event on server A reaches a user connected to server B. Put the server behind a proxy that supports WebSockets (nginx, Caddy, most hosts do).
- **Database.** `backend/src/store.js` writes one JSON file. Move to PostgreSQL before you have more than a handful of users.
- **Phone verification operations.** SMS OTP signup is implemented using Twilio Verify; configure a live Twilio Verify service and monitor SMS costs/delivery before launch.
- **Driver verification operations.** CNIC front/back, driving licence and vehicle registration upload plus admin review are implemented. Configure `REQUIRE_DRIVER_DOCUMENTS=true` to require all four documents before approval.
- **HTTPS and secrets.** Deploy behind HTTPS, set `AUTH_SECRET`, and remove the cleartext-HTTP settings that `setup.sh` adds for development.
- **Safety and legal.** SOS alerts are implemented in-app and appear in the admin dashboard; they do not automatically contact police, ambulance, or emergency dispatch. Add trip sharing and confirm local licensing / insurance requirements before launch.

**Nice to have next**
- Tap-to-call, in-app chat, JazzCash / Easypaisa wallet payments, Urdu language, surge pricing, promo codes, driver payout reports, admin dashboard.

## Notes on testing

- `backend/test/flow.test.js` boots the real server in-process and drives the full ride flow over HTTP.
- `backend/test/realtime.test.js` connects with a real WebSocket client (Node 22+) and checks who is notified for each ride event, the push payloads, device tokens, and the Firebase sender (service-account signature, token caching, error handling) with a fake network.
- `backend/test/map.test.js` covers search, reverse lookup, nearby drivers, live tracking, rate limits, and the OpenStreetMap adapter (with a fake network).
- `mobile/test/widget_test.dart` has model-parsing tests (`flutter test`).
- The Flutter code has not been compiled by me (no Flutter SDK in my workspace). If `flutter run` shows an error, send it to me.


## Admin dashboard (new)

The backend includes a browser-based operations dashboard at `http://localhost:3000/admin`.
It provides platform totals, ride monitoring, rider/driver account lists, and driver verification actions.
Admin credentials are separate from rider/driver accounts and are never stored in `data.json`.

### Start the admin dashboard on Windows PowerShell

Open PowerShell in the `backend` folder and run these commands (replace the example values with your own):

```powershell
$env:ADMIN_USERNAME="your-admin-username"
$env:ADMIN_PASSWORD="use-a-unique-password-at-least-12-characters-long"
$env:AUTH_SECRET="replace-with-a-long-random-secret"
$env:REQUIRE_DRIVER_APPROVAL="true"
npm start
```

Keep these values private. Do not send them in chat or commit them to Git. The dashboard login is available at `http://localhost:3000/admin` while the backend is running. It uses the same server and port as the mobile API.

`REQUIRE_DRIVER_APPROVAL=true` blocks drivers from going online until an administrator approves them. New driver registrations start with `pending` verification. The dashboard can approve, reject, or return a driver to pending. If you leave this setting off, the approval workflow is visible in the dashboard but is not enforced when drivers go online. Use HTTPS and a strong `AUTH_SECRET` before exposing the service publicly.

Admin API endpoints (all except login require an administrator bearer token):

- `POST /api/admin/login`
- `GET /api/admin/overview`
- `GET /api/admin/users`
- `GET /api/admin/rides`
- `POST /api/admin/drivers/:id/verification` with `{ "status": "approved|rejected|pending" }`

**Current storage note:** this admin dashboard reads and updates the app's existing JSON-file store. It is not connected to Supabase/PostgreSQL yet. Complete the database migration before using it as a production operations system.


## Professional admin dashboard (dark responsive edition)

The admin console at `http://localhost:3000/admin` has been redesigned for desktop, tablet and mobile. It keeps the existing admin login and API routes, and adds:

- Overview KPIs, 7-day completed-ride chart, ride operations and revenue snapshot.
- Live fleet page with driver availability, last reported driver coordinates and an OpenStreetMap view (requires internet access and Leaflet CDN access).
- Driver review filters, document viewing, and approve / reject / reset-to-pending actions.
- Ride search and status filters, plus CSV export.
- Payment reconciliation for completed rides, payment method/status filters, CSV export, and a per-ride 5% platform / 95% driver split.
- User directory export and a dedicated SOS alert queue with resolution action.
- Automatic refresh every 20 seconds and a manual refresh button.

The 5% commission remains fixed in `backend/src/config.js` (`COMMISSION_RATE: 0.05`). The dashboard displays commission on paid completed rides and does not change fare calculation or driver earnings. JazzCash and Easypaisa remain manual transfer + admin review in this project; the dashboard does not claim to perform automatic wallet gateway checkout.

Admin setup on Windows PowerShell (run from `backend`):

```powershell
$env:ADMIN_USERNAME="your-admin-username"
$env:ADMIN_PASSWORD="use-a-unique-password-at-least-12-characters-long"
$env:AUTH_SECRET="replace-with-a-long-random-secret"
$env:REQUIRE_DRIVER_APPROVAL="true"
$env:REQUIRE_DRIVER_DOCUMENTS="true"
npm start
```

The live fleet view receives driver coordinates through the existing authenticated admin users endpoint. It displays the latest coordinates the driver app has reported; it is not a guaranteed real-time dispatch map and will refresh with the dashboard polling interval.

## New safety and verification features

### Login with mobile number or CNIC + forgot-password recovery

Both rider and driver use the shared login screen. The identity field accepts either the registered Pakistani mobile number or the 13-digit CNIC (with or without dashes). Password recovery is deliberately phone-only: enter the mobile number already registered to the account, verify the SMS OTP, then set and confirm a new password. A CNIC alone can never reset an account.

Recovery requires the same server-side Twilio Verify credentials described below (`TWILIO_ACCOUNT_SID`, `TWILIO_VERIFY_SERVICE_SID`, and either `TWILIO_AUTH_TOKEN` or the API key pair). OTP values are handled by Twilio and are never saved in PRYDER. Passwords are stored as salted scrypt hashes. Successful resets update the user's record in `app_users.data`, increment the authentication version to revoke previously issued sessions, and write a non-sensitive audit record to `password_recovery_events`.

Before deploying, run this migration in **Supabase Dashboard → SQL Editor**:

`backend/supabase/migrations/202612010003_password_recovery_events.sql`

The table has row-level security enabled and no client policies; the backend writes using the server-only Supabase service-role key. Never put that key or Twilio credentials in the Flutter app or GitHub.

### SMS phone OTP (Twilio Verify)

Signup checks `/api/auth/otp/config`. When Twilio is configured, riders and drivers must verify their Pakistani mobile number by SMS before account creation. The backend exchanges a successful Twilio check for a short-lived, single-use signup ticket; the OTP itself is never stored in the ride database.

1. Create a Twilio account and a **Verify Service** in the Twilio Console.
2. In Windows PowerShell, set these backend environment variables before `npm start`:

   ```powershell
   $env:TWILIO_ACCOUNT_SID="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
   $env:TWILIO_AUTH_TOKEN="your-private-auth-token"
   $env:TWILIO_VERIFY_SERVICE_SID="VAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
   $env:REQUIRE_PHONE_OTP="true"
   ```

   For production, prefer a Twilio API Key SID and Secret instead of the Account Auth Token:

   ```powershell
   $env:TWILIO_API_KEY_SID="SKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
   $env:TWILIO_API_KEY_SECRET="your-private-api-key-secret"
   ```

   Keep `TWILIO_ACCOUNT_SID` and `TWILIO_VERIFY_SERVICE_SID` set as well. Never put these secrets in Flutter code, Git, screenshots, or chat. Restart the backend after setting them. A Twilio trial may require each recipient number to be verified and SMS verification is a paid service after applicable trial credits.

### Rider-driver private internet voice calls (Daily.co)

After a driver accepts a ride, the rider and driver can use **Private call** beside ride chat. PRYDER creates one private Daily room for that ride and issues a short-lived, individual meeting token to each authenticated ride participant. The room is limited to two people, video/screensharing/chat/recording are disabled, and only audio is enabled in the mobile client. No phone numbers are exchanged or sent to Daily. Calls work over Wi-Fi or mobile data; they do not dial ordinary phone numbers and may consume mobile data. Calls are only available for accepted, arrived, or in-progress rides.

Create a Daily account at https://www.daily.co/, copy the API key from the Daily developer dashboard, then add this variable to the **Render backend service → Environment** (never to Flutter):

```text
DAILY_API_KEY=your_private_daily_api_key
```

Keep the key secret. The backend creates rooms and participant tokens; the Flutter apps never receive the API key. The mobile app uses Daily's official Flutter SDK (`daily_flutter` 0.39.0; Dart 3.3+). Add the microphone permission entries from `mobile/DAILY_CALL_SETUP.md` to the generated Android/iOS platform folders, then run `flutter pub get`. Test with two separate phones/accounts on a real network.

The previous Twilio voice-number settings are no longer used for ride calls. `TWILIO_VERIFY_SERVICE_SID` and the other Twilio Verify credentials remain separate and may still be needed for phone OTP. Ride chat remains available as a fallback: if `DAILY_API_KEY` is missing/invalid the call screen says calling is not set up yet and offers **Use ride chat instead** (numbers stay private; there is no dialer fallback). Check setup without exposing the key via `GET /api/health` → `voiceCalling: true/false`. Without this Render variable, Private call cannot work — that is the first thing to check.

Shortest routes: rider quote, booking, driver ETA and the driver map all use the shortest alternative road route for bike, rickshaw and car (Normal/AC/VIP). The driver's Navigate button passes sampled waypoints from that shortest route to Google Maps so it does not re-choose a faster, longer detour.

### Driver documents and admin approval

Drivers can open **Complete driver verification** in the driver app and photograph their CNIC front/back, driving licence, and vehicle registration. The files are stored in the backend's private `backend/private-documents/` directory, not served as public static files. Admins view the files in the Driver approvals page and approve/reject the application.

Set these before starting the backend:

```powershell
$env:REQUIRE_DRIVER_APPROVAL="true"
$env:REQUIRE_DRIVER_DOCUMENTS="true"
```

With both enabled, unapproved drivers cannot go online and admins cannot approve an application until all four document images and the CNIC number are submitted. Protect and back up the private documents directory; for production, move it to private object storage with access controls and retention rules.

### Background driver GPS

When a driver goes online, the app requests **Always / Allow all the time** location permission and starts mobile background location updates. Android displays an ongoing location-sharing notification. iOS requires the Location Updates background capability in Xcode (Runner target → Signing & Capabilities → + Capability → Background Modes → Location updates) as well as the Info.plist entries added by `mobile/setup.sh`.

Background GPS is only for the period the driver is online. It uses battery and mobile data; the background stream requests periodic updates so the server's live-location freshness window can be maintained. Android manufacturers may still restrict background activity; set the app's battery use to unrestricted if updates stop. Force-quitting the app can stop tracking. Explain this use clearly to drivers and complete the applicable Google Play / Apple App Store background-location declarations before publishing.

### SOS alerts

Riders and drivers can tap the red SOS button during an active ride; drivers also have access while online/offline in the driver screen. The API stores the account, phone, ride (if any), timestamp, and GPS position. The admin dashboard refreshes SOS alerts automatically and lets an administrator mark them resolved. The other participant on an active ride receives an in-app/push alert when possible.

**Important:** this is an alert to your own platform operations dashboard, not an emergency-services dispatch system. Keep a staffed response process and tell users to call local emergency services in immediate danger.

### New API routes

- `GET /api/auth/otp/config`, `POST /api/auth/otp/start`, `POST /api/auth/otp/check` — Twilio Verify signup OTP.
- `POST /api/auth/password/forgot/start`, `/verify`, `/reset` — SMS-verified password recovery for registered mobile numbers.
- `POST /api/driver/documents` — authenticated driver document upload.
- `GET /api/admin/drivers/:id/documents` — admin-only private document review.
- `POST /api/sos` — authenticated SOS alert.
- `GET /api/admin/sos`, `POST /api/admin/sos/:id/resolve` — admin SOS queue and resolution.


## Payment methods (cash, JazzCash and Easypaisa)

The app now stores a payment method and settlement state on each ride:

- `cash`: payable to the driver after the ride; the driver can confirm cash received via `POST /api/rides/:id/cash-payment`, or an admin can settle it from the admin rides list.
- `jazzcash` and `easypaisa`: currently implemented as **manual wallet-transfer and admin-review workflows**, not automatic gateway checkout. The rider submits a transaction reference after the completed ride; the admin must independently verify the receipt in the merchant account before marking it paid.

Optional backend environment variables:

```text
PAYMENT_ACCOUNT_NAME=Your registered business name
JAZZCASH_RECEIVER=Your official JazzCash business wallet/account
EASYPAISA_RECEIVER=Your official Easypaisa business wallet/account
```

Do not use a personal wallet for production collections unless the provider has approved it for business use. Never mark a wallet transaction paid based only on a screenshot or a customer-entered reference; verify it in the merchant portal. The current build does **not** make live JazzCash/Easypaisa gateway API calls. For automatic in-app checkout, complete merchant onboarding and obtain the provider's current production integration package and credentials, then implement and test the provider-specific signed checkout and server-side callback/webhook. JazzCash's official documentation describes merchant credential generation, sandbox testing and go-live; Easypaisa's merchant portal provides online-payment onboarding and integration information.


## Admin operations monitoring

The dark admin console includes a **Monitoring** page at `/admin`.

- Admin WebSocket notifications are sent after persisted application changes. The message is an invalidation nudge only; the dashboard then fetches an authenticated monitoring snapshot.
- The dashboard also refreshes driver-health status every 10 seconds as a fallback and to detect GPS timeouts.
- An online driver's GPS is considered stale after `LOCATION_FRESH_MS` (2 minutes by default).
- Alerts include missing/stale GPS, unapproved drivers marked online, active rides without fresh GPS, rides waiting more than five minutes, and open SOS alerts.
- The monitoring endpoint is `GET /api/admin/monitoring` and requires an administrator bearer token.

These alerts are operational indicators, not proof of an accident or a substitute for contacting drivers, riders, or emergency services. The driver app must continue sending `/api/driver/location` updates for live GPS monitoring to work.

## Support chat

Riders and drivers can open **Support chat** from the top bar, create a request by category, and continue a private conversation with the support team. Messages refresh in the mobile app while the screen is open. Administrators can use **Support inbox** in the web operations dashboard to review, reply to, and close conversations.

Support conversations are stored in the project's JSON store in this development build. Before production launch, migrate `supportChats` to Supabase/PostgreSQL and configure retention, backups, staff access controls, and an operational response schedule. This inbox is not an emergency dispatch channel; users should use the in-app SOS flow for emergencies.

## PRYDER AI Support Manager (English + Urdu)

The support chat now supports autonomous AI replies for general informational questions. The AI detects the customer's language (English or Urdu), uses the approved support knowledge included in `backend/src/support-ai.js`, and records a short summary and escalation status. Potential safety incidents are escalated immediately; payment/refund disputes, identity/account changes, complaints, and uncertain requests are routed to a human. AI does not execute refunds, account changes, driver approvals, or suspensions. Support chat is not an emergency dispatch channel; the app's SOS feature and local emergency services remain the right path for immediate danger.

### 1. Connect support storage to Supabase

This project previously used the local JSON file for all application data. The included Supabase integration migrates **support conversations only** to Supabase; rides, users, and the rest of the platform still use the existing JSON store. Apply `backend/supabase/migrations/202611290001_support_conversations.sql` in the Supabase SQL Editor. Then set these backend environment variables (never put the service-role key in Flutter or the admin HTML):

```powershell
$env:SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY="YOUR_SUPABASE_SERVICE_ROLE_KEY"
```

Restart the backend. On startup it loads the support conversation records from Supabase; new messages, AI replies, escalation state and admin replies are written back to Supabase. If the variables are not configured, support falls back to the existing local JSON store for development. Do not deploy production support without configuring Supabase, HTTPS, backups and access controls.

### 2. Configure OpenAI

```powershell
$env:OPENAI_API_KEY="YOUR_OPENAI_API_KEY"
$env:OPENAI_SUPPORT_MODEL="gpt-4.1-mini"
```

The OpenAI key is read only by the backend. The default knowledge base is intentionally conservative. Add approved, current policies to `PRYDER_SUPPORT_KNOWLEDGE` as a server environment variable or maintain the knowledge text in `backend/src/support-ai.js`. Never add secrets, customer records, OTPs, payment credentials, or identity documents to the knowledge base.

Without an OpenAI key, the service safely escalates messages to a human instead of fabricating an answer.

### 3. Enable push alerts for human escalations

The existing Firebase Cloud Messaging server integration must be configured using `FCM_SERVICE_ACCOUNT` (path to Firebase service-account JSON) or `FCM_SERVICE_ACCOUNT_JSON`. To send alerts to the operator's phone, register a trusted admin device with Firebase and set its FCM registration token(s), comma-separated, on the backend:

```powershell
$env:ADMIN_FCM_TOKENS="YOUR_ADMIN_DEVICE_FCM_TOKEN"
```

Keep tokens private and rotate them if a device is lost. Configure the admin device's notification permissions. Push delivery requires valid Firebase credentials and a valid device token; otherwise escalations remain visible in the admin Support Inbox and monitoring feed.

### 4. Test

Run `npm test` in `backend`. Create a rider/driver support request in the app, check the AI reply in English and Urdu, send a safety-related test message and confirm it is marked urgent/human-needed, then verify the push alert and admin takeover. Use test accounts and non-real emergency scenarios only.


## Required Supabase identity uniqueness migration

Before deploying this release, open the Supabase Dashboard → SQL Editor and run the SQL in:

`backend/supabase/migrations/202612010001_unique_user_identity.sql`

This creates database-level unique indexes for the normalized phone number and CNIC stored in `app_users.data`. The API also checks for duplicates, while the indexes prevent concurrent requests from creating duplicate accounts. If the migration reports existing duplicate values, resolve those existing duplicate records before rerunning it.

## Mandatory driver KYC approval

Drivers must upload all four documents (CNIC front, CNIC back, driving licence and vehicle registration). The driver remains offline until an administrator approves KYC in the admin dashboard. The backend enforces this rule even if legacy `REQUIRE_DRIVER_APPROVAL` or `REQUIRE_DRIVER_DOCUMENTS` environment flags are unset.

## Cloud deployment (Render + Supabase)

For the updated production deployment walkthrough and release build commands, see [`DEPLOY-PRYDER-BACKEND.md`](DEPLOY-PRYDER-BACKEND.md). The release app now requires `--dart-define=API_URL=https://YOUR-SERVICE.onrender.com`; the Supabase project URL is not the ride API URL.


The repository includes `render.yaml` for a Render Node.js web service. Set the required environment variables in Render's Environment page; never commit `backend/.env`, `backend/private-documents/`, `backend/data.json`, or Firebase service-account JSON.

Required Render environment variables:
- `AUTH_SECRET`: a unique random secret (Render can generate this).
- `ADMIN_USERNAME` and `ADMIN_PASSWORD`: set a unique admin login; password must be at least 12 characters.
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: server-only values from the Supabase project.
- `SUPABASE_KYC_BUCKET=pryder-driver-kyc`.
- `OPENAI_API_KEY` is optional; AI support will remain unavailable without it.

Before first deployment, apply `backend/supabase/migrations/202612010002_private_driver_kyc_storage.sql` to create the private KYC bucket. The bucket must remain private. Driver documents are uploaded/downloaded by the backend with the service-role key and are not exposed by public URLs.

If the original project already contains driver documents in `backend/private-documents/`, migrate them before removing that folder: keep the original local folder, set the rotated Supabase URL/key in `backend/.env`, then run `cd backend && npm run migrate:kyc`. Do not upload the `.env` or private documents to GitHub. If a local file is missing, that driver must upload it again.

For a first smoke test, a Render Free web service can be used, but Render Free services spin down after 15 minutes idle and lose local filesystem changes on restart/redeploy. KYC files now use Supabase Storage, so they persist; nevertheless, a sleeping service is unsuitable for a live ride-hailing operation. Upgrade to an always-on paid instance before public launch.

After deployment, verify `https://YOUR-SERVICE.onrender.com/api/health`, then build both mobile apps with `--dart-define=API_URL=https://YOUR-SERVICE.onrender.com`.

## Rider trusted contacts and live ride sharing

Riders can save up to five trusted contacts from the shield icon in the rider app. During a ride that has started, they can select contacts and create a private live-location link. The app updates the rider's location while sharing is active; the link expires after four hours and is disabled as soon as the ride is completed or the rider stops sharing. The rider can send the link using the phone's SMS composer. SMS is not sent automatically; the rider must review and send the message.

For a deployed backend, `RENDER_EXTERNAL_URL` is used to build the share link automatically. You may set `PUBLIC_APP_URL` to your own HTTPS backend domain if you use a custom domain. The rider should grant the app Always / background location permission for location updates to continue while the app is backgrounded.


## Rider ↔ driver chat and calling

After a driver accepts a ride, both apps show **Chat with driver / Chat with rider** and a **Call** action on the active-ride screen. Chat supports live text messaging, refreshes automatically, and sends a push notification to the other participant when a message arrives (the notification does not reveal message text). Only the rider and assigned driver can read or send messages; chat closes when the ride is completed or cancelled. Messages are stored with the backend's ride data.

The call action opens the phone's dialler using the other participant's phone number. This is a direct phone call and may reveal the number to the other participant; masked calling requires a telephony provider such as Twilio Voice and verified caller IDs. Configure and test that separately before promising number privacy.


## Recent rider safety and location updates

- Female-driver-only preference is displayed only to female riders. The API also rejects this preference from non-female rider accounts, and matching/acceptance remains limited to eligible female drivers.
- SOS controls are draggable on rider and driver screens. Each role's position is saved locally and restored on the next launch.
- Location permission errors now distinguish disabled device GPS, denied app/browser permission, and blocked permission. Web location requests use the browser's foreground geolocation prompt.
- Native background-location permission declarations and setup notes are in `mobile/PLATFORM_PERMISSIONS.md`. This archive does not include generated Android/iOS platform folders, so merge those declarations after generating the platform projects.
- Ordinary web browsers cannot provide reliable always-on background location after a tab is closed or suspended. Continuous background tracking is intended for the Android/iOS driver apps.

## PRYDER branding update

The mobile setup script sets the installed app display name to **PRYDER** on Android and iOS and generates launcher icons from `mobile/assets/pryder_app_icon.png`. See `BRANDING_UPDATE.md`.


## Android release build (Google Play)

The Android package ID is `com.pryder.app`. Release builds must be signed with a private upload key; never commit the keystore or `android/key.properties`.

1. Create an upload keystore in PowerShell (keep it backed up securely):
   ```powershell
   keytool -genkey -v -keystore "$env:USERPROFILE\upload-keystore.jks" -storetype JKS -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
2. Create `mobile/android/key.properties` locally:
   ```properties
   storePassword=YOUR_KEYSTORE_PASSWORD
   keyPassword=YOUR_KEY_PASSWORD
   keyAlias=upload
   storeFile=C:\\Users\\YOUR_WINDOWS_USER\\upload-keystore.jks
   ```
3. From the `mobile` folder, run `flutter pub get`, then build:
   ```powershell
   flutter build appbundle --release --dart-define=API_URL=https://pryder-api-sg.onrender.com --dart-define=MAPBOX_PUBLIC_TOKEN=pk.YOUR_PUBLIC_TOKEN
   flutter build apk --release --dart-define=API_URL=https://pryder-api-sg.onrender.com --dart-define=MAPBOX_PUBLIC_TOKEN=pk.YOUR_PUBLIC_TOKEN
   ```
4. The Play upload file is `mobile/build/app/outputs/bundle/release/app.aab`. The test APK is `mobile/build/app/outputs/flutter-apk/app-release.apk`.

Google Play currently requires new apps to target Android 16 / API 36 or higher. Before production, complete the Play Console declarations for location, data safety and privacy. PRYDER uses background driver location, so the background-location declaration and prominent in-app disclosure need particular attention. Also replace public OpenStreetMap demo tile/routing/search services with a commercial or self-hosted provider before operating at real commercial traffic.

The upload keystore and its passwords are irreplaceable: keep secure offline backups and never send them in chat or commit them to Git.

## Pryder wallet (Phase 1)

Riders and drivers have a PKR wallet balance with a full transaction ledger
(Profile → PRYDER wallet). Top-ups are manual in Phase 1: the user sends
JazzCash/Easypaisa to the PRYDER account (`JAZZCASH_RECEIVER` /
`EASYPAISA_RECEIVER` / `PAYMENT_ACCOUNT_NAME` env vars) and submits the
transaction reference; an admin confirms it (`GET /api/admin/wallet-topups`,
then `POST /api/admin/users/:id/wallet-topups/:tid`) before any balance is
credited. Duplicate references are rejected and reviews/retries are
idempotent, so a top-up can never credit twice.

- Rider wallet rides (`paymentMethod: "wallet"`) hold the fare from the
  balance at booking, refund it in full on rider cancel or request expiry,
  and settle against the final (possibly negotiated) fare on completion.
- Driver top-ups settle commission debt first; any remainder stays as
  prepaid balance. Cash-ride commission is deducted from that balance first,
  and only the shortfall becomes debt. The existing commission-debt limit
  still blocks going online, as does a wallet balance below
  `DRIVER_WALLET_MIN_BALANCE` (default 0, i.e. negative).
- Admins can credit/debit a wallet with a mandatory reason via
  `POST /api/admin/users/:id/wallet-adjust` (recorded in the ledger and the
  admin audit log). Rider balances cannot go below zero.
- Top-up limits: `WALLET_TOPUP_MIN` / `WALLET_TOPUP_MAX` (default PKR
  50–50,000). Automatic JazzCash/Easypaisa gateway top-ups are a later phase.

### Semi-auto payment verification

Wallet top-ups and driver commission payments accept a receipt screenshot or
PDF. The backend OCRs it locally — a `tesseract` binary on the server for
images (free/offline, `TESSERACT_PATH` to override), embedded text for PDFs —
and auto-approves **only** an exact match: success wording, claimed amount,
claimed reference verbatim, receiver equal to `JAZZCASH_RECEIVER` /
`EASYPAISA_RECEIVER` (masked `****1234` only with `PAYMENT_ACCOUNT_NAME`
beside it), receipt date within `PAYMENT_PROOF_MAX_AGE_DAYS` (default 7),
unique reference and a proof image never submitted before (SHA-256). Credits
are idempotent and every decision lands in the admin audit log. Anything else
stays `pending_review` with reasons in the admin Payments page exception
queue (`GET /api/admin/payment-verifications`); it is never auto-rejected.
`PAYMENT_AUTO_APPROVE=false` is a kill switch back to fully manual review.

Without tesseract on the server, image OCR is unavailable and every payment
simply queues for admin as before (PDF receipts still auto-verify). On
Render's Node runtime tesseract is not preinstalled, so install it in the
build command or run the backend from a Docker image with
`tesseract-ocr` to enable screenshot auto-approval. OCR reads a screenshot;
it cannot prove the screenshot is genuine — a merchant API webhook remains
the fraud-proof phase.

## Anti-cancel + driver supply by zone

Pricing, fares, surge and the 5% commission are unchanged by this feature.

**Anti-cancel.** When a driver cancels an accepted ride, the ride is
re-queued for other drivers with a fresh request clock and the rider is told
a new driver is being found; a wallet fare hold stays exactly as it was
(refunded only on rider cancel or request expiry, as before). Cancelling
later than `DRIVER_CANCEL_GRACE_MINUTES` (default 2) after accepting earns a
strike — no money is ever charged. Cancelling inside the grace window, or
after waiting at pickup at least `DRIVER_ARRIVED_WAIT_EXEMPT_MINUTES`
(default 5, rider no-show), is exempt. Each strike in the last
`DRIVER_CANCEL_STRIKE_WINDOW_HOURS` (default 24) delays new requests
reaching that driver by 30s (max 90s) and adds a matching-distance penalty,
so reliable drivers get first pick. At `DRIVER_CANCEL_STRIKE_LIMIT`
(default 3) strikes the driver is put offline for
`DRIVER_CANCEL_COOLDOWN_MINUTES` (default 60) and cannot go online, see
requests or accept rides until it ends. Strikes and cooldowns are visible to
admin (Supply zones page, `GET /api/admin/supply-zones`, audit log actions
`driver.cancel_strike` / `driver.cancel_cooldown`) and to the driver
(`cancellation` in their profile and in the cancel response).

**Driver supply by zone.** Eight approximate operational zones (Peshawar
Saddar/Cantt, Hayatabad, University Town, Ring Road/East; Kohat KDA, City/
Cantt, Lachi, Gumbat) are defined in `backend/src/supply.js` from built-in
places coordinates — centre + radius, not official boundaries. Online
drivers are classified by last location; the admin Supply zones board shows
per-zone online/available/busy counts, open requests and a low-supply flag
(available below `ZONE_LOW_SUPPLY_THRESHOLD`, default 2). Matching still
ranks by distance first, with a small same-zone bonus. Idle drivers receive
a `supplyHint` in `GET /api/driver/requests` (shown on the driver home
screen) naming the nearest low-supply, high-demand zone — a hint only, with
no surge pricing. The board is aggregate-only: exact driver locations are
never exposed to riders beyond the existing ride flow.
