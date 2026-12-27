import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../state.dart';
import '../widgets.dart';

class RideChatScreen extends StatefulWidget {
  final String rideId;
  final String otherName;
  const RideChatScreen({super.key, required this.rideId, required this.otherName});

  @override
  State<RideChatScreen> createState() => _RideChatScreenState();
}

class _RideChatScreenState extends State<RideChatScreen> {
  // Pictures are sent as base64 and the server accepts up to 1.5 MB.
  static const _maxPictureBytes = 1400 * 1024;

  final _text = TextEditingController();
  final _scroll = ScrollController();
  final _picker = ImagePicker();
  // Each picture is downloaded once and kept here, so the 3-second refresh never reloads it.
  final Map<String, Future<Uint8List?>> _pictures = {};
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
      if (changed) _scrollToEnd();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  void _scrollToEnd() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo(_scroll.position.maxScrollExtent,
            duration: const Duration(milliseconds: 180), curve: Curves.easeOut);
      }
    });
  }

  Future<void> _send({String? image}) async {
    final message = _text.text.trim();
    if ((message.isEmpty && image == null) || _sending) return;
    setState(() => _sending = true);
    try {
      await Api.sendRideMessage(widget.rideId, message, image: image);
      _text.clear();
      await _load();
      _scrollToEnd();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  /// Take or choose a photo (for example of the pickup spot), preview it, then send it.
  Future<void> _attachPicture() async {
    if (_sending) return;
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: const Icon(Icons.camera_alt),
            title: const Text('Take a photo'),
            onTap: () => Navigator.pop(ctx, ImageSource.camera),
          ),
          ListTile(
            leading: const Icon(Icons.photo_library),
            title: const Text('Choose from gallery'),
            onTap: () => Navigator.pop(ctx, ImageSource.gallery),
          ),
        ]),
      ),
    );
    if (source == null) return;

    XFile? file;
    try {
      file = await _picker.pickImage(source: source, imageQuality: 70, maxWidth: 1280, maxHeight: 1280);
    } catch (_) {
      if (mounted) showSnack(context, 'Could not open the camera or gallery. Check the PRYDER app permissions.');
      return;
    }
    if (file == null) return;

    final bytes = await file.readAsBytes();
    if (bytes.length > _maxPictureBytes) {
      if (mounted) showSnack(context, 'That picture is too large. Please choose a smaller one.');
      return;
    }
    if (!mounted) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Send to ${widget.otherName}?'),
        content: ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(bytes, fit: BoxFit.contain)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Send picture')),
        ],
      ),
    );
    if (ok != true) return;

    final name = file.name.toLowerCase();
    final mime = name.endsWith('.png') ? 'image/png' : (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
    await _send(image: 'data:$mime;base64,${base64Encode(bytes)}');
  }

  Future<Uint8List?> _loadPicture(String messageId) async {
    try {
      final dataUrl = await Api.rideMessageImage(widget.rideId, messageId);
      return base64Decode(dataUrl.substring(dataUrl.indexOf(',') + 1));
    } catch (_) {
      return null;
    }
  }

  void _openPicture(Uint8List bytes) {
    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        backgroundColor: Colors.black,
        insetPadding: const EdgeInsets.all(8),
        child: Stack(children: [
          InteractiveViewer(child: Center(child: Image.memory(bytes, fit: BoxFit.contain))),
          Positioned(top: 4, right: 4, child: IconButton(icon: const Icon(Icons.close, color: Colors.white), onPressed: () => Navigator.pop(ctx))),
        ]),
      ),
    );
  }

  Widget _picture(String messageId) {
    final future = _pictures.putIfAbsent(messageId, () => _loadPicture(messageId));
    return FutureBuilder<Uint8List?>(
      future: future,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return const SizedBox(height: 120, width: 180, child: Center(child: CircularProgressIndicator(strokeWidth: 2)));
        }
        final bytes = snap.data;
        if (bytes == null) {
          return TextButton.icon(
            icon: const Icon(Icons.refresh),
            label: const Text('Picture could not load. Tap to retry'),
            onPressed: () => setState(() => _pictures.remove(messageId)),
          );
        }
        return GestureDetector(
          onTap: () => _openPicture(bytes),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 220, maxWidth: 260),
              child: Image.memory(bytes, fit: BoxFit.cover),
            ),
          ),
        );
      },
    );
  }

  String _time(dynamic iso) {
    final d = DateTime.tryParse('$iso');
    return d == null ? '' : formatDate(d.toLocal());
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
        child: const Text('Messages and pictures are private to this ride. Never share your PIN or payment passwords.')),
      if (_error != null) Padding(padding: const EdgeInsets.all(8), child: Text(_error!, style: const TextStyle(color: Colors.red))),
      Expanded(child: _messages.isEmpty
        ? const Center(child: Text('No messages yet. Say hello, or send a picture of where you are!'))
        : ListView.builder(controller: _scroll, padding: const EdgeInsets.all(12),
          itemCount: _messages.length, itemBuilder: (context, i) {
            final m = _messages[i];
            final mine = m['senderId'] == _currentUserId;
            final text = '${m['message'] ?? ''}';
            final id = '${m['id'] ?? ''}';
            return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
              child: Container(margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.all(12),
                constraints: const BoxConstraints(maxWidth: 300),
                decoration: BoxDecoration(color: mine ? Theme.of(context).colorScheme.primaryContainer : Theme.of(context).colorScheme.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(14)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (!mine) Text('${m['senderName'] ?? 'PRYDER user'}', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 11)),
                  if (m['hasImage'] == true && id.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2, bottom: 4), child: _picture(id)),
                  if (text.isNotEmpty) Text(text),
                  Text(_time(m['createdAt']), style: Theme.of(context).textTheme.labelSmall),
                ])));
          })),
      Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 12), child: Row(children: [
        IconButton(
          tooltip: 'Send a picture',
          onPressed: _sending ? null : _attachPicture,
          icon: const Icon(Icons.add_a_photo_outlined),
        ),
        Expanded(child: TextField(controller: _text, maxLength: 1000, minLines: 1, maxLines: 4,
          decoration: const InputDecoration(hintText: 'Write a message…', counterText: '', border: OutlineInputBorder()))),
        const SizedBox(width: 8),
        IconButton.filled(onPressed: _sending ? null : () => _send(), icon: const Icon(Icons.send)),
      ])),
    ])),
  );

  // The backend message includes senderId; compare against the logged-in user id
  // populated from the app's shared state.
  String get _currentUserId => appState.user?.id ?? '';
}
