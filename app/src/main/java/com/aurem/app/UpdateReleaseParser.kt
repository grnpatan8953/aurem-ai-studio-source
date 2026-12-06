package com.aurem.app

import org.json.JSONObject

/**
 * Pure Kotlin parser & version comparator for public GitHub Releases
 * (https://github.com/grnpatan8953/aurem-android-releases).
 * Zero Android framework dependencies so every release-parsing rule is JVM-tested.
 */
object UpdateReleaseParser {

    const val GITHUB_OWNER = "grnpatan8953"
    const val GITHUB_REPO = "aurem-android-releases"
    const val GITHUB_API_LATEST_RELEASE_URL =
        "https://api.github.com/repos/$GITHUB_OWNER/$GITHUB_REPO/releases/latest"
    const val GITHUB_RELEASES_PAGE_URL =
        "https://github.com/$GITHUB_OWNER/$GITHUB_REPO/releases/latest"

    const val TARGET_PACKAGE_ID = "com.aurem.app.zvgsxn"
    const val EXPECTED_ASSET_NAME = "app-release.apk"

    data class PublishedReleaseInfo(
        val tagName: String,
        val versionName: String,
        val publishedVersionCode: Long?,
        val releaseNotes: String,
        val apkDownloadUrl: String,
        val apkAssetName: String,
        val apkSizeBytes: Long,
        val expectedSha256: String?,
        val checksumAssetUrl: String?,
        val htmlUrl: String,
        val publishedAt: String
    )

    sealed class ReleaseCheckOutcome {
        data class UpdateAvailable(val release: PublishedReleaseInfo) : ReleaseCheckOutcome()
        data class UpToDate(
            val installedVersionCode: Long,
            val installedVersionName: String,
            val message: String = "You are using the latest version"
        ) : ReleaseCheckOutcome()
        data class NoPublishedRelease(val message: String) : ReleaseCheckOutcome()
        data class Error(val message: String) : ReleaseCheckOutcome()
    }

    private val VERSION_CODE_PATTERNS = listOf(
        Regex("""(?im)^\s*[-*]?\s*(?:android\s*)?version[\s_-]*code\s*[:=]\s*`?(\d{1,10})`?\b"""),
        Regex("""(?im)\bversionCode\s*[:=]\s*`?(\d{1,10})`?\b"""),
        Regex("""(?i)\(\s*(?:build|vc)\s*#?\s*(\d{1,10})\s*\)""")
    )

    private val VERSION_NAME_BODY_PATTERN =
        Regex("""(?im)^\s*[-*]?\s*version[\s_-]*name\s*[:=]\s*`?([A-Za-z0-9._+-]{1,40})`?\s*$""")

    private val SHA256_LABELED_PATTERN =
        Regex("""(?im)(?:apk[\s_-]*)?sha[\s_-]*256\s*[:=]?\s*`?([a-fA-F0-9]{64})`?""")

    private val BARE_SHA256_PATTERN =
        Regex("""\b([a-fA-F0-9]{64})\b""")

    private val TAG_BUILD_SUFFIX_PATTERN =
        Regex("""\+build[\-_]?(\d{1,10})$|\+(\d{1,10})$""", RegexOption.IGNORE_CASE)

    fun extractVersionCode(body: String, tagName: String = "", releaseTitle: String = ""): Long? {
        for (pattern in VERSION_CODE_PATTERNS) {
            val match = pattern.find(body)
            val parsed = match?.groupValues?.getOrNull(1)?.toLongOrNull()
            if (parsed != null && parsed > 0L) return parsed
        }
        val tagMatch = TAG_BUILD_SUFFIX_PATTERN.find(tagName.trim())
        val tagBuild = (tagMatch?.groupValues?.getOrNull(1)?.takeIf { it.isNotEmpty() }
            ?: tagMatch?.groupValues?.getOrNull(2))?.toLongOrNull()
        if (tagBuild != null && tagBuild > 0L) return tagBuild

        val titleMatch = VERSION_CODE_PATTERNS[2].find(releaseTitle)
        return titleMatch?.groupValues?.getOrNull(1)?.toLongOrNull()?.takeIf { it > 0L }
    }

