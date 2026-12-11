#!/usr/bin/env bash
# One-time setup: generates the android/ and ios/ folders, then adds the permissions the app needs
# (internet, GPS location, plain-HTTP to your dev backend). Run it once from the mobile/ folder.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v flutter >/dev/null 2>&1; then
  echo "Flutter is not installed or not on your PATH. Install it from https://docs.flutter.dev/get-started/install" >&2
  exit 1
fi

# Creates the platform folders; existing lib/, pubspec.yaml and test/ are left alone.
flutter create . --platforms=android,ios --project-name ride_app --org com.example

python3 - <<'PY'
import pathlib

# ---- Android ----
manifest = pathlib.Path("android/app/src/main/AndroidManifest.xml")
text = manifest.read_text()
# User-facing launcher/app name (keep internal Dart package name unchanged).
text = text.replace('android:label="ride_app"', 'android:label="PRYDER"')
text = text.replace('android:label="Flutter Demo"', 'android:label="PRYDER"')
if "usesCleartextTraffic" not in text:
    text = text.replace("<application", '<application\n        android:usesCleartextTraffic="true"', 1)
for perm in ("INTERNET", "ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION", "POST_NOTIFICATIONS", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "BLUETOOTH", "BLUETOOTH_CONNECT"):
    if f"android.permission.{perm}" not in text:
        text = text.replace("<application", f'<uses-permission android:name="android.permission.{perm}"/>\n    <application', 1)
# Ensure FCM background notifications use the high-importance PRYDER ride-alert channel.
if "com.google.firebase.messaging.default_notification_channel_id" not in text:
    text = text.replace("</application>", '''        <meta-data
            android:name="com.google.firebase.messaging.default_notification_channel_id"
            android:value="pryder_ride_requests" />
    </application>''', 1)
required = ("ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION")
missing = [p for p in required if f"android.permission.{p}" not in text]
if missing:
    raise SystemExit("Android manifest is missing required location permissions: " + ", ".join(missing))
manifest.write_text(text)

# Android notification sounds must be packaged as native raw resources (lowercase filename).
raw = pathlib.Path("android/app/src/main/res/raw")
raw.mkdir(parents=True, exist_ok=True)
source_sound = pathlib.Path("assets/pryder_ride_alert.wav")
approach_sound = pathlib.Path("assets/pryder_driver_approaching.wav")
if source_sound.exists() or approach_sound.exists():
    import shutil
    if source_sound.exists():
        shutil.copy2(source_sound, raw / "pryder_ride_alert.wav")
    if approach_sound.exists():
        shutil.copy2(approach_sound, raw / "pryder_driver_approaching.wav")
        ios_runner = pathlib.Path("ios/Runner")
        ios_runner.mkdir(parents=True, exist_ok=True)
        shutil.copy2(approach_sound, ios_runner / "pryder_driver_approaching.wav")

# ---- Android Gradle fixes (needed for release APK builds) ----
# 1) flutter_local_notifications needs core library desugaring.
# 2) minSdk 24 for the call/notification plugins.
# 3) Build every plugin against API 36 (daily_flutter is built against 35 but its dependencies need 36).
import re
app_kts = pathlib.Path("android/app/build.gradle.kts")
app_groovy = pathlib.Path("android/app/build.gradle")
root_kts = pathlib.Path("android/build.gradle.kts")
root_groovy = pathlib.Path("android/build.gradle")
if app_kts.exists():
    g = app_kts.read_text()
    if "isCoreLibraryDesugaringEnabled" not in g:
        g = g.replace("compileOptions {", "compileOptions {\n        isCoreLibraryDesugaringEnabled = true", 1)
    g = re.sub(r"minSdk\s*=\s*flutter\.minSdkVersion", "minSdk = 24", g)
    if "coreLibraryDesugaring(" not in g:
        g += '\ndependencies {\n    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")\n}\n'
    app_kts.write_text(g)
