import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter/services.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'api.dart';
import 'realtime.dart';

/// Ride alerts through local notifications and Firebase Cloud Messaging.
/// Native Android overlay handling is added for high-priority new_request data messages.
class PushService {
  static const _fbApiKey = String.fromEnvironment('FIREBASE_API_KEY');
  static const _fbAppId = String.fromEnvironment('FIREBASE_APP_ID');
  static const _fbSenderId = String.fromEnvironment('FIREBASE_MESSAGING_SENDER_ID');
  static const _fbProjectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
  static bool get firebaseConfigured =>
      _fbApiKey.isNotEmpty && _fbAppId.isNotEmpty && _fbSenderId.isNotEmpty && _fbProjectId.isNotEmpty;

  static bool remoteActive = false;
  static final ValueNotifier<String> status = ValueNotifier<String>('Checking background alerts…');
  static void _setStatus(String value) => status.value = value;
  static String? _token;
  static bool _listening = false;
  static bool _floatingListening = false;

  static const String _rideChannelId = 'pryder_ride_alerts_v3';
  static const String _rideChannelName = 'PRYDER Ride Alerts';
  static const String _approachChannelId = 'pryder_approach_v2';
  static const String _approachChannelName = 'PRYDER Driver Approaching';
  static const String _callChannelId = 'pryder_private_calls';

  static final FlutterLocalNotificationsPlugin _local = FlutterLocalNotificationsPlugin();
  static const MethodChannel _floatingChannel = MethodChannel('pryder/floating_ride');
  static const MethodChannel _keepAliveChannel = MethodChannel('pryder/keep_alive');
  static bool _ready = false;

  static Future<void> init() async {
    if (kIsWeb) {
      _setStatus('OFF: background alerts are not available in a web browser');
      return;
    }
    await _initLocal();
    await _initFloatingActionBridge();
    await _registerRemote();
  }

  static Future<void> _initFloatingActionBridge() async {
    if (defaultTargetPlatform != TargetPlatform.android || _floatingListening) return;
    _floatingListening = true;
    Future<void> handle(Map<dynamic, dynamic>? data) async {
      if (data == null) return;
      final action = data['action']?.toString();
      final rideId = data['rideId']?.toString();
      if (rideId == null || rideId.isEmpty) return;
      try {
        if (action == 'accept') {
          await Api.acceptRide(rideId);
        } else if (action == 'reject') {
          await Api.declineRide(rideId);
        } else {
          return;
        }
        Realtime.instance.nudge();
      } catch (e) {
        debugPrint('PRYDER floating ride action failed: $e');
        Realtime.instance.nudge();
      }
    }

    _floatingChannel.setMethodCallHandler((call) async {
      if (call.method == 'onOverlayRideAction') {
        await handle(call.arguments is Map ? Map<dynamic, dynamic>.from(call.arguments as Map) : null);
      }
    });

    // If Android had to recreate the app process after the driver tapped the overlay,
    // recover the action from the launch Intent once Flutter is ready.
    try {
      final initial = await _keepAliveChannel.invokeMapMethod<dynamic, dynamic>('takeInitialOverlayAction');
      await handle(initial);
    } catch (_) {
      // The app may have been opened normally; no initial overlay action is expected.
    }
  }

