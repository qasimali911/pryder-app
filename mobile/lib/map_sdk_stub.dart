import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';

import 'map_live.dart';
import 'map_widget.dart' show MapMarker;

/// Web/desktop stub: native Mapbox SDK is Android/iOS only, so RideMap
/// uses the flutter_map fallback there. This widget is never built.
class SdkRideMap extends StatelessWidget {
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
  Widget build(BuildContext context) => const SizedBox.shrink();
}
