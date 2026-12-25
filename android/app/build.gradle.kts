import java.io.File as JFile
import java.net.URI
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.chaquo.python")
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
        versionCode = 88
        versionName = "0.14.19"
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
    implementation(project(":still-kit"))
    // The packs on the phone against contracts/ and the loud pack, on the JVM (src/test).
    testImplementation("junit:junit:4.13.2")
    implementation("org.mozilla.geckoview:geckoview:162.0.20261218144139")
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
    // Gemma on the phone for search summaries (web/OnDeviceModel.kt); the model itself is downloaded on request.
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.20.1")
    // The Tensor NPU's runtime (Pixel 9 and 10), for Gemma's Tensor builds.
    implementation("com.google.ai.edge.litert:litert-npu-runtime-google-tensor:2.4.1")
}

// Still Search on the phone is the computer's own page (firefox/extension),
// copied in at build time with the phone's small additions, so both stay one page.
abstract class StillSearchPage : DefaultTask() {
    @get:InputFiles abstract val page: ConfigurableFileCollection
    @get:InputFiles abstract val tools: ConfigurableFileCollection
    @get:InputFiles abstract val phone: ConfigurableFileCollection
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        val dir = output.get().asFile.resolve("still-ext/search")
        dir.deleteRecursively()
        dir.mkdirs()
        tools.files.forEach { file ->
            val dest = when (file.name) {
                "InterVariable.woff2" -> dir.resolve("fonts")
                "still-ui.css", "still-tokens.css", "still-ui.global.js" -> dir.resolve("ui")
                else -> dir
            }
            dest.mkdirs()
            val out = dest.resolve(file.name)
            if (file.extension == "html") out.writeText(file.readText().replace("../firefox/chrome/content/", "").replace("vendor/still/", "ui/"))
            else file.copyTo(out, overwrite = true)
        }
        (page.files + phone.files).forEach { file ->
            var text = file.readText()
            if (file.name == "newtab.html") {
                text = text
                    .replace("<link rel=\"stylesheet\" href=\"newtab.css\">", "<link rel=\"stylesheet\" href=\"newtab.css\">\n  <link rel=\"stylesheet\" href=\"phone.css\">\n  <script src=\"phone-first.js\"></script>")
                    .replace("<script src=\"newtab.js\"></script>", "<script src=\"ui/still-ui.global.js\"></script>\n  <script src=\"phone-engines.js\"></script>\n  <script src=\"phone.js\"></script>\n  <script src=\"../ends.js\"></script>\n  <script src=\"newtab.js\"></script>")
                check("phone.js" in text && "phone.css" in text && "phone-first.js" in text) { "newtab.html changed; update the phone's search page copy" }
            }
            dir.resolve(file.name).writeText(text)
        }
    }
}

val stillSearchPage = tasks.register<StillSearchPage>("stillSearchPage") {
    val desktop = rootProject.layout.projectDirectory.dir("../firefox/extension")
    page.from(listOf("newtab.html", "newtab.js", "newtab.css", "still-mark.svg").map { desktop.file(it) })
    val root = rootProject.layout.projectDirectory.dir("..")
    tools.from(listOf("editor.html", "editor.css", "editor.js", "timer.html", "timer.css", "timer.js", "utility.js", "utility.css").map { root.file("src/$it") })
    tools.from(listOf("ui/still-ui.css", "ui/still-tokens.css", "ui/still-ui.global.js", "fonts/InterVariable.woff2").map { root.file("firefox/chrome/content/$it") })
    phone.from(layout.projectDirectory.dir("src/phone-search").asFileTree)
}

