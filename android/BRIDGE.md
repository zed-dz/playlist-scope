# PSNative bridge (phone app <-> web app)

The Android app exposes `window.PSNative` (Kotlin `@JavascriptInterface`). Existing calls stay as they are:
`saveBase64`, `printPage`, `printHtml`, `openExternal`, `isApp`.

All new calls are synchronous and return quickly. Long work runs in a foreground service and reports
through one global callback the web app installs:

```js
window.PSNativeEvent = (ev) => { /* ev = { job, type: 'progress'|'done'|'error', ...fields } */ };
```

Kotlin calls it with `web.evaluateJavascript("window.PSNativeEvent&&window.PSNativeEvent(" + json + ")")`
on the UI thread. `job` is the id the web app passed in.

## Version
- `PSNative.bridgeVersion(): Int` -> 9 for this contract (2 = models and jobs, 4 = `grab`, 5 = `speak`, 6 = `kvGet`/`kvSet`).
- `PSNative.kvGet(key): String`, `PSNative.kvSet(key, value): Boolean`: app files shared by the PC's page and
  the bundled app (two origins, two browser storages). Keys: `ps:learn:pc`, `ps:learn:progress`.

## On-device models
- `PSNative.models(): String` -> JSON array:
  `[{ "id": "llm-gemma4-e2b", "kind": "llm"|"stt"|"ocr", "name": "...", "sizeMb": 2580,
      "installed": true, "downloading": false, "progress": 0.0, "note": "..." }]`
- `PSNative.downloadModel(id: String)` -> starts or resumes a download (foreground service, resumable,
  Wi-Fi or any network). Events: `{job: "dl:"+id, type:"progress", progress:0..1, mb}`, then `done` or `error`.
- `PSNative.cancelDownload(id)`, `PSNative.deleteModel(id)`.
- `PSNative.freeSpaceMb(): Int`.

Model set (ids are fixed):
| id | kind | what |
| --- | --- | --- |
| `llm-gemma4-e2b` | llm | LiteRT-LM Gemma 4 E2B (`gemma-4-E2B-it.litertlm`, ~2.6 GB) |
| `stt-lemura` | stt | Arabic FastConformer CTC int8 + the Whisper tiny int8 language check + Silero VAD + `spell.tsv`. First choice for Arabic |
| `stt-whisper-small` | stt | sherpa-onnx Whisper small int8 + Silero VAD (~380 MB) |
| `stt-whisper-base` | stt | sherpa-onnx Whisper base int8 (~160 MB), the fast option |
| `ocr-ara` | ocr | Tesseract `ara` + `eng` traineddata (~30 MB) |

## Jobs
- `PSNative.llm(job, system, prompt, maxTokens: Int)` -> events `progress {tokens}`, `done {text}`, `error {message}`.
- `PSNative.ocr(job, base64Image, lang: "ar"|"en"|"auto")` -> `done {text}`.
- `PSNative.stt(job, path, lang: "ar"|"en"|"auto")` -> `progress {progress}`, `done {segments:[{start,end,text}], text, duration, lang}`.
- `PSNative.cancelJob(job)`.
- Added: `PSNative.sttWithModel(job, path, lang, modelId)` -> like `stt`, but with a chosen model
  (`stt-whisper-small` | `stt-whisper-base`). `stt` uses `stt-lemura` for Arabic if installed; other languages use small if installed, else base.
- Extra fields the native side adds (safe to ignore): llm `done` also has `tokens, loadMs, ms, decodeTps`;
  stt `progress` has `segments` (count so far), `done` has `model, ms, loadMs`; ocr `done` has `confidence, ms`.
- Errors always look like `{job, type:"error", message}`. A cancelled job ends with `message: "cancelled"`.
- Model jobs run one at a time (6 GB phone): a second `llm`/`stt`/`ocr` call waits in a queue.

## Files (large media without base64 blobs in JS memory)
- `PSNative.fileOpen(name): String` -> handle. `PSNative.fileAppend(handle, base64Chunk)`.
  `PSNative.fileClose(handle): String` -> absolute path inside app storage.
- `PSNative.pickMedia(job)` -> system picker for audio/video; `done {path, name, size}`.
- `PSNative.recordStart(job)` / `PSNative.recordStop(job)` -> records the microphone to m4a;
  `done {path, duration}` after stop. Recording continues with the screen off (foreground service).
- `PSNative.deleteFile(path): Boolean`.
- Added: `PSNative.readFileBase64(path, offset, length): String` -> base64 of up to `length` bytes
  (max 8 MB per call) starting at `offset`; `""` at end of file. For chunked uploads.
- Added: `PSNative.fileInfo(path): String` -> JSON `{size, name, mime, path}`, or `{}` if not found.
- `pickMedia` `done` also has `mime`. `recordStart` sends `progress {recording:true, path}` once it records;
  `recordStop(job)` sends `done {path, duration, size, name}` to the stop job (and to the start job if different).
  The first `recordStart` asks for the microphone permission; if refused: `error {message:"microphone permission denied"}`.
- All file calls only touch the app's own storage (paths outside it are ignored), and never the models folder.

## Share sheet (files)
Audio, video, pictures and PDFs shared to the app (one or many) are copied into app storage, then, once the
page has loaded, the page gets
`window.PSNativeEvent({job:"share", type:"files", files:[{path, name, mime, size}]})`
(the native side waits up to 10 s for `window.PSNativeEvent` to exist). Text/link shares still arrive as the
`ps-shared` window event, as before.

## Printing
- `PSNative.printToPdf(html, name)` -> Android print dialog with "Save as PDF" (Arabic renders right).

