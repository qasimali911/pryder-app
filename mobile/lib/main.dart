import 'dart:async';

import 'package:flutter/material.dart';

import 'screens/driver_home.dart';
import 'screens/rider_home.dart';
import 'screens/welcome_screen.dart';
import 'state.dart';

const _brand = Color(0xFF31D6A0);
const _background = Color(0xFF080F1B);
const _surface = Color(0xFF111C2C);
const _surfaceHigh = Color(0xFF18263A);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const RideApp());
  appState.restore();
}

class RideApp extends StatelessWidget {
  const RideApp({super.key});

  @override
  Widget build(BuildContext context) {
    final scheme = ColorScheme.fromSeed(
      seedColor: _brand,
      brightness: Brightness.dark,
      surface: _surface,
    ).copyWith(
      primary: _brand,
      onPrimary: const Color(0xFF062218),
      secondary: const Color(0xFF75B8FF),
      surface: _surface,
      error: const Color(0xFFFF6B78),
    );

    return MaterialApp(
      title: 'PRYDER',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        brightness: Brightness.dark,
        colorScheme: scheme,
        scaffoldBackgroundColor: _background,
        canvasColor: _surface,
        cardColor: _surface,
        appBarTheme: const AppBarTheme(
          backgroundColor: _background,
          foregroundColor: Color(0xFFF3F7FC),
          elevation: 0,
          centerTitle: false,
          titleTextStyle: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: Color(0xFFF3F7FC), letterSpacing: -.3),
          iconTheme: IconThemeData(color: Color(0xFFD8E2EF)),
        ),
        dividerTheme: const DividerThemeData(color: Color(0xFF26364B), thickness: 1, space: 20),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: _surfaceHigh,
          labelStyle: const TextStyle(color: Color(0xFF9BAEC4)),
          hintStyle: const TextStyle(color: Color(0xFF72849A)),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: Color(0xFF30445D))),
          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: Color(0xFF30445D))),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: _brand, width: 1.5)),
          contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: _brand,
            foregroundColor: const Color(0xFF062218),
            disabledBackgroundColor: const Color(0xFF314355),
            disabledForegroundColor: const Color(0xFF9BAEC4),
            textStyle: const TextStyle(fontWeight: FontWeight.w800, letterSpacing: .1),
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 15),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            foregroundColor: const Color(0xFFE7EEF7),
            side: const BorderSide(color: Color(0xFF3B5069)),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
        textTheme: const TextTheme(
          headlineSmall: TextStyle(fontSize: 25, fontWeight: FontWeight.w800, letterSpacing: -.6, color: Color(0xFFF3F7FC)),
          titleLarge: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: Color(0xFFF3F7FC)),
          titleMedium: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: Color(0xFFEAF1F8)),
          bodyLarge: TextStyle(fontSize: 15, color: Color(0xFFE0E8F1)),
          bodyMedium: TextStyle(fontSize: 13, color: Color(0xFFB3C1D1)),
        ),
      ),
      // The root listens to the session: logged out -> welcome, rider -> rider UI, driver -> driver UI.
      home: const _StartupGate(),
    );
  }
}


/// Shows the branded animated intro on every cold launch, then restores the
/// user's normal session destination (rider, driver, or logged-out welcome).
class _StartupGate extends StatefulWidget {
  const _StartupGate();

  @override
  State<_StartupGate> createState() => _StartupGateState();
}

class _StartupGateState extends State<_StartupGate> {
  Timer? _splashTimer;
  bool _splashFinished = false;

  @override
  void initState() {
    super.initState();
    _splashTimer = Timer(const Duration(milliseconds: 3400), () {
      if (mounted) setState(() => _splashFinished = true);
    });
  }

  @override
  void dispose() {
    _splashTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_splashFinished) {
      return const Scaffold(
        backgroundColor: Colors.black,
        body: SizedBox.expand(
          child: Center(
            child: Image(
              image: AssetImage('assets/pryder_splash.gif'),
              fit: BoxFit.contain,
              gaplessPlayback: true,
            ),
          ),
        ),
      );
    }

    return ListenableBuilder(
      listenable: appState,
      builder: (context, _) {
        if (appState.loading) {
          return const Scaffold(
            backgroundColor: _background,
            body: Center(child: CircularProgressIndicator()),
          );
        }
        final user = appState.user;
        if (user == null) return const WelcomeScreen();
        return user.isDriver ? const DriverHome() : const RiderHome();
      },
    );
  }
}
