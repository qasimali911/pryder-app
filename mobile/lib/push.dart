import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'api.dart';
import 'realtime.dart';

/// FCM push plus a high-importance Android ride-alert channel. FCM displays
/// notification messages while the app is backgrounded/terminated; the local
/// notification plugin displays the same distinctive alert while foregrounded.
class PushService {
  static const String _apiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const String _appId = String.fromEnvironment('FIREBASE_APP_ID');
  static const String _senderId = String.fromEnvironment('FIREBASE_SENDER_ID');
  static const String _projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');

  static const String _channelId = 'pryder_ride_requests';
  static const String _channelName = 'PRYDER Ride Requests';
  static const String _channelDescription = 'Urgent alerts for nearby ride requests while you are online.';
  static const String _approachChannelId = 'pryder_driver_approaching';
  static const String _approachChannelName = 'PRYDER Driver Approaching';
  static const String _callChannelId = 'pryder_private_calls';
  static const String _callChannelName = 'PRYDER Private Calls';

  static bool get configured =>
      !kIsWeb && _apiKey.isNotEmpty && _appId.isNotEmpty && _senderId.isNotEmpty && _projectId.isNotEmpty;

  static final FlutterLocalNotificationsPlugin _local = FlutterLocalNotificationsPlugin();
  static bool _ready = false;
  static String? _token;
  static StreamSubscription<String>? _refreshSub;
  static StreamSubscription<RemoteMessage>? _foregroundSub;
  static StreamSubscription<RemoteMessage>? _openedSub;

  /// Asks permission, creates the sound channel, gets this phone's token and registers it.
  /// Call after login. Safe to call repeatedly; never blocks sign-in on push setup failure.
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

      await _initializeLocalNotifications();
      final messaging = FirebaseMessaging.instance;
      final settings = await messaging.requestPermission(alert: true, badge: true, sound: true);
      if (settings.authorizationStatus == AuthorizationStatus.denied) {
        debugPrint('PRYDER push notifications were denied by the user.');
        return;
      }

      // Ask Android to display heads-up alerts and use the custom channel sound.
      await messaging.setForegroundNotificationPresentationOptions(alert: true, badge: true, sound: true);
      final token = await messaging.getToken();
      if (token == null) return;
      _ready = true;
      await _register(token);

      _refreshSub = messaging.onTokenRefresh.listen(_register);
      _foregroundSub = FirebaseMessaging.onMessage.listen(_handleForegroundMessage);
      _openedSub = FirebaseMessaging.onMessageOpenedApp.listen((_) => Realtime.instance.nudge());
      final initialMessage = await messaging.getInitialMessage();
      if (initialMessage != null) Realtime.instance.nudge();
    } catch (e) {
      debugPrint('Push notifications not started: $e');
    }
  }

  static Future<void> _initializeLocalNotifications() async {
    const initialization = InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      iOS: DarwinInitializationSettings(),
    );
    await _local.initialize(
      initialization,
      onDidReceiveNotificationResponse: (_) => Realtime.instance.nudge(),
    );

    final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(
      const AndroidNotificationChannel(
        _channelId,
        _channelName,
        description: _channelDescription,
        importance: Importance.max,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('pryder_ride_alert'),
        enableVibration: true,
      ),
    );
    await android?.createNotificationChannel(
      const AndroidNotificationChannel(
        _approachChannelId,
        _approachChannelName,
        description: 'A distinct alert when your assigned driver is close to pickup.',
        importance: Importance.max,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('pryder_driver_approaching'),
        enableVibration: true,
      ),
    );
    await android?.createNotificationChannel(
      const AndroidNotificationChannel(
        _callChannelId,
        _callChannelName,
        description: 'Incoming rider-driver internet voice calls.',
        importance: Importance.max,
        playSound: true,
        enableVibration: true,
      ),
    );
  }

  static Future<void> _handleForegroundMessage(RemoteMessage message) async {
    Realtime.instance.nudge();
    if (message.data['type'] == 'ride_call') {
      await _local.show(
        message.hashCode,
        message.notification?.title ?? 'Incoming PRYDER call',
        message.notification?.body ?? 'Open your active ride and tap Private call to answer.',
        const NotificationDetails(
          android: AndroidNotificationDetails(
            _callChannelId,
            _callChannelName,
            importance: Importance.max,
            priority: Priority.max,
            category: AndroidNotificationCategory.call,
            playSound: true,
            enableVibration: true,
          ),
          iOS: DarwinNotificationDetails(presentAlert: true, presentBadge: true, presentSound: true),
        ),
        payload: message.data['rideId'],
      );
      return;
    }
    if (message.data['type'] == 'driver_approaching') {
      // iOS foreground presentation is already enabled above; APNs supplies the
      // bundled custom sound there. Avoid showing a duplicate local notification.
      if (!kIsWeb && defaultTargetPlatform == TargetPlatform.iOS) return;
      await _local.show(
        message.hashCode,
        message.notification?.title ?? 'Your driver is approaching',
        message.notification?.body ?? 'Your driver is less than 500 metres from your pickup location.',
        const NotificationDetails(
          android: AndroidNotificationDetails(
            _approachChannelId,
            _approachChannelName,
            importance: Importance.max,
            priority: Priority.max,
            visibility: NotificationVisibility.public,
            playSound: true,
            sound: RawResourceAndroidNotificationSound('pryder_driver_approaching'),
            enableVibration: true,
            category: AndroidNotificationCategory.navigation,
          ),
          iOS: DarwinNotificationDetails(presentAlert: true, presentBadge: true, presentSound: true, sound: 'pryder_driver_approaching.wav'),
        ),
        payload: message.data['rideId'],
      );
      return;
    }
    // Render ride acceptance, fare negotiation, arrival, cancellation and
    // completion updates while foregrounded; Android handles notification
    // payload display automatically when this app is backgrounded.
    final type = message.data['type'];
    if (type != 'new_request' && type != 'ride_update' && type != 'support_escalation' && type != 'payment_confirmed') return;

    final title = message.notification?.title ??
        (type == 'new_request' ? 'New PRYDER ride request' : type == 'payment_confirmed' ? 'Passenger payment confirmed' : 'PRYDER ride update');
    final body = message.notification?.body ??
        (type == 'new_request'
            ? 'A nearby rider is requesting a trip. Tap to view the request.'
            : type == 'payment_confirmed' ? 'A passenger payment has been verified by PRYDER.' : 'There is an update to your PRYDER ride. Tap to view it.');
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId,
        _channelName,
        channelDescription: _channelDescription,
        importance: Importance.max,
        priority: Priority.max,
        visibility: NotificationVisibility.public,
        playSound: true,
        sound: RawResourceAndroidNotificationSound('pryder_ride_alert'),
        enableVibration: true,
        category: AndroidNotificationCategory.message,
        ticker: 'New PRYDER ride request',
      ),
      iOS: DarwinNotificationDetails(presentAlert: true, presentBadge: true, presentSound: true),
    );
    final id = DateTime.now().millisecondsSinceEpoch.remainder(2147483647);
    await _local.show(id, title, body, details, payload: message.data['rideId']);
  }

  static Future<void> _register(String token) async {
    _token = token;
    try {
      await Api.registerDevice(token, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
    } on ApiException catch (e) {
      debugPrint('Could not register this phone for push: $e');
    }
  }

  /// Stops notifications for the logged-in account. Call on logout while the auth token is valid.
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
      await FirebaseMessaging.instance.deleteToken();
    } catch (_) {}
  }
}
