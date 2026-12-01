import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'models.dart';
import 'push.dart';
import 'realtime.dart';

/// Holds the logged-in session. The root of the app listens to this and
/// shows the rider or driver interface depending on the user's role.
class AppState extends ChangeNotifier {
  AppUser? user;
  bool loading = true;
  List<Place> places = const [];

  static const _tokenKey = 'auth_token';

  /// Restores a saved session on app start.
  Future<void> restore() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_tokenKey);
    if (saved != null) {
      Api.token = saved;
      try {
        user = await Api.me();
        _startLiveUpdates();
      } on ApiException catch (e) {
        // Only forget the session when the server says it is invalid, not when offline.
        if (e.isUnauthorized) {
          Api.token = null;
          await prefs.remove(_tokenKey);
        }
      }
    }
    loading = false;
    notifyListeners();
  }

  Future<void> signIn(String token, AppUser u) async {
    Api.token = token;
    user = u;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_tokenKey, token);
    _startLiveUpdates();
    notifyListeners();
  }

  /// Opens the live connection and (if Firebase is set up) registers this phone for push.
  void _startLiveUpdates() {
    Realtime.instance.start();
    PushService.init(); // never throws, does nothing until Firebase is configured
  }

  Future<void> signOut() async {
    // Unregister the phone while the login token is still valid, then close the connection.
    await PushService.unregister();
    Realtime.instance.stop();
    Api.token = null;
    user = null;
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_tokenKey);
    notifyListeners();
  }

  void updateUser(AppUser u) {
    user = u;
    notifyListeners();
  }

  Future<List<Place>> loadPlaces() async {
    if (places.isEmpty) places = await Api.places();
    return places;
  }
}

final appState = AppState();
