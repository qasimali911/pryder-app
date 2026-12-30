import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:ride_app/map_widget.dart';

void main() {
  const p = LatLng(33.5889, 71.4439);
  test('driver marker shows actual vehicle icon', () {
    expect(const MapMarker.driver(p, Colors.orange, vehicleType: 'bike').icon, Icons.two_wheeler);
    expect(const MapMarker.driver(p, Colors.purple, vehicleType: 'rickshaw').icon, Icons.electric_rickshaw);
    expect(const MapMarker.driver(p, Colors.teal, vehicleType: 'car').icon, Icons.directions_car);
    // Normal/AC/VIP all use car vehicleType; unknown falls back to car, never arrow.
    expect(const MapMarker.driver(p, Colors.teal).icon, Icons.directions_car);
    expect(const MapMarker.driver(p, Colors.teal, vehicleType: 'unknown').icon, Icons.directions_car);
  });
}
