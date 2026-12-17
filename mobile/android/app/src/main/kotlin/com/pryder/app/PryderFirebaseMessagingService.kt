package com.pryder.app

import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import io.flutter.plugins.firebase.messaging.FlutterFirebaseMessagingService

/**
 * Extends FlutterFire's service so token updates and the plugin's FCM integration remain intact.
 * The overlay is attempted only for high-priority data messages explicitly marked new_request.
 */
class PryderFirebaseMessagingService : FlutterFirebaseMessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val data = remoteMessage.data
        if (data["type"] != "new_request") return

        val rideId = data["rideId"].orEmpty()
        if (rideId.isBlank()) {
            Log.w("PRYDER-FCM", "new_request push arrived without rideId")
            return
        }

        val title = data["title"] ?: remoteMessage.notification?.title ?: "NEW PRYDER RIDE"
        val body = data["body"] ?: remoteMessage.notification?.body ?: "A nearby rider is requesting a trip."
        FloatingRideOverlayService.show(applicationContext, rideId, title, body)
    }
}
