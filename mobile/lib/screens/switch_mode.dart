import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../widgets.dart';

/// Switches the signed-in account between rider and driver mode.
///
/// A rider who has never driven is first asked for vehicle details. The app root
/// shows the rider or driver interface from the account's current mode, so after
/// a successful switch every screen above it is closed and the right home opens.
Future<void> switchAccountMode(BuildContext context, {required bool toDriver}) async {
  final user = appState.user;
  if (user == null) return;
  final navigator = Navigator.of(context);
  if (toDriver && !user.hasDriverProfile) {
    await navigator.push(MaterialPageRoute(builder: (_) => const BecomeDriverScreen()));
    return;
  }
  final ok = await confirm(
    context,
    toDriver ? 'Switch to driver mode?' : 'Switch to rider mode?',
    toDriver
        ? 'You will see ride requests and your earnings. PRYDER keeps 5% of cash fares. You can switch back to rider mode any time.'
        : 'You will go offline and stop receiving ride requests. You can switch back to driver mode any time.',
    yes: 'Switch',
    no: 'Cancel',
  );
  if (!ok || !context.mounted) return;
  try {
    final updated = await Api.switchMode(toDriver ? 'driver' : 'rider');
    navigator.popUntil((route) => route.isFirst);
    appState.updateUser(updated);
  } on ApiException catch (e) {
    if (context.mounted) showSnack(context, e.message);
  }
}

/// Short invitation card for the rider home screen.
class EarnWithPryderCard extends StatelessWidget {
  const EarnWithPryderCard({super.key});

  @override
  Widget build(BuildContext context) {
    final user = appState.user;
    final hasProfile = user?.hasDriverProfile ?? false;
    return InkWell(
      borderRadius: BorderRadius.circular(18),
      onTap: () => switchAccountMode(context, toDriver: true),
      child: Container(
        padding: const EdgeInsets.all(15),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: Theme.of(context).colorScheme.outline),
        ),
        child: Row(children: [
          Container(
            width: 44, height: 44,
            decoration: BoxDecoration(color: Theme.of(context).colorScheme.secondaryContainer, borderRadius: BorderRadius.circular(14)),
            child: Icon(Icons.local_taxi_rounded, color: Theme.of(context).colorScheme.primary),
          ),
          const SizedBox(width: 12),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Want to earn with PRYDER?', style: TextStyle(fontWeight: FontWeight.w800)),
            const SizedBox(height: 3),
            Text(
              hasProfile ? 'Switch to driver mode with the same account.' : 'Drive with your bike, rickshaw or car. Same account, no new sign-up.',
              style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant, height: 1.3),
            ),
          ])),
          Icon(Icons.chevron_right, color: Theme.of(context).colorScheme.primary),
        ]),
      ),
    );
  }
}

/// Collects vehicle details from a rider, then switches the account to driver mode.
class BecomeDriverScreen extends StatefulWidget {
  const BecomeDriverScreen({super.key});

  @override
  State<BecomeDriverScreen> createState() => _BecomeDriverScreenState();
}

