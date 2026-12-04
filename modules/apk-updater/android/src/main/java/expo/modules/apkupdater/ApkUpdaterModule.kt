package expo.modules.apkupdater

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Self-update for the direct-download APK (not the Play Store build). Ported from
 * gebeta-workspace-android's Updater.java: download the APK, verify its SHA-256, hand it to Android's
 * installer. Nothing here runs unless JS calls it, and JS only does so when isApkBuild() is true.
 */
class ApkUpdaterModule : Module() {
  @Volatile
  private var downloading = false

  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("React context is not available")

  override fun definition() = ModuleDefinition {
    Name("ApkUpdater")

    Events("onProgress")

    // True only when the manifest asks for REQUEST_INSTALL_PACKAGES, which plugins/withApkUpdater.js adds
    // in APK builds only. Play builds never have it, so they never enter the APK update flow.
    Function("isApkBuild") {
      val requested = ApkUpdates.packageInfo(context, PackageManager.GET_PERMISSIONS).requestedPermissions
      requested?.contains(Manifest.permission.REQUEST_INSTALL_PACKAGES) == true
    }

    Function("canInstall") {
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.packageManager.canRequestPackageInstalls()
    }

    Function("openInstallSettings") {
      val ctx = context
      ctx.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }

    // Runs on its own thread: a 100 MB download must not block the shared async-function queue.
    AsyncFunction("download") { url: String, sha256: String, promise: Promise ->
      if (downloading) {
        promise.reject("ERR_APK_BUSY", "An update is already downloading", null)
      } else if (sha256.isBlank()) {
        promise.reject("ERR_APK_CHECKSUM", "No checksum for the update", null)
      } else {
        downloading = true
        val ctx = context
        Thread {
          try {
            download(ctx, url, sha256)
            promise.resolve(true)
          } catch (e: Exception) {
            ApkUpdates.file(ctx).delete()
            promise.reject("ERR_APK_DOWNLOAD", e.message ?: "Download failed", e)
          } finally {
            downloading = false
          }
        }.start()
      }
    }

    Function("markUpdating") { versionCode: Int ->
      ApkUpdates.prefs(context).edit().putInt(ApkUpdates.KEY_UPDATING_TO, versionCode).apply()
    }

    Function("install") {
      val ctx = context
      ctx.startActivity(
        Intent(Intent.ACTION_VIEW)
          .setDataAndType(ApkUpdates.uri(ctx), ApkUpdates.MIME)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }

    // First start after an in-app update: returns the new version name once, and cleans up.
    Function("consumeUpdated") {
      val ctx = context
      val prefs = ApkUpdates.prefs(ctx)
      val target = prefs.getInt(ApkUpdates.KEY_UPDATING_TO, 0)
      if (target == 0 || target > ApkUpdates.versionCode(ctx)) {
        null
      } else {
        prefs.edit().remove(ApkUpdates.KEY_UPDATING_TO).apply()
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager)?.cancel(ApkUpdates.NOTIFICATION_ID)
        ApkUpdates.file(ctx).delete()
        ApkUpdates.versionName(ctx)
      }
    }
  }

  private fun download(ctx: Context, url: String, expectedSha256: String) {
    val out = ApkUpdates.file(ctx)
    val part = File(out.parentFile, out.name + ".part")
    out.delete()
    part.delete()

    val conn = URL(url).openConnection() as HttpURLConnection
    conn.connectTimeout = 20_000
    conn.readTimeout = 60_000
    conn.instanceFollowRedirects = true
    try {
      if (conn.responseCode != HttpURLConnection.HTTP_OK) throw IOException("HTTP ${conn.responseCode}")
      val total = conn.contentLengthLong
      val digest = MessageDigest.getInstance("SHA-256")
      var done = 0L
      var lastEmit = 0L
      conn.inputStream.use { input ->
        FileOutputStream(part).use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            output.write(buffer, 0, n)
            digest.update(buffer, 0, n)
            done += n
            val now = System.currentTimeMillis()
            if (now - lastEmit >= 250) {
              lastEmit = now
              sendEvent("onProgress", mapOf("done" to done.toDouble(), "total" to total.toDouble()))
            }
          }
        }
      }
      sendEvent("onProgress", mapOf("done" to done.toDouble(), "total" to total.toDouble()))

      val actual = digest.digest().joinToString("") { "%02x".format(it) }
      if (!actual.equals(expectedSha256.trim(), ignoreCase = true)) {
        part.delete()
        throw IOException("The download was damaged (checksum mismatch)")
      }
      if (!part.renameTo(out)) throw IOException("Could not save the update")
    } finally {
      conn.disconnect()
    }
  }
}
