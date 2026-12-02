import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../widgets.dart';

/// Shared rider/driver fare negotiation UI. The server remains authoritative
/// and only changes the payable fare after the other party accepts.
class FareNegotiationPanel extends StatelessWidget {
  final Ride ride;
  final bool isDriver;
  final VoidCallback onChanged;

  const FareNegotiationPanel({super.key, required this.ride, required this.isDriver, required this.onChanged});

  Future<int?> _askAmount(BuildContext context) async {
    final controller = TextEditingController();
    final amount = await showDialog<int>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Enter your fare offer'),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(prefixText: 'PKR ', hintText: 'e.g. 650'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Cancel')),
          FilledButton(
            onPressed: () {
              final value = int.tryParse(controller.text.trim());
              if (value == null || value <= 0) return;
              Navigator.pop(dialogContext, value);
            },
            child: const Text('Send offer'),
          ),
        ],
      ),
    );
    controller.dispose();
    return amount;
  }

  Future<void> _send(BuildContext context, String action, {int? amount}) async {
    try {
      await Api.negotiateFare(ride.id, action: action, amount: amount);
      onChanged();
    } on ApiException catch (e) {
      if (context.mounted) showSnack(context, e.message);
    }
  }

  Future<void> _counter(BuildContext context) async {
    final amount = await _askAmount(context);
    if (amount != null && context.mounted) await _send(context, 'counter', amount: amount);
  }

  @override
  Widget build(BuildContext context) {
    final offer = ride.fareNegotiation;
    final pending = offer?['status'] == 'pending';
    final offeredBy = offer?['offeredBy'] as String?;
    final isOtherPartyOffer = pending && offeredBy != (isDriver ? 'driver' : 'rider');
    final offerAmount = (offer?['amount'] as num?)?.toInt();
    final canStartOffer = isDriver && !pending && const ['accepted', 'arrived'].contains(ride.status);

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Row(children: [Icon(Icons.currency_exchange), SizedBox(width: 8), Text('Fare negotiation', style: TextStyle(fontWeight: FontWeight.bold))]),
          const SizedBox(height: 8),
          Text('Base fare: ${pkr(ride.baseFare)}'),
          Text('Current agreed fare: ${pkr(ride.fare)}', style: const TextStyle(fontWeight: FontWeight.w700)),
          const Text('Offers expire after 2 minutes. Maximum offer: 3× the base fare.', style: TextStyle(fontSize: 12)),
          if (pending) ...[
            const SizedBox(height: 8),
            Text('${offeredBy == 'driver' ? 'Driver' : 'Rider'} offer: ${pkr(offerAmount ?? ride.fare)}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
            Text(isOtherPartyOffer ? 'Please accept, reject or make a counter-offer.' : 'Waiting for the other person to respond.'),
            if (isOtherPartyOffer) ...[
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 8, children: [
                FilledButton(onPressed: () => _send(context, 'accept'), child: const Text('Accept')),
                OutlinedButton(onPressed: () => _send(context, 'reject'), child: const Text('Reject')),
                OutlinedButton.icon(onPressed: () => _counter(context), icon: const Icon(Icons.swap_horiz), label: const Text('Counter-offer')),
              ]),
            ],
          ] else if (canStartOffer) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: () async {
                final amount = await _askAmount(context);
                if (amount != null && context.mounted) await _send(context, 'propose', amount: amount);
              },
              icon: const Icon(Icons.edit),
              label: const Text('Propose a higher fare'),
            ),
            const Text('The rider must approve any fare increase before it becomes payable.', style: TextStyle(fontSize: 12)),
          ] else if (offer?['status'] == 'accepted') ...[
            const SizedBox(height: 6),
            const Text('Final fare agreed by both parties.'),
          ] else if (offer?['status'] == 'rejected') ...[
            const SizedBox(height: 6),
            const Text('The last fare offer was rejected. The current fare remains unchanged.'),
          ] else if (offer?['status'] == 'expired') ...[
            const SizedBox(height: 6),
            const Text('The last fare offer expired. The current fare remains unchanged.'),
          ]
        ]),
      ),
    );
  }
}
