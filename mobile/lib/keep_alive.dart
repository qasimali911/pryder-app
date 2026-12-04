import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Helps Android keep PRYDER running while a driver is online: battery-optimisation
/// exemption plus a pointer to the phone's own "autostart / background" settings.
/// Android only; every call is a harmless no-op elsewhere.
class KeepAlive {
  static const _channel = MethodChannel('pryder/keep_alive');
  static const _askedKey = 'keep_alive_asked';
  static const _maxAsks = 3;

  static bool get _android => !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  static Future<bool> isExempt() async {
    if (!_android) return true;
    try {
      return await _channel.invokeMethod<bool>('isIgnoringBatteryOptimizations') ?? true;
    } catch (_) {
      return true; // cannot tell: do not nag
    }
  }

  static Future<void> requestExemption() async {
    if (!_android) return;
    try { await _channel.invokeMethod<bool>('requestIgnoreBatteryOptimizations'); } catch (_) {}
  }

  static Future<void> openAppSettings() async {
    if (!_android) return;
    try { await _channel.invokeMethod<bool>('openAppSettings'); } catch (_) {}
  }

  /// Shown when a driver goes online. Asks at most [_maxAsks] times, and never once exempt.
  static Future<void> offerWhenGoingOnline(BuildContext context) async {
    if (!_android || await isExempt()) return;
    final prefs = await SharedPreferences.getInstance();
    final asked = prefs.getInt(_askedKey) ?? 0;
    if (asked >= _maxAsks || !context.mounted) return;
    await prefs.setInt(_askedKey, asked + 1);
    await showKeepRunningDialog(context);
  }

  static Future<void> showKeepRunningDialog(BuildContext context) async {
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Keep PRYDER running'),
        content: const SingleChildScrollView(
          child: Text(
            'So you do not miss ride requests while online, allow PRYDER to run in the background.\n\n'
            '1. Tap "Allow" and choose Allow on the next screen.\n'
            '2. Keep the "You are online" notification showing.\n'
            '3. On Xiaomi, Oppo, Vivo, Realme, Infinix or Tecno phones, also open the app settings and turn on Autostart and set Battery to "No restrictions".',
            style: TextStyle(height: 1.4),
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Later')),
          TextButton(onPressed: () async { Navigator.pop(ctx); await openAppSettings(); }, child: const Text('App settings')),
          FilledButton(onPressed: () async { Navigator.pop(ctx); await requestExemption(); }, child: const Text('Allow')),
        ],
      ),
    );
  }
}
