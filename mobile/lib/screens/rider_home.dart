import 'dart:async';
import 'dart:convert';

import 'package:url_launcher/url_launcher.dart';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';

import '../api.dart';
import '../config.dart';
import '../location.dart';
import '../map_widget.dart';
import '../models.dart';
import '../realtime.dart';
import '../state.dart';
import '../widgets.dart';
import '../components/fare_negotiation_panel.dart';
import '../components/draggable_sos_button.dart';
import 'history_screen.dart';
import 'profile_screen.dart';
import 'support_screen.dart';
import 'trusted_contacts_screen.dart';
import 'ride_chat_screen.dart';
import 'ride_call_screen.dart';
import 'place_picker.dart';
import 'switch_mode.dart';

// Merchant Raast QR decoded from the BASIT Shop QR supplied for PRYDER Phase 1.
const String _basitShopRaastQrPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAcgAAAHIAQAAAADi2kdHAAADkUlEQVR42u1cS5IsRwiTHL7/leUFiKS981tRYXXM9Cer2EAAQkBR+MPXX4hkJCMZyUhG8v8q+TcAsL4LAKj6Y/+EKPbV/lZ3Rrdn7WnTgShrAmg7jmkJ7juj28v2BMv/IPq7bNQ+9QnbptHtFySpZzlRoiiBEmTnjG4/4J9wXmRnSkAEK2W2Y0rR7VfsKYddtYc6AosVe/WuRLfnJUmSD+0Yx/qd5bHguzO6Peyf2gmUDW0NkXxKQfvO6PaiJIWpKx1fq/TkS6ouSqFXs0S3h+25yIT3UbSCXoXiG+tydHvYP2FIW/9zje2d7cIqcoHhh07bc3kmtBi+Z1D+sIHR7W1JgsJCuJUkizASUaQCmh5S+L77+LbCKNXhtH1Q5I8nuyaNbu/nTw6L8I60QrDD71g0uj0rWXYSAKms1pmzuQOB5oc0dUx0e5gfEsQiEQrGtuUkQdNdecRRdHsdDznQEmp+j90RXbZtYBTdHsdDr0ttHCT3VVSOqaHqx0Wj27v2NAdkYkjDDrn05DpJvXKdT7Dnye1Prd7Z5gT53Dm6vSspgjYnsFFRJVIU/C0UHP+8758mhega1NZ0eH0dFzXdEN0ezp9yiMUa4xNAJ805njAc3d6tV9TVyYwPzUyCJp/KsCh8331+yHazQTeuhWf7GgQr8ybX8+fv5PvPqMlqar8sm/x5nB8CBUkASVDF8alAkDhzuX2Y/HkbD9VIpvcbUAPUY0Xopy3q1Zbo9q5/Uu2TKlCkRj0Ea6qa0NAMwUPn8VA3TzSMUM+V9B4L3XF52Ci6PRxvh2+fXbL6nLHqh46m/xLdHpbsbEn3rAVVV7vqToFqHCRR8c8P1J/N3hKeFMIrYUgvPTDzYF+It4/E1RQoZdl/j1PXalJ0e71eeU2xDrx847euUeaO5M/zfELF0pnQ5BpZ0KpA+QY2o9vD+ZMFe0wA9Rh1U0aeKuKLudHt5Xi7JhBE/vinZvwWIvfCYHR7156g5w/M5ml2ydjVqI3J9FcOS85q2do1etN9mPXAPXkbvu8D+HaRCqYM3nr2boiKwUN3JSHNiHSzQT0VX+v1a8H+96qi27v5c56D8X7MfMKidpHnJ3wGD2HvaM/hzqs9FBY89DlJdi0q27Anwqo0Tf/zU5IaIOTOWBefLlCj2/P1yjwboRuf75GpDraz6DDPs4luz+Pbef85NK4d7w2+Pe6f0VAkIxnJSEYykv/p9Q+zlz+AnRqiIwAAAABJRU5ErkJggg==';
const String _basitShopTillId = '985156678';

class RiderHome extends StatefulWidget {
  const RiderHome({super.key});

  @override
  State<RiderHome> createState() => _RiderHomeState();
}

class _RiderHomeState extends State<RiderHome> {
  Place? _pickup;
  Place? _dropoff;
  Quote? _quote;
  String _vehicle = 'car';
  String _paymentMethod = 'cash';
  String _preferredDriverGender = 'any';
  String _serviceTier = 'normal'; // car rides only: 'normal' | 'ac' | 'vip'
  final TextEditingController _paymentReferenceController = TextEditingController();
  bool _paymentReferenceSubmitted = false;
  bool _quoting = false;
  bool _requesting = false;
  String? _error;

  // GPS and drivers around the rider
  LatLng? _me;
  String? _locError;
  bool _locating = false;
  List<NearbyDriver> _nearby = const [];
  Map<String, Place> _favourites = const {};

  Ride? _ride;
  int _stars = 5;
  bool _rated = false;
  final _ratingComment = TextEditingController();

