<a href="https://aminehammou.dev/tools.html"><img src="assets/header.png" width="100%" alt="Playlist Scope. Paste a YouTube playlist, get transcripts, summaries and one search across every video."></a>

# Playlist Scope

A React + Vite app for analyzing YouTube playlists. Demo data, full per-video
transcripts, an Ask Claude search across the playlist, MCP exports to Notion /
Drive / Gmail, six-report studio per playlist, multi-language support
(EN / AR / FR / ES) with TTS + translation, and a built-in AI agent that
auto-enriches partial playlists with full transcripts via web search.

**Live:** https://playlist-scope.vercel.app

## v4: the local engine (downloads, Whisper, Studio)

The web app can only read what YouTube already publishes. The **local engine**
is a small Python server on your PC that adds the heavy features:

| Feature | What it does |
|---|---|
| **Downloads** | Paste videos, playlists or channels. Parallel downloads with many connections per file, pause / resume / retry, a folder per playlist, MP4 up to 4K or MP3, optional subtitles. Jobs survive a restart. |
| **Whisper transcripts** | `faster-whisper large-v3` on your GPU (CPU fallback). Arabic, English and French get punctuated, sentence-sized lines with exact times. Results are cached. |
| **Transcript tab** | Clickable lines that jump the player, follow-along scrolling, search, "Polish with AI", line-by-line translation, export `.srt` `.vtt` `.txt` `.md`. |
| **Ask** | Multi-turn chat about the video. Answers cite `[m:ss]` moments you can click. Quick prompts in EN / AR / FR. Chats are saved. |
| **Visualize** | Summary, timeline, concept tree, flashcards, mind maps and more. Save any view as a PNG. |
| **Studio** | AI highlight reel, burned-in subtitles (original or translated), cut a clip. Uses ffmpeg. |

### Start it

1. Install once: `python -m pip install -r engine/requirements.txt`
   (needs Python 3.11+, `ffmpeg` and `node` on PATH or in `claude-tools/bin`).
2. Double-click **`Playlist Scope.cmd`**. It starts the engine and opens
   http://127.0.0.1:8775.
3. After changing the frontend, rebuild outside the project folder:
   `powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1`

The engine listens on `127.0.0.1` only, refuses other host names, and needs an
`x-ps-client` header on every write, so web pages cannot drive it. AI keys are
read on the PC (`engine/.env` or environment variables) and never reach the
browser. The order is Gemini, Anthropic, Mistral, Groq, OpenRouter, then a
local model on `127.0.0.1:8080`.

Settings: `PS_PORT` changes the port. Data lives in `%LOCALAPPDATA%\PlaylistScope`;
downloads go to `~/Videos/Playlist Scope` (change it in the Downloads tab).

Tests: `npm run test:engine`.

The public site still works without the engine, using the cloud features below.

### Transcribe every download, and تفريغ

- Downloads tab → **Transcribe every download** switch. When it is on, each finished download is transcribed.
- Engine settings → **Speech-to-text**: `auto` (GPU Whisper on a PC with an NVIDIA card, cloud otherwise), `local`, or `cloud`.
  Cloud speech-to-text uses Gemini 2.5 Flash first, then Groq Whisper large-v3, then Gemini Flash-Lite.
- Video → **تفريغ** tab: one structured document from the transcript. Headings, paragraphs, highlighted key
  terms and key sentences, summary, key takeaways, contents, key terms, quotes, action points.
  The text stays word for word: each paragraph is compared with the original lines, and if the AI changed
  words, the original text is used instead. Export as `.md`, copy, or print to PDF.

### Workshop tab

Tools that work on any text, picture or file (ideas from Arabic study tools such as Sana):

