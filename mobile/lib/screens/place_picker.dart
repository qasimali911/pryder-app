import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';

import '../api.dart';
import '../config.dart';
import '../location.dart';
import '../map_widget.dart';
import '../models.dart';
import '../state.dart';
import '../widgets.dart';

/// Opens the address search screen. Returns the chosen place, or null if the user goes back.
/// [near] makes results close to that point rank first.
Future<Place?> pickPlace(
  BuildContext context,
  String title, {
  LatLng? near,
  bool offerCurrent = true,
}) {
  return Navigator.push<Place>(
    context,
    MaterialPageRoute(
      builder: (_) => PlaceSearchScreen(title: title, near: near, offerCurrent: offerCurrent),
    ),
  );
}

// ---------------------------------------------------------------------------
// Search by address / landmark, use GPS, or drop a pin on the map
// ---------------------------------------------------------------------------

class PlaceSearchScreen extends StatefulWidget {
  final String title;
  final LatLng? near;
  final bool offerCurrent;

  const PlaceSearchScreen({super.key, required this.title, this.near, this.offerCurrent = true});

  @override
  State<PlaceSearchScreen> createState() => _PlaceSearchScreenState();
}

class _PlaceSearchScreenState extends State<PlaceSearchScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  int _seq = 0; // lets us ignore answers to outdated searches
  List<Place> _results = const [];
  bool _searching = false;
  bool _busy = false;
  String? _error;
  String _query = '';
  late final Future<List<Place>> _popular;

  @override
  void initState() {
    super.initState();
    _popular = appState.loadPlaces();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onChanged(String text) {
    _debounce?.cancel();
    final q = text.trim();
    setState(() => _query = q);
    if (q.length < 2) {
      _seq++;
      setState(() {
        _results = const [];
        _searching = false;
        _error = null;
      });
      return;
    }
    // Wait for the user to pause typing: the free map service allows about one request per second.
    _debounce = Timer(const Duration(milliseconds: 300), () => _search(q));
  }

  Future<void> _search(String q) async {
    final seq = ++_seq;
    setState(() {
      _searching = true;
      _error = null;
    });
    try {
      final found = await Api.searchPlaces(q, near: widget.near);
      if (!mounted || seq != _seq) return;
      setState(() => _results = found);
    } on ApiException catch (e) {
      if (mounted && seq == _seq) {
        setState(() {
          _results = const [];
          _error = e.message;
        });
      }
    } finally {
      if (mounted && seq == _seq) setState(() => _searching = false);
    }
  }

  Future<void> _useCurrent() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final res = await LocationService.current();
    if (!mounted) return;
    final point = res.point;
    if (point == null) {
      setState(() {
        _busy = false;
        _error = res.error;
      });
      return;
    }
    try {
      final place = await Api.reverse(point);
      if (mounted) Navigator.pop(context, place);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = e.message;
        });
      }
    }
  }

  Future<void> _chooseOnMap() async {
    final place = await Navigator.push<Place>(
      context,
      MaterialPageRoute(builder: (_) => MapPickerScreen(title: widget.title, initial: widget.near)),
    );
    if (place != null && mounted) Navigator.pop(context, place);
  }

  Widget _placeTile(Place p) {
    final sub = p.address.isNotEmpty ? p.address : p.city;
    return ListTile(
      leading: const Icon(Icons.place_outlined),
      title: Text(p.name),
      subtitle: sub.isEmpty ? null : Text(sub, maxLines: 2, overflow: TextOverflow.ellipsis),
      onTap: () => Navigator.pop(context, p),
    );
  }

  @override
  Widget build(BuildContext context) {
    final primary = Theme.of(context).colorScheme.primary;
    final searchedAndEmpty = _query.length >= 2 && !_searching && _results.isEmpty && _error == null;

    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
              child: TextField(
                controller: _controller,
                autofocus: true,
                onChanged: _onChanged,
                textInputAction: TextInputAction.search,
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: 'Search address, area or landmark',
                  border: const OutlineInputBorder(),
                  suffixIcon: _query.isEmpty
                      ? null
                      : IconButton(
                          icon: const Icon(Icons.clear),
                          onPressed: () {
                            _controller.clear();
                            _onChanged('');
                          },
                        ),
                ),
              ),
            ),
            if (_searching || _busy) const LinearProgressIndicator(),
            Expanded(
              child: ListView(
                children: [
                  if (widget.offerCurrent)
                    ListTile(
                      leading: Icon(Icons.my_location, color: primary),
                      title: const Text('Use my current location'),
                      onTap: _busy ? null : _useCurrent,
                    ),
                  ListTile(
                    leading: Icon(Icons.map_outlined, color: primary),
                    title: const Text('Choose on map'),
                    subtitle: const Text('Move the map and drop a pin'),
                    onTap: _busy ? null : _chooseOnMap,
                  ),
                  const Divider(height: 1),
                  if (_error != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: ErrorText(_error)),
                  if (_query.length < 2)
                    FutureBuilder<List<Place>>(
                      future: _popular,
                      builder: (context, snap) {
                        final list = snap.data;
                        if (list == null || list.isEmpty) {
                          return const Padding(
                            padding: EdgeInsets.all(16),
                            child: Text('Type at least 2 letters of an address, area or landmark.'),
                          );
                        }
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            const Padding(
                              padding: EdgeInsets.fromLTRB(16, 12, 16, 4),
                              child: Text('Popular places', style: TextStyle(fontWeight: FontWeight.bold)),
                            ),
                            for (final p in list) _placeTile(p),
                          ],
                        );
                      },
                    )
                  else ...[
                    for (final p in _results) _placeTile(p),
                    if (searchedAndEmpty)
                      const Padding(
                        padding: EdgeInsets.all(16),
                        child: Text('No places found for this spelling. Try a shorter name (e.g. Kohat, Saddar, University), a nearby landmark, or choose the spot on the map.'),
                      ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Drop a pin: the pin stays in the middle, the map moves underneath it
// ---------------------------------------------------------------------------

class MapPickerScreen extends StatefulWidget {
  final String title;
  final LatLng? initial;

  const MapPickerScreen({super.key, required this.title, this.initial});

  @override
  State<MapPickerScreen> createState() => _MapPickerScreenState();
}

class _MapPickerScreenState extends State<MapPickerScreen> {
  final _controller = MapController();
  bool _ready = false;
  LatLng? _pending;
  late LatLng _center;
  bool _confirming = false;
  bool _locating = false;

  @override
  void initState() {
    super.initState();
    _center = widget.initial ?? pakistanCenter;
    if (widget.initial == null) _locateMe(silent: true);
  }

  void _moveTo(LatLng p) {
    _center = p;
    if (_ready) {
      _controller.move(p, 16);
    } else {
      _pending = p; // applied as soon as the map is ready
    }
  }

  Future<void> _locateMe({bool silent = false}) async {
    setState(() => _locating = true);
    final res = await LocationService.current();
    if (!mounted) return;
    setState(() => _locating = false);
    final point = res.point;
    if (point == null) {
      if (!silent && res.error != null) showSnack(context, res.error!);
      return;
    }
    _moveTo(point);
  }

  Future<void> _confirm() async {
    setState(() => _confirming = true);
    try {
      final place = await Api.reverse(_center);
      if (mounted) Navigator.pop(context, place);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _confirming = false);
        showSnack(context, e.message);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Column(
        children: [
          Expanded(
            child: Stack(
              children: [
                FlutterMap(
                  mapController: _controller,
                  options: MapOptions(
                    initialCenter: _center,
                    initialZoom: widget.initial != null ? 16 : 5,
                    minZoom: 4,
                    maxZoom: 18,
                    interactionOptions: const InteractionOptions(
                      flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
                    ),
                    onMapReady: () {
                      _ready = true;
                      final p = _pending;
                      if (p != null) {
                        _pending = null;
                        _controller.move(p, 16);
                      }
                    },
                    onPositionChanged: (camera, hasGesture) => _center = camera.center,
                  ),
                  children: [
                    TileLayer(
                      urlTemplate: AppConfig.tileUrl(dark: Theme.of(context).brightness == Brightness.dark),
                      additionalOptions: AppConfig.tileAdditionalOptions,
                      userAgentPackageName: AppConfig.tileUserAgent,
                    ),
                    SimpleAttributionWidget(source: Text(AppConfig.tileAttribution)),
                  ],
                ),
                // The pin's tip sits exactly on the map centre.
                IgnorePointer(
                  child: Center(
                    child: Transform.translate(
                      offset: const Offset(0, -22),
                      child: Icon(Icons.location_on, size: 44, color: Colors.red.shade700),
                    ),
                  ),
                ),
                Positioned(
                  right: 12,
                  top: 12,
                  child: FloatingActionButton.small(
                    heroTag: 'locate',
                    onPressed: _locating ? null : () => _locateMe(),
                    child: _locating
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.my_location),
                  ),
                ),
              ],
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                  onPressed: _confirming ? null : _confirm,
                  child: _confirming
                      ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Text('Confirm this location'),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
