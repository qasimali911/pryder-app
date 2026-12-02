// Picks the real voice-call screen on Android/iOS/desktop (dart:ffi available)
// and a harmless placeholder on web, where daily_flutter cannot compile.
export 'ride_call_screen_stub.dart'
    if (dart.library.ffi) 'ride_call_screen_native.dart';