- **Study a question (تصوير المسائل)**: write a fiqh or aqida question. The app reads about 90 books and walks you through it in the order of the books of comparison: what is agreed, where they part, the views, why they differed, the strongest proofs with the answers, and what the scholars chose and why, in their own words. Short summary sentences lead, each with its texts under it and compared with them by a second reading. All other texts wait under folds. Every quote is checked against its book and carries its place. Ask more about it ("what did Ibn Taymiyyah choose?") and get quotes only. Works on the PC and on the phone alone. Code: `engine/masala.py`, `src/lib/masalaPage.js`.
- **Lesson pack**: one lesson becomes slides, a teaching guide and a full guidebook (PDF and Word). The teaching guide is the one to teach from and read fast: a map of the lesson, then stations. Each has one line, a diagram, short points with the ayah or hadith under them, links, a question and a recap. The code counts that no paragraph, ayah, hadith or table is lost; what the AI leaves out goes back in word for word. Works on the PC and on the phone alone. Code: `engine/teach.py`, `engine/teach_page.py`.
- **Transcribe a file**: upload your own MP3/WAV/M4A/MP4/MKV (engine needed). It becomes a library item with player, تفريغ, Ask and Study.
- **Text from pictures**: Arabic-aware OCR (keeps harakat and right-to-left order) through the vision AI cascade.
- **Summary**, **Study cards**, **Meeting minutes**, **Check a claim**: on pasted text, OCR text or any video transcript.
  Every quote is checked against the source in code. Study cards whose answer is not in the text are dropped;
  claims "supported" without a real quote show as "Not proven". Study cards have a practice mode (5 Leitner boxes) and CSV export.
  Each video also has a **Study** tab with the same cards, with timestamps.

### Run it off the PC (server)

The engine runs in Docker on any small Linux server. No GPU is needed (speech-to-text runs in the cloud).

```bash
docker build -t playlist-scope .
docker run -d --restart unless-stopped -p 8775:8775 -v ps-data:/data \
  -e PS_ACCESS_TOKEN=<long random text> \
  -e PS_PUBLIC_HOST=<your.domain> \
  -e PS_ALLOWED_ORIGINS=https://playlist-scope.vercel.app \
  -e GEMINI_API_KEY=... -e GROQ_API_KEY=... -e MISTRAL_API_KEY=... \
  playlist-scope
```

- Put HTTPS in front (Caddy: `your.domain { reverse_proxy localhost:8775 }`).
- Open the public site → Downloads → **On a server**, paste `https://your.domain` and the token.
  Files are kept on the server; each finished job has **Save to this device**.
- The engine refuses to listen on a public address without `PS_ACCESS_TOKEN`.
- YouTube sometimes blocks data-center IPs. If downloads fail with a bot check, set
  `YTDLP_COOKIES_FILE=/data/cookies.txt` (exported from your browser) or `YTDLP_PROXY=http://...`.
- Other settings: `PS_PORT` (or `PORT`), `PS_DATA_DIR`, `PS_DOWNLOAD_DIR`.
- CI builds this image and checks the token guard on every push.

---

## Reading tools (added 2026-12-15)

- **Pinned video on phones.** The player stays at the top while you scroll the transcript. Tap a line to jump there.
- **Both languages.** After you translate, show the original and the translation line by line. Export a 2-language `.srt`.
- **Caption languages.** *Languages* lists every caption track (human or auto) with `.srt`, `.vtt` and `.txt` for each, and sets a default language for new videos. On the website it uses Supadata (1 read per language) because YouTube blocks the server; at home it is free.
- **Fast playlists.** A playlist opens as soon as its list is read; transcripts fill in behind a progress bar.
- **Templates.** Reports: Cornell notes, quiz, outline, timeline, FAQ. Ask: more starter chips.
- **Line notes.** Write a note on any line. *Study* turns your notes into cards.
- **Skip intro and ads.** AI marks the intro, sponsor reads and outro. The player jumps over them and exports leave them out. A switch puts times in Copy and `.txt`.
- **Watchlist.** Follow a playlist or channel (`@handle` works). The app checks every 30 minutes while open and shows a badge.
- **Share pages.** *Share* saves the transcript to Vercel Blob and gives a public `/v/<id>` page.
- **MCP server.** `/api/mcp` (Bearer `PS_MCP_TOKEN`): `get_transcript`, `list_playlist_videos`, `get_shared`.
  `claude mcp add --transport http playlist-scope https://playlist-scope.vercel.app/api/mcp --header "Authorization: Bearer <token>"`
