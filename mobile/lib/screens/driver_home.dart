import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../config.dart';
import '../location.dart';
import '../map_widget.dart';
import '../models.dart';
import '../push.dart';
import '../realtime.dart';
import '../sound.dart';
import '../state.dart';
import '../widgets.dart';
import '../components/fare_negotiation_panel.dart';
import '../components/draggable_sos_button.dart';
import 'history_screen.dart';
import 'profile_screen.dart';
import 'support_screen.dart';
import 'ride_chat_screen.dart';
import 'ride_call_screen.dart';
import 'driver_documents_screen.dart';
import 'commission_screen.dart';
import 'switch_mode.dart';
import '../keep_alive.dart' as app_keep_alive;
import 'place_picker.dart';

class DriverHome extends StatefulWidget {
  const DriverHome({super.key});

  @override
  State<DriverHome> createState() => _DriverHomeState();
}

class _DriverHomeState extends State<DriverHome> {
  Ride? _ride;
  List<RideRequest> _requests = const [];
  String? _supplyHint;
  Earnings? _earnings;

  // Location: GPS when available, otherwise an area the driver picks by hand.
  LatLng? _gps;
  String? _gpsError;
  Place? _area;
  StreamSubscription<LatLng>? _gpsSub;
  DateTime _lastPush = DateTime.fromMillisecondsSinceEpoch(0);

  bool _togglingOnline = false;
  bool _busy = false;
  Timer? _timer;
  Timer? _locationTimer;
  StreamSubscription<RealtimeEvent>? _events;
  bool _polling = false;
  bool _pollAgain = false;
  DateTime _lastPoll = DateTime.fromMillisecondsSinceEpoch(0);
  DateTime _lastProfileRefresh = DateTime.fromMillisecondsSinceEpoch(0);
  Set<String> _knownRequestIds = {};
  final _pin = TextEditingController();

