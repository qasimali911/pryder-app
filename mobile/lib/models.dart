import 'package:flutter/material.dart';
import 'package:latlong2/latlong.dart';

/// The three vehicle types drivers can sign up with.
class VehicleInfo {
  final String id;
  final String label;
  final IconData icon;
  final String blurb;
  const VehicleInfo(this.id, this.label, this.icon, this.blurb);
}

const vehicles = <VehicleInfo>[
  VehicleInfo('bike', 'Bike', Icons.two_wheeler, 'Fastest and cheapest, 1 passenger'),
  VehicleInfo('rickshaw', 'Rickshaw', Icons.electric_rickshaw, 'Affordable, up to 3 passengers'),
  VehicleInfo('car', 'Car', Icons.directions_car, 'Most comfortable, up to 4 passengers'),
];

VehicleInfo vehicleById(String id) =>
    vehicles.firstWhere((v) => v.id == id, orElse: () => vehicles.first);

String pkr(num amount) => 'PKR ${amount.round()}';

LatLng? _parseLatLng(dynamic raw) {
  if (raw is! Map) return null;
  final lat = raw['lat'];
  final lng = raw['lng'];
  if (lat is! num || lng is! num) return null;
  return LatLng(lat.toDouble(), lng.toDouble());
}

/// The server sends routes as [[lat, lng], ...].
List<LatLng> _parseRoute(dynamic raw) {
  if (raw is! List) return const [];
  return raw
      .whereType<List>()
      .where((p) => p.length >= 2)
      .map((p) => LatLng((p[0] as num).toDouble(), (p[1] as num).toDouble()))
      .toList();
}

class Place {
  final String name;
  final String address;
  final String city;
  final double lat;
  final double lng;
  const Place({required this.name, required this.lat, required this.lng, this.city = '', this.address = ''});

  LatLng get latLng => LatLng(lat, lng);

  factory Place.fromJson(Map<String, dynamic> j) => Place(
        name: j['name'] as String,
        city: (j['city'] ?? '') as String,
        address: (j['address'] ?? '') as String,
        lat: (j['lat'] as num).toDouble(),
        lng: (j['lng'] as num).toDouble(),
      );

  Map<String, dynamic> toJson() => {'name': name, 'lat': lat, 'lng': lng};
}

/// Commission a driver owes the platform for cash rides (the platform's 5% share).
class Commission {
  final int owed;
  final int limit;
  final int pendingReview;
  final double rate;
  final bool blocked;

  const Commission({this.owed = 0, this.limit = 1000, this.pendingReview = 0, this.rate = 0.05, this.blocked = false});

  factory Commission.fromJson(Map<String, dynamic>? j) => j == null
      ? const Commission()
      : Commission(
          owed: ((j['owed'] ?? 0) as num).toInt(),
          limit: ((j['limit'] ?? 1000) as num).toInt(),
          pendingReview: ((j['pendingReview'] ?? 0) as num).toInt(),
          rate: ((j['rate'] ?? 0.05) as num).toDouble(),
          blocked: (j['blocked'] ?? false) as bool,
        );
}

class CommissionPayment {
  final int amount;
  final String method;
  final String reference;
  final String status; // pending_review | confirmed | rejected
  final String createdAt;
  final bool hasProof;
  const CommissionPayment(this.amount, this.method, this.reference, this.status, this.createdAt, [this.hasProof = false]);

  factory CommissionPayment.fromJson(Map<String, dynamic> j) => CommissionPayment(
        ((j['amount'] ?? 0) as num).toInt(),
        (j['method'] ?? '') as String,
        (j['reference'] ?? '') as String,
        (j['status'] ?? '') as String,
        (j['createdAt'] ?? '') as String,
        (j['hasProof'] ?? false) as bool,
      );
}

