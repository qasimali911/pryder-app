import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';

/// A translucent demand / waiting-area circle drawn on the map.
class MapZone {
  final LatLng point;
  final double radiusMeters;
  final Color color;
  final String label;
  const MapZone(this.point, {this.radiusMeters = 600, this.color = Colors.orange, this.label = ''});
}

/// Bacha Khan International Airport waiting area (coords from built-in places).
const peshawarAirportZone = MapZone(
  LatLng(33.99101, 71.51215),
  radiusMeters: 700,
  color: Color(0xFF1565C0),
  label: 'Waiting Area · Peshawar Airport',
);

/// Kohat has no civil airport in the places data; Cantt is the honest
/// waiting-area equivalent, labelled as such (not invented as an airport).
const kohatWaitingZone = MapZone(
  LatLng(33.5967, 71.44),
  radiusMeters: 600,
  color: Color(0xFF1565C0),
  label: 'Waiting Area · Kohat Cantt',
);

/// Route-line colour from backend congestion (Mapbox driving-traffic).
Color congestionColor(String? congestion, Color fallback) {
  switch (congestion) {
    case 'severe':
      return const Color(0xFFB71C1C);
    case 'heavy':
      return const Color(0xFFE65100);
    case 'moderate':
      return const Color(0xFFF9A825);
    case 'low':
      return const Color(0xFF2E7D32);
    default:
      return fallback;
  }
}

/// Compass bearing from [a] to [b] in degrees (0 = north), for driver arrow.
double bearingDegrees(LatLng a, LatLng b) {
  final dLng = (b.longitude - a.longitude) * math.pi / 180;
  final lat1 = a.latitude * math.pi / 180;
  final lat2 = b.latitude * math.pi / 180;
  final y = math.sin(dLng) * math.cos(lat2);
  final x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dLng);
  return (math.atan2(y, x) * 180 / math.pi + 360) % 360;
}
