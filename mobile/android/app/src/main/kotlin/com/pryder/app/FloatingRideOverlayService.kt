package com.pryder.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.provider.Settings
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat

/** Temporary PRYDER ride card shown above other apps with the driver's overlay permission. */
class FloatingRideOverlayService : Service() {
    private var windowManager: WindowManager? = null
    private var overlay: android.view.View? = null
    private var rideId: String = ""
    private var rideAlertPlayer: MediaPlayer? = null
    private var rideAlertPlays = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        rideId = intent?.getStringExtra(EXTRA_RIDE_ID).orEmpty()
        if (rideId.isBlank() || !Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(NOTIFICATION_ID, buildOngoingNotification())
        showOverlay(
            intent?.getStringExtra(EXTRA_TITLE) ?: "NEW PRYDER RIDE",
            intent?.getStringExtra(EXTRA_BODY) ?: "A nearby rider is requesting a trip."
        )
        playRideAlert()
        return START_NOT_STICKY
    }

    private fun buildOngoingNotification(): android.app.Notification {
        val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, "PRYDER Floating Ride", NotificationManager.IMPORTANCE_LOW))
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("PRYDER ride request")
            .setContentText("A ride request is displayed on your screen.")
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build()
    }

    private fun showOverlay(title: String, body: String) {
        removeOverlay()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(16), dp(18), dp(16))
            background = rounded(Color.rgb(16, 28, 56), dp(18))
            elevation = dp(12).toFloat()
        }
        val header = TextView(this).apply {
            text = title
            setTextColor(Color.WHITE)
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
        }
        val details = TextView(this).apply {
            text = body
            setTextColor(Color.rgb(230, 237, 247))
            textSize = 14f
            setPadding(0, dp(10), 0, dp(14))
        }
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        val reject = Button(this).apply {
            text = "REJECT"
            setTextColor(Color.WHITE)
            background = rounded(Color.rgb(180, 54, 75), dp(12))
            setOnClickListener { sendAction(ACTION_REJECT) }
        }
        val accept = Button(this).apply {
            text = "OPEN & ACCEPT"
            setTextColor(Color.WHITE)
            background = rounded(Color.rgb(225, 65, 145), dp(12))
            setOnClickListener { sendAction(ACTION_ACCEPT) }
        }
        actions.addView(reject, LinearLayout.LayoutParams(0, dp(48), 1f).apply { marginEnd = dp(8) })
        actions.addView(accept, LinearLayout.LayoutParams(0, dp(48), 1f))
        card.addView(header)
        card.addView(details)
        card.addView(actions)

        val windowType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        else
            WindowManager.LayoutParams.TYPE_PHONE
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            windowType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            x = dp(10)
            y = dp(70)
        }
        overlay = card
        try { windowManager?.addView(card, params) } catch (_: Exception) { stopSelf() }
    }

    /** Play the bundled PRYDER alert three times while the incoming ride card is visible. */
    private fun playRideAlert() {
        stopRideAlert()
        rideAlertPlays = 0
        try {
            val attributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val player = MediaPlayer.create(this, R.raw.pryder_ride_alert) ?: return
            rideAlertPlayer = player
            player.setAudioAttributes(attributes)
            player.isLooping = false
            player.setOnCompletionListener { completed ->
                rideAlertPlays++
                if (rideAlertPlays < 3 && overlay != null) {
                    try {
                        completed.seekTo(0)
                        completed.start()
                    } catch (_: Exception) {
                        stopRideAlert()
                    }
                } else {
                    stopRideAlert()
                }
            }
            player.start()
        } catch (_: Exception) {
            stopRideAlert()
        }
    }

    private fun stopRideAlert() {
        rideAlertPlayer?.let { player ->
            try { player.setOnCompletionListener(null); player.stop() } catch (_: Exception) {}
            try { player.release() } catch (_: Exception) {}
        }
        rideAlertPlayer = null
    }

    private fun sendAction(action: String) {
        stopRideAlert()
        val launch = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(EXTRA_RIDE_ACTION, action)
            putExtra(EXTRA_RIDE_ID, rideId)
        }
        startActivity(launch)
        stopSelf()
    }

    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius.toFloat()
    }
    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun removeOverlay() {
        overlay?.let { try { windowManager?.removeView(it) } catch (_: Exception) {} }
        overlay = null
    }

    override fun onDestroy() {
        stopRideAlert()
        removeOverlay()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
        else @Suppress("DEPRECATION") stopForeground(true)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_RIDE_ID = "pryder_ride_id"
        const val EXTRA_TITLE = "pryder_ride_title"
        const val EXTRA_BODY = "pryder_ride_body"
        const val EXTRA_RIDE_ACTION = "pryder_ride_action"
        const val ACTION_ACCEPT = "accept"
        const val ACTION_REJECT = "reject"
        private const val CHANNEL_ID = "pryder_floating_ride_service"
        private const val NOTIFICATION_ID = 8701

        fun show(context: android.content.Context, rideId: String, title: String, body: String) {
            if (rideId.isBlank()) return
            if (!Settings.canDrawOverlays(context)) {
                postFallbackNotification(context, rideId, title, body)
                return
            }
            val intent = Intent(context, FloatingRideOverlayService::class.java).apply {
                putExtra(EXTRA_RIDE_ID, rideId)
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_BODY, body)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
                else context.startService(intent)
            } catch (_: Exception) {
                postFallbackNotification(context, rideId, title, body)
            }
        }

        private fun postFallbackNotification(context: android.content.Context, rideId: String, title: String, body: String) {
            val manager = context.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            val channelId = "pryder_ride_alerts_v3"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(channelId) == null) {
                manager.createNotificationChannel(NotificationChannel(channelId, "PRYDER Ride Alerts", NotificationManager.IMPORTANCE_HIGH))
            }
            val open = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_RIDE_ID, rideId)
            }
            val pending = PendingIntent.getActivity(context, rideId.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val notification = NotificationCompat.Builder(context, channelId)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            manager.notify(rideId.hashCode(), notification)
        }
    }
}
