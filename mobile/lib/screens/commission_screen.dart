import 'dart:async';
import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../models.dart';
import '../realtime.dart';
import '../state.dart';
import '../widgets.dart';

/// Shows what the driver owes PRYDER for cash rides and lets them report a payment.
class CommissionScreen extends StatefulWidget {
  const CommissionScreen({super.key});

  @override
  State<CommissionScreen> createState() => _CommissionScreenState();
}

class _CommissionScreenState extends State<CommissionScreen> {
  CommissionDetails? _details;
  String? _error;
  String _method = 'jazzcash';
  final _amount = TextEditingController();
  final _reference = TextEditingController();
  bool _sending = false;
  StreamSubscription<RealtimeEvent>? _events;
  Timer? _refresh;
  String? _proof; // data URL of the screenshot / photo / PDF
  String? _proofName;

  static const _maxProofBytes = 2 * 1024 * 1024;

  @override
  void initState() {
    super.initState();
    _load();
    // Reload the moment PRYDER verifies or rejects a payment, and every 15 s as a safety net.
    _events = Realtime.instance.events.listen((_) => _load(silent: true));
    _refresh = Timer.periodic(const Duration(seconds: 15), (_) => _load(silent: true));
  }

  @override
  void dispose() {
    _events?.cancel();
    _refresh?.cancel();
    _amount.dispose();
    _reference.dispose();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    try {
      final d = await Api.commissionDetails();
      if (!mounted) return;
      final before = _details?.commission.owed;
      setState(() {
        _details = d;
        _error = null;
        final due = d.commission.owed - d.commission.pendingReview;
        final typed = int.tryParse(_amount.text.trim());
        if (due <= 0) {
          _amount.clear();
        } else if (_amount.text.isEmpty || (typed != null && typed > due)) {
          _amount.text = '$due';
        }
      });
      // Keep the rest of the app (home banner, go-online block) in step with the new balance.
      if (before != null && before != d.commission.owed) {
        try { appState.updateUser(await Api.me()); } on ApiException { /* refreshed on the next poll */ }
      }
    } on ApiException catch (e) {
      if (mounted && !silent) setState(() => _error = e.message);
    }
  }

