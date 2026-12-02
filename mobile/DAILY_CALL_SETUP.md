# PRYDER Daily voice calling setup

The mobile app uses Daily's official `daily_flutter` SDK pinned to 0.39.0 (Dart 3.3+).

The included `setup.sh` now adds the required microphone permissions when it generates the Android and iOS folders. On Windows, run it from Git Bash in `mobile/` as part of the existing setup. If you already generated platform folders, add the entries below manually.

## Android
Add inside `<manifest>` in `android/app/src/main/AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
<uses-permission android:name="android.permission.BLUETOOTH" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
```

## iOS
Add inside the top-level dictionary in `ios/Runner/Info.plist`:

```xml
<key>NSMicrophoneUsageDescription</key>
<string>PRYDER uses your microphone for private rider-driver voice calls during an active ride.</string>
```

Then run `flutter pub get` in the `mobile` folder. Build on a real device and grant microphone access when asked. No camera permission is needed; calls are audio-only.