// Dark pages are desktop Still's too (dark-pages.js with Dark Reader, MIT),
// copied in beside the phone's own answer to them (assets/still-ext/dark-phone.js).
abstract class StillDarkPages : DefaultTask() {
    @get:InputFiles abstract val files: ConfigurableFileCollection
    @get:InputFile abstract val desktopMain: RegularFileProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction
    fun copy() {
        val dir = output.get().asFile.resolve("still-ext")
        dir.deleteRecursively()
        dir.mkdirs()
        files.files.forEach { it.copyTo(dir.resolve(it.name), overwrite = true) }
        check("globalThis.stillDarkAnswer" in dir.resolve("dark-pages.js").readText()) { "dark-pages.js lost the phone's hook; see assets/still-ext/dark-phone.js" }
        // YouTube's Selective and Music feeds use the desktop's channel lists
        // (src/main.js, the same source firefox/build.js reads).
        val main = desktopMain.get().asFile.readText()
        fun channels(name: String): List<Map<String, String>> {
            val block = Regex("const $name = Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\);").find(main)?.groupValues?.get(1)
                ?: error("$name is missing from src/main.js")
            return Regex("\\{\\s*id: '(UC[\\w-]{22})', name: '((?:[^'\\\\]|\\\\.)*)'").findAll(block)
                .map { mapOf("id" to it.groupValues[1], "name" to it.groupValues[2].replace("\\'", "'")) }.toList()
                .also { check(it.isNotEmpty()) { "$name in src/main.js has no channels" } }
        }
        dir.resolve("channel-catalog.json").writeText(groovy.json.JsonOutput.toJson(mapOf(
            "learningChannels" to channels("learningChannels"), "musicChannels" to channels("musicChannels"))))
    }
}

val stillDarkPages = tasks.register<StillDarkPages>("stillDarkPages") {
    val desktop = rootProject.layout.projectDirectory.dir("../firefox/extension")
    files.from(listOf("dark-pages.js", "darkreader.js", "darkreader-LICENSE.txt").map { desktop.file(it) })
    desktopMain.set(rootProject.layout.projectDirectory.file("../src/main.js"))
}

// What packs may change in Still, for both forms (contracts/): merged as firefox/tools/build-contract.js
// merges them for the desktop, into assets/still-contract.json. The kit keeps only what says "phone".
abstract class StillContract : DefaultTask() {
    @get:InputDirectory abstract val contracts: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction
    @Suppress("UNCHECKED_CAST")
    fun merge() {
        val merged = LinkedHashMap<String, Any?>()
        // No slots for modules on the phone yet (under security review): contracts/slots.json stays out.
        for (name in listOf("settings", "images", "layouts", "gestures")) {
            val part = groovy.json.JsonSlurper().parse(contracts.get().asFile.resolve("$name.json")) as Map<String, Any?>
            check(part["app"] == "still") { "contracts/$name.json is not Still's" }
            merged.putAll(part.filterKeys { it != "\$comment" && it != "app" })
        }
        merged["app"] = "still"
        merged["version"] = 1
        val dir = output.get().asFile
        dir.deleteRecursively()
        dir.mkdirs()
        dir.resolve("still-contract.json").writeText(groovy.json.JsonOutput.toJson(merged))
    }
}

val stillContract = tasks.register<StillContract>("stillContract") {
    contracts.set(rootProject.layout.projectDirectory.dir("../contracts"))
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(stillContract, StillContract::output)
        variant.sources.assets?.addGeneratedSourceDirectory(stillSearchPage, StillSearchPage::output)
        variant.sources.assets?.addGeneratedSourceDirectory(stillDarkPages, StillDarkPages::output)
    }
}

// Still Search runs SearXNG on the phone itself, the same pinned SearXNG the
// computer bundles (scripts/searxng-pin.json), with its settings taken from
// the computer's (StillShared.sys.mjs) and its launcher (sidecar/). Python
// comes from Chaquopy; msgspec has no Android wheel anywhere, so
// tools/build-msgspec-wheel.sh builds one into wheels/.
abstract class SearxngSource : DefaultTask() {
    @get:Input abstract val commit: Property<String>
    @get:Input abstract val sha256: Property<String>
    @get:Input abstract val version: Property<String>
    @get:InputFile abstract val launcher: RegularFileProperty
    @get:InputFile abstract val shared: RegularFileProperty
    @get:OutputDirectory abstract val output: DirectoryProperty
    @get:Inject abstract val archives: ArchiveOperations
    @get:Inject abstract val fs: FileSystemOperations

