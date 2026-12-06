package com.aurem.app

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import java.io.File
import java.security.MessageDigest

/**
 * Cryptographic APK verification & installed package identity inspection.
 * Pure verification helpers have zero Android framework construction dependencies
 * so downgrade, package mismatch, checksum mismatch, invalid archive, and signer mismatch
 * cases can be thoroughly verified on the JVM.
 */
object AppUpdateVerifier {

    data class InstalledAppIdentity(
        val packageId: String,
        val versionCode: Long,
        val versionName: String,
        val signerSha256List: List<String>
    )

    data class ApkArchiveMetadata(
        val packageId: String?,
        val versionCode: Long,
        val versionName: String?,
        val signerSha256List: List<String>
    )

    sealed class VerificationResult {
        data class Valid(
            val apkSha256: String,
            val metadata: ApkArchiveMetadata
        ) : VerificationResult()

        data class Invalid(val reason: String) : VerificationResult()
    }

    fun normalizeFingerprint(raw: String): String =
        raw.trim().replace(":", "").replace("-", "").replace(" ", "").lowercase()

    fun formatColonFingerprint(raw: String): String {
        val clean = normalizeFingerprint(raw).uppercase()
        return clean.chunked(2).joinToString(":")
    }

    fun bytesToSha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(65536)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                md.update(buf, 0, read)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun verifyDownloadedApkMetadata(
        apkFile: File,
        expectedSha256: String?,
        expectedPackageId: String,
        installedPackageId: String,
        installedVersionCode: Long,
        expectedPublishedVersionCode: Long?,
        installedSignerSha256List: List<String>,
        archiveMeta: ApkArchiveMetadata?
    ): VerificationResult {
        if (!apkFile.exists() || !apkFile.isFile || apkFile.length() < 1024L) {
            return VerificationResult.Invalid("Downloaded update file is missing or incomplete.")
        }

        val normalizedExpectedSha = expectedSha256?.let(::normalizeFingerprint).orEmpty()
        if (!normalizedExpectedSha.matches(Regex("""^[a-f0-9]{64}$"""))) {
            return VerificationResult.Invalid("Release metadata lacks a valid SHA-256 checksum.")
        }

        val actualFileSha256 = sha256Hex(apkFile)
        if (!actualFileSha256.equals(normalizedExpectedSha, ignoreCase = true)) {
            return VerificationResult.Invalid(
                "APK security verification failed: SHA-256 checksum does not match published release."
            )
        }

        if (archiveMeta == null) {
            return VerificationResult.Invalid("Downloaded file is not a valid Android APK package.")
        }

        val apkPackage = archiveMeta.packageId?.trim().orEmpty()
        if (apkPackage != expectedPackageId) {
            return VerificationResult.Invalid(
                "APK package ID mismatch (found '$apkPackage', expected '$expectedPackageId')."
            )
        }
        if (installedPackageId != expectedPackageId) {
            return VerificationResult.Invalid(
                "Current build ($installedPackageId) cannot auto-install release package $expectedPackageId."
            )
        }

        if (archiveMeta.versionCode <= 0L) {
            return VerificationResult.Invalid("Downloaded APK contains an invalid versionCode.")
        }
        if (archiveMeta.versionCode <= installedVersionCode) {
            return VerificationResult.Invalid(
                "Blocked downgrade or duplicate version (APK build ${archiveMeta.versionCode} <= installed build $installedVersionCode)."
            )
        }
        if (expectedPublishedVersionCode != null && archiveMeta.versionCode != expectedPublishedVersionCode) {
            return VerificationResult.Invalid(
                "APK build ${archiveMeta.versionCode} does not match release metadata versionCode $expectedPublishedVersionCode."
            )
        }

        val installedSigners = installedSignerSha256List
            .map(::normalizeFingerprint)
            .filter { it.matches(Regex("""^[a-f0-9]{64}$""")) }
            .toSet()
        if (installedSigners.isEmpty()) {
            return VerificationResult.Invalid("Could not verify the installed application's signing certificate.")
        }

        val apkSigners = archiveMeta.signerSha256List
            .map(::normalizeFingerprint)
            .filter { it.matches(Regex("""^[a-f0-9]{64}$""")) }
            .toSet()
        if (apkSigners.isEmpty()) {
            return VerificationResult.Invalid("Downloaded APK has no readable signing certificate.")
        }

        if (apkSigners != installedSigners) {
            return VerificationResult.Invalid(
                "Signing certificate mismatch: downloaded APK is not signed with the installed AUREM key."
            )
        }

        return VerificationResult.Valid(apkSha256 = actualFileSha256, metadata = archiveMeta)
    }

    fun readInstalledAppIdentity(context: Context): InstalledAppIdentity {
        val pm = context.packageManager
        val pkgName = context.packageName
        val info = getInstalledPackageInfoWithSigners(pm, pkgName)
        val versionCode = readLongVersionCode(info)
        val versionName = info.versionName ?: "1.0.0"
        val signers = extractSignerSha256List(info)
        return InstalledAppIdentity(
            packageId = pkgName,
            versionCode = versionCode,
            versionName = versionName,
            signerSha256List = signers
        )
    }

    fun readApkArchiveMetadata(context: Context, apkFile: File): ApkArchiveMetadata? {
        if (!apkFile.exists() || !apkFile.isFile) return null
        return try {
            val pm = context.packageManager
            val info = getArchivePackageInfoWithSigners(pm, apkFile.absolutePath) ?: return null
            val signers = extractSignerSha256List(info)
            ApkArchiveMetadata(
                packageId = info.packageName,
                versionCode = readLongVersionCode(info),
                versionName = info.versionName,
                signerSha256List = signers
            )
        } catch (_: Exception) {
            null
        }
    }

    @Suppress("DEPRECATION")
    private fun getInstalledPackageInfoWithSigners(pm: PackageManager, pkgName: String): PackageInfo {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(
                pkgName,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES)
        } else {
            pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES)
        }
    }

    @Suppress("DEPRECATION")
    private fun getArchivePackageInfoWithSigners(pm: PackageManager, archivePath: String): PackageInfo? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(
                archivePath,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong())
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageArchiveInfo(archivePath, PackageManager.GET_SIGNING_CERTIFICATES)
        } else {
            pm.getPackageArchiveInfo(archivePath, PackageManager.GET_SIGNATURES)
        }
    }

    @Suppress("DEPRECATION")
    private fun readLongVersionCode(info: PackageInfo): Long {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            info.versionCode.toLong()
        }
    }

    @Suppress("DEPRECATION")
    private fun extractSignerSha256List(info: PackageInfo): List<String> {
        val rawSignatures: Array<Signature>? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo
            if (signingInfo != null) {
                if (signingInfo.hasMultipleSigners()) signingInfo.apkContentsSigners
                else signingInfo.signingCertificateHistory
            } else {
                info.signatures
            }
        } else {
            info.signatures
        }
        return rawSignatures.orEmpty()
            .mapNotNull { sig ->
                try {
                    bytesToSha256Hex(sig.toByteArray())
                } catch (_: Exception) {
                    null
                }
            }
            .distinct()
    }
}
