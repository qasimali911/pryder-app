import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:latlong2/latlong.dart';

import 'config.dart';
import 'models.dart';

class ApiException implements Exception {
  final String message;
  final int? status;
  const ApiException(this.message, [this.status]);

  bool get isUnauthorized => status == 401;

  @override
  String toString() => message;
}

class Api {
  static String? token;

  static Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    Map<String, dynamic>? body,
  }) async {
    final uri = Uri.parse('${AppConfig.baseUrl}$path');
    final headers = <String, String>{
      'Content-Type': 'application/json',
      if (token != null) 'Authorization': 'Bearer $token',
    };

    http.Response res;
    try {
      if (method == 'GET') {
        res = await http.get(uri, headers: headers).timeout(const Duration(seconds: 90));
      } else {
        res = await http
            .post(uri, headers: headers, body: jsonEncode(body ?? <String, dynamic>{}))
            .timeout(const Duration(seconds: 90));
      }
    } on TimeoutException {
      throw const ApiException('The server took too long to respond. Please try again.');
    } catch (_) {
      throw const ApiException('Cannot reach the server. Check your internet connection.');
    }

    Map<String, dynamic> data;
    try {
      final decoded = jsonDecode(utf8.decode(res.bodyBytes));
      data = decoded is Map<String, dynamic> ? decoded : <String, dynamic>{};
    } catch (_) {
      data = <String, dynamic>{};
    }

    if (res.statusCode >= 200 && res.statusCode < 300) return data;
    throw ApiException((data['error'] as String?) ?? 'Request failed (${res.statusCode})', res.statusCode);
  }

  // ---- auth ----

  static Future<({String token, AppUser user})> login(String identity, String password) async {
    final r = await _request('POST', '/api/auth/login', body: {'identity': identity, 'password': password});
    return (token: r['token'] as String, user: AppUser.fromJson(r['user'] as Map<String, dynamic>));
  }

  static Future<({String token, AppUser user})> registerRider({
    required String name,
    required String phone,
    required String password,
    required String gender,
    required String cnicNumber,
    required String email,
    String? otpTicket,
  }) async {
    final r = await _request('POST', '/api/auth/register', body: {
      'role': 'rider',
      'gender': gender,
      'cnicNumber': cnicNumber,
      'name': name,
      'phone': phone,
      'email': email,
      'password': password,
      if (otpTicket != null) 'otpTicket': otpTicket,
    });
    return (token: r['token'] as String, user: AppUser.fromJson(r['user'] as Map<String, dynamic>));
  }

  static Future<({String token, AppUser user})> registerDriver({
    required String name,
    required String phone,
    required String password,
    required String vehicleType,
    required String vehicleNumber,
    required String vehicleModel,
    bool hasAirConditioning = false,
    bool offersVip = false,
    int? vehicleYear,
    required String licenseNumber,
    required String gender,
    required String cnicNumber,
    required String email,
    String? otpTicket,
  }) async {
    final r = await _request('POST', '/api/auth/register', body: {
      'role': 'driver',
      'gender': gender,
      'cnicNumber': cnicNumber,
      'name': name,
      'phone': phone,
      'email': email,
      'password': password,
      'vehicleType': vehicleType,
      'vehicleNumber': vehicleNumber,
      'vehicleModel': vehicleModel,
      'hasAirConditioning': vehicleType == 'car' && hasAirConditioning,
      'offersVip': vehicleType == 'car' && hasAirConditioning && offersVip,
      if (vehicleYear != null) 'vehicleYear': vehicleYear,
      'licenseNumber': licenseNumber,
      if (otpTicket != null) 'otpTicket': otpTicket,
    });
    return (token: r['token'] as String, user: AppUser.fromJson(r['user'] as Map<String, dynamic>));
  }

  static Future<bool> phoneOtpEnabled() async {
    final r = await _request('GET', '/api/auth/otp/config');
    return r['enabled'] == true;
  }

  static Future<void> startPhoneOtp(String phone) async =>
      _request('POST', '/api/auth/otp/start', body: {'phone': phone});

  static Future<String> checkPhoneOtp(String phone, String code) async {
    final r = await _request('POST', '/api/auth/otp/check', body: {'phone': phone, 'code': code});
    return r['ticket'] as String;
  }

  static Future<void> startPasswordRecovery(String email) async {
    await _request('POST', '/api/auth/password/forgot/start', body: {'email': email});
  }


  static Future<AppUser> me() async {
    final r = await _request('GET', '/api/me');
    return AppUser.fromJson(r['user'] as Map<String, dynamic>);
  }

  static Future<List<Map<String, dynamic>>> trustedContacts() async {
    final r = await _request('GET', '/api/me/trusted-contacts');
    return (r['contacts'] as List).cast<Map<String, dynamic>>();
  }

  static Future<List<Map<String, dynamic>>> addTrustedContact({required String name, required String phone}) async {
    final r = await _request('POST', '/api/me/trusted-contacts', body: {'name': name, 'phone': phone});
    return (r['contacts'] as List).cast<Map<String, dynamic>>();
  }

  static Future<List<Map<String, dynamic>>> deleteTrustedContact(String id) async {
    final r = await _request('POST', '/api/me/trusted-contacts/$id/delete');
    return (r['contacts'] as List).cast<Map<String, dynamic>>();
  }

  static Future<Map<String, dynamic>> startRideLocationShare(String rideId, List<String> contactIds) async {
    return await _request('POST', '/api/rides/$rideId/share/start', body: {'contactIds': contactIds});
  }

  static Future<void> updateRideSharedLocation(String rideId, LatLng point) async {
    await _request('POST', '/api/rides/$rideId/share/location', body: {'lat': point.latitude, 'lng': point.longitude});
  }

  static Future<void> stopRideLocationShare(String rideId) async {
    await _request('POST', '/api/rides/$rideId/share/stop');
  }

  static Future<Map<String, Place>> favouritePlaces() async {
    final r = await _request('GET', '/api/me/favourite-places');
    final raw = (r['places'] ?? const <String, dynamic>{}) as Map<String, dynamic>;
    return raw.map((key, value) => MapEntry(key, Place.fromJson(value as Map<String, dynamic>)));
  }

  static Future<Map<String, Place>> saveFavouritePlace(String slot, Place? place) async {
    final r = await _request('POST', '/api/me/favourite-places', body: {'slot': slot, 'place': place?.toJson()});
    final raw = (r['places'] ?? const <String, dynamic>{}) as Map<String, dynamic>;
    return raw.map((key, value) => MapEntry(key, Place.fromJson(value as Map<String, dynamic>)));
  }

  static Future<AppUser> updateProfile({required String name, String? profilePhotoData, bool? hasAirConditioning, bool? offersVip, int? vehicleYear}) async {
    final r = await _request('POST', '/api/me/profile', body: {
      'name': name,
      if (profilePhotoData != null) 'profilePhotoData': profilePhotoData,
      if (hasAirConditioning != null) 'hasAirConditioning': hasAirConditioning,
      if (offersVip != null) 'offersVip': offersVip,
      if (vehicleYear != null) 'vehicleYear': vehicleYear,
    });
    return AppUser.fromJson(r['user'] as Map<String, dynamic>);
  }

  /// Saves vehicle details on a rider's account so it can switch to driver mode.
  static Future<AppUser> saveDriverProfile({
    required String vehicleType,
    required String vehicleNumber,
    required String vehicleModel,
    bool hasAirConditioning = false,
    bool offersVip = false,
    int? vehicleYear,
    required String licenseNumber,
  }) async {
    final r = await _request('POST', '/api/me/driver-profile', body: {
      'vehicleType': vehicleType,
      'vehicleNumber': vehicleNumber,
      'vehicleModel': vehicleModel,
      'hasAirConditioning': vehicleType == 'car' && hasAirConditioning,
      'offersVip': vehicleType == 'car' && hasAirConditioning && offersVip,
      if (vehicleYear != null) 'vehicleYear': vehicleYear,
      'licenseNumber': licenseNumber,
    });
    return AppUser.fromJson(r['user'] as Map<String, dynamic>);
  }

  /// Switches the account between 'rider' and 'driver' mode.
  static Future<AppUser> switchMode(String mode) async {
    final r = await _request('POST', '/api/me/mode', body: {'mode': mode});
    return AppUser.fromJson(r['user'] as Map<String, dynamic>);
  }

  // ---- shared ----

  static Future<List<Place>> places() async {
    final r = await _request('GET', '/api/meta');
    return (r['places'] as List).map((p) => Place.fromJson(p as Map<String, dynamic>)).toList();
  }

  static Future<Ride?> activeRide() async {
    final r = await _request('GET', '/api/rides/active');
    return r['ride'] == null ? null : Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<Ride> getRide(String id) async {
    final r = await _request('GET', '/api/rides/$id');
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<List<Ride>> history() async {
    final r = await _request('GET', '/api/rides/history');
    return (r['rides'] as List).map((x) => Ride.fromJson(x as Map<String, dynamic>)).toList();
  }

  static Future<void> cancelRide(String id, {String? reason}) => _request('POST', '/api/rides/$id/cancel', body: {if (reason != null && reason.trim().isNotEmpty) 'reason': reason.trim()});

  static Future<List<Map<String, dynamic>>> rideMessages(String rideId) async {
    final r = await _request('GET', '/api/rides/$rideId/messages');
    return (r['messages'] as List).cast<Map<String, dynamic>>();
  }

  /// Sends a chat message. [image] is an optional `data:image/...;base64,...` picture.
  static Future<void> sendRideMessage(String rideId, String message, {String? image}) async {
    await _request('POST', '/api/rides/$rideId/messages', body: {'message': message, if (image != null) 'image': image});
  }

  /// Chat pictures are loaded one at a time so the message list stays small.
  static Future<String> rideMessageImage(String rideId, String messageId) async {
    final r = await _request('GET', '/api/rides/$rideId/messages/$messageId/image');
    return r['image'] as String;
  }

  static Future<Map<String, dynamic>> startOrJoinRideCall(String rideId) async =>
      _request('POST', '/api/rides/$rideId/call');

  static Future<void> endRideCall(String rideId) async {
    await _request('POST', '/api/rides/$rideId/call/end');
  }

  static Future<Ride> negotiateFare(String rideId, {required String action, int? amount}) async {
    final r = await _request('POST', '/api/rides/$rideId/fare-negotiation', body: {
      'action': action,
      if (amount != null) 'amount': amount,
    });
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }


  // ---- customer support ----
  static Future<List<Map<String, dynamic>>> supportChats() async {
    final r = await _request('GET', '/api/support/chats');
    return (r['chats'] as List).cast<Map<String, dynamic>>();
  }
  static Future<Map<String, dynamic>> createSupportChat({required String subject, required String category, required String message}) async {
    final r = await _request('POST', '/api/support/chats', body: {'subject': subject, 'category': category, 'message': message});
    return r['chat'] as Map<String, dynamic>;
  }
  static Future<Map<String, dynamic>> sendSupportMessage(String chatId, String message) async {
    final r = await _request('POST', '/api/support/chats/$chatId/messages', body: {'message': message});
    return r['chat'] as Map<String, dynamic>;
  }
  static Future<Map<String, dynamic>> getSupportChat(String chatId) async {
    final r = await _request('GET', '/api/support/chats/$chatId');
    return r['chat'] as Map<String, dynamic>;
  }

  // ---- push notifications ----

  static Future<void> registerDevice(String token, String platform) =>
      _request('POST', '/api/devices', body: {'token': token, 'platform': platform});

  static Future<void> removeDevice(String token) =>
      _request('POST', '/api/devices/remove', body: {'token': token});

  static Future<void> uploadDriverDocuments({required String cnicNumber, required Map<String, String> documents}) async {
    await _request('POST', '/api/driver/documents', body: {'cnicNumber': cnicNumber, 'documents': documents});
  }

  /// Exterior/interior car photos for VIP verification (admin checks the
  /// car), plus optional extra car pictures (up to 6 in total).
  static Future<void> uploadVipCarPhotos({Map<String, String> photos = const {}, List<String> extraPhotos = const []}) async {
    await _request('POST', '/api/driver/vip-car-photos', body: {'photos': {...photos, if (extraPhotos.isNotEmpty) 'extra': extraPhotos}});
  }

  static Future<void> deleteVipExtraCarPhoto(String id) async {
    await _request('POST', '/api/driver/vip-car-photos/extra/$id/delete');
  }

  static Future<void> replaceVipExtraCarPhoto(String id, String photo) async {
    await _request('POST', '/api/driver/vip-car-photos/extra/$id/replace', body: {'photo': photo});
  }

  static Future<String> sendSos({required double lat, required double lng, String? rideId, String message = 'Emergency assistance requested'}) async {
    final r = await _request('POST', '/api/sos', body: {
      'lat': lat, 'lng': lng, 'message': message,
      if (rideId != null) 'rideId': rideId,
    });
    return (r['message'] as String?) ?? 'SOS alert sent.';
  }

  // ---- maps ----

  /// Address / landmark search across Pakistan, ranked near [near] when given.
  static Future<List<Place>> searchPlaces(String query, {LatLng? near}) async {
    final qs = StringBuffer('q=${Uri.encodeQueryComponent(query)}');
    if (near != null) qs.write('&lat=${near.latitude}&lng=${near.longitude}');
    final r = await _request('GET', '/api/geo/search?$qs');
    return (r['results'] as List).map((p) => Place.fromJson(p as Map<String, dynamic>)).toList();
  }

  /// Turns a map position into a readable place name.
  static Future<Place> reverse(LatLng p) async {
    final r = await _request('GET', '/api/geo/reverse?lat=${p.latitude}&lng=${p.longitude}');
    return Place.fromJson(r['place'] as Map<String, dynamic>);
  }

  static Future<List<NearbyDriver>> nearbyDrivers(LatLng p) async {
    final r = await _request('GET', '/api/drivers/nearby?lat=${p.latitude}&lng=${p.longitude}');
    return (r['drivers'] as List).map((d) => NearbyDriver.fromJson(d as Map<String, dynamic>)).toList();
  }

  // ---- rider ----

  static Future<Quote> estimate(Place pickup, Place dropoff) async {
    final r = await _request('POST', '/api/fare/estimate', body: {
      'pickup': pickup.toJson(),
      'dropoff': dropoff.toJson(),
    });
    return Quote.fromJson(r);
  }

  static Future<Ride> requestRide({
    required String vehicleType,
    required Place pickup,
    required Place dropoff,
    String paymentMethod = 'cash',
    String preferredDriverGender = 'any',
    String serviceTier = 'normal',
  }) async {
    final r = await _request('POST', '/api/rides', body: {
      'vehicleType': vehicleType,
      'pickup': pickup.toJson(),
      'dropoff': dropoff.toJson(),
      'paymentMethod': paymentMethod,
      'preferredDriverGender': preferredDriverGender,
      'serviceTier': vehicleType == 'car' ? serviceTier : 'normal',
      'idempotencyKey': 'booking-${DateTime.now().microsecondsSinceEpoch}',
      'requiresAirConditioning': vehicleType == 'car' && serviceTier != 'normal',
    });
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<void> submitPaymentReference(String id, String reference) =>
      _request('POST', '/api/rides/$id/payment-reference', body: {'reference': reference});

  /// Rider rates the driver or driver rates the rider (the server knows which), with an optional comment.
  static Future<void> rateRide(String id, int stars, {String comment = ''}) =>
      _request('POST', '/api/rides/$id/rate', body: {'stars': stars, if (comment.trim().isNotEmpty) 'comment': comment.trim()});

  // ---- driver ----

  static Future<AppUser> setOnline(bool online, {LatLng? location}) async {
    final r = await _request('POST', '/api/driver/status', body: {
      'online': online,
      if (location != null) 'lat': location.latitude,
      if (location != null) 'lng': location.longitude,
    });
    return AppUser.fromJson(r['user'] as Map<String, dynamic>);
  }

  /// Sends the driver's live GPS position.
  static Future<void> updateLocation(LatLng p) =>
      _request('POST', '/api/driver/location', body: {'lat': p.latitude, 'lng': p.longitude});

  /// Latest low-supply zone hint from the server (null when none). Shown on
  /// the driver home screen; moving is optional and never changes fares.
  static String? supplyHint;

  static Future<List<RideRequest>> requests() async {
    final r = await _request('GET', '/api/driver/requests');
    final hint = r['supplyHint'];
    supplyHint = hint is Map && hint['message'] is String ? hint['message'] as String : null;
    return (r['requests'] as List).map((x) => RideRequest.fromJson(x as Map<String, dynamic>)).toList();
  }

  static Future<Earnings> earnings() async {
    final r = await _request('GET', '/api/driver/earnings');
    return Earnings.fromJson(r);
  }

  /// The driver does not want this request: it is hidden for them, other drivers still see it.
  static Future<void> declineRide(String id) => _request('POST', '/api/rides/$id/decline');

  static Future<Ride> acceptRide(String id) async {
    final r = await _request('POST', '/api/rides/$id/accept');
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<Ride> markArrived(String id) async {
    final r = await _request('POST', '/api/rides/$id/arrived');
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<Ride> startRide(String id, String pin) async {
    final r = await _request('POST', '/api/rides/$id/start', body: {'pin': pin});
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<Ride> completeRide(String id) async {
    final r = await _request('POST', '/api/rides/$id/complete');
    return Ride.fromJson(r['ride'] as Map<String, dynamic>);
  }

  static Future<CommissionDetails> commissionDetails() async {
    final r = await _request('GET', '/api/driver/commission');
    return CommissionDetails.fromJson(r);
  }

  static Future<String> payCommission({required int amount, required String method, required String reference, required String proof}) async {
    final r = await _request('POST', '/api/driver/commission/payment', body: {
      'amount': amount,
      'method': method,
      'reference': reference,
      'proof': proof,
    });
    return (r['message'] ?? 'Payment submitted.') as String;
  }

  static Future<void> confirmCashPayment(String id) async {
    await _request('POST', '/api/rides/$id/cash-payment');
  }

  // ---- Pryder wallet ----

  static Future<WalletInfo> wallet() async {
    final r = await _request('GET', '/api/wallet');
    return WalletInfo.fromJson(r['wallet'] as Map<String, dynamic>);
  }

  /// Top-up: user already sent JazzCash/Easypaisa to the PRYDER account.
  /// With a receipt screenshot the server semi-auto verifies it (exact OCR
  /// match credits immediately); otherwise an admin confirms the reference.
  static Future<({WalletInfo wallet, String message, bool autoApproved})> requestTopup({required int amount, required String method, required String reference, String? proof}) async {
    final key = 'topup-${DateTime.now().microsecondsSinceEpoch}';
    final r = await _request('POST', '/api/wallet/topup', body: {
      'amount': amount,
      'method': method,
      'reference': reference,
      'idempotencyKey': key,
      if (proof != null) 'proof': proof,
    });
    return (
      wallet: WalletInfo.fromJson(r['wallet'] as Map<String, dynamic>),
      message: (r['message'] ?? 'Top-up submitted.') as String,
      autoApproved: r['autoApproved'] == true,
    );
  }
}
