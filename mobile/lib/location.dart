import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:geolocator_android/geolocator_android.dart';
import 'package:geolocator_apple/geolocator_apple.dart';
import 'package:latlong2/latlong.dart';

/// GPS access: permission prompts, one-off position, and a position stream.
/// Works on Android, iOS and in the browser (Chrome asks the user for permission).
class LocationService {
  /// The service runs in Pakistan, and the server rejects positions outside this box.
  static bool inServiceArea(LatLng p) =>
      p.latitude >= 23.5 && p.latitude <= 37.2 && p.longitude >= 60.8 && p.longitude <= 77.9;

  static const String outsideAreaMessage =
      'Your location is outside Pakistan, where this service runs. Search for an address or drop a pin on the map instead.';

  /// Returns null when location is usable, otherwise a message to show the user.
  static Future<String?> ensurePermission() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        return 'Turn on location (GPS) on your device.';
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied) {
        return 'Location permission was denied. Open Settings > Apps > PRYDER > Permissions > Location and allow location access.';
      }
      if (permission == LocationPermission.deniedForever) {
        return 'Location permission is blocked. Open Settings > Apps > PRYDER > Permissions > Location and allow location access. On Samsung, also turn on Use precise location.';
      }
      return null;
    } catch (error, stack) {
      debugPrint('PRYDER location permission check failed: $error\\n$stack');
      return 'PRYDER could not check location permission. Restart the app, check Location is enabled, and try again.';
    }
  }

  /// Requests the platform's always/background permission for a driver who is going online.
  static Future<String?> ensureBackgroundPermission() async {
    if (kIsWeb || (defaultTargetPlatform != TargetPlatform.android && defaultTargetPlatform != TargetPlatform.iOS)) return null;
    final basic = await ensurePermission();
    if (basic != null) return basic;
    try {
      var permission = await Geolocator.checkPermission();
      // Android 11+ requires the user to grant Allow all the time from app settings.
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.deniedForever) {
        return 'Location permission is blocked. Open Settings > Apps > PRYDER > Permissions > Location. Allow location access, then return to PRYDER.';
      }
      if (permission != LocationPermission.always) {
        if (defaultTargetPlatform == TargetPlatform.android) {
          return 'To go online, open Settings > Apps > PRYDER > Permissions > Location and select Allow all the time. On Samsung phones, turn on Use precise location too. Then return to PRYDER and tap Go Online again.';
        }
        return 'Background location is required while you are online. Open PRYDER app settings and choose Always, then return and try again.';
      }
      return null;
    } catch (error, stack) {
      debugPrint('PRYDER background location permission check failed: $error\\n$stack');
      return 'PRYDER could not verify background location permission. Open Settings > Apps > PRYDER > Permissions > Location and check the setting.';
    }
  }

  static Future<bool> openSettings() => Geolocator.openAppSettings();

  /// The device's current position, or an error message explaining why not.
  static Future<({LatLng? point, String? error})> current() async {
    final problem = await ensurePermission();
    if (problem != null) return (point: null, error: problem);
    try {
      final p = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 15),
        ),
      );
      final point = LatLng(p.latitude, p.longitude);
      if (!inServiceArea(point)) return (point: null, error: outsideAreaMessage);
      return (point: point, error: null);
    } catch (error, stack) {
      debugPrint('PRYDER getCurrentPosition failed: $error\\n$stack');
      return (point: null, error: 'GPS could not get a fix. Check that Location and Use precise location are on, then retry outdoors.');
    }
  }

  /// A stream of positions. On mobile, [background] enables OS-approved background tracking.
  static Stream<LatLng> stream({bool background = false}) {
    LocationSettings settings;
    if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
      settings = AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: background ? 0 : 15,
        intervalDuration: const Duration(seconds: 10),
        foregroundNotificationConfig: background
            ? const ForegroundNotificationConfig(
                notificationTitle: 'Ride app — location sharing active',
                notificationText: 'Your location is shared with the platform while you are online.',
                enableWakeLock: true,
              )
            : null,
      );
    } else if (!kIsWeb && defaultTargetPlatform == TargetPlatform.iOS) {
      settings = AppleSettings(
        accuracy: LocationAccuracy.high,
        activityType: ActivityType.automotiveNavigation,
        distanceFilter: background ? 0 : 15,
        pauseLocationUpdatesAutomatically: !background,
        showBackgroundLocationIndicator: background,
      );
    } else {
      settings = const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 15);
    }
    return Geolocator.getPositionStream(locationSettings: settings)
        .map((p) => LatLng(p.latitude, p.longitude));
  }
}
