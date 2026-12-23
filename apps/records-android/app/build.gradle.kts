plugins {
  alias(libs.plugins.android.application)
  alias(libs.plugins.compose.compiler)
  alias(libs.plugins.serialization)
  alias(libs.plugins.metro)
  alias(libs.plugins.ksp)
  alias(libs.plugins.room3)
}

room3 { schemaDirectory("$projectDir/schemas") }

// Bundle Android catalog versions with the service models and release history.
// Git history and run IDs may change even when the inputs on disk do not.
abstract class WriteRecordsAbout : DefaultTask() {
  @get:Inject abstract val execOps: ExecOperations
  @get:InputFile abstract val script: RegularFileProperty
  @get:OutputDirectory abstract val destination: DirectoryProperty

  @TaskAction
  fun write() {
    execOps.exec {
      commandLine("node", script.get().asFile, destination.file("records-about.json").get().asFile)
    }
  }
}

val writeRecordsAbout =
  tasks.register<WriteRecordsAbout>("writeRecordsAbout") {
    script.set(rootProject.layout.projectDirectory.file("scripts/records-about.mjs"))
    outputs.upToDateWhen { false }
  }

androidComponents.onVariants { variant ->
  variant.sources.assets?.addGeneratedSourceDirectory(
    writeRecordsAbout,
    WriteRecordsAbout::destination,
  )
}

// The official plugin validates each variant's package and creates Firebase resources.
// Keep its input outside Git; no configuration means a usable app with notifications disabled.
val firebaseConfig =
  providers
    .environmentVariable("SHITTIM_ANDROID_FIREBASE_CONFIG")
    .orNull
    ?.takeIf { it.isNotBlank() }
    ?.let { file(it).canonicalFile }

if (firebaseConfig != null) {
  val repository = rootDir.resolve("../..").canonicalFile
  if (!firebaseConfig.isFile || firebaseConfig.toPath().startsWith(repository.toPath())) {
    throw GradleException(
      "Firebase client configuration must be an existing file outside the repository",
    )
  }
  apply(plugin = "com.google.gms.google-services")
  // Set after the plugin's variant callback, which otherwise replaces early task configuration.
  extensions
    .getByType<com.android.build.api.variant.ApplicationAndroidComponentsExtension>()
    .onVariants { variant ->
      val task = "process${variant.name.replaceFirstChar { it.uppercaseChar() }}GoogleServices"
      tasks.named<com.google.gms.googleservices.GoogleServicesTask>(task).configure {
        googleServicesJsonFiles.set(listOf(firebaseConfig))
      }
    }
}

val appVersionCode =
  providers.gradleProperty("shittimAndroidVersionCode").orElse("1").get().toIntOrNull()?.takeIf {
    it > 0
  } ?: throw GradleException("shittimAndroidVersionCode must be a positive integer")
val appVersionName = providers.gradleProperty("shittimAndroidVersionName").orElse("0.0.1").get()

if (!Regex("[0-9]+\\.[0-9]+\\.[0-9]+").matches(appVersionName)) {
  throw GradleException("shittimAndroidVersionName must use major.minor.patch")
}

// Never keep signing values in Gradle properties, source control, or build output.
val releaseStoreFile =
  providers
    .environmentVariable("SHITTIM_ANDROID_UPLOAD_KEYSTORE")
    .orNull
    ?.takeIf { it.isNotBlank() }
    ?.let(::file)
