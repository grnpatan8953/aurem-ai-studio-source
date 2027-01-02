package com.aurem.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import android.content.ActivityNotFoundException
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var credentialManager: CredentialManager
    private lateinit var ownerAccessManager: OwnerAccessManager
    private lateinit var rsoftLiveSessionManager: RSoftLiveSessionManager
    private lateinit var appUpdaterManager: AppUpdaterManager
    private lateinit var scanSoundPlayer: ScanSoundPlayer
    private lateinit var auremAiGateway: AuremAiGateway
    private lateinit var auremAiVoiceManager: AuremAiVoiceManager
    private lateinit var auremLogRecorder: AuremLogRecorder
    @Volatile private var pendingVoiceLang: String = ""
    @Volatile private var pendingVoicePurpose: String = "stt"
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermissionRequest: PermissionRequest? = null
    private var pendingNotebookCapturePath: String? = null
    private var pendingNotebookCaptureJsScript: String? = null
    @Volatile private var pendingCameraTarget: String = "notebook"
    private var pendingSaveBytes: ByteArray? = null
    private var pendingSaveRequestId: String? = null
    private var pendingSaveFileName: String? = null
    @Volatile private var isWebPageFinished = false
    @Volatile private var expiredNoticeThisSession = false
    @Volatile private var lastSilentRefreshAttemptAtMs = 0L
    @Volatile private var lastApprovedRecheckAtMs = 0L
    @Volatile private var lastStartupCheckAtMs = 0L
    @Volatile private var lastFcmTokenSyncAttemptAtMs = 0L
    @Volatile private var pendingReminderModule: String? = null
    @Volatile private var pendingReminderRefId: String? = null
    private val silentRefreshMutex = Mutex()
    private val ownerCheckHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallbackRegistered = false
    private val ownerNetworkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            if (::ownerAccessManager.isInitialized && ownerAccessManager.isEnforcementActive() && ownerAccessManager.isCurrentlyBlocked()) {
                ownerCheckHandler.post {
                    recheckOwnerAccess("connectivity")
                }
            }
        }
    }
    private val ownerPeriodicCheck = object : Runnable {
        override fun run() {
            recheckOwnerAccess("foreground_timer")
            if (::ownerAccessManager.isInitialized && ownerAccessManager.isEnforcementActive()) {
                ownerCheckHandler.postDelayed(this, 45_000L)
            }
        }
    }

    private val installUnknownSourcesLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.resumeInstallAfterPermissionResult(this)
        }
    }

    private val createDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val bytes = pendingSaveBytes
        val reqId = pendingSaveRequestId ?: ""
        val fallbackName = pendingSaveFileName ?: "backup.zip"
        pendingSaveBytes = null
        pendingSaveRequestId = null
        pendingSaveFileName = null

        val uri = if (result.resultCode == Activity.RESULT_OK) result.data?.data else null
        if (uri == null || bytes == null || bytes.isEmpty()) {
            val msg = if (result.resultCode == Activity.RESULT_CANCELED) "Save cancelled by user." else "No save destination selected."
            runOnUiThread {
                webView.evaluateJavascript(
                    "window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(reqId)}, false, ${JSONObject.quote(msg)})",
                    null
                )
            }
            return@registerForActivityResult
        }

        lifecycleScope.launch(Dispatchers.IO) {
            try {
                contentResolver.openOutputStream(uri)?.use { os ->
                    os.write(bytes)
                    os.flush()
                } ?: throw IllegalStateException("Could not open selected document for writing.")
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(reqId)}, true, ${JSONObject.quote(fallbackName)})",
                        null
                    )
                }
            } catch (e: Exception) {
                val errMsg = e.localizedMessage ?: "Failed to write backup file."
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(reqId)}, false, ${JSONObject.quote(errMsg)})",
                        null
                    )
                }
            }
        }
    }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            if (data?.clipData != null) {
                val count = data.clipData!!.itemCount
                Array(count) { i -> data.clipData!!.getItemAt(i).uri }
            } else if (data?.data != null) {
                arrayOf(data.data!!)
            } else null
        } else null
        val callback = fileChooserCallback
        fileChooserCallback = null
        callback?.onReceiveValue(uris)
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            pendingPermissionRequest?.grant(pendingPermissionRequest?.resources)
        } else {
            pendingPermissionRequest?.deny()
        }
        pendingPermissionRequest = null
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val statusJson = AuremReminderManager.getPermissionStatusJson(applicationContext)
        runOnUiThread {
            if (::webView.isInitialized && isWebPageFinished) {
                webView.evaluateJavascript(
                    "window.onAuremNotificationPermissionChanged && window.onAuremNotificationPermissionChanged($granted, $statusJson)",
                    null
                )
            }
        }
    }

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val lang = pendingVoiceLang
        val purpose = pendingVoicePurpose
        pendingVoiceLang = ""
        pendingVoicePurpose = "stt"
        if (::auremLogRecorder.isInitialized) {
            auremLogRecorder.record(
                level = if (granted) "INFO" else "WARN",
                source = "KT",
                module = "permissions",
                op = "record_audio_result",
                result = if (granted) "granted" else "denied",
                detail = "purpose=$purpose"
            )
        }
        if (granted && ::auremAiVoiceManager.isInitialized) {
            if (purpose == "wake") {
                auremAiVoiceManager.syncStandbyState()
            } else {
                auremAiVoiceManager.startListening(lang)
            }
        } else {
            runOnUiThread {
                if (::webView.isInitialized && isWebPageFinished) {
                    val err = JSONObject()
                        .put("message", "Microphone permission denied. Tap-to-speak and Hey AUREM stay disabled; typing still works.")
                        .put("code", -2)
                        .toString()
                    webView.evaluateJavascript(
                        "window.onAuremAiVoiceEvent && window.onAuremAiVoiceEvent('voice_error', $err)",
                        null
                    )
                }
            }
        }
    }

    fun getAuremLogRecorder(): AuremLogRecorder? =
        if (::auremLogRecorder.isInitialized) auremLogRecorder else null

    fun getAuremAiGateway(): AuremAiGateway? =
        if (::auremAiGateway.isInitialized) auremAiGateway else null

    fun getOwnerAuthDiagnosticJson(): String = try {
        if (::ownerAccessManager.isInitialized) {
            ownerAccessManager.getAuthDiagnosticSnapshot().toString()
        } else {
            JSONObject().put("status", "UNAVAILABLE").put("blocked", true).put("hasSession", false).toString()
        }
    } catch (_: Exception) {
        JSONObject().put("status", "ERROR").put("blocked", true).put("hasSession", false).toString()
    }

    fun startAuremAiVoiceWithPermission(languageTag: String = "") {
        runOnUiThread {
            if (!::auremAiVoiceManager.isInitialized) return@runOnUiThread
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                auremAiVoiceManager.startListening(languageTag)
            } else {
                pendingVoicePurpose = "stt"
                pendingVoiceLang = languageTag
                audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    fun requestAuremAiWakePermission() {
        runOnUiThread {
            if (!::auremAiVoiceManager.isInitialized) return@runOnUiThread
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                auremAiVoiceManager.syncStandbyState()
            } else {
                pendingVoicePurpose = "wake"
                pendingVoiceLang = ""
                audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    fun stopAuremAiVoice() {
        if (::auremAiVoiceManager.isInitialized) auremAiVoiceManager.stopListening()
    }

    fun speakAuremAi(text: String) {
        if (::auremAiVoiceManager.isInitialized) auremAiVoiceManager.speak(text)
    }

    fun stopAuremAiSpeech() {
        if (::auremAiVoiceManager.isInitialized) auremAiVoiceManager.stopSpeaking()
    }

    fun setAuremAiVoiceConfig(muted: Boolean, languageTag: String, speechRate: Float): String {
        return if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.setConfig(muted, languageTag, speechRate)
        } else {
            JSONObject().put("muted", muted).put("language", languageTag).put("speechRate", speechRate.toDouble()).toString()
        }
    }

    fun setAuremAiWakeSettings(jsonRaw: String): String {
        return if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.setWakeSettings(jsonRaw)
        } else {
            "{}"
        }
    }

    fun notifyAuremAiCommandCompleted(summary: String, needsClarification: Boolean) {
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.notifyCommandCompleted(summary, needsClarification)
        }
    }

    fun cancelAuremAiHandsFree() {
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.finishHandsFreeSession()
        }
    }

    fun getAuremAiVoiceStateJson(): String {
        return if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.getStateJson()
        } else {
            JSONObject().put("listening", false).put("speaking", false).put("muted", false).toString()
        }
    }

    fun requestPostNotificationsPermission() {
        runOnUiThread {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    return@runOnUiThread
                }
            }
            val statusJson = AuremReminderManager.getPermissionStatusJson(applicationContext)
            if (::webView.isInitialized && isWebPageFinished) {
                webView.evaluateJavascript(
                    "window.onAuremNotificationPermissionChanged && window.onAuremNotificationPermissionChanged(true, $statusJson)",
                    null
                )
            }
        }
    }

    private fun captureAndDispatchReminderIntent(intent: Intent?) {
        val mod = intent?.getStringExtra(AuremReminderManager.EXTRA_TARGET_MODULE)?.trim().orEmpty()
        if (mod.isEmpty()) return
        val refId = intent?.getStringExtra(AuremReminderManager.EXTRA_TARGET_REF)?.trim().orEmpty()
        intent?.removeExtra(AuremReminderManager.EXTRA_TARGET_MODULE)
        intent?.removeExtra(AuremReminderManager.EXTRA_TARGET_REF)
        if (::webView.isInitialized && isWebPageFinished) {
            runOnUiThread {
                webView.evaluateJavascript(
                    "window.auremOpenReminderTarget && window.auremOpenReminderTarget(${JSONObject.quote(mod)}, ${JSONObject.quote(refId)})",
                    null
                )
            }
        } else {
            pendingReminderModule = mod
            pendingReminderRefId = refId
        }
    }

    private val notebookCameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startNotebookPictureCapture()
        } else {
            val errFn = if (pendingCameraTarget == "replica") "onAuremReplicaPhotoError" else "onAuremNotebookPhotoError"
            deliverNotebookCaptureJs(
                "window.$errFn && window.$errFn(${JSONObject.quote("Camera permission denied. Allow camera access or choose from gallery.")})"
            )
        }
    }

    private val takeNotebookPictureLauncher = registerForActivityResult(
        object : ActivityResultContracts.TakePicture() {
            override fun createIntent(context: Context, input: Uri): Intent {
                return super.createIntent(context, input).apply {
                    putExtra("android.intent.extras.CAMERA_FACING", 0)
                    putExtra("android.intent.extras.LENS_FACING_FRONT", 0)
                    putExtra("android.intent.extra.USE_FRONT_CAMERA", false)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                }
            }
        }
    ) { success ->
        val path = pendingNotebookCapturePath
        pendingNotebookCapturePath = null
        val target = pendingCameraTarget
        if (!success) {
            if (!path.isNullOrBlank()) {
                try { File(path).delete() } catch (_: Exception) {}
            }
            val cancelFn = if (target == "replica") "onAuremReplicaPhotoCancelled" else "onAuremNotebookPhotoCancelled"
            deliverNotebookCaptureJs("window.$cancelFn && window.$cancelFn()")
            return@registerForActivityResult
        }
        if (path.isNullOrBlank()) {
            val errFn = if (target == "replica") "onAuremReplicaPhotoError" else "onAuremNotebookPhotoError"
            deliverNotebookCaptureJs(
                "window.$errFn && window.$errFn(${JSONObject.quote("Captured photo path was lost. Please tap Take Photo again.")})"
            )
            return@registerForActivityResult
        }
        processNotebookCapturedFile(File(path), target)
    }

    private fun deliverNotebookCaptureJs(script: String) {
        runOnUiThread {
            if (::webView.isInitialized && isWebPageFinished) {
                webView.evaluateJavascript(script, null)
            } else {
                pendingNotebookCaptureJsScript = script
            }
        }
    }

    fun launchNotebookCameraCapture() {
        pendingCameraTarget = "notebook"
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startNotebookPictureCapture()
        } else {
            notebookCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    fun launchReplicaCameraCapture() {
        pendingCameraTarget = "replica"
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startNotebookPictureCapture()
        } else {
            notebookCameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    fun launchDocumentSavePicker(bytes: ByteArray, fileName: String, mimeType: String, requestId: String) {
        runOnUiThread {
            pendingSaveBytes = bytes
            pendingSaveRequestId = requestId
            pendingSaveFileName = fileName
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mimeType.ifBlank { "application/octet-stream" }
                    putExtra(Intent.EXTRA_TITLE, fileName)
                }
                createDocumentLauncher.launch(intent)
            } catch (e: Exception) {
                pendingSaveBytes = null
                pendingSaveRequestId = null
                pendingSaveFileName = null
                webView.evaluateJavascript(
                    "window.onAuremDocumentSaveResult && window.onAuremDocumentSaveResult(${JSONObject.quote(requestId)}, false, ${JSONObject.quote(e.localizedMessage ?: "Unable to open save picker")})",
                    null
                )
            }
        }
    }

    private fun startNotebookPictureCapture() {
        var createdFile: File? = null
        try {
            val captureDir = File(cacheDir, "notebook_captures").apply { mkdirs() }
            val cutoff = System.currentTimeMillis() - 60 * 60 * 1000L
            captureDir.listFiles()?.forEach { old -> if (old.lastModified() < cutoff) old.delete() }

            val photoFile = File(captureDir, "nb_capture_${System.currentTimeMillis()}.jpg")
            if (photoFile.exists()) photoFile.delete()
            createdFile = photoFile
            val photoUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", photoFile)
            pendingNotebookCapturePath = photoFile.absolutePath
            takeNotebookPictureLauncher.launch(photoUri)
        } catch (e: ActivityNotFoundException) {
            pendingNotebookCapturePath = null
            createdFile?.delete()
            Log.w("AUREM_NOTEBOOK_CAM", "No camera app available", e)
            deliverNotebookCaptureJs(
                "window.onAuremNotebookPhotoError && window.onAuremNotebookPhotoError(${JSONObject.quote("No camera app is available on this device. Use Choose from Gallery instead.")})"
            )
        } catch (e: Exception) {
            pendingNotebookCapturePath = null
            createdFile?.delete()
            Log.e("AUREM_NOTEBOOK_CAM", "Failed to launch camera", e)
            val msg = "Unable to open camera: ${e.localizedMessage ?: "unknown error"}. Use Choose from Gallery instead."
            deliverNotebookCaptureJs(
                "window.onAuremNotebookPhotoError && window.onAuremNotebookPhotoError(${JSONObject.quote(msg)})"
            )
        }
    }

    private fun calculateInSampleSize(width: Int, height: Int, maxDim: Int): Int {
        var inSampleSize = 1
        var largest = maxOf(width, height)
        while (largest / 2 >= maxDim) {
            largest /= 2
            inSampleSize *= 2
        }
        return inSampleSize.coerceAtLeast(1)
    }

    private fun processNotebookCapturedFile(photoFile: File, target: String = "notebook") {
        lifecycleScope.launch(Dispatchers.IO) {
            var decoded: Bitmap? = null
            var oriented: Bitmap? = null
            var scaled: Bitmap? = null
            val targetMaxDim = if (target == "replica") 2048 else 1600
            try {
                if (!photoFile.exists() || photoFile.length() == 0L) {
                    throw IllegalStateException("Camera did not return a valid photo.")
                }

                val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(photoFile.absolutePath, boundsOpts)
                if (boundsOpts.outWidth <= 0 || boundsOpts.outHeight <= 0) {
                    throw IllegalStateException("Captured photo could not be decoded.")
                }

                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = calculateInSampleSize(boundsOpts.outWidth, boundsOpts.outHeight, targetMaxDim)
                }
                decoded = BitmapFactory.decodeFile(photoFile.absolutePath, decodeOpts)
                    ?: throw IllegalStateException("Captured photo could not be decoded.")

                val matrix = Matrix()
                var needsTransform = false
                try {
                    val exif = ExifInterface(photoFile.absolutePath)
                    when (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                        ExifInterface.ORIENTATION_ROTATE_90 -> { matrix.postRotate(90f); needsTransform = true }
                        ExifInterface.ORIENTATION_ROTATE_180 -> { matrix.postRotate(180f); needsTransform = true }
                        ExifInterface.ORIENTATION_ROTATE_270 -> { matrix.postRotate(270f); needsTransform = true }
                        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> { matrix.postScale(-1f, 1f); needsTransform = true }
                        ExifInterface.ORIENTATION_FLIP_VERTICAL -> { matrix.postScale(1f, -1f); needsTransform = true }
                        ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f); needsTransform = true }
                        ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f); needsTransform = true }
                    }
                } catch (e: Exception) {
                    Log.w("AUREM_NOTEBOOK_CAM", "EXIF read fallback: ${e.message}")
                }

                oriented = if (needsTransform) {
                    Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
                } else {
                    decoded
                }
                if (oriented !== decoded) {
                    decoded.recycle()
                    decoded = null
                }

                val maxSide = maxOf(oriented.width, oriented.height)
                scaled = if (maxSide > targetMaxDim) {
                    val ratio = targetMaxDim.toFloat() / maxSide.toFloat()
                    val w = (oriented.width * ratio).toInt().coerceAtLeast(1)
                    val h = (oriented.height * ratio).toInt().coerceAtLeast(1)
                    Bitmap.createScaledBitmap(oriented, w, h, true)
                } else {
                    oriented
                }
                if (scaled !== oriented) {
                    oriented.recycle()
                    oriented = null
                }

                val out = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, if (target == "replica") 92 else 88, out)
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                val dataUrl = "data:image/jpeg;base64,$b64"
                val cbFn = if (target == "replica") "onAuremReplicaPhotoCaptured" else "onAuremNotebookPhotoCaptured"
                deliverNotebookCaptureJs(
                    "window.$cbFn && window.$cbFn(${JSONObject.quote(dataUrl)})"
                )
            } catch (e: Exception) {
                Log.e("AUREM_NOTEBOOK_CAM", "Failed to process captured photo", e)
                val msg = e.localizedMessage ?: "Failed to read captured photo. Please try again."
                val errFn = if (target == "replica") "onAuremReplicaPhotoError" else "onAuremNotebookPhotoError"
                deliverNotebookCaptureJs(
                    "window.$errFn && window.$errFn(${JSONObject.quote(msg)})"
                )
            } finally {
                scaled?.recycle()
                oriented?.recycle()
                decoded?.recycle()
                try { photoFile.delete() } catch (_: Exception) {}
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun runOcrCallback(script: String) { runOnUiThread { webView.evaluateJavascript(script, null) } }

    fun getSignedInUserJson(): String {
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        val storedSignedIn = prefs.getBoolean("signed_in", false)
        val storedToken = prefs.getString("id_token", "") ?: ""
        val storedEmail = prefs.getString("email", "") ?: ""
        val storedDisplayName = prefs.getString("display_name", "") ?: ""
        val storedPhotoUrl = prefs.getString("photo_url", "") ?: ""
        val hasValidToken = storedToken.isNotEmpty() && !isJwtExpired(storedToken)
        val hasDeviceSession = ::ownerAccessManager.isInitialized && ownerAccessManager.hasStoredClientSession()
        val effectiveSignedIn = storedSignedIn && (hasValidToken || hasDeviceSession)
        val sessionExpiredFlag = storedSignedIn && !hasValidToken && !hasDeviceSession && expiredNoticeThisSession
        val json = JSONObject()
        json.put("signedIn", effectiveSignedIn)
        json.put("sessionExpired", sessionExpiredFlag)
        if (effectiveSignedIn || storedEmail.isNotEmpty()) {
            json.put("email", storedEmail)
            json.put("displayName", storedDisplayName)
            json.put("photoUrl", storedPhotoUrl)
            if (hasValidToken) {
                json.put("idToken", storedToken)
            }
        }
        return json.toString()
    }

    fun getGoogleIdToken(): String {
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        val token = prefs.getString("id_token", "") ?: ""
        if (token.isNotEmpty() && !isJwtExpired(token)) return token
        return ""
    }

    fun clearExpiredAuthSession() {
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        val storedEmail = prefs.getString("email", "") ?: ""
        val storedName = prefs.getString("display_name", "") ?: ""
        val storedPhoto = prefs.getString("photo_url", "") ?: ""
        val keepAppSignedIn = ::ownerAccessManager.isInitialized && ownerAccessManager.hasStoredClientSession()
        saveAuthState(keepAppSignedIn, storedEmail, storedName, storedPhoto, "")
        expiredNoticeThisSession = !keepAppSignedIn
        notifyAuthChanged(keepAppSignedIn, storedEmail, storedName, storedPhoto, "")
        lifecycleScope.launch { getOrSilentlyRefreshGoogleIdToken() }
    }

    private fun saveAuthState(signedIn: Boolean, email: String, displayName: String, photoUrl: String, idToken: String = "") {
        if (signedIn && idToken.isNotEmpty()) {
            expiredNoticeThisSession = false
        }
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        prefs.edit()
            .putBoolean("signed_in", signedIn)
            .putString("email", email)
            .putString("display_name", displayName)
            .putString("photo_url", photoUrl)
            .putString("id_token", idToken)
            .apply()
    }

    fun notifyAuthChanged(signedIn: Boolean, email: String, displayName: String, photoUrl: String, idToken: String = "") {
        val json = JSONObject().apply {
            put("signedIn", signedIn)
            put("sessionExpired", !signedIn && expiredNoticeThisSession)
            put("email", email)
            put("displayName", displayName)
            put("photoUrl", photoUrl)
            put("idToken", idToken)
        }
        runOnUiThread {
            webView.evaluateJavascript("window.onAuremAuthChanged && window.onAuremAuthChanged(${json})", null)
        }
    }

    private fun resolveOAuthClientId(): String {
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        var rawClientId = prefs.getString("oauth_client_id", "")?.trim() ?: ""
        if (rawClientId.isEmpty()) {
            rawClientId = try { getString(R.string.default_web_client_id).trim() } catch (_: Exception) { "" }
        }
        return rawClientId.ifEmpty { PERMANENT_WEB_CLIENT_ID }
    }

    private suspend fun getOrSilentlyRefreshGoogleIdToken(force: Boolean = false): String {
        val current = getGoogleIdToken()
        if (current.isNotEmpty()) return current
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        val storedEmail = prefs.getString("email", "") ?: ""
        if (storedEmail.isBlank()) return ""
        return silentRefreshMutex.withLock {
            val rechecked = getGoogleIdToken()
            if (rechecked.isNotEmpty()) return@withLock rechecked
            val nowMs = System.currentTimeMillis()
            val cooldownMs = if (force) 800L else 3_000L
            if ((nowMs - lastSilentRefreshAttemptAtMs) < cooldownMs) return@withLock ""
            lastSilentRefreshAttemptAtMs = nowMs
            try {
                val googleIdOption = GetGoogleIdOption.Builder()
                    .setFilterByAuthorizedAccounts(true)
                    .setServerClientId(resolveOAuthClientId())
                    .setAutoSelectEnabled(true)
                    .build()
                val req = GetCredentialRequest.Builder()
                    .addCredentialOption(googleIdOption)
                    .build()
                val result = withTimeoutOrNull(8_000L) {
                    credentialManager.getCredential(this@MainActivity, req)
                }
                if (result == null) {
                    Log.w("AUREM_AUTH", "Silent Google ID token refresh timed out after 8000ms")
                    return@withLock ""
                }
                val cred = result.credential
                if (cred is CustomCredential && cred.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                    val tokenCred = GoogleIdTokenCredential.createFrom(cred.data)
                    val freshToken = tokenCred.idToken
                    if (freshToken.isNotBlank()) {
                        val parsed = parseJwtPayload(freshToken)
                        val email = tokenCred.id.ifBlank { parsed.optString("email", storedEmail) }
                        val displayName = tokenCred.displayName ?: parsed.optString("name", prefs.getString("display_name", "") ?: "")
                        val photoUrl = tokenCred.profilePictureUri?.toString() ?: parsed.optString("picture", prefs.getString("photo_url", "") ?: "")
                        saveAuthState(true, email, displayName, photoUrl, freshToken)
                        notifyAuthChanged(true, email, displayName, photoUrl, freshToken)
                        return@withLock freshToken
                    }
                }
            } catch (e: Exception) {
                Log.d("AUREM_AUTH", "Silent Google ID token refresh skipped/unavailable: ${e.message}")
            }
            ""
        }
    }

    fun getOwnerAccessStateJson(): String {
        return if (::ownerAccessManager.isInitialized) {
            ownerAccessManager.getCurrentDecisionJson()
        } else {
            "{\"enforcementActive\":false,\"status\":\"ROLLOUT_DISABLED\",\"blocked\":false,\"isOfflineError\":false}"
        }
    }

    private fun refreshGoogleIdTokenBlockingForOwnerCheck(force: Boolean): String {
        val immediate = getGoogleIdToken()
        if (immediate.isNotEmpty()) return immediate
        val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
        if ((prefs.getString("email", "") ?: "").isBlank()) return ""
        if (isFinishing || isDestroyed) return ""
        val future = java.util.concurrent.CompletableFuture<String>()
        val job = lifecycleScope.launch(Dispatchers.Main) {
            try {
                future.complete(getOrSilentlyRefreshGoogleIdToken(force))
            } catch (_: Exception) {
                future.complete("")
            }
        }
        job.invokeOnCompletion {
            if (!future.isDone) future.complete("")
        }
        return try {
            future.get(9_000L, java.util.concurrent.TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
            ""
        }
    }

    internal fun getOwnerAccessManagerOrNull(): OwnerAccessManager? =
        if (::ownerAccessManager.isInitialized) ownerAccessManager else null

    internal fun getRSoftLiveSessionManagerOrNull(): RSoftLiveSessionManager? =
        if (::rsoftLiveSessionManager.isInitialized) rsoftLiveSessionManager else null

    fun refreshGoogleIdTokenSilentlyForAction(): String = refreshGoogleIdTokenBlockingForOwnerCheck(false)

    fun publishOwnerDecision(decision: OwnerAccessManager.AccessDecision) {
        if (::auremLogRecorder.isInitialized) {
            auremLogRecorder.record(
                level = if (decision.blocked) "WARN" else "INFO",
                source = "KT",
                module = "owner_auth",
                op = "decision",
                result = decision.status,
                detail = "blocked=${decision.blocked} offline=${decision.isOfflineError}"
            )
        }
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.setAuthorizationState(!decision.blocked)
        }
        dispatchOwnerDecisionToWebView(decision)
    }

    fun onFcmTokenUpdated(token: String) {
        if (!::ownerAccessManager.isInitialized) return
        ownerAccessManager.registerFcmToken(token, { getGoogleIdToken() })
    }

    fun handlePolicyUpdatePush(eventType: String, pushRev: Long) {
        if (!::ownerAccessManager.isInitialized) return
        ownerAccessManager.checkAuthorization("fcm_push", { getGoogleIdToken() }) { decision ->
            dispatchOwnerDecisionToWebView(decision)
            val ackRev = maxOf(decision.policyRevision, pushRev)
            ownerAccessManager.sendPolicyAck(eventType, ackRev, { getGoogleIdToken() })
        }
    }

    private fun syncFirebaseMessagingTokenIfReady() {
        if (!::ownerAccessManager.isInitialized) return
        if (!ownerAccessManager.isEligibleForFcmRegistration()) return
        val now = System.currentTimeMillis()
        if ((now - lastFcmTokenSyncAttemptAtMs) < 60_000L) return
        lastFcmTokenSyncAttemptAtMs = now
        try {
            if (com.google.firebase.FirebaseApp.getApps(applicationContext).isNotEmpty()) {
                com.google.firebase.messaging.FirebaseMessaging.getInstance().token
                    .addOnSuccessListener { tok ->
                        val clean = tok?.trim().orEmpty()
                        if (clean.isNotEmpty() && !ownerAccessManager.isFcmTokenSynced(clean)) {
                            ownerAccessManager.registerFcmToken(clean, { getGoogleIdToken() })
                        }
                    }
            }
        } catch (_: Throwable) {
        }
    }

    private fun dispatchOwnerDecisionToWebView(decision: OwnerAccessManager.AccessDecision) {
        if (!decision.blocked && decision.status == "APPROVED") {
            lastApprovedRecheckAtMs = System.currentTimeMillis()
        }
        if (ownerAccessManager.isEligibleForFcmRegistration(decision)) {
            ownerAccessManager.syncPendingFcmTokenIfNeeded { getGoogleIdToken() }
            syncFirebaseMessagingTokenIfReady()
        }
        val liveRevoked = ::rsoftLiveSessionManager.isInitialized &&
            rsoftLiveSessionManager.onOwnerDecisionUpdated(decision)
        val liveJson = if (liveRevoked) {
            rsoftLiveSessionManager.getStatusJson(decision).toString()
        } else {
            null
        }
        val json = decision.toJson().toString()
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript("window.onAuremOwnerAccessChanged && window.onAuremOwnerAccessChanged($json)", null)
                if (liveJson != null) {
                    webView.evaluateJavascript(
                        "window.onAuremLivePriceStateChanged && window.onAuremLivePriceStateChanged($liveJson)",
                        null
                    )
                }
                if (!decision.blocked && isWebPageFinished) {
                    val authJson = getSignedInUserJson()
                    webView.evaluateJavascript("window.onAuremAuthChanged && window.onAuremAuthChanged($authJson)", null)
                }
            }
        }
    }

    fun recheckOwnerAccess(trigger: String = "manual") {
        if (!::ownerAccessManager.isInitialized) return
        val now = System.currentTimeMillis()
        if (trigger == "startup") {
            lastStartupCheckAtMs = now
        }
        if (!ownerAccessManager.isEnforcementActive() || !ownerAccessManager.hasValidEndpoint()) {
            ownerAccessManager.checkAuthorization(trigger, { "" }) { decision ->
                dispatchOwnerDecisionToWebView(decision)
            }
            return
        }
        if (trigger == "resume" && (now - lastStartupCheckAtMs) < 1_500L) {
            return
        }
        // Coalesce back-to-back resume/timer rechecks within 2.5s when already authorized
        if (
            trigger in setOf("resume", "foreground_timer") &&
            !ownerAccessManager.isCurrentlyBlocked() &&
            (now - lastApprovedRecheckAtMs) < 2_500L
        ) {
            return
        }
        ownerAccessManager.checkAuthorization(trigger, { getGoogleIdToken() }) { decision ->
            dispatchOwnerDecisionToWebView(decision)
        }
    }

    fun checkOwnerBeforeSensitiveAction(callbackId: String) {
        if (!::ownerAccessManager.isInitialized) {
            val allowWithoutInit = !OwnerAccessManager.OWNER_ENFORCEMENT_ACTIVE
            val msg = if (allowWithoutInit) "" else OwnerAccessManager.CONFIG_ERROR_MESSAGE
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.onAuremOwnerActionResult && window.onAuremOwnerActionResult(${JSONObject.quote(callbackId)}, $allowWithoutInit, ${JSONObject.quote(msg)}, null)",
                        null
                    )
                }
            }
            return
        }
        val idProvider: () -> String = if (!ownerAccessManager.isEnforcementActive() || !ownerAccessManager.hasValidEndpoint()) {
            { "" }
        } else {
            { getGoogleIdToken() }
        }
        ownerAccessManager.verifyBeforeSensitiveAction(idProvider) { allowed, message, decision ->
            if (allowed && decision.status == "APPROVED") {
                lastApprovedRecheckAtMs = System.currentTimeMillis()
            }
            val json = decision.toJson().toString()
            runOnUiThread {
                if (::webView.isInitialized) {
                    webView.evaluateJavascript(
                        "window.onAuremOwnerActionResult && window.onAuremOwnerActionResult(${JSONObject.quote(callbackId)}, $allowed, ${JSONObject.quote(message)}, $json)",
                        null
                    )
                }
            }
        }
    }

    fun getAppUpdateStateJson(): String {
        return if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.getStateJson()
        } else {
            AppUpdaterManager.UpdaterState().toJson()
        }
    }

    fun checkAppUpdates(manual: Boolean = true) {
        if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.checkForUpdates(manual = manual)
        }
    }

    fun downloadAndInstallAppUpdate() {
        if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.startDownloadAndPrepareInstall(this)
        }
    }

    fun cancelAppUpdateDownload() {
        if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.cancelDownload()
        }
    }

    fun dismissAppUpdateLater() {
        if (::appUpdaterManager.isInitialized) {
            appUpdaterManager.dismissForLater()
        }
    }

    fun openUnknownSourcesSettings() {
        if (!::appUpdaterManager.isInitialized) return
        runOnUiThread {
            try {
                installUnknownSourcesLauncher.launch(appUpdaterManager.buildManageUnknownSourcesIntent(this))
            } catch (_: Exception) {
                Toast.makeText(
                    this,
                    "Open Android Settings → Apps → AUREM → Install unknown apps.",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    fun isScannerSoundEnabled(): Boolean {
        return if (::scanSoundPlayer.isInitialized) {
            scanSoundPlayer.isEnabled()
        } else {
            ScanSoundPlayer.DEFAULT_ENABLED
        }
    }

    fun setScannerSoundEnabled(enabled: Boolean): Boolean {
        val next = if (::scanSoundPlayer.isInitialized) {
            scanSoundPlayer.setEnabled(enabled)
        } else {
            enabled
        }
        runOnUiThread {
            if (::webView.isInitialized && isWebPageFinished) {
                webView.evaluateJavascript(
                    "window.onAuremScannerSoundChanged && window.onAuremScannerSoundChanged($next)",
                    null
                )
            }
        }
        return next
    }

    fun playScanSuccessSound(): Boolean {
        return if (::scanSoundPlayer.isInitialized) {
            scanSoundPlayer.playScanSuccess()
        } else {
            false
        }
    }

    fun getTutorialStateJson(): String {
        val prefs = getSharedPreferences("aurem_prefs", Context.MODE_PRIVATE)
        return prefs.getString("tutorial_state_json", "") ?: ""
    }

    fun saveTutorialStateJson(json: String): Boolean {
        val trimmed = json.trim()
        if (trimmed.length > 32768) return false
        return try {
            getSharedPreferences("aurem_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("tutorial_state_json", trimmed)
                .apply()
            true
        } catch (_: Exception) {
            false
        }
    }

    companion object {
        const val PERMANENT_WEB_CLIENT_ID = "119004603451-bnmu5tolkta41d5fgas0geueekpmf8bj.apps.googleusercontent.com"
    }

    fun launchGoogleSignIn() {
        lifecycleScope.launch {
            try {
                val prefs = getSharedPreferences("aurem_auth", Context.MODE_PRIVATE)
                var rawClientId = prefs.getString("oauth_client_id", "")?.trim() ?: ""
                if (rawClientId.isEmpty()) {
                    rawClientId = getString(R.string.default_web_client_id).trim()
                }
                if (rawClientId.isEmpty()) {
                    rawClientId = PERMANENT_WEB_CLIENT_ID
                }

                val sha1 = getCertificateSha1()
                Log.i("AUREM_AUTH", "Starting Google Sign-In with serverClientId=$rawClientId (Package: $packageName, SHA1: $sha1)")

                val signInWithGoogleOption = GetSignInWithGoogleOption.Builder(rawClientId)
                    .build()

                val request = GetCredentialRequest.Builder()
                    .addCredentialOption(signInWithGoogleOption)
                    .build()

                val result = credentialManager.getCredential(this@MainActivity, request)
                val credential = result.credential
                var email = ""
                var displayName = ""
                var photoUrl = ""
                var idToken = ""

                Log.i("AUREM_AUTH", "Credential received: class=${credential.javaClass.simpleName}")

                if (credential is CustomCredential) {
                    val rawData = credential.data
                    Log.d("AUREM_AUTH", "CustomCredential type=${credential.type}, dataKeys=${rawData.keySet().joinToString()}")

                    if (credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                        try {
                            val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(rawData)
                            email = googleIdTokenCredential.id
                            displayName = googleIdTokenCredential.displayName ?: ""
                            photoUrl = googleIdTokenCredential.profilePictureUri?.toString() ?: ""
                            idToken = googleIdTokenCredential.idToken
                        } catch (e: GoogleIdTokenParsingException) {
                            Log.w("AUREM_AUTH", "GoogleIdTokenParsingException, checking bundle keys", e)
                        } catch (e: Exception) {
                            Log.w("AUREM_AUTH", "GoogleIdTokenCredential.createFrom error, checking bundle keys", e)
                        }
                    }

                    // Fallback to direct bundle keys
                    if (idToken.isEmpty()) {
                        idToken = rawData.getString("com.google.android.libraries.identity.googleid.BUNDLE_KEY_ID_TOKEN")
                            ?: rawData.getString("id_token")
                            ?: rawData.getString("idToken")
                            ?: ""
                    }
                    if (email.isEmpty()) {
                        email = rawData.getString("com.google.android.libraries.identity.googleid.BUNDLE_KEY_ID")
                            ?: rawData.getString("id")
                            ?: rawData.getString("email")
                            ?: ""
                    }
                    if (displayName.isEmpty()) {
                        displayName = rawData.getString("com.google.android.libraries.identity.googleid.BUNDLE_KEY_DISPLAY_NAME")
                            ?: rawData.getString("display_name")
                            ?: rawData.getString("displayName")
                            ?: rawData.getString("name")
                            ?: ""
                    }
                    if (photoUrl.isEmpty()) {
                        photoUrl = rawData.getString("com.google.android.libraries.identity.googleid.BUNDLE_KEY_PROFILE_PICTURE_URI")
                            ?: rawData.getString("profile_picture_uri")
                            ?: rawData.getString("photoUrl")
                            ?: rawData.getString("picture")
                            ?: ""
                    }
                }

                // If idToken is present, extract claims from JWT
                if (idToken.isNotEmpty()) {
                    val parsed = parseJwtPayload(idToken)
                    if (email.isEmpty() || !email.contains("@")) {
                        val tokenEmail = parsed.optString("email", "")
                        if (tokenEmail.isNotEmpty()) email = tokenEmail
                    }
                    if (displayName.isEmpty()) {
                        displayName = parsed.optString("name", "")
                    }
                    if (photoUrl.isEmpty()) {
                        photoUrl = parsed.optString("picture", "")
                    }
                }

                if (email.isNotEmpty() || displayName.isNotEmpty()) {
                    if (email.isEmpty() && displayName.isNotEmpty()) email = displayName
                    if (displayName.isEmpty() && email.isNotEmpty()) displayName = email.substringBefore("@")
                    saveAuthState(true, email, displayName, photoUrl, idToken)
                    notifyAuthChanged(true, email, displayName, photoUrl, idToken)
                    recheckOwnerAccess("google_signin")
                    Toast.makeText(this@MainActivity, "Signed in as $displayName", Toast.LENGTH_SHORT).show()
                } else {
                    val credType = (credential as? CustomCredential)?.type ?: credential.javaClass.simpleName
                    val msg = "Received credential ($credType) but could not extract user profile."
                    Log.e("AUREM_AUTH", msg)
                    runOnUiThread {
                        webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                    }
                }
            } catch (e: GetCredentialCancellationException) {
                Log.d("AUREM_AUTH", "Sign in cancelled by user")
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthCancelled && window.onAuremAuthCancelled()", null)
                }
            } catch (e: NoCredentialException) {
                val sha1 = getCertificateSha1()
                val detail = e.errorMessage?.toString().orEmpty()
                val msg = "No Google credential returned for '$packageName' (SHA-1 $sha1). Ensure a Google account is signed in on the device, Google Play Services is updated, and this Android package + SHA-1 is registered in Google Cloud OAuth.${if (detail.isNotBlank()) " [$detail]" else ""}"
                Log.w("AUREM_AUTH", "NoCredentialException: $msg", e)
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            } catch (e: GetCredentialUnsupportedException) {
                val msg = "Google Sign-In is unsupported on this device or Google Play Services needs an update (${e.errorMessage ?: e.type})."
                Log.e("AUREM_AUTH", "GetCredentialUnsupportedException: $msg", e)
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            } catch (e: GetCredentialProviderConfigurationException) {
                val msg = "Credential provider unavailable or misconfigured (${e.errorMessage ?: "check Google Play Services"})."
                Log.e("AUREM_AUTH", "GetCredentialProviderConfigurationException: $msg", e)
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            } catch (e: GetCredentialInterruptedException) {
                val msg = "Google Sign-In was interrupted. Please check your connection and try again."
                Log.w("AUREM_AUTH", "GetCredentialInterruptedException", e)
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            } catch (e: GetCredentialException) {
                val sha1 = getCertificateSha1()
                val rawMsg = e.errorMessage?.toString() ?: e.localizedMessage ?: e.type
                val isNetworkError = rawMsg.contains("network", ignoreCase = true) ||
                    rawMsg.contains("timeout", ignoreCase = true) ||
                    rawMsg.contains("7:", ignoreCase = true) ||
                    rawMsg.contains("Unable to resolve host", ignoreCase = true)
                val isDevError = rawMsg.contains("10:") || rawMsg.contains("28444") ||
                    rawMsg.contains("DEVELOPER_ERROR", ignoreCase = true) ||
                    rawMsg.contains("Caller not whitelisted", ignoreCase = true) ||
                    rawMsg.contains("12500")
                val msg = when {
                    isNetworkError -> "Network error during Google Sign-In. Check your internet connection and retry."
                    isDevError -> "OAuth config mismatch: register Android OAuth Client for package '$packageName' and SHA-1 '$sha1' in Google Cloud Console (same project as Web Client ID)."
                    else -> "${e.type.substringAfterLast('.')}: $rawMsg (Package '$packageName', SHA-1 '$sha1')"
                }
                Log.e("AUREM_AUTH", "GetCredentialException type=${e.type} msg=$rawMsg", e)
                Toast.makeText(this@MainActivity, "Google Sign-In: $msg", Toast.LENGTH_LONG).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            } catch (e: Exception) {
                val rawMsg = e.localizedMessage ?: "Sign-in could not be completed"
                val isDevError = rawMsg.contains("10:") || rawMsg.contains("28444") || rawMsg.contains("DEVELOPER_ERROR", ignoreCase = true)
                val msg = if (isDevError) {
                    "Google Sign-In configuration: in Google Cloud Console, ensure Android OAuth Client is registered for Package '$packageName' and SHA-1 '${getCertificateSha1()}'."
                } else {
                    rawMsg
                }
                Log.e("AUREM_AUTH", "Sign in error: $rawMsg", e)
                Toast.makeText(this@MainActivity, "Google Sign-In: $msg", Toast.LENGTH_LONG).show()
                runOnUiThread {
                    webView.evaluateJavascript("window.onAuremAuthError && window.onAuremAuthError(${JSONObject.quote(msg)})", null)
                }
            }
        }
    }

    private fun getCertificateSha1(): String {
        return try {
            val packageInfo = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            } else {
                @Suppress("DEPRECATION")
                packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNATURES)
            }
            val signatures = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                packageInfo.signingInfo?.apkContentsSigners
            } else {
                @Suppress("DEPRECATION")
                packageInfo.signatures
            }
            val cert = signatures?.firstOrNull()?.toByteArray() ?: return "unavailable"
            val md = java.security.MessageDigest.getInstance("SHA-1")
            val digest = md.digest(cert)
            digest.joinToString(":") { String.format("%02X", it) }
        } catch (_: Exception) {
            "unavailable"
        }
    }

    private fun isJwtExpired(jwt: String, skewSeconds: Long = 60L): Boolean {
        val payload = parseJwtPayload(jwt)
        val exp = payload.optLong("exp", 0L)
        if (exp <= 0L) return false
        val nowSec = System.currentTimeMillis() / 1000L
        return exp <= (nowSec + skewSeconds)
    }

    private fun parseJwtPayload(jwt: String): JSONObject {
        return try {
            val parts = jwt.split(".")
            if (parts.size >= 2) {
                val payloadB64 = parts[1]
                val decodedBytes = android.util.Base64.decode(payloadB64, android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING)
                JSONObject(String(decodedBytes, Charsets.UTF_8))
            } else {
                JSONObject()
            }
        } catch (e: Exception) {
            Log.w("AUREM_AUTH", "Failed to parse JWT payload", e)
            JSONObject()
        }
    }

    fun performSignOut() {
        lifecycleScope.launch {
            try {
                val credentialManager = CredentialManager.create(this@MainActivity)
                credentialManager.clearCredentialState(ClearCredentialStateRequest())
            } catch (e: Exception) {
                Log.w("AUREM_AUTH", "Error clearing credential state", e)
            }
            if (::ownerAccessManager.isInitialized) {
                ownerAccessManager.revokeClientSessionAsync()
            }
            saveAuthState(false, "", "", "")
            notifyAuthChanged(false, "", "", "")
            recheckOwnerAccess("google_signout")
            Toast.makeText(this@MainActivity, "Signed out of Google account", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!pendingNotebookCapturePath.isNullOrBlank()) {
            outState.putString("pending_nb_capture_path", pendingNotebookCapturePath)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        pendingNotebookCapturePath = savedInstanceState?.getString("pending_nb_capture_path")
        AuremReminderManager.ensureChannel(applicationContext)
        captureAndDispatchReminderIntent(intent)
        credentialManager = CredentialManager.create(this)
        ownerAccessManager = OwnerAccessManager(
            context = applicationContext,
            silentTokenRefresher = { force -> refreshGoogleIdTokenBlockingForOwnerCheck(force) }
        )
        rsoftLiveSessionManager = RSoftLiveSessionManager(
            provider = UnconfiguredRSoftLivePriceProvider()
        )
        appUpdaterManager = AppUpdaterManager(applicationContext).apply {
            onStateChanged = { stateJson ->
                runOnUiThread {
                    if (::webView.isInitialized && isWebPageFinished) {
                        webView.evaluateJavascript(
                            "window.onAuremUpdateStateChanged && window.onAuremUpdateStateChanged($stateJson)",
                            null
                        )
                    }
                }
            }
        }
        scanSoundPlayer = ScanSoundPlayer(applicationContext)
        val appVerName = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "1.0"
        } catch (_: Exception) {
            "1.0"
        }
        auremLogRecorder = AuremLogRecorder(
            baseDir = filesDir,
            appVersion = appVerName
        ).also { it.installUncaughtExceptionHandler() }
        auremLogRecorder.record("INFO", "KT", "lifecycle", "app_create", detail = "v$appVerName")
        auremAiGateway = AuremAiGateway(
            authEnvelopeProvider = { ownerAccessManager.buildSignedAuthEnvelope() },
            logger = { lvl, op, corrId, durMs, res, errCode, detail ->
                auremLogRecorder.record(lvl, "KT", "ai_gateway", op, corrId, durMs, res, errCode, detail)
            }
        )
        auremAiVoiceManager = AuremAiVoiceManager(
            context = applicationContext,
            onEvent = { event, payloadJson ->
                runOnUiThread {
                    if (::webView.isInitialized && isWebPageFinished) {
                        webView.evaluateJavascript(
                            "window.onAuremAiVoiceEvent && window.onAuremAiVoiceEvent(${JSONObject.quote(event)}, $payloadJson)",
                            null
                        )
                    }
                }
            },
            logger = { lvl, mod, op, res, errCode, detail ->
                auremLogRecorder.record(lvl, "KT", mod, op, "", -1L, res, errCode, detail)
            }
        )
        AuremFirebaseMessagingService.attachActivity(this) { getGoogleIdToken() }
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            if (cm != null) {
                val req = NetworkRequest.Builder()
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build()
                cm.registerNetworkCallback(req, ownerNetworkCallback)
                connectivityManager = cm
                networkCallbackRegistered = true
            }
        } catch (e: Exception) {
            Log.w("AUREM_OWNER", "NetworkCallback registration unavailable: ${e.message}")
        }
        recheckOwnerAccess("startup")
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)

        ViewCompat.setOnApplyWindowInsetsListener(findViewById(android.R.id.content)) { view, insets ->
            val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(systemBars.left, systemBars.top, systemBars.right, systemBars.bottom)
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                isWebPageFinished = true
                // Initialize auth and owner access state in JavaScript once the page is ready
                val authJson = getSignedInUserJson()
                val ownerJson = getOwnerAccessStateJson()
                val updateJson = getAppUpdateStateJson()
                view?.evaluateJavascript("window.onAuremAuthChanged && window.onAuremAuthChanged($authJson)", null)
                view?.evaluateJavascript("window.onAuremOwnerAccessChanged && window.onAuremOwnerAccessChanged($ownerJson)", null)
                view?.evaluateJavascript("window.onAuremUpdateStateChanged && window.onAuremUpdateStateChanged($updateJson)", null)
                view?.evaluateJavascript("window.onAuremScannerSoundChanged && window.onAuremScannerSoundChanged(${isScannerSoundEnabled()})", null)
                if (::appUpdaterManager.isInitialized) {
                    appUpdaterManager.maybeAutoCheckOnStartup()
                }
                val pendingScript = pendingNotebookCaptureJsScript
                pendingNotebookCaptureJsScript = null
                if (!pendingScript.isNullOrBlank()) {
                    view?.evaluateJavascript(pendingScript, null)
                }
                val remMod = pendingReminderModule
                val remRef = pendingReminderRefId.orEmpty()
                if (!remMod.isNullOrBlank()) {
                    pendingReminderModule = null
                    pendingReminderRefId = null
                    view?.evaluateJavascript(
                        "window.auremOpenReminderTarget && window.auremOpenReminderTarget(${JSONObject.quote(remMod)}, ${JSONObject.quote(remRef)})",
                        null
                    )
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("AUREM")
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok) { _, _ -> result?.confirm() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }

            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("AUREM")
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok) { _, _ -> result?.confirm() }
                    .setNegativeButton(android.R.string.cancel) { _, _ -> result?.cancel() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                val requested = request.resources
                if (requested.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA)
                        == PackageManager.PERMISSION_GRANTED
                    ) {
                        request.grant(request.resources)
                    } else {
                        pendingPermissionRequest = request
                        cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    }
                } else {
                    request.grant(request.resources)
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (filePathCallback == null) return false
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback

                val acceptTypes = fileChooserParams?.acceptTypes.orEmpty().map { it.trim() }.filter { it.isNotEmpty() }
                val acceptsAnyFile = acceptTypes.isEmpty() || acceptTypes.any { it == "*/*" || it.contains("zip", ignoreCase = true) || it.contains("json", ignoreCase = true) }
                val intent = if (acceptsAnyFile) {
                    Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        if (fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                        }
                    }
                } else {
                    fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }

                try {
                    filePickerLauncher.launch(intent)
                } catch (e: Exception) {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = null
                    android.widget.Toast.makeText(
                        this@MainActivity,
                        "Could not open the Android file picker: ${e.message ?: "unknown error"}",
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                    return false
                }
                return true
            }
        }

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            allowContentAccess = true
            loadsImagesAutomatically = true
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        // Expose Native Android Bridge to JavaScript
        webView.addJavascriptInterface(AUREMAndroidBridge(this), "AUREMNative")

        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        captureAndDispatchReminderIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        if (::auremLogRecorder.isInitialized) {
            auremLogRecorder.record("INFO", "KT", "lifecycle", "app_resume")
        }
        if (::ownerAccessManager.isInitialized) {
            recheckOwnerAccess("resume")
            ownerCheckHandler.removeCallbacks(ownerPeriodicCheck)
            if (ownerAccessManager.isEnforcementActive()) {
                ownerCheckHandler.postDelayed(ownerPeriodicCheck, 45_000L)
            }
        }
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.onResume()
        }
    }

    override fun onPause() {
        if (::auremLogRecorder.isInitialized) {
            auremLogRecorder.record("INFO", "KT", "lifecycle", "app_pause")
        }
        ownerCheckHandler.removeCallbacks(ownerPeriodicCheck)
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.onPause()
        }
        super.onPause()
    }

    override fun onDestroy() {
        if (::auremLogRecorder.isInitialized) {
            auremLogRecorder.record("INFO", "KT", "lifecycle", "app_destroy")
        }
        ownerCheckHandler.removeCallbacksAndMessages(null)
        if (::auremAiVoiceManager.isInitialized) {
            auremAiVoiceManager.shutdown()
        }
        if (::rsoftLiveSessionManager.isInitialized) {
            rsoftLiveSessionManager.shutdown()
        }
        if (::scanSoundPlayer.isInitialized) {
            scanSoundPlayer.shutdown()
        }
        AuremFirebaseMessagingService.detachActivity(this)
        if (networkCallbackRegistered) {
            try {
                connectivityManager?.unregisterNetworkCallback(ownerNetworkCallback)
            } catch (_: Exception) {
            }
            networkCallbackRegistered = false
        }
        super.onDestroy()
    }
}