/// Commission balance plus where to send the money and recent payments.
class CommissionDetails {
  final Commission commission;
  final String jazzcash;
  final String easypaisa;
  final String accountName;
  final List<CommissionPayment> payments;
  const CommissionDetails(this.commission, this.jazzcash, this.easypaisa, this.accountName, this.payments);

  factory CommissionDetails.fromJson(Map<String, dynamic> j) {
    final to = (j['payTo'] ?? const {}) as Map<String, dynamic>;
    return CommissionDetails(
      Commission.fromJson(j),
      (to['jazzcash'] ?? '') as String,
      (to['easypaisa'] ?? '') as String,
      (to['accountName'] ?? '') as String,
      ((j['payments'] ?? const []) as List).map((x) => CommissionPayment.fromJson(x as Map<String, dynamic>)).toList(),
    );
  }
}

class AppUser {
  final String id;
  final String name;
  final String phone;
  final String role; // 'rider' | 'driver'
  final String? gender;
  final String? profilePhotoData;
  final String? vehicleType;
  final String? vehicleNumber;
  final String? vehicleModel;
  final bool hasAirConditioning; // car drivers only: the car has AC
  final bool offersVip; // car drivers only: declared premium VIP service
  final bool vipApproved; // admin-approved for VIP rides
  final int? vehicleYear; // car model year, required for VIP verification
  final String vipStatus; // not_vip | pending_photos | pending_approval | approved
  final bool vipExteriorPhotoSubmitted;
  final bool vipInteriorPhotoSubmitted;
  final List<String> vipExtraPhotoIds; // optional extra car pictures (ids only, never URLs)
  final int vipExtraPhotoMax;
  final bool online;
  final double rating;
  final int ratingCount;
  final String verificationStatus;
  final bool documentsSubmitted;
  final bool phoneVerified;
  final Commission commission;
  final bool hasDriverProfile; // vehicle details saved, so the account can switch to driver mode

  const AppUser({
    required this.id,
    required this.name,
    required this.phone,
    required this.role,
    this.gender,
    this.profilePhotoData,
    this.vehicleType,
    this.vehicleNumber,
    this.vehicleModel,
    this.hasAirConditioning = false,
    this.offersVip = false,
    this.vipApproved = false,
    this.vehicleYear,
    this.vipStatus = 'not_vip',
    this.vipExteriorPhotoSubmitted = false,
    this.vipInteriorPhotoSubmitted = false,
    this.vipExtraPhotoIds = const [],
    this.vipExtraPhotoMax = 6,
    this.online = false,
    this.rating = 0,
    this.ratingCount = 0,
    this.verificationStatus = 'pending',
    this.documentsSubmitted = false,
    this.phoneVerified = false,
    this.commission = const Commission(),
    this.hasDriverProfile = false,
  });

  bool get isDriver => role == 'driver';

  factory AppUser.fromJson(Map<String, dynamic> j) => AppUser(
        id: j['id'] as String,
        name: j['name'] as String,
        phone: j['phone'] as String,
        role: j['role'] as String,
        gender: j['gender'] as String?,
        profilePhotoData: j['profilePhotoData'] as String?,
        vehicleType: j['vehicleType'] as String?,
        vehicleNumber: j['vehicleNumber'] as String?,
        vehicleModel: j['vehicleModel'] as String?,
        hasAirConditioning: j['hasAirConditioning'] == true,
        offersVip: j['offersVip'] == true,
        vipApproved: j['vipApproved'] == true,
        vehicleYear: (j['vehicleYear'] as num?)?.toInt(),
        vipStatus: (j['vipStatus'] ?? 'not_vip') as String,
        vipExteriorPhotoSubmitted: (j['vipCarPhotos'] as Map?)?['exterior'] == true,
        vipInteriorPhotoSubmitted: (j['vipCarPhotos'] as Map?)?['interior'] == true,
        vipExtraPhotoIds: [for (final m in ((j['vipCarPhotos'] as Map?)?['extra'] as List? ?? const [])) if (m is Map && m['id'] is String) m['id'] as String],
        vipExtraPhotoMax: (((j['vipCarPhotos'] as Map?)?['extraMax'] as num?) ?? 6).toInt(),
        online: (j['online'] ?? false) as bool,
        rating: ((j['rating'] ?? 0) as num).toDouble(),
        ratingCount: ((j['ratingCount'] ?? 0) as num).toInt(),
        verificationStatus: (j['verificationStatus'] ?? 'pending') as String,
        documentsSubmitted: (j['documentsSubmitted'] ?? false) as bool,
        phoneVerified: (j['phoneVerified'] ?? false) as bool,
        commission: Commission.fromJson(j['commission'] as Map<String, dynamic>?),
        hasDriverProfile: (j['hasDriverProfile'] ?? false) as bool,
      );
}

