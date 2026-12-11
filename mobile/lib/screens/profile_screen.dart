import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../models.dart';
import '../state.dart';
import '../widgets.dart';
import 'switch_mode.dart';
import '../keep_alive.dart' as app_keep_alive;

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late final TextEditingController _name;
  String? _gender;
  String? _photoData;
  bool _photoChanged = false;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final user = appState.user!;
    _name = TextEditingController(text: user.name);
    _gender = user.gender;
    _photoData = user.profilePhotoData;
  }

  @override
  void dispose() {
    _name.dispose();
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

  Future<void> _save() async {
    if (_name.text.trim().length < 2 || _gender == null) {
      setState(() => _error = _gender == null ? 'Select your gender.' : 'Enter your full name.');
      return;
    }
    setState(() { _saving = true; _error = null; });
    try {
      final updated = await Api.updateProfile(name: _name.text.trim(), gender: _gender!, profilePhotoData: _photoChanged ? _photoData : null);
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
        DropdownButtonFormField<String>(value: _gender, decoration: const InputDecoration(labelText: 'Gender', border: OutlineInputBorder()), items: const [DropdownMenuItem(value: 'female', child: Text('Female')), DropdownMenuItem(value: 'male', child: Text('Male'))], onChanged: (v) => setState(() => _gender = v)),
        if (user.isDriver) ...[
          const SizedBox(height: 20),
          Text('Driver details', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          _info('Vehicle', '${vehicleById(user.vehicleType ?? 'car').label} · ${user.vehicleModel ?? ''}'),
          _info('Registration', user.vehicleNumber ?? 'Not provided'),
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
