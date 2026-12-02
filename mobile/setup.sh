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
if "usesCleartextTraffic" not in text:
    text = text.replace("<application", '<application\n        android:usesCleartextTraffic="true"', 1)
# Android 10+ background tracking and Android 14+ location foreground services.
# Geolocator Android contributes GeolocatorLocationService with foregroundServiceType="location".
for perm in ("INTERNET", "ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION", "POST_NOTIFICATIONS"):
    if f"android.permission.{perm}" not in text:
        text = text.replace("<application", f'<uses-permission android:name="android.permission.{perm}"/>\n    <application', 1)
required = ("ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION", "ACCESS_BACKGROUND_LOCATION", "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_LOCATION")
missing = [p for p in required if f"android.permission.{p}" not in text]
if missing:
    raise SystemExit("Android manifest is missing required location permissions: " + ", ".join(missing))
manifest.write_text(text)

# ---- iOS ----
plist = pathlib.Path("ios/Runner/Info.plist")
text = plist.read_text()
additions = ""
if "NSAppTransportSecurity" not in text:
    additions += (
        "\t<key>NSAppTransportSecurity</key>\n"
        "\t<dict>\n"
        "\t\t<key>NSAllowsLocalNetworking</key>\n"
        "\t\t<true/>\n"
        "\t</dict>\n"
    )
if "NSCameraUsageDescription" not in text:
    additions += "\t<key>NSCameraUsageDescription</key>\n\t<string>Take photos of your CNIC, driving licence and vehicle registration for driver verification.</string>\n"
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
print("Patched Android manifest and iOS Info.plist (internet, foreground/background GPS, dev HTTP).")
PY

flutter pub get
dart run flutter_launcher_icons
echo
echo "Done. PRYDER launcher icons generated. Start the backend (cd ../backend && npm start), then run:  flutter run"
