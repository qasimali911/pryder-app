import 'dart:async';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Plays the PRYDER ride alert sound *inside* the app, so a driver with the app open always hears
/// a new ride request. (`SystemSound.play` does nothing on most Android phones, which is why the
/// old alert was silent.) Background alerts use the notification sound in push.dart instead.
class AlertSound {
  AlertSound._();
  static final AlertSound instance = AlertSound._();

  AudioPlayer? _player;
  Timer? _repeat;

  /// Rings [times] times, [every] apart, until [stopRinging] is called (accept, decline, no more requests).
  void startRinging({int times = 3, Duration every = const Duration(seconds: 4)}) {
    stopRinging();
    var played = 0;
    _playOnce();
    played++;
    if (times <= 1) return;
    _repeat = Timer.periodic(every, (timer) {
      _playOnce();
      played++;
      if (played >= times) timer.cancel();
    });
  }

  void stopRinging() {
    _repeat?.cancel();
    _repeat = null;
    _player?.stop().catchError((_) {});
  }

  Future<void> _playOnce() async {
    HapticFeedback.heavyImpact();
    try {
      final player = _player ??= AudioPlayer();
      await player.stop();
      await player.play(AssetSource('pryder_ride_alert.wav'), volume: 1.0);
    } catch (e) {
      // Never let a sound problem break the screen; fall back to the system beep.
      debugPrint('PRYDER alert sound failed: $e');
      SystemSound.play(SystemSoundType.alert);
    }
  }
}
