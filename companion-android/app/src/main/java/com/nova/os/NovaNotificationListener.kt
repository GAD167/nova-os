package com.nova.os

import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Official Android NotificationListenerService + RemoteInput hook for WhatsApp voice replies.
 * Uses the standard OS wearable/assistant reply API — NO Accessibility UI clicking hacks.
 * Replies are strictly gated by explicit user confirmation in NOVA before sendPendingReply() is called.
 */
class NovaNotificationListener : NotificationListenerService() {

    data class PendingReply(
        val sender: String,
        val message: String,
        val remoteInput: RemoteInput,
        val actionIntent: android.app.PendingIntent,
    )

    companion object {
        @Volatile
        var lastWhatsAppMessage: PendingReply? = null
            private set

        /**
         * Sends a reply ONLY after explicit voice/tap confirmation from the user.
         */
        fun sendConfirmedReply(reply: PendingReply, text: String, context: android.content.Context): Boolean {
            val intent = Intent()
            val bundle = Bundle()
            bundle.putCharSequence(reply.remoteInput.resultKey, text)
            RemoteInput.addResultsToIntent(arrayOf(reply.remoteInput), intent, bundle)
            return try {
                reply.actionIntent.send(context, 0, intent)
                lastWhatsAppMessage = null
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        if (sbn.packageName != "com.whatsapp") return
        val extras = sbn.notification.extras ?: return
        val sender = extras.getString("android.title") ?: return
        val body = extras.getCharSequence("android.text")?.toString() ?: return

        val actions = sbn.notification.actions ?: return
        for (action in actions) {
            val remoteInputs = action.remoteInputs ?: continue
            val ri = remoteInputs.firstOrNull() ?: continue
            val pending = action.actionIntent ?: continue
            lastWhatsAppMessage = PendingReply(sender, body, ri, pending)
            break
        }
    }
}