  Timer? _timer;
  Timer? _nearbyTimer;
  Timer? _etaCountdownTimer;
  DateTime? _etaArrivalAt;
  DateTime? _etaGpsAt; // GPS timestamp the current ETA countdown is based on
  StreamSubscription<RealtimeEvent>? _events;
  StreamSubscription<LatLng>? _shareLocationSub;
  String? _sharingRideId;
  String? _shareUrl;
  bool _polling = false;
  bool _pollAgain = false;
  DateTime _lastPoll = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    appState.loadPlaces().ignore();
    _loadFavourites();
    _locate();
    _poll();
    // The server tells us the moment something changes (driver accepted, arrived, moved...).
    _events = Realtime.instance.events.listen((_) => _poll());
    _timer = Timer.periodic(AppConfig.pollInterval, (_) => _onTick());
    // Animate the rider-facing countdown; server ETA is refreshed on driver GPS updates.
    _etaCountdownTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted || _ride?.status != 'accepted' || _ride?.etaMin == null) return;
      if (_etaArrivalAt != null && DateTime.now().isBefore(_etaArrivalAt!)) setState(() {});
    });
    _nearbyTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      if (_ride == null) _fetchNearby();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _nearbyTimer?.cancel();
    _etaCountdownTimer?.cancel();
    _events?.cancel();
    _shareLocationSub?.cancel();
    _paymentReferenceController.dispose();
    _ratingComment.dispose();
    super.dispose();
  }

  /// With the live connection up, polling is only a slow safety net. Without it, poll every 3 seconds.
  void _onTick() {
    // Active ride: always poll fast. Realtime ride_update events do not carry
    // every driver GPS move, so the 30s safety poll left the marker static.
    final active = _ride != null && _ride!.isActive;
    final every = active
        ? AppConfig.activeRidePollInterval
        : (Realtime.instance.connected.value ? AppConfig.safetyPollInterval : AppConfig.pollInterval);
    if (DateTime.now().difference(_lastPoll) >= every) _poll();
  }

  bool _samePlace(Place? a, Place? b) => a != null && b != null && a.lat == b.lat && a.lng == b.lng;

  // ---- saved Home / Work locations ----

  Future<void> _loadFavourites() async {
    try {
      final places = await Api.favouritePlaces();
      if (mounted) setState(() => _favourites = places);
    } on ApiException catch (e) {
      if (e.isUnauthorized) appState.signOut();
    }
  }

  Future<void> _saveFavourite(String slot, Place? place) async {
    if (place == null) { showSnack(context, 'Choose a location first.'); return; }
    try {
      final places = await Api.saveFavouritePlace(slot, place);
      if (mounted) { setState(() => _favourites = places); showSnack(context, '${slot == 'home' ? 'Home' : 'Work'} location saved.'); }
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  void _useFavourite(String slot, bool asPickup) {
    final place = _favourites[slot];
    if (place == null) return;
    setState(() { if (asPickup) _pickup = place; else _dropoff = place; });
    _updateQuote();
    if (asPickup) _fetchNearby();
  }

  // ---- GPS ----

  Future<void> _locate() async {
    setState(() {
      _locating = true;
      _locError = null;
    });
    final res = await LocationService.current();
    if (!mounted) return;
    setState(() {
      _locating = false;
      _me = res.point;
      _locError = res.error;
    });
    final point = res.point;
    if (point == null) return;
    _fetchNearby();
    if (_pickup == null) await _setPickupFromGps(point);
  }

  /// Uses the GPS position as the pickup, then replaces the placeholder with the real address.
  Future<void> _setPickupFromGps(LatLng p) async {
    final placeholder = Place(name: 'Current location', lat: p.latitude, lng: p.longitude);
    setState(() => _pickup = placeholder);
    _updateQuote();
    try {
      final named = await Api.reverse(p);
      if (mounted && identical(_pickup, placeholder)) setState(() => _pickup = named);
    } on ApiException {
      // keep the placeholder name
    }
  }

  Future<void> _fetchNearby() async {
    final center = _pickup?.latLng ?? _me;
    if (center == null) return;
    try {
      final drivers = await Api.nearbyDrivers(center);
      if (mounted) setState(() => _nearby = drivers);
    } on ApiException catch (e) {
      if (e.isUnauthorized) appState.signOut();
    }
  }

  // ---- polling the server for ride updates ----

  Future<void> _poll() async {
    if (_polling) {
      _pollAgain = true; // an update arrived while loading: load once more when done
      return;
    }
    _polling = true;
    _lastPoll = DateTime.now();
    try {
      final current = _ride;
      Ride? next;
      if (current == null) {
        next = await Api.activeRide();
      } else if (current.isActive) {
        next = await Api.getRide(current.id);
      } else {
        return; // a finished ride stays on screen until the rider taps Done
      }
      if (!mounted) return;
      if (next != null && next.status == 'cancelled') {
        setState(() => _ride = null);
        showSnack(
          context,
          next.cancelledBy == 'system' ? 'No driver accepted in time. Please try again.' : 'Ride cancelled.',
        );
        return;
      }
      if (next != null && current == null) {
        _stars = 5;
        _rated = false;
        _ratingComment.clear();
      }
      setState(() {
        _ride = next;
        if (next?.status == 'accepted' && next?.etaMin != null) {
          // Only rebase the countdown on a NEW driver GPS fix. Rebasing on
          // every poll reset the ETA upward (e.g. back to 02:59 repeatedly)
          // even though the driver had not moved / no fresh GPS had arrived.
          final gpsAt = next!.driver?.locationUpdatedAt;
          if (_etaArrivalAt == null || gpsAt == null || _etaGpsAt == null || gpsAt.isAfter(_etaGpsAt!)) {
            _etaArrivalAt = DateTime.now().add(Duration(minutes: next.etaMin!));
            _etaGpsAt = gpsAt;
          }
        } else {
          _etaArrivalAt = null;
          _etaGpsAt = null;
        }
      });
      if (next != null && next.status == 'started' && next.locationShareActive) {
        _resumeLocationSharing(next);
      } else if (next == null || next.status != 'started' || !next.locationShareActive) {
        if (_sharingRideId != null) {
          _shareLocationSub?.cancel();
          _shareLocationSub = null;
          _sharingRideId = null;
          _shareUrl = null;
        }
      }
    } on ApiException catch (e) {
      if (e.isUnauthorized) appState.signOut();
    } finally {
      _polling = false;
      if (_pollAgain && mounted) {
        _pollAgain = false;
        _poll();
      }
    }
  }

  // ---- booking ----

  Future<void> _pick(bool isPickup) async {
    final place = await pickPlace(
      context,
      isPickup ? 'Pickup location' : 'Where to?',
      near: isPickup ? (_me ?? _dropoff?.latLng) : (_pickup?.latLng ?? _me),
      offerCurrent: isPickup,
    );
    if (place == null || !mounted) return;
    setState(() {
      if (isPickup) {
        _pickup = place;
      } else {
        _dropoff = place;
      }
    });
    _updateQuote();
    if (isPickup) _fetchNearby();
  }

  Future<void> _updateQuote() async {
    final p = _pickup;
    final d = _dropoff;
    if (p == null || d == null) {
      setState(() {
        _quote = null;
        _error = null;
      });
      return;
    }
    setState(() {
      _quoting = true;
      _error = null;
    });
    try {
      final q = await Api.estimate(p, d);
      if (!mounted || !_samePlace(p, _pickup) || !_samePlace(d, _dropoff)) return;
      setState(() => _quote = q);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _quote = null;
          _error = e.message;
        });
      }
    } finally {
      if (mounted) setState(() => _quoting = false);
    }
  }

  Future<void> _request() async {
    final p = _pickup;
    final d = _dropoff;
    if (p == null || d == null) return;
    setState(() {
      _requesting = true;
      _error = null;
    });
    try {
      final requestedGender = appState.user?.gender == 'female' ? _preferredDriverGender : 'any';
      final ride = await Api.requestRide(vehicleType: _vehicle, pickup: p, dropoff: d, paymentMethod: _paymentMethod, preferredDriverGender: requestedGender, serviceTier: _vehicle == 'car' ? _serviceTier : 'normal');
      if (mounted) {
        setState(() {
          _ride = ride;
          _stars = 5;
          _rated = false;
          _ratingComment.clear();
          _paymentReferenceSubmitted = false;
          _paymentReferenceController.clear();
        });
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _requesting = false);
    }
  }

  Future<void> _cancel() async {
    final r = _ride;
    if (r == null) return;
    const reasons = ['Driver is taking too long', 'I changed my mind', 'Booked by mistake', 'Pickup or destination is incorrect', 'Fare is too high', 'Found another ride', 'Other'];
    final otherController = TextEditingController();
    String selected = reasons.first;
    final reason = await showDialog<String>(context: context, builder: (ctx) => StatefulBuilder(builder: (ctx, refresh) => AlertDialog(
      title: const Text('Why are you cancelling?'),
      content: SizedBox(width: 380, child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
        ...reasons.map((item) => RadioListTile<String>(dense: true, contentPadding: EdgeInsets.zero, value: item, groupValue: selected, onChanged: (v) => refresh(() => selected = v!), title: Text(item))),
        if (selected == 'Other') TextField(controller: otherController, maxLength: 240, decoration: const InputDecoration(labelText: 'Tell us why (optional)', border: OutlineInputBorder())),
      ]))),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Keep ride')), FilledButton(onPressed: () => Navigator.pop(ctx, selected == 'Other' && otherController.text.trim().isNotEmpty ? otherController.text.trim() : selected), child: const Text('Confirm cancellation'))],
    )));
    otherController.dispose();
    if (reason == null || !mounted) return;
    try {
      await Api.cancelRide(r.id, reason: reason);
      if (mounted) { setState(() => _ride = null); showSnack(context, 'Ride cancelled. Thank you for your feedback.'); }
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  Future<void> _submitRating() async {
    final r = _ride;
    if (r == null) return;
    try {
      await Api.rateRide(r.id, _stars, comment: _ratingComment.text);
      if (mounted) setState(() => _rated = true);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    }
  }

  Future<void> _triggerSos(Ride ride) async {
    final ok = await confirm(context, 'Send emergency SOS?', 'Your current GPS location and account details will be sent to the platform operations dashboard. Your driver will also be notified. If you are in immediate danger, contact local emergency services too.', yes: 'Send SOS');
    if (!ok || !mounted) return;
    var here = _me;
    if (here == null) here = (await LocationService.current()).point;
    if (here == null) { if (mounted) showSnack(context, 'We could not get your GPS location. Turn on location and try again.'); return; }
    try {
      final message = await Api.sendSos(lat: here.latitude, lng: here.longitude, rideId: ride.id);
      if (mounted) await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('SOS alert sent'), content: Text(message),
        actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK'))],
      ));
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  void _resumeLocationSharing(Ride ride) {
    if (_sharingRideId == ride.id && _shareLocationSub != null) return;
    _sharingRideId = ride.id;
    _shareLocationSub?.cancel();
    _shareLocationSub = null;
    _shareLocationSub = LocationService.stream(background: true).listen((point) {
      Api.updateRideSharedLocation(ride.id, point).catchError((_) {});
    }, onError: (_) {});
  }

  Future<void> _startLocationSharing(Ride ride) async {
    try {
      final contacts = await Api.trustedContacts();
      if (!mounted) return;
      if (contacts.isEmpty) {
        final go = await confirm(context, 'Add trusted contacts', 'Add at least one trusted contact before sharing your live ride location.', yes: 'Add contacts', no: 'Not now');
        if (go && mounted) await Navigator.push(context, MaterialPageRoute(builder: (_) => const TrustedContactsScreen()));
        return;
      }
      final selected = <String>{};
      final chosen = await showDialog<List<String>>(
        context: context,
        builder: (ctx) => StatefulBuilder(builder: (ctx, refresh) => AlertDialog(
          title: const Text('Share live location'),
          content: SizedBox(width: 360, child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('Choose the trusted contacts who should receive your live location link.'),
            const SizedBox(height: 8),
            ...contacts.map((c) => CheckboxListTile(
              dense: true, contentPadding: EdgeInsets.zero,
              title: Text(c['name'] as String? ?? ''), subtitle: Text(c['phone'] as String? ?? ''),
              value: selected.contains(c['id']),
              onChanged: (v) => refresh(() { if (v == true) { selected.add(c['id'] as String); } else { selected.remove(c['id']); } }),
            )),
          ])),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')), FilledButton(onPressed: selected.isEmpty ? null : () => Navigator.pop(ctx, selected.toList()), child: const Text('Share location'))],
        )),
      );
      if (chosen == null || chosen.isEmpty || !mounted) return;
      final permissionError = await LocationService.ensureBackgroundPermission();
      if (permissionError != null) {
        final proceed = await confirm(context, 'Allow location access', '$permissionError Live sharing works best with Always / background location permission so your trusted contacts can still see updates when the app is in the background. Continue with foreground sharing?', yes: 'Continue', no: 'Cancel');
        if (!proceed || !mounted) return;
      }
      final result = await Api.startRideLocationShare(ride.id, chosen);
      final link = result['shareUrl'] as String;
      await _shareLocationSub?.cancel();
      _shareLocationSub = null;
      setState(() { _sharingRideId = ride.id; _shareUrl = link; });
      final initial = await LocationService.current();
      if (initial.point != null) await Api.updateRideSharedLocation(ride.id, initial.point!);
      _resumeLocationSharing(ride);
      final selectedContacts = (result['contacts'] as List).cast<Map<String, dynamic>>();
      if (mounted) {
        await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Live location is ready'),
          content: SelectableText('Your location is now updating. Send this private link to your selected trusted contacts:\n\n$link\n\nSharing ends when the ride ends or you stop it.'),
          actions: [
            ...selectedContacts.map((contact) => TextButton(onPressed: () async {
              final phone = contact['phone'] as String;
              final sms = Uri(scheme: 'sms', path: phone, queryParameters: {'body': 'I am on a PRYDER ride. Follow my live location here: $link'});
              await launchUrl(sms, mode: LaunchMode.externalApplication);
            }, child: Text('Text ${contact['name']}'))),
            FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('Done')),
          ],
        ));
      }
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  Future<void> _stopLocationSharing() async {
    final id = _sharingRideId;
    if (id == null) return;
    try {
      await Api.stopRideLocationShare(id);
      await _shareLocationSub?.cancel();
      _shareLocationSub = null;
      if (mounted) setState(() { _sharingRideId = null; _shareUrl = null; });
      if (mounted) showSnack(context, 'Live location sharing stopped.');
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  Future<void> _logout() async {
    final ok = await confirm(context, 'Log out?', 'You can log back in with your phone number.', yes: 'Log out');
    if (ok) await appState.signOut();
  }

  // ---- UI ----

  @override
  Widget build(BuildContext context) {
    final ride = _ride;
    return Scaffold(
      appBar: AppBar(
        title: Row(children: [
          ClipRRect(borderRadius: BorderRadius.circular(11), child: Image.asset('assets/pryder_app_icon.png', width: 34, height: 34)),
          const SizedBox(width: 10),
          Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text('PRYDER', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900, letterSpacing: 1.4)),
            Text('RIDER SPACE', style: TextStyle(fontSize: 9, color: Theme.of(context).colorScheme.onSurfaceVariant, letterSpacing: 1.6, fontWeight: FontWeight.w700)),
          ]),
        ]),
        actions: [
          IconButton(icon: const Icon(Icons.support_agent_rounded), tooltip: 'Support chat', onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const SupportScreen()))),
          IconButton(icon: const Icon(Icons.shield_outlined), tooltip: 'Trusted contacts and rider security', onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const TrustedContactsScreen()))),
          IconButton(icon: const Icon(Icons.person_outline_rounded), tooltip: 'My profile', onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ProfileScreen()))),
          IconButton(
            icon: const Icon(Icons.history),
            tooltip: 'Ride history',
            onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const HistoryScreen())),
          ),
          IconButton(icon: const Icon(Icons.logout), tooltip: 'Log out', onPressed: _logout),
        ],
      ),
      body: Stack(children: [
        SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 920),
              child: ride == null ? _bookingForm() : _rideView(ride),
            ),
          ),
        ),
        if (ride != null && ride.isActive) Positioned.fill(child: DraggableSosButton(
          storageKey: 'pryder_rider_sos_position', onPressed: () => _triggerSos(ride),
        )),
      ]),
    );
  }

  /// Map on the booking screen: you, your pickup / drop-off, the route and free drivers nearby.
  Widget _bookingMap() {
    final pickup = _pickup;
    final dropoff = _dropoff;
    final markers = <MapMarker>[
      for (final d in _nearby) MapMarker(d.point, vehicleById(d.vehicleType).icon, vehicleColor(d.vehicleType)),
      if (_me != null) MapMarker.me(_me!),
      if (pickup != null) MapMarker(pickup.latLng, Icons.location_on, Colors.green.shade700, pin: true),
      if (dropoff != null) MapMarker(dropoff.latLng, Icons.location_on, Colors.red.shade700, pin: true),
    ];
    final fit = <LatLng>[
      if (pickup != null) pickup.latLng,
      if (dropoff != null) dropoff.latLng,
    ];
    if (fit.isEmpty && _me != null) fit.add(_me!);

    return RideMap(
      markers: markers,
      route: dropoff != null ? (_quote?.route ?? const []) : const [],
      fitPoints: fit,
      fitKey: '${pickup?.lat},${pickup?.lng},${dropoff?.lat},${dropoff?.lng},${_me != null}',
      zones: const [peshawarAirportZone, kohatWaitingZone],
      congestion: _quote?.congestion,
      etaLabel: _quote == null ? null : '${_quote!.options.values.first.durationMin} min',
    );
  }

  Widget _bookingForm() {
    final firstName = (appState.user?.name ?? '').split(' ').first;
    final quote = _quote;
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
      children: [
        _riderWelcome(firstName),
        const SizedBox(height: 14),
        const EarnWithPryderCard(),
        const SizedBox(height: 18),
        _sectionLabel('YOUR JOURNEY', 'Choose your pickup and destination'),
        const SizedBox(height: 10),
        ClipRRect(borderRadius: BorderRadius.circular(22), child: _bookingMap()),
        const SizedBox(height: 10),
        _mapCaption(),
        const SizedBox(height: 12),
        PlaceField(
          label: 'Pickup location',
          place: _pickup,
          icon: Icons.circle,
          color: Colors.green.shade700,
          onTap: () => _pick(true),
        ),
        PlaceField(
          label: 'Where to?',
          place: _dropoff,
          icon: Icons.location_on,
          color: Colors.red.shade700,
          onTap: () => _pick(false),
        ),
        const SizedBox(height: 8),
        Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('FAVOURITE LOCATIONS', style: TextStyle(fontWeight: FontWeight.w800, letterSpacing: 1, fontSize: 11)),
          const SizedBox(height: 8),
          for (final slot in ['home', 'work']) ...[
            Row(children: [
              Icon(slot == 'home' ? Icons.home_rounded : Icons.work_rounded, size: 18),
              const SizedBox(width: 8),
              Expanded(child: Text(_favourites[slot]?.name ?? (slot == 'home' ? 'Home not saved' : 'Work not saved'), maxLines: 1, overflow: TextOverflow.ellipsis)),
              IconButton(tooltip: 'Use as pickup', onPressed: _favourites[slot] == null ? null : () => _useFavourite(slot, true), icon: const Icon(Icons.trip_origin)),
              IconButton(tooltip: 'Use as destination', onPressed: _favourites[slot] == null ? null : () => _useFavourite(slot, false), icon: const Icon(Icons.flag_outlined)),
              PopupMenuButton<String>(tooltip: 'Save a selected location', onSelected: (which) => _saveFavourite(slot, which == 'pickup' ? _pickup : _dropoff), itemBuilder: (_) => const [PopupMenuItem(value: 'pickup', child: Text('Save current pickup')), PopupMenuItem(value: 'dropoff', child: Text('Save current destination'))], icon: const Icon(Icons.bookmark_add_outlined)),
            ]),
            if (slot == 'home') const Divider(height: 8),
          ],
          Text('Circle = pickup · Flag = destination · Bookmark = save a selected location.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 11)),
        ]))),
        if (_quoting) const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: LinearProgressIndicator()),
        if (quote != null) ...[
          const SizedBox(height: 8),
          Text('Estimated fare  ·  ${quote.distanceKm.toStringAsFixed(1)} km', style: Theme.of(context).textTheme.titleMedium),
          Text('The final fare may change only if you and your driver agree to a fare negotiation.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12)),
          const SizedBox(height: 8),
          for (final v in vehicles) _vehicleOption(v, v.id == 'car' && _serviceTier != 'normal' ? (quote.options[_serviceTier == 'vip' ? 'car_vip' : 'car_ac'] ?? quote.options[v.id]) : quote.options[v.id]),
          if (_vehicle == 'car') ...[
            const SizedBox(height: 8),
            Text('Car type', style: Theme.of(context).textTheme.titleMedium),
            Card(child: Column(children: [
              RadioListTile<String>(
                value: 'normal', groupValue: _serviceTier,
                onChanged: (v) => setState(() => _serviceTier = v!),
                title: const Text('Normal car'),
                subtitle: Text(quote.options['car'] == null ? 'Any car driver' : 'Any car driver · ${pkr(quote.options['car']!.fare)}'),
              ),
              const Divider(height: 1),
              RadioListTile<String>(
                value: 'ac', groupValue: _serviceTier,
                onChanged: (v) => setState(() => _serviceTier = v!),
                title: const Text('AC car'),
                subtitle: Text(quote.options['car_ac'] == null ? 'Air-conditioned cars only' : 'Air-conditioned cars only · ${pkr(quote.options['car_ac']!.fare)}'),
              ),
              const Divider(height: 1),
              RadioListTile<String>(
                value: 'vip', groupValue: _serviceTier,
                onChanged: (v) => setState(() => _serviceTier = v!),
                title: const Text('VIP car'),
                subtitle: Text(quote.options['car_vip'] == null ? 'Premium AC cars, admin-approved drivers' : 'Premium AC cars, admin-approved drivers · ${pkr(quote.options['car_vip']!.fare)}'),
              ),
            ])),
          ],
          const SizedBox(height: 8),
          if (appState.user?.gender == 'female') ...[
            Text('Driver preference', style: Theme.of(context).textTheme.titleMedium),
            Card(child: Column(children: [
              RadioListTile<String>(
                value: 'any', groupValue: _preferredDriverGender,
                onChanged: (v) => setState(() => _preferredDriverGender = v!),
                title: const Text('Any available driver'),
              ),
              const Divider(height: 1),
              RadioListTile<String>(
                value: 'female', groupValue: _preferredDriverGender,
                onChanged: (v) => setState(() => _preferredDriverGender = v!),
                title: const Text('Female drivers only'),
                subtitle: const Text('Your request will only be sent to eligible female drivers. If none are available, you can wait or cancel.'),
              ),
            ])),
          ],
          Text('Payment method', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Card(child: Column(children: [
            RadioListTile<String>(value: 'cash', groupValue: _paymentMethod, onChanged: (v) => setState(() => _paymentMethod = v!), title: const Text('Cash'), subtitle: const Text('Pay the driver after the ride')),
            const Divider(height: 1),
            RadioListTile<String>(value: 'wallet', groupValue: _paymentMethod, onChanged: (v) => setState(() => _paymentMethod = v!), title: const Text('PRYDER wallet'), subtitle: const Text('Fare is held from your wallet balance and refunded if you cancel')),
            const Divider(height: 1),
            RadioListTile<String>(value: 'jazzcash', groupValue: _paymentMethod, onChanged: (v) => setState(() => _paymentMethod = v!), title: const Text('JazzCash'), subtitle: const Text('Wallet transfer · transaction reference reviewed by admin')),
            const Divider(height: 1),
            RadioListTile<String>(value: 'easypaisa', groupValue: _paymentMethod, onChanged: (v) => setState(() => _paymentMethod = v!), title: const Text('Easypaisa'), subtitle: const Text('Wallet transfer · transaction reference reviewed by admin')),
          ])),
          if (_paymentMethod == 'jazzcash' || _paymentMethod == 'easypaisa') Padding(padding: EdgeInsets.only(top: 4), child: Text('Wallet checkout is currently manual, not an automatic in-app gateway. Do not send money until you receive the official business wallet details.', style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 12))),
        ],
        ErrorText(_error),
        const SizedBox(height: 12),
        FilledButton(
          style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
          onPressed: (quote == null || _requesting) ? null : _request,
          child: _requesting
              ? const SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2))
              : Text(quote == null ? 'Choose pickup and drop-off' : 'Request ${_vehicle == 'car' && _serviceTier == 'vip' ? 'VIP car' : _vehicle == 'car' && _serviceTier == 'ac' ? 'AC car' : vehicleById(_vehicle).label}'),
        ),
      ],
    );
  }

  Widget _riderWelcome(String firstName) {
    final user = appState.user;
    ImageProvider? photo;
    final raw = user?.profilePhotoData;
    if (raw != null && raw.startsWith('data:image/')) {
      try { photo = MemoryImage(base64Decode(raw.substring(raw.indexOf(',') + 1))); } catch (_) {}
    }
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(24),
        gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Theme.of(context).colorScheme.primaryContainer, Theme.of(context).colorScheme.secondaryContainer, Theme.of(context).colorScheme.surface]),
        border: Border.all(color: Theme.of(context).colorScheme.outline),
      ),
      child: Row(children: [
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('GOOD TO SEE YOU', style: TextStyle(color: Theme.of(context).colorScheme.primary, fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.8)),
          const SizedBox(height: 7),
          Text('Hi $firstName, where to?', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontSize: 23)),
          const SizedBox(height: 6),
          Text('A comfortable ride is just a few taps away.', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, height: 1.35)),
        ])),
        const SizedBox(width: 12),
        CircleAvatar(radius: 28, backgroundColor: Theme.of(context).colorScheme.secondaryContainer, backgroundImage: photo, child: photo == null ? Icon(Icons.person_rounded, color: Theme.of(context).colorScheme.primary, size: 29) : null),
      ]),
    );
  }

  Widget _sectionLabel(String eyebrow, String title) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Text(eyebrow, style: TextStyle(color: Theme.of(context).colorScheme.primary, fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5)),
    const SizedBox(height: 4),
    Text(title, style: Theme.of(context).textTheme.titleMedium),
  ]);

  /// One line under the map: GPS problems, or how many drivers are around.
  Widget _mapCaption() {
    if (_locating) {
      return Text('Finding your location...', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant));
    }
    if (_locError != null) {
      return Row(
        children: [
          Icon(Icons.location_off, size: 18, color: Theme.of(context).colorScheme.error),
          const SizedBox(width: 6),
          Expanded(child: Text(_locError!, style: TextStyle(color: Theme.of(context).colorScheme.error, fontSize: 12))),
          TextButton(onPressed: _locate, child: const Text('Retry')),
        ],
      );
    }
    final count = _nearby.length;
    final text = count == 0 ? 'No free drivers within 5 km right now' : '$count free driver${count == 1 ? '' : 's'} near you';
    return Row(
      children: [
        Icon(Icons.directions_car_outlined, size: 18, color: Theme.of(context).colorScheme.onSurfaceVariant),
        const SizedBox(width: 6),
        Text(text, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      ],
    );
  }

  Widget _vehicleOption(VehicleInfo v, FareOption? option) {
    if (option == null) return const SizedBox.shrink();
    final selected = _vehicle == v.id;
    final primary = Theme.of(context).colorScheme.primary;
    final nearbyCount = _nearby.where((d) => d.vehicleType == v.id && (v.id != 'car' || _serviceTier == 'normal' || (_serviceTier == 'ac' ? d.hasAirConditioning : d.vipApproved))).length;
    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: selected ? primary : Colors.transparent, width: 2),
      ),
      child: ListTile(
        leading: Icon(v.icon, size: 32, color: selected ? primary : null),
        title: Text(v.label, style: const TextStyle(fontWeight: FontWeight.bold)),
        subtitle: Text('${option.durationMin} min  ·  ${nearbyCount == 0 ? v.blurb : '$nearbyCount nearby'}'),
        trailing: Text(pkr(option.fare), style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
        onTap: () => setState(() => _vehicle = v.id),
      ),
    );
  }

  /// Map during a ride: pickup, drop-off, the route, and the driver moving in real time.
  String _relativeTime(DateTime time) {
    final seconds = DateTime.now().difference(time).inSeconds;
    if (seconds < 10) return 'just now';
    if (seconds < 60) return '$seconds sec ago';
    return '${(seconds / 60).floor()} min ago';
  }

  Widget _rideMap(Ride ride) {
    final driverPos = ride.driver?.location;
    final markers = <MapMarker>[
      MapMarker(ride.pickup.latLng, Icons.location_on, Colors.green.shade700, pin: true),
      MapMarker(ride.dropoff.latLng, Icons.location_on, Colors.red.shade700, pin: true),
      if (driverPos != null)
        MapMarker.driver(driverPos, vehicleColor(ride.vehicleType), vehicleType: ride.vehicleType,
            bearing: bearingDegrees(driverPos, ride.status == 'started' ? ride.dropoff.latLng : ride.pickup.latLng)),
    ];
    return RideMap(
      markers: markers,
      route: ride.route,
      fitPoints: [ride.pickup.latLng, ride.dropoff.latLng, if (driverPos != null) driverPos],
      fitKey: '${ride.id}-${ride.status}-${driverPos != null}',
      congestion: ride.routeCongestion,
      etaLabel: ride.etaMin == null ? null : '${ride.etaMin} min away',
    );
  }

  int? _liveEtaSeconds(Ride ride) {
    if (ride.status != 'accepted' || ride.etaMin == null) return null;
    final target = _etaArrivalAt;
    if (target == null) return ride.etaMin! * 60;
    return target.difference(DateTime.now()).inSeconds.clamp(0, 24 * 60 * 60);
  }

  String _formatEtaCountdown(int seconds) {
    final minutes = seconds ~/ 60;
    final remainingSeconds = seconds % 60;
    return '${minutes.toString().padLeft(2, '0')}:${remainingSeconds.toString().padLeft(2, '0')}';
  }

  Widget _rideView(Ride ride) {
    final vehicle = vehicleById(ride.vehicleType);
    final summary = RouteSummary(
      pickup: ride.pickup,
      dropoff: ride.dropoff,
      distanceKm: ride.distanceKm,
      durationMin: ride.durationMin,
      fare: ride.fare,
    );
    final eta = ride.etaMin;
    final etaSeconds = _liveEtaSeconds(ride);
    final etaCountdown = etaSeconds == null ? null : _formatEtaCountdown(etaSeconds);

    switch (ride.status) {
      case 'requested':
        return ListView(padding: const EdgeInsets.all(16), children: [
          StatusHeadline(
            icon: Icons.search,
            busy: true,
            title: 'Finding your ${vehicle.label.toLowerCase()}...',
            subtitle: 'Nearby drivers are being notified',
          ),
          const SizedBox(height: 12),
          _rideMap(ride),
          const SizedBox(height: 12),
          summary,
          const SizedBox(height: 8),
          OutlinedButton(onPressed: _cancel, child: const Text('Cancel request')),
        ]);

      case 'accepted':
      case 'arrived':
        final arrived = ride.status == 'arrived';
        return ListView(padding: const EdgeInsets.all(16), children: [
          StatusHeadline(
            icon: arrived ? Icons.where_to_vote : vehicle.icon,
            title: arrived ? 'Your driver has arrived' : 'Your driver is on the way',
            subtitle: arrived
                ? 'Share your PIN to start the trip'
                : (etaCountdown != null ? 'Driver arriving in $etaCountdown' : 'Be ready at ${ride.pickup.name}'),
          ),
          const SizedBox(height: 12),
          _rideMap(ride),
          const SizedBox(height: 12),
          if (!arrived) Card(child: ListTile(leading: const Icon(Icons.schedule_rounded), title: Text(etaCountdown != null ? 'Driver arriving in $etaCountdown' : 'Calculating driver arrival time…'), subtitle: Text(ride.driver?.locationUpdatedAt == null ? 'Waiting for a fresh driver GPS update' : 'Live GPS · updated ${_relativeTime(ride.driver!.locationUpdatedAt!)}'))),
          if (ride.driver != null) PartyTile(party: ride.driver!, showVehicle: true),
          if (ride.driver != null) _rideContactActions(ride),
          FareNegotiationPanel(ride: ride, isDriver: false, onChanged: () => _poll()),
          if (ride.pin != null) _pinCard(ride.pin!),
          summary,
          const SizedBox(height: 8),
          OutlinedButton(onPressed: _cancel, child: const Text('Cancel ride')),
        ]);

      case 'started':
        return ListView(padding: const EdgeInsets.all(16), children: [
          StatusHeadline(
            icon: vehicle.icon,
            title: 'On your way',
            subtitle: eta != null ? '${ride.dropoff.name}  ·  about $eta min left' : 'Heading to ${ride.dropoff.name}',
          ),
          const SizedBox(height: 12),
          _rideMap(ride),
          const SizedBox(height: 12),
          Card(child: Padding(padding: const EdgeInsets.all(14), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [Icon(Icons.shield_outlined, color: Theme.of(context).colorScheme.primary), SizedBox(width: 8), Text('Rider security check', style: TextStyle(fontWeight: FontWeight.bold))]),
            const SizedBox(height: 6),
            Text(_sharingRideId == ride.id ? 'Your live location is being shared with your selected trusted contacts.' : 'Let people you trust follow your live location during this ride.'),
            const SizedBox(height: 10),
            if (_sharingRideId == ride.id || ride.locationShareActive) OutlinedButton.icon(onPressed: _stopLocationSharing, icon: const Icon(Icons.location_off_outlined), label: const Text('Stop live location sharing'))
            else FilledButton.tonalIcon(onPressed: () => _startLocationSharing(ride), icon: const Icon(Icons.share_location), label: const Text('Share live location with trusted contacts')),
          ]))),
          const SizedBox(height: 12),
          if (ride.driver != null) PartyTile(party: ride.driver!, showVehicle: true),
          if (ride.driver != null) _rideContactActions(ride),
          summary,
        ]);

      default: // completed
        return ListView(padding: const EdgeInsets.all(16), children: [
          const StatusHeadline(icon: Icons.check_circle, title: 'You have arrived'),
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(ride.paymentMethod == 'cash' ? 'Pay your driver in cash' : ride.paymentMethod == 'wallet' ? 'Paid from your PRYDER wallet' : 'Payment via ${ride.paymentMethod == 'jazzcash' ? 'JazzCash' : 'Easypaisa'}', style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 4),
                  Text(pkr(ride.fare), style: Theme.of(context).textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.bold)),
                  const SizedBox(height: 6),
                  Text('Payment status: ${_paymentReferenceSubmitted || ride.paymentStatus == 'pending_review' ? 'pending admin review' : ride.paymentStatus.replaceAll('_', ' ')}'),
                  if ((ride.paymentMethod == 'jazzcash' || ride.paymentMethod == 'easypaisa') && ride.paymentStatus != 'paid' && ride.paymentStatus != 'pending_review' && !_paymentReferenceSubmitted) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(16), border: Border.all(color: Theme.of(context).colorScheme.outlineVariant)),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        const Text('Pay PRYDER · BASIT Shop', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                        const SizedBox(height: 4),
                        const Text('Scan this Raast merchant QR from your JazzCash app. Easypaisa users may use it only if their app supports Raast merchant QR scanning.'),
                        const SizedBox(height: 10),
                        Center(child: Container(
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(12)),
                          child: Image.memory(base64Decode(_basitShopRaastQrPngBase64), width: 220, height: 220, fit: BoxFit.contain, gaplessPlayback: true),
                        )),
                        const SizedBox(height: 10),
                        const Center(child: Text('BASIT Shop · Raast', style: TextStyle(fontWeight: FontWeight.w700))),
                        Center(child: SelectableText('Till ID: $_basitShopTillId', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18))),
                        const SizedBox(height: 6),
                        Text('Transfer exactly ${pkr(ride.fare)}. Add the ride ID or PRYDER as the payment note if your wallet allows it.', textAlign: TextAlign.center),
                        if (ride.paymentMethod == 'jazzcash') const Padding(padding: EdgeInsets.only(top: 6), child: Text('JazzCash alternative: dial *786*10# and enter the Till ID.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12))),
                        if (ride.paymentMethod == 'easypaisa') const Padding(padding: EdgeInsets.only(top: 6), child: Text('If Easypaisa cannot scan this Raast QR, do not send the payment using a different account. Contact PRYDER support for an approved Easypaisa route.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12))),
                      ]),
                    ),
                    const SizedBox(height: 12),
                    TextField(controller: _paymentReferenceController, textCapitalization: TextCapitalization.characters, decoration: const InputDecoration(labelText: 'Wallet transaction reference / TID', helperText: 'Enter the transaction ID shown after successful payment.', border: OutlineInputBorder())),
                    const SizedBox(height: 8),
                    FilledButton.tonal(onPressed: () async {
                      try {
                        await Api.submitPaymentReference(ride.id, _paymentReferenceController.text.trim());
                        if (mounted) setState(() => _paymentReferenceSubmitted = true);
                        if (mounted) showSnack(context, 'Reference submitted. Your payment is pending admin verification.');
                      } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
                    }, child: const Text('Submit payment reference')),
                  ],
                  if (ride.paymentStatus == 'pending_review' || _paymentReferenceSubmitted) const Padding(padding: EdgeInsets.only(top: 10), child: Text('Your transaction reference has been submitted. PRYDER will confirm your payment after checking the merchant account.', style: TextStyle(fontWeight: FontWeight.w600))),
                  if (ride.paymentStatus == 'rejected') const Padding(padding: EdgeInsets.only(top: 10), child: Text('We could not verify the previous payment reference. Please check the transaction ID and submit it again.', style: TextStyle(color: Colors.red, fontWeight: FontWeight.w600))),
                ],
              ),
            ),
          ),
          if (ride.driver != null) PartyTile(party: ride.driver!, showVehicle: true),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                children: [
                  Text(_rated ? 'Thanks for your rating!' : 'How was your ride?'),
                  StarRating(value: _stars, onChanged: _rated ? null : (v) => setState(() => _stars = v)),
                  if (!_rated) ...[
                    const SizedBox(height: 4),
                    TextField(
                      controller: _ratingComment,
                      maxLength: 300,
                      minLines: 2,
                      maxLines: 4,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: const InputDecoration(hintText: 'Add a comment about your driver (optional)'),
                    ),
                    const SizedBox(height: 8),
                    FilledButton.tonal(onPressed: _submitRating, child: const Text('Submit rating')),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: () {
              setState(() {
                _ride = null;
                _dropoff = null;
                _quote = null;
              });
              _fetchNearby();
            },
            child: const Text('Done'),
          ),
        ]);
    }
  }

  Widget _pinCard(String pin) {
    final scheme = Theme.of(context).colorScheme;
    return Card(
      color: scheme.secondaryContainer,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 16),
        child: Column(
          children: [
            Text('Your trip PIN', style: TextStyle(color: scheme.onSecondaryContainer)),
            const SizedBox(height: 4),
            Text(
              pin,
              style: Theme.of(context).textTheme.displaySmall?.copyWith(
                    fontWeight: FontWeight.bold,
                    letterSpacing: 8,
                    color: scheme.onSecondaryContainer,
                  ),
            ),
            const SizedBox(height: 4),
            Text('Tell it to the driver only when they arrive', style: TextStyle(color: scheme.onSecondaryContainer)),
          ],
        ),
      ),
    );
  }

  Widget _rideContactActions(Ride ride) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: Row(children: [
      Expanded(child: FilledButton.icon(
        icon: const Icon(Icons.chat_bubble_outline),
        label: const Text('Chat with driver'),
        onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) =>
          RideChatScreen(rideId: ride.id, otherName: ride.driver?.name ?? 'Driver'))),
      )),
      const SizedBox(width: 8),
      OutlinedButton.icon(
        icon: const Icon(Icons.call),
        label: const Text('Private call'),
        onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) =>
          RideCallScreen(rideId: ride.id, otherName: ride.driver?.name ?? 'Driver'))),
      ),
    ]),
  );
}
