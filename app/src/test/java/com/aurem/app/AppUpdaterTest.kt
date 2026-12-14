package com.aurem.app

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.provider.Settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

class AppUpdaterTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val signerCertA = "04690b2b5614d49a8991d8f0cc1363eb2b46ec093254f3e3aa4761674cc62f20"
    private val signerCertEvil = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

    @Test
    fun parseGitHubReleaseExtractsDownloadUrlVersionCodeNotesAndSha256() {
        val sampleApkBytes = ByteArray(2048) { (it % 127).toByte() }
        val expectedSha = AppUpdateVerifier.bytesToSha256Hex(sampleApkBytes)
        val json = """
            {
              "tag_name": "v1.3.0",
              "name": "AUREM v1.3.0",
              "draft": false,
              "prerelease": false,
              "html_url": "https://github.com/grnpatan8953/aurem-android-releases/releases/tag/v1.3.0",
              "published_at": "2026-12-05T08:00:00Z",
              "body": "### What's New\n- Faster barcode sheet export\n- Fixed minor floor walk UI glitch\n\nVersion Code: 4\nSHA-256: $expectedSha",
              "assets": [
                {
                  "name": "app-release.apk",
                  "size": 2048,
                  "browser_download_url": "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v1.3.0/app-release.apk",
                  "digest": "sha256:$expectedSha"
                }
              ]
            }
        """.trimIndent()

        val parsed = UpdateReleaseParser.parseGitHubLatestReleaseJson(json)
        assertTrue(parsed is UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable)
        val rel = (parsed as UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable).release
        assertEquals("1.3.0", rel.versionName)
        assertEquals(4L, rel.publishedVersionCode)
        assertEquals(expectedSha, rel.expectedSha256)
        assertEquals(
            "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v1.3.0/app-release.apk",
            rel.apkDownloadUrl
        )
        assertTrue(rel.releaseNotes.contains("Faster barcode sheet export"))
        assertFalse(rel.releaseNotes.contains(expectedSha))

        val eligible = UpdateReleaseParser.evaluateVersionEligibility(rel, 3L, "1.2.0")
        assertTrue(eligible is UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable)
    }

    @Test
    fun cleanReleaseNotesPreservesWhatsNewAndStripsWorkflowMetadata() {
        val sampleSha = "c".repeat(64)
        val workflowBody = """
            AUREM Android release update.

            versionCode: 12
            versionName: 1.2.12
            packageId: com.aurem.app.zvgsxn
            SHA-256: $sampleSha

            ## What's New
            - Added Interactive Guided Tutorials inside AUREM.
            - Added live English and ગુજરાતી language switching.
        """.trimIndent()

        val cleaned = UpdateReleaseParser.cleanReleaseNotes(workflowBody)
        assertTrue(cleaned.contains("## What's New"))
        assertTrue(cleaned.contains("Added Interactive Guided Tutorials inside AUREM."))
        assertTrue(cleaned.contains("ગુજરાતી"))
        assertFalse(cleaned.contains("versionCode:"))
        assertFalse(cleaned.contains("packageId:"))
        assertFalse(cleaned.contains(sampleSha))
    }

    @Test
    fun versionComparisonPreventsEqualAndDowngradeUpdates() {
        val rel = UpdateReleaseParser.PublishedReleaseInfo(
            tagName = "v9.9.9",
            versionName = "9.9.9",
            publishedVersionCode = 3L,
            releaseNotes = "Re-tagged",
            apkDownloadUrl = "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v9.9.9/app-release.apk",
            apkAssetName = "app-release.apk",
            apkSizeBytes = 2048L,
            expectedSha256 = "0".repeat(64),
            checksumAssetUrl = null,
            htmlUrl = UpdateReleaseParser.GITHUB_RELEASES_PAGE_URL,
            publishedAt = ""
        )

        val sameBuild = UpdateReleaseParser.evaluateVersionEligibility(rel, 3L, "1.2.0")
        assertTrue(sameBuild is UpdateReleaseParser.ReleaseCheckOutcome.UpToDate)
        assertEquals("You are using the latest version", (sameBuild as UpdateReleaseParser.ReleaseCheckOutcome.UpToDate).message)

        val downgradeBuild = UpdateReleaseParser.evaluateVersionEligibility(rel, 5L, "2.0.0")
        assertTrue(downgradeBuild is UpdateReleaseParser.ReleaseCheckOutcome.UpToDate)
    }

    @Test
    fun handlesNotFoundDraftPrereleaseConflictingChecksumsAndMissingAssetsSafely() {
        val notFound = UpdateReleaseParser.parseGitHubLatestReleaseJson("""{"message":"Not Found"}""")
        assertTrue(notFound is UpdateReleaseParser.ReleaseCheckOutcome.NoPublishedRelease)

        val draft = UpdateReleaseParser.parseGitHubLatestReleaseJson(
            """{"tag_name":"v1.3.0","draft":true,"prerelease":false,"assets":[]}"""
        )
        assertTrue(draft is UpdateReleaseParser.ReleaseCheckOutcome.NoPublishedRelease)

        val missingAsset = UpdateReleaseParser.parseGitHubLatestReleaseJson(
            """
            {
              "tag_name": "v1.3.0",
              "draft": false,
              "prerelease": false,
              "body": "Version Code: 4\nSHA-256: ${"a".repeat(64)}",
              "assets": [
                {
                  "name": "other.apk",
                  "size": 1000,
                  "browser_download_url": "https://example.com/other.apk"
                }
              ]
            }
            """.trimIndent()
        )
        assertTrue(missingAsset is UpdateReleaseParser.ReleaseCheckOutcome.Error)

        val conflict = UpdateReleaseParser.parseGitHubLatestReleaseJson(
            """
            {
              "tag_name": "v1.3.0",
              "draft": false,
              "prerelease": false,
              "body": "Version Code: 4\nSHA-256: ${"a".repeat(64)}",
              "assets": [
                {
                  "name": "app-release.apk",
                  "size": 2048,
                  "browser_download_url": "https://example.com/app-release.apk",
                  "digest": "sha256:${"b".repeat(64)}"
                }
              ]
            }
            """.trimIndent()
        )
        assertTrue(conflict is UpdateReleaseParser.ReleaseCheckOutcome.Error)
        assertFalse(UpdateReleaseParser.isSafeHttpsUrl("http://github.com/a/b.apk"))
    }

    @Test
    fun apkVerifierRejectsTamperedShaWrongPackageDowngradeInvalidArchiveAndWrongSigner() {
        val apkFile = tempFolder.newFile("candidate.apk")
        val content = ByteArray(4096) { (it * 7 % 251).toByte() }
        apkFile.writeBytes(content)
        val validSha = AppUpdateVerifier.sha256Hex(apkFile)

        val validMeta = AppUpdateVerifier.ApkArchiveMetadata(
            packageId = "com.aurem.app.zvgsxn",
            versionCode = 4L,
            versionName = "1.3.0",
            signerSha256List = listOf(signerCertA)
        )

        // 1. Valid passes
        val ok = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = validSha,
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 3L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = validMeta
        )
        assertTrue(ok is AppUpdateVerifier.VerificationResult.Valid)

        // 2. Corrupted SHA-256 rejected
        val badSha = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = "f".repeat(64),
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 3L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = validMeta
        )
        assertTrue(badSha is AppUpdateVerifier.VerificationResult.Invalid)
        assertTrue((badSha as AppUpdateVerifier.VerificationResult.Invalid).reason.contains("SHA-256"))

        // 3. Corrupted/unreadable APK rejected
        val nullArchive = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = validSha,
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 3L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = null
        )
        assertTrue(nullArchive is AppUpdateVerifier.VerificationResult.Invalid)

        // 4. Wrong package ID rejected
        val wrongPkg = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = validSha,
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 3L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = validMeta.copy(packageId = "com.fake.aurem")
        )
        assertTrue(wrongPkg is AppUpdateVerifier.VerificationResult.Invalid)
        assertTrue((wrongPkg as AppUpdateVerifier.VerificationResult.Invalid).reason.contains("package ID"))

        // 5. Downgrade rejected
        val downgrade = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = validSha,
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 4L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = validMeta
        )
        assertTrue(downgrade is AppUpdateVerifier.VerificationResult.Invalid)
        assertTrue((downgrade as AppUpdateVerifier.VerificationResult.Invalid).reason.contains("downgrade"))

        // 6. Wrong signing certificate rejected
        val badSigner = AppUpdateVerifier.verifyDownloadedApkMetadata(
            apkFile = apkFile,
            expectedSha256 = validSha,
            expectedPackageId = "com.aurem.app.zvgsxn",
            installedPackageId = "com.aurem.app.zvgsxn",
            installedVersionCode = 3L,
            expectedPublishedVersionCode = 4L,
            installedSignerSha256List = listOf(signerCertA),
            archiveMeta = validMeta.copy(signerSha256List = listOf(signerCertEvil))
        )
        assertTrue(badSigner is AppUpdateVerifier.VerificationResult.Invalid)
        assertTrue((badSigner as AppUpdateVerifier.VerificationResult.Invalid).reason.contains("Signing certificate"))
    }

    @Test
    fun updaterManagerHandles404NetworkRetryCompanionChecksumCancelAndVerifiedStage() {
        val fakeCtx = FakeUpdaterContext(tempFolder.newFolder("app_files"))
        val apkBytes = ByteArray(3072) { (it % 97).toByte() }
        val apkSha = AppUpdateVerifier.bytesToSha256Hex(apkBytes)
        val checksRun = AtomicInteger(0)
        var simulateCancel = false
        var simulateNetworkFailure = true

        val mockHttp = object : AppUpdaterManager.UpdateHttpClient {
            override fun fetchText(url: String): AppUpdaterManager.UpdateHttpClient.TextResponse {
                val n = checksRun.incrementAndGet()
                if (url.endsWith("app-release.apk.sha256")) {
                    return AppUpdaterManager.UpdateHttpClient.TextResponse(200, "$apkSha  app-release.apk\n")
                }
                if (n == 1) {
                    return AppUpdaterManager.UpdateHttpClient.TextResponse(404, """{"message":"Not Found"}""")
                }
                if (simulateNetworkFailure) {
                    simulateNetworkFailure = false
                    throw IOException("Simulated timeout")
                }
                val body = """
                    {
                      "tag_name": "v1.3.0",
                      "name": "AUREM v1.3.0",
                      "draft": false,
                      "prerelease": false,
                      "body": "### What's New\n- Auto-updater test release\n\nVersion Code: 4",
                      "assets": [
                        {
                          "name": "app-release.apk",
                          "size": ${apkBytes.size},
                          "browser_download_url": "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v1.3.0/app-release.apk"
                        },
                        {
                          "name": "app-release.apk.sha256",
                          "size": 128,
                          "browser_download_url": "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v1.3.0/app-release.apk.sha256"
                        }
                      ]
                    }
                """.trimIndent()
                return AppUpdaterManager.UpdateHttpClient.TextResponse(200, body)
            }

            override fun downloadToFile(
                url: String,
                destination: File,
                isCancelled: () -> Boolean,
                onProgress: (Long, Long) -> Unit
            ): AppUpdaterManager.UpdateHttpClient.DownloadResult {
                if (simulateCancel) {
                    destination.writeBytes(apkBytes.copyOf(512))
                    onProgress(512L, apkBytes.size.toLong())
                    return AppUpdaterManager.UpdateHttpClient.DownloadResult(512L, cancelled = true)
                }
                destination.writeBytes(apkBytes)
                onProgress(apkBytes.size.toLong(), apkBytes.size.toLong())
                return AppUpdaterManager.UpdateHttpClient.DownloadResult(apkBytes.size.toLong(), cancelled = false)
            }
        }

        var returnEvilSigner = false
        val mgr = AppUpdaterManager(
            context = fakeCtx,
            httpClient = mockHttp,
            identityProvider = {
                AppUpdateVerifier.InstalledAppIdentity(
                    packageId = "com.aurem.app.zvgsxn",
                    versionCode = 3L,
                    versionName = "1.2.0",
                    signerSha256List = listOf(signerCertA)
                )
            },
            archiveReader = {
                AppUpdateVerifier.ApkArchiveMetadata(
                    packageId = "com.aurem.app.zvgsxn",
                    versionCode = 4L,
                    versionName = "1.3.0",
                    signerSha256List = listOf(if (returnEvilSigner) signerCertEvil else signerCertA)
                )
            }
        )

        // 1. 404 from new empty repo -> graceful UP_TO_DATE
        mgr.performCheckBlocking(manual = true)
        assertEquals(AppUpdaterManager.Status.UP_TO_DATE, mgr.getStateSnapshot().status)
        assertEquals("You are using the latest version", mgr.getStateSnapshot().message)

        // 2. Network timeout -> graceful ERROR with retry flag
        mgr.performCheckBlocking(manual = true)
        assertEquals(AppUpdaterManager.Status.ERROR, mgr.getStateSnapshot().status)
        assertTrue(mgr.getStateSnapshot().canRetry)

        // 3. Retry succeeds + reads companion .sha256 asset
        mgr.performCheckBlocking(manual = true)
        val availableState = mgr.getStateSnapshot()
        assertEquals(AppUpdaterManager.Status.UPDATE_AVAILABLE, availableState.status)
        assertEquals(4L, availableState.release?.publishedVersionCode)
        assertEquals(apkSha, availableState.release?.expectedSha256)

        // 4. Cancellation cleans up partial file cleanly
        simulateCancel = true
        mgr.performDownloadAndVerifyBlocking(availableState.release!!, activity = null)
        assertEquals(AppUpdaterManager.Status.UPDATE_AVAILABLE, mgr.getStateSnapshot().status)
        assertNull(mgr.getStateSnapshot().verifiedApkPath)
        assertEquals(0, File(fakeCtx.filesDir, "updates").listFiles()?.size ?: 0)
        simulateCancel = false

        // 5. Wrong signer APK is deleted & rejected
        returnEvilSigner = true
        mgr.performDownloadAndVerifyBlocking(availableState.release!!, activity = null)
        assertEquals(AppUpdaterManager.Status.ERROR, mgr.getStateSnapshot().status)
        assertNull(mgr.getStateSnapshot().verifiedApkPath)
        assertEquals(0, File(fakeCtx.filesDir, "updates").listFiles()?.size ?: 0)
        returnEvilSigner = false

        // 6. Valid APK passes verification & stages inside filesDir/updates
        mgr.performDownloadAndVerifyBlocking(availableState.release!!, activity = null)
        val ready = mgr.getStateSnapshot()
        assertEquals(AppUpdaterManager.Status.READY_TO_INSTALL, ready.status)
        val stagedFile = File(ready.verifiedApkPath!!)
        assertTrue(stagedFile.exists())
        assertEquals("aurem-update-v4.apk", stagedFile.name)

        // 7. Unknown-sources settings URI targets exact package ID
        assertEquals(
            "android.settings.MANAGE_UNKNOWN_APP_SOURCES",
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES
        )
        assertEquals(
            "package:com.aurem.app.zvgsxn",
            mgr.buildManageUnknownSourcesPackageUriString(fakeCtx.packageName)
        )

        // 8. Later preference persists dismissal per versionCode
        mgr.dismissForLater()
        assertTrue(mgr.getStateSnapshot().dismissedLater)

        // 9. When a newer release versionCode arrives on next auto-check, dismissedLater clears automatically
        val v5Response = """
            {
              "tag_name": "v1.4.0",
              "name": "AUREM v1.4.0",
              "draft": false,
              "prerelease": false,
              "body": "### What's New\n- Smart Replica 3.0\n\nVersion Code: 5\nSHA-256: $apkSha",
              "assets": [
                {
                  "name": "app-release.apk",
                  "size": ${apkBytes.size},
                  "browser_download_url": "https://github.com/grnpatan8953/aurem-android-releases/releases/download/v1.4.0/app-release.apk"
                }
              ]
            }
        """.trimIndent()
        val parsedV5 = UpdateReleaseParser.parseGitHubLatestReleaseJson(v5Response) as UpdateReleaseParser.ReleaseCheckOutcome.UpdateAvailable
        assertFalse(parsedV5.release.publishedVersionCode == 4L)
    }

    private class FakeSharedPreferences : SharedPreferences {
        private val map = ConcurrentHashMap<String, Any>()
        override fun getAll(): MutableMap<String, *> = HashMap(map)
        override fun getString(key: String?, defValue: String?): String? = (map[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = (map[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (map[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (map[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (map[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = key != null && map.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = HashMap<String, Any?>()
            private var clearAll = false
            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) pending[key] = null }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean { apply(); return true }
            override fun apply() {
                if (clearAll) map.clear()
                for ((k, v) in pending) {
                    if (v == null) map.remove(k) else map[k] = v
                }
            }
        }
    }

    private class FakeUpdaterContext(private val rootFilesDir: File) : ContextWrapper(null) {
        private val prefsMap = HashMap<String, FakeSharedPreferences>()
        override fun getApplicationContext(): Context = this
        override fun getPackageName(): String = "com.aurem.app.zvgsxn"
        override fun getFilesDir(): File = rootFilesDir
        override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences {
            return prefsMap.getOrPut(name ?: "default") { FakeSharedPreferences() }
        }
    }
}
