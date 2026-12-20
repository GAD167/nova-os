package com.nova.os

import android.content.Context
import android.content.Intent
import android.provider.AlarmClock
import android.provider.CalendarContract
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintWriter
import java.net.InetAddress
import java.net.ServerSocket

/**
 * Minimal loopback-only HTTP bridge bound to 127.0.0.1:8766.
 * Enforces X-Pairing-Token on every request and exposes strictly allowlisted native intents:
 *  - Alarms / Timers (AlarmClock)
 *  - Calendar Event insert handoff (CalendarContract)
 *  - Allowlisted App Launcher (PackageManager)
 */
class NovaBridgeServer(
    private val context: Context,
    private val pairingToken: String,
    private val port: Int = 8766,
) {
    private val allowedPackages = setOf(
        "com.whatsapp",
        "com.google.android.youtube",
        "com.spotify.music",
        "com.android.chrome",
    )

    private var serverSocket: ServerSocket? = null
    private var job: Job? = null

    fun start() {
        if (job != null) return
        job = CoroutineScope(Dispatchers.IO).launch {
            serverSocket = ServerSocket(port, 8, InetAddress.getByName("127.0.0.1"))
            while (!serverSocket!!.isClosed) {
                val client = try {
                    serverSocket!!.accept()
                } catch (_: Exception) {
                    break
                }
                try {
                    val reader = BufferedReader(InputStreamReader(client.getInputStream()))
                    val requestLine = reader.readLine() ?: continue
                    var tokenHeader = ""
                    while (true) {
                        val line = reader.readLine() ?: break
                        if (line.isBlank()) break
                        if (line.startsWith("X-Pairing-Token:", ignoreCase = true)) {
                            tokenHeader = line.substringAfter(":").trim()
                        }
                    }

                    val writer = PrintWriter(client.getOutputStream(), true)
                    if (!constantTimeEquals(tokenHeader, pairingToken)) {
                        respondJson(writer, 401, """{"ok":false,"error":"Invalid X-Pairing-Token"}""")
                    } else if (requestLine.startsWith("GET /health")) {
                        respondJson(writer, 200, """{"ok":true,"service":"nova-companion-android"}""")
                    } else {
                        respondJson(writer, 200, """{"ok":true,"note":"Action router ready"}""")
                    }
                } finally {
                    client.close()
                }
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
    }

    fun setAlarm(hour: Int, minute: Int, label: String) {
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour)
            putExtra(AlarmClock.EXTRA_MINUTES, minute)
            putExtra(AlarmClock.EXTRA_MESSAGE, label)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun setTimer(seconds: Int, label: String) {
        val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
            putExtra(AlarmClock.EXTRA_LENGTH, seconds)
            putExtra(AlarmClock.EXTRA_MESSAGE, label)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun insertCalendarEvent(title: String, beginMs: Long, endMs: Long) {
        val intent = Intent(Intent.ACTION_INSERT).apply {
            data = CalendarContract.Events.CONTENT_URI
            putExtra(CalendarContract.Events.TITLE, title)
            putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, beginMs)
            putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMs)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    fun launchAllowlistedApp(packageName: String): Boolean {
        if (!allowedPackages.contains(packageName)) return false
        val launch = context.packageManager.getLaunchIntentForPackage(packageName) ?: return false
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(launch)
        return true
    }

    private fun respondJson(writer: PrintWriter, status: Int, body: String) {
        val reason = if (status == 200) "OK" else "Unauthorized"
        writer.print("HTTP/1.1 $status $reason\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n$body")
        writer.flush()
    }

    private fun constantTimeEquals(a: String, b: String): Boolean {
        if (a.length != b.length) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].code xor b[i].code)
        return diff == 0
    }
}