    fun extractSha256FromBody(body: String): String? {
        val labeled = SHA256_LABELED_PATTERN.find(body)?.groupValues?.getOrNull(1)
        if (!labeled.isNullOrBlank()) return labeled.lowercase()
        return null
    }

    fun parseSha256ChecksumText(rawText: String, targetAssetName: String = EXPECTED_ASSET_NAME): String? {
        val lines = rawText.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        for (line in lines) {
            if (line.contains(targetAssetName, ignoreCase = true)) {
                val match = BARE_SHA256_PATTERN.find(line)?.groupValues?.getOrNull(1)
                if (!match.isNullOrBlank()) return match.lowercase()
            }
        }
        if (lines.size == 1) {
            val single = BARE_SHA256_PATTERN.find(lines.first())?.groupValues?.getOrNull(1)
            if (!single.isNullOrBlank()) return single.lowercase()
        }
        return null
    }

    fun cleanReleaseNotes(body: String): String {
        if (body.isBlank()) return "Bug fixes and stability improvements."
        val filtered = body.lineSequence()
            .filterNot { line ->
                val trimmed = line.trim()
                trimmed.matches(Regex("""(?i)^[-*]?\s*(?:android\s*)?version[\s_-]*code\s*[:=].*$""")) ||
                    trimmed.matches(Regex("""(?i)^[-*]?\s*version[\s_-]*name\s*[:=].*$""")) ||
                    trimmed.matches(Regex("""(?i)^[-*]?\s*package[\s_-]*id\s*[:=].*$""")) ||
                    trimmed.matches(Regex("""(?i)^[-*]?\s*(?:apk[\s_-]*)?sha[\s_-]*256\s*[:=].*$"""))
            }
            .joinToString("\n")
            .replace(Regex("""\n{3,}"""), "\n\n")
            .trim()
        return filtered.ifBlank { body.trim() }
    }

    fun extractVersionName(tagName: String, releaseTitle: String, body: String): String {
        val fromBody = VERSION_NAME_BODY_PATTERN.find(body)?.groupValues?.getOrNull(1)?.trim()
        if (!fromBody.isNullOrEmpty()) return fromBody
        val cleanTag = tagName.trim()
            .replace(TAG_BUILD_SUFFIX_PATTERN, "")
            .removePrefix("v")
            .removePrefix("V")
            .trim()
        if (cleanTag.isNotEmpty()) return cleanTag
        return releaseTitle.trim().ifEmpty { "Unknown" }
    }

    fun isSafeHttpsUrl(rawUrl: String): Boolean {
        val u = rawUrl.trim()
        return u.startsWith("https://", ignoreCase = true) && u.length > 10 && !u.contains(Regex("""\s"""))
    }

