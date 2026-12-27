import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets.dart';

String? _validateName(String? v) =>
    (v == null || v.trim().length < 2) ? 'Enter your full name' : null;

String? _validatePhone(String? v) {
  final p = (v ?? '').replaceAll(RegExp(r'[\s\-()]'), '');
  return RegExp(r'^(\+92|0092|92|0)?3\d{9}$').hasMatch(p) ? null : 'Enter a valid mobile number, e.g. 0300 1234567';
}

String? _validateCnic(String? v) {
  final digits = (v ?? '').replaceAll(RegExp(r'[\s-]'), '');
  return RegExp(r'^\d{13}$').hasMatch(digits)
      ? null
      : 'Enter a valid 13-digit CNIC number';
}

String? _validatePassword(String? v) =>
    (v == null || v.length < 6) ? 'Use at least 6 characters' : null;

String? _required(String? v, String what, [int min = 3]) =>
    (v == null || v.trim().length < min) ? 'Enter $what' : null;

/// Shared page layout and submit handling for every auth form.
class _AuthPage extends StatelessWidget {
  final String title;
  final String? subtitle;
  final GlobalKey<FormState> formKey;
  final List<Widget> fields;
  final String buttonLabel;
  final bool loading;
  final String? error;
  final VoidCallback onSubmit;

  const _AuthPage({
    required this.title,
    required this.formKey,
    required this.fields,
    required this.buttonLabel,
    required this.loading,
    required this.error,
    required this.onSubmit,
    this.subtitle,
  });

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: SafeArea(
        child: Form(
          key: formKey,
          child: ListView(
            padding: const EdgeInsets.all(20),
            children: [
              if (subtitle != null) ...[
                Text(subtitle!, style: Theme.of(context).textTheme.bodyLarge),
                const SizedBox(height: 16),
              ],
              for (final f in fields) ...[f, const SizedBox(height: 14)],
              ErrorText(error),
              const SizedBox(height: 4),
              FilledButton(
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                onPressed: loading ? null : onSubmit,
                child: loading
                    ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2))
                    : Text(buttonLabel),
              ),
              const SizedBox(height: 24),
              Text('Appearance', style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 8),
              const ThemeModeSelector(),
            ],
          ),
        ),
      ),
    );
  }
}

