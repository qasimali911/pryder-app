import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import 'package:flutter/foundation.dart' show kIsWeb;

import 'config.dart';
import 'map_live.dart';
import 'map_sdk_stub.dart' if (dart.library.io) 'map_sdk_native.dart';

export 'map_live.dart';

/// Pakistan's centre, used when nothing better is known.
const pakistanCenter = LatLng(30.3753, 69.3451);

/// Something to draw on the map.
class MapMarker {
  final LatLng point;
  final IconData icon;
  final Color color;

  /// A pin has its tip on the point. Anything else is centred on it (vehicles, dots).
  final bool pin;

  /// Moving driver vehicle (rotated by [bearing] degrees, 0 = north).
  final bool arrow;
  final double bearing;
  final String? vehicleType;

  const MapMarker(this.point, this.icon, this.color, {this.pin = false, this.arrow = false, this.bearing = 0, this.vehicleType});

  /// Driver marker showing their actual vehicle: bike / rickshaw / car.
  const MapMarker.driver(this.point, this.color, {this.bearing = 0, this.vehicleType})
      : icon = vehicleType == 'bike'
            ? Icons.two_wheeler
            : vehicleType == 'rickshaw'
                ? Icons.electric_rickshaw
                : Icons.directions_car,
        pin = false,
        arrow = true;

  /// A blue dot for "you are here".
  const MapMarker.me(this.point)
      : icon = Icons.circle,
        color = const Color(0xFF1A73E8),
        pin = false,
        arrow = false,
        bearing = 0,
        vehicleType = null;
}

/// Map (Mapbox light streets tiles when a public token is built in, else OpenStreetMap)
/// with markers and a route line.
///
/// The camera only moves when [fitKey] changes, so the user can pan and zoom freely
/// while live markers (like a moving driver) update.
class RideMap extends StatefulWidget {
  final List<MapMarker> markers;
  final List<LatLng> route;

  /// The camera is fitted around these points whenever [fitKey] changes.
  final List<LatLng> fitPoints;
  final String fitKey;
  final double height;
  final double singlePointZoom;

  /// Demand / waiting-area circles.
  final List<MapZone> zones;

  /// Backend traffic level for the route line colour.
  final String? congestion;

  /// ETA badge shown over the map, e.g. "4 min".
  final String? etaLabel;

  const RideMap({
    super.key,
    this.markers = const [],
    this.route = const [],
    this.fitPoints = const [],
    this.fitKey = '',
    this.height = 240,
    this.singlePointZoom = 15,
    this.zones = const [],
    this.congestion,
    this.etaLabel,
  });

  @override
  State<RideMap> createState() => _RideMapState();
}

class _RideMapState extends State<RideMap> {
  final _controller = MapController();
  bool _ready = false;

  @override
  void didUpdateWidget(RideMap old) {
    super.didUpdateWidget(old);
    if (old.fitKey != widget.fitKey) _refit();
  }

