package app.still.browser.web

import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.still.browser.R
import app.still.browser.StillApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.mozilla.geckoview.WebRequest
import org.mozilla.geckoview.WebResponse

/**
 * Files a page hands over (a PDF, a ZIP, a saved image) go to the phone's
 * Downloads, shown as one line at the top while they arrive, then "Open".
 */
class Downloads(private val app: StillApp) {
    class Item(val name: String, val mime: String, val total: Long) {
        var received by mutableLongStateOf(0L)
        var uri by mutableStateOf<Uri?>(null)
        var failed by mutableStateOf(false)
        val done get() = uri != null
    }

    /** The latest download, for the line at the top; null once it has been put away. */
    var shown by mutableStateOf<Item?>(null)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun save(response: WebResponse) {
        val body = response.body ?: return
        val disposition = response.headers.entries.firstOrNull { it.key.equals("content-disposition", true) }?.value
        val type = response.headers.entries.firstOrNull { it.key.equals("content-type", true) }?.value?.substringBefore(';')?.trim()?.lowercase()
        val length = response.headers.entries.firstOrNull { it.key.equals("content-length", true) }?.value?.toLongOrNull() ?: -1L
        val name = URLUtil.guessFileName(response.uri, disposition, type).ifBlank { "download" }
        val mime = type?.takeIf { it != "application/octet-stream" }
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            ?: "application/octet-stream"
        val item = Item(name, mime, length)
        shown = item
        response.setReadTimeoutMillis(120_000)
        scope.launch {
            val resolver = app.contentResolver
            var target: Uri? = null
            try {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("no place in Downloads")
                resolver.openOutputStream(target)!!.use { out ->
                    body.use { input ->
                        val buffer = ByteArray(64 * 1024)
                        var sum = 0L
                        var shownAt = 0L
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                            sum += n
                            // A few updates a second are enough for the line.
                            val now = System.currentTimeMillis()
                            if (now - shownAt > 120) { shownAt = now; val s = sum; withContext(Dispatchers.Main) { item.received = s } }
                        }
                        withContext(Dispatchers.Main) { item.received = sum }
                    }
                }
                resolver.update(target, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                val saved = target
                withContext(Dispatchers.Main) { item.uri = saved }
            } catch (e: Exception) {
                target?.let { runCatching { resolver.delete(it, null, null) } }
                withContext(Dispatchers.Main) { item.failed = true }
            }
        }
    }

    /** Saves the file at [url] (an image from the long-press menu), with the page's cookies. */
    fun fetch(url: String) {
        if (url.startsWith("data:")) return saveData(url)
        runCatching {
            app.runtime.let { org.mozilla.geckoview.GeckoWebExecutor(it) }
                .fetch(WebRequest.Builder(url).build())
                .accept({ response -> response?.let { save(it) } }, { shown = Item(url.substringAfterLast('/').ifBlank { "download" }, "", -1).apply { failed = true } })
        }
    }

    private fun saveData(url: String) {
        // data:image/png;base64,....
        val header = url.substringBefore(',')
        val mime = header.removePrefix("data:").substringBefore(';').ifBlank { "application/octet-stream" }
        val bytes = runCatching {
            if (header.endsWith(";base64")) android.util.Base64.decode(url.substringAfter(','), android.util.Base64.DEFAULT)
            else Uri.decode(url.substringAfter(',')).toByteArray()
        }.getOrNull() ?: return
        val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
        val item = Item("image-${System.currentTimeMillis()}.$ext", mime, bytes.size.toLong())
        shown = item
        scope.launch {
            val resolver = app.contentResolver
            runCatching {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, item.name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                }
                val target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
                resolver.openOutputStream(target)!!.use { it.write(bytes) }
                target
            }.onSuccess { withContext(Dispatchers.Main) { item.received = bytes.size.toLong(); item.uri = it } }
             .onFailure { withContext(Dispatchers.Main) { item.failed = true } }
        }
    }

    fun open(item: Item) {
        val uri = item.uri ?: return
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, item.mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { app.startActivity(intent) }.onFailure {
            android.widget.Toast.makeText(app, R.string.no_app_for_file, android.widget.Toast.LENGTH_SHORT).show()
        }
    }
}
