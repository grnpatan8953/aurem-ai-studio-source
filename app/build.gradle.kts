import java.security.MessageDigest

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val hasRootGoogleServices = file("google-services.json").exists()
val hasDebugGoogleServices = file("src/debug/google-services.json").exists()
val hasReleaseGoogleServices = file("src/release/google-services.json").exists()

if (hasRootGoogleServices || hasDebugGoogleServices || hasReleaseGoogleServices) {
    apply(plugin = "com.google.gms.google-services")
    if (!hasRootGoogleServices && !hasDebugGoogleServices) {
        tasks.matching { it.name == "processDebugGoogleServices" }.configureEach {
            enabled = false
        }
    }
}

android {
    namespace = "com.aurem.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aurem.app.zvgsxn"
        minSdk = 26
        targetSdk = 34
        versionCode = 3
        versionName = "1.2.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("release") {
            storeFile = file("${rootDir}/debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        create("debugConfig") {
            storeFile = file("${rootDir}/debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            applicationIdSuffix = ".debug"
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debugConfig")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildFeatures {
        compose = true
        viewBinding = true
    }

    androidResources {
        noCompress += "onnx"
    }

    packaging {
        jniLibs {
            // Keep arm64-v8a, armeabi-v7a, and x86_64; drop legacy 32-bit x86 Sherpa slice to cut APK bloat.
            excludes += listOf("**/x86/libonnxruntime.so", "**/x86/libsherpa-onnx-jni.so")
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.google.material)
    implementation(libs.androidx.webkit)
    implementation(libs.mlkit.text.recognition)

    // Jetpack Compose
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    // Google Credential Manager & Identity
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.google.identity.googleid)
    // Code 128 Barcode Generation & Firebase Cloud Messaging
    implementation(libs.zxing.core)
    implementation(libs.firebase.messaging)
    implementation(files("libs/sherpa-onnx-static-link-onnxruntime-1.13.8.aar"))

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

// Clear stale root APK before any release build starts so failed builds never leave an outdated root APK
tasks.matching { it.name == "packageRelease" || it.name == "assembleRelease" }.configureEach {
    doFirst {
        val staleRootApk = file("${rootDir}/app-release.apk")
        if (staleRootApk.exists()) {
            staleRootApk.delete()
        }
    }
}

// Verify SHA-256 and copy built release APK to project root after assembleRelease succeeds
tasks.matching { it.name == "assembleRelease" }.configureEach {
    doLast {
        val builtApk = layout.buildDirectory.file("outputs/apk/release/app-release.apk").get().asFile
        if (!builtApk.exists() || builtApk.length() <= 0L) {
            throw GradleException("Expected release APK was not produced at ${builtApk.absolutePath}")
        }
        val rootApk = file("${rootDir}/app-release.apk")
        builtApk.copyTo(rootApk, overwrite = true)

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
            return md.digest().joinToString("") { b -> "%02x".format(b) }
        }

        val builtHash = sha256Hex(builtApk)
        val copiedHash = sha256Hex(rootApk)
        if (!builtHash.equals(copiedHash, ignoreCase = true)) {
            rootApk.delete()
            throw GradleException("Root APK SHA-256 verification failed: $builtHash != $copiedHash")
        }

        val vCode = android.defaultConfig.versionCode ?: 1
        val vName = android.defaultConfig.versionName ?: "1.0.0"
        val appId = android.defaultConfig.applicationId ?: "com.aurem.app.zvgsxn"
        val infoFile = file("${rootDir}/RELEASE_BUILD_INFO.txt")
        infoFile.writeText(
            """
            AUREM Android Release Build Info
            Application ID: $appId
            versionName: $vName
            versionCode: $vCode
            APK File: app-release.apk
            APK Size Bytes: ${rootApk.length()}
            APK SHA-256: $copiedHash

            GitHub Release Body Template (copy to https://github.com/grnpatan8953/aurem-android-releases/releases/new):
            ------------------------------------------------------------
            versionCode: $vCode
            versionName: $vName
            packageId: $appId
            SHA-256: $copiedHash

            ## What's New
            - Built-in secure GitHub Releases updater & compatibility improvements.
            ------------------------------------------------------------
            """.trimIndent() + "\n"
        )
        println("AUREM_RELEASE_APK_READY versionName=$vName versionCode=$vCode sha256=$copiedHash size=${rootApk.length()}")
    }
}