val releaseStorePassword =
  providers.environmentVariable("SHITTIM_ANDROID_UPLOAD_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("SHITTIM_ANDROID_UPLOAD_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("SHITTIM_ANDROID_UPLOAD_KEY_PASSWORD").orNull

android {
  namespace = "dev.pitekusu.shittim.records"
  compileSdk { version = release(37) { minorApiLevel = 2 } }
  buildToolsVersion = "37.0.0"

  defaultConfig {
    applicationId = "dev.pitekusu.shittim.records"
    minSdk = 26
    targetSdk = 37
    versionCode = appVersionCode
    versionName = appVersionName
    testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
  }

  signingConfigs {
    create("upload") {
      storeFile = releaseStoreFile
      storePassword = releaseStorePassword
      keyAlias = releaseKeyAlias
      keyPassword = releaseKeyPassword
    }
  }

  buildTypes {
    debug {
      applicationIdSuffix = ".dev"
      versionNameSuffix = "-dev"
    }
    release {
      signingConfig = signingConfigs.getByName("upload")
      optimization { enable = true }
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  buildFeatures {
    compose = true
    buildConfig = true
  }
}

// Fail closed before packaging; AGP can otherwise produce an unsigned release artifact.
val verifyReleaseSigning =
  tasks.register("verifyReleaseSigning") {
    doLast {
      if (
        releaseStoreFile?.isFile != true ||
          listOf(releaseStorePassword, releaseKeyAlias, releaseKeyPassword).any {
            it.isNullOrBlank()
          }
      ) {
        throw GradleException("Android release upload signing inputs are incomplete")
      }
    }
  }

tasks
  .matching { it.name == "preReleaseBuild" }
  .configureEach {
    dependsOn(verifyReleaseSigning)
  }

kotlin { jvmToolchain(21) }

dependencies {
  constraints {
    implementation(libs.androidx.fragment) {
      because("Firebase and Play App Update still request deprecated Fragment releases")
    }
    // Lint resolves its tool dependencies separately from the Gradle plugin classpath.
    add("androidLintTool", libs.build.commons.lang3)
    add("androidLintTool", libs.build.httpclient)
    add("androidLintTool", libs.build.bouncycastle.bcpkix)
    add("androidLintTool", libs.build.bouncycastle.bcprov)
    add("androidLintTool", libs.build.bouncycastle.bcutil)
    add("androidLintTool", libs.build.guava) { because("GHSA-xxph-c9ww-hj94") }
    // Room compiler dependencies resolve separately from the app and buildscript.
    add("ksp", libs.build.guava) { because("GHSA-xxph-c9ww-hj94") }
  }
  implementation(platform(libs.androidx.compose.bom))
  implementation(libs.androidx.activity.compose)
  implementation(libs.androidx.core.splashscreen)
  implementation(libs.androidx.browser)
  implementation(libs.androidx.lifecycle.viewmodel)
  implementation(libs.androidx.lifecycle.runtime)
  implementation(libs.androidx.lifecycle.runtime.compose)
  implementation(libs.androidx.compose.foundation)
  implementation(libs.androidx.compose.material3)
  implementation(libs.androidx.compose.material3.adaptive.layout)
  implementation(libs.androidx.compose.material3.adaptive.navigation3)
  implementation(libs.androidx.navigation3.runtime)
  implementation(libs.androidx.navigation3.ui)
  implementation(libs.androidx.compose.ui.tooling.preview)
  implementation(libs.circuit.foundation)
  implementation(libs.ktor.client.core)
  implementation(libs.ktor.client.okhttp)
  implementation(libs.ktor.client.content.negotiation)
  implementation(libs.ktor.serialization.kotlinx.json)
  implementation(libs.kotlinx.serialization.json)
  implementation(libs.kotlinx.coroutines.core)
  implementation(libs.kotlinx.coroutines.play.services)
  implementation(platform(libs.firebase.bom))
  implementation(libs.firebase.messaging)
  implementation(libs.firebase.installations)
  implementation(libs.play.app.update)
  implementation(libs.coil.compose)
  implementation(libs.coil.gif)
  implementation(libs.apng)
  implementation(libs.androidx.vectordrawable.animated) // APNGDrawable exposes Animatable2Compat.
  implementation(libs.telephoto.zoomable)
  implementation(libs.coil.network.okhttp)
  implementation(libs.androidx.paging.runtime)
  implementation(libs.androidx.paging.compose)
  implementation(libs.markdown.core)
  implementation(libs.markdown.material3)
  implementation(libs.bouncycastle.bcprov)
  implementation(libs.room3.runtime)
  implementation(libs.sqlite.framework)
  implementation(libs.androidx.work.runtime)
  ksp(libs.room3.compiler)
  debugImplementation(libs.androidx.compose.ui.tooling)
  androidTestImplementation(platform(libs.androidx.compose.bom))
  androidTestImplementation(libs.androidx.compose.ui.test.junit4)
  androidTestImplementation(libs.androidx.test.junit)
  androidTestImplementation(libs.androidx.test.runner)
  androidTestImplementation(libs.ktor.client.mock)
  androidTestImplementation(libs.androidx.work.testing)
}
