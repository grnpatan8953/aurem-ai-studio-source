# Publishing AUREM Android Updates via GitHub Releases

This document explains how to publish signed AUREM APK updates to the public release repository:

- **GitHub Releases Repository:** `https://github.com/grnpatan8953/aurem-android-releases`
- **API Endpoint Checked by App:** `https://api.github.com/repos/grnpatan8953/aurem-android-releases/releases/latest`

## Security Rules (CRITICAL)

- **NEVER** upload source code, `.env` / secrets, Firebase service accounts, `google-services.json`, `debug.keystore`, or signing keys to `aurem-android-releases`.
- Upload **ONLY** the signed release binary (`app-release.apk`) and optionally its checksum file (`app-release.apk.sha256`).
- Every new update **MUST** be built with the **same signing certificate** (`com.aurem.app.zvgsxn`) and a strictly higher Android `versionCode` in `app/build.gradle.kts`.

---

## Step-by-Step Release Publishing Workflow

1. **Increment Version in `app/build.gradle.kts`**
   - Increase `versionCode` (integer, strictly greater than previous release, e.g., `3` → `4`).
   - Update `versionName` (e.g., `"1.2.0"` → `"1.2.1"`).

2. **Build Signed Release APK**
   - Run `gradle :app:assembleRelease` (or export from Android build).
   - Verify `/app-release.apk` and `/RELEASE_BUILD_INFO.txt` are generated at the project root.
   - Read the exact values from `/RELEASE_BUILD_INFO.txt`:
     - `versionCode`
     - `versionName`
     - `apkSha256` (64-character lowercase SHA-256 hex)
     - `signingCertificateSha256` (must match the installed APK's signer)

3. **Create a GitHub Release**
   - Open `https://github.com/grnpatan8953/aurem-android-releases/releases/new`.
   - **Tag version:** `v<versionName>` (for example, `v1.2.0`).
   - **Release title:** `AUREM v<versionName>`.
   - **Release notes (Body):** Include human-readable **What's New** bullets plus the required verification lines:
     ```markdown
     ### What's New
     - Describe user-facing fixes and improvements here.

     Version Code: <versionCode>
     SHA-256: <64-char hex checksum from RELEASE_BUILD_INFO.txt>
     ```
   - **Attach binaries:**
     - Upload `app-release.apk` (exact filename **`app-release.apk`**).
     - Optionally upload `app-release.apk.sha256` containing `<64-char hex>  app-release.apk`.
   - Leave **Set as a pre-release** unchecked and click **Publish release**.

4. **How In-App Verification Protects Users**
   - AUREM checks `/releases/latest` automatically at most once every 12 hours or when tapped manually in the header (**Updates**).
   - Before launching Android's official PackageInstaller UI, AUREM verifies:
     1. Exact `app-release.apk` HTTPS download URL from GitHub Releases.
     2. Published `versionCode > installedVersionCode` (prevents downgrades).
     3. SHA-256 checksum matches GitHub metadata (body `SHA-256:`, `.sha256` asset, or GitHub `asset.digest`).
     4. Downloaded APK package ID equals `com.aurem.app.zvgsxn`.
     5. Downloaded APK signing certificate SHA-256 matches the currently installed app.
