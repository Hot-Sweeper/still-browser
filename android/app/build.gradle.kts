plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.still.browser"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.still.browser"
        minSdk = 31
        targetSdk = 35 // what Firefox for Android targets; GeckoView is tested against it
        versionCode = 16
        versionName = "0.5.0"
        // The computer this phone usually pairs with; the code screen fills it in.
        buildConfigField("String", "DEFAULT_HOST", "\"${project.findProperty("still.defaultHost") ?: ""}\"")
        // Phones are arm64; `-Pstill.abis=x86_64` builds one for the emulator.
        ndk { abiFilters += ((project.findProperty("still.abis") as String?) ?: "arm64-v8a").split(",") }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    signingConfigs {
        create("still") {
            val file = project.findProperty("still.keystore") as String?
            if (file != null) {
                storeFile = file(file)
                storePassword = project.findProperty("still.keystorePassword") as String?
                keyAlias = "still"
                keyPassword = project.findProperty("still.keystorePassword") as String?
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (project.findProperty("still.keystore") != null) signingConfigs.getByName("still") else signingConfigs.getByName("debug")
        }
    }

    // Compressed native code: GeckoView's libxul shrinks from 156 MB to about a third,
    // which matters when the phone downloads the app over a Tailscale relay.
    packaging {
        jniLibs { useLegacyPackaging = true }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }
}

dependencies {
    implementation("org.mozilla.geckoview:geckoview:162.0.20261204170453")
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.0")
    // Something below brings Fragment 1.1, which breaks the permission and picker launchers.
    implementation("androidx.fragment:fragment:1.8.6")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
}

// Still Search on the phone is the computer's own page (firefox/extension),
// copied in at build time with the phone's small additions, so both stay one page.
abstract class StillSearchPage : DefaultTask() {
    @get:InputFiles abstract val page: ConfigurableFileCollection
    @get:InputFiles abstract val phone: ConfigurableFileCollection
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        val dir = output.get().asFile.resolve("still-ext/search")
        dir.deleteRecursively()
        dir.mkdirs()
        (page.files + phone.files).forEach { file ->
            var text = file.readText()
            if (file.name == "newtab.html") {
                text = text
                    .replace("<link rel=\"stylesheet\" href=\"newtab.css\">", "<link rel=\"stylesheet\" href=\"newtab.css\">\n  <link rel=\"stylesheet\" href=\"phone.css\">")
                    .replace("<script src=\"newtab.js\"></script>", "<script src=\"phone-engines.js\"></script>\n  <script src=\"phone.js\"></script>\n  <script src=\"newtab.js\"></script>")
                check("phone.js" in text && "phone.css" in text) { "newtab.html changed; update the phone's search page copy" }
            }
            dir.resolve(file.name).writeText(text)
        }
    }
}

val stillSearchPage = tasks.register<StillSearchPage>("stillSearchPage") {
    val desktop = rootProject.layout.projectDirectory.dir("../firefox/extension")
    page.from(listOf("newtab.html", "newtab.js", "newtab.css", "still-mark.svg").map { desktop.file(it) })
    phone.from(layout.projectDirectory.dir("src/phone-search").asFileTree)
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(stillSearchPage, StillSearchPage::output)
    }
}
