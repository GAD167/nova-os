package com.nova.os

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import java.security.SecureRandom
import android.util.Base64

/**
 * Starter entry Activity for NOVA OS Android Companion.
 * Manages loopback pairing token generation (never logged) and links to official OS permission screens.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var bridge: NovaBridgeServer

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("nova_companion", MODE_PRIVATE)
        val pairingToken = prefs.getString("pairing_token", null) ?: generateToken().also {
            prefs.edit().putString("pairing_token", it).apply()
        }

        bridge = NovaBridgeServer(this, pairingToken)
        bridge.start()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 84, 48, 48)
            setBackgroundColor(0xFF03060C.toInt())
        }

        root.addView(TextView(this).apply {
            text = "NOVA OS Companion"
            textSize = 22f
            setTextColor(0xFF48E8FF.toInt())
        })
        root.addView(TextView(this).apply {
            text = "Loopback bridge active on 127.0.0.1:8766 (X-Pairing-Token required)."
            textSize = 14f
            setTextColor(0xFFEEF6FF.toInt())
            setPadding(0, 16, 0, 24)
        })
        root.addView(Button(this).apply {
            text = "Enable Notification Reply Access (Official RemoteInput)"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
            }
        })
        root.addView(Button(this).apply {
            text = "Start Clap-to-Wake Foreground Service"
            setOnClickListener {
                startForegroundService(Intent(this@MainActivity, ClapForegroundService::class.java))
            }
        })
        setContentView(root)
    }

    override fun onDestroy() {
        bridge.stop()
        super.onDestroy()
    }

    private fun generateToken(): String {
        val bytes = ByteArray(24)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }
}
