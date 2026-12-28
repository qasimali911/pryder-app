import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../widgets.dart';

/// Pryder wallet for riders and drivers: balance, manual JazzCash/Easypaisa
/// top-up (admin confirms the reference), and full transaction history.
/// Riders pay fares from the balance; drivers' top-ups settle commission
/// debt first and prepaid balance covers future cash-ride commission.
class WalletScreen extends StatefulWidget {
  const WalletScreen({super.key});

  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  WalletInfo? _wallet;
  String? _error;
  String _method = 'jazzcash';
  final _amount = TextEditingController();
  final _reference = TextEditingController();
  bool _sending = false;
  String? _proof; // optional receipt screenshot/PDF for instant verification
  String? _proofName;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _amount.dispose();
    _reference.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final w = await Api.wallet();
      if (!mounted) return;
      setState(() {
        _wallet = w;
        _error = null;
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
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
        final file = await ImagePicker().pickImage(source: choice == 'camera' ? ImageSource.camera : ImageSource.gallery, imageQuality: 85, maxWidth: 2000);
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
    if (bytes.length > 2 * 1024 * 1024) {
      if (mounted) showSnack(context, 'That file is over 2 MB. Choose a smaller screenshot or PDF.');
      return;
    }
    setState(() { _proof = 'data:$mime;base64,${base64Encode(bytes)}'; _proofName = name; });
  }

  Future<void> _submitTopup() async {
    final amount = int.tryParse(_amount.text.trim());
    final reference = _reference.text.trim();
    if (amount == null || amount <= 0) {
      setState(() => _error = 'Enter the top-up amount in PKR.');
      return;
    }
    if (reference.length < 6) {
      setState(() => _error = 'Enter the transaction reference from your JazzCash/Easypaisa receipt.');
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final result = await Api.requestTopup(amount: amount, method: _method, reference: reference, proof: _proof);
      if (!mounted) return;
      setState(() {
        _wallet = result.wallet;
        _sending = false;
        _amount.clear();
        _reference.clear();
        _proof = null;
        _proofName = null;
      });
      showSnack(context, result.message);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _sending = false;
          _error = e.message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = appState.user;
    final isDriver = user?.isDriver ?? false;
    final w = _wallet;
    return Scaffold(
      appBar: AppBar(title: const Text('PRYDER wallet')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            if (w == null && _error == null)
              const Padding(padding: EdgeInsets.only(top: 80), child: Center(child: CircularProgressIndicator()))
            else if (w != null) ...[
              _balanceCard(w, isDriver),
              const SizedBox(height: 20),
              Text('Top up wallet', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 8),
              Text(
                isDriver
                    ? 'Send JazzCash or Easypaisa to the PRYDER account below, then submit the reference. '
                        'Your top-up pays any commission you owe first; the rest stays as wallet balance for future commission.'
                    : 'Send JazzCash or Easypaisa to the PRYDER account below, then submit the reference. '
                        'Once PRYDER confirms it, the money is added to your wallet and you can pay for rides from your balance.',
              ),
              const SizedBox(height: 12),
              if (w.jazzcash.isNotEmpty) _info('JazzCash', w.jazzcash),
              if (w.easypaisa.isNotEmpty) _info('Easypaisa', w.easypaisa),
              if (w.accountName.isNotEmpty) _info('Account name', w.accountName),
              if (w.jazzcash.isEmpty && w.easypaisa.isEmpty)
                const Text('Official PRYDER wallet account details are not set yet. Do not send money to any other account — contact PRYDER support.'),
              const SizedBox(height: 12),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'jazzcash', label: Text('JazzCash')),
                  ButtonSegment(value: 'easypaisa', label: Text('Easypaisa')),
                ],
                selected: {_method},
                onSelectionChanged: (s) => setState(() => _method = s.first),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _amount,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(
                  labelText: 'Amount (PKR)',
                  helperText: 'Between ${pkr(w.topupMin)} and ${pkr(w.topupMax)}',
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _reference,
                textCapitalization: TextCapitalization.characters,
                decoration: const InputDecoration(
                  labelText: 'Transaction reference / TID',
                  helperText: 'From your JazzCash/Easypaisa receipt',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: _sending ? null : _pickProof,
                icon: Icon(_proof == null ? Icons.upload_file : Icons.check_circle),
                label: Text(_proof == null
                    ? 'Attach receipt screenshot for instant verification (optional)'
                    : 'Receipt attached: ${_proofName ?? 'file'} · tap to change'),
              ),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _sending ? null : _submitTopup,
                child: _sending
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Text('Submit top-up for verification'),
              ),
              if (w.topups.isNotEmpty) ...[
                const SizedBox(height: 24),
                Text('Top-up requests', style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 8),
                for (final t in w.topups)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(
                      t.status == 'confirmed'
                          ? Icons.check_circle
                          : t.status == 'rejected'
                              ? Icons.cancel
                              : Icons.hourglass_top,
                    ),
                    title: Text('${pkr(t.amount)} · ${t.method == 'jazzcash' ? 'JazzCash' : 'Easypaisa'}'),
                    subtitle: Text(
                      '${t.status.replaceAll('_', ' ')} · ref ${t.reference}'
                      '${t.appliedToCommission > 0 ? ' · ${pkr(t.appliedToCommission)} paid commission debt' : ''}',
                    ),
                  ),
              ],
              const SizedBox(height: 24),
              Text('Transaction history', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 8),
              if (w.transactions.isEmpty)
                const Text('No wallet transactions yet.')
              else
                for (final t in w.transactions)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(t.amount >= 0 ? Icons.arrow_downward : Icons.arrow_upward),
                    title: Text(t.label),
                    subtitle: Text([
                      if (t.note.isNotEmpty) t.note,
                      'Balance after: ${pkr(t.balanceAfter)}',
                    ].join('\n')),
                    trailing: Text(
                      '${t.amount >= 0 ? '+' : '−'}${pkr(t.amount.abs())}',
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        color: t.amount >= 0 ? Colors.green : Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
            ],
            if (_error != null) ...[const SizedBox(height: 12), ErrorText(_error)],
          ],
        ),
      ),
    );
  }

  Widget _balanceCard(WalletInfo w, bool isDriver) {
    final commission = w.commission;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Wallet balance'),
            const SizedBox(height: 4),
            Text(pkr(w.balance), style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.bold)),
            if (w.pendingTopups > 0) ...[
              const SizedBox(height: 6),
              Text('${pkr(w.pendingTopups)} top-up waiting for PRYDER verification'),
            ],
            if (isDriver && commission != null && commission.owed > 0) ...[
              const SizedBox(height: 6),
              Text(
                'Commission owed to PRYDER: ${pkr(commission.owed)}'
                '${commission.blocked ? ' — top up your wallet to go online again' : ''}',
                style: TextStyle(color: Theme.of(context).colorScheme.error, fontWeight: FontWeight.w600),
              ),
            ] else if (w.lowBalance) ...[
              const SizedBox(height: 6),
              Text(isDriver ? 'Low balance — top up so cash-ride commission can be deducted automatically.' : 'Low balance — top up to pay for rides from your wallet.'),
            ],
          ],
        ),
      ),
    );
  }

  Widget _info(String label, String value) =>
      ListTile(contentPadding: EdgeInsets.zero, title: Text(label), subtitle: SelectableText(value));
}
