import 'package:flutter/foundation.dart' show defaultTargetPlatform, kIsWeb, kReleaseMode, TargetPlatform;

class AppConfig {
  /// REQUIRED for production web/APK builds. Example:
  /// flutter build apk --release --dart-define=API_URL=https://YOUR-SERVICE.onrender.com
  /// Never point this at the Supabase project URL: this app calls the PRYDER Node API.
  static const String _override = String.fromEnvironment('API_URL');

  /// Localhost fallbacks are allowed only in debug builds. A release build without
  /// API_URL fails clearly instead of silently timing out against localhost.
  static String get baseUrl {
    if (_override.isNotEmpty) return _override.replaceAll(RegExp(r'/+$'), '');
    if (kReleaseMode) {
      throw StateError('PRYDER API_URL is missing. Rebuild with --dart-define=API_URL=https://YOUR-BACKEND-HOST');
    }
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
