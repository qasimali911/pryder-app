import 'package:flutter/material.dart';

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
  void initState() {
    super.initState();
    _future = Api.history();
  }

  @override
  Widget build(BuildContext context) {
    final isDriver = appState.user?.isDriver ?? false;
    return Scaffold(
      appBar: AppBar(title: Text(isDriver ? 'Trip history' : 'Ride history')),
      body: FutureBuilder<List<Ride>>(
        future: _future,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snap.hasError) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(snap.error is ApiException ? snap.error.toString() : 'Could not load history.'),
                  const SizedBox(height: 8),
                  OutlinedButton(
                    onPressed: () => setState(() => _future = Api.history()),
                    child: const Text('Retry'),
                  ),
                ],
              ),
            );
          }
          final rides = snap.data ?? const <Ride>[];
          if (rides.isEmpty) return const Center(child: Text('No trips yet'));
          return ListView.builder(
            padding: const EdgeInsets.all(12),
            itemCount: rides.length,
            itemBuilder: (context, i) => _tile(rides[i], isDriver),
          );
        },
      ),
    );
  }

  Widget _tile(Ride r, bool isDriver) {
    final done = r.status == 'completed';
    final vehicle = vehicleById(r.vehicleType);
    return Card(
      child: ListTile(
        leading: Icon(vehicle.icon, color: done ? Colors.green.shade700 : Colors.grey),
        title: Text('${r.pickup.name} → ${r.dropoff.name}'),
        subtitle: Text('${formatDate(r.createdAt)}\n${done ? 'Completed' : 'Cancelled'}'),
        isThreeLine: true,
        trailing: Text(
          done ? pkr(isDriver ? r.earning : r.fare) : '-',
          style: const TextStyle(fontWeight: FontWeight.bold),
        ),
      ),
    );
  }
}