class _BecomeDriverScreenState extends State<BecomeDriverScreen> {
  final _formKey = GlobalKey<FormState>();
  final _plate = TextEditingController();
  final _model = TextEditingController();
  final _license = TextEditingController();
  final _year = TextEditingController();
  String _vehicle = 'bike';
  bool? _hasAirConditioning; // asked only for cars
  bool _offersVip = false;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _plate.dispose();
    _model.dispose();
    _license.dispose();
    _year.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    final navigator = Navigator.of(context);
    setState(() { _saving = true; _error = null; });
    try {
      await Api.saveDriverProfile(
        vehicleType: _vehicle,
        vehicleNumber: _plate.text.trim(),
        vehicleModel: _model.text.trim(),
        hasAirConditioning: _hasAirConditioning ?? false,
        offersVip: _offersVip,
        vehicleYear: int.tryParse(_year.text.trim()),
        licenseNumber: _license.text.trim(),
      );
      final updated = await Api.switchMode('driver');
      navigator.popUntil((route) => route.isFirst);
      appState.updateUser(updated);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final v = vehicleById(_vehicle);
    return Scaffold(
      appBar: AppBar(title: const Text('Start earning')),
      body: SafeArea(
        child: Form(
          key: _formKey,
          child: ListView(padding: const EdgeInsets.all(20), children: [
            Text('Drive with PRYDER', style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 6),
            Text(
              'You keep your rider account. Add your vehicle, then upload your CNIC, licence and vehicle registration. You can go online after PRYDER approves them.',
              style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, height: 1.4),
            ),
            const SizedBox(height: 18),
            Text('YOUR VEHICLE', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: 8),
            for (final option in vehicles)
              Card(
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(14),
                  side: BorderSide(color: option.id == _vehicle ? Theme.of(context).colorScheme.primary : Colors.transparent, width: 1.5),
                ),
                child: ListTile(
                  leading: Icon(option.icon),
                  title: Text(option.label, style: const TextStyle(fontWeight: FontWeight.w700)),
                  subtitle: Text(option.blurb),
                  trailing: option.id == _vehicle ? Icon(Icons.check_circle, color: Theme.of(context).colorScheme.primary) : null,
                  onTap: () => setState(() => _vehicle = option.id),
                ),
              ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _plate,
              textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(labelText: '${v.label} registration number', hintText: 'e.g. LEA-1234', border: const OutlineInputBorder()),
              validator: (x) => (x ?? '').trim().length < 3 ? 'Enter your registration number' : null,
            ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _model,
              textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(
                labelText: '${v.label} make and model (optional)',
                hintText: v.id == 'car' ? 'e.g. Suzuki Cultus' : (v.id == 'bike' ? 'e.g. Honda CD 70' : 'e.g. Qingqi 200cc'),
                border: const OutlineInputBorder(),
              ),
            ),
            if (_vehicle == 'car') ...[
              const SizedBox(height: 14),
              DropdownButtonFormField<bool>(
                value: _hasAirConditioning,
                decoration: const InputDecoration(labelText: 'Does your car have air conditioning (AC)?', border: OutlineInputBorder()),
                items: const [
                  DropdownMenuItem(value: true, child: Text('Yes, my car has AC')),
                  DropdownMenuItem(value: false, child: Text('No AC')),
                ],
                validator: (x) => x == null ? 'Tell us whether your car has AC' : null,
                onChanged: (x) => setState(() { _hasAirConditioning = x; if (x != true) _offersVip = false; }),
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _year,
                keyboardType: TextInputType.number,
                maxLength: 4,
                decoration: const InputDecoration(labelText: 'Car model year (required for VIP)', hintText: 'e.g. 2022', border: OutlineInputBorder()),
                validator: (x) {
                  final year = int.tryParse((x ?? '').trim());
                  if (_offersVip && year == null) return 'Enter your car model year for VIP verification';
                  if (year != null && (year < 1990 || year > DateTime.now().year + 1)) return 'Enter a valid model year';
                  return null;
                },
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('I offer VIP service (premium car)'),
                subtitle: const Text('VIP cars must have AC. You will upload exterior and interior car photos, and PRYDER admin approval is required before you receive VIP rides.'),
                value: _offersVip,
                onChanged: _hasAirConditioning == true ? (x) => setState(() => _offersVip = x) : null,
              ),
            ],
            const SizedBox(height: 14),
            TextFormField(
              controller: _license,
              decoration: const InputDecoration(labelText: 'Driving license number', border: OutlineInputBorder()),
              validator: (x) => (x ?? '').trim().length < 5 ? 'Enter your license number' : null,
            ),
            const SizedBox(height: 10),
            Text('PRYDER keeps 5% of each fare. On cash rides that 5% is added to what you owe PRYDER.', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            if (_error != null) ...[const SizedBox(height: 12), ErrorText(_error)],
            const SizedBox(height: 18),
            FilledButton(
              onPressed: _saving ? null : _submit,
              child: _saving ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Continue as driver'),
            ),
          ]),
        ),
      ),
    );
  }
}
