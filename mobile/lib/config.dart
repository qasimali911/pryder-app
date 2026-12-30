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
  /// During an active ride the rider polls this often even when realtime is up:
  /// driver GPS is not guaranteed to arrive as a realtime event, and a 30s
  /// safety poll made the marker/ETA look frozen (GPS 10-22s old in testing).
  static const Duration activeRidePollInterval = Duration(seconds: 3);
  /// Driver location push cadence while online / on an active ride.
  static const Duration driverLocationPushInterval = Duration(seconds: 2);

  /// Identifies this app to OpenStreetMap's tile servers (required by their usage policy).
  static const String tileUserAgent = 'com.pryder.app';

  /// Mapbox public token (pk.…), supplied at build time, never committed:
  /// flutter build apk --release --dart-define=MAPBOX_PUBLIC_TOKEN=pk.YOUR_TOKEN
  /// Use a public token restricted in the Mapbox dashboard; never a secret (sk.…) token.
  /// Without it the app falls back to OpenStreetMap tiles, so dev builds still work.
  static const String _mapboxPublicToken = String.fromEnvironment('MAPBOX_PUBLIC_TOKEN');

  static bool get usesMapboxTiles => _mapboxPublicToken.isNotEmpty;

  /// Public token for the native Mapbox SDK (same dart-define, never committed).
  static String get mapboxPublicToken => _mapboxPublicToken;

  /// Native SDK style matching auto light/dark theme.
  static String mapboxStyleUri({bool dark = false}) =>
      dark ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/streets-v12';

  /// Mapbox style matching the app theme — Streets (light) by day, Dark at
  /// night — via the Static Tiles API, rendered by the existing flutter_map
  /// TileLayer. The token is passed through TileLayer additionalOptions, not
  /// baked into this template. Without a token both themes use OpenStreetMap.
  static String tileUrlFor(String mapboxToken, {bool dark = false}) => mapboxToken.isEmpty
      ? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
      : 'https://api.mapbox.com/styles/v1/mapbox/${dark ? 'dark-v11' : 'streets-v12'}/tiles/256/{z}/{x}/{y}@2x?access_token={accessToken}';

  static String tileUrl({bool dark = false}) => tileUrlFor(_mapboxPublicToken, dark: dark);

  static Map<String, String> get tileAdditionalOptions =>
      usesMapboxTiles ? {'accessToken': _mapboxPublicToken} : const {};

  /// Attribution required by the tile provider in use.
  static String tileAttributionFor(String mapboxToken) =>
      mapboxToken.isEmpty ? '© OpenStreetMap contributors' : '© Mapbox © OpenStreetMap contributors';

  static String get tileAttribution => tileAttributionFor(_mapboxPublicToken);

  static String get tileAttributionUrl => usesMapboxTiles
      ? 'https://www.mapbox.com/about/maps/'
      : 'https://www.openstreetmap.org/copyright';
}
