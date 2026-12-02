# PRYDER location permission setup (Android, iOS and web)

The uploaded Flutter folder contains `lib/` and `pubspec.yaml` but does not contain generated `android/`, `ios/` or `web/` platform projects. When those folders are generated with `flutter create .`, merge the following permissions into the platform files. Do not replace existing application IDs, Firebase configuration, URL schemes, or other app metadata.

## Android — `android/app/src/main/AndroidManifest.xml`

Add these permissions directly under the root `<manifest>` element and outside `<application>`:

```xml
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />
<uses-feature android:name="android.hardware.location.gps" android:required="false" />
```

The foreground location notification used while a driver is online requires the foreground-service permissions. Android 10+ users must grant background location separately using the app's Location permission screen and choose **Allow all the time** where available. Android 11+ may require the user to open app settings to grant this level; a normal runtime prompt cannot always switch directly to it.

## iOS — `ios/Runner/Info.plist`

Add these keys inside the root `<dict>`:

```xml
<key>NSLocationWhenInUseUsageDescription</key>
<string>PRYDER uses your location to set pickup points, find nearby drivers and provide navigation during rides.</string>
<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>
<string>When you are online as a driver or actively sharing a ride, PRYDER uses location in the background to keep your trip and safety updates current.</string>
<key>UIBackgroundModes</key>
<array>
  <string>location</string>
</array>
```

Users must choose **Always** in iOS Location settings for background updates. Requesting this permission does not override the user's choice.

## Web

Browser geolocation requires HTTPS (or localhost during development) and a user gesture/permission prompt. The browser only grants foreground page geolocation to an ordinary web app; it does not provide a dependable equivalent of native **Allow all the time** background tracking after the tab is closed or suspended. Drivers should use the Android/iOS app for continuous background tracking. If the browser says location is unavailable, allow Location for the PRYDER website in the browser's site settings, reload, and try again.

## Important

Location being switched on at device level is not enough: PRYDER also needs per-app permission, and background tracking needs additional OS configuration. The service-area check still only accepts coordinates in Pakistan; a device physically outside Pakistan will show the existing out-of-service-area message even when GPS works correctly.
