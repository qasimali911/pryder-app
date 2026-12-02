# PRYDER ride notification update

- Driver new-ride alerts retain the existing PRYDER Signature Rise sound. The existing FCM notification payload is delivered in foreground/background/terminated states when Firebase and OS permissions are configured.
- Riders receive one separate `Your driver is approaching` alert when the assigned driver's fresh GPS location is within 500 metres of pickup. It can fire immediately after acceptance if the driver is already close, otherwise when a later location update crosses the threshold.
- Driver GPS must be no older than 90 seconds. Alerts are sent once per ride, not on every GPS update.
- The rider alert uses `pryder_driver_approaching.wav`, a separate Android notification channel and a bundled iOS notification sound.
- Re-run `mobile/setup.sh` after generating platform folders so native sound resources are copied.
- Android: allow notifications and do not disable the PRYDER notification channels. iOS: upload an APNs key to Firebase and enable Push Notifications in Xcode.
- Web background notifications are not configured in this update; browser push needs a Firebase Web app/VAPID/service worker. WebSocket refresh works while the browser app is open.

Backend tests: `cd backend && npm test`.
