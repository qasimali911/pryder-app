import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'api.dart';
import 'config.dart';

/// "Something changed". Screens react by fetching the fresh state over the normal API,
/// so a missed message can never leave the app showing wrong data.
class RealtimeEvent {
  /// ride_update, requests_changed, connected (just (re)connected) or nudge (a push arrived / app resumed).
  final String type;
  final String? rideId;
  const RealtimeEvent(this.type, [this.rideId]);
}

/// A live connection to the server (WebSocket) that stays open while the user is logged in.
/// It reconnects by itself with a growing delay, and the screens fall back to slow polling
/// whenever [connected] is false.
class Realtime with WidgetsBindingObserver {
  Realtime._();
  static final Realtime instance = Realtime._();

  final ValueNotifier<bool> connected = ValueNotifier<bool>(false);
  final StreamController<RealtimeEvent> _controller = StreamController<RealtimeEvent>.broadcast();
  Stream<RealtimeEvent> get events => _controller.stream;

  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _sub;
  Timer? _retryTimer;
  Timer? _heartbeat;
  int _attempt = 0;
  bool _wanted = false;
  bool _observing = false;
  DateTime _lastSeen = DateTime.now();

  /// Opens the connection (safe to call more than once). Call after login.
  void start() {
    _wanted = true;
    if (!_observing) {
      WidgetsBinding.instance.addObserver(this);
      _observing = true;
    }
    if (_channel == null) _connect();
  }

  /// Closes the connection. Call on logout.
  void stop() {
    _wanted = false;
    _retryTimer?.cancel();
    _attempt = 0;
    _teardown();
  }

  /// Asks every screen to refresh now (a push notification arrived, or the app came back to the front).
  void nudge() => _controller.add(const RealtimeEvent('nudge'));

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed || !_wanted) return;
    // Phones drop sockets while the app sleeps: reconnect right away instead of waiting for the timer.
    if (!connected.value) {
      _retryTimer?.cancel();
      _teardown();
      _connect();
    }
    nudge();
  }

  Future<void> _connect() async {
    if (!_wanted || Api.token == null) return;
    _teardown();
    final WebSocketChannel channel;
    try {
      channel = WebSocketChannel.connect(Uri.parse(AppConfig.wsUrl));
      _channel = channel;
      await channel.ready;
    } catch (_) {
      _channel = null;
      _scheduleRetry();
      return;
    }
    if (!_wanted || !identical(_channel, channel)) {
      channel.sink.close(); // replaced or stopped while connecting
      return;
    }
    _lastSeen = DateTime.now();
    channel.sink.add(jsonEncode({'type': 'auth', 'token': Api.token}));
    _sub = channel.stream.listen(
      _onMessage,
      onDone: () => _onClosed(channel),
      onError: (_) => _onClosed(channel),
      cancelOnError: true,
    );
    _heartbeat = Timer.periodic(const Duration(seconds: 25), (_) => _beat(channel));
  }

  void _onMessage(dynamic data) {
    _lastSeen = DateTime.now();
    if (data is! String) return;
    Map<String, dynamic>? msg;
    try {
      final decoded = jsonDecode(data);
      if (decoded is Map<String, dynamic>) msg = decoded;
    } catch (_) {
      return;
    }
    if (msg == null) return;
    final type = msg['type'];
    if (type is! String || type == 'pong') return;
    if (type == 'ready') {
      _attempt = 0;
      connected.value = true;
      // Anything could have happened while we were disconnected: refresh once.
      _controller.add(const RealtimeEvent('connected'));
      return;
    }
    _controller.add(RealtimeEvent(type, msg['rideId'] as String?));
  }

  void _beat(WebSocketChannel channel) {
    if (!identical(_channel, channel)) return;
    // Nothing (not even a pong) for a long time: the connection is dead even if the OS has not noticed.
    if (DateTime.now().difference(_lastSeen) > const Duration(seconds: 70)) {
      _onClosed(channel);
      return;
    }
    try {
      channel.sink.add('{"type":"ping"}');
    } catch (_) {
      _onClosed(channel);
    }
  }

  void _onClosed(WebSocketChannel channel) {
    if (!identical(_channel, channel)) return;
    _teardown();
    if (_wanted) _scheduleRetry();
  }

  void _scheduleRetry() {
    _retryTimer?.cancel();
    if (!_wanted) return;
    final seconds = (1 << (_attempt < 5 ? _attempt : 5)).clamp(1, 30);
    _attempt++;
    _retryTimer = Timer(Duration(seconds: seconds), _connect);
  }

  void _teardown() {
    _sub?.cancel();
    _sub = null;
    _heartbeat?.cancel();
    _heartbeat = null;
    final channel = _channel;
    _channel = null;
    if (channel != null) {
      try {
        channel.sink.close();
      } catch (_) {}
    }
    if (connected.value) {
      connected.value = false;
    }
  }
}
