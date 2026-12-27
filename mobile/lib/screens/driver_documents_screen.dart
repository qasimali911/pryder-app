import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../api.dart';
import '../state.dart';
import '../widgets.dart';

class DriverDocumentsScreen extends StatefulWidget {
  const DriverDocumentsScreen({super.key});
  @override
  State<DriverDocumentsScreen> createState() => _DriverDocumentsScreenState();
}

class _DriverDocumentsScreenState extends State<DriverDocumentsScreen> {
  final _cnic = TextEditingController();
  final _picker = ImagePicker();
  final Map<String, String> _images = {};
  final List<String> _extraVipPhotos = []; // optional extra car pictures
  static const _extraVipPhotoMax = 6;
  bool _busy = false;
  String? _error;

  // VIP applicants also submit photos of the actual car for admin to check.
  bool get _needsVipPhotos => appState.user?.offersVip == true;
  static const _vipItems = <String, String>{
    'exterior': 'VIP car photo: exterior',
    'interior': 'VIP car photo: interior',
  };

  static const _items = <String, String>{
    'cnicFront': 'CNIC front side',
    'cnicBack': 'CNIC back side',
    'license': 'Driving licence',
    'vehicleRegistration': 'Vehicle registration document',
  };

  @override
  void dispose() { _cnic.dispose(); super.dispose(); }

  Future<String?> _pickImageDataUrl() async {
    final source = await showModalBottomSheet<ImageSource>(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(leading: const Icon(Icons.camera_alt), title: const Text('Take a photo'), onTap: () => Navigator.pop(ctx, ImageSource.camera)),
      ListTile(leading: const Icon(Icons.photo_library), title: const Text('Choose from gallery'), onTap: () => Navigator.pop(ctx, ImageSource.gallery)),
    ])));
    if (source == null) return null;
    final file = await _picker.pickImage(source: source, imageQuality: 65, maxWidth: 1400);
    if (file == null) return null;
    final bytes = await file.readAsBytes();
    final name = file.name.toLowerCase();
    final mime = name.endsWith('.png') ? 'image/png' : (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
    if (bytes.length > 1500 * 1024) {
      if (mounted) showSnack(context, 'Image is too large. Retake it in good light.');
      return null;
    }
    return 'data:$mime;base64,${base64Encode(bytes)}';
  }

  Future<void> _pick(String key) async {
    final dataUrl = await _pickImageDataUrl();
    if (dataUrl == null) return;
    setState(() { _images[key] = dataUrl; _error = null; });
  }

  Future<void> _pickExtraVipPhoto() async {
    if (_extraVipPhotos.length >= _extraVipPhotoMax) return;
    final dataUrl = await _pickImageDataUrl();
    if (dataUrl == null) return;
    setState(() { _extraVipPhotos.add(dataUrl); _error = null; });
  }

  Future<void> _submit() async {
    if (_cnic.text.trim().length < 5) { setState(() => _error = 'Enter your CNIC number.'); return; }
    final missing = _items.keys.where((key) => !_images.containsKey(key)).toList();
    if (missing.isNotEmpty) { setState(() => _error = 'Please photograph all four documents before submitting.'); return; }
    if (_needsVipPhotos && _vipItems.keys.any((key) => !_images.containsKey(key))) {
      setState(() => _error = 'VIP drivers must also submit exterior and interior photos of the car.');
      return;
    }
    setState(() { _busy = true; _error = null; });
    try {
      await Api.uploadDriverDocuments(cnicNumber: _cnic.text.trim(), documents: {for (final key in _items.keys) key: _images[key]!});
      if (_needsVipPhotos) {
        await Api.uploadVipCarPhotos(photos: {for (final key in _vipItems.keys) key: _images[key]!});
        // Extra pictures go one per request so large photos stay under the
        // upload size limit.
        for (final extra in _extraVipPhotos) {
          await Api.uploadVipCarPhotos(extraPhotos: [extra]);
        }
      }
      if (mounted) { showSnack(context, 'Application submitted. Waiting for KYC approval. You can go online after admin verification.'); Navigator.pop(context, true); }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally { if (mounted) setState(() => _busy = false); }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Driver verification')),
    body: SafeArea(child: ListView(padding: const EdgeInsets.all(18), children: [
      const Text('Upload clear photos of your original documents. Only the platform verification team can view these files.', style: TextStyle(height: 1.4)),
      const SizedBox(height: 16),
      TextField(controller: _cnic, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'CNIC number', hintText: 'xxxxx-xxxxxxx-x', border: OutlineInputBorder())),
      const SizedBox(height: 16),
      for (final item in [..._items.entries, if (_needsVipPhotos) ..._vipItems.entries]) Card(child: ListTile(
        leading: Icon(_images.containsKey(item.key) ? Icons.check_circle : Icons.badge_outlined, color: _images.containsKey(item.key) ? Colors.green : null),
        title: Text(item.value), subtitle: Text(_images.containsKey(item.key) ? 'Photo selected' : 'Choose camera or photo gallery'),
        trailing: IconButton(icon: const Icon(Icons.camera_alt), onPressed: _busy ? null : () => _pick(item.key)),
      )),
      if (_needsVipPhotos) ...[
        const SizedBox(height: 8),
        Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('More pictures of your car (optional)', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text('Add up to $_extraVipPhotoMax extra pictures — front, back, sides, seats, dashboard — so admin can judge your car for VIP. ${_extraVipPhotos.length}/$_extraVipPhotoMax added.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          if (_extraVipPhotos.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (var i = 0; i < _extraVipPhotos.length; i++)
                Stack(children: [
                  ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(base64Decode(_extraVipPhotos[i].substring(_extraVipPhotos[i].indexOf(',') + 1)), width: 72, height: 72, fit: BoxFit.cover)),
                  Positioned(right: 0, top: 0, child: IconButton.filledTonal(iconSize: 16, visualDensity: VisualDensity.compact, icon: const Icon(Icons.close), tooltip: 'Remove picture', onPressed: _busy ? null : () => setState(() => _extraVipPhotos.removeAt(i)))),
                ]),
            ]),
          ],
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: _busy || _extraVipPhotos.length >= _extraVipPhotoMax ? null : _pickExtraVipPhoto,
            icon: const Icon(Icons.add_a_photo_outlined),
            label: Text(_extraVipPhotos.length >= _extraVipPhotoMax ? 'Maximum $_extraVipPhotoMax pictures added' : 'Add more car pictures'),
          ),
        ]))),
      ],
      if (_error != null) ...[const SizedBox(height: 8), ErrorText(_error)],
      const SizedBox(height: 12),
      FilledButton(onPressed: _busy ? null : _submit, child: _busy ? const CircularProgressIndicator() : const Text('Submit documents for review')),
      const SizedBox(height: 12),
      Text('After all four documents are submitted, your application will wait for KYC approval. You can go online only after the PRYDER admin team verifies your documents. Never send your CNIC or licence photos through chat.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12)),
    ])),
  );
}