## Offline app shell
The built web app (`dist/`) is copied into the APK assets and served at
`https://appassets.androidplatform.net/` with `WebViewAssetLoader`. Load order:
PC on Wi-Fi -> PC; else the bundled shell (works with no internet). The page is
`https://appassets.androidplatform.net/index.html`; unknown paths without a file extension get index.html,
missing files get 404. `.wasm` is served as `application/wasm`, `.js/.mjs` as `text/javascript`.
The service worker (`/sw.js`) may register; its fetches are answered from the bundled files too.
Debug: `adb shell am start -n com.zeddz.playlistscope/.MainActivity --ez shell true` forces the bundled
shell (`--ez shell false` goes back to normal). If an APK was built without `dist/`, it opens the cloud app instead. The web app calls the cloud API at
`https://playlist-scope.vercel.app/api/...` when it runs from the bundled shell (absolute base URL).

## Video links (bridge 4)
- `PSNative.grab(job, url)` -> takes the sound of a video link (YouTube, TikTok, Instagram, Facebook, X and more)
  with the phone's own internet. It uses yt-dlp inside the app, which updates itself. Events: `progress`,
  `done` with the file path and the title, or `error {message}`. The code is in `Grab.kt`.

## Voice (bridge 5)
- `PSNative.speak(job, text, lang, rate)` -> the phone's own voice reads the text; `done` when it ends or is stopped,
  `error {message}` when the phone has no voice for the language. `PSNative.stopSpeak()` stops it. Code: `Speak.kt`.

## Notes and the reminder (bridge 7)
- `PSNative.notePut(id, metaJson, bodyJson)` -> true when saved; `noteList()` -> JSON `[{id, kind:"mine"|"pc"|"gone"|"pack"|"op", made}]`;
  `noteGet(id)` -> bodyJson or `""`; `noteDelete(id)`. Plain files in `filesDir/notes`. "mine" = made on this phone,
  "pc" = a copy of a PC lesson for reading without the PC,
  "gone" = you deleted it (made = when).
- `PSNative.setReminder(at, title, text)` -> one notification a day at `HH:MM` (`""` = off). It stays quiet when
  `learn-progress.json` shows cards done that day. False = Android does not allow notifications. `getReminder()` -> `HH:MM` or `""`.
  Code: `Remind.kt`. A tap runs `window.psToday()`.

## Storage (bridge 8)
- `PSNative.storage()` -> JSON in bytes `{models, notes, media, inUse, unused, recordings, yours, page}`. `unused` = sound from links no note names,
  `recordings` = `rec-*` and shared files no note names (maybe the only copy: they never go by themselves), `yours` = their names.
- `PSNative.cleanUnused(how)` -> bytes freed, as text. `auto` = unused files older than 3 days, `hand` = all unused files,
  `all` = also the recordings. It does nothing while a job runs.
- `window.psHold()`: true = you read or type now, so the app does not move to the PC's page.
- The Back button calls `window.psBack()`: true = the page did something, else the app goes back or closes.

## Files, videos and long work with no PC (bridge 9)
Every file goes to `Downloads/Fahm`. An older file is never overwritten. Events go to `window.PSNativeEvent` as for the other jobs.
- `PSNative.makeFile(job, html, name, kind)` -> `kind`: `pdf` (A4), `docx` (one picture for each PDF page, so Word shows exactly the PDF)
  or `slides` (one page of 1920x1080 for each slide). `done {uri, name, mime, pages, size}`. Code: `Paper.kt`, `android/print/PdfMaker.java`.
  `<!--PAGES n-->` in the page = put the page numbers here, from page n on. The page is printed, counted, and printed again with the
  numbers. `src/lib/paper.js` adds that marker and puts the margins inside the page (`@page` margins cut the right edge in older WebViews).
- `PSNative.fileThere(uri)` -> true when the file is still there. `PSNative.fileRemove(uri)` -> true when it was deleted.
  `PSNative.showFile(uri, mime, how)` -> `open` or `share`; false = no app can open it.
- `PSNative.fetchVideo(job, url, opts)` -> opts `{key, kind:"video"|"audio", quality, subs}`: yt-dlp inside the app; picture and sound are joined
  on the phone. The same `key` goes on where it stopped; `PSNative.fetchDrop(key)` throws the half file away. `PSNative.fetchList(job, url)` -> the
  videos of a playlist or channel. Code: `Fetch.kt`.
- `PSNative.cutVideo(job, opts)` -> opts `{uri, name, ranges:[{start,end}], cues:[{start,end,text}]}`: one clip from the parts, with the subtitles
  drawn on it. Code: `Cut.kt`.
- `https://appassets.androidplatform.net/fahm-media?u=<uri>` plays a file of this phone (it answers ranges, so seeking works).
- `PSNative.fromNet(path)`: this sound came from the internet and is in use now. It goes by itself after 3 days without use. Never call it for a file the user shared.
- `PSNative.hold(job, title)` / `release(job)`: Android keeps the app awake while the page works. `job` starts with `hold:`.
- Notes of kind `pack` = slides and a guidebook, `op` = a change made while the PC was off (`src/lib/ops.js` sends it later).
- `gradle -PpsAbi=x86_64` builds a test APK for an emulator. The normal APK is arm64.
- `PSNative.readPage(job, url)` (bridge 10) -> `{text}`: one fatwa page of `https://ferkous.app/home/index.php?q=fatwa-<number>`, and no other address. The phone reads it itself; the server never does.
- Notes of kind `masala` = a page of تصوير المسائل (JSON of `engine/masala.py`; `src/lib/masail.js` keeps and syncs it).