elif app_groovy.exists():
    g = app_groovy.read_text()
    if "coreLibraryDesugaringEnabled" not in g:
        g = g.replace("compileOptions {", "compileOptions {\n        coreLibraryDesugaringEnabled true", 1)
    g = re.sub(r"minSdk(Version)?\s*=?\s*flutter\.minSdkVersion", "minSdkVersion 24", g)
    if "coreLibraryDesugaring '" not in g:
        g += "\ndependencies {\n    coreLibraryDesugaring 'com.android.tools:desugar_jdk_libs:2.1.4'\n}\n"
    app_groovy.write_text(g)
if root_kts.exists():
    g = root_kts.read_text()
    if "compileSdk = 36" not in g:
        g = (
            "// Build all Android plugins against API 36.\n"
            "subprojects {\n"
            "    afterEvaluate {\n"
            "        extensions.findByType(com.android.build.api.dsl.LibraryExtension::class.java)?.compileSdk = 36\n"
            "    }\n"
            "}\n\n"
        ) + g
        root_kts.write_text(g)
elif root_groovy.exists():
    g = root_groovy.read_text()
    if "compileSdkVersion 36" not in g:
        g = (
            "// Build all Android plugins against API 36.\n"
            "subprojects {\n"
            "    afterEvaluate { p ->\n"
            "        if (p.hasProperty('android')) { p.android { compileSdkVersion 36 } }\n"
            "    }\n"
            "}\n\n"
        ) + g
        root_groovy.write_text(g)

# ---- iOS ----
plist = pathlib.Path("ios/Runner/Info.plist")
text = plist.read_text()
additions = ""
if "<key>CFBundleDisplayName</key>" not in text:
    additions += "\t<key>CFBundleDisplayName</key>\n\t<string>PRYDER</string>\n"
else:
    import re
    text = re.sub(r"(<key>CFBundleDisplayName</key>\s*<string>).*?(</string>)", r"\1PRYDER\2", text, count=1, flags=re.S)
if "NSAppTransportSecurity" not in text:
    additions += (
        "\t<key>NSAppTransportSecurity</key>\n"
        "\t<dict>\n"
        "\t\t<key>NSAllowsLocalNetworking</key>\n"
        "\t\t<true/>\n"
        "\t</dict>\n"
    )
if "NSCameraUsageDescription" not in text:
    additions += "\t<key>NSCameraUsageDescription</key>\n\t<string>Take photos of your CNIC, driving licence and vehicle registration for driver verification, and send pictures to your rider or driver in ride chat.</string>\n"
if "NSPhotoLibraryUsageDescription" not in text:
    additions += "\t<key>NSPhotoLibraryUsageDescription</key>\n\t<string>Choose a picture to send to your rider or driver in ride chat, for example to show where you are.</string>\n"
if "NSMicrophoneUsageDescription" not in text:
    additions += "\t<key>NSMicrophoneUsageDescription</key>\n\t<string>PRYDER uses your microphone for private rider-driver voice calls during an active ride.</string>\n"
if "NSLocationAlwaysAndWhenInUseUsageDescription" not in text:
    additions += (
        "\t<key>NSLocationAlwaysAndWhenInUseUsageDescription</key>\n"
        "\t<string>Your location is shared with riders and the safety team while you are online or on an active trip.</string>\n"
    )
if "UIBackgroundModes" not in text:
    additions += (
        "\t<key>UIBackgroundModes</key>\n"
        "\t<array><string>location</string></array>\n"
    )
if "NSLocationWhenInUseUsageDescription" not in text:
    additions += (
        "\t<key>NSLocationWhenInUseUsageDescription</key>\n"
        "\t<string>Your location is used to find your pickup point and nearby drivers.</string>\n"
    )
if additions:
    head, tail = text.rsplit("</dict>", 1)
    plist.write_text(head + additions + "</dict>" + tail)
print("Patched app display name to PRYDER, Android manifest (push, internet, GPS, microphone) and iOS Info.plist (microphone, camera, GPS).")
PY

flutter pub get
dart run flutter_launcher_icons
echo
echo "Done. PRYDER app name and launcher icons generated. Start the backend (cd ../backend && npm start), then run:  flutter run"