  Future<void> _pickProof() async {
    final choice = await showModalBottomSheet<String>(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(leading: const Icon(Icons.photo_library), title: const Text('Choose a screenshot or photo'), onTap: () => Navigator.pop(ctx, 'gallery')),
      ListTile(leading: const Icon(Icons.camera_alt), title: const Text('Take a photo'), onTap: () => Navigator.pop(ctx, 'camera')),
      ListTile(leading: const Icon(Icons.picture_as_pdf), title: const Text('Choose a PDF receipt'), onTap: () => Navigator.pop(ctx, 'pdf')),
    ])));
    if (choice == null) return;
    String mime;
    String name;
    List<int> bytes;
    try {
      if (choice == 'pdf') {
        final result = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: ['pdf'], withData: true);
        final file = result?.files.single;
        if (file == null || file.bytes == null) return;
        bytes = file.bytes!;
        name = file.name;
        mime = 'application/pdf';
      } else {
        final file = await ImagePicker().pickImage(source: choice == 'camera' ? ImageSource.camera : ImageSource.gallery, imageQuality: 70, maxWidth: 1600);
        if (file == null) return;
        bytes = await file.readAsBytes();
        name = file.name;
        final lower = name.toLowerCase();
        mime = lower.endsWith('.png') ? 'image/png' : (lower.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
      }
    } catch (_) {
      if (mounted) showSnack(context, 'Could not open that file. Please try another one.');
      return;
    }
    if (bytes.length > _maxProofBytes) {
      if (mounted) showSnack(context, 'That file is over 2 MB. Choose a smaller screenshot or PDF.');
      return;
    }
    setState(() { _proof = 'data:$mime;base64,${base64Encode(bytes)}'; _proofName = name; });
  }

  Future<void> _submit() async {
    final amount = int.tryParse(_amount.text.trim());
    if (amount == null || amount < 1) {
      showSnack(context, 'Enter the amount you paid in PKR');
      return;
    }
    if (_reference.text.trim().length < 6) {
      showSnack(context, 'Enter the transaction ID from your JazzCash or Easypaisa receipt');
      return;
    }
    if (_proof == null) {
      showSnack(context, 'Upload a screenshot, photo or PDF of your transaction as proof');
      return;
    }
    setState(() => _sending = true);
    try {
      final message = await Api.payCommission(amount: amount, method: _method, reference: _reference.text.trim(), proof: _proof!);
      _reference.clear();
      _amount.clear();
      _proof = null;
      _proofName = null;
      if (mounted) showSnack(context, message);
      try { appState.updateUser(await Api.me()); } on ApiException { /* refreshed on the next poll */ }
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  String _statusLabel(String s) => switch (s) {
        'confirmed' => 'Confirmed',
        'rejected' => 'Rejected',
        _ => 'Waiting for review',
      };

  @override
  Widget build(BuildContext context) {
    final d = _details;
    return Scaffold(
      appBar: AppBar(title: const Text('Commission owed')),
      body: SafeArea(
        child: d == null
            ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!)) : const CircularProgressIndicator())
            : RefreshIndicator(
                onRefresh: _load,
                child: ListView(padding: const EdgeInsets.all(18), children: [
                  _summary(d.commission),
                  const SizedBox(height: 16),
                  if (d.commission.owed > 0) ..._payForm(d),
                  if (d.payments.isNotEmpty) ...[
                    const SizedBox(height: 22),
                    const Text('RECENT PAYMENTS', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5, color: Color(0xFF9BAEC4))),
                    const SizedBox(height: 8),
                    for (final p in d.payments)
                      Card(child: ListTile(
                        title: Text('${pkr(p.amount)} · ${p.method == 'jazzcash' ? 'JazzCash' : p.method == 'easypaisa' ? 'Easypaisa' : 'Recorded by PRYDER'}'),
                        subtitle: Text('${p.reference}\n${_statusLabel(p.status)}${p.hasProof ? ' · proof attached' : ''}'),
                        isThreeLine: true,
                      )),
                  ],
                ]),
              ),
      ),
    );
  }

  Widget _summary(Commission c) {
    final ratio = c.limit == 0 ? 0.0 : (c.owed / c.limit).clamp(0.0, 1.0);
    final color = c.blocked ? Colors.redAccent : (ratio >= 0.7 ? Colors.orangeAccent : const Color(0xFF31D6A0));
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(color: const Color(0xFF111C2C), borderRadius: BorderRadius.circular(20), border: Border.all(color: c.blocked ? Colors.redAccent : const Color(0xFF26384D))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('YOU OWE PRYDER', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5, color: Color(0xFF9BAEC4))),
        const SizedBox(height: 6),
        Text(pkr(c.owed), style: TextStyle(fontSize: 32, fontWeight: FontWeight.w900, color: color)),
        const SizedBox(height: 10),
        ClipRRect(borderRadius: BorderRadius.circular(6), child: LinearProgressIndicator(value: ratio, minHeight: 8, color: color, backgroundColor: const Color(0xFF26384D))),
        const SizedBox(height: 8),
        Text(
          c.blocked
              ? 'You have reached the ${pkr(c.limit)} limit, so you cannot go online. Pay what you owe to start driving again.'
              : 'PRYDER keeps ${(c.rate * 100).round()}% of every cash fare. When this reaches ${pkr(c.limit)} you cannot go online until you pay it.',
          style: const TextStyle(fontSize: 12, height: 1.4, color: Color(0xFFB8C9D6)),
        ),
        if (c.pendingReview > 0) ...[
          const SizedBox(height: 8),
          Text('${pkr(c.pendingReview)} submitted and waiting for PRYDER to verify.', style: const TextStyle(fontSize: 12, color: Color(0xFFFFD36A))),
        ],
      ]),
    );
  }

  List<Widget> _payForm(CommissionDetails d) {
    final account = _method == 'jazzcash' ? d.jazzcash : d.easypaisa;
    return [
      const Text('PAY PRYDER', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5, color: Color(0xFF9BAEC4))),
      const SizedBox(height: 8),
      SegmentedButton<String>(
        segments: const [ButtonSegment(value: 'jazzcash', label: Text('JazzCash')), ButtonSegment(value: 'easypaisa', label: Text('Easypaisa'))],
        selected: {_method},
        onSelectionChanged: (s) => setState(() => _method = s.first),
      ),
      const SizedBox(height: 10),
      Text(
        account.isEmpty
            ? 'Ask PRYDER support for the account number to send to, then enter the transaction ID below.'
            : 'Send the money to $account${d.accountName.isEmpty ? '' : ' (${d.accountName})'}, then enter the transaction ID below.',
        style: const TextStyle(fontSize: 12, height: 1.4, color: Color(0xFFB8C9D6)),
      ),
      const SizedBox(height: 12),
      TextField(controller: _amount, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Amount paid (PKR)', border: OutlineInputBorder())),
      const SizedBox(height: 10),
      TextField(controller: _reference, textCapitalization: TextCapitalization.characters, decoration: const InputDecoration(labelText: 'Transaction ID', border: OutlineInputBorder())),
      const SizedBox(height: 10),
      OutlinedButton.icon(
        onPressed: _sending ? null : _pickProof,
        icon: Icon(_proof == null ? Icons.upload_file : Icons.check_circle, color: _proof == null ? null : const Color(0xFF31D6A0)),
        label: Text(_proof == null ? 'Upload proof of transaction (image or PDF)' : 'Proof attached: ${_proofName ?? 'file'} · tap to change'),
      ),
      const SizedBox(height: 4),
      const Text('Required. A screenshot, photo or PDF receipt of your JazzCash/Easypaisa transfer, up to 2 MB. PRYDER checks it before reducing what you owe.', style: TextStyle(fontSize: 11, color: Color(0xFF9BAEC4))),
      const SizedBox(height: 12),
      FilledButton(onPressed: _sending ? null : _submit, child: _sending ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Submit payment')),
      const SizedBox(height: 6),
      const Text('Your balance drops after PRYDER checks the transfer. You can also pay in cash at the PRYDER office.', style: TextStyle(fontSize: 11, color: Color(0xFF9BAEC4))),
    ];
  }
}
