# PRYDER app name and launcher icon

- User-facing Android app label: `PRYDER`
- User-facing iOS display name: `PRYDER`
- Launcher artwork: `mobile/assets/pryder_app_icon.png`
- Launcher icon generation: `mobile/setup.sh` runs `dart run flutter_launcher_icons` after generating the native Android/iOS folders.

The Dart package name remains `ride_app` intentionally so existing `package:ride_app/...` imports and tests continue to work. The Android application ID is now `com.pryder.app` (Google Play rejects `com.example.*`). Register this exact ID in Firebase, and uninstall any old `com.example.ride_app` build before testing, because Android treats it as a different app.

## Build

From `mobile/` on a computer with Flutter installed:

```bash
./setup.sh
flutter build apk --release
```

On Windows PowerShell, run the Python patch/setup steps as documented in `mobile/PLATFORM_PERMISSIONS.md`, or use Git Bash to run `bash setup.sh`. The resulting APK is normally at `build/app/outputs/flutter-apk/app-release.apk`.
