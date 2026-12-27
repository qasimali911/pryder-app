import 'package:flutter/material.dart';

import 'screens/driver_home.dart';
import 'screens/rider_home.dart';
import 'screens/auth_screens.dart';
import 'state.dart';
import 'theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const RideApp());
  themeController.restore();
  appState.restore();
}

class RideApp extends StatelessWidget {
  const RideApp({super.key});

  @override
  Widget build(BuildContext context) {
    // Auto follows the phone's local time (light 06:00–18:59, dark at night);
    // the user can override to always Light or always Dark in Profile.
    return ListenableBuilder(
      listenable: themeController,
      builder: (context, _) => MaterialApp(
        title: 'PRYDER',
        debugShowCheckedModeBanner: false,
        theme: pryderLightTheme(),
        darkTheme: pryderDarkTheme(),
        themeMode: themeController.isDark ? ThemeMode.dark : ThemeMode.light,
        // The root listens to the session: logged out -> welcome, rider -> rider UI, driver -> driver UI.
        home: const _StartupGate(),
      ),
    );
  }
}

/// Restores an existing session, or opens the login screen for signed-out users.
/// No animated GIF or timed splash screen is shown.
class _StartupGate extends StatelessWidget {
  const _StartupGate();

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: appState,
      builder: (context, _) {
        if (appState.loading) {
          return const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          );
        }
        final user = appState.user;
        if (user == null) return const LoginScreen();
        return user.isDriver ? const DriverHome() : const RiderHome();
      },
    );
  }
}