    private fun digest(file: JFile) = MessageDigest.getInstance("SHA-256")
        .digest(file.readBytes()).joinToString("") { "%02x".format(it) }

    @TaskAction
    fun build() {
        val commit = commit.get()
        val tar = temporaryDir.resolve("searxng-$commit.tar.gz")
        if (!tar.exists() || digest(tar) != sha256.get()) {
            URI("https://github.com/searxng/searxng/archive/$commit.tar.gz").toURL().openStream().use { input ->
                tar.outputStream().use { input.copyTo(it) }
            }
            check(digest(tar) == sha256.get()) { "SearXNG source checksum verification failed" }
        }
        val out = output.get().asFile
        fs.sync {
            from(archives.tarTree(archives.gzip(tar))) {
                include("searxng-$commit/searx/**")
                exclude("**/__pycache__/**")
                eachFile { relativePath = RelativePath(true, *relativePath.segments.drop(1).toTypedArray()) }
            }
            includeEmptyDirs = false
            into(out)
        }
        val v = version.get()
        out.resolve("searx/version_frozen.py").writeText(listOf(
            "# Generated from the pinned Still Browser SearXNG source archive.",
            "VERSION_STRING = \"$v\"", "VERSION_TAG = \"$v\"", "DOCKER_TAG = \"${v.replace('+', '-')}\"",
            "GIT_URL = \"https://github.com/searxng/searxng\"", "GIT_BRANCH = \"master\"", ""
        ).joinToString("\n"))
        launcher.get().asFile.copyTo(out.resolve("searxng_launcher.py"), overwrite = true)
        val settings = Regex("const SEARCH_SETTINGS = \\(secret\\) => `([\\s\\S]*?)`;")
            .find(shared.get().asFile.readText())?.groupValues?.get(1)
            ?: error("SEARCH_SETTINGS moved in StillShared.sys.mjs; update the phone's copy")
        out.resolve("still_search_settings.py").writeText(
            "# Generated from SEARCH_SETTINGS in firefox/chrome/content/StillShared.sys.mjs.\nTEMPLATE = " +
                groovy.json.JsonOutput.toJson(settings) + "\n")
    }
}

val searxngSource = tasks.register<SearxngSource>("searxngSource") {
    val pin = groovy.json.JsonSlurper().parse(rootProject.file("../scripts/searxng-pin.json")) as Map<*, *>
    commit.set(pin["commit"] as String)
    sha256.set(pin["sourceSha256"] as String)
    version.set("${pin["date"]}+${(pin["commit"] as String).take(9)}")
    launcher.set(rootProject.file("../sidecar/searxng-launcher.py"))
    shared.set(rootProject.file("../firefox/chrome/content/StillShared.sys.mjs"))
    output.set(layout.buildDirectory.dir("generated/searxng"))
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("PythonSources") }.configureEach { dependsOn(searxngSource) }

// curl_cffi's Android wheel with its cffi requirement relaxed (see the script).
val curlCffiWheel = tasks.register<Exec>("curlCffiWheel") {
    val script = rootProject.file("tools/relax-curl-cffi-wheel.py")
    inputs.file(script)
    outputs.file(rootProject.file("wheels/curl_cffi-0.17.0-1-cp313-cp313-android_24_arm64_v8a.whl"))
    commandLine("python3", script.path)
}
tasks.matching { it.name.startsWith("install") && it.name.endsWith("PythonRequirements") }.configureEach { dependsOn(curlCffiWheel) }

chaquopy {
    defaultConfig {
        version = "3.13"
        // Chaquopy wants a build Python of the same minor version as the app.
        (project.findProperty("still.buildPython") as String?)?.let { buildPython(it) }
        pip {
            options("--find-links", rootProject.file("wheels").path)
            install("-r", "searxng-requirements.txt")
        }
        // SearXNG finds its templates, static files and data on disk.
        extractPackages("searx")
    }
    sourceSets {
        getByName("main") { srcDir("build/generated/searxng") }
    }
}