  void _refit() {
    if (!_ready || !mounted) return;
    final pts = widget.fitPoints;
    if (pts.isEmpty) return;
    var minLat = pts.first.latitude, maxLat = pts.first.latitude;
    var minLng = pts.first.longitude, maxLng = pts.first.longitude;
    for (final p in pts) {
      if (p.latitude < minLat) minLat = p.latitude;
      if (p.latitude > maxLat) maxLat = p.latitude;
      if (p.longitude < minLng) minLng = p.longitude;
      if (p.longitude > maxLng) maxLng = p.longitude;
    }
    // Points almost on top of each other: just centre on them.
    if ((maxLat - minLat) < 0.0005 && (maxLng - minLng) < 0.0005) {
      _controller.move(LatLng((minLat + maxLat) / 2, (minLng + maxLng) / 2), widget.singlePointZoom);
      return;
    }
    _controller.fitCamera(
      CameraFit.bounds(
        bounds: LatLngBounds(LatLng(minLat, minLng), LatLng(maxLat, maxLng)),
        padding: const EdgeInsets.all(48),
        maxZoom: 16,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final start = widget.fitPoints.isNotEmpty ? widget.fitPoints.first : null;
    final primary = Theme.of(context).colorScheme.primary;

    final dark = Theme.of(context).brightness == Brightness.dark;
    final routeColor = congestionColor(widget.congestion, primary);
    // Native Mapbox SDK on Android/iOS when a token is built in;
    // flutter_map (Mapbox tiles / OpenStreetMap) everywhere else.
    final useSdk = !kIsWeb && AppConfig.usesMapboxTiles;
    return SizedBox(
      height: widget.height,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: Stack(children: [
          if (useSdk)
            Positioned.fill(
              child: SdkRideMap(
                markers: widget.markers,
                route: widget.route,
                routeColor: routeColor,
                zones: widget.zones,
                fitPoints: widget.fitPoints,
                fitKey: widget.fitKey,
                singlePointZoom: widget.singlePointZoom,
                dark: dark,
              ),
            )
          else
            FlutterMap(
          mapController: _controller,
          options: MapOptions(
            initialCenter: start ?? pakistanCenter,
            initialZoom: start != null ? widget.singlePointZoom : 5,
            minZoom: 4,
            maxZoom: 18,
            interactionOptions: const InteractionOptions(
              flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
            ),
            onMapReady: () {
              _ready = true;
              WidgetsBinding.instance.addPostFrameCallback((_) => _refit());
            },
          ),
          children: [
            TileLayer(
              urlTemplate: AppConfig.tileUrl(dark: Theme.of(context).brightness == Brightness.dark),
              additionalOptions: AppConfig.tileAdditionalOptions,
              userAgentPackageName: AppConfig.tileUserAgent,
            ),
            if (widget.zones.isNotEmpty)
              CircleLayer(circles: [
                for (final z in widget.zones)
                  CircleMarker(
                    point: z.point,
                    radius: z.radiusMeters,
                    useRadiusInMeter: true,
                    color: z.color.withValues(alpha: .3),
                    borderColor: z.color,
                    borderStrokeWidth: 1.5,
                  ),
              ]),
            if (widget.route.length >= 2)
              PolylineLayer(
                polylines: [Polyline(points: widget.route, strokeWidth: 5, color: routeColor)],
              ),
            MarkerLayer(
              markers: [
                for (final m in widget.markers)
                  Marker(
                    point: m.point,
                    width: m.pin ? 44 : 34,
                    height: m.pin ? 44 : 34,
                    alignment: m.pin ? Alignment.topCenter : Alignment.center,
                    child: _markerIcon(m),
                  ),
              ],
            ),
            // Tile provider attribution is required (Mapbox and/or OpenStreetMap), so it stays.
            Align(
              alignment: Alignment.bottomRight,
              child: GestureDetector(
                onTap: () => launchUrl(Uri.parse(AppConfig.tileAttributionUrl), mode: LaunchMode.externalApplication),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(color: Theme.of(context).colorScheme.surface.withValues(alpha: .7), borderRadius: const BorderRadius.only(topLeft: Radius.circular(6))),
                  child: Text(AppConfig.tileAttribution, style: TextStyle(fontSize: 10, color: Theme.of(context).colorScheme.onSurface)),
                ),
              ),
            ),
          ],
            ),
          if (widget.etaLabel != null)
            Positioned(
              left: 12,
              top: 12,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.primary,
                  borderRadius: BorderRadius.circular(999),
                  boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 6)],
                ),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.schedule, size: 16, color: Theme.of(context).colorScheme.onPrimary),
                  const SizedBox(width: 5),
                  Text(widget.etaLabel!,
                      style: TextStyle(fontWeight: FontWeight.w800, color: Theme.of(context).colorScheme.onPrimary)),
                ]),
              ),
            ),
        ]),
      ),
    );
  }

  Widget _markerIcon(MapMarker m) {
    if (m.arrow) {
      return Transform.rotate(
        angle: m.bearing * 3.141592653589793 / 180,
        child: Container(
          decoration: BoxDecoration(
            color: Colors.black,
            shape: BoxShape.circle,
            border: Border.all(color: Colors.white, width: 3),
            boxShadow: const [BoxShadow(color: Colors.black45, blurRadius: 5)],
          ),
          child: const Icon(Icons.navigation, color: Colors.white, size: 20),
        ),
      );
    }
    if (m.pin) return Icon(m.icon, color: m.color, size: 44);
    if (m.icon == Icons.circle) {
      // the "you are here" dot
      return Center(
        child: Container(
          width: 18,
          height: 18,
          decoration: BoxDecoration(
            color: m.color,
            shape: BoxShape.circle,
            border: Border.all(color: Colors.white, width: 3),
            boxShadow: const [BoxShadow(color: Colors.black38, blurRadius: 4)],
          ),
        ),
      );
    }
    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        shape: BoxShape.circle,
        border: Border.all(color: m.color, width: 2),
        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 3)],
      ),
      child: Icon(m.icon, color: m.color, size: 20),
    );
  }
}

/// Colour used for a vehicle type's marker.
Color vehicleColor(String type) {
  switch (type) {
    case 'bike':
      return const Color(0xFFE65100);
    case 'rickshaw':
      return const Color(0xFF6A1B9A);
    default:
      return const Color(0xFF00695C);
  }
}
