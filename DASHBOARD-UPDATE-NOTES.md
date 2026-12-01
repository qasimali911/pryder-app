# Rider and Driver Dashboard UI Upgrade

This update modernizes the Flutter rider and driver home dashboards with a consistent dark visual system.

## Included
- Dark Material 3 theme with deep navy surfaces, mint accent color, refined typography, buttons, form fields and app bars.
- Matching Ride brand headers for rider and driver experiences.
- Rider welcome panel with the user's profile photo when one is available.
- Rider journey section with map, pickup/drop-off controls, nearby driver information, fare selection, payment choices and female-driver preference retained.
- Driver welcome panel with profile photo, vehicle details, rating, online/offline control, GPS status, verification state and earnings cards.
- Driver live-operations section with map, active trip workflow, and available ride request cards retained.
- Centered responsive content width for larger phones, tablets and desktop-sized Flutter layouts.
- Existing booking, matching, SOS, location, verification, payment and ride lifecycle logic retained.

## Build
From `ride-app/mobile`, run:

```powershell
flutter pub get
flutter run
```

To build a debug APK:

```powershell
flutter build apk --debug
```

The APK is written to `build\app\outputs\flutter-apk\app-debug.apk`.

## Validation
- Backend automated test suite: 33 passed, 0 failed.
- Edited Dart files passed delimiter/syntax-structure checks.
- Flutter SDK was not available in the build environment, so a Flutter analyzer run and APK compilation have not been performed. Run `flutter analyze` and `flutter build apk --debug` on the Windows computer before installing the app.