/// Runs a sign-in / sign-up call, stores the session and returns to the root,
/// which then shows the rider or driver interface.
mixin _SubmitMixin<T extends StatefulWidget> on State<T> {
  final formKey = GlobalKey<FormState>();
  bool loading = false;
  String? error;

  Future<void> submit(
    Future<({String token, AppUser user})> Function(String? otpTicket) action, {
    String? phone,
    bool verifyPhone = false,
  }) async {
    if (!formKey.currentState!.validate()) return;
    setState(() { loading = true; error = null; });
    try {
      String? ticket;
      if (verifyPhone && await Api.phoneOtpEnabled()) {
        await Api.startPhoneOtp(phone!);
        if (!mounted) return;
        ticket = await showDialog<String>(
          context: context,
          barrierDismissible: false,
          builder: (ctx) => _PhoneOtpDialog(phone: phone),
        );
        if (ticket == null) return;
      }
      final result = await action(ticket);
      await appState.signIn(result.token, result.user);
      if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
    } on ApiException catch (e) {
      if (mounted) setState(() => error = e.message);
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }
}

class _PhoneOtpDialog extends StatefulWidget {
  final String phone;
  const _PhoneOtpDialog({required this.phone});
  @override
  State<_PhoneOtpDialog> createState() => _PhoneOtpDialogState();
}

class _PhoneOtpDialogState extends State<_PhoneOtpDialog> {
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;
  @override
  void dispose() { _code.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Verify your mobile number'),
    content: Column(mainAxisSize: MainAxisSize.min, children: [
      Text('Enter the SMS code sent to ${widget.phone}.'),
      const SizedBox(height: 12),
      TextField(controller: _code, keyboardType: TextInputType.number, maxLength: 10,
        decoration: const InputDecoration(labelText: 'SMS verification code', border: OutlineInputBorder())),
      if (_error != null) Align(alignment: Alignment.centerLeft, child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
    ]),
    actions: [
      TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Cancel')),
      FilledButton(onPressed: _busy ? null : () async {
        setState(() { _busy = true; _error = null; });
        try {
          final ticket = await Api.checkPhoneOtp(widget.phone, _code.text.trim());
          if (mounted) Navigator.pop(context, ticket);
        } on ApiException catch (e) {
          if (mounted) setState(() => _error = e.message);
        } finally { if (mounted) setState(() => _busy = false); }
      }, child: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Verify')),
    ],
  );
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> with _SubmitMixin<LoginScreen> {
  final _identity = TextEditingController();
  bool _obscurePassword = true;
  final _password = TextEditingController();

  @override
  void dispose() {
    _identity.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return _AuthPage(
      title: 'Log in',
      formKey: formKey,
      loading: loading,
      error: error,
      buttonLabel: 'Log in',
      onSubmit: () => submit((_) => Api.login(_identity.text.trim(), _password.text)),
      fields: [
        TextFormField(
          controller: _identity,
          keyboardType: TextInputType.text,
          decoration: const InputDecoration(labelText: 'Mobile number or CNIC number', hintText: '0300 1234567 or 12345-1234567-1', border: OutlineInputBorder()),
          validator: (value) {
            final raw = (value ?? '').trim();
            final digits = raw.replaceAll(RegExp(r'[\s-]'), '');
            if (RegExp(r'^\d{13}$').hasMatch(digits)) return null;
            return _validatePhone(raw);
          },
        ),
        TextFormField(
          controller: _password,
          obscureText: _obscurePassword,
          decoration: InputDecoration(
            labelText: 'Password',
            border: const OutlineInputBorder(),
            suffixIcon: IconButton(
              tooltip: _obscurePassword ? 'Show password' : 'Hide password',
              icon: Icon(_obscurePassword ? Icons.visibility_off : Icons.visibility),
              onPressed: () => setState(() => _obscurePassword = !_obscurePassword),
            ),
          ),
          validator: (v) => (v == null || v.isEmpty) ? 'Enter your password' : null,
        ),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton(
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ForgotPasswordScreen())),
            child: const Text('Forgot password?'),
          ),
        ),
        Column(
          children: [
            const Divider(height: 28),
            const Text("New to PRYDER?"),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                icon: const Icon(Icons.person_add_alt_1),
                label: const Text('Create an account'),
                onPressed: () => Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const RegistrationRoleScreen()),
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

/// Lets a new user choose which type of PRYDER account to create.
class RegistrationRoleScreen extends StatelessWidget {
  const RegistrationRoleScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Create your PRYDER account')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text('How would you like to use PRYDER?',
                style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 8),
            const Text('Choose the account type that matches you.'),
            const SizedBox(height: 20),
            Card(
              child: ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
                leading: Icon(Icons.person_pin_circle,
                    size: 38, color: Theme.of(context).colorScheme.primary),
                title: const Text('Register as a rider',
                    style: TextStyle(fontWeight: FontWeight.bold)),
                subtitle: const Text('Book rides with PRYDER.'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const RiderSignupScreen()),
                ),
              ),
            ),
            const SizedBox(height: 12),
            Card(
              child: ListTile(
                contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
                leading: Icon(Icons.drive_eta,
                    size: 38, color: Theme.of(context).colorScheme.primary),
                title: const Text('Register as a driver',
                    style: TextStyle(fontWeight: FontWeight.bold)),
                subtitle: const Text('Drive and earn with PRYDER.'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(builder: (_) => const DriverTypeScreen()),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class ForgotPasswordScreen extends StatefulWidget {
  const ForgotPasswordScreen({super.key});
  @override
  State<ForgotPasswordScreen> createState() => _ForgotPasswordScreenState();
}

class _ForgotPasswordScreenState extends State<ForgotPasswordScreen> {
  final _email = TextEditingController();
  final _formKey = GlobalKey<FormState>();
  bool _busy = false;
  bool _sent = false;
  String? _error;
  @override
  void dispose() { _email.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Reset password')),
    body: SafeArea(child: Form(key: _formKey, child: ListView(padding: const EdgeInsets.all(20), children: [
      Text(_sent
        ? 'If this verified email is registered, PRYDER has sent a password-reset link. Open your email and follow the instructions to create a new password.'
        : 'Enter the email address you added to your PRYDER account. We will email you a secure password-reset link. You must verify your email before it can be used for recovery.',
        style: Theme.of(context).textTheme.bodyLarge),
      const SizedBox(height: 18),
      if (!_sent) TextFormField(
        controller: _email,
        keyboardType: TextInputType.emailAddress,
        autocorrect: false,
        decoration: const InputDecoration(labelText: 'Registered email address', border: OutlineInputBorder()),
        validator: (v) {
          final value = (v ?? '').trim();
          return RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(value) ? null : 'Enter a valid email address';
        },
      ),
      if (_error != null) ...[const SizedBox(height: 10), ErrorText(_error)],
      const SizedBox(height: 14),
      if (!_sent) FilledButton(
        onPressed: _busy ? null : () async {
          if (!_formKey.currentState!.validate()) return;
          setState(() { _busy = true; _error = null; });
          try {
            await Api.startPasswordRecovery(_email.text.trim());
            if (mounted) setState(() => _sent = true);
          } on ApiException catch (e) {
            if (mounted) setState(() => _error = e.message);
          } finally { if (mounted) setState(() => _busy = false); }
        },
        child: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Send reset link'),
      ),
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Back to login')),
    ]))),
  );
}

// ---------------------------------------------------------------------------
// Rider sign-up
// ---------------------------------------------------------------------------

class RiderSignupScreen extends StatefulWidget {
  const RiderSignupScreen({super.key});

  @override
  State<RiderSignupScreen> createState() => _RiderSignupScreenState();
}

class _RiderSignupScreenState extends State<RiderSignupScreen> with _SubmitMixin<RiderSignupScreen> {
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  final _cnic = TextEditingController();
  final _password = TextEditingController();
  String? _gender;

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _email.dispose();
    _cnic.dispose();
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return _AuthPage(
      title: 'Create rider account',
      subtitle: 'Book bikes, rickshaws and cars in a few taps.',
      formKey: formKey,
      loading: loading,
      error: error,
      buttonLabel: 'Sign up',
      onSubmit: () => submit(
        (ticket) => Api.registerRider(name: _name.text.trim(), phone: _phone.text, email: _email.text.trim(), password: _password.text, gender: _gender!, cnicNumber: _cnic.text, otpTicket: ticket),
        phone: _phone.text, verifyPhone: true,
      ),
      fields: [
        TextFormField(
          controller: _name,
          textCapitalization: TextCapitalization.words,
          decoration: const InputDecoration(labelText: 'Full name', border: OutlineInputBorder()),
          validator: _validateName,
        ),
        TextFormField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(labelText: 'Mobile number', hintText: '0300 1234567', border: OutlineInputBorder()),
          validator: _validatePhone,
        ),
        TextFormField(
          controller: _email,
          keyboardType: TextInputType.emailAddress,
          autocorrect: false,
          decoration: const InputDecoration(labelText: 'Email address (required for password recovery)', border: OutlineInputBorder()),
          validator: (v) => RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch((v ?? '').trim()) ? null : 'Enter a valid email address',
        ),
        TextFormField(
          controller: _cnic,
          keyboardType: TextInputType.number,
          maxLength: 15,
          decoration: const InputDecoration(labelText: 'CNIC number', hintText: '12345-1234567-1', helperText: '13 digits, without or with dashes', border: OutlineInputBorder()),
          validator: _validateCnic,
        ),
        TextFormField(
          controller: _password,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder()),
          validator: _validatePassword,
        ),
        DropdownButtonFormField<String>(
          value: _gender, decoration: const InputDecoration(labelText: 'Gender', border: OutlineInputBorder()),
          items: const [DropdownMenuItem(value: 'female', child: Text('Female')), DropdownMenuItem(value: 'male', child: Text('Male'))],
          validator: (v) => v == null ? 'Select your gender' : null,
          onChanged: (v) => setState(() => _gender = v),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Driver sign-up: step 1 picks bike / rickshaw / car, step 2 collects details
// ---------------------------------------------------------------------------

class DriverTypeScreen extends StatelessWidget {
  const DriverTypeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Drive and earn')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text('What will you drive?', style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 4),
            const Text('Choose one. You will only receive requests for this vehicle type.'),
            const SizedBox(height: 20),
            for (final v in vehicles)
              Card(
                margin: const EdgeInsets.only(bottom: 12),
                child: ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                  leading: Icon(v.icon, size: 40, color: Theme.of(context).colorScheme.primary),
                  title: Text(v.label, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)),
                  subtitle: Text(v.blurb),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.push(
                    context,
                    MaterialPageRoute(builder: (_) => DriverSignupScreen(vehicle: v)),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class DriverSignupScreen extends StatefulWidget {
  final VehicleInfo vehicle;
  const DriverSignupScreen({super.key, required this.vehicle});

  @override
  State<DriverSignupScreen> createState() => _DriverSignupScreenState();
}

class _DriverSignupScreenState extends State<DriverSignupScreen> with _SubmitMixin<DriverSignupScreen> {
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  final _cnic = TextEditingController();
  final _password = TextEditingController();
  final _plate = TextEditingController();
  final _model = TextEditingController();
  final _license = TextEditingController();
  final _year = TextEditingController();
  String? _gender;
  bool? _hasAirConditioning; // car drivers must answer; null until they choose
  bool _offersVip = false; // premium car; needs AC + admin approval

  @override
  void dispose() {
    for (final c in [_name, _phone, _email, _cnic, _password, _plate, _model, _license, _year]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final v = widget.vehicle;
    return _AuthPage(
      title: 'Sign up as ${v.label} driver',
      subtitle: 'Tell us about you and your ${v.label.toLowerCase()}.',
      formKey: formKey,
      loading: loading,
      error: error,
      buttonLabel: 'Create driver account',
      onSubmit: () => submit(
        (ticket) => Api.registerDriver(
          name: _name.text.trim(), phone: _phone.text, password: _password.text,
          vehicleType: v.id, vehicleNumber: _plate.text.trim(), vehicleModel: _model.text.trim(), hasAirConditioning: _hasAirConditioning ?? false, offersVip: _offersVip, vehicleYear: int.tryParse(_year.text.trim()),
          licenseNumber: _license.text.trim(), gender: _gender!, cnicNumber: _cnic.text, email: _email.text.trim(), otpTicket: ticket,
        ),
        phone: _phone.text, verifyPhone: true,
      ),
      fields: [
        TextFormField(
          controller: _name,
          textCapitalization: TextCapitalization.words,
          decoration: const InputDecoration(labelText: 'Full name', border: OutlineInputBorder()),
          validator: _validateName,
        ),
        TextFormField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          decoration: const InputDecoration(labelText: 'Mobile number', hintText: '0300 1234567', border: OutlineInputBorder()),
          validator: _validatePhone,
        ),
        TextFormField(
          controller: _email,
          keyboardType: TextInputType.emailAddress,
          autocorrect: false,
          decoration: const InputDecoration(labelText: 'Email address (required for password recovery)', border: OutlineInputBorder()),
          validator: (v) => RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch((v ?? '').trim()) ? null : 'Enter a valid email address',
        ),
        TextFormField(
          controller: _cnic,
          keyboardType: TextInputType.number,
          maxLength: 15,
          decoration: const InputDecoration(labelText: 'CNIC number', hintText: '12345-1234567-1', helperText: '13 digits, without or with dashes', border: OutlineInputBorder()),
          validator: _validateCnic,
        ),
        TextFormField(
          controller: _password,
          obscureText: true,
          decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder()),
          validator: _validatePassword,
        ),
        TextFormField(
          controller: _plate,
          textCapitalization: TextCapitalization.characters,
          decoration: InputDecoration(
            labelText: '${v.label} registration number',
            hintText: 'e.g. LEA-1234',
            border: const OutlineInputBorder(),
          ),
          validator: (x) => _required(x, 'your registration number'),
        ),
        TextFormField(
          controller: _model,
          textCapitalization: TextCapitalization.words,
          decoration: InputDecoration(
            labelText: '${v.label} make and model (optional)',
            hintText: v.id == 'car' ? 'e.g. Suzuki Cultus' : (v.id == 'bike' ? 'e.g. Honda CD 70' : 'e.g. Qingqi 200cc'),
            border: const OutlineInputBorder(),
          ),
        ),
        if (v.id == 'car')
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
        if (v.id == 'car')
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
        if (v.id == 'car')
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('I offer VIP service (premium car)'),
            subtitle: const Text('VIP cars must have AC. You will upload exterior and interior car photos, and PRYDER admin approval is required before you receive VIP rides.'),
            value: _offersVip,
            onChanged: _hasAirConditioning == true ? (x) => setState(() => _offersVip = x) : null,
          ),
        TextFormField(
          controller: _license,
          decoration: const InputDecoration(labelText: 'Driving license number', border: OutlineInputBorder()),
          validator: (x) => _required(x, 'your license number', 5),
        ),
        DropdownButtonFormField<String>(
          value: _gender, decoration: const InputDecoration(labelText: 'Gender', border: OutlineInputBorder()),
          items: const [DropdownMenuItem(value: 'female', child: Text('Female')), DropdownMenuItem(value: 'male', child: Text('Male'))],
          validator: (v) => v == null ? 'Select your gender' : null,
          onChanged: (v) => setState(() => _gender = v),
        ),
      ],
    );
  }
}
