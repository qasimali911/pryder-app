import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets.dart';
import 'switch_mode.dart';
import 'wallet_screen.dart';
import '../keep_alive.dart' as app_keep_alive;

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late final TextEditingController _name;
  late final TextEditingController _vehicleYear;
  String? _photoData;
  bool _photoChanged = false;
  bool _hasAirConditioning = false;
  bool _offersVip = false;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final user = appState.user!;
    _name = TextEditingController(text: user.name);
    _vehicleYear = TextEditingController(text: user.vehicleYear?.toString() ?? '');
    _photoData = user.profilePhotoData;
    _hasAirConditioning = user.hasAirConditioning;
    _offersVip = user.offersVip;
  }

  @override
  void dispose() {
    _name.dispose();
    _vehicleYear.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    final picked = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 72, maxWidth: 640, maxHeight: 640);
    if (picked == null) return;
    final bytes = await picked.readAsBytes();
    final ext = picked.name.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
    final data = 'data:image/$ext;base64,${base64Encode(bytes)}';
    if (data.length > 1500000) {
      if (mounted) showSnack(context, 'Please choose a smaller photo.');
      return;
    }
    setState(() { _photoData = data; _photoChanged = true; });
  }

  Future<String?> _pickCarPhotoDataUrl() async {
    final source = await showModalBottomSheet<ImageSource>(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(leading: const Icon(Icons.camera_alt), title: const Text('Take a photo'), onTap: () => Navigator.pop(ctx, ImageSource.camera)),
      ListTile(leading: const Icon(Icons.photo_library), title: const Text('Choose from gallery'), onTap: () => Navigator.pop(ctx, ImageSource.gallery)),
    ])));
    if (source == null) return null;
    final picked = await ImagePicker().pickImage(source: source, imageQuality: 65, maxWidth: 1400);
    if (picked == null) return null;
    final bytes = await picked.readAsBytes();
    if (bytes.length > 1500 * 1024) {
      if (mounted) showSnack(context, 'Image is too large. Retake it in good light.');
      return null;
    }
    final name = picked.name.toLowerCase();
    final mime = name.endsWith('.png') ? 'image/png' : (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
    return 'data:$mime;base64,${base64Encode(bytes)}';
  }

  Future<void> _runVipPhotoAction(Future<void> Function() action, String doneMessage) async {
    setState(() { _saving = true; _error = null; });
    try {
      await action();
      appState.updateUser(await Api.me());
      if (mounted) showSnack(context, doneMessage);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _pickVipCarPhoto(String kind) async {
    final dataUrl = await _pickCarPhotoDataUrl();
    if (dataUrl == null) return;
    await _runVipPhotoAction(
      () => Api.uploadVipCarPhotos(photos: {kind: dataUrl}),
      'Car photo uploaded. PRYDER admin will check it before VIP approval.',
    );
  }

  Future<void> _addVipExtraCarPhoto() async {
    final dataUrl = await _pickCarPhotoDataUrl();
    if (dataUrl == null) return;
    await _runVipPhotoAction(
      () => Api.uploadVipCarPhotos(extraPhotos: [dataUrl]),
      'Extra car picture added. PRYDER admin will check it before VIP approval.',
    );
  }

  Future<void> _replaceVipExtraCarPhoto(String id) async {
    final dataUrl = await _pickCarPhotoDataUrl();
    if (dataUrl == null) return;
    await _runVipPhotoAction(
      () => Api.replaceVipExtraCarPhoto(id, dataUrl),
      'Extra car picture replaced. PRYDER admin will check it before VIP approval.',
    );
  }

  Future<void> _deleteVipExtraCarPhoto(String id) async {
    await _runVipPhotoAction(
      () => Api.deleteVipExtraCarPhoto(id),
      'Extra car picture removed.',
    );
  }

  String _vipStatusText(AppUser user) => switch (user.vipStatus) {
        'approved' => 'VIP approved by PRYDER admin. You can receive VIP rides.',
        'pending_approval' => 'Car photos received. Waiting for PRYDER admin to check your car and approve VIP.',
        'pending_photos' => 'Submit your car model year plus exterior and interior car photos so PRYDER admin can check your car.',
        _ => 'VIP cars must have AC. PRYDER admin approval is required before you receive VIP rides.',
      };

  Future<void> _save() async {
    final user = appState.user!;
    if (_name.text.trim().length < 2) {
      setState(() => _error = 'Enter your full name.');
      return;
    }
    setState(() { _saving = true; _error = null; });
    try {
      final updated = await Api.updateProfile(name: _name.text.trim(), profilePhotoData: _photoChanged ? _photoData : null, hasAirConditioning: user.isDriver && user.vehicleType == 'car' ? _hasAirConditioning : null, offersVip: user.isDriver && user.vehicleType == 'car' ? _offersVip : null, vehicleYear: user.isDriver && user.vehicleType == 'car' ? int.tryParse(_vehicleYear.text.trim()) : null);
      appState.updateUser(updated);
      if (mounted) { showSnack(context, 'Profile updated successfully.'); Navigator.pop(context); }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  ImageProvider? _image() {
    final data = _photoData;
    if (data == null || !data.startsWith('data:image/')) return null;
    try { return MemoryImage(base64Decode(data.substring(data.indexOf(',') + 1))); } catch (_) { return null; }
  }

  @override
  Widget build(BuildContext context) {
    final user = appState.user!;
    final photo = _image();
    return Scaffold(
      appBar: AppBar(title: const Text('My profile')),
      body: ListView(padding: const EdgeInsets.all(20), children: [
        Center(child: Stack(children: [
          CircleAvatar(radius: 56, backgroundImage: photo, child: photo == null ? const Icon(Icons.person, size: 56) : null),
          Positioned(right: 0, bottom: 0, child: IconButton.filled(onPressed: _pickPhoto, icon: const Icon(Icons.camera_alt), tooltip: 'Change profile photo')),
        ])),
        const SizedBox(height: 8),
        Center(child: Text('Tap the camera to add or change your photo', style: Theme.of(context).textTheme.bodySmall)),
        const SizedBox(height: 24),
        TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Full name', border: OutlineInputBorder())),
        const SizedBox(height: 14),
        TextFormField(initialValue: user.phone, readOnly: true, decoration: const InputDecoration(labelText: 'Mobile number', border: OutlineInputBorder(), helperText: 'Contact support if you need to change your number.')),
        const SizedBox(height: 14),
        const SizedBox(height: 20),
        Text('Appearance', style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 8),
        const ThemeModeSelector(),
        const SizedBox(height: 20),
        _info('Gender', user.gender == null ? 'Not specified' : (user.gender == 'female' ? 'Female' : 'Male')),
        const SizedBox(height: 4),
        Text('Gender is fixed when you register. Contact support if it needs correction.', style: Theme.of(context).textTheme.bodySmall),
        if (user.isDriver) ...[
          const SizedBox(height: 20),
          Text('Driver details', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          _info('Vehicle', '${vehicleById(user.vehicleType ?? 'car').label} · ${user.vehicleModel ?? ''}'),
          _info('Registration', user.vehicleNumber ?? 'Not provided'),
          if (user.vehicleType == 'car')
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('My car has air conditioning (AC)'),
              subtitle: const Text('AC riders will only be matched with drivers who have AC.'),
              value: _hasAirConditioning,
              onChanged: (v) => setState(() { _hasAirConditioning = v; if (!v) _offersVip = false; }),
            ),
          if (user.vehicleType == 'car')
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('I offer VIP service (premium car)'),
              subtitle: Text(_vipStatusText(user)),
              value: _offersVip,
              onChanged: _hasAirConditioning ? (v) => setState(() => _offersVip = v) : null,
            ),
          if (user.vehicleType == 'car') ...[
            TextField(
              controller: _vehicleYear,
              keyboardType: TextInputType.number,
              maxLength: 4,
              decoration: const InputDecoration(labelText: 'Car model year (required for VIP)', hintText: 'e.g. 2022', border: OutlineInputBorder()),
            ),
            if (_offersVip) ...[
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.workspace_premium_outlined),
                title: const Text('VIP verification'),
                subtitle: Text(_vipStatusText(user)),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(user.vipExteriorPhotoSubmitted ? Icons.check_circle : Icons.directions_car_outlined, color: user.vipExteriorPhotoSubmitted ? Colors.green : null),
                title: const Text('Car photo: exterior'),
                subtitle: Text(user.vipExteriorPhotoSubmitted ? 'Submitted — tap to replace (needs a fresh admin check)' : 'Required before VIP approval'),
                trailing: IconButton(icon: const Icon(Icons.camera_alt), onPressed: _saving ? null : () => _pickVipCarPhoto('exterior')),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(user.vipInteriorPhotoSubmitted ? Icons.check_circle : Icons.airline_seat_recline_normal_outlined, color: user.vipInteriorPhotoSubmitted ? Colors.green : null),
                title: const Text('Car photo: interior'),
                subtitle: Text(user.vipInteriorPhotoSubmitted ? 'Submitted — tap to replace (needs a fresh admin check)' : 'Required before VIP approval'),
                trailing: IconButton(icon: const Icon(Icons.camera_alt), onPressed: _saving ? null : () => _pickVipCarPhoto('interior')),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.photo_library_outlined),
                title: const Text('More pictures of your car (optional)'),
                subtitle: Text('Front, back, sides, seats, dashboard — up to ${user.vipExtraPhotoMax} extra pictures. ${user.vipExtraPhotoIds.length}/${user.vipExtraPhotoMax} added. Changing pictures needs a fresh admin check.'),
              ),
              for (var i = 0; i < user.vipExtraPhotoIds.length; i++)
                ListTile(
                  contentPadding: const EdgeInsets.only(left: 16),
                  leading: const Icon(Icons.image_outlined),
                  title: Text('Extra car picture ${i + 1}'),
                  subtitle: const Text('Submitted for admin check'),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    IconButton(icon: const Icon(Icons.camera_alt), tooltip: 'Replace picture', onPressed: _saving ? null : () => _replaceVipExtraCarPhoto(user.vipExtraPhotoIds[i])),
                    IconButton(icon: const Icon(Icons.delete_outline), tooltip: 'Remove picture', onPressed: _saving ? null : () => _deleteVipExtraCarPhoto(user.vipExtraPhotoIds[i])),
                  ]),
                ),
              Align(
                alignment: Alignment.centerLeft,
                child: OutlinedButton.icon(
                  onPressed: _saving || user.vipExtraPhotoIds.length >= user.vipExtraPhotoMax ? null : _addVipExtraCarPhoto,
                  icon: const Icon(Icons.add_a_photo_outlined),
                  label: Text(user.vipExtraPhotoIds.length >= user.vipExtraPhotoMax ? 'Maximum ${user.vipExtraPhotoMax} pictures added' : 'Add more car pictures'),
                ),
              ),
            ],
          ],
          _info('Verification', user.verificationStatus.replaceAll('_', ' ').toUpperCase()),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.battery_saver_rounded),
            title: const Text('Keep PRYDER running'),
            subtitle: const Text('Battery and autostart settings so ride requests keep arriving'),
            onTap: () => app_keep_alive.KeepAlive.showKeepRunningDialog(context),
          ),
          _info('Rating', user.ratingCount == 0 ? 'No ratings yet' : '${user.rating.toStringAsFixed(1)} (${user.ratingCount} rides)'),
        ],
        const SizedBox(height: 20),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.account_balance_wallet_outlined),
          title: const Text('PRYDER wallet'),
          subtitle: const Text('Balance, top up with JazzCash/Easypaisa, transaction history'),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const WalletScreen())),
        ),
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: () => switchAccountMode(context, toDriver: !user.isDriver),
          icon: Icon(user.isDriver ? Icons.hail_rounded : Icons.local_taxi_rounded),
          label: Text(user.isDriver ? 'Switch to rider mode' : (user.hasDriverProfile ? 'Switch to driver mode' : 'Start earning as a driver')),
        ),
        if (_error != null) ...[const SizedBox(height: 12), ErrorText(_error)],
        const SizedBox(height: 20),
        FilledButton(onPressed: _saving ? null : _save, child: _saving ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Save profile')),
      ]),
    );
  }

  Widget _info(String label, String value) => ListTile(contentPadding: EdgeInsets.zero, title: Text(label), subtitle: Text(value));
}
