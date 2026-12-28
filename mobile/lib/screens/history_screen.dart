import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../widgets.dart';

class HistoryScreen extends StatefulWidget {
  const HistoryScreen({super.key});
  @override
  State<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends State<HistoryScreen> {
  late Future<List<Ride>> _future;
  @override
  void initState() { super.initState(); _future = Api.history(); }

  @override
  Widget build(BuildContext context) {
    final isDriver = appState.user?.isDriver ?? false;
    return Scaffold(appBar: AppBar(title: Text(isDriver ? 'Trip history' : 'Ride history')), body: FutureBuilder<List<Ride>>(
      future: _future,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
        if (snap.hasError) return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(snap.error is ApiException ? snap.error.toString() : 'Could not load history.'),
          const SizedBox(height: 8),
          OutlinedButton(onPressed: () => setState(() => _future = Api.history()), child: const Text('Retry')),
        ]));
        final rides = snap.data ?? const <Ride>[];
        if (rides.isEmpty) return const Center(child: Text('No trips yet'));
        return ListView.builder(padding: const EdgeInsets.all(12), itemCount: rides.length, itemBuilder: (context, i) => _tile(rides[i], isDriver));
      },
    ));
  }

  Widget _tile(Ride r, bool isDriver) {
    final done = r.status == 'completed';
    final vehicle = vehicleById(r.vehicleType);
    return Card(child: ListTile(
      leading: Icon(vehicle.icon, color: done ? Colors.green.shade700 : Theme.of(context).colorScheme.onSurfaceVariant),
      title: Text('${r.pickup.name} → ${r.dropoff.name}'),
      subtitle: Text('${formatDate(r.createdAt)}\n${done ? 'Completed' : 'Cancelled'} · Tap for receipt'),
      isThreeLine: true,
      trailing: Text(done ? pkr(isDriver ? r.earning : r.fare) : '-', style: const TextStyle(fontWeight: FontWeight.bold)),
      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => RideReceiptScreen(ride: r, isDriver: isDriver))),
    ));
  }
}

class RideReceiptScreen extends StatelessWidget {
  final Ride ride;
  final bool isDriver;
  const RideReceiptScreen({super.key, required this.ride, required this.isDriver});
  String get _status => ride.status == 'completed' ? 'Completed' : 'Cancelled';
  String get _paymentLabel => switch (ride.paymentMethod) { 'jazzcash' => 'JazzCash', 'easypaisa' => 'Easypaisa', _ => 'Cash' };

  String get _receiptText => [
    'PRYDER — DIGITAL RIDE RECEIPT', 'Receipt: ${ride.id}', 'Date: ${ride.createdAt.toLocal()}', 'Status: $_status',
    'Pickup: ${ride.pickup.name}', 'Destination: ${ride.dropoff.name}', 'Vehicle: ${ride.serviceTier == 'vip' ? 'VIP ' : ride.serviceTier == 'ac' ? 'AC ' : ''}${vehicleById(ride.vehicleType).label}',
    'Distance: ${ride.distanceKm.toStringAsFixed(1)} km', 'Estimated trip duration: ${ride.durationMin} min',
    'Fare: ${pkr(isDriver ? ride.earning : ride.fare)}', 'Payment method: $_paymentLabel',
    'Payment status: ${ride.paymentStatus.replaceAll('_', ' ')}',
    if (ride.paymentReference != null && ride.paymentReference!.isNotEmpty) 'Payment reference: ${ride.paymentReference}',
    if (ride.cancellationReason != null && ride.cancellationReason!.isNotEmpty) 'Cancellation reason: ${ride.cancellationReason}',
    'Thank you for riding with PRYDER.',
  ].join('\n');

  @override
  Widget build(BuildContext context) {
    final amount = isDriver ? ride.earning : ride.fare;
    return Scaffold(appBar: AppBar(title: const Text('Digital receipt')), body: ListView(padding: const EdgeInsets.all(16), children: [
      Card(child: Padding(padding: const EdgeInsets.all(20), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Center(child: Text('PRYDER', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, letterSpacing: 2))),
        Center(child: Text('DIGITAL RIDE RECEIPT', style: TextStyle(fontSize: 10, letterSpacing: 1.5, color: Theme.of(context).colorScheme.onSurfaceVariant))),
        const SizedBox(height: 20),
        Center(child: Text(pkr(amount), style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w900))),
        Center(child: Chip(label: Text(_status))),
        const Divider(height: 28),
        _line(context, 'Receipt ID', ride.id), _line(context, 'Date', ride.createdAt.toLocal().toString().split('.').first),
        _line(context, 'Pickup', ride.pickup.name), _line(context, 'Destination', ride.dropoff.name),
        _line(context, 'Vehicle', '${ride.serviceTier == 'vip' ? 'VIP ' : ride.serviceTier == 'ac' ? 'AC ' : ''}${vehicleById(ride.vehicleType).label}'), _line(context, 'Distance', '${ride.distanceKm.toStringAsFixed(1)} km'),
        _line(context, 'Duration', '${ride.durationMin} min'), _line(context, 'Payment method', _paymentLabel),
        _line(context, 'Payment status', ride.paymentStatus.replaceAll('_', ' ')),
        if (ride.paymentReference != null && ride.paymentReference!.isNotEmpty) _line(context, 'Payment reference', ride.paymentReference!),
        if (ride.cancellationReason != null && ride.cancellationReason!.isNotEmpty) _line(context, 'Cancellation reason', ride.cancellationReason!),
        Divider(height: 28), Center(child: Text('Thank you for choosing PRYDER.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))),
      ]))),
      const SizedBox(height: 12),
      FilledButton.icon(onPressed: () async { await Clipboard.setData(ClipboardData(text: _receiptText)); if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Receipt copied to clipboard.'))); }, icon: const Icon(Icons.copy_rounded), label: const Text('Copy receipt')),
    ]));
  }

  Widget _line(BuildContext context, String label, String value) => Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
    SizedBox(width: 118, child: Text(label, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12))),
    Expanded(child: Text(value, textAlign: TextAlign.end, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12))),
  ]));
}
