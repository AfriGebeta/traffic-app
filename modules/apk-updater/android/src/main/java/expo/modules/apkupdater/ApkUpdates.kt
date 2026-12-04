package expo.modules.apkupdater

import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import java.io.File

internal object ApkUpdates {
  const val MIME = "application/vnd.android.package-archive"
  const val KEY_UPDATING_TO = "updating_to"
  const val NOTIFICATION_ID = 7201
  const val CHANNEL_ID = "app_updates"

  fun prefs(ctx: Context): SharedPreferences = ctx.getSharedPreferences("apk_updater", Context.MODE_PRIVATE)

  fun file(ctx: Context) = File(ctx.cacheDir, "update.apk")

  fun uri(ctx: Context): Uri = Uri.parse("content://${ctx.packageName}.apkupdater/update.apk")

  fun doneAction(ctx: Context) = "${ctx.packageName}.APK_UPDATE_DONE"

  fun packageInfo(ctx: Context, flags: Int): PackageInfo =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ctx.packageManager.getPackageInfo(ctx.packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
    } else {
      @Suppress("DEPRECATION")
      ctx.packageManager.getPackageInfo(ctx.packageName, flags)
    }

  fun versionCode(ctx: Context): Long {
    val info = packageInfo(ctx, 0)
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }
  }

  fun versionName(ctx: Context): String = packageInfo(ctx, 0).versionName ?: ""
}
