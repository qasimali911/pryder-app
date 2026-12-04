import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// Device-local notifications. This mode intentionally uses no Firebase/FCM.
/// Alerts are generated while PRYDER is running and receiving its Render WebSocket events.
class PushService {
  static const String _rideChannelId = 'pryder_ride_alerts_v2';
  static const String _rideChannelName = 'PRYDER Ride Alerts';
  static const String _approachChannelId = 'pryder_approach_v2';
  static const String _approachChannelName = 'PRYDER Driver Approaching';

  static final FlutterLocalNotificationsPlugin _local = FlutterLocalNotificationsPlugin();
  static bool _ready = false;

  static Future<void> init() async {
    if (kIsWeb || _ready) return;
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
      _ready = true;
    } catch (e) {
      debugPrint('PRYDER local notifications could not initialize: $e');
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
    if (!_ready) await init();
    if (!_ready) return false;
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

  static Future<void> unregister() async {
    // There is no remote token to unregister in local-notification mode.
  }
}
