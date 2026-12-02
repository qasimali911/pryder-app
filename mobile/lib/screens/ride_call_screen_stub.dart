import 'package:flutter/material.dart';

/// Web placeholder: in-app voice calls need the Android/iOS app.
class RideCallScreen extends StatelessWidget {
  final String rideId;
  final String otherName;
  const RideCallScreen({super.key, required this.rideId, required this.otherName});

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('PRYDER private call')),
    body: Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          const Icon(Icons.phone_disabled, size: 48),
          const SizedBox(height: 16),
          Text('Voice calls with $otherName are only available in the PRYDER mobile app.',
              textAlign: TextAlign.center),
          const SizedBox(height: 24),
          FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Back to ride')),
        ]),
      ),
    ),
  );
}
