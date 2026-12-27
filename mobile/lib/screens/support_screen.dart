import 'dart:async';
import 'package:flutter/material.dart';
import '../api.dart';

class SupportScreen extends StatefulWidget {
  const SupportScreen({super.key});
  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  List<Map<String, dynamic>> _chats = [];
  Map<String, dynamic>? _selected;
  bool _loading = true, _sending = false;
  String? _error;
  final _message = TextEditingController();
  final _subject = TextEditingController();
  String _category = 'ride';
  Timer? _poll;

  @override
  void initState() { super.initState(); _load(); _poll = Timer.periodic(const Duration(seconds: 8), (_) { if (mounted) _load(silent: true); }); }
  @override
  void dispose() { _poll?.cancel(); _message.dispose(); _subject.dispose(); super.dispose(); }

  Future<void> _load({bool silent = false}) async {
    try {
      final chats = await Api.supportChats();
      if (!mounted) return;
      setState(() { _chats = chats; _loading = false; _error = null; });
      if (_selected != null) {
        final matches = chats.where((c) => c['id'] == _selected!['id']).toList();
        if (matches.isNotEmpty) setState(() => _selected = matches.first);
      }
    } on ApiException catch (e) { if (mounted) setState(() { _loading = false; _error = e.message; }); }
  }

  Future<void> _newTicket() async {
    final subject = _subject.text.trim(); final message = _message.text.trim();
    if (subject.length < 3 || message.isEmpty) { _snack('Enter a subject and describe your issue.'); return; }
    setState(() => _sending = true);
    try { final chat = await Api.createSupportChat(subject: subject, category: _category, message: message); _subject.clear(); _message.clear(); await _load(); if (mounted) setState(() => _selected = chat); }
    on ApiException catch (e) { _snack(e.message); } finally { if (mounted) setState(() => _sending = false); }
  }

  Future<void> _send() async {
    final chat = _selected; final text = _message.text.trim();
    if (chat == null || text.isEmpty) return;
    setState(() => _sending = true);
    try { final updated = await Api.sendSupportMessage(chat['id'] as String, text); _message.clear(); await _load(); if (mounted) setState(() => _selected = updated); }
    on ApiException catch (e) { _snack(e.message); } finally { if (mounted) setState(() => _sending = false); }
  }
  void _snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  @override
  Widget build(BuildContext context) {
    final chat = _selected;
    return Scaffold(
      appBar: AppBar(title: Text(chat == null ? 'Support centre' : 'Support conversation'), leading: chat == null ? null : BackButton(onPressed: () => setState(() => _selected = null)), actions: [IconButton(onPressed: () => _load(), icon: const Icon(Icons.refresh))]),
      body: _loading ? const Center(child: CircularProgressIndicator()) : _error != null ? Center(child: Text(_error!)) : chat == null ? _inbox() : _thread(chat),
    );
  }

  Widget _inbox() => ListView(padding: const EdgeInsets.all(18), children: [
    Container(padding: EdgeInsets.all(18), decoration: BoxDecoration(color: Theme.of(context).colorScheme.primaryContainer, borderRadius: BorderRadius.circular(18)), child: Row(children: [Icon(Icons.support_agent, size: 38, color: Theme.of(context).colorScheme.primary), SizedBox(width: 14), Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text('We’re here to help', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)), SizedBox(height: 4), Text('Send our support team a message. Replies will appear in this inbox.')]))])),
    SizedBox(height: 20), Text('Start a support request', style: Theme.of(context).textTheme.titleLarge), SizedBox(height: 12),
    TextField(controller: _subject, decoration: const InputDecoration(labelText: 'Subject', hintText: 'e.g. Issue with my recent ride')), const SizedBox(height: 10),
    DropdownButtonFormField<String>(value: _category, decoration: const InputDecoration(labelText: 'Issue category'), items: const [DropdownMenuItem(value: 'ride', child: Text('Ride issue')), DropdownMenuItem(value: 'payment', child: Text('Payment')), DropdownMenuItem(value: 'account', child: Text('Account')), DropdownMenuItem(value: 'safety', child: Text('Safety')), DropdownMenuItem(value: 'other', child: Text('Other'))], onChanged: (v) => setState(() => _category = v ?? 'other')),
    const SizedBox(height: 10), TextField(controller: _message, minLines: 3, maxLines: 5, decoration: const InputDecoration(labelText: 'How can we help?', alignLabelWithHint: true)), const SizedBox(height: 12),
    FilledButton.icon(onPressed: _sending ? null : _newTicket, icon: const Icon(Icons.send), label: Text(_sending ? 'Sending…' : 'Send to support')),
    SizedBox(height: 24), Text('Your conversations', style: Theme.of(context).textTheme.titleLarge), SizedBox(height: 8),
    if (_chats.isEmpty) const Padding(padding: EdgeInsets.all(18), child: Text('You have no support conversations yet.')),
    ..._chats.map((c) => Card(child: ListTile(leading: const CircleAvatar(child: Icon(Icons.chat_bubble_outline)), title: Text(c['subject']?.toString() ?? 'Support request'), subtitle: Text('${c['category']} · ${c['status']} · ${c['needsHuman'] == true ? 'Human support needed' : 'AI support'}'), trailing: const Icon(Icons.chevron_right), onTap: () => setState(() => _selected = c)))),
  ]);

  Widget _thread(Map<String, dynamic> chat) {
    final messages = (chat['messages'] as List? ?? []).cast<Map<String, dynamic>>();
    final closed = chat['status'] == 'closed';
    return Column(children: [Expanded(child: ListView(padding: EdgeInsets.all(16), children: [Text(chat['subject']?.toString() ?? 'Support', style: Theme.of(context).textTheme.titleLarge), SizedBox(height: 6), if (chat['needsHuman'] == true) Text('A human support agent has been alerted. Priority: ${chat['priority'] ?? 'normal'}.', style: TextStyle(color: Theme.of(context).colorScheme.onSecondaryContainer)), SizedBox(height: 12), ...messages.map((m) { final role = m['senderRole']?.toString() ?? ''; final mine = role == 'rider' || role == 'driver'; final sender = role == 'assistant' ? 'PRYDER AI Support' : (mine ? 'You' : 'Support team'); return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: Container(margin: EdgeInsets.only(bottom: 10), padding: EdgeInsets.all(12), constraints: BoxConstraints(maxWidth: 310), decoration: BoxDecoration(color: mine ? Theme.of(context).colorScheme.primaryContainer : Theme.of(context).colorScheme.surfaceContainerHigh, borderRadius: BorderRadius.circular(14)), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(sender, style: TextStyle(fontWeight: FontWeight.bold, fontSize: 12, color: Theme.of(context).colorScheme.primary)), SizedBox(height: 5), Text(m['text']?.toString() ?? ''), SizedBox(height: 4), Text(m['createdAt']?.toString() ?? '', style: TextStyle(fontSize: 10, color: Theme.of(context).colorScheme.onSurfaceVariant))]))); })])), if (closed) Padding(padding: EdgeInsets.all(16), child: Text('This conversation is closed. Start a new request if you need more help.')) else SafeArea(top: false, child: Padding(padding: EdgeInsets.fromLTRB(12, 8, 12, 12), child: Row(children: [Expanded(child: TextField(controller: _message, minLines: 1, maxLines: 4, decoration: InputDecoration(hintText: 'Write a message…'))), SizedBox(width: 8), IconButton.filled(onPressed: _sending ? null : _send, icon: Icon(Icons.send))])))]);
  }
}
