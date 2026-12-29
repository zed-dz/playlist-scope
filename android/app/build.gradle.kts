import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The web app build that ships inside the APK (offline app shell). Override with -PpsShellDir=...
val shellDir = file(
    (project.findProperty("psShellDir") as String?)
        ?: "C:/Users/amine/Downloads/New PC/claude-temp/build/playlist-scope/dist"
)
val shellOut = layout.buildDirectory.dir("generated/shell-assets")

val copyShell by tasks.registering(Sync::class) {
    description = "Puts the web app (dist/) in the APK assets under shell/, and takes the files of older builds away"
    into(shellOut.map { it.dir("shell") })
    if (shellDir.resolve("index.html").exists()) {
        from(shellDir)
    } else {
        doFirst { logger.warn("WARNING: no web build at $shellDir - the APK has no offline app shell (it falls back to the cloud app).") }
    }
}

android {
    namespace = "com.zeddz.playlistscope"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.zeddz.playlistscope"
        minSdk = 26
        targetSdk = 34
        versionCode = 10
        versionName = "3.7"
        // The Mi 9T and every phone this is for are 64-bit ARM; keeps the APK small.
        ndk { abiFilters += listOf((project.findProperty("psAbi") as String?) ?: "arm64-v8a") }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets["main"].assets.srcDir(shellOut)
    sourceSets["main"].jniLibs.srcDirs("src/main/jniLibs")
    // The video reader (yt-dlp) runs real programs from the native library folder, so they must be unpacked.
    packaging { jniLibs { useLegacyPackaging = true } }
}

kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

tasks.named("preBuild") { dependsOn(copyShell) }

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.19.1")
    implementation("cz.adaptech.tesseract4android:tesseract4android-openmp:4.9.0")
    // yt-dlp + Python for the phone: gets the sound of any video link without a PC (Grab.kt).
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    // Studio on the phone: cut, join and subtitle a video with Android's own encoders (Cut.kt).
    implementation("androidx.media3:media3-transformer:1.8.1")
    implementation("androidx.media3:media3-effect:1.8.1")
    implementation("androidx.media3:media3-common:1.8.1")
    // sherpa-onnx (offline Whisper + Silero VAD); the AAR is not on Maven, it sits in app/libs.
    implementation(files("libs/sherpa-onnx-2.0.4.aar"))
}
