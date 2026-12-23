package com.zeddz.playlistscope

import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.MimeTypeMap
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Media files in app storage (filesDir/media). The bridge only reads, writes and deletes
 * inside the app's own folders, whatever path a page passes.
 */
object Files {
    private val open = ConcurrentHashMap<String, Pair<File, FileOutputStream>>()

    fun mediaDir() = File(Hub.app.filesDir, "media").apply { mkdirs() }

    fun safeName(name: String) = name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_").trim().ifBlank { "file" }.take(120)

    // Only these two: the page must not be able to fill the phone with other things.
    private val KV = mapOf("ps:learn:pc" to "learn-pc.json", "ps:learn:progress" to "learn-progress.json")
    @Synchronized fun kvGet(key: String): String = KV[key]?.let { File(Hub.app.filesDir, it) }?.takeIf { it.exists() }?.readText() ?: ""
    @Synchronized fun kvSet(key: String, value: String): Boolean {
        val f = File(Hub.app.filesDir, KV[key] ?: return false)
        return try {
            val tmp = File(f.path + ".tmp"); tmp.writeText(value)
            tmp.renameTo(f)
        } catch (_: Exception) { false }
    }

    // ---- Study notes: <id>.json is the note, <id>.meta is one small line about it. Written whole, then renamed.
    private fun notesDir() = File(Hub.app.filesDir, "notes").apply { mkdirs() }
    private fun noteFile(id: String, ext: String): File? =
        if (id.isBlank() || id.length > 80) null else File(notesDir(), java.net.URLEncoder.encode(id, "UTF-8").replace("*", "%2A") + ext)
    private fun put(f: File, text: String): Boolean {
        val tmp = File(f.path + ".tmp")
        FileOutputStream(tmp).use { it.write(text.toByteArray()); it.fd.sync() }   // on the disk before the rename: a dead battery leaves the old file whole
        return tmp.renameTo(f)
    }
    @Synchronized fun notePut(id: String, meta: String, body: String): Boolean = try {
        val m = org.json.JSONObject(meta).put("id", id).toString()
        val f = noteFile(id, ".json"); val g = noteFile(id, ".meta")
        f != null && g != null && put(f, body) && put(g, m)
    } catch (_: Exception) { false }
    @Synchronized fun noteList(): String {
        val out = org.json.JSONArray()
        notesDir().listFiles { f -> f.name.endsWith(".meta") }?.forEach { try { out.put(org.json.JSONObject(it.readText())) } catch (_: Exception) {} }
        return out.toString()
    }
    @Synchronized fun noteGet(id: String): String = noteFile(id, ".json")?.takeIf { it.exists() }?.readText() ?: ""
    /** A note made on this phone leaves a mark {id, kind:"gone", made: when}: the app's other page deletes its copy
     *  only when it sees the mark, never because a file is missing. */
    @Synchronized fun noteDelete(id: String): Boolean = try {
        val g = noteFile(id, ".meta")
        val pc = g != null && g.exists() && try { org.json.JSONObject(g.readText()).optString("kind") == "pc" } catch (_: Exception) { false }
        if (pc) g!!.delete() else if (g != null) put(g, org.json.JSONObject().put("id", id).put("kind", "gone").put("made", System.currentTimeMillis()).toString())
        noteFile(id, ".json")?.delete() ?: false
    } catch (_: Exception) { false }

    /** A new file in the media folder; never overwrites (adds -1, -2… before the extension). */
    fun newFile(name: String): File {
        val safe = safeName(name)
        var f = File(mediaDir(), safe)
        var n = 1
        val base = safe.substringBeforeLast('.', safe)
        val ext = if (safe.contains('.')) "." + safe.substringAfterLast('.') else ""
        while (f.exists()) f = File(mediaDir(), "$base-${n++}$ext")
        return f
    }

    private fun roots(): List<File> = listOfNotNull(Hub.app.filesDir, Hub.app.cacheDir, Hub.app.getExternalFilesDir(null))
        .map { it.canonicalFile }

    /** The file if it exists inside app storage (models excluded), else null. */
    fun checked(path: String): File? {
        val f = try { File(path).canonicalFile } catch (_: Exception) { return null }
        val inside = roots().any { r -> f.path.startsWith(r.path + File.separator) }
        if (!inside || f.path.contains("${File.separator}models${File.separator}")) return null
        return f.takeIf { it.isFile }
    }

    fun fileOpen(name: String): String {
        val f = newFile(name)
        val h = UUID.randomUUID().toString()
        open[h] = f to FileOutputStream(f)
        return h
    }

    fun fileAppend(handle: String, b64: String): Boolean {
        val (_, out) = open[handle] ?: return false
        out.write(Base64.decode(b64, Base64.DEFAULT))
        return true
    }

    fun fileClose(handle: String): String {
        val (f, out) = open.remove(handle) ?: return ""
        out.flush(); out.fd.sync(); out.close()
        return f.absolutePath
    }

    fun readBase64(path: String, offset: Long, length: Int): String {
        val f = checked(path) ?: return ""
        if (offset >= f.length()) return ""
        val n = minOf(length.toLong().coerceIn(1, 8L * 1024 * 1024), f.length() - offset).toInt()
        val buf = ByteArray(n)
        RandomAccessFile(f, "r").use { it.seek(offset); it.readFully(buf) }
        return Base64.encodeToString(buf, Base64.NO_WRAP)
    }

    fun mime(name: String): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    fun info(path: String): String {
        val f = checked(path) ?: return "{}"
        return JSONObject().put("size", f.length()).put("name", f.name).put("mime", mime(f.name)).put("path", f.absolutePath).toString()
    }

    fun delete(path: String): Boolean = checked(path)?.delete() ?: false

    /** Copies a content:// file (picker, share sheet) into the media folder. Returns (file, display name, mime). */
    fun importUri(uri: Uri, fallbackMime: String? = null): Triple<File, String, String> {
        val cr = Hub.app.contentResolver
        var name: String? = null
        try {
            cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) name = c.getString(0)
            }
        } catch (_: Exception) {}
        val mime = cr.getType(uri) ?: fallbackMime ?: "application/octet-stream"
        val display = name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "shared"
        val withExt = if (display.contains('.')) display
            else display + (MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)?.let { ".$it" } ?: "")
        val f = newFile(withExt)
        (cr.openInputStream(uri) ?: error("cannot open $uri")).use { ins -> f.outputStream().use { ins.copyTo(it, 256 * 1024) } }
        return Triple(f, withExt, mime)
    }
}
