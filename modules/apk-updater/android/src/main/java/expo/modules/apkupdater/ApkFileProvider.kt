package expo.modules.apkupdater

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.FileNotFoundException

/**
 * Hands the downloaded update (cache/update.apk) to Android's package installer. Serves only that one
 * file, read-only, and only to apps it is explicitly granted to (not exported). Registered by
 * plugins/withApkUpdater.js in APK builds only.
 */
class ApkFileProvider : ContentProvider() {
  override fun onCreate() = true

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val ctx = context ?: throw FileNotFoundException()
    if (uri.lastPathSegment != "update.apk") throw FileNotFoundException()
    return ParcelFileDescriptor.open(ApkUpdates.file(ctx), ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun getType(uri: Uri) = ApkUpdates.MIME

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0
}
