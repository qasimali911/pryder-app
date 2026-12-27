import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'screens/driver_home.dart';
import 'screens/rider_home.dart';
import 'screens/auth_screens.dart';
import 'state.dart';

// Pryder light theme: friendly for women and men riders/drivers, readable in
// bright sunlight. White / very light mint surfaces, teal-green primary,
// warm yellow highlights, dark navy text.
const _brand = Color(0xFF0E7C66); // teal-green primary
const _highlight = Color(0xFFF5B301); // warm yellow highlights
const _background = Color(0xFFF2FAF6); // very light mint
const _surface = Color(0xFFFFFFFF); // white cards/sheets
const _ink = Color(0xFF102A43); // dark navy headings
const _body = Color(0xFF243B53); // navy-slate body text
const _muted = Color(0xFF486581); // secondary text (sunlight-readable)
const _border = Color(0xFFA9C6B8); // input / outline border
const _divider = Color(0xFFD9E8E0);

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
      brightness: Brightness.light,
      surface: _surface,
    ).copyWith(
      primary: _brand,
      onPrimary: Colors.white,
      primaryContainer: const Color(0xFFCDEEDF),
      onPrimaryContainer: const Color(0xFF06473A),
      secondary: _highlight,
      onSecondary: _ink,
      secondaryContainer: const Color(0xFFFFEDB3),
      onSecondaryContainer: const Color(0xFF5C4300),
      surface: _surface,
      onSurface: _ink,
      onSurfaceVariant: _muted,
      surfaceContainerLowest: Colors.white,
      surfaceContainerLow: const Color(0xFFEFF8F3),
      surfaceContainer: const Color(0xFFE3F2EA),
      surfaceContainerHigh: const Color(0xFFD7EBDF),
      surfaceContainerHighest: const Color(0xFFC9E2D5),
      outline: const Color(0xFF7A9B8E),
      outlineVariant: const Color(0xFFC7DDD3),
      error: const Color(0xFFB42318),
      onError: Colors.white,
      errorContainer: const Color(0xFFFDECEA),
      onErrorContainer: const Color(0xFF7A271A),
      inverseSurface: _ink,
      onInverseSurface: Colors.white,
      inversePrimary: const Color(0xFF7BD8BE),
      shadow: const Color(0xFF102A43),
    );

    return MaterialApp(
      title: 'PRYDER',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        brightness: Brightness.light,
        colorScheme: scheme,
        scaffoldBackgroundColor: _background,
        canvasColor: _surface,
        cardColor: _surface,
        appBarTheme: const AppBarTheme(
          backgroundColor: _surface,
          foregroundColor: _ink,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          scrolledUnderElevation: 0,
          centerTitle: false,
          systemOverlayStyle: SystemUiOverlayStyle(
            statusBarColor: Colors.transparent,
            statusBarIconBrightness: Brightness.dark,
            statusBarBrightness: Brightness.light,
          ),
          titleTextStyle: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: _ink, letterSpacing: -.3),
          iconTheme: IconThemeData(color: _brand),
        ),
        dividerTheme: const DividerThemeData(color: _divider, thickness: 1, space: 20),
        iconTheme: const IconThemeData(color: _body),
        listTileTheme: const ListTileThemeData(iconColor: _brand, textColor: _ink),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: _surface,
          labelStyle: const TextStyle(color: Color(0xFF334E68)),
          hintStyle: const TextStyle(color: Color(0xFF627D98)),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: _border)),
          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: _border)),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: _brand, width: 1.8)),
          errorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: Color(0xFFB42318))),
          focusedErrorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: Color(0xFFB42318), width: 1.8)),
          contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: _brand,
            foregroundColor: Colors.white,
            disabledBackgroundColor: const Color(0xFFD9E8E0),
            disabledForegroundColor: const Color(0xFF627D98),
            textStyle: const TextStyle(fontWeight: FontWeight.w800, letterSpacing: .1),
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 15),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            backgroundColor: _surface,
            foregroundColor: _brand,
            side: const BorderSide(color: _brand, width: 1.4),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
        textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(foregroundColor: _brand, textStyle: const TextStyle(fontWeight: FontWeight.w700)),
        ),
        floatingActionButtonTheme: const FloatingActionButtonThemeData(
          backgroundColor: _highlight,
          foregroundColor: _ink,
        ),
        chipTheme: const ChipThemeData(
          backgroundColor: _surface,
          selectedColor: Color(0xFFFFEDB3),
          labelStyle: TextStyle(color: _ink, fontWeight: FontWeight.w600),
          side: BorderSide(color: _border),
        ),
        switchTheme: SwitchThemeData(
          thumbColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? Colors.white : const Color(0xFF627D98)),
          trackColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? _brand : const Color(0xFFD9E8E0)),
          trackOutlineColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? _brand : _border),
        ),
        progressIndicatorTheme: const ProgressIndicatorThemeData(color: _brand, linearTrackColor: Color(0xFFE3F2EA)),
        snackBarTheme: const SnackBarThemeData(
          backgroundColor: _ink,
          contentTextStyle: TextStyle(color: Colors.white),
          actionTextColor: _highlight,
        ),
        textTheme: const TextTheme(
          displaySmall: TextStyle(fontSize: 36, fontWeight: FontWeight.w800, letterSpacing: -.6, color: _ink),
          headlineSmall: TextStyle(fontSize: 25, fontWeight: FontWeight.w800, letterSpacing: -.6, color: _ink),
          titleLarge: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: _ink),
          titleMedium: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: _ink),
          bodyLarge: TextStyle(fontSize: 15, color: _body),
          bodyMedium: TextStyle(fontSize: 13, color: _body),
          bodySmall: TextStyle(fontSize: 12, color: _muted),
          labelLarge: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: _ink),
        ),
      ),
      // The root listens to the session: logged out -> welcome, rider -> rider UI, driver -> driver UI.
      home: const _StartupGate(),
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
            backgroundColor: _background,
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
