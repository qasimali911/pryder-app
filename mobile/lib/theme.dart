import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// How the app picks its theme. [auto] follows the phone's local time:
/// light from 06:00 to 18:59, dark the rest of the night.
enum PryderThemeMode {
  auto,
  light,
  dark;

  String get label => switch (this) {
        PryderThemeMode.auto => 'Auto',
        PryderThemeMode.light => 'Light',
        PryderThemeMode.dark => 'Dark',
      };

  static PryderThemeMode fromStorage(String? value) =>
      PryderThemeMode.values.firstWhere((m) => m.name == value, orElse: () => PryderThemeMode.auto);
}

/// Holds the theme choice, persists it, and re-checks the clock every minute
/// so an open app flips itself at 06:00 / 19:00 without a restart.
class ThemeController extends ChangeNotifier {
  static const _storageKey = 'theme_mode';

  PryderThemeMode mode = PryderThemeMode.auto;
  Brightness _resolved = autoBrightnessFor(DateTime.now());
  Timer? _timer;

  /// Daytime window for [PryderThemeMode.auto], local time.
  static const int dayStartHour = 6;
  static const int nightStartHour = 19;

  static Brightness autoBrightnessFor(DateTime time) =>
      (time.hour >= dayStartHour && time.hour < nightStartHour) ? Brightness.light : Brightness.dark;

  Brightness get resolvedBrightness => _resolved;
  bool get isDark => _resolved == Brightness.dark;

  Future<void> restore() async {
    final prefs = await SharedPreferences.getInstance();
    mode = PryderThemeMode.fromStorage(prefs.getString(_storageKey));
    _refresh(notify: true);
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(minutes: 1), (_) => _refresh());
  }

  Future<void> setMode(PryderThemeMode next) async {
    if (next == mode) return;
    mode = next;
    _refresh(notify: true);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_storageKey, next.name);
  }

  void _refresh({bool notify = false}) {
    final next = switch (mode) {
      PryderThemeMode.auto => autoBrightnessFor(DateTime.now()),
      PryderThemeMode.light => Brightness.light,
      PryderThemeMode.dark => Brightness.dark,
    };
    if (next != _resolved || notify) {
      _resolved = next;
      notifyListeners();
    }
  }
}

final themeController = ThemeController();

/// Auto / Light / Dark picker, shown on the profile and login screens.
class ThemeModeSelector extends StatelessWidget {
  const ThemeModeSelector({super.key});

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: themeController,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SegmentedButton<PryderThemeMode>(
            segments: const [
              ButtonSegment(value: PryderThemeMode.auto, icon: Icon(Icons.brightness_auto_outlined), label: Text('Auto')),
              ButtonSegment(value: PryderThemeMode.light, icon: Icon(Icons.light_mode_outlined), label: Text('Light')),
              ButtonSegment(value: PryderThemeMode.dark, icon: Icon(Icons.dark_mode_outlined), label: Text('Dark')),
            ],
            selected: {themeController.mode},
            onSelectionChanged: (selected) => themeController.setMode(selected.first),
          ),
          const SizedBox(height: 6),
          Text(
            themeController.mode == PryderThemeMode.auto
                ? 'Auto: light 6am–7pm, dark at night.'
                : 'Theme stays ${themeController.mode.label.toLowerCase()} until you change it.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
      ),
    );
  }
}

class _Palette {
  final Brightness brightness;
  final Color brand;
  final Color onBrand;
  final Color highlight;
  final Color background;
  final Color surface;
  final Color surfaceLow;
  final Color surfaceContainer;
  final Color surfaceHigh;
  final Color surfaceHighest;
  final Color ink;
  final Color body;
  final Color muted;
  final Color border;
  final Color divider;
  final Color primaryContainer;
  final Color onPrimaryContainer;
  final Color secondaryContainer;
  final Color onSecondaryContainer;
  final Color error;
  final Color errorContainer;
  final Color onErrorContainer;
  final Color disabledBackground;
  final Color disabledForeground;

