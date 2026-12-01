import 'package:flutter/material.dart';
import '../api.dart';
import '../widgets.dart';

class TrustedContactsScreen extends StatefulWidget {
  const TrustedContactsScreen({super.key});
  @override
  State<TrustedContactsScreen> createState() => _TrustedContactsScreenState();
}

class _TrustedContactsScreenState extends State<TrustedContactsScreen> {
  final _name = TextEditingController();
  final _phone = TextEditingController();
  List<Map<String, dynamic>> _contacts = [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() { super.initState(); _load(); }
  @override
  void dispose() { _name.dispose(); _phone.dispose(); super.dispose(); }

  Future<void> _load() async {
    try { final list = await Api.trustedContacts(); if (mounted) setState(() { _contacts = list; _loading = false; }); }
    on ApiException catch (e) { if (mounted) setState(() { _error = e.message; _loading = false; }); }
  }

  Future<void> _add() async {
    if (_name.text.trim().length < 2 || _phone.text.trim().isEmpty) { setState(() => _error = 'Enter the contact name and phone number.'); return; }
    setState(() { _saving = true; _error = null; });
    try {
      final list = await Api.addTrustedContact(name: _name.text.trim(), phone: _phone.text.trim());
      if (mounted) setState(() { _contacts = list; _name.clear(); _phone.clear(); });
      if (mounted) showSnack(context, 'Trusted contact added.');
    } on ApiException catch (e) { if (mounted) setState(() => _error = e.message); }
    finally { if (mounted) setState(() => _saving = false); }
  }

  Future<void> _remove(Map<String, dynamic> contact) async {
    final ok = await confirm(context, 'Remove trusted contact?', 'Remove ${contact['name']} from your trusted contacts?', yes: 'Remove');
    if (!ok) return;
    try { final list = await Api.deleteTrustedContact(contact['id'] as String); if (mounted) setState(() => _contacts = list); }
    on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Trusted contacts')),
    body: _loading ? const Center(child: CircularProgressIndicator()) : ListView(padding: const EdgeInsets.all(18), children: [
      Card(child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Row(children: [Icon(Icons.shield_outlined), SizedBox(width: 8), Text('Your safety circle', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 18))]),
        const SizedBox(height: 8),
        const Text('Save up to five people you trust. During an active ride, you can send them a private live-location link. You choose when to share and can stop sharing at any time.'),
        const SizedBox(height: 16),
        TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Contact name', border: OutlineInputBorder())),
        const SizedBox(height: 10),
        TextField(controller: _phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Phone number', hintText: '03XXXXXXXXX', border: OutlineInputBorder())),
        const SizedBox(height: 12),
        SizedBox(width: double.infinity, child: FilledButton.icon(onPressed: _saving || _contacts.length >= 5 ? null : _add, icon: const Icon(Icons.person_add_alt_1), label: Text(_saving ? 'Saving…' : 'Add trusted contact'))),
        if (_contacts.length >= 5) const Padding(padding: EdgeInsets.only(top: 8), child: Text('Maximum of 5 contacts reached.')),
      ]))),
      if (_error != null) ...[const SizedBox(height: 8), ErrorText(_error!)],
      const SizedBox(height: 12),
      Text('SAVED CONTACTS (${_contacts.length}/5)', style: Theme.of(context).textTheme.labelLarge),
      if (_contacts.isEmpty) const Padding(padding: EdgeInsets.symmetric(vertical: 22), child: Text('No trusted contacts added yet.')),
      for (final c in _contacts) Card(child: ListTile(leading: const CircleAvatar(child: Icon(Icons.person_outline)), title: Text(c['name'] as String? ?? ''), subtitle: Text(c['phone'] as String? ?? ''), trailing: IconButton(tooltip: 'Remove contact', icon: const Icon(Icons.delete_outline), onPressed: () => _remove(c)))),
    ]),
  );
}
