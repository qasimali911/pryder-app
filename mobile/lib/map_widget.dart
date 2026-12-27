import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import 'config.dart';

/// Pakistan's centre, used when nothing better is known.
const pakistanCenter = LatLng(30.3753, 69.3451);

/// Something to draw on the map.
class MapMarker {
  final LatLng point;
  final IconData icon;
  final Color color;

  /// A pin has its tip on the point. Anything else is centred on it (vehicles, dots).
  final bool pin;

  const MapMarker(this.point, this.icon, this.color, {this.pin = false});

  /// A blue dot for "you are here".
  const MapMarker.me(this.point)
      : icon = Icons.circle,
        color = const Color(0xFF1A73E8),
        pin = false;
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

  const RideMap({
    super.key,
    this.markers = const [],
    this.route = const [],
    this.fitPoints = const [],
    this.fitKey = '',
    this.height = 240,
    this.singlePointZoom = 15,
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

    return SizedBox(
      height: widget.height,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: FlutterMap(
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
            if (widget.route.length >= 2)
              PolylineLayer(
                polylines: [Polyline(points: widget.route, strokeWidth: 5, color: primary)],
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
      ),
    );
  }

  Widget _markerIcon(MapMarker m) {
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
