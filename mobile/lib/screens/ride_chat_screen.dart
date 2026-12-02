import 'dart:async';
import 'package:flutter/material.dart';
import '../api.dart';
import '../state.dart';

class RideChatScreen extends StatefulWidget {
  final String rideId;
  final String otherName;
  const RideChatScreen({super.key, required this.rideId, required this.otherName});

  @override
  State<RideChatScreen> createState() => _RideChatScreenState();
}

class _RideChatScreenState extends State<RideChatScreen> {
  final _text = TextEditingController();
  final _scroll = ScrollController();
  Timer? _timer;
  List<Map<String, dynamic>> _messages = [];
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 3), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _text.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final rows = await Api.rideMessages(widget.rideId);
      if (!mounted) return;
      final changed = rows.length != _messages.length;
      setState(() { _messages = rows; _error = null; });
      if (changed) WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent,
          duration: const Duration(milliseconds: 180), curve: Curves.easeOut);
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _send() async {
    final message = _text.text.trim();
    if (message.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await Api.sendRideMessage(widget.rideId, message);
      _text.clear();
      await _load();
    } on ApiException catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Text('Ride chat'),
      Text(widget.otherName, style: Theme.of(context).textTheme.bodySmall),
    ])),
    body: SafeArea(child: Column(children: [
      Container(width: double.infinity, padding: const EdgeInsets.all(10),
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        child: const Text('Messages are private to this ride. Never share your PIN or payment passwords.')),
      if (_error != null) Padding(padding: const EdgeInsets.all(8), child: Text(_error!, style: const TextStyle(color: Colors.red))),
      Expanded(child: _messages.isEmpty
        ? const Center(child: Text('No messages yet. Say hello!'))
        : ListView.builder(controller: _scroll, padding: const EdgeInsets.all(12),
          itemCount: _messages.length, itemBuilder: (context, i) {
            final m = _messages[i];
            final mine = m['senderId'] == _currentUserId;
            return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
              child: Container(margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.all(12),
                constraints: const BoxConstraints(maxWidth: 300),
                decoration: BoxDecoration(color: mine ? Theme.of(context).colorScheme.primaryContainer : Theme.of(context).colorScheme.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(14)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (!mine) Text('${m['senderName'] ?? 'PRYDER user'}', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11)),
                  Text('${m['message'] ?? ''}'),
                  Text('${m['createdAt'] ?? ''}', style: Theme.of(context).textTheme.labelSmall),
                ])));
          })),
      Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 12), child: Row(children: [
        Expanded(child: TextField(controller: _text, maxLength: 1000, minLines: 1, maxLines: 4,
          decoration: const InputDecoration(hintText: 'Write a message…', counterText: '', border: OutlineInputBorder()))),
        const SizedBox(width: 8),
        IconButton.filled(onPressed: _sending ? null : _send, icon: const Icon(Icons.send)),
      ])),
    ])),
  );

  // The backend message includes senderId; compare against the logged-in user id
  // populated from the app's shared state.
  String get _currentUserId => appState.user?.id ?? '';
}