/// Details of the other person on a ride (the driver for riders, the rider for drivers).
class Party {
  final String name;
  final String phone;
  final String? vehicleType;
  final String? vehicleNumber;
  final String? vehicleModel;
  final bool hasAirConditioning;
  final bool offersVip;
  final bool vipApproved;
  final double rating;
  final int ratingCount;
  final LatLng? location; // the driver's live position while the ride is active
  final DateTime? locationUpdatedAt;
  final int? completedRides; // rider's view: how many trips this driver has finished

  const Party({
    required this.name,
    required this.phone,
    this.vehicleType,
    this.vehicleNumber,
    this.vehicleModel,
    this.hasAirConditioning = false,
    this.offersVip = false,
    this.vipApproved = false,
    this.rating = 0,
    this.ratingCount = 0,
    this.location,
    this.locationUpdatedAt,
    this.completedRides,
  });

  factory Party.fromJson(Map<String, dynamic> j) => Party(
        name: j['name'] as String,
        phone: j['phone'] as String,
        vehicleType: j['vehicleType'] as String?,
        vehicleNumber: j['vehicleNumber'] as String?,
        vehicleModel: j['vehicleModel'] as String?,
        hasAirConditioning: j['hasAirConditioning'] == true,
        offersVip: j['offersVip'] == true,
        vipApproved: j['vipApproved'] == true,
        rating: ((j['rating'] ?? 0) as num).toDouble(),
        ratingCount: ((j['ratingCount'] ?? 0) as num).toInt(),
        location: _parseLatLng(j['location']),
        locationUpdatedAt: j['locationUpdatedAt'] is String ? DateTime.tryParse(j['locationUpdatedAt'] as String)?.toLocal() : null,
        completedRides: (j['completedRides'] as num?)?.toInt(),
      );
}

class Ride {
  final String id;
  final String status; // requested, accepted, arrived, started, completed, cancelled
  final String vehicleType;
  final bool requiresAirConditioning; // rider asked for an AC or VIP car
  final String serviceTier; // 'normal' | 'ac' | 'vip' (car rides)
  final Place pickup;
  final Place dropoff;
  final double distanceKm;
  final int durationMin;
  final int fare;
  final int baseFare;
  final Map<String, dynamic>? fareNegotiation;
  final String paymentMethod;
  final String paymentStatus;
  final String? paymentReference;
  final String? paymentAccount;
  final String? paymentAccountName;
  final int earning; // only present in the driver's view
  final String? pin; // only present in the rider's view while a driver is on the way
  final Party? driver;
  final Party? rider;
  final int? ratingStars;
  final String? ratingComment; // the rating comment the signed-in person wrote for this ride
  final DateTime createdAt;
  final String? cancelledBy;
  final String? cancellationReason;
  final DateTime? cancelledAt;
  final List<LatLng> route; // shortest road route from pickup to drop-off
  final List<LatLng> driverRoute; // shortest road route driver -> pickup/drop-off
  final int? etaMin; // rider's view: minutes until the driver reaches the pickup / drop-off
  final String? routeCongestion;
  final bool locationShareActive; // rider's view: trusted-contact location sharing is active

