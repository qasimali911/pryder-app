import 'dart:async';

import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';
import 'package:mapbox_maps_flutter/mapbox_maps_flutter.dart' as mb;

import 'config.dart';
import 'map_live.dart';
import 'map_widget.dart' show MapMarker;

/// Native Mapbox SDK map (Android/iOS): smooth vector map, animated route
/// reveal, driver arrow, demand/waiting zones. Token from dart-define only.
class SdkRideMap extends StatefulWidget {
  final List<MapMarker> markers;
  final List<LatLng> route;
  final Color routeColor;
  final List<MapZone> zones;
  final List<LatLng> fitPoints;
  final String fitKey;
  final double singlePointZoom;
  final bool dark;

  const SdkRideMap({
    super.key,
    required this.markers,
    required this.route,
    required this.routeColor,
    required this.zones,
    required this.fitPoints,
    required this.fitKey,
    required this.singlePointZoom,
    required this.dark,
  });

  @override
  State<SdkRideMap> createState() => _SdkRideMapState();
}

class _SdkRideMapState extends State<SdkRideMap> {
  mb.MapboxMap? _map;
  mb.PointAnnotationManager? _points;
  mb.PolylineAnnotationManager? _lines;
  mb.CircleAnnotationManager? _circles;
  Timer? _anim;
  bool _styleReady = false;

  @override
  void initState() {
    super.initState();
    mb.MapboxOptions.setAccessToken(AppConfig.mapboxPublicToken);
  }

  @override
  void didUpdateWidget(SdkRideMap old) {
    super.didUpdateWidget(old);
    if (old.dark != widget.dark) {
      _styleReady = false;
      _map?.loadStyleURI(AppConfig.mapboxStyleUri(dark: widget.dark));
    } else if (_styleReady) {
      _draw(animate: old.route != widget.route);
      if (old.fitKey != widget.fitKey) _fit();
    }
  }

  @override
  void dispose() {
    _anim?.cancel();
    super.dispose();
  }

  mb.Point _pt(LatLng p) => mb.Point(coordinates: mb.Position(p.longitude, p.latitude));

  Future<void> _onStyleLoaded(mb.StyleLoadedEventData _) async {
    final map = _map;
    if (map == null) return;
    _points ??= await map.annotations.createPointAnnotationManager();
    _lines ??= await map.annotations.createPolylineAnnotationManager();
    _circles ??= await map.annotations.createCircleAnnotationManager();
    _styleReady = true;
    await _draw(animate: true);
    _fit();
  }

  Future<void> _draw({required bool animate}) async {
    final points = _points, lines = _lines, circles = _circles;
    if (points == null || lines == null || circles == null) return;
    await points.deleteAll();
    await circles.deleteAll();

    // Demand / waiting zones under everything else.
    if (widget.zones.isNotEmpty) {
      await circles.createMulti([
        for (final z in widget.zones)
          mb.CircleAnnotationOptions(
            geometry: _pt(z.point),
            circleRadius: (z.radiusMeters / 40).clamp(10, 60),
            circleColor: z.color.withValues(alpha: .35).toARGB32(),
            circleStrokeColor: z.color.toARGB32(),
            circleStrokeWidth: 1.5,
          ),
      ]);
    }

    await points.createMulti([
      for (final m in widget.markers)
        mb.PointAnnotationOptions(
          geometry: _pt(m.point),
          // Arrow for the moving driver, pin/dot glyphs otherwise.
          textField: m.arrow ? '➤' : (m.pin ? '📍' : '●'),
          textSize: m.arrow ? 30 : 22,
          textColor: m.color.toARGB32(),
          textHaloColor: Colors.white.toARGB32(),
          textHaloWidth: 1.5,
          iconRotate: m.arrow ? (m.bearing - 90) : 0,
          textRotate: m.arrow ? (m.bearing - 90) : 0,
        ),
      for (final z in widget.zones)
        if (z.label.isNotEmpty)
          mb.PointAnnotationOptions(
            geometry: _pt(z.point),
            textField: 'P  ${z.label}',
            textSize: 12,
            textColor: Colors.white.toARGB32(),
            textHaloColor: z.color.toARGB32(),
            textHaloWidth: 2,
            textOffset: [0, -1.6],
          ),
    ]);

    // Animated route reveal, then the full traffic-coloured line.
    _anim?.cancel();
    await lines.deleteAll();
    final route = widget.route;
    if (route.length < 2) return;
    Future<void> drawUpTo(int n) async {
      await lines.deleteAll();
      await lines.create(mb.PolylineAnnotationOptions(
        geometry: mb.LineString(coordinates: [for (final p in route.take(n)) mb.Position(p.longitude, p.latitude)]),
        lineColor: widget.routeColor.toARGB32(),
        lineWidth: 5,
        lineJoin: mb.LineJoin.ROUND,
      ));
    }

    if (!animate || route.length < 4) {
      await drawUpTo(route.length);
      return;
    }
    var step = 2;
    _anim = Timer.periodic(const Duration(milliseconds: 60), (t) async {
      step += (route.length / 15).ceil();
      if (step >= route.length) {
        t.cancel();
        await drawUpTo(route.length);
      } else {
        await drawUpTo(step);
      }
    });
  }

  void _fit() {
    final map = _map, pts = widget.fitPoints;
    if (map == null || pts.isEmpty) return;
    if (pts.length == 1) {
      map.flyTo(
        mb.CameraOptions(center: _pt(pts.first), zoom: widget.singlePointZoom),
        mb.MapAnimationOptions(duration: 700),
      );
      return;
    }
    map.cameraForCoordinatesPadding(
      [for (final p in pts) _pt(p)],
      mb.CameraOptions(),
      mb.MbxEdgeInsets(top: 48, left: 48, bottom: 48, right: 48),
      16,
      null,
    ).then((cam) => map.flyTo(cam, mb.MapAnimationOptions(duration: 700)));
  }

  @override
  Widget build(BuildContext context) {
    final start = widget.fitPoints.isNotEmpty ? widget.fitPoints.first : const LatLng(30.3753, 69.3451);
    return mb.MapWidget(
      key: const ValueKey('pryder-mapbox-sdk'),
      styleUri: AppConfig.mapboxStyleUri(dark: widget.dark),
      cameraOptions: mb.CameraOptions(
        center: _pt(start),
        zoom: widget.fitPoints.isEmpty ? 5 : widget.singlePointZoom,
      ),
      onMapCreated: (map) {
        _map = map;
        map.gestures.updateSettings(mb.GesturesSettings(rotateEnabled: false));
        map.location.updateSettings(mb.LocationComponentSettings(enabled: false));
      },
      onStyleLoadedListener: _onStyleLoaded,
    );
  }
}
