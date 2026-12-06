package com.aurem.app

import android.content.Context
import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.lang.ref.WeakReference

/**
 * Receives Firebase Cloud Messaging token updates and high-priority owner policy push messages.
 *
 * Security rule: Push payloads NEVER directly grant, unlock, or override authorization state.
 * Every push immediately triggers an authenticated, Keystore-signed HTTPS check against the
 * Cloudflare Owner Control Worker and sends an acknowledgment revision back to the server.
 */
class AuremFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        val cleanToken = token.trim()
        if (cleanToken.isEmpty()) return
        try {
            val activity = activeActivityRef?.get()
            if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
                activity.onFcmTokenUpdated(cleanToken)
                return
            }
            val mgr = OwnerAccessManager(applicationContext)
            mgr.cachePendingFcmToken(cleanToken)
            val idProvider = activeIdTokenProvider ?: { readStoredGoogleIdToken(applicationContext) }
            mgr.registerFcmToken(cleanToken, idProvider) { ok ->
                Log.i("AUREM_FCM", "onNewToken background sync result=$ok")
            }
        } catch (e: Exception) {
            Log.w("AUREM_FCM", "Failed handling new FCM token: ${e.message}")
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        val msgType = data["type"]?.trim().orEmpty()
        if (msgType.isNotEmpty() && msgType != "AUREM_POLICY_UPDATE") {
            return
        }
        val eventType = data["eventType"]?.trim()?.ifEmpty { "POLICY_RECHECK" } ?: "POLICY_RECHECK"
        val pushRev = data["policyRevision"]?.trim()?.toLongOrNull() ?: 0L
        Log.i("AUREM_FCM", "Received push event=$eventType rev=$pushRev")

        val activity = activeActivityRef?.get()
        if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
            activity.handlePolicyUpdatePush(eventType, pushRev)
            return
        }

        // Background / app-not-active fallback: still verify live with server & acknowledge receipt
        try {
            val mgr = OwnerAccessManager(applicationContext)
            if (!mgr.isEnforcementActive() || !mgr.hasValidEndpoint()) return
            val idProvider: () -> String = { readStoredGoogleIdToken(applicationContext) }
            mgr.checkAuthorization("fcm_push", idProvider) { decision ->
                val ackRev = maxOf(decision.policyRevision, pushRev)
                mgr.sendPolicyAck(eventType, ackRev, idProvider)
            }
        } catch (e: Exception) {
            Log.w("AUREM_FCM", "Background push recheck failed: ${e.message}")
        }
    }

    companion object {
        @Volatile
        private var activeActivityRef: WeakReference<MainActivity>? = null

        @Volatile
        private var activeIdTokenProvider: (() -> String)? = null

        fun attachActivity(activity: MainActivity, idTokenProvider: () -> String) {
            activeActivityRef = WeakReference(activity)
            activeIdTokenProvider = idTokenProvider
        }

        fun detachActivity(activity: MainActivity) {
            if (activeActivityRef?.get() === activity) {
                activeActivityRef = null
                activeIdTokenProvider = null
            }
        }

        private fun readStoredGoogleIdToken(context: Context): String {
            return try {
                val prefs = context.getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
                prefs.getString("id_token", "")?.trim() ?: ""
            } catch (_: Exception) {
                ""
            }
        }
    }
}