  const _Palette({
    required this.brightness,
    required this.brand,
    required this.onBrand,
    required this.highlight,
    required this.background,
    required this.surface,
    required this.surfaceLow,
    required this.surfaceContainer,
    required this.surfaceHigh,
    required this.surfaceHighest,
    required this.ink,
    required this.body,
    required this.muted,
    required this.border,
    required this.divider,
    required this.primaryContainer,
    required this.onPrimaryContainer,
    required this.secondaryContainer,
    required this.onSecondaryContainer,
    required this.error,
    required this.errorContainer,
    required this.onErrorContainer,
    required this.disabledBackground,
    required this.disabledForeground,
  });
}

/// Day: white / very light mint, teal-green primary, warm yellow highlights,
/// dark navy text — friendly for women and men, readable in bright sunlight.
const _lightPalette = _Palette(
  brightness: Brightness.light,
  brand: Color(0xFF0E7C66),
  onBrand: Colors.white,
  highlight: Color(0xFFF5B301),
  background: Color(0xFFF2FAF6),
  surface: Color(0xFFFFFFFF),
  surfaceLow: Color(0xFFEFF8F3),
  surfaceContainer: Color(0xFFE3F2EA),
  surfaceHigh: Color(0xFFD7EBDF),
  surfaceHighest: Color(0xFFC9E2D5),
  ink: Color(0xFF102A43),
  body: Color(0xFF243B53),
  muted: Color(0xFF486581),
  border: Color(0xFFA9C6B8),
  divider: Color(0xFFD9E8E0),
  primaryContainer: Color(0xFFCDEEDF),
  onPrimaryContainer: Color(0xFF06473A),
  secondaryContainer: Color(0xFFFFEDB3),
  onSecondaryContainer: Color(0xFF5C4300),
  error: Color(0xFFB42318),
  errorContainer: Color(0xFFFDECEA),
  onErrorContainer: Color(0xFF7A271A),
  disabledBackground: Color(0xFFD9E8E0),
  disabledForeground: Color(0xFF627D98),
);

/// Night: dark navy surfaces, mint primary, warm yellow highlights, near-white text.
const _darkPalette = _Palette(
  brightness: Brightness.dark,
  brand: Color(0xFF31D6A0),
  onBrand: Color(0xFF062218),
  highlight: Color(0xFFF5B301),
  background: Color(0xFF080F1B),
  surface: Color(0xFF111C2C),
  surfaceLow: Color(0xFF0D1624),
  surfaceContainer: Color(0xFF16243A),
  surfaceHigh: Color(0xFF18263A),
  surfaceHighest: Color(0xFF22354F),
  ink: Color(0xFFF3F7FC),
  body: Color(0xFFE0E8F1),
  muted: Color(0xFF9BAEC4),
  border: Color(0xFF30445D),
  divider: Color(0xFF26364B),
  primaryContainer: Color(0xFF0B3D2E),
  onPrimaryContainer: Color(0xFF8DE5C4),
  secondaryContainer: Color(0xFF4A3800),
  onSecondaryContainer: Color(0xFFFFEDB3),
  error: Color(0xFFFF6B78),
  errorContainer: Color(0xFF4A171C),
  onErrorContainer: Color(0xFFFFDAD6),
  disabledBackground: Color(0xFF314355),
  disabledForeground: Color(0xFF9BAEC4),
);

ThemeData pryderLightTheme() => _buildTheme(_lightPalette);
ThemeData pryderDarkTheme() => _buildTheme(_darkPalette);

