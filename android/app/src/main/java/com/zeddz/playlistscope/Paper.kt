package com.zeddz.playlistscope

import android.app.Activity
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.print.PdfMaker
import android.print.PrintAttributes
import android.provider.MediaStore
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** PDF and Word files made on the phone itself: no PC, no internet, no print screen. They go to Downloads/Fahm. */
object Paper {
    const val DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    private const val DPI = 170            // the same as engine/pack_office.py word_twin
    private const val PAGE_PX = 1122       // A4 in the page's own pixels: the browser part cuts it to whole pixels
    private val NUMBERS = Regex("<!--PAGES (\\d+)-->")
    private val views = HashMap<String, WebView>()

    /** kind: "pdf" (A4), "docx" (A4 pages as pictures, exactly the PDF) or "slides" (one 1920x1080 page for each slide). */
    fun make(act: Activity, job: String, html: String, name: String, kind: String) {
        val task = Hub.begin(job, "Making $name")
        fun end(e: Throwable?) { Hub.main.post { views.remove(job)?.destroy() }; if (e != null) Hub.error(job, e); Hub.end(job) }
        Hub.main.post {
            try {
                val v = WebView(act)
                views[job] = v
                v.settings.javaScriptEnabled = false
                var started = false; var drawn = 0; var tries = 0
                v.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        if (started) return
                        started = true
                        Hub.main.postDelayed({ if (task.cancelled) end(null) else write(view, job, name, kind, ::end) { pages ->     // the wait: the fonts inside the page
                            // the page numbers can be drawn only when the number of pages is known: then it is printed again
                            // (and once more if that changed the number of pages)
                            val from = NUMBERS.find(html)?.groupValues?.get(1)?.toInt()
                            if (from == null || pages == drawn || tries++ >= 3) false else {
                                drawn = pages
                                val next = NUMBERS.replace(html, "<style>body{min-height:${pages * PAGE_PX - 30}px!important}</style>" + (from..pages).joinToString("") { "<div class=\"ppr-n\" style=\"top:${it * PAGE_PX - 45}px\">$it</div>" })
                                started = false
                                view.loadDataWithBaseURL("https://${MainActivity.SHELL_HOST}/", next, "text/html", "utf-8", null); true
                            }
                        } }, 1200)
                    }
                }
                v.loadDataWithBaseURL("https://${MainActivity.SHELL_HOST}/", html, "text/html", "utf-8", null)
            } catch (e: Throwable) { end(e) }
        }
    }

    private fun write(v: WebView, job: String, name: String, kind: String, end: (Throwable?) -> Unit, again: (Int) -> Boolean) {
        val size = if (kind == "slides") PrintAttributes.MediaSize("slide", "Slide", 20_000, 11_250) else PrintAttributes.MediaSize.ISO_A4
        val paper = PrintAttributes.Builder().setMediaSize(size).setResolution(PrintAttributes.Resolution("pdf", "pdf", 300, 300))
            .setColorMode(PrintAttributes.COLOR_MODE_COLOR).setMinMargins(PrintAttributes.Margins.NO_MARGINS).build()
        val tmp = File(Hub.app.cacheDir, "paper-${System.nanoTime()}.pdf")
        try {
            PdfMaker.write(v.createPrintDocumentAdapter(name), paper, tmp) { _, error ->
                if (error != null) { tmp.delete(); end(IllegalStateException(error)); return@write }
                Hub.io.execute {
                    val word = File(tmp.path + ".docx")
                    try {
                        val pages = ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY).use { fd -> PdfRenderer(fd).use { it.pageCount } }
                        val wait = java.util.concurrent.FutureTask { again(pages) }
                        Hub.main.post(wait); if (wait.get()) return@execute
                        val file = if (kind == "docx") { twin(tmp, word) { i -> Hub.emit(job, "progress", mapOf("progress" to i / pages.toFloat())) }; word } else tmp
                        val mime = if (kind == "docx") DOCX else "application/pdf"
                        val full = "$name.${if (kind == "docx") "docx" else "pdf"}"
                        val uri = save(file, full, mime)
                        Hub.emit(job, "done", mapOf("uri" to uri, "name" to full, "mime" to mime, "pages" to pages, "size" to file.length()))
                        end(null)
                    } catch (e: Throwable) { end(e) } finally { tmp.delete(); word.delete() }
                }
            }
        } catch (e: Throwable) { tmp.delete(); end(e) }
    }

    /** One picture for each PDF page, A4, no margins: Word shows exactly the PDF. */
    private fun twin(pdf: File, out: File, step: (Int) -> Unit) {
        val emuW = 7_560_000L; val emuH = 10_666_800L          // 210 x 296.3 mm: a hair under the page, so Word never adds a page
        ZipOutputStream(out.outputStream().buffered()).use { z ->
            fun text(name: String, s: String) { z.putNextEntry(ZipEntry(name)); z.write(s.toByteArray()); z.closeEntry() }
            val head = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            val rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            val body = StringBuilder(); val rels = StringBuilder()
            val n = ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY).use { fd -> PdfRenderer(fd).use { r ->
                for (i in 0 until r.pageCount) {
                    val jpg = r.openPage(i).use { p ->
                        val bmp = Bitmap.createBitmap(p.width * DPI / 72, p.height * DPI / 72, Bitmap.Config.ARGB_8888)
                        bmp.eraseColor(Color.WHITE)
                        p.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_PRINT)
                        ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 88, it); bmp.recycle() }.toByteArray()
                    }
                    z.putNextEntry(ZipEntry("word/media/p${i + 1}.jpg").apply {
                        method = ZipEntry.STORED; size = jpg.size.toLong(); compressedSize = size; crc = CRC32().apply { update(jpg) }.value
                    })
                    z.write(jpg); z.closeEntry()
                    rels.append("<Relationship Id=\"p${i + 1}\" Type=\"$rel/image\" Target=\"media/p${i + 1}.jpg\"/>")
                    val sect = "<w:sectPr><w:type w:val=\"nextPage\"/><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"0\" w:right=\"0\" w:bottom=\"0\" w:left=\"0\" w:header=\"0\" w:footer=\"0\" w:gutter=\"0\"/></w:sectPr>"
                    val last = i == r.pageCount - 1
                    body.append("<w:p><w:pPr><w:spacing w:before=\"0\" w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/>${if (last) "" else sect}</w:pPr><w:r><w:drawing>" +
                        "<wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent cx=\"$emuW\" cy=\"$emuH\"/><wp:docPr id=\"${i + 1}\" name=\"Page ${i + 1}\"/>" +
                        "<a:graphic xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\">" +
                        "<pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:nvPicPr><pic:cNvPr id=\"${i + 1}\" name=\"p${i + 1}.jpg\"/><pic:cNvPicPr/></pic:nvPicPr>" +
                        "<pic:blipFill><a:blip r:embed=\"p${i + 1}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"$emuW\" cy=\"$emuH\"/></a:xfrm>" +
                        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>")
                    if (last) body.append(sect)
                    step(i + 1)
                }
                r.pageCount
            } }
            check(n > 0) { "The PDF came out empty." }
            text("[Content_Types].xml", "$head<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"jpg\" ContentType=\"image/jpeg\"/><Override PartName=\"/word/document.xml\" ContentType=\"$DOCX.main+xml\"/></Types>")
            text("_rels/.rels", "$head<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"d\" Type=\"$rel/officeDocument\" Target=\"word/document.xml\"/></Relationships>")
            text("word/_rels/document.xml.rels", "$head<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">$rels</Relationships>")
            text("word/document.xml", "$head<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"$rel\" xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\"><w:body>$body</w:body></w:document>")
        }
    }

    // ------------------------------------------------------------ Downloads/Fahm
    /** Puts a file in Downloads/Fahm. The same name made again by Fahm is written over, not doubled (native.js gives two lessons two names). Returns its address. */
    fun save(from: File, name: String, mime: String): String {
        val safe = Files.safeName(name)
        if (Build.VERSION.SDK_INT < 29) return old(from, File(oldDir(), safe), mime)
        val cr = Hub.app.contentResolver; val all = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val mine = cr.query(all, arrayOf(MediaStore.Downloads._ID), "${MediaStore.Downloads.DISPLAY_NAME}=? AND ${MediaStore.Downloads.RELATIVE_PATH}=? AND ${MediaStore.MediaColumns.OWNER_PACKAGE_NAME}=?",
            arrayOf(safe, "${Environment.DIRECTORY_DOWNLOADS}/Fahm/", Hub.app.packageName), null)?.use { c -> if (c.moveToFirst()) ContentUris.withAppendedId(all, c.getLong(0)) else null }
        val uri = mine ?: cr.insert(all, ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, safe); put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Fahm")
        }) ?: error("There is no space for the file.")
        try { (cr.openOutputStream(uri, "wt") ?: error("The file could not be written.")).use { o -> from.inputStream().use { it.copyTo(o, 256 * 1024) } } }
        catch (e: Throwable) { if (mine == null) try { cr.delete(uri, null, null) } catch (_: Exception) {}; throw e }
        return uri.toString()
    }

    /** Android 8 and 9: a plain file (MainActivity asked for the permission), then the media list gives it an address. */
    @Suppress("DEPRECATION") private fun oldDir() = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Fahm").apply { mkdirs() }
    @Suppress("DEPRECATION") private fun old(from: File, to: File, mime: String): String {
        if (Hub.app.checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            error("Fahm may not save files yet. Allow Storage for Fahm in the Android settings.")
        from.copyTo(to, overwrite = true)
        val cr = Hub.app.contentResolver; val all = MediaStore.Files.getContentUri("external")
        val had = cr.query(all, arrayOf(MediaStore.MediaColumns._ID), "${MediaStore.MediaColumns.DATA}=?", arrayOf(to.path), null)?.use { c -> if (c.moveToFirst()) ContentUris.withAppendedId(all, c.getLong(0)) else null }
        return (had ?: cr.insert(all, ContentValues().apply {
            put(MediaStore.MediaColumns.DATA, to.path); put(MediaStore.MediaColumns.DISPLAY_NAME, to.name); put(MediaStore.MediaColumns.MIME_TYPE, mime); put(MediaStore.MediaColumns.SIZE, to.length())
        }) ?: error("There is no space for the file.")).toString()
    }

    internal fun ours(uri: String): Uri? = Uri.parse(uri).takeIf { it.scheme == "content" && it.authority == MediaStore.AUTHORITY }
    /** A download never writes over an older file: Android gives the second one its own name. -> address, name */
    fun saveNew(from: File, name: String, mime: String): Pair<String, String> {
        if (Build.VERSION.SDK_INT < 29) {
            val dir = oldDir()
            var f = File(dir, name); var n = 1
            while (f.exists()) f = File(dir, "${name.substringBeforeLast('.')} (${n++}).${name.substringAfterLast('.')}")
            return old(from, f, mime) to f.name
        }
        val cr = Hub.app.contentResolver
        val uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name); put(MediaStore.Downloads.MIME_TYPE, mime)
            put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Fahm")
        }) ?: error("There is no space for the file.")
        try { (cr.openOutputStream(uri, "w") ?: error("The file could not be written.")).use { o -> from.inputStream().use { it.copyTo(o, 256 * 1024) } } }
        catch (e: Throwable) { try { cr.delete(uri, null, null) } catch (_: Exception) {}; throw e }
        val real = cr.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null } ?: name
        return uri.toString() to real
    }

    /** Deletes a file that Fahm itself put in Downloads/Fahm. */
    fun remove(uri: String): Boolean = try { ours(uri)?.let { Hub.app.contentResolver.delete(it, null, null) > 0 } ?: false } catch (_: Exception) { false }

    /** Plays a saved file inside the page: GET …/fahm-media?u=<address or path>, with Range. */
    fun stream(req: android.webkit.WebResourceRequest): android.webkit.WebResourceResponse? {
        val u = req.url
        if (u.host != MainActivity.SHELL_HOST || u.path != "/fahm-media") return null
        val gone = android.webkit.WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), null)
        return try {
            val want = u.getQueryParameter("u") ?: return gone
            val fd = ours(want)?.let { Hub.app.contentResolver.openFileDescriptor(it, "r") }
                ?: Files.checked(want)?.let { ParcelFileDescriptor.open(it, ParcelFileDescriptor.MODE_READ_ONLY) } ?: return gone
            val size = fd.statSize
            val mime = ours(want)?.let { Hub.app.contentResolver.getType(it) } ?: Files.mime(want)
            val r = req.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value?.let { Regex("bytes=(\\d+)-(\\d*)").find(it) }
            val from = r?.groupValues?.get(1)?.toLongOrNull() ?: 0L
            val to = (r?.groupValues?.get(2)?.toLongOrNull() ?: (size - 1)).coerceAtMost(size - 1)
            val h = hashMapOf("Accept-Ranges" to "bytes", "Content-Length" to "${to - from + 1}", "Cache-Control" to "no-store")
            if (r != null) h["Content-Range"] = "bytes $from-$to/$size"
            android.webkit.WebResourceResponse(mime, null, if (r != null) 206 else 200, if (r != null) "Partial Content" else "OK", h, Part(fd, from, size))
        } catch (_: Exception) { gone }
    }

    /** The file from `from` on. Some WebViews skip to the start of the range by themselves, others do not: both work. */
    private class Part(fd: ParcelFileDescriptor, private val from: Long, private val size: Long) : java.io.InputStream() {
        private val f = ParcelFileDescriptor.AutoCloseInputStream(fd)
        private var at = -1L
        private fun go() { if (at < 0) { f.channel.position(from); at = from } }
        override fun skip(n: Long): Long {
            if (at < 0) { go(); if (n == from) return n }
            val k = n.coerceIn(0, size - at); at += k; f.channel.position(at); return k
        }
        override fun available(): Int = (if (at < 0) size else size - at).coerceIn(0, Int.MAX_VALUE.toLong()).toInt()
        override fun read(): Int { go(); val b = f.read(); if (b >= 0) at++; return b }
        override fun read(b: ByteArray, o: Int, l: Int): Int { go(); val n = f.read(b, o, l); if (n > 0) at += n; return n }
        override fun close() = f.close()
    }

    fun exists(uri: String): Boolean = try { ours(uri)?.let { u -> Hub.app.contentResolver.openFileDescriptor(u, "r")?.use { it.statSize > 0 } } ?: false } catch (_: Exception) { false }

    /** how: "open" or "share". False when no app on this phone can take it. */
    fun show(act: Activity, uri: String, mime: String, how: String): Boolean = try {
        val u = ours(uri)
        if (u == null) false else {
            val i = if (how == "share") Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u) else Intent(Intent.ACTION_VIEW).setDataAndType(u, mime)
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            i.clipData = android.content.ClipData.newRawUri("", u)
            act.startActivity(Intent.createChooser(i, null).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); true
        }
    } catch (_: Exception) { false }
}
