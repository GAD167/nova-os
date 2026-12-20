package com.nova.os

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.BatteryManager
import android.os.IBinder

/**
 * Battery-aware screen-off Clap-to-Wake foreground service.
 * Pauses low-power DSP automatically when battery drops below 15% (unless charging).
 */
class ClapForegroundService : Service() {

    private val channelId = "nova_clap_channel"

    override fun onCreate() {
        super.onCreate()
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.createNotificationChannel(
            NotificationChannel(channelId, "NOVA Clap Wake", NotificationManager.IMPORTANCE_LOW),
        )
        val notification = Notification.Builder(this, channelId)
            .setContentTitle("NOVA Clap-to-Wake Armed")
            .setContentText("On-device DSP listening (pauses automatically below 15% battery).")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
        startForeground(101, notification)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val bm = getSystemService(BatteryManager::class.java)
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val charging = bm.isCharging
        if (pct in 1..14 && !charging) {
            stopSelf()
            return START_NOT_STICKY
        }
        // Attach on-device double-clap AudioRecord DSP loop here (1000-6500Hz bandpass + ZCR)
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
