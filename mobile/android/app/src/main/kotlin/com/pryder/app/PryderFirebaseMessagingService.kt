package com.pryder.app

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugins.firebase.messaging.FlutterFirebaseMessagingService

/**
 * Extends FlutterFire's service so token updates and plugin integration are preserved.
 * Only background new_request data messages are eligible to show the floating ride card.
 */
class PryderFirebaseMessagingService : FlutterFirebaseMessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val data = remoteMessage.data
        if (data["type"] != "new_request") return
        if (isAppInForeground()) return

        val rideId = data["rideId"].orEmpty()
        if (rideId.isBlank()) {
            Log.w("PRYDER-FCM", "new_request push arrived without rideId")
            return
        }
        val title = data["title"] ?: remoteMessage.notification?.title ?: "NEW PRYDER RIDE"
        val body = data["body"] ?: remoteMessage.notification?.body ?: "A nearby rider is requesting a trip."
        FloatingRideOverlayService.show(applicationContext, rideId, title, body)
    }

    private fun isAppInForeground(): Boolean {
        val manager = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val processes = manager.runningAppProcesses ?: return false
        return processes.any { process ->
            process.processName == packageName &&
                process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }
    }
}
