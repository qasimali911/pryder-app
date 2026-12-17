package com.pryder.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var floatingChannel: MethodChannel? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "pryder/keep_alive").setMethodCallHandler { call, result ->
            when (call.method) {
                "isIgnoringBatteryOptimizations" -> {
                    val pm = getSystemService(POWER_SERVICE) as PowerManager
                    result.success(Build.VERSION.SDK_INT < Build.VERSION_CODES.M || pm.isIgnoringBatteryOptimizations(packageName))
                }
                "requestIgnoreBatteryOptimizations" -> {
                    try {
                        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                        result.success(true)
                    } catch (e: Exception) { result.success(false) }
                }
                "openAppSettings" -> {
                    try {
                        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                        result.success(true)
                    } catch (e: Exception) { result.success(false) }
                }
                "canDrawOverlays" -> result.success(Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(this))
                "requestOverlayPermission" -> {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
                            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
                        }
                        result.success(true)
                    } catch (e: Exception) { result.success(false) }
                }
                "takeInitialOverlayAction" -> {
                    val action = intent?.getStringExtra(FloatingRideOverlayService.EXTRA_RIDE_ACTION)
                    val rideId = intent?.getStringExtra(FloatingRideOverlayService.EXTRA_RIDE_ID)
                    intent?.removeExtra(FloatingRideOverlayService.EXTRA_RIDE_ACTION)
                    intent?.removeExtra(FloatingRideOverlayService.EXTRA_RIDE_ID)
                    result.success(if (action != null && rideId != null) mapOf("action" to action, "rideId" to rideId) else null)
                }
                else -> result.notImplemented()
            }
        }
        floatingChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "pryder/floating_ride")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val action = intent.getStringExtra(FloatingRideOverlayService.EXTRA_RIDE_ACTION) ?: return
        val rideId = intent.getStringExtra(FloatingRideOverlayService.EXTRA_RIDE_ID) ?: return
        floatingChannel?.invokeMethod("onOverlayRideAction", mapOf("action" to action, "rideId" to rideId))
    }
}
