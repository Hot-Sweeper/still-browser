import java.security.MessageDigest

// Still's Android kit (package app.still.kit): tokens read at runtime, icons, feel,
// the shared components and the Kotlin side of Still packs. One source in
// still-ecosystem/android-kit; apps build a synced copy as their module :still-kit.
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Build output stays off the system disk: STILL_KIT_BUILD_DIR (the AI Drive on Space Station).
// Inside an app the app's own build directory setting applies.
if (rootProject == project) System.getenv("STILL_KIT_BUILD_DIR")?.let { layout.buildDirectory.set(file(it)) }

android {
    namespace = "app.still.kit"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }
    defaultConfig {
        // Android 12, as both apps: the stretch overscroll and the haptic constants the kit uses.
        minSdk = 31
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    // The sync fixtures for the test on a device (src/androidTest): beside the kit in the ecosystem,
    // synced into src/test/ in an app's copy.
    sourceSets.getByName("androidTest").assets.srcDir(file("../ui/sync/fixtures").takeIf { it.isDirectory } ?: file("src/test/sync-fixtures"))
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
    testOptions {
        // Pages are drawn on the computer (Robolectric): no phone, no emulator.
        unitTests.isIncludeAndroidResources = true
        unitTests.all { test ->
            // Where those tests leave their pictures, to look at.
            test.systemProperty("still.shots", System.getenv("STILL_KIT_SHOTS") ?: layout.buildDirectory.dir("shots").get().asFile.path)
            // The shared pack fixtures (ui/packs/fixtures) and tokens.json: beside the kit in the
            // ecosystem, synced into src/test/ in an app's copy.
            val eco = file("../ui/packs/fixtures")
            test.systemProperty("still.fixtures", (if (eco.isDirectory) eco else file("src/test/fixtures")).path)
            val tokens = listOf(file("../../still-browser/design/tokens.json"), file("src/test/fixtures/tokens.json")).firstOrNull { it.isFile }
            tokens?.let { test.systemProperty("still.tokens", it.path) }
            test.maxHeapSize = "1g"
        }
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    // PredictiveBackHandler: the one sheet follows the back swipe.
    implementation("androidx.activity:activity-compose:1.13.0")

    // Sync's two curves, X25519 and Ed25519 (sync/NoiseKK.kt says why not the platform's): only the
    // lightweight classes are used, so R8 drops the rest of the library.
    implementation("org.bouncycastle:bcprov-jdk18on:1.86")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test.ext:junit:1.3.0")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}

/*
 * Kit pin (APP-STRUCTURE.md, Checks): an app's copy carries KIT.json with the sha256 of every
 * file. A copy edited by hand stops the build; change the kit in still-ecosystem and sync again.
 * The kit in the ecosystem itself has no KIT.json, so nothing is checked there.
 */
abstract class CheckStillKitPin : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val pin: ConfigurableFileCollection
    @get:Internal abstract val root: DirectoryProperty

    @TaskAction fun check() {
        val dir = root.get().asFile
        val kit = dir.resolve("KIT.json")
        if (!kit.isFile) return
        val text = kit.readText()
        val files = Regex("\"([^\"]+)\"\\s*:\\s*\"([0-9a-f]{64})\"").findAll(text.substringAfter("\"files\"")).map { it.groupValues[1] to it.groupValues[2] }.toList()
        val wrong = mutableListOf<String>()
        for ((path, sum) in files) {
            val f = dir.resolve(path)
            if (!f.isFile) { wrong += "$path is missing"; continue }
            val got = MessageDigest.getInstance("SHA-256").digest(f.readBytes()).joinToString("") { "%02x".format(it) }
            if (got != sum) wrong += "$path was changed here"
        }
        if (wrong.isNotEmpty()) throw GradleException(wrong.joinToString("\n", postfix = "\nThe kit is changed in still-ecosystem, then synced: node ~/Projects/still-ecosystem/kit/sync.mjs <app>"))
    }
}
val checkStillKitPin = tasks.register<CheckStillKitPin>("checkStillKitPin") {
    root.set(layout.projectDirectory)
    pin.from(layout.projectDirectory.file("KIT.json"))
    outputs.upToDateWhen { false }
}
tasks.named("preBuild") { dependsOn(checkStillKitPin) }
