# Ride alerts when the app is closed (FCM) + keep-alive

Your data, logins and rides stay on **Render + Supabase**. Firebase is used only as the delivery truck that
wakes a phone whose app is closed (Android only allows that through Google's push service).
It is free. Until you finish the steps below the app works exactly as before (alerts ring while PRYDER is running).

## 1. Create the Firebase project (about 10 minutes)
1. https://console.firebase.google.com > **Add project** (name it PRYDER; Analytics can be off).
2. **Project settings (gear) > General > Your apps > Android**. Package name: `com.example.ride_app`
   (change it if you changed `applicationId`). Register the app. You do **not** need to add the SDK or
   use `google-services.json`; just note these four values (they are all inside the downloaded
   `google-services.json` if you prefer to open it):

   | Build value | Where it is in google-services.json |
   |---|---|
   | `FIREBASE_PROJECT_ID` | `project_info.project_id` |
   | `FIREBASE_MESSAGING_SENDER_ID` | `project_info.project_number` |
   | `FIREBASE_APP_ID` | `client[0].client_info.mobilesdk_app_id` |
   | `FIREBASE_API_KEY` | `client[0].api_key[0].current_key` |
3. **Project settings > Cloud Messaging**: make sure **Firebase Cloud Messaging API (V1)** is Enabled.

## 2. Give your Render server the sending key
1. **Project settings > Service accounts > Generate new private key**. A JSON file downloads.
2. Render dashboard > your service > **Environment** > add `FCM_SERVICE_ACCOUNT_JSON` = the **whole contents** of that file. Save (it redeploys).
3. Keep that file secret. Never put it in the app or in GitHub.
4. In the Render logs you should no longer see "Push notifications disabled".

## 3. Build the app with the four values
```
flutter build apk --release ^
  --dart-define=API_URL=https://YOUR-SERVICE.onrender.com ^
  --dart-define=FIREBASE_PROJECT_ID=... ^
  --dart-define=FIREBASE_MESSAGING_SENDER_ID=... ^
  --dart-define=FIREBASE_APP_ID=... ^
  --dart-define=FIREBASE_API_KEY=...
```
(PowerShell: use a backtick instead of `^`.) Run `flutter pub get` first. Install the new APK over the old one,
log in, and allow notifications. Uninstall first if the sound does not change: Android keeps old notification-channel settings.

## 4. Test
1. Driver online, then swipe PRYDER away (or lock the phone).
2. Request a ride from a rider phone. The driver phone should ring with the PRYDER ride-alert sound.

## Keep-alive (already in the app, no setup)
- While a driver is online the app shows a permanent **"PRYDER - You are online"** notification (a foreground service). Do not swipe it away.
- When a driver goes online the app asks (up to 3 times) to be excluded from battery optimisation. It is also in *My profile > Keep PRYDER running*.
- Xiaomi/Redmi/Poco, Oppo/Realme, Vivo, Infinix/Tecno: also turn on **Autostart** and set battery to **No restrictions** in the app settings, or the phone may still stop the app.
- `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is fine for APKs you share yourself. Google Play restricts it, so review that before a Play Store release.

## Notes
- iPhone push also needs an Apple APNs key uploaded in Firebase; not covered here. Android is ready.
- Server channel ids (`pryder_ride_alerts_v2`, `pryder_approach_v2`, `pryder_private_calls`) must match the app (`mobile/lib/push.dart`); they now do.
- FCM is best effort. The app still refreshes its ride list itself when opened.
