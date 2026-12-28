import 'dart:async';

import 'package:daily_flutter/daily_flutter.dart';
import 'package:flutter/material.dart';
import 'package:permission_handler/permission_handler.dart';

import '../api.dart';
import 'ride_chat_screen.dart';

class RideCallScreen extends StatefulWidget {
  final String rideId;
  final String otherName;
  const RideCallScreen({super.key, required this.rideId, required this.otherName});

  @override
  State<RideCallScreen> createState() => _RideCallScreenState();
}

class _RideCallScreenState extends State<RideCallScreen> {
  CallClient? _client;
  bool _connecting = true;
  bool _otherJoined = false;
  bool _muted = false;
  bool _ending = false;
  String? _error;
  StreamSubscription<Event>? _events;

  @override
  void initState() { super.initState(); _connect(); }

  Future<void> _connect() async {
    try {
      final permission = await Permission.microphone.request();
      if (!permission.isGranted) throw Exception('Microphone permission is required for a private voice call.');
      final credentials = await Api.startOrJoinRideCall(widget.rideId);
      final url = credentials['url'] as String?;
      final token = credentials['token'] as String?;
      if (url == null || token == null) throw Exception('PRYDER could not prepare the secure call.');
      final client = await CallClient.create();
      _client = client;
      // Listen BEFORE join: previously events were ignored, so the screen
      // said "connected" even when alone in the room or after a Daily
      // error. Now it shows waiting until the other participant joins and
      // surfaces the SDK error text for a screenshot.
      _events = client.events.listen((event) {
        event.whenOrNull(
          participantJoined: (_) { if (mounted) setState(() => _otherJoined = true); },
          participantLeft: (_) { if (mounted) setState(() => _otherJoined = false); },
          error: (message) {
            if (mounted) setState(() { _error = 'Call error: $message'; _connecting = false; });
          },
        );
      });
      await client.setInputsEnabled(camera: false, microphone: true);
      await client.join(url: Uri.parse(url), token: token);
      await client.setIsPublishing(camera: false, microphone: true);
      if (mounted) setState(() => _connecting = false);
    } catch (e) {
      if (mounted) setState(() { _error = e.toString().replaceFirst('Exception: ', ''); _connecting = false; });
    }
  }

  Future<void> _toggleMute() async {
    final next = !_muted;
    try {
      await _client?.setInputsEnabled(camera: false, microphone: !next);
      if (mounted) setState(() => _muted = next);
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Could not change microphone state.')));
    }
  }

  Future<void> _endCall() async {
    if (_ending) return;
    setState(() => _ending = true);
    try { await Api.endRideCall(widget.rideId); } catch (_) {}
    try { await _client?.leave(); } catch (_) {}
    try { await _client?.dispose(); } catch (_) {}
    _client = null;
    if (mounted) Navigator.of(context).pop();
  }

  @override
  void dispose() {
    _events?.cancel();
    final client = _client;
    if (client != null) {
      unawaited(client.leave().catchError((_) {}));
      unawaited(client.dispose().catchError((_) {}));
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('PRYDER private call'), automaticallyImplyLeading: false),
    body: SafeArea(child: Center(child: Padding(
      padding: const EdgeInsets.all(28),
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        CircleAvatar(radius: 42, child: Icon(Icons.person, size: 44, color: Theme.of(context).colorScheme.onPrimaryContainer)),
        const SizedBox(height: 18),
        Text(widget.otherName, style: Theme.of(context).textTheme.headlineSmall),
        const SizedBox(height: 8),
        if (_connecting) const Text('Connecting securely…')
        else if (_error != null) Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: Theme.of(context).colorScheme.error))
        else Text(_otherJoined ? 'Internet voice call connected' : 'Waiting for the other person to answer…'),
        const SizedBox(height: 34),
        if (_error == null && !_connecting) Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          FilledButton.tonalIcon(onPressed: _toggleMute, icon: Icon(_muted ? Icons.mic_off : Icons.mic), label: Text(_muted ? 'Unmute' : 'Mute')),
          const SizedBox(width: 18),
          FilledButton.icon(style: FilledButton.styleFrom(backgroundColor: Colors.red), onPressed: _ending ? null : _endCall, icon: const Icon(Icons.call_end), label: const Text('End call')),
        ]) else if (_error != null) Column(children: [
          // Graceful fallback: calling needs the Daily voice service set up
          // on the backend; chat always works and numbers stay private.
          FilledButton.icon(
            onPressed: () => Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) =>
              RideChatScreen(rideId: widget.rideId, otherName: widget.otherName))),
            icon: const Icon(Icons.chat_bubble_outline),
            label: const Text('Use ride chat instead'),
          ),
          const SizedBox(height: 12),
          OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Back to ride')),
        ]),
        const SizedBox(height: 22),
        const Text('Your phone numbers are never shared. This call uses the internet and may use mobile data.', textAlign: TextAlign.center),
      ]),
    ))),
  );
}
