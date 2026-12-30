import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:ride_app/config.dart';
import 'package:ride_app/location.dart';
import 'package:ride_app/map_live.dart';
import 'package:ride_app/main.dart';
import 'package:ride_app/models.dart';
import 'package:ride_app/push.dart';
import 'package:ride_app/theme.dart';

void main() {
  test('pkr formats whole rupees', () {
    expect(pkr(450), 'PKR 450');
    expect(pkr(449.6), 'PKR 450');
  });

  test('all three driver vehicle types exist', () {
    expect(vehicles.map((v) => v.id).toList(), ['bike', 'rickshaw', 'car']);
    expect(vehicleById('rickshaw').label, 'Rickshaw');
  });

  test('Ride.fromJson parses a rider view of an accepted ride with route and live driver', () {
    final ride = Ride.fromJson({
      'id': 'r1',
      'status': 'accepted',
      'vehicleType': 'car',
      'pickup': {'name': 'Saddar', 'lat': 24.8546, 'lng': 67.0207},
      'dropoff': {'name': 'Clifton', 'lat': 24.8138, 'lng': 67.03},
      'distanceKm': 6.1,
      'durationMin': 17,
      'fare': 460,
      'pin': '4821',
      'etaMin': 4,
      'route': [
        [24.8546, 67.0207],
        [24.84, 67.025],
        [24.8138, 67.03],
      ],
      'driver': {
        'name': 'Usman',
        'phone': '03001234567',
        'vehicleType': 'car',
        'vehicleNumber': 'LEA-1234',
        'rating': 4.5,
        'ratingCount': 2,
        'location': {'lat': 24.86, 'lng': 67.01},
      },
      'createdAt': '2026-11-28T10:00:00.000Z',
    });
    expect(ride.isActive, true);
    expect(ride.pin, '4821');
    expect(ride.etaMin, 4);
    expect(ride.driver?.name, 'Usman');
    expect(ride.driver?.location, const LatLng(24.86, 67.01));
    expect(ride.route.length, 3);
    expect(ride.route.first, const LatLng(24.8546, 67.0207)); // server sends [lat, lng]
    expect(ride.earning, 0);
  });

  test('Ride.fromJson copes with no route and no driver location (history, requested rides)', () {
    final ride = Ride.fromJson({
      'id': 'r2',
      'status': 'completed',
      'vehicleType': 'bike',
      'pickup': {'name': 'A', 'lat': 24.8, 'lng': 67.0},
      'dropoff': {'name': 'B', 'lat': 24.9, 'lng': 67.1},
      'distanceKm': 2.0,
      'durationMin': 8,
      'fare': 180,
      'driver': {'name': 'Ali', 'phone': '03001234567', 'location': null},
      'createdAt': '2026-11-28T10:00:00.000Z',
    });
    expect(ride.route, isEmpty);
    expect(ride.etaMin, isNull);
    expect(ride.driver?.location, isNull);
  });

  test('Quote.fromJson parses fares and the route', () {
    final q = Quote.fromJson({
      'distanceKm': 5.0,
      'options': {
        'bike': {'fare': 180, 'durationMin': 12},
        'rickshaw': {'fare': 260, 'durationMin': 15},
        'car': {'fare': 400, 'durationMin': 14},
      },
      'route': [
        [24.8, 67.0],
        [24.9, 67.1],
      ],
    });
    expect(q.options['car']?.fare, 400);
    expect(q.options.length, 3);
    expect(q.route.length, 2);
  });

  test('Place.fromJson reads search results and the starter list', () {
    final found = Place.fromJson({'name': 'Liberty Market', 'address': 'Gulberg, Lahore', 'lat': 31.5104, 'lng': 74.343});
    expect(found.address, 'Gulberg, Lahore');
    expect(found.latLng, const LatLng(31.5104, 74.343));
    final popular = Place.fromJson({'name': 'Saddar', 'city': 'Karachi', 'lat': 24.8546, 'lng': 67.0207});
    expect(popular.city, 'Karachi');
    expect(popular.address, '');
  });

  test('NearbyDriver.fromJson has only a vehicle type and a position', () {
    final d = NearbyDriver.fromJson({'vehicleType': 'bike', 'lat': 24.85, 'lng': 67.02});
    expect(d.vehicleType, 'bike');
    expect(d.point, const LatLng(24.85, 67.02));
  });

  test('service area matches the server (Pakistan only)', () {
    expect(LocationService.inServiceArea(const LatLng(24.8546, 67.0207)), true); // Karachi
    expect(LocationService.inServiceArea(const LatLng(33.7, 73.05)), true); // Islamabad
    expect(LocationService.inServiceArea(const LatLng(40.4168, -3.7038)), false); // Madrid
    expect(LocationService.inServiceArea(const LatLng(37.42, -122.08)), false); // default Android emulator spot
  });

  test('the live connection address follows the API address', () {
    // In flutter test the platform is Android, so the emulator address is used.
    expect(AppConfig.baseUrl, 'http://10.0.2.2:3000');
    expect(AppConfig.wsUrl, 'ws://10.0.2.2:3000/ws');
  });

  test('map tiles fall back to OpenStreetMap without a Mapbox token', () {
    expect(AppConfig.tileUrlFor(''), 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(AppConfig.tileAttributionFor(''), contains('OpenStreetMap'));
  });

  test('map tiles use Mapbox light streets when a public token is provided', () {
    final url = AppConfig.tileUrlFor('pk.test');
    expect(url, contains('api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/256/{z}/{x}/{y}@2x'));
    expect(url, contains('access_token={accessToken}'));
    expect(url, isNot(contains('pk.test'))); // token travels via additionalOptions
    expect(AppConfig.tileAttributionFor('pk.test'), contains('Mapbox'));
    expect(AppConfig.tileAttributionFor('pk.test'), contains('OpenStreetMap'));
  });

  testWidgets('app has light teal/yellow day and dark navy/mint night themes', (tester) async {
    await tester.pumpWidget(const RideApp());
    final app = tester.widget<MaterialApp>(find.byType(MaterialApp));
    expect(app.theme!.brightness, Brightness.light);
    expect(app.theme!.scaffoldBackgroundColor, const Color(0xFFF2FAF6));
    expect(app.theme!.colorScheme.primary, const Color(0xFF0E7C66));
    expect(app.theme!.colorScheme.secondary, const Color(0xFFF5B301));
    expect(app.theme!.colorScheme.onSurface, const Color(0xFF102A43));
    expect(app.darkTheme!.brightness, Brightness.dark);
    expect(app.darkTheme!.scaffoldBackgroundColor, const Color(0xFF080F1B));
    expect(app.darkTheme!.colorScheme.primary, const Color(0xFF31D6A0));
    expect(app.darkTheme!.colorScheme.onSurface, const Color(0xFFF3F7FC));
  });

  test('auto theme is light 06:00-18:59 local and dark at night', () {
    expect(ThemeController.autoBrightnessFor(DateTime(2026, 12, 27, 5, 59)), Brightness.dark);
    expect(ThemeController.autoBrightnessFor(DateTime(2026, 12, 27, 6, 0)), Brightness.light);
    expect(ThemeController.autoBrightnessFor(DateTime(2026, 12, 27, 18, 59)), Brightness.light);
    expect(ThemeController.autoBrightnessFor(DateTime(2026, 12, 27, 19, 0)), Brightness.dark);
    expect(PryderThemeMode.fromStorage('dark'), PryderThemeMode.dark);
    expect(PryderThemeMode.fromStorage(null), PryderThemeMode.auto);
  });

  test('map tiles switch to Mapbox Dark at night', () {
    expect(AppConfig.tileUrlFor('pk.test', dark: true), contains('mapbox/dark-v11/tiles'));
    expect(AppConfig.tileUrlFor('pk.test'), contains('mapbox/streets-v12/tiles'));
    expect(AppConfig.tileUrlFor('', dark: true), 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  });

  test('congestion colours and driver bearing', () {
    expect(congestionColor('heavy', Colors.teal), const Color(0xFFE65100));
    expect(congestionColor('low', Colors.teal), const Color(0xFF2E7D32));
    expect(congestionColor('unknown', Colors.teal), Colors.teal);
    expect(bearingDegrees(const LatLng(34, 71), const LatLng(35, 71)), closeTo(0, 1));
    expect(bearingDegrees(const LatLng(34, 71), const LatLng(34, 72)), closeTo(90, 2));
    expect(peshawarAirportZone.label, contains('Peshawar Airport'));
  });

  test('push stays off until the Firebase values are provided', () {
    expect(PushService.firebaseConfigured, false);
  });

  test('WalletInfo parses balance, ledger and top-ups', () {
    final w = WalletInfo.fromJson({
      'balance': 750,
      'lowBalance': false,
      'pendingTopups': 500,
      'payTo': {'jazzcash': '0300', 'easypaisa': '0345', 'accountName': 'PRYDER'},
      'topupMin': 50,
      'topupMax': 50000,
      'commission': {'owed': 120, 'limit': 1000, 'pendingReview': 0, 'rate': 0.05, 'blocked': false},
      'transactions': [
        {'id': 't2', 'type': 'ride_hold', 'amount': -250, 'balanceAfter': 750, 'note': 'held', 'createdAt': '2026-12-28T00:00:00Z'},
        {'id': 't1', 'type': 'topup', 'amount': 1000, 'balanceAfter': 1000, 'method': 'jazzcash', 'reference': 'REF123', 'note': '', 'createdAt': '2026-12-27T00:00:00Z'},
      ],
      'topups': [
        {'id': 'u1', 'amount': 500, 'method': 'easypaisa', 'reference': 'REF999', 'status': 'pending_review', 'createdAt': '2026-12-28T00:00:00Z', 'appliedToCommission': 0},
      ],
    });
    expect(w.balance, 750);
    expect(w.transactions.first.label, 'Ride fare held');
    expect(w.transactions.last.label, 'Wallet top-up');
    expect(w.topups.single.status, 'pending_review');
    expect(w.commission?.owed, 120);
  });

  test('live GPS cadence: active ride polls 3s, driver pushes 2s', () {
    expect(AppConfig.activeRidePollInterval, const Duration(seconds: 3));
    expect(AppConfig.driverLocationPushInterval, const Duration(seconds: 2));
    expect(AppConfig.activeRidePollInterval < AppConfig.safetyPollInterval, true);
  });
}