  @override
  void initState() {
    super.initState();
    _startGps(background: _online);
    _poll();
    // New requests arrive the moment a rider asks, no waiting for the next poll.
    _events = Realtime.instance.events.listen((_) => _poll());
    _timer = Timer.periodic(AppConfig.pollInterval, (_) => _onTick());
    // Push GPS every 2s while online so the rider marker moves smoothly;
    // the old 20s heartbeat + 4s throttle made live GPS 10-22s stale.
    _locationTimer = Timer.periodic(AppConfig.driverLocationPushInterval, (_) {
      if (_online) _pushLocation(force: true);
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _locationTimer?.cancel();
    _events?.cancel();
    _gpsSub?.cancel();
    AlertSound.instance.stopRinging();
    _pin.dispose();
    super.dispose();
  }

  void _onTick() {
    // Heartbeat: riders only see drivers whose location was updated in the last 2 minutes.
    if (_online && DateTime.now().difference(_lastPush) > AppConfig.driverLocationPushInterval) {
      _pushLocation(force: true);
    }
    // With the live connection up, polling is only a slow safety net.
    final every = (_ride != null && _ride!.isActive)
        ? AppConfig.activeRidePollInterval
        : (Realtime.instance.connected.value ? AppConfig.safetyPollInterval : AppConfig.pollInterval);
    if (DateTime.now().difference(_lastPoll) >= every) _poll();
  }

  bool get _online => appState.user?.online ?? false;
  // Cash commission owed to PRYDER. The earnings poll is the freshest copy.
  Commission get _commission => _earnings?.commission ?? appState.user?.commission ?? const Commission();
  LatLng? get _here => _gps ?? _area?.latLng;

  // ---- GPS ----

  Future<void> _startGps({bool background = false}) async {
    String? backgroundProblem;
    if (background) backgroundProblem = await LocationService.ensureBackgroundPermission();
    final res = await LocationService.current();
    if (!mounted) return;
    final point = res.point;
    if (point == null) {
      setState(() => _gpsError = backgroundProblem ?? res.error);
      return;
    }
    setState(() {
      _gps = point;
      _gpsError = backgroundProblem;
    });
    _gpsSub?.cancel();
    if (_online || background) {
    _gpsSub = LocationService.stream(background: background && backgroundProblem == null).listen(
      (p) {
        if (!mounted || !LocationService.inServiceArea(p)) return;
        setState(() => _gps = p);
        _pushLocation();
      },
      onError: (_) {},
      );
    }
    _pushLocation(force: true);
  }

  /// Tells the server where this driver is, so riders see them and requests are sorted by distance.
  Future<void> _pushLocation({bool force = false}) async {
    final here = _here;
    if (here == null || !_online) return;
    final now = DateTime.now();
    if (!force && now.difference(_lastPush) < AppConfig.driverLocationPushInterval) return;
    _lastPush = now;
    try {
      await Api.updateLocation(here);
    } on ApiException catch (e) {
      if (e.isUnauthorized) appState.signOut();
    }
  }

  // ---- polling ----

  Future<void> _poll() async {
    if (_polling) {
      _pollAgain = true; // an update arrived while loading: load once more when done
      return;
    }
    _polling = true;
    _lastPoll = DateTime.now();
    try {
      final ride = await Api.activeRide();
      var requests = const <RideRequest>[];
      if (ride == null && _online) requests = await Api.requests();
      final earnings = await Api.earnings();
      // Pick up admin KYC decisions while the driver app is open.
      if (DateTime.now().difference(_lastProfileRefresh) >= const Duration(seconds: 20)) {
        final refreshedProfile = await Api.me();
        _lastProfileRefresh = DateTime.now();
        appState.updateUser(refreshedProfile);
      }
      if (earnings.commission.blocked && _online) {
        // The server took this driver offline at the limit; pick that up now.
        appState.updateUser(await Api.me());
        _lastProfileRefresh = DateTime.now();
      }
      if (!mounted) return;
      final lostRide = _ride != null && ride == null;
      final newRequests = requests.where((r) => !_knownRequestIds.contains(r.id)).toList();
      _knownRequestIds = requests.map((r) => r.id).toSet();
      setState(() {
        _ride = ride;
        _requests = requests;
        _earnings = earnings;
        _supplyHint = ride == null && _online ? Api.supplyHint : null;
      });
      if (newRequests.isNotEmpty) {
        _alertNewRequest(newRequests.first, newRequests.length);
      } else if (requests.isEmpty || ride != null) {
        AlertSound.instance.stopRinging(); // nothing left to answer
      }
      if (lostRide) showSnack(context, 'The rider cancelled this ride.');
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

  // ---- online / area ----

  Future<void> _openDocuments() async {
    final submitted = await Navigator.push<bool>(context, MaterialPageRoute(builder: (_) => const DriverDocumentsScreen()));
    if (submitted == true) {
      try { appState.updateUser(await Api.me()); } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
    }
  }

  Future<void> _triggerSos() async {
    final ok = await confirm(context, 'Send emergency SOS?', 'Your current location and account details will be sent to the platform operations dashboard and the other person on this ride will be notified. If you are in immediate danger, contact local emergency services too.', yes: 'Send SOS');
    if (!ok || !mounted) return;
    var here = _here;
    if (here == null) {
      final current = await LocationService.current();
      here = current.point;
    }
    if (here == null) { if (mounted) showSnack(context, 'We could not get your GPS location. Turn on location and try again.'); return; }
    try {
      final message = await Api.sendSos(lat: here.latitude, lng: here.longitude, rideId: _ride?.id);
      if (mounted) await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('SOS alert sent'), content: Text(message),
        actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK'))],
      ));
    } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
  }

  Future<void> _openCommission() async {
    await Navigator.push(context, MaterialPageRoute(builder: (_) => const CommissionScreen()));
    try { appState.updateUser(await Api.me()); } on ApiException { /* next poll will refresh */ }
    if (mounted) _poll();
  }

  Future<void> _toggleOnline(bool value) async {
    if (value && _commission.blocked) {
      final pay = await confirm(
        context,
        'Pay your commission first',
        'You owe PRYDER ${pkr(_commission.owed)} from cash rides. You cannot go online until you pay it.',
        yes: 'Pay now',
        no: 'Later',
      );
      if (pay && mounted) await _openCommission();
      return;
    }
    if (value) {
      final permissionError = await LocationService.ensureBackgroundPermission();
      if (permissionError != null) {
        if (mounted) await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Allow background location'), content: Text(permissionError),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Later')), FilledButton(onPressed: () async { Navigator.pop(ctx); await LocationService.openSettings(); }, child: const Text('Open settings'))],
        ));
        return;
      }
    }
    if (value && _here == null) {
      await _startGps(); // maybe the driver allowed location just now
      if (_here == null) {
        if (mounted) {
          showSnack(
            context,
            'We need your location to send you nearby requests. Allow location access, or set your area manually.',
          );
        }
        return;
      }
    }
    setState(() => _togglingOnline = true);
    try {
      final u = await Api.setOnline(value, location: value ? _here : null);
      if (value) _lastPush = DateTime.now();
      appState.updateUser(u);
      if (value) { await _startGps(background: true); } else { await _gpsSub?.cancel(); _gpsSub = null; }
      _poll();
      if (value && mounted) {
        await app_keep_alive.KeepAlive.offerWhenGoingOnline(context);
        if (mounted) {
          await app_keep_alive.KeepAlive.offerOverlayPermissionWhenGoingOnline(context);
        }
      }
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    } finally {
      if (mounted) setState(() => _togglingOnline = false);
    }
  }

  /// Fallback when GPS is off or blocked.
  Future<void> _pickArea() async {
    final place = await pickPlace(context, 'Where are you now?', near: _gps, offerCurrent: false);
    if (place == null || !mounted) return;
    setState(() => _area = place);
    if (_online) _pushLocation(force: true);
  }

  /// Makes sure the driver notices a new request: the PRYDER alert sound while the app is open,
  /// a notification with the same sound when the app is in the background.
  void _alertNewRequest(RideRequest first, int count) {
    final state = WidgetsBinding.instance.lifecycleState;
    final inForeground = state == null || state == AppLifecycleState.resumed;
    if (inForeground) {
      AlertSound.instance.startRinging();
    } else {
      PushService.showNewRide(
        rideId: first.id,
        title: count > 1 ? '$count new ride requests' : 'New ride request',
        body: '${first.pickup.name} to ${first.dropoff.name}. You earn ${pkr(first.earning)}.',
      );
    }
  }

  // ---- ride actions ----

  /// "No thanks": the request disappears for this driver only; other drivers can still take it.
  Future<void> _decline(RideRequest r) async {
    AlertSound.instance.stopRinging();
    setState(() => _busy = true);
    try {
      await Api.declineRide(r.id);
      if (mounted) {
        setState(() => _requests = _requests.where((x) => x.id != r.id).toList());
        showSnack(context, 'Request declined');
      }
    } on ApiException catch (e) {
      if (mounted) {
        showSnack(context, e.message);
        _poll();
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _accept(RideRequest r) async {
    AlertSound.instance.stopRinging();
    setState(() => _busy = true);
    try {
      final ride = await Api.acceptRide(r.id);
      if (mounted) {
        setState(() {
          _ride = ride;
          _requests = const [];
        });
      }
    } on ApiException catch (e) {
      if (mounted) {
        showSnack(context, e.message);
        _poll();
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _act(Future<Ride> Function() action) async {
    setState(() => _busy = true);
    try {
      final ride = await action();
      if (mounted) setState(() => _ride = ride);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _start(Ride ride) async {
    final pin = _pin.text.trim();
    if (pin.length != 4) {
      showSnack(context, 'Enter the 4-digit PIN from the rider');
      return;
    }
    await _act(() => Api.startRide(ride.id, pin));
    _pin.clear();
  }

  Future<void> _complete(Ride ride) async {
    setState(() => _busy = true);
    try {
      final done = await Api.completeRide(ride.id);
      if (!mounted) return;
      setState(() => _ride = null);
      // The cash commission was just added to the balance (and the driver may have been taken offline).
      try { appState.updateUser(await Api.me()); } on ApiException { /* next poll will refresh */ }
      if (!mounted) return;
      final owedNow = appState.user?.commission ?? const Commission();
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Trip complete'),
          content: Text(done.paymentMethod == 'cash'
              ? 'Collect ${pkr(done.fare)} in cash. You earn ${pkr(done.earning)} after commission.\n\n'
                  '${pkr(done.fare - done.earning)} commission was deducted from your PRYDER wallet first; any shortfall was added to what you owe. Total owed: ${pkr(owedNow.owed)}.'
                  '${owedNow.blocked ? '\n\nYou reached the ${pkr(owedNow.limit)} limit, so you are now offline. Top up your wallet to go online again.' : ''}'
              : done.paymentMethod == 'wallet'
                  ? 'The rider paid ${pkr(done.fare)} from their PRYDER wallet. Do not collect cash. Your earning of ${pkr(done.earning)} will be settled by PRYDER.'
                  : 'The rider selected ${done.paymentMethod == 'jazzcash' ? 'JazzCash' : 'Easypaisa'}. Ask them to submit their transaction reference. Do not collect cash for this fare unless support instructs you.'),
          actions: [
            if (done.paymentMethod == 'cash') TextButton(onPressed: () async {
              try {
                await Api.confirmCashPayment(done.id);
                if (mounted) Navigator.pop(context);
                if (mounted) showSnack(context, 'Cash receipt confirmed');
              } on ApiException catch (e) { if (mounted) showSnack(context, e.message); }
            }, child: const Text('Confirm cash received')),
            FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
          ],
        ),
      );
      if (mounted) await _rateRider(ride);
      _poll();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// After the trip the driver can rate the rider and leave a comment.
  Future<void> _rateRider(Ride ride) async {
    final name = ride.rider?.name ?? 'the rider';
    final result = await showRatingDialog(
      context,
      title: 'Rate $name',
      subtitle: 'How was your experience with this rider?',
      hint: 'Add a comment about the rider (optional)',
    );
    if (result == null || !mounted) return;
    try {
      await Api.rateRide(ride.id, result.stars, comment: result.comment);
      if (mounted) showSnack(context, 'Thanks! Your rating was saved.');
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    }
  }

  Future<void> _cancel(Ride ride) async {
    final ok = await confirm(
      context,
      'Cancel this ride?',
      'You will not get this ride and it will go to another driver. Frequent cancellations can get your account suspended.',
      yes: 'Cancel ride',
      no: 'Keep ride',
    );
    if (!ok || !mounted) return;
    try {
      await Api.cancelRide(ride.id);
      if (mounted) setState(() => _ride = null);
      _poll();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, e.message);
    }
  }

  /// Opens turn-by-turn directions in the Google Maps app (or the browser),
  /// pinned to PRYDER's shortest road route via sampled waypoints — without
  /// them Google Maps re-chooses its own fastest route, which can be a
  /// longer detour for cars too. Applies to bike, rickshaw and car
  /// (Normal/AC/VIP alike; tier does not change routing).
  Future<void> _navigate(Place destination, List<LatLng> shortestRoute) async {
    final mode = appState.user?.vehicleType == 'bike' ? 'two-wheeler' : 'driving';
    // Google Maps URLs accept up to 9 waypoints; sample the shortest-route
    // polyline evenly, skipping the endpoints (origin/destination).
    final interior = shortestRoute.length > 2
        ? shortestRoute.sublist(1, shortestRoute.length - 1)
        : const <LatLng>[];
    final waypoints = <LatLng>[];
    if (interior.isNotEmpty) {
      final step = interior.length / 9;
      for (var i = 0; i < 9 && (i * step).floor() < interior.length; i++) {
        waypoints.add(interior[(i * step).floor()]);
      }
    }
    final wp = waypoints.isEmpty
        ? ''
        : '&waypoints=${waypoints.map((p) => '${p.latitude},${p.longitude}').join('|')}';
    final uri = Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=${destination.lat},${destination.lng}&travelmode=$mode$wp',
    );
    var opened = false;
    try {
      opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      opened = false;
    }
    if (!opened && mounted) showSnack(context, 'Could not open the maps app.');
  }

  Future<void> _logout() async {
    if (_ride != null) {
      showSnack(context, 'Finish your current ride first.');
      return;
    }
    final ok = await confirm(context, 'Log out?', 'You will go offline and stop receiving requests.', yes: 'Log out');
    if (!ok) return;
    try {
      if (_online) await Api.setOnline(false);
    } on ApiException {
      // Logging out matters more than the status update.
    }
    await appState.signOut();
  }

  // ---- UI ----

  @override
  Widget build(BuildContext context) {
    final user = appState.user;
    final ride = _ride;
    return Scaffold(
      appBar: AppBar(
        title: Row(children: [
          ClipRRect(borderRadius: BorderRadius.circular(11), child: Image.asset('assets/pryder_app_icon.png', width: 34, height: 34)),
          const SizedBox(width: 10),
          Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text('PRYDER', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900, letterSpacing: 1.4)),
            Text('DRIVER SPACE', style: TextStyle(fontSize: 9, color: Theme.of(context).colorScheme.onSurfaceVariant, letterSpacing: 1.6, fontWeight: FontWeight.w700)),
          ]),
        ]),
        actions: [
          IconButton(icon: const Icon(Icons.swap_horiz_rounded), tooltip: 'Switch to rider mode', onPressed: _busy ? null : () => switchAccountMode(context, toDriver: false)),
          IconButton(icon: const Icon(Icons.support_agent_rounded), tooltip: 'Support chat', onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const SupportScreen()))),
          IconButton(icon: const Icon(Icons.person_outline_rounded), tooltip: 'My profile', onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const ProfileScreen()))),
          IconButton(
            icon: const Icon(Icons.history),
            tooltip: 'Trip history',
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
              child: ListView(
              padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
              children: [
            if (user != null) _header(user, ride != null),
            const SizedBox(height: 14),
            _dashboardSection('LIVE OPERATIONS', ride != null ? 'Your active trip' : (_online ? 'Nearby ride activity' : 'Your driver workspace')),
            const SizedBox(height: 10),
            ClipRRect(borderRadius: BorderRadius.circular(22), child: _driverMap(ride)),
            const SizedBox(height: 14),
            if (ride != null)
              ..._activeRide(ride)
            else if (_online)
              ..._requestList()
            else
              ..._offlineNotice(),
              ],
              ),
            ),
          ),
        ),
        if (user != null) Positioned.fill(child: DraggableSosButton(
          storageKey: 'pryder_driver_sos_position', onPressed: _busy ? () {} : _triggerSos,
        )),
      ]),
    );
  }

  Widget _driverMap(Ride? ride) {
    final here = _here;
    final vehicle = vehicleById(appState.user?.vehicleType ?? 'car');
    final markers = <MapMarker>[];
    final fit = <LatLng>[];
    var key = 'off-${here != null}';
    var route = const <LatLng>[];

    if (ride != null) {
      markers.add(MapMarker(ride.pickup.latLng, Icons.location_on, Colors.green.shade700, pin: true));
      markers.add(MapMarker(ride.dropoff.latLng, Icons.location_on, Colors.red.shade700, pin: true));
      // Accepted: shortest driver->pickup line. Started: shortest trip line.
      route = ride.status == 'accepted' && ride.driverRoute.isNotEmpty ? ride.driverRoute : ride.route;
      // Show what matters now: you and the pickup, or you and the drop-off.
      fit.add(ride.status == 'started' ? ride.dropoff.latLng : ride.pickup.latLng);
      if (here != null && ride.status != 'arrived') fit.add(here);
      key = '${ride.id}-${ride.status}-${here != null}';
    } else if (_online) {
      for (final r in _requests) {
        markers.add(MapMarker(r.pickup.latLng, Icons.location_on, Colors.orange.shade800, pin: true));
        fit.add(r.pickup.latLng);
      }
      if (here != null) fit.add(here);
      key = 'idle-${_requests.map((r) => r.id).join(',')}-${here != null}';
    } else if (here != null) {
      fit.add(here);
    }
    if (here != null) {
      final target = ride == null ? null : (ride.status == 'started' ? ride.dropoff.latLng : ride.pickup.latLng);
      markers.add(MapMarker.driver(here, vehicleColor(vehicle.id), vehicleType: vehicle.id,
          bearing: target == null ? 0 : bearingDegrees(here, target)));
    }

    // Demand heat from live requests + waiting areas (placeholder until
    // real surge pricing exists; circles only, no fare change).
    final zones = <MapZone>[
      if (ride == null) ...[peshawarAirportZone, kohatWaitingZone],
      for (final r in _requests)
        MapZone(r.pickup.latLng, radiusMeters: 500, color: Colors.deepOrange, label: 'Demand'),
    ];
    return RideMap(
      markers: markers,
      route: route,
      fitPoints: fit,
      fitKey: key,
      height: 220,
      zones: zones,
      congestion: ride?.routeCongestion,
      etaLabel: ride == null ? null : '${ride.durationMin} min trip',
    );
  }

  Widget _header(AppUser user, bool hasRide) {
    final vehicle = vehicleById(user.vehicleType ?? 'car');
    final e = _earnings;
    ImageProvider? photo;
    final rawPhoto = user.profilePhotoData;
    if (rawPhoto != null && rawPhoto.startsWith('data:image/')) {
      try { photo = MemoryImage(base64Decode(rawPhoto.substring(rawPhoto.indexOf(',') + 1))); } catch (_) {}
    }
    final verified = user.verificationStatus == 'approved';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(24),
          gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight,
            colors: _online ? [Theme.of(context).colorScheme.primaryContainer, Theme.of(context).colorScheme.surfaceContainerLow, Theme.of(context).colorScheme.secondaryContainer] : [Theme.of(context).colorScheme.surfaceContainerLow, Theme.of(context).colorScheme.surface, Theme.of(context).colorScheme.surfaceContainerLow]),
          border: Border.all(color: _online ? Theme.of(context).colorScheme.outline : Theme.of(context).colorScheme.outline),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            CircleAvatar(radius: 27, backgroundColor: Theme.of(context).colorScheme.secondaryContainer, backgroundImage: photo,
              child: photo == null ? Icon(vehicle.icon, color: Theme.of(context).colorScheme.primary, size: 25) : null),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('WELCOME BACK', style: TextStyle(color: _online ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.6)),
              const SizedBox(height: 4),
              Text(user.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onSurface)),
              Text('${vehicle.label}  ·  ${user.vehicleNumber ?? 'Vehicle details pending'}', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12)),
            ])),
            if (user.ratingCount > 0) Container(padding: EdgeInsets.symmetric(horizontal: 10, vertical: 7), decoration: BoxDecoration(color: Theme.of(context).colorScheme.secondaryContainer, borderRadius: BorderRadius.circular(12)), child: Row(children: [Icon(Icons.star_rounded, size: 16, color: Theme.of(context).colorScheme.onSecondaryContainer), SizedBox(width: 4), Text(user.rating.toStringAsFixed(1), style: TextStyle(fontWeight: FontWeight.w800))])),
          ]),
          const SizedBox(height: 18),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            decoration: BoxDecoration(color: Theme.of(context).colorScheme.surface.withValues(alpha: .7), borderRadius: BorderRadius.circular(16), border: Border.all(color: Theme.of(context).colorScheme.primary.withValues(alpha: .2))),
            child: Row(children: [
              Container(width: 9, height: 9, decoration: BoxDecoration(color: _online ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.onSurfaceVariant, shape: BoxShape.circle)),
              const SizedBox(width: 9),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(_online ? 'You are online' : 'You are offline', style: TextStyle(fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onSurface)),
                Text(hasRide ? 'Complete your active trip before going offline' : (_online ? 'Ready to receive ${vehicle.label.toLowerCase()} requests' : (verified ? (_commission.blocked ? 'Pay ${pkr(_commission.owed)} commission to PRYDER to go online' : 'Go online when you are ready to drive') : (user.documentsSubmitted ? 'KYC approval pending · online access unlocks after approval' : 'KYC documents required · online access unlocks after approval'))), style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant)),
              ])),
              if (_togglingOnline) const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2))
              else Switch.adaptive(value: _online, onChanged: (hasRide || !verified) ? null : _toggleOnline),
            ]),
          ),
          const SizedBox(height: 12),
          Row(children: [
            Icon(_gps != null ? Icons.gps_fixed_rounded : Icons.location_off_rounded, size: 17, color: _gps != null ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.error),
            const SizedBox(width: 8),
            Expanded(child: Text(_gps != null ? 'Live GPS location active' : (_area?.name ?? 'Location unavailable · tap to set area'), style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
            if (_gps == null) IconButton(onPressed: _pickArea, icon: const Icon(Icons.edit_location_alt_outlined, size: 19), tooltip: 'Set area'),
            if (_gps == null) IconButton(onPressed: () => _startGps(background: _online), icon: const Icon(Icons.refresh, size: 19), tooltip: 'Retry GPS'),
          ]),
          const SizedBox(height: 8),
          ValueListenableBuilder<String>(
            valueListenable: PushService.status,
            builder: (context, value, _) {
              final on = value.startsWith('ON');
              return InkWell(
                onTap: on ? null : () => PushService.init(),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(on ? Icons.notifications_active_rounded : Icons.notifications_off_rounded, size: 17, color: on ? Theme.of(context).colorScheme.primary : Theme.of(context).colorScheme.error),
                  const SizedBox(width: 8),
                  Expanded(child: Text('Background alerts: $value${on ? '' : '  (tap to retry)'}', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant))),
                ]),
              );
            },
          ),
        ]),
      ),
      if (!verified) ...[
        const SizedBox(height: 10),
        if (user.documentsSubmitted && user.verificationStatus != 'rejected')
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: Theme.of(context).colorScheme.secondaryContainer, borderRadius: BorderRadius.circular(14), border: Border.all(color: Theme.of(context).colorScheme.secondary)),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.hourglass_top_rounded, color: Theme.of(context).colorScheme.onSecondaryContainer),
              SizedBox(width: 10),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('KYC approval pending', style: TextStyle(fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onSecondaryContainer)),
                SizedBox(height: 4),
                Text('Your documents have been submitted. Your application is waiting for PRYDER admin approval. You can go online and receive rides once your KYC is approved.', style: TextStyle(color: Theme.of(context).colorScheme.onSecondaryContainer, height: 1.35, fontSize: 12)),
              ])),
            ]),
          ),
        Card(child: ListTile(
          leading: Icon(Icons.shield_outlined, color: Theme.of(context).colorScheme.onSecondaryContainer),
          title: Text(user.verificationStatus == 'rejected' ? 'Verification needs attention' : 'Complete driver verification', style: const TextStyle(fontWeight: FontWeight.w800)),
          subtitle: Text(user.verificationStatus == 'rejected'
              ? 'Your KYC was not approved. Contact support or resubmit the required documents.'
              : (user.documentsSubmitted
                  ? 'Application submitted. Waiting for KYC approval. You can go online after admin verification.'
                  : 'Upload your CNIC front and back, driving licence and vehicle registration. You can go online after admin approval.')), 
          trailing: const Icon(Icons.chevron_right), onTap: _openDocuments,
        )),
      ] else ...[
        const SizedBox(height: 10),
        Row(children: [Icon(Icons.verified_rounded, color: Theme.of(context).colorScheme.primary, size: 17), SizedBox(width: 7), Text('Verified driver account', style: TextStyle(color: Theme.of(context).colorScheme.primary, fontWeight: FontWeight.w700, fontSize: 12))]),
      ],
      if (user.offersVip && user.vipStatus != 'approved') ...[
        const SizedBox(height: 10),
        Card(child: ListTile(
          leading: Icon(Icons.workspace_premium_outlined, color: Theme.of(context).colorScheme.onSecondaryContainer),
          title: Text(user.vipStatus == 'pending_photos' ? 'VIP: car photos needed' : 'VIP: waiting for admin check', style: const TextStyle(fontWeight: FontWeight.w800)),
          subtitle: Text(user.vipStatus == 'pending_photos'
              ? 'Submit your car model year plus exterior and interior car photos in your profile so PRYDER admin can check your car before VIP approval.'
              : 'Your car photos are with PRYDER admin. VIP rides unlock after approval.'),
        )),
      ],
      if (e != null) ...[
        const SizedBox(height: 14),
        Row(children: [
          Expanded(child: _earningTile('TODAY', pkr(e.todayNet), '${e.todayRides} trips', Icons.today_rounded)),
          const SizedBox(width: 10),
          Expanded(child: _earningTile('TOTAL EARNINGS', pkr(e.totalNet), '${e.totalRides} trips', Icons.account_balance_wallet_outlined)),
        ]),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(child: _earningTile('PENDING PAYOUT', pkr(e.pendingPayout), '${e.pendingPayoutRides} collected rides', Icons.hourglass_bottom_rounded)),
          const SizedBox(width: 10),
          Expanded(child: _earningTile('PAID OUT', pkr(e.paidOut), '${e.paidOutRides} settled rides', Icons.check_circle_outline_rounded)),
        ]),
      ],
      if (verified) ...[
        const SizedBox(height: 10),
        _commissionCard(),
      ],
    ]);
  }

  /// What the driver owes PRYDER for cash rides, with the block warning.
  Widget _commissionCard() {
    final c = _commission;
    final ratio = c.limit == 0 ? 0.0 : (c.owed / c.limit).clamp(0.0, 1.0);
    final color = c.blocked ? Theme.of(context).colorScheme.error : (ratio >= 0.7 ? Theme.of(context).colorScheme.onSecondaryContainer : Theme.of(context).colorScheme.primary);
    return InkWell(
      borderRadius: BorderRadius.circular(18),
      onTap: _openCommission,
      child: Container(
        padding: const EdgeInsets.all(15),
        decoration: BoxDecoration(color: Theme.of(context).colorScheme.surface, borderRadius: BorderRadius.circular(18), border: Border.all(color: c.blocked ? Theme.of(context).colorScheme.error : Theme.of(context).colorScheme.outlineVariant)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.payments_outlined, size: 16, color: color),
            const SizedBox(width: 7),
            Expanded(child: Text('OWED TO PRYDER (CASH COMMISSION)', style: TextStyle(fontSize: 9, letterSpacing: 1.1, fontWeight: FontWeight.w900, color: Theme.of(context).colorScheme.onSurfaceVariant))),
            Text(c.owed > 0 ? 'PAY' : 'DETAILS', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, color: color)),
            Icon(Icons.chevron_right, size: 16, color: color),
          ]),
          const SizedBox(height: 9),
          Text(pkr(c.owed), style: TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: c.owed > 0 ? color : Theme.of(context).colorScheme.onSurface)),
          const SizedBox(height: 8),
          ClipRRect(borderRadius: BorderRadius.circular(5), child: LinearProgressIndicator(value: ratio, minHeight: 6, color: color, backgroundColor: Theme.of(context).colorScheme.outlineVariant)),
          const SizedBox(height: 6),
          Text(
            c.blocked
                ? 'Limit of ${pkr(c.limit)} reached. Pay PRYDER to go online again.'
                : '${(c.rate * 100).round()}% of cash fares. You cannot go online once this reaches ${pkr(c.limit)}.',
            style: TextStyle(fontSize: 11, color: c.blocked ? Theme.of(context).colorScheme.error : Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ]),
      ),
    );
  }

  Widget _earningTile(String label, String value, String sub, IconData icon) => Container(
    padding: const EdgeInsets.all(15),
    decoration: BoxDecoration(color: Theme.of(context).colorScheme.surface, borderRadius: BorderRadius.circular(18), border: Border.all(color: Theme.of(context).colorScheme.outlineVariant)),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [Icon(icon, size: 16, color: Theme.of(context).colorScheme.primary), SizedBox(width: 7), Expanded(child: Text(label, style: TextStyle(fontSize: 9, letterSpacing: 1.1, fontWeight: FontWeight.w900, color: Theme.of(context).colorScheme.onSurfaceVariant)))]),
      const SizedBox(height: 9),
      FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(value, style: TextStyle(fontSize: 21, fontWeight: FontWeight.w900, color: Theme.of(context).colorScheme.onSurface))),
      const SizedBox(height: 3),
      Text(sub, style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant)),
    ]),
  );

  Widget _dashboardSection(String eyebrow, String title) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Text(eyebrow, style: TextStyle(color: Theme.of(context).colorScheme.primary, fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: 1.5)),
    const SizedBox(height: 4),
    Text(title, style: Theme.of(context).textTheme.titleMedium),
  ]);

  Widget _stat(String label, String value, String sub) {
    return Column(
      children: [
        Text(label, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        Text(value, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)),
        Text(sub, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12)),
      ],
    );
  }

  List<Widget> _offlineNotice() => [
        const SizedBox(height: 8),
        Card(child: Padding(padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 26), child: Column(children: [
          Container(width: 62, height: 62, decoration: BoxDecoration(color: Theme.of(context).colorScheme.primaryContainer, borderRadius: BorderRadius.circular(20)), child: Icon(Icons.power_settings_new_rounded, size: 30, color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 14),
          const Text('Your driver dashboard is ready', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text('Switch to online when you are ready to receive nearby ride requests.', textAlign: TextAlign.center, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, height: 1.4)),
        ]))),
      ];

  List<Widget> _supplyHintBanner() => _supplyHint == null
      ? const []
      : [
          const SizedBox(height: 12),
          Card(
            color: Theme.of(context).colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Row(children: [
                Icon(Icons.trending_up_rounded, color: Theme.of(context).colorScheme.onSecondaryContainer),
                const SizedBox(width: 10),
                Expanded(child: Text(_supplyHint!, style: TextStyle(color: Theme.of(context).colorScheme.onSecondaryContainer, fontWeight: FontWeight.w600))),
              ]),
            ),
          ),
        ];

  List<Widget> _requestList() {
    if (_requests.isEmpty) {
      return [
        ..._supplyHintBanner(),
        const SizedBox(height: 16),
        const Center(child: CircularProgressIndicator()),
        const SizedBox(height: 16),
        const Text('Waiting for ride requests...', textAlign: TextAlign.center),
      ];
    }
    return [
      ..._supplyHintBanner(),
      _dashboardSection('AVAILABLE NOW', '${_requests.length} ride request${_requests.length == 1 ? '' : 's'} nearby'),
      const SizedBox(height: 8),
      for (final r in _requests) _requestCard(r),
    ];
  }

  Widget _requestCard(RideRequest r) {
    final away = r.distanceToPickupKm;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(r.riderName, style: const TextStyle(fontWeight: FontWeight.bold)),
                if (away != null) Text('${away.toStringAsFixed(1)} km away'),
              ],
            ),
            const SizedBox(height: 8),
            Row(children: [
              Icon(Icons.circle, size: 14, color: Colors.green.shade700),
              const SizedBox(width: 8),
              Expanded(child: Text(r.pickup.name)),
            ]),
            const SizedBox(height: 4),
            Row(children: [
              Icon(Icons.location_on, size: 14, color: Colors.red.shade700),
              const SizedBox(width: 8),
              Expanded(child: Text(r.dropoff.name)),
            ]),
            const SizedBox(height: 8),
            Text('${r.distanceKm.toStringAsFixed(1)} km  ·  ${r.durationMin} min${r.serviceTier == 'vip' ? '  ·  VIP car requested' : r.serviceTier == 'ac' ? '  ·  AC car requested' : ''}'),
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(pkr(r.fare), style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)),
                    Text('You earn ${pkr(r.earning)}', style: TextStyle(color: Theme.of(context).colorScheme.primary)),
                  ],
                ),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  OutlinedButton(
                    onPressed: _busy ? null : () => _decline(r),
                    style: OutlinedButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
                    child: const Text('Decline'),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(onPressed: _busy ? null : () => _accept(r), child: const Text('Accept')),
                ]),
              ],
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _activeRide(Ride ride) {
    final summary = RouteSummary(
      pickup: ride.pickup,
      dropoff: ride.dropoff,
      distanceKm: ride.distanceKm,
      durationMin: ride.durationMin,
      fare: ride.fare,
      earning: ride.earning,
    );
    final rider = ride.rider;

    switch (ride.status) {
      case 'accepted':
        return [
          StatusHeadline(icon: Icons.navigation, title: 'Head to the pickup', subtitle: ride.pickup.name),
          const SizedBox(height: 12),
          if (rider != null) PartyTile(party: rider),
          _rideContactActions(ride),
          FareNegotiationPanel(ride: ride, isDriver: true, onChanged: () => _poll()),
          summary,
          const SizedBox(height: 8),
          OutlinedButton.icon(
            icon: const Icon(Icons.directions),
            onPressed: () => _navigate(ride.pickup, ride.driverRoute),
            label: const Text('Navigate to pickup'),
          ),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: _busy ? null : () => _act(() => Api.markArrived(ride.id)),
            child: const Text("I've arrived at the pickup"),
          ),
          _cancelButton(ride),
        ];

      case 'arrived':
        return [
          const StatusHeadline(icon: Icons.pin, title: 'Waiting for the rider', subtitle: 'Ask for their 4-digit PIN to start'),
          const SizedBox(height: 12),
          if (rider != null) PartyTile(party: rider),
          _rideContactActions(ride),
          FareNegotiationPanel(ride: ride, isDriver: true, onChanged: () => _poll()),
          summary,
          const SizedBox(height: 8),
          TextField(
            controller: _pin,
            keyboardType: TextInputType.number,
            maxLength: 4,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 28, letterSpacing: 8),
            decoration: const InputDecoration(labelText: 'Rider PIN', border: OutlineInputBorder()),
          ),
          if (ride.fareNegotiation?['status'] == 'pending')
            const Text('A fare offer is still awaiting a response. Resolve it with the rider before starting the trip.'),
          FilledButton(
            onPressed: _busy || ride.fareNegotiation?['status'] == 'pending' ? null : () => _start(ride),
            child: const Text('Start trip'),
          ),
          _cancelButton(ride),
        ];

      default: // started
        return [
          StatusHeadline(icon: Icons.route, title: 'Trip in progress', subtitle: 'Drop-off: ${ride.dropoff.name}'),
          const SizedBox(height: 12),
          if (rider != null) PartyTile(party: rider),
          _rideContactActions(ride),
          summary,
          const SizedBox(height: 8),
          OutlinedButton.icon(
            icon: const Icon(Icons.directions),
            onPressed: () => _navigate(ride.dropoff, ride.driverRoute.isNotEmpty ? ride.driverRoute : ride.route),
            label: const Text('Navigate to drop-off'),
          ),
          const SizedBox(height: 8),
          FilledButton(
            onPressed: _busy ? null : () => _complete(ride),
            child: Text('Complete trip  ·  collect ${pkr(ride.fare)}'),
          ),
        ];
    }
  }

  /// Driver does not want this ride after all: clearly visible, but asks to confirm first.
  Widget _cancelButton(Ride ride) => Padding(
    padding: const EdgeInsets.only(top: 6),
    child: OutlinedButton.icon(
      icon: const Icon(Icons.cancel_outlined),
      label: const Text('Cancel this ride'),
      onPressed: _busy ? null : () => _cancel(ride),
      style: OutlinedButton.styleFrom(
        foregroundColor: Theme.of(context).colorScheme.error,
        side: BorderSide(color: Theme.of(context).colorScheme.error),
      ),
    ),
  );

  Widget _rideContactActions(Ride ride) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 8),
    child: Row(children: [
      Expanded(child: FilledButton.icon(
        icon: const Icon(Icons.chat_bubble_outline),
        label: const Text('Chat with rider'),
        onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) =>
          RideChatScreen(rideId: ride.id, otherName: ride.rider?.name ?? 'Rider'))),
      )),
      const SizedBox(width: 8),
      OutlinedButton.icon(
        icon: const Icon(Icons.call),
        label: const Text('Private call'),
        onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) =>
          RideCallScreen(rideId: ride.id, otherName: ride.rider?.name ?? 'Rider'))),
      ),
    ]),
  );
}