  static Future<void> _initLocal() async {
    if (_ready) return;
    try {
      const settings = InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(requestAlertPermission: true, requestBadgePermission: true, requestSoundPermission: true),
      );
      await _local.initialize(settings, onDidReceiveNotificationResponse: (_) {});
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

  static Future<void> _registerRemote() async {
    if (!firebaseConfigured) {
      _setStatus('OFF: this app was built without the Firebase values. Rebuild with all four FIREBASE_ settings.');
      return;
    }
    if (defaultTargetPlatform != TargetPlatform.android && defaultTargetPlatform != TargetPlatform.iOS) {
      _setStatus('OFF: not supported on this device');
      return;
    }
    try {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(
          options: const FirebaseOptions(apiKey: _fbApiKey, appId: _fbAppId, messagingSenderId: _fbSenderId, projectId: _fbProjectId),
        );
      }
      final messaging = FirebaseMessaging.instance;
      final permission = await messaging.requestPermission();
      if (permission.authorizationStatus == AuthorizationStatus.denied) {
        remoteActive = false;
        _setStatus('OFF: notifications are blocked. Open phone Settings > Apps > PRYDER > Notifications and turn them on.');
        return;
      }
      final token = await messaging.getToken();
      if (token == null) {
        remoteActive = false;
        _setStatus('OFF: Google gave this phone no push token. Check the internet connection and Google Play services.');
        return;
      }
      _token = token;
      await Api.registerDevice(token, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
      remoteActive = true;
      _setStatus('ON: this phone will ring for new rides even when the app is closed');
      if (!_listening) {
        _listening = true;
        FirebaseMessaging.onMessage.listen((message) {
          Realtime.instance.nudge();
          final type = message.data['type'];
          if (type == 'new_request' || type == 'ride_update' ||
              type == 'support_escalation' || type == 'payment_confirmed') {
            final rideId = message.data['rideId']?.toString() ?? message.messageId ?? 'pryder-update';
            final title = message.notification?.title ?? message.data['title']?.toString() ??
                (type == 'new_request' ? 'New PRYDER ride request' :
                 type == 'payment_confirmed' ? 'Passenger payment confirmed' : 'PRYDER ride update');
            final body = message.notification?.body ?? message.data['body']?.toString() ??
                (type == 'payment_confirmed'
                    ? 'A passenger payment has been verified by PRYDER.'
                    : type == 'new_request'
                        ? 'A nearby rider is requesting a trip.'
                        : 'There is an update to your PRYDER ride.');
            if (type == 'new_request') {
              showNewRide(rideId: rideId, title: title, body: body);
            } else {
              showRideStatus(rideId: rideId, title: title, body: body);
            }
          }
        });
        FirebaseMessaging.onMessageOpenedApp.listen((_) => Realtime.instance.nudge());
        messaging.onTokenRefresh.listen((fresh) async {
          _token = fresh;
          try {
            await Api.registerDevice(fresh, defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android');
          } catch (_) {}
        });
      }
    } catch (e) {
      remoteActive = false;
      final reason = '$e'.replaceAll(RegExp(r'\s+'), ' ');
      _setStatus('OFF: ${reason.length > 110 ? reason.substring(0, 110) : reason}');
      debugPrint('PRYDER push (FCM) is not active: $e');
    }
  }

  static Future<bool> isFloatingOverlayAllowed() async {
    if (defaultTargetPlatform != TargetPlatform.android) return true;
    try { return await _keepAliveChannel.invokeMethod<bool>('canDrawOverlays') ?? false; }
    catch (_) { return false; }
  }

  static Future<void> requestFloatingOverlayPermission() async {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    try { await _keepAliveChannel.invokeMethod<bool>('requestOverlayPermission'); } catch (_) {}
  }

  static Future<bool> showNewRide({required String rideId, required String title, required String body}) {
    return _show(rideId.hashCode, title, body, payload: rideId);
  }

  static Future<void> showRideStatus({required String rideId, required String title, required String body, bool approaching = false}) async {
    await _show(rideId.hashCode ^ title.hashCode, title, body, approaching: approaching, payload: rideId);
  }

  static Future<bool> _show(int id, String title, String body, {bool approaching = false, String? payload}) async {
    if (!_ready) await _initLocal();
    if (!_ready) return false;
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (remoteActive && lifecycle != null && lifecycle != AppLifecycleState.resumed) return true;
    try {
      final android = _local.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      if (android != null && await android.areNotificationsEnabled() == false) {
        await android.requestNotificationsPermission();
        if (await android.areNotificationsEnabled() == false) return false;
      }
    } catch (_) {}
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

  static Future<void> unregister() async {
    final token = _token;
    _token = null;
    remoteActive = false;
    if (token == null) return;
    try { await Api.removeDevice(token); } catch (_) {}
  }
}