  const Ride({
    required this.id,
    required this.status,
    required this.vehicleType,
    this.requiresAirConditioning = false,
    this.serviceTier = 'normal',
    required this.pickup,
    required this.dropoff,
    required this.distanceKm,
    required this.durationMin,
    required this.fare,
    int? baseFare,
    this.fareNegotiation,
    this.paymentMethod = 'cash',
    this.paymentStatus = 'unpaid',
    this.paymentReference,
    this.paymentAccount,
    this.paymentAccountName,
    required this.earning,
    required this.createdAt,
    this.pin,
    this.driver,
    this.rider,
    this.ratingStars,
    this.ratingComment,
    this.cancelledBy,
    this.cancellationReason,
    this.cancelledAt,
    this.route = const [],
    this.driverRoute = const [],
    this.etaMin,
    this.routeCongestion,
    this.locationShareActive = false,
  }) : baseFare = baseFare ?? fare;

  bool get isActive => const ['requested', 'accepted', 'arrived', 'started'].contains(status);

  factory Ride.fromJson(Map<String, dynamic> j) => Ride(
        id: j['id'] as String,
        status: j['status'] as String,
        vehicleType: j['vehicleType'] as String,
        requiresAirConditioning: j['requiresAirConditioning'] == true,
        serviceTier: (j['serviceTier'] as String?) ?? (j['requiresAirConditioning'] == true ? 'ac' : 'normal'),
        pickup: Place.fromJson(j['pickup'] as Map<String, dynamic>),
        dropoff: Place.fromJson(j['dropoff'] as Map<String, dynamic>),
        distanceKm: (j['distanceKm'] as num).toDouble(),
        durationMin: (j['durationMin'] as num).toInt(),
        fare: (j['fare'] as num).toInt(),
        baseFare: (j['baseFare'] as num?)?.toInt(),
        fareNegotiation: j['fareNegotiation'] is Map<String, dynamic> ? j['fareNegotiation'] as Map<String, dynamic> : null,
        paymentMethod: j['paymentMethod'] as String? ?? 'cash',
        paymentStatus: j['paymentStatus'] as String? ?? 'unpaid',
        paymentReference: j['paymentReference'] as String?,
        paymentAccount: j['paymentAccount'] as String?,
        paymentAccountName: j['paymentAccountName'] as String?,
        earning: ((j['earning'] ?? 0) as num).toInt(),
        pin: j['pin'] as String?,
        driver: j['driver'] == null ? null : Party.fromJson(j['driver'] as Map<String, dynamic>),
        rider: j['rider'] == null ? null : Party.fromJson(j['rider'] as Map<String, dynamic>),
        ratingStars: j['rating'] == null ? null : ((j['rating'] as Map<String, dynamic>)['stars'] as num).toInt(),
        ratingComment: j['rating'] == null ? null : (j['rating'] as Map<String, dynamic>)['comment'] as String?,
        createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
        cancelledBy: j['cancelledBy'] as String?,
        cancellationReason: j['cancellationReason'] as String?,
        cancelledAt: j['cancelledAt'] is String ? DateTime.tryParse(j['cancelledAt'] as String)?.toLocal() : null,
        route: _parseRoute(j['route']),
        driverRoute: _parseRoute(j['driverRoute']),
        etaMin: (j['etaMin'] as num?)?.toInt(),
        routeCongestion: j['routeCongestion'] as String?,
        locationShareActive: j['locationShareActive'] == true,
      );
}

/// A ride request as drivers see it in their queue.
class RideRequest {
  final String id;
  final Place pickup;
  final Place dropoff;
  final double distanceKm;
  final int durationMin;
  final int fare;
  final int earning;
  final String riderName;
  final bool requiresAirConditioning;
  final String serviceTier;
  final double? distanceToPickupKm;

