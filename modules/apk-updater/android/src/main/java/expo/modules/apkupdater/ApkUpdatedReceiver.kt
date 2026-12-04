package expo.modules.apkupdater

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build

/**
 * On many phones the app just closes after updating itself and nothing reopens it. Android tells the new
 * version it replaced the old one (MY_PACKAGE_REPLACED); this then shows "<app> updated ✓" with Open / Done.
 * Only after an update started from inside the app (updating_to is set), not after a manual install.
 * Registered by plugins/withApkUpdater.js in APK builds only.
 */
class ApkUpdatedReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    if (intent.action == ApkUpdates.doneAction(ctx)) {
      nm.cancel(ApkUpdates.NOTIFICATION_ID)
      return
    }
    if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (ApkUpdates.prefs(ctx).getInt(ApkUpdates.KEY_UPDATING_TO, 0) == 0) return

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(ApkUpdates.CHANNEL_ID, "App updates", NotificationManager.IMPORTANCE_HIGH)
      channel.description = "Says when the app has updated, with a button to open it again"
      nm.createNotificationChannel(channel)
    }

    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) ?: return
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val open = PendingIntent.getActivity(ctx, 1, launch, flags)
    val done = PendingIntent.getBroadcast(
      ctx, 2, Intent(ctx, ApkUpdatedReceiver::class.java).setAction(ApkUpdates.doneAction(ctx)), flags
    )
    val label = ctx.applicationInfo.loadLabel(ctx.packageManager).toString()

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(ctx, ApkUpdates.CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(ctx)
    }
    builder
      .setSmallIcon(android.R.drawable.stat_sys_download_done)
      .setContentTitle("$label updated ✓")
      .setContentText("Now on version ${ApkUpdates.versionName(ctx)}. Tap Open to start it again.")
      .setContentIntent(open)
      .setAutoCancel(true)
      .addAction(Notification.Action.Builder(null as Icon?, "Open", open).build())
      .addAction(Notification.Action.Builder(null as Icon?, "Done", done).build())

    try {
      nm.notify(ApkUpdates.NOTIFICATION_ID, builder.build())
    } catch (e: SecurityException) {
      // notifications not allowed: the app is still in the launcher
    }
  }
}
