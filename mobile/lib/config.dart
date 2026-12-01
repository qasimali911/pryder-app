import 'package:flutter/foundation.dart' show defaultTargetPlatform, kIsWeb, TargetPlatform;

class AppConfig {
  /// Override at build time to point at a real phone or a deployed server:
  ///   flutter run --dart-define=API_URL=http://192.168.1.20:3000
  static const String _override = String.fromEnvironment('API_URL');

  /// Where the backend runs. Picked automatically for local development:
  ///  - Chrome (web) and iOS simulator: http://localhost:3000
  ///  - Android emulator:               http://10.0.2.2:3000  (the emulator's alias for your computer)
  static String get baseUrl {
    if (_override.isNotEmpty) return _override;
    if (kIsWeb || defaultTargetPlatform == TargetPlatform.iOS) return 'http://localhost:3000';
    return 'http://10.0.2.2:3000';
  }

  /// WebSocket address of the same server (ws:// for http://, wss:// for https://).
  static String get wsUrl {
    final u = Uri.parse(baseUrl);
    return u.replace(scheme: u.scheme == 'https' ? 'wss' : 'ws', path: '/ws').toString();
  }

  /// How often screens poll while the live connection is down. With it up, polling is only a slow safety net.
  static const Duration pollInterval = Duration(seconds: 3);
  static const Duration safetyPollInterval = Duration(seconds: 30);

  /// Identifies this app to OpenStreetMap's tile servers (required by their usage policy).
  static const String tileUserAgent = 'com.example.ride_app';

  /// OpenStreetMap's public tiles are fine for development and small pilots only.
  /// For a real launch use a paid tile provider (MapTiler, Stadia, Mapbox, Geoapify...)
  /// and replace this URL template.
  static const String tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
}
