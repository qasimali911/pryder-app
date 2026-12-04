import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'api.dart';
import 'realtime.dart';

/// Ride alerts, in two layers:
///
/// 1. Local notifications (always on). They ring while PRYDER is running, using the
///    ride-alert sound, and are triggered by events from your Render server.
/// 2. Push through Firebase Cloud Messaging (FCM), used ONLY to wake a phone whose app is
///    closed or asleep. Your data and logins stay on Render and Supabase. It switches on only
///    when the four FIREBASE_* values below are given at build time; without them the app
///    works exactly as before. See FIREBASE-SETUP.md.
class PushService {
  // Values from the Firebase console (Project settings > Your apps > Android app).
  static const _fbApiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const _fbAppId = String.fromEnvironment('FIREBASE_APP_ID');
  static const _fbSenderId = String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID');
  static const _fbProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static bool get firebaseConfigured =>
      _fbApiKey.isNotEmpty && _fbAppId.isNotEmpty && _fbSenderId.isNotEmpty && _fbProjectId.isNotEmpty;

  /// True once this phone has a push token registered with the server.
  static bool remoteActive = false;
  static String? _token;
  static bool _listening = false;

  static const String _rideChannelId = 'pryder_ride_alerts_v2';
  static const String _rideChannelName = 'PRYDER Ride Alerts';
  static const String _approachChannelId = 'pryder_approach_v2';
  static const String _approachChannelName = 'PRYDER Driver Approaching';
  // Calls use the default sound; the server names this channel in its push messages.
  static const String _callChannelId = 'pryder_private_calls';

  static final FlutterLocalNotificationsPlugin _local = FlutterLocalNotificationsPlugin();
  static bool _ready = false;

  /// Call after every login. Sets up local alerts once, then (re)registers this phone for push.
  static Future<void> init() async {
    if (kIsWeb) return;
    await _initLocal();
    await _registerRemote();
  }

  static Future<void> _initLocal() async {
    if (_ready) return;
    try {
      const settings = InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(requestAlertPermission: true, requestBadgePermission: true, requestSoundPermission: true),
      );
      await _local.initialize(
        settings,
        onDidReceiveNotificationResponse: (_) {},
      );
      final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      await android?.requestNotificationsPermission();
      await android?.createNotificationChannel(const AndroidNotificationChannel(
        _rideChannelId, _rideChannelName,
        description: 'New ride requests and ride status updates.',
        importance: Importance.max, playSound: true,
        sound: RawResourceAndroidNotificationSound('pryder_ride_alert'),
        enableVibration: true,
      ));
      await android?.createNotificationChannel(const AndroidNotificationChannel(
        _approachChannelId, _approachChannelName,
        description: 'Your driver is approaching the pickup point.',
        importance: Importance.max, playSound: true,
        sound: RawResourceAndroidNotificationSound('pryder_driver_approaching'),
        enableVibration: true,
      ));
      await android?.createNotificationChannel(const AndroidNotificationChannel(
        _callChannelId, 'PRYDER Calls',
        description: 'Incoming in-app calls between rider and driver.',
        importance: Importance.max,
      ));
      _ready = true;
    } catch (e) {
      debugPrint('PRYDER local notifications could not initialize: $e');
    }
  }

  /// Registers this phone's FCM token for the signed-in user. Never throws.
  static Future<void> _registerRemote() async {
    if (!firebaseConfigured || (defaultTargetPlatform != TargetPlatform.android && defaultTargetPlatform != TargetPlatform.iOS)) return;
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(
          options: const FirebaseOptions(apiKey: _fbApiKey, appId: _fbAppId, messagingSenderId: _fbSenderId, projectId: _fbProjectId),
        );
      }
      final messaging = FirebaseMessaging.instance;
      await messaging.requestPermission();
      final token = await messaging.getToken();
      if (token == null) return;
      _token = token;
      await Api.registerDevice(token, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
      remoteActive = true;
      if (!_listening) {
        _listening = true;
        // FCM shows nothing while the app is open: refresh so the screens (and local alerts) react.
        FirebaseMessaging.onMessage.listen((_) => Realtime.instance.nudge());
        FirebaseMessaging.onMessageOpenedApp.listen((_) => Realtime.instance.nudge());
        messaging.onTokenRefresh.listen((fresh) async {
          _token = fresh;
          try {
            await Api.registerDevice(fresh, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
          } catch (_) {/* re-registered on next launch */}
        });
      }
    } catch (e) {
      remoteActive = false;
      debugPrint('PRYDER push (FCM) is not active: $e');
    }
  }

  /// Returns true when the system notification (with its sound) was posted, so callers can
  /// fall back to a plain beep if notifications are blocked on this phone.
  static Future<bool> showNewRide({required String rideId, required String title, required String body}) {
    return _show(rideId.hashCode, title, body, payload: rideId);
  }

  static Future<void> showRideStatus({required String rideId, required String title, required String body, bool approaching = false}) async {
    await _show(rideId.hashCode ^ title.hashCode, title, body, approaching: approaching, payload: rideId);
  }

  static Future<bool> _show(int id, String title, String body, {bool approaching = false, String? payload}) async {
    if (!_ready) await _initLocal();
    if (!_ready) return false;
    // With push active, the system already shows this alert (with sound) when the app is not on screen.
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (remoteActive && lifecycle != null && lifecycle != AppLifecycleState.resumed) return true;
    try {
      final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      if (android != null && await android.areNotificationsEnabled() == false) {
        // Android 13+ lets the user deny notifications; ask again, and give up quietly if still denied.
        await android.requestNotificationsPermission();
        if (await android.areNotificationsEnabled() == false) return false;
      }
    } catch (_) {/* keep going: showing is still attempted below */}
    final channelId = approaching ? _approachChannelId : _rideChannelId;
    final channelName = approaching ? _approachChannelName : _rideChannelName;
    final sound = approaching ? 'pryder_driver_approaching' : 'pryder_ride_alert';
    await _local.show(
      id, title, body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          channelId, channelName,
          importance: Importance.max, priority: Priority.max,
          category: AndroidNotificationCategory.message,
          visibility: NotificationVisibility.public,
          playSound: true,
          sound: RawResourceAndroidNotificationSound(sound),
          enableVibration: true,
          ticker: title,
        ),
        iOS: const DarwinNotificationDetails(presentAlert: true, presentBadge: true, presentSound: true),
      ),
      payload: payload,
    );
    return true;
  }

  /// Stops pushes for this user on this phone. Call while the login token is still valid.
  static Future<void> unregister() async {
    final token = _token;
    _token = null;
    remoteActive = false;
    if (token == null) return;
    try {
      await Api.removeDevice(token);
    } catch (_) {/* the server also drops dead tokens by itself */}
  }
}