    fun parseGitHubLatestReleaseJson(jsonString: String): ReleaseCheckOutcome {
        val root = try {
            JSONObject(jsonString)
        } catch (_: Exception) {
            return ReleaseCheckOutcome.Error("Received an invalid response from GitHub Releases.")
        }

        if (root.has("message") && !root.has("tag_name")) {
            val msg = root.optString("message", "").trim()
            if (msg.contains("Not Found", ignoreCase = true)) {
                return ReleaseCheckOutcome.NoPublishedRelease("No updates published yet.")
            }
            return ReleaseCheckOutcome.Error(
                if (msg.isNotEmpty()) "GitHub returned: $msg" else "Unable to check GitHub Releases."
            )
        }

        if (root.optBoolean("draft", false) || root.optBoolean("prerelease", false)) {
            return ReleaseCheckOutcome.NoPublishedRelease("No stable update release is currently published.")
        }

        val tagName = root.optString("tag_name", "").trim()
        val releaseTitle = root.optString("name", "").trim()
        val body = root.optString("body", "")
        val htmlUrl = root.optString("html_url", GITHUB_RELEASES_PAGE_URL)
            .takeIf(::isSafeHttpsUrl) ?: GITHUB_RELEASES_PAGE_URL
        val publishedAt = root.optString("published_at", "").trim()

        val assetsArr = root.optJSONArray("assets")
        if (assetsArr == null || assetsArr.length() == 0) {
            return ReleaseCheckOutcome.NoPublishedRelease("Latest release has no APK asset attached yet.")
        }

        var apkDownloadUrl: String? = null
        var apkAssetName: String? = null
        var apkSizeBytes = 0L
        var assetDigestSha256: String? = null
        var checksumAssetUrl: String? = null

        for (i in 0 until assetsArr.length()) {
            val asset = assetsArr.optJSONObject(i) ?: continue
            val name = asset.optString("name", "").trim()
            val url = asset.optString("browser_download_url", "").trim()
            if (!isSafeHttpsUrl(url)) continue

            if (name.equals(EXPECTED_ASSET_NAME, ignoreCase = true)) {
                apkDownloadUrl = url
                apkAssetName = name
                apkSizeBytes = asset.optLong("size", 0L).coerceAtLeast(0L)
                val rawDigest = asset.optString("digest", "").trim()
                if (rawDigest.startsWith("sha256:", ignoreCase = true)) {
                    val hex = rawDigest.substringAfter(":").trim().lowercase()
                    if (hex.matches(Regex("""^[a-f0-9]{64}$"""))) {
                        assetDigestSha256 = hex
                    }
                }
            } else if (
                name.equals("$EXPECTED_ASSET_NAME.sha256", ignoreCase = true) ||
                name.equals("sha256sum.txt", ignoreCase = true) ||
                name.equals("checksums.txt", ignoreCase = true)
            ) {
                if (asset.optLong("size", 0L) <= 16_384L) {
                    checksumAssetUrl = url
                }
            }
        }

        if (apkDownloadUrl.isNullOrBlank() || apkAssetName.isNullOrBlank()) {
            return ReleaseCheckOutcome.Error(
                "Latest GitHub release is missing required asset '$EXPECTED_ASSET_NAME'."
            )
        }

        val bodySha256 = extractSha256FromBody(body)
        if (bodySha256 != null && assetDigestSha256 != null &&
            !bodySha256.equals(assetDigestSha256, ignoreCase = true)
        ) {
            return ReleaseCheckOutcome.Error(
                "Release checksum metadata conflicts between release notes and asset digest. Update blocked for security."
            )
        }

        val resolvedSha256 = bodySha256 ?: assetDigestSha256
        val publishedVersionCode = extractVersionCode(body, tagName, releaseTitle)
        val versionName = extractVersionName(tagName, releaseTitle, body)
        val notes = cleanReleaseNotes(body)

        return ReleaseCheckOutcome.UpdateAvailable(
            PublishedReleaseInfo(
                tagName = tagName,
                versionName = versionName,
                publishedVersionCode = publishedVersionCode,
                releaseNotes = notes,
                apkDownloadUrl = apkDownloadUrl,
                apkAssetName = apkAssetName,
                apkSizeBytes = apkSizeBytes,
                expectedSha256 = resolvedSha256,
                checksumAssetUrl = checksumAssetUrl,
                htmlUrl = htmlUrl,
                publishedAt = publishedAt
            )
        )
    }

    fun evaluateVersionEligibility(
        release: PublishedReleaseInfo,
        installedVersionCode: Long,
        installedVersionName: String
    ): ReleaseCheckOutcome {
        val remoteCode = release.publishedVersionCode
            ?: return ReleaseCheckOutcome.Error(
                "Latest GitHub release (${release.versionName}) does not declare Android versionCode metadata."
            )
        if (remoteCode <= installedVersionCode) {
            return ReleaseCheckOutcome.UpToDate(
                installedVersionCode = installedVersionCode,
                installedVersionName = installedVersionName,
                message = "You are using the latest version"
            )
        }
        val expectedSha = release.expectedSha256?.trim()?.lowercase()
        if (expectedSha.isNullOrEmpty() || !expectedSha.matches(Regex("""^[a-f0-9]{64}$"""))) {
            return ReleaseCheckOutcome.Error(
                "Latest GitHub release (${release.versionName}) is missing APK SHA-256 verification metadata."
            )
        }
        return ReleaseCheckOutcome.UpdateAvailable(release.copy(expectedSha256 = expectedSha))
    }
}
