plugins {
    id("com.android.application")
}

// The phone app shares its version with the desktop app: it is read from ../package.json.
val appVersion: String = run {
    val pkg = rootProject.file("../package.json").readText()
    Regex("\"version\"\\s*:\\s*\"([0-9]+\\.[0-9]+\\.[0-9]+)\"").find(pkg)?.groupValues?.get(1) ?: "0.0.0"
}
val appVersionCode: Int = appVersion.split(".").map { it.toInt() }.let { it[0] * 10000 + it[1] * 100 + it[2] }

android {
    namespace = "com.djsubterrain.haoverlay"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.djsubterrain.haoverlay"
        minSdk = 26
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion
    }

    // Every build is signed with one fixed key, so each version installs over the last one. The key is NOT in the
    // repository: GitHub supplies it from secrets. Without them the build uses Android's throwaway debug key.
    signingConfigs {
        val keystorePath = System.getenv("HAO_KEYSTORE")
        if (keystorePath != null && file(keystorePath).exists()) {
            getByName("debug") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("HAO_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("HAO_KEY_ALIAS")
                keyPassword = System.getenv("HAO_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            isDebuggable = false
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// No third-party dependencies.
