import 'package:flutter/material.dart';

import 'models.dart';

void showSnack(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message)));
}

Future<bool> confirm(BuildContext context, String title, String message, {String yes = 'Yes', String no = 'No'}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(no)),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(yes)),
      ],
    ),
  );
  return result ?? false;
}

String formatDate(DateTime d) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${d.day}/${d.month}/${d.year}  ${two(d.hour)}:${two(d.minute)}';
}

// ---------------------------------------------------------------------------
// Pickers and ride display pieces (the address search itself is in screens/place_picker.dart)
// ---------------------------------------------------------------------------

class PlaceField extends StatelessWidget {
  final String label;
  final Place? place;
  final IconData icon;
  final Color color;
  final VoidCallback onTap;

  const PlaceField({
    super.key,
    required this.label,
    required this.place,
    required this.icon,
    required this.color,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final p = place;
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: ListTile(
        leading: Icon(icon, color: color),
        title: Text(
          p?.name ?? label,
          style: TextStyle(
            color: p == null ? Theme.of(context).colorScheme.onSurfaceVariant : null,
            fontWeight: p == null ? FontWeight.normal : FontWeight.w600,
          ),
        ),
        subtitle: p == null ? null : Text(label),
        trailing: const Icon(Icons.chevron_right),
        onTap: onTap,
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Ride display pieces shared by rider and driver screens
// ---------------------------------------------------------------------------

class RouteSummary extends StatelessWidget {
  final Place pickup;
  final Place dropoff;
  final double distanceKm;
  final int durationMin;
  final int fare;
  final int? earning;

  const RouteSummary({
    super.key,
    required this.pickup,
    required this.dropoff,
    required this.distanceKm,
    required this.durationMin,
    required this.fare,
    this.earning,
  });

  Widget _stop(IconData icon, Color color, String text) {
    return Row(
      children: [
        Icon(icon, color: color, size: 20),
        const SizedBox(width: 12),
        Expanded(child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600))),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _stop(Icons.circle, Colors.green.shade700, pickup.name),
            Padding(
              padding: const EdgeInsets.only(left: 9),
              child: Container(width: 2, height: 16, color: Theme.of(context).colorScheme.outlineVariant),
            ),
            _stop(Icons.location_on, Colors.red.shade700, dropoff.name),
            const Divider(height: 24),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('${distanceKm.toStringAsFixed(1)} km  ·  $durationMin min'),
                Text(pkr(fare), style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
              ],
            ),
            if (earning != null && earning! > 0) ...[
              const SizedBox(height: 4),
              Text('You earn ${pkr(earning!)}', style: TextStyle(color: Theme.of(context).colorScheme.primary)),
            ],
          ],
        ),
      ),
    );
  }
}

class StatusHeadline extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  final bool busy;

  const StatusHeadline({super.key, required this.icon, required this.title, this.subtitle, this.busy = false});

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(color: scheme.primaryContainer, borderRadius: BorderRadius.circular(16)),
      child: Row(
        children: [
          busy
              ? const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3))
              : Icon(icon, size: 32, color: scheme.onPrimaryContainer),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: Theme.of(context)
                      .textTheme
                      .titleMedium
                      ?.copyWith(fontWeight: FontWeight.bold, color: scheme.onPrimaryContainer),
                ),
                if (subtitle != null)
                  Text(subtitle!, style: TextStyle(color: scheme.onPrimaryContainer)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class PartyTile extends StatelessWidget {
  final Party party;
  final bool showVehicle;

  const PartyTile({super.key, required this.party, this.showVehicle = false});

  @override
  Widget build(BuildContext context) {
    final lines = <String>[];
    if (showVehicle && party.vehicleType != null) {
      final model = (party.vehicleModel ?? '').trim();
      final label = vehicleById(party.vehicleType!).label;
      lines.add('${party.vipApproved ? 'VIP ' : party.hasAirConditioning ? 'AC ' : ''}$label${model.isEmpty ? '' : ' · $model'} · ${party.vehicleNumber ?? ''}');
    }
    final done = party.completedRides;
    if (party.phone.isNotEmpty) lines.add(party.phone);

    return Card(
      child: ListTile(
        leading: CircleAvatar(
          child: Icon(showVehicle && party.vehicleType != null ? vehicleById(party.vehicleType!).icon : Icons.person),
        ),
        title: Text(party.name, style: const TextStyle(fontWeight: FontWeight.bold)),
        subtitle: lines.isEmpty ? null : Text(lines.join('\n')),
        isThreeLine: lines.length > 1,
        trailing: showVehicle && (party.ratingCount > 0 || done != null)
            ? Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.end,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  if (party.ratingCount > 0)
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.star, color: Colors.amber.shade700, size: 18),
                        const SizedBox(width: 3),
                        Text(party.rating.toStringAsFixed(1), style: const TextStyle(fontWeight: FontWeight.w700)),
                      ],
                    ),
                  if (done != null) ...[
                    const SizedBox(height: 4),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(Icons.directions_car_filled_outlined, size: 15),
                        const SizedBox(width: 3),
                        Text('$done ride${done == 1 ? '' : 's'}', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ],
                ],
              )
            : party.ratingCount > 0
                ? Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.star, color: Colors.amber.shade700, size: 18),
                      const SizedBox(width: 2),
                      Text(party.rating.toStringAsFixed(1)),
                    ],
                  )
                : null,
      ),
    );
  }
}

class StarRating extends StatelessWidget {
  final int value;
  final ValueChanged<int>? onChanged;

  const StarRating({super.key, required this.value, this.onChanged});

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: List.generate(5, (i) {
        return IconButton(
          onPressed: onChanged == null ? null : () => onChanged!(i + 1),
          icon: Icon(i < value ? Icons.star : Icons.star_border, color: Colors.amber.shade700, size: 34),
        );
      }),
    );
  }
}

/// What the person chose in [showRatingDialog].
class RatingResult {
  final int stars;
  final String comment;
  const RatingResult(this.stars, this.comment);
}

/// Stars plus an optional comment. Returns null when the person skips.
Future<RatingResult?> showRatingDialog(
  BuildContext context, {
  required String title,
  String? subtitle,
  String hint = 'Add a comment (optional)',
}) {
  return showDialog<RatingResult>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _RatingDialog(title: title, subtitle: subtitle, hint: hint),
  );
}

class _RatingDialog extends StatefulWidget {
  final String title;
  final String? subtitle;
  final String hint;
  const _RatingDialog({required this.title, required this.subtitle, required this.hint});

  @override
  State<_RatingDialog> createState() => _RatingDialogState();
}

class _RatingDialogState extends State<_RatingDialog> {
  int _stars = 5;
  final _comment = TextEditingController();

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: Text(widget.title),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (widget.subtitle != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(widget.subtitle!)),
            FittedBox(fit: BoxFit.scaleDown, child: StarRating(value: _stars, onChanged: (v) => setState(() => _stars = v))),
            const SizedBox(height: 8),
            TextField(
              controller: _comment,
              maxLength: 300,
              minLines: 2,
              maxLines: 4,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(hintText: widget.hint),
            ),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Skip')),
          FilledButton(onPressed: () => Navigator.pop(context, RatingResult(_stars, _comment.text.trim())), child: const Text('Submit')),
        ],
      );
}

class ErrorText extends StatelessWidget {
  final String? message;
  const ErrorText(this.message, {super.key});

  @override
  Widget build(BuildContext context) {
    if (message == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Text(message!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
    );
  }
}