  const RideRequest({
    required this.id,
    required this.pickup,
    required this.dropoff,
    required this.distanceKm,
    required this.durationMin,
    required this.fare,
    required this.earning,
    required this.riderName,
    this.requiresAirConditioning = false,
    this.serviceTier = 'normal',
    this.distanceToPickupKm,
  });

  factory RideRequest.fromJson(Map<String, dynamic> j) => RideRequest(
        id: j['id'] as String,
        pickup: Place.fromJson(j['pickup'] as Map<String, dynamic>),
        dropoff: Place.fromJson(j['dropoff'] as Map<String, dynamic>),
        distanceKm: (j['distanceKm'] as num).toDouble(),
        durationMin: (j['durationMin'] as num).toInt(),
        fare: (j['fare'] as num).toInt(),
        earning: (j['earning'] as num).toInt(),
        riderName: j['riderName'] as String,
        requiresAirConditioning: j['requiresAirConditioning'] == true,
        serviceTier: (j['serviceTier'] as String?) ?? (j['requiresAirConditioning'] == true ? 'ac' : 'normal'),
        distanceToPickupKm: (j['distanceToPickupKm'] as num?)?.toDouble(),
      );
}

class FareOption {
  final int fare;
  final int durationMin;
  const FareOption(this.fare, this.durationMin);
}

class Quote {
  final double distanceKm;
  final Map<String, FareOption> options;
  final List<LatLng> route;
  final String? congestion;
  const Quote(this.distanceKm, this.options, {this.route = const [], this.congestion});

  factory Quote.fromJson(Map<String, dynamic> j) {
    final raw = j['options'] as Map<String, dynamic>;
    return Quote(
      (j['distanceKm'] as num).toDouble(),
      raw.map((k, v) {
        final m = v as Map<String, dynamic>;
        return MapEntry(k, FareOption((m['fare'] as num).toInt(), (m['durationMin'] as num).toInt()));
      }),
      route: _parseRoute(j['route']),
      congestion: j['congestion'] as String?,
    );
  }
}

/// An anonymous free driver near the rider (no name or id is ever sent).
class NearbyDriver {
  final String vehicleType;
  final bool hasAirConditioning;
  final bool vipApproved;
  final LatLng point;
  const NearbyDriver(this.vehicleType, this.point, {this.hasAirConditioning = false, this.vipApproved = false});

  factory NearbyDriver.fromJson(Map<String, dynamic> j) => NearbyDriver(
        j['vehicleType'] as String,
        LatLng((j['lat'] as num).toDouble(), (j['lng'] as num).toDouble()),
        hasAirConditioning: j['hasAirConditioning'] == true,
        vipApproved: j['vipApproved'] == true,
      );
}

class Earnings {
  final int todayRides;
  final int todayNet;
  final int totalRides;
  final int totalNet;
  final Commission commission;
  final int pendingPayout;
  final int paidOut;
  final int pendingPayoutRides;
  final int paidOutRides;
  const Earnings(this.todayRides, this.todayNet, this.totalRides, this.totalNet, [this.commission = const Commission(), this.pendingPayout = 0, this.paidOut = 0, this.pendingPayoutRides = 0, this.paidOutRides = 0]);

  factory Earnings.fromJson(Map<String, dynamic> j) {
    final t = j['today'] as Map<String, dynamic>;
    final all = j['total'] as Map<String, dynamic>;
    final payouts = (j['payouts'] as Map<String, dynamic>?) ?? const <String, dynamic>{};
    return Earnings(
      (t['rides'] as num).toInt(),
      (t['net'] as num).toInt(),
      (all['rides'] as num).toInt(),
      (all['net'] as num).toInt(),
      Commission.fromJson(j['commission'] as Map<String, dynamic>?),
      ((payouts['pending'] ?? 0) as num).toInt(),
      ((payouts['paid'] ?? 0) as num).toInt(),
      ((payouts['pendingRides'] ?? 0) as num).toInt(),
      ((payouts['paidRides'] ?? 0) as num).toInt(),
    );
  }
}