- **Bot guard.** `/api/youtube`, `/api/transcript`, `/api/claude` and `/api/share` answer only the app's own pages, with a per-IP limit.

Run everything on your PC (free captions from a home connection): `npm run build && npm run local` → http://localhost:4180

## Video links and the phone alone

- **Any video link** goes through yt-dlp, on the PC and inside the phone app. `engine/ytdlp` adds readers for the public pages of Vimeo, Reddit, Threads and Snapchat. Private and copy-protected videos stay closed.
- **When the phone cannot get a video**, YouTube links are read by Gemini and other sites are tried by `/api/grab`.
- **Offline Arabic listening on the phone** uses [lemura-arabic-asr-lite](https://huggingface.co/lemuralabs/lemura-arabic-asr-lite) in 8-bit (CC-BY-4.0). Recited Quran, 598 words: 7% word errors on the phone, 5% on the PC.

## Learn (added 2026-12-22)

On the Study screen, on the PC and on the phone. Cards and tests are made by code from the notes, never by an AI.

- **Review**: spaced repetition (FSRS) over terms, questions and verses. PC and phone share the progress.
- **Practice test**: 10 questions; you can stop and go on later, or take only your mistakes.
- **Ask your notes**: every sentence of the answer names its line. When scholars differ, it gives each view it finds.
- **Listen**: a voice reads the notes (phone voice, or Piper on a computer without an Arabic voice). It never reads verses.
- **Saved lines**, **Linked lessons**, and exports to **Anki** and **Obsidian**.

## How AI features work

The app uses a **two-source architecture** to fetch video data:

**1. Transcript + metadata** (the slow, painful part — YouTube blocks datacenter IPs):

- **Primary: Supadata.ai** (`/api/transcript`). Direct REST API with residential infrastructure. 100 requests/month free, no credit card. Returns clean structured data — no LLM hallucinations.
- **Fallback: Gemini 2.5 Flash with Google Search grounding** (`/api/claude`). Slower, occasionally produces malformed JSON or refuses on date logic — but covers what Supadata misses (no-caption videos, exhausted quota, etc.). 250 requests/day free.

**2. Derived features** (Ask Playlist, Ask Video, Extract Quotes, Generate Chapters, MCP exports):

- **Gemini** for everything except MCP exports (free, generous quota since input is already-fetched transcripts).
- **Anthropic** required for MCP exports to Notion/Drive/Gmail (Gemini doesn't speak MCP).

Routing is automatic. The frontend tries Supadata first for ingest, falls through to Gemini if Supadata fails or no key is set. For derived calls it goes straight to `/api/claude`.

## Setting up the keys

Both keys are **free** and take ~30 seconds each. You need *at least one* of them.

**Supadata (recommended for transcripts):**
1. Sign up at https://supadata.ai (Google login, no credit card)
2. Copy the key from the dashboard
3. ```bash
   vercel env add SUPADATA_API_KEY production --sensitive   # paste the key when asked
   ```

**Gemini (recommended for everything else):**
1. Get key at https://aistudio.google.com/apikey
2. ```bash
   vercel env add GEMINI_API_KEY production --sensitive   # paste the key when asked
   ```

**Anthropic (only for MCP exports):**
```bash
vercel env add ANTHROPIC_API_KEY production --sensitive   # paste the key when asked
```

With Supadata + Gemini set, you get effectively unlimited free use for personal-scale playlists: Supadata burns one credit per video (100/month), Gemini handles everything else within its 250/day window.

## Local development

```bash
git clone <your-repo-url>
cd playlist-scope-app
npm install
npm run dev    # localhost:5173

# To test the proxy locally:
npx vercel dev     # serves frontend + /api/claude on localhost:3000
# Set ANTHROPIC_API_KEY in .env first
```

## Deploy

```bash
git push origin main
```

CI (`.github/workflows/ci.yml`) runs the build, Playwright QA and the Docker engine check.
Vercel (project `playlist-scope`, team amines-projects) builds and deploys every push to `main` by itself,
and gives every other branch a preview link.

The API keys live in Vercel as **sensitive** (write-only) variables for Production and Preview.
They are read only by the functions in `api/` and never reach the browser bundle (Vite exposes only `VITE_*`).

The AI proxy (`api/claude.js` → `api/_lib/claude-proxy.js`) reads any number of keys per provider
(`GEMINI_API_KEY`, `GEMINI_API_KEY_2`, ... and the same for GROQ, MISTRAL, OPENROUTER, ZAI, NVIDIA,
DEEPSEEK, CEREBRAS, ANTHROPIC). Free providers go first, Anthropic last. A key that fails is skipped
for a while; it never blocks the others.

## The AI enrichment agent

When you add a playlist via URL, the Supabase Edge Function enumerates videos
(titles, durations, uploaders, IDs) but can't fetch transcripts —
[YouTube blocks datacenter IPs from caption access](https://github.com/yt-dlp/yt-dlp/issues/10128).

The Enrichment panel on Briefing fixes this. Click "Enrich N videos" — the
agent walks each missing transcript, uses Gemini's Google Search grounding
to find it, persists each result, then moves on. Pause / resume / retry.
Roughly 15–30s per video, with a 7s polite delay between videos to fit
under Gemini's 10 RPM free-tier rate limit.

### Known operational quirks

- **Gemini 2.5 Flash thinking mode** consumes the output token budget on
  hidden reasoning if not disabled. The proxy explicitly sets
  `thinkingConfig: { thinkingBudget: 0 }` so all tokens go to visible content.
- **Gemini occasionally emits unescaped `"` characters** inside JSON string
  values (e.g. `"transcript": "...the \"spacing effect,\" a well-doc..."` →
  unescaped quotes break `JSON.parse`). `src/lib/ingest.js` includes a
  `repairJsonStringQuotes` recovery pass that catches the dominant failure
  mode without affecting already-valid JSON.
- **Free-tier rate limits are tight.** Gemini 2.5 Flash free tier is
  10 RPM / 250 RPD on most regional accounts. A 100-video playlist will
  exhaust the daily quota partway through. For sustained use, set a paid
  Gemini key or use `ANTHROPIC_API_KEY` instead (proxy auto-selects).
- **Gemini 2.0 Flash is off the free tier** as of late 2025 — returns
  `quota: 0`. Stick with `gemini-2.5-flash`.

## Architecture

```
playlist-scope-app/
├── src/
│   ├── App.jsx                    # orchestrator
│   ├── styles/global.css          # Tailwind + design tokens
│   ├── lib/                       # api (with proxy routing), ingest, storage, ...
│   ├── hooks/                     # useLibrary, useEnrichmentAgent
│   └── components/
│       ├── EnrichmentPanel.jsx    # agent UI
│       ├── SettingsModal.jsx      # bring-your-own-key
│       ├── modal/                 # 3 modal types + 8 video sub-tabs
│       └── tabs/                  # 9 main tabs
├── api/                           # Vercel functions
│   ├── claude.js                  # /api/claude  — many-provider AI proxy
│   ├── transcript.js              # /api/transcript — Supadata proxy
│   └── _lib/                      # their logic (web Request -> Response)
├── scripts/fixtures/sample-payload.b64  # sample playlist, used only by the QA test
├── scripts/qa.py                  # Playwright suite
└── vercel.json                    # build, function limits, SPA rewrite
```

Storage: `window.storage` (artifact) → `localStorage` → in-memory fallback.

Ingest server: Supabase Edge Function at
`https://dccrfsxwmyqhghvtnabl.supabase.co/functions/v1/playlist-ingest`.

## QA

```bash
npm run build
npx playwright install chromium
python3 -m http.server 4173 --directory dist &
python3 scripts/qa.py http://127.0.0.1:4173
```

## License

MIT.

Made by [Amine Hammou](https://aminehammou.dev), a misfit, and proud of it. More free tools: [aminehammou.dev/tools](https://aminehammou.dev/tools.html)
