import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import 'api.dart';
import 'realtime.dart';

/// Push notifications through Firebase Cloud Messaging, so drivers hear about new requests
/// (and riders about their driver) even when the app is closed or in the background.
///
/// This is optional. Until you pass your Firebase values, it does nothing and the app still gets
/// instant updates through the live connection while it is open. See the README, "Push notifications".
///
///   flutter run --dart-define=FIREBASE_API_KEY=... --dart-define=FIREBASE_APP_ID=...
///               --dart-define=FIREBASE_SENDER_ID=... --dart-define=FIREBASE_PROJECT_ID=...
class PushService {
  static const String _apiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const String _appId = String.fromEnvironment('FIREBASE_APP_ID');
  static const String _senderId = String.fromEnvironment('FIREBASE_SENDER_ID');
  static const String _projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');

  /// Push is available on Android and iOS once the four Firebase values are provided.
  static bool get configured =>
      !kIsWeb && _apiKey.isNotEmpty && _appId.isNotEmpty && _senderId.isNotEmpty && _projectId.isNotEmpty;

  static bool _ready = false;
  static String? _token;
  static StreamSubscription<String>? _refreshSub;
  static StreamSubscription<RemoteMessage>? _foregroundSub;
  static StreamSubscription<RemoteMessage>? _openedSub;

  /// Asks for notification permission, gets this phone's token and gives it to the server.
  /// Call after login. Safe to call repeatedly, and it never throws.
  static Future<void> init() async {
    if (!configured || _ready) return;
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(
          options: const FirebaseOptions(
            apiKey: _apiKey,
            appId: _appId,
            messagingSenderId: _senderId,
            projectId: _projectId,
          ),
        );
      }
      final messaging = FirebaseMessaging.instance;
      final settings = await messaging.requestPermission();
      if (settings.authorizationStatus == AuthorizationStatus.denied) return;

      final token = await messaging.getToken();
      if (token == null) return;
      _ready = true;
      await _register(token);

      _refreshSub = messaging.onTokenRefresh.listen(_register);
      // While the app is open the live connection already updates the screens. A push that
      // arrives anyway simply makes them refresh once more.
      _foregroundSub = FirebaseMessaging.onMessage.listen((_) => Realtime.instance.nudge());
      _openedSub = FirebaseMessaging.onMessageOpenedApp.listen((_) => Realtime.instance.nudge());
    } catch (e) {
      debugPrint('Push notifications not started: $e');
    }
  }

  static Future<void> _register(String token) async {
    _token = token;
    try {
      await Api.registerDevice(token, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
    } on ApiException catch (e) {
      debugPrint('Could not register this phone for push: $e');
    }
  }

  /// Stops notifications for the logged-in account. Call on logout, while the login token is still valid.
  static Future<void> unregister() async {
    if (!_ready) return;
    final token = _token;
    _ready = false;
    _token = null;
    await _refreshSub?.cancel();
    await _foregroundSub?.cancel();
    await _openedSub?.cancel();
    _refreshSub = _foregroundSub = _openedSub = null;
    try {
      if (token != null) await Api.removeDevice(token);
      await FirebaseMessaging.instance.deleteToken(); // the next account on this phone gets a new token
    } catch (_) {}
  }
}