/// Pryder wallet: balance, ledger history and manual top-up requests.
class WalletTransaction {
  final String type;
  final int amount; // signed: credit positive, debit negative
  final int balanceAfter;
  final String? method;
  final String? reference;
  final String note;
  final String createdAt;
  const WalletTransaction(this.type, this.amount, this.balanceAfter, this.method, this.reference, this.note, this.createdAt);

  factory WalletTransaction.fromJson(Map<String, dynamic> j) => WalletTransaction(
        (j['type'] ?? '') as String,
        ((j['amount'] ?? 0) as num).toInt(),
        ((j['balanceAfter'] ?? 0) as num).toInt(),
        j['method'] as String?,
        j['reference'] as String?,
        (j['note'] ?? '') as String,
        (j['createdAt'] ?? '') as String,
      );

  String get label => switch (type) {
        'topup' => 'Wallet top-up',
        'ride_hold' => 'Ride fare held',
        'ride_payment' => 'Ride fare',
        'ride_refund' => 'Ride refund',
        'commission_deduction' => 'Commission deducted',
        'commission_debt_payment' => 'Commission debt paid',
        'admin_adjustment' => 'PRYDER adjustment',
        _ => type.replaceAll('_', ' '),
      };
}

class TopupRequest {
  final String id;
  final int amount;
  final String method;
  final String reference;
  final String status; // pending_review | confirmed | rejected
  final String createdAt;
  final int appliedToCommission;
  const TopupRequest(this.id, this.amount, this.method, this.reference, this.status, this.createdAt, this.appliedToCommission);

  factory TopupRequest.fromJson(Map<String, dynamic> j) => TopupRequest(
        (j['id'] ?? '') as String,
        ((j['amount'] ?? 0) as num).toInt(),
        (j['method'] ?? '') as String,
        (j['reference'] ?? '') as String,
        (j['status'] ?? '') as String,
        (j['createdAt'] ?? '') as String,
        ((j['appliedToCommission'] ?? 0) as num).toInt(),
      );
}

class WalletInfo {
  final int balance;
  final bool lowBalance;
  final int pendingTopups;
  final String jazzcash;
  final String easypaisa;
  final String accountName;
  final int topupMin;
  final int topupMax;
  final Commission? commission;
  final List<WalletTransaction> transactions;
  final List<TopupRequest> topups;
  const WalletInfo({
    this.balance = 0, this.lowBalance = false, this.pendingTopups = 0,
    this.jazzcash = '', this.easypaisa = '', this.accountName = '',
    this.topupMin = 50, this.topupMax = 50000, this.commission,
    this.transactions = const [], this.topups = const [],
  });

  factory WalletInfo.fromJson(Map<String, dynamic> j) {
    final to = (j['payTo'] ?? const {}) as Map<String, dynamic>;
    return WalletInfo(
      balance: ((j['balance'] ?? 0) as num).toInt(),
      lowBalance: (j['lowBalance'] ?? false) as bool,
      pendingTopups: ((j['pendingTopups'] ?? 0) as num).toInt(),
      jazzcash: (to['jazzcash'] ?? '') as String,
      easypaisa: (to['easypaisa'] ?? '') as String,
      accountName: (to['accountName'] ?? '') as String,
      topupMin: ((j['topupMin'] ?? 50) as num).toInt(),
      topupMax: ((j['topupMax'] ?? 50000) as num).toInt(),
      commission: j['commission'] == null ? null : Commission.fromJson(j['commission'] as Map<String, dynamic>),
      transactions: ((j['transactions'] ?? const []) as List).map((x) => WalletTransaction.fromJson(x as Map<String, dynamic>)).toList(),
      topups: ((j['topups'] ?? const []) as List).map((x) => TopupRequest.fromJson(x as Map<String, dynamic>)).toList(),
    );
  }
}