ThemeData _buildTheme(_Palette p) {
  final scheme = ColorScheme.fromSeed(
    seedColor: p.brand,
    brightness: p.brightness,
    surface: p.surface,
  ).copyWith(
    primary: p.brand,
    onPrimary: p.onBrand,
    primaryContainer: p.primaryContainer,
    onPrimaryContainer: p.onPrimaryContainer,
    secondary: p.highlight,
    onSecondary: const Color(0xFF102A43),
    secondaryContainer: p.secondaryContainer,
    onSecondaryContainer: p.onSecondaryContainer,
    surface: p.surface,
    onSurface: p.ink,
    onSurfaceVariant: p.muted,
    surfaceContainerLowest: p.brightness == Brightness.light ? Colors.white : p.background,
    surfaceContainerLow: p.surfaceLow,
    surfaceContainer: p.surfaceContainer,
    surfaceContainerHigh: p.surfaceHigh,
    surfaceContainerHighest: p.surfaceHighest,
    outline: p.border,
    outlineVariant: p.divider,
    error: p.error,
    onError: p.brightness == Brightness.light ? Colors.white : const Color(0xFF2A060B),
    errorContainer: p.errorContainer,
    onErrorContainer: p.onErrorContainer,
    inverseSurface: p.ink,
    onInverseSurface: p.background,
    inversePrimary: p.brightness == Brightness.light ? const Color(0xFF7BD8BE) : const Color(0xFF0E7C66),
    shadow: const Color(0xFF102A43),
  );

  return ThemeData(
    useMaterial3: true,
    brightness: p.brightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: p.background,
    canvasColor: p.surface,
    cardColor: p.surface,
    appBarTheme: AppBarTheme(
      backgroundColor: p.surface,
      foregroundColor: p.ink,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      systemOverlayStyle: SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness: p.brightness == Brightness.light ? Brightness.dark : Brightness.light,
        statusBarBrightness: p.brightness,
      ),
      titleTextStyle: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: p.ink, letterSpacing: -.3),
      iconTheme: IconThemeData(color: p.brand),
    ),
    dividerTheme: DividerThemeData(color: p.divider, thickness: 1, space: 20),
    iconTheme: IconThemeData(color: p.body),
    listTileTheme: ListTileThemeData(iconColor: p.brand, textColor: p.ink),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: p.surface,
      labelStyle: TextStyle(color: p.body),
      hintStyle: TextStyle(color: p.muted),
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.border)),
      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.border)),
      focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.brand, width: 1.8)),
      errorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.error)),
      focusedErrorBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide(color: p.error, width: 1.8)),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 15),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: p.brand,
        foregroundColor: p.onBrand,
        disabledBackgroundColor: p.disabledBackground,
        disabledForegroundColor: p.disabledForeground,
        textStyle: const TextStyle(fontWeight: FontWeight.w800, letterSpacing: .1),
        padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 15),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        backgroundColor: p.surface,
        foregroundColor: p.brand,
        side: BorderSide(color: p.brand, width: 1.4),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 13),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(foregroundColor: p.brand, textStyle: const TextStyle(fontWeight: FontWeight.w700)),
    ),
    floatingActionButtonTheme: FloatingActionButtonThemeData(
      backgroundColor: p.highlight,
      foregroundColor: const Color(0xFF102A43),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: p.surface,
      selectedColor: p.secondaryContainer,
      labelStyle: TextStyle(color: p.ink, fontWeight: FontWeight.w600),
      side: BorderSide(color: p.border),
    ),
    switchTheme: SwitchThemeData(
      thumbColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? p.onBrand : p.muted),
      trackColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? p.brand : p.divider),
      trackOutlineColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? p.brand : p.border),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: p.brand, linearTrackColor: p.surfaceContainer),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: p.ink,
      contentTextStyle: TextStyle(color: p.background),
      actionTextColor: p.highlight,
    ),
    textTheme: TextTheme(
      displaySmall: TextStyle(fontSize: 36, fontWeight: FontWeight.w800, letterSpacing: -.6, color: p.ink),
      headlineSmall: TextStyle(fontSize: 25, fontWeight: FontWeight.w800, letterSpacing: -.6, color: p.ink),
      titleLarge: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: p.ink),
      titleMedium: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: p.ink),
      bodyLarge: TextStyle(fontSize: 15, color: p.body),
      bodyMedium: TextStyle(fontSize: 13, color: p.body),
      bodySmall: TextStyle(fontSize: 12, color: p.muted),
      labelLarge: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: p.ink),
    ),
  );
}
