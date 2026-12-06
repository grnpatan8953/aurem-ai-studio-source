package com.aurem.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Manages checking public GitHub Releases (https://github.com/grnpatan8953/aurem-android-releases),
 * background download with progress/cancellation/retry, cryptographic verification, and
 * Android PackageInstaller launch via FileProvider.
 */
class AppUpdaterManager(
    context: Context,
    private val httpClient: UpdateHttpClient = DefaultUpdateHttpClient(),
    private val identityProvider: () -> AppUpdateVerifier.InstalledAppIdentity = {
        AppUpdateVerifier.readInstalledAppIdentity(context.applicationContext)
    },
    private val archiveReader: (File) -> AppUpdateVerifier.ApkArchiveMetadata? = { file ->
        AppUpdateVerifier.readApkArchiveMetadata(context.applicationContext, file)
    }
) {

    interface UpdateHttpClient {
        data class TextResponse(val code: Int, val body: String)
        data class DownloadResult(val bytesWritten: Long, val cancelled: Boolean)

        @Throws(IOException::class)
        fun fetchText(url: String): TextResponse

        @Throws(IOException::class)
        fun downloadToFile(
            url: String,
            destination: File,
            isCancelled: () -> Boolean,
            onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit
        ): DownloadResult
    }

    class DefaultUpdateHttpClient : UpdateHttpClient {
        override fun fetchText(url: String): UpdateHttpClient.TextResponse {
            val conn = openSafeHttpsConnection(url, "application/vnd.github+json")
            return try {
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                UpdateHttpClient.TextResponse(code, text)
            } finally {
                conn.disconnect()
            }
        }

        override fun downloadToFile(
            url: String,
            destination: File,
            isCancelled: () -> Boolean,
            onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit
        ): UpdateHttpClient.DownloadResult {
            val conn = openSafeHttpsConnection(url, "application/octet-stream")
            return try {
                val code = conn.responseCode
                if (code !in 200..299) {
                    throw IOException("Download server returned HTTP $code")
                }
                val totalBytes = conn.contentLengthLong.coerceAtLeast(0L)
                var downloaded = 0L
                var lastNotifyMs = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(destination).use { output ->
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            if (isCancelled()) {
                                return UpdateHttpClient.DownloadResult(downloaded, cancelled = true)
                            }
                            val read = input.read(buffer)
                            if (read <= 0) break
                            output.write(buffer, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - lastNotifyMs >= 120L || (totalBytes > 0L && downloaded >= totalBytes)) {
                                lastNotifyMs = now
                                onProgress(downloaded, totalBytes)
                            }
                        }
                        output.flush()
                    }
                }
                UpdateHttpClient.DownloadResult(downloaded, cancelled = isCancelled())
            } finally {
                conn.disconnect()
            }
        }

        private fun openSafeHttpsConnection(initialUrl: String, acceptHeader: String): HttpURLConnection {
            var currentUrl = initialUrl
            repeat(6) {
                if (!UpdateReleaseParser.isSafeHttpsUrl(currentUrl)) {
                    throw IOException("Blocked non-HTTPS update URL")
                }
                val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 15_000
                    readTimeout = 30_000
                    requestMethod = "GET"
                    setRequestProperty("Accept", acceptHeader)
                    setRequestProperty("User-Agent", "AUREM-Android-Updater/1.0")
                }
                val code = conn.responseCode
                if (code in listOf(301, 302, 303, 307, 308)) {
                    val location = conn.getHeaderField("Location")?.trim().orEmpty()
                    conn.disconnect()
                    if (location.isEmpty()) throw IOException("Empty redirect URL")
                    val resolved = URL(URL(currentUrl), location).toString()
                    if (!UpdateReleaseParser.isSafeHttpsUrl(resolved)) {
                        throw IOException("Blocked insecure HTTP redirect")
                    }
                    currentUrl = resolved
                } else {
                    return conn
                }
            }
            throw IOException("Too many redirects while contacting update server")
        }
    }

    enum class Status {
        IDLE,
        CHECKING,
        UP_TO_DATE,
        UPDATE_AVAILABLE,
        DOWNLOADING,
        VERIFYING,
        PERMISSION_REQUIRED,
        READY_TO_INSTALL,
        ERROR
    }

    data class UpdaterState(
        val status: Status = Status.IDLE,
        val installedPackageId: String = UpdateReleaseParser.TARGET_PACKAGE_ID,
        val installedVersionName: String = "1.0.0",
        val installedVersionCode: Long = 1L,
        val installedSignerSha256: String = "",
        val release: UpdateReleaseParser.PublishedReleaseInfo? = null,
        val downloadedBytes: Long = 0L,
        val totalBytes: Long = 0L,
        val downloadPercent: Int = 0,
        val message: String = "",
        val isAutoCheck: Boolean = false,
        val dismissedLater: Boolean = false,
        val canRetry: Boolean = false,
        val canCancel: Boolean = false,
        val verifiedApkPath: String? = null
    ) {
        fun toJson(): String {
            val obj = JSONObject()
                .put("status", status.name)
                .put("installedPackageId", installedPackageId)
                .put("installedVersionName", installedVersionName)
                .put("installedVersionCode", installedVersionCode)
                .put("installedSignerSha256", installedSignerSha256)
                .put("latestVersionName", release?.versionName ?: "")
                .put("latestVersionCode", release?.publishedVersionCode ?: 0L)
                .put("tagName", release?.tagName ?: "")
                .put("releaseNotes", release?.releaseNotes ?: "")
                .put("apkSizeBytes", release?.apkSizeBytes ?: 0L)
                .put("apkDownloadUrl", release?.apkDownloadUrl ?: "")
                .put("expectedSha256", release?.expectedSha256 ?: "")
                .put("htmlUrl", release?.htmlUrl ?: UpdateReleaseParser.GITHUB_RELEASES_PAGE_URL)
                .put("downloadedBytes", downloadedBytes)
                .put("totalBytes", totalBytes)
                .put("downloadPercent", downloadPercent)
                .put("message", message)
                .put("isAutoCheck", isAutoCheck)
                .put("dismissedLater", dismissedLater)
                .put("canRetry", canRetry)
                .put("canCancel", canCancel)
                .put("hasVerifiedApk", !verifiedApkPath.isNullOrBlank())
            return obj.toString()
        }
    }

    companion object {
        private const val TAG = "AUREM_UPDATER"
        private const val PREFS_NAME = "aurem_updater_prefs"
        private const val KEY_LAST_AUTO_CHECK_MS = "last_auto_check_ms"
        private const val KEY_DISMISSED_VERSION_CODE = "dismissed_version_code"
        const val AUTO_CHECK_INTERVAL_MS = 12L * 60L * 60L * 1000L
    }

    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val cancelDownloadFlag = AtomicBoolean(false)
    private val inFlightOp = AtomicBoolean(false)
    private val stateRef = AtomicReference<UpdaterState>()

    @Volatile
    var onStateChanged: ((String) -> Unit)? = null

    init {
        val id = runCatching { identityProvider() }.getOrElse {
            AppUpdateVerifier.InstalledAppIdentity(
                packageId = UpdateReleaseParser.TARGET_PACKAGE_ID,
                versionCode = 1L,
                versionName = "1.0.0",
                signerSha256List = emptyList()
            )
        }
        val formattedSigner = id.signerSha256List.firstOrNull()
            ?.let { AppUpdateVerifier.formatColonFingerprint(it) }
            .orEmpty()
        stateRef.set(
            UpdaterState(
                status = Status.IDLE,
                installedPackageId = id.packageId,
                installedVersionName = id.versionName,
                installedVersionCode = id.versionCode,
                installedSignerSha256 = formattedSigner
            )
        )
    }

    fun getStateSnapshot(): UpdaterState = stateRef.get()

    fun getStateJson(): String = stateRef.get().toJson()

    private fun updateState(transform: (UpdaterState) -> UpdaterState) {
        val next = transform(stateRef.get())
        stateRef.set(next)
        val json = next.toJson()
        onStateChanged?.invoke(json)
    }

    fun maybeAutoCheckOnStartup() {
        val now = System.currentTimeMillis()
        val last = prefs.getLong(KEY_LAST_AUTO_CHECK_MS, 0L)
        if (now - last < AUTO_CHECK_INTERVAL_MS) return
        checkForUpdates(manual = false)
    }

    fun checkForUpdates(manual: Boolean = true) {
        val current = stateRef.get()
        if (current.status == Status.DOWNLOADING || current.status == Status.VERIFYING) {
            onStateChanged?.invoke(current.toJson())
            return
        }
        if (!inFlightOp.compareAndSet(false, true)) {
            onStateChanged?.invoke(current.toJson())
            return
        }

        if (manual) {
            updateState {
                it.copy(
                    status = Status.CHECKING,
                    isAutoCheck = false,
                    message = "Checking GitHub Releases for updates…",
                    canRetry = false,
                    canCancel = false
                )
            }
        }

        ioExecutor.execute {
            try {
                performCheckBlocking(manual)
            } finally {
                inFlightOp.set(false)
            }
        }
    }

    internal fun performCheckBlocking(manual: Boolean) {
        val identity = runCatching { identityProvider() }.getOrElse {
            updateState {
                it.copy(
                    status = Status.ERROR,
                    isAutoCheck = !manual,
                    message = "Unable to read installed app version.",
                    canRetry = true
                )
            }
            return
        }
        val formattedSigner = identity.signerSha256List.firstOrNull()
            ?.let { AppUpdateVerifier.formatColonFingerprint(it) }
            .orEmpty()

        val resp = try {
            httpClient.fetchText(UpdateReleaseParser.GITHUB_API_LATEST_RELEASE_URL)
        } catch (e: Exception) {
            safeLogWarn("Update check failed: ${e.message}")
            if (manual) {
                updateState {
                    it.copy(
                        status = Status.ERROR,
                        installedPackageId = identity.packageId,
                        installedVersionName = identity.versionName,
                        installedVersionCode = identity.versionCode,
                        installedSignerSha256 = formattedSigner,
                        isAutoCheck = false,
                        message = "Could not connect to GitHub Releases. Check your internet connection and retry.",
                        canRetry = true,
                        canCancel = false
                    )
                }
            }
            return
        }

        if (resp.code == 404) {
            prefs.edit().putLong(KEY_LAST_AUTO_CHECK_MS, System.currentTimeMillis()).apply()
            updateState {
                it.copy(
                    status = Status.UP_TO_DATE,
                    installedPackageId = identity.packageId,
                    installedVersionName = identity.versionName,
                    installedVersionCode = identity.versionCode,
                    installedSignerSha256 = formattedSigner,
                    release = null,
                    isAutoCheck = !manual,
                    message = "You are using the latest version",
                    canRetry = false,
                    canCancel = false
                )
            }
            return
        }

        if (resp.code !in 200..299) {
            if (manual) {
                val friendly = if (resp.code == 403 || resp.code == 429) {
                    "GitHub rate limit reached temporarily. Please try again in a few minutes."
                } else {
                    "Update server returned HTTP ${resp.code}. Please try again."
                }
                updateState {
                    it.copy(
                        status = Status.ERROR,
                        isAutoCheck = false,
                        message = friendly,
                        canRetry = true,
                        canCancel = false
                    )
                }
            }
            return
        }

        prefs.edit().putLong(KEY_LAST_AUTO_CHECK_MS, System.currentTimeMillis()).apply()

        var parsedOutcome = UpdateReleaseParser.parseGitHubLatestReleaseJson(resp.body)
        if (parsedOutcome is UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable) {
            var release = parsedOutcome.release
            if (release.expectedSha256.isNullOrBlank() && !release.checksumAssetUrl.isNullOrBlank()) {
                val shaText = runCatching {
                    val shaResp = httpClient.fetchText(release.checksumAssetUrl!!)
                    if (shaResp.code in 200..299) {
                        UpdateReleaseParser.parseSha256ChecksumText(shaResp.body)
                    } else null
                }.getOrNull()
                if (!shaText.isNullOrBlank()) {
                    release = release.copy(expectedSha256 = shaText)
                }
            }
            parsedOutcome = UpdateReleaseParser.evaluateVersionEligibility(
                release = release,
                installedVersionCode = identity.versionCode,
                installedVersionName = identity.versionName
            )
        }

        when (parsedOutcome) {
            is UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable -> {
                val rel = parsedOutcome.release
                val dismissedCode = prefs.getLong(KEY_DISMISSED_VERSION_CODE, -1L)
                val isDismissedLater = !manual && (rel.publishedVersionCode != null && rel.publishedVersionCode == dismissedCode)
                updateState {
                    it.copy(
                        status = Status.UPDATE_AVAILABLE,
                        installedPackageId = identity.packageId,
                        installedVersionName = identity.versionName,
                        installedVersionCode = identity.versionCode,
                        installedSignerSha256 = formattedSigner,
                        release = rel,
                        downloadedBytes = 0L,
                        totalBytes = rel.apkSizeBytes,
                        downloadPercent = 0,
                        message = "A newer version of AUREM is available.",
                        isAutoCheck = !manual,
                        dismissedLater = isDismissedLater,
                        canRetry = false,
                        canCancel = false
                    )
                }
            }
            is UpdateReleaseParser.ReleaseCheckOutcome.UpToDate -> {
                updateState {
                    it.copy(
                        status = Status.UP_TO_DATE,
                        installedPackageId = identity.packageId,
                        installedVersionName = identity.versionName,
                        installedVersionCode = identity.versionCode,
                        installedSignerSha256 = formattedSigner,
                        release = null,
                        isAutoCheck = !manual,
                        dismissedLater = false,
                        message = parsedOutcome.message,
                        canRetry = false,
                        canCancel = false
                    )
                }
            }
            is UpdateReleaseParser.ReleaseCheckOutcome.NoPublishedRelease -> {
                updateState {
                    it.copy(
                        status = Status.UP_TO_DATE,
                        installedPackageId = identity.packageId,
                        installedVersionName = identity.versionName,
                        installedVersionCode = identity.versionCode,
                        installedSignerSha256 = formattedSigner,
                        release = null,
                        isAutoCheck = !manual,
                        dismissedLater = false,
                        message = "You are using the latest version",
                        canRetry = false,
                        canCancel = false
                    )
                }
            }
            is UpdateReleaseParser.ReleaseCheckOutcome.Error -> {
                if (manual) {
                    updateState {
                        it.copy(
                            status = Status.ERROR,
                            installedPackageId = identity.packageId,
                            installedVersionName = identity.versionName,
                            installedVersionCode = identity.versionCode,
                            installedSignerSha256 = formattedSigner,
                            isAutoCheck = false,
                            message = parsedOutcome.message,
                            canRetry = true,
                            canCancel = false
                        )
                    }
                }
            }
        }
    }

    fun dismissForLater() {
        val code = stateRef.get().release?.publishedVersionCode ?: return
        prefs.edit().putLong(KEY_DISMISSED_VERSION_CODE, code).apply()
        updateState { it.copy(dismissedLater = true) }
    }

    fun cancelDownload() {
        cancelDownloadFlag.set(true)
    }

    fun startDownloadAndPrepareInstall(activity: Activity? = null) {
        val current = stateRef.get()
        val release = current.release ?: run {
            updateState {
                it.copy(status = Status.ERROR, message = "No verified update metadata loaded. Check for updates again.", canRetry = true)
            }
            return
        }
        val expectedVer = release.publishedVersionCode
        if (expectedVer == null || expectedVer <= current.installedVersionCode) {
            updateState {
                it.copy(status = Status.UP_TO_DATE, message = "You are using the latest version", canRetry = false)
            }
            return
        }

        // Reuse already downloaded & verified APK if present and valid
        val existingPath = current.verifiedApkPath
        if (!existingPath.isNullOrBlank()) {
            val existingFile = File(existingPath)
            if (existingFile.exists() && isVerifiedApkStillValid(existingFile, release)) {
                if (activity != null) {
                    launchInstallerOrRequestPermission(activity, existingFile, release)
                }
                return
            }
        }

        if (!inFlightOp.compareAndSet(false, true)) {
            onStateChanged?.invoke(current.toJson())
            return
        }
        cancelDownloadFlag.set(false)

        updateState {
            it.copy(
                status = Status.DOWNLOADING,
                downloadedBytes = 0L,
                totalBytes = release.apkSizeBytes,
                downloadPercent = 0,
                message = "Downloading AUREM ${release.versionName}…",
                isAutoCheck = false,
                canRetry = false,
                canCancel = true
            )
        }

        ioExecutor.execute {
            try {
                performDownloadAndVerifyBlocking(release, activity)
            } finally {
                inFlightOp.set(false)
            }
        }
    }

    internal fun performDownloadAndVerifyBlocking(
        release: UpdateReleaseParser.PublishedReleaseInfo,
        activity: Activity? = null
    ) {
        val updatesDir = File(appContext.filesDir, "updates").apply { mkdirs() }
        // Clean previous staged/cached APKs inside files/updates only (never touches IndexedDB)
        updatesDir.listFiles()?.forEach { oldFile ->
            if (oldFile.isFile) oldFile.delete()
        }

        val tmpFile = File(updatesDir, "app-release.apk.tmp")
        val dlResult = try {
            httpClient.downloadToFile(
                url = release.apkDownloadUrl,
                destination = tmpFile,
                isCancelled = { cancelDownloadFlag.get() },
                onProgress = { downloaded, total ->
                    val denom = if (total > 0L) total else release.apkSizeBytes
                    val pct = if (denom > 0L) ((downloaded * 100L) / denom).toInt().coerceIn(0, 99) else 0
                    updateState {
                        it.copy(
                            status = Status.DOWNLOADING,
                            downloadedBytes = downloaded,
                            totalBytes = denom,
                            downloadPercent = pct,
                            message = "Downloading AUREM ${release.versionName}… $pct%",
                            canCancel = true,
                            canRetry = false
                        )
                    }
                }
            )
        } catch (e: Exception) {
            tmpFile.delete()
            safeLogWarn("APK download failed: ${e.message}")
            updateState {
                it.copy(
                    status = Status.ERROR,
                    downloadedBytes = 0L,
                    downloadPercent = 0,
                    message = "Download interrupted (${e.message ?: "network error"}). Tap Retry to try again.",
                    canRetry = true,
                    canCancel = false,
                    verifiedApkPath = null
                )
            }
            return
        }

        if (dlResult.cancelled || cancelDownloadFlag.get()) {
            tmpFile.delete()
            updateState {
                it.copy(
                    status = Status.UPDATE_AVAILABLE,
                    downloadedBytes = 0L,
                    downloadPercent = 0,
                    message = "Download cancelled.",
                    canRetry = false,
                    canCancel = false,
                    verifiedApkPath = null
                )
            }
            return
        }

        updateState {
            it.copy(
                status = Status.VERIFYING,
                downloadedBytes = dlResult.bytesWritten,
                totalBytes = maxOf(it.totalBytes, dlResult.bytesWritten),
                downloadPercent = 100,
                message = "Verifying APK checksum, package ID, and signing certificate…",
                canCancel = false,
                canRetry = false
            )
        }

        val identity = runCatching { identityProvider() }.getOrElse {
            tmpFile.delete()
            updateState {
                it.copy(
                    status = Status.ERROR,
                    message = "Unable to verify installed app certificate.",
                    canRetry = true,
                    verifiedApkPath = null
                )
            }
            return
        }

        val archiveMeta = archiveReader(tmpFile)
        val verification = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = tmpFile,
            expectedSha256 = release.expectedSha256,
            expectedPackageId = UpdateReleaseParser.TARGET_PACKAGE_ID,
            installedPackageId = identity.packageId,
            installedVersionCode = identity.versionCode,
            expectedPublishedVersionCode = release.publishedVersionCode,
            installedSignerSha256List = identity.signerSha256List,
            archiveMeta = archiveMeta
        )

        when (verification) {
            is AppUpdateVerifier.VerificationResult.Invalid -> {
                tmpFile.delete()
                safeLogError("Update verification rejected APK: ${verification.reason}", null)
                updateState {
                    it.copy(
                        status = Status.ERROR,
                        downloadedBytes = 0L,
                        downloadPercent = 0,
                        message = verification.reason,
                        canRetry = true,
                        canCancel = false,
                        verifiedApkPath = null
                    )
                }
            }
            is AppUpdateVerifier.VerificationResult.Valid -> {
                val targetFile = File(updatesDir, "aurem-update-v${verification.metadata.versionCode}.apk")
                if (targetFile.exists()) targetFile.delete()
                if (!tmpFile.renameTo(targetFile)) {
                    tmpFile.copyTo(targetFile, overwrite = true)
                    tmpFile.delete()
                }
                if (activity != null) {
                    launchInstallerOrRequestPermission(activity, targetFile, release)
                } else {
                    updateState {
                        it.copy(
                            status = Status.READY_TO_INSTALL,
                            verifiedApkPath = targetFile.absolutePath,
                            downloadPercent = 100,
                            message = "Verified update ready to install.",
                            canRetry = false,
                            canCancel = false
                        )
                    }
                }
            }
        }
    }

    private fun isVerifiedApkStillValid(
        apkFile: File,
        release: UpdateReleaseParser.PublishedReleaseInfo
    ): Boolean {
        val identity = runCatching { identityProvider() }.getOrNull() ?: return false
        val archiveMeta = archiveReader(apkFile)
        val verification = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = release.expectedSha256,
            expectedPackageId = UpdateReleaseParser.TARGET_PACKAGE_ID,
            installedPackageId = identity.packageId,
            installedVersionCode = identity.versionCode,
            expectedPublishedVersionCode = release.publishedVersionCode,
            installedSignerSha256List = identity.signerSha256List,
            archiveMeta = archiveMeta
        )
        return verification is AppUpdateVerifier.VerificationResult.Valid
    }

    fun resumeInstallAfterPermissionResult(activity: Activity) {
        val current = stateRef.get()
        val path = current.verifiedApkPath ?: return
        val release = current.release ?: return
        val file = File(path)
        if (!file.exists() || !isVerifiedApkStillValid(file, release)) {
            file.delete()
            updateState {
                it.copy(
                    status = Status.ERROR,
                    verifiedApkPath = null,
                    message = "Verified update file expired or changed. Please download again.",
                    canRetry = true
                )
            }
            return
        }
        launchInstallerOrRequestPermission(activity, file, release)
    }

    fun launchInstallerOrRequestPermission(
        activity: Activity,
        apkFile: File,
        release: UpdateReleaseParser.PublishedReleaseInfo
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            updateState {
                it.copy(
                    status = Status.PERMISSION_REQUIRED,
                    verifiedApkPath = apkFile.absolutePath,
                    downloadPercent = 100,
                    message = "Allow AUREM to install app updates in Android Settings, then return to continue installation.",
                    canRetry = false,
                    canCancel = false
                )
            }
            return
        }

        try {
            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.fileprovider",
                apkFile
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            updateState {
                it.copy(
                    status = Status.READY_TO_INSTALL,
                    verifiedApkPath = apkFile.absolutePath,
                    downloadPercent = 100,
                    message = "Opening Android installer for AUREM ${release.versionName}…",
                    canRetry = false,
                    canCancel = false
                )
            }
            activity.runOnUiThread {
                activity.startActivity(intent)
            }
        } catch (e: Exception) {
            safeLogError("Failed to launch Android package installer", e)
            updateState {
                it.copy(
                    status = Status.ERROR,
                    message = "Could not launch the Android package installer: ${e.message ?: "unknown error"}",
                    canRetry = true,
                    canCancel = false
                )
            }
        }
    }

    fun buildManageUnknownSourcesPackageUriString(packageName: String): String = "package:$packageName"

    fun buildManageUnknownSourcesIntent(context: Context): Intent {
        return Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
            data = Uri.parse(buildManageUnknownSourcesPackageUriString(context.packageName))
        }
    }

    private fun safeLogWarn(message: String) {
        try {
            Log.w(TAG, message)
        } catch (_: Throwable) {
        }
    }

    private fun safeLogError(message: String, error: Throwable?) {
        try {
            if (error != null) Log.e(TAG, message, error) else Log.e(TAG, message)
        } catch (_: Throwable) {
        }
    }
}
