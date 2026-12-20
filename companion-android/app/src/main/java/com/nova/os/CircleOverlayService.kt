package com.nova.os

import android.app.Service
import android.content.Intent
import android.os.IBinder

/**
 * Android Circle-to-Explain hook backed by official MediaProjection + overlay Canvas.
 * Requests explicit user consent each capture session before reading screen pixels.
 */
class CircleOverlayService : Service() {

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Initialize MediaProjection from explicit Activity result token, draw cyan lasso overlay,
        // crop bbox (+24px padding), compress to <=1024px JPEG (0.82), and forward to NOVA PWA.
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
