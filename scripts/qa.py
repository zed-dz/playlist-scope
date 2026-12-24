"""QA runner. Used by CI and locally.
Usage: python3 scripts/qa.py <url>
Exit code is the number of findings (0 == pass).

1. The app opens on the start screen (no built-in playlist).
2. A sample playlist (scripts/fixtures/sample-payload.b64) is imported through
   More > Playlists and videos > Add > Upload bundle, the same way a user would.
3. The four places, then every playlist tab and every video-window tab is clicked.
"""
import sys, time, base64, gzip, os, tempfile
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173"
HERE = os.path.dirname(os.path.abspath(__file__))
findings = []
def note(sev, area, msg):
    findings.append((sev, area, msg))
    print(f"  [{sev}] {area}: {msg}")

# Sample bundle -> a temp .json file for the file picker.
raw = open(os.path.join(HERE, "fixtures", "sample-payload.b64")).read().strip()
tmpdir = tempfile.mkdtemp(prefix="ps-qa-")
bundle = os.path.join(tmpdir, "sample.json")
with open(bundle, "wb") as f:
    f.write(gzip.decompress(base64.b64decode(raw)))

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_context(viewport={"width": 1400, "height": 900}).new_page()
    errors, console_errs = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: console_errs.append(m.text)
            if m.type == "error" and "compute-pressure" not in m.text else None)
    # Thumbnails of videos YouTube has since removed return 404 from i.ytimg.com.
    # That is outside the app, so those failed loads are not findings.
    failed = []
    page.on("response", lambda r: failed.append(r.url) if r.status >= 400 else None)

    page.goto(URL, wait_until="networkidle", timeout=30000)
    page.wait_for_selector("header", timeout=15000)
    time.sleep(1)

    # 1. The four places, no preloaded playlist
    place = lambda t: page.locator(f"nav.nav-top button:has-text('{t}')").first.click(timeout=4000)
    for t in ["Today", "Lessons", "Add", "More"]:
        try:
            place(t); time.sleep(0.4); print(f"  ✓ {t}")
        except Exception as e:
            note("BUG", f"place/{t}", str(e)[:80])
    if page.locator("button.tab-btn:has-text('Videos')").count():
        note("BUG", "start", "a playlist is loaded before the user added one")

    # 2. Import the sample
    try:
        page.locator("main button:has-text('Playlists and videos')").first.click(timeout=4000)
        page.locator("main button:has-text('Add playlist or video')").first.click(timeout=4000)
        page.locator("button:has-text('Upload bundle')").first.click()
        with page.expect_file_chooser(timeout=5000) as fc:
            page.locator(".dropzone").first.click()
        fc.value.set_files(bundle)
        page.locator("button:has-text('Import bundle')").first.click()
        page.wait_for_selector("button.tab-btn:has-text('Videos')", timeout=20000)
        print("  ✓ bundle import")
    except Exception as e:
        note("BUG", "import", str(e)[:400])
        page.screenshot(path=os.path.join(tempfile.gettempdir(), "qa-import.png"))
        print("  the rest needs the sample playlist: stopped"); b.close(); sys.exit(1)

    time.sleep(1)
    for t in ["Briefing", "Videos", "Search", "Tools", "Links", "Channels", "Reports", "Compare"]:
        try:
            page.locator(f"button.tab-btn:has-text('{t}')").first.click(timeout=4000)
            time.sleep(0.4)
            print(f"  ✓ {t}")
        except Exception as e:
            note("BUG", f"tab/{t}", str(e)[:80])

    try:
        page.locator("button.tab-btn:has-text('Videos')").first.click()
        time.sleep(0.5)
        page.locator(".card.card-hover").first.click()
        time.sleep(0.5)
    except Exception as e:
        note("BUG", "videos/open", str(e)[:80])
    for vt in ["Overview", "Transcript", "Comments", "Chapters", "Quotes", "Notes", "Links", "Ask"]:
        try:
            page.locator(f".modal-content button.tab-btn:has-text('{vt}')").first.click(timeout=2500)
            time.sleep(0.3)
            print(f"  ✓ modal/{vt}")
        except Exception as e:
            note("BUG", f"modal/{vt}", str(e)[:80])

    # 3. Reload: the last opened item comes back, still no built-in playlist
    try:
        page.keyboard.press("Escape")
        page.reload(wait_until="networkidle")
        page.wait_for_selector("nav.nav-top", timeout=15000)
        place("More")
        page.locator("main button:has-text('Go on with this')").first.click(timeout=8000)
        page.wait_for_selector("button.tab-btn:has-text('Videos')", timeout=8000)
        print("  ✓ goes on with the last item")
    except Exception as e:
        note("BUG", "reload", str(e)[:80])

    for e in errors: note("BUG", "page", e[:160])
    # A static file server (CI) has no /api functions; those are checked on the live site.
    own_failed = [u for u in failed if "i.ytimg.com/" not in u and "/api/" not in u]
    if not own_failed:
        console_errs = [e for e in console_errs if not e.startswith("Failed to load resource")]
    # The page looks for the engine on this PC. Here it is off, or it refuses this test address.
    console_errs = [e for e in console_errs if "127.0.0.1:8775" not in e]
    for u in own_failed: note("WARN", "network", u[:160])
    for e in console_errs: note("WARN", "console", e[:160])
    b.close()

os.remove(bundle); os.rmdir(tmpdir)
print(f"\nTotal findings: {len(findings)}")
sys.exit(len(findings))
