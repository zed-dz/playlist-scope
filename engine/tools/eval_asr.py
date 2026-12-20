"""Which models help the Arabic transcript? Ground truth = the mushaf, on the parts of real
lessons where the teacher recites Quran. Each model runs the way the app would run it.

usage: python eval_asr.py <engine dir> <clip dir> [models...]
"""
import difflib, json, sys, time
from pathlib import Path

ENGINE, CLIPS = Path(sys.argv[1]), Path(sys.argv[2])
sys.path.insert(0, str(ENGINE))
import doubts, study  # noqa: E402
from transcribe import split_by_words, STYLE_PROMPTS, add_cuda_dll_dirs  # noqa: E402

OUT = CLIPS / "runs"; OUT.mkdir(exist_ok=True)
WHISPER = {
    "turbo": "deepdml/faster-whisper-large-v3-turbo-ct2",
    "large-v3": "Systran/faster-whisper-large-v3",
    # an int8 copy of turbo was tried on 2026-12-20: 13.7% vs 7.2% errors on recited Quran, so not used
}
import second_ear  # noqa: E402
LEMURA = str(second_ear.MODEL_DIR)
K = doubts._mkey


def trim_basmala(bl, ex, jlo):
    """The mushaf text of an ayah 1 starts with the basmala. When the teacher says «يقول الله سبحانه
    وتعالى» and then recites, his «الله» matches the basmala's and his own words would be scored as
    misheard Quran. Drop a lone one-word match that falls inside the basmala."""
    if (len(bl) > 1 and bl[0].size == 1 and jlo + bl[0].b < 4 and ex and K(ex[0]) == K("بسم")
            and jlo + bl[1].b >= 4):
        return bl[1:]
    return bl


def run_whisper(name, clip):
    f = OUT / f"{clip.stem}.{name}.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    add_cuda_dll_dirs()
    from faster_whisper import WhisperModel, BatchedInferencePipeline
    t = time.time()
    ct = "int8_float16" if name.endswith("int8") else "float16"
    m = WhisperModel(WHISPER[name], device="cuda", compute_type=ct)
    load = time.time() - t
    t = time.time()
    segs, info = BatchedInferencePipeline(model=m).transcribe(
        str(clip), batch_size=8, language="ar", beam_size=5, vad_filter=True, word_timestamps=True,
        initial_prompt=STYLE_PROMPTS.get("ar"))
    words = [[float(w.start), float(w.end), w.word, w.probability] for s in segs for w in (s.words or [])]
    r = {"words": words, "load": round(load, 1), "run": round(time.time() - t, 1)}
    f.write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
    del m
    return r


def run_lemura(clip, base_words):
    """CTC model, no word times: read the audio in pieces of up to 20 s, cut at the
    pauses between the fast model's lines (as the app would)."""
    f = OUT / f"{clip.stem}.lemura.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    import numpy as np, onnx_asr, wave
    with wave.open(str(clip)) as w:
        a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    m = onnx_asr.load_model("nemo-conformer-ctc", LEMURA)
    lines = split_by_words([{"start": w[0], "end": w[1], "word": w[2]} for w in base_words])
    pieces, cur = [], None
    for ln in lines:
        if cur and ln["end"] - cur[0] <= 20:
            cur[1] = ln["end"]
        else:
            if cur:
                pieces.append(cur)
            cur = [ln["start"], ln["end"]]
    if cur:
        pieces.append(cur)
    t, words = time.time(), []
    for s, e in pieces:
        s0, e0 = max(0, s - 0.15), e + 0.15
        txt = m.recognize(a[int(s0 * 16000):int(e0 * 16000)], sample_rate=16000)
        toks = txt.split()
        for i, tok in enumerate(toks):  # spread the words over the piece (enough for windows)
            words.append([s + (e - s) * i / max(1, len(toks)), s + (e - s) * (i + 1) / max(1, len(toks)), " " + tok, None])
    r = {"words": words, "load": 0, "run": round(time.time() - t, 1), "pieces": len(pieces)}
    f.write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
    return r


def recitations(words):
    """[(start, end, su, ay, mushaf words, (jlo, jhi))] for lines that recite an ayah."""
    book = study.mushaf()
    lines = split_by_words([{"start": w[0], "end": w[1], "word": w[2]} for w in words])
    found = []
    for ln in lines:
        toks = ln["text"].split()
        if len(toks) < 4:
            continue
        a = [K(t) for t in toks]
        best = None
        for su, ay in study._local_candidates(ln["text"], limit=4):
            ex = [t for k in range(max(1, ay - 1), ay + 3) for t in (book.get(f"{su}:{k}") or "").split() if K(t)]
            if not ex:
                continue
            sm = difflib.SequenceMatcher(None, a, [K(t) for t in ex], autojunk=False)
            hit = sum(b.size for b in sm.get_matching_blocks())
            if hit >= 5 and (best is None or hit > best[0]):
                best = (hit, su, ay, ex, sm)
        if not best:
            continue
        hit, su, ay, ex, sm = best
        # the densest run of matches (stray common words like "الله" far away do not count)
        runs, cur = [], []
        for b in (b for b in sm.get_matching_blocks() if b.size):
            if cur and (b.a - (cur[-1].a + cur[-1].size) > 2 or b.b - (cur[-1].b + cur[-1].size) > 2):
                runs.append(cur); cur = []
            cur.append(b)
        if cur:
            runs.append(cur)
        bl = max(runs, key=lambda r: sum(b.size for b in r))
        got = sum(b.size for b in bl)
        lo, hi = bl[0].a, bl[-1].a + bl[-1].size
        jlo, jhi = bl[0].b, bl[-1].b + bl[-1].size
        if got < 5 or got / max(1, hi - lo) < 0.7 or got / max(1, jhi - jlo) < 0.7:
            continue
        found.append((ln["start"], ln["end"], su, ay, ex, (jlo, jhi)))
    return found


def semi_global(ref, hyp):
    """Edit distance of ref against the best stretch of hyp (extra words around it are free)."""
    n, m = len(ref), len(hyp)
    prev = [0] * (m + 1)
    for i in range(1, n + 1):
        cur = [i] + [0] * m
        for j in range(1, m + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] != hyp[j - 1]))
        prev = cur
    return min(prev)


def words_in(words, s, e):
    return [w[2].strip() for w in words if w[1] > s - 0.6 and w[0] < e + 0.6 and K(w[2])]


def flags(base, other):
    """Indexes of base words the other model hears differently (same rule as the app)."""
    sm = difflib.SequenceMatcher(None, [doubts.norm(w) for w in base], [doubts.norm(w) for w in other], autojunk=False)
    out = set()
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op != "equal":
            out.update(range(i1, i2))
    return out


def main():
    models = sys.argv[3:] or ["turbo", "large-v3", "lemura"]
    total = {m: [0, 0] for m in models}
    vote = {m: [0, 0, 0, 0] for m in models if m != "turbo"}  # caught, wrong, false flags, right
    union = [0, 0, 0, 0]
    for clip in sorted(CLIPS.glob("*.wav")):
        if clip.stem.startswith("probe"):
            continue
        runs = {m: (run_lemura(clip, run_whisper("turbo", clip)["words"]) if m == "lemura" else run_whisper(m, clip)) for m in models}
        print(clip.stem, {m: (r["load"], r["run"]) for m, r in runs.items()}, flush=True)
        wins = recitations(runs["turbo"]["words"]) + (recitations(runs["large-v3"]["words"]) if "large-v3" in runs else [])
        wins.sort()
        merged = wins  # windows found from either model's lines; each model is scored on all of them
        for s, e, su, ay, ex, (jlo, jhi) in merged:
            ref = [K(t) for t in ex[jlo:jhi]]
            base = words_in(runs["turbo"]["words"], s, e)
            sm0 = difflib.SequenceMatcher(None, [K(t) for t in base], ref, autojunk=False)
            b0 = [b for b in sm0.get_matching_blocks() if b.size]
            tb = trim_basmala(b0, ex, jlo)
            if tb is not b0 and tb:  # the teacher's «الله» before the ayah: score from the ayah itself
                jlo += tb[0].b
                ref = ref[tb[0].b:]
            for m, r in runs.items():
                d = semi_global(ref, [K(t) for t in words_in(r["words"], s, e)])
                total[m][0] += d
                total[m][1] += len(ref)
            # voting: which wrong turbo words does each check model flag?
            base = words_in(runs["turbo"]["words"], s, e)
            sm = difflib.SequenceMatcher(None, [K(t) for t in base], ref, autojunk=False)
            right = set()
            for b in sm.get_matching_blocks():
                right.update(range(b.a, b.a + b.size))
            bl = [b for b in sm.get_matching_blocks() if b.size]
            if not bl:
                continue
            span = range(bl[0].a, bl[-1].a + bl[-1].size)
            wrong = {i for i in span if i not in right}
            ok = {i for i in span if i in right}
            allf = set()
            for m in vote:
                fl = flags(base, words_in(runs[m]["words"], s, e))
                allf |= fl
                v = vote[m]
                v[0] += len(wrong & fl); v[1] += len(wrong); v[2] += len(ok & fl); v[3] += len(ok)
            union[0] += len(wrong & allf); union[1] += len(wrong); union[2] += len(ok & allf); union[3] += len(ok)
        print("  windows:", len(merged), flush=True)
    print("\nWER on recited Quran (lower is better):")
    for m, (d, n) in total.items():
        print(f"  {m:11s} {d}/{n} = {100 * d / max(1, n):.1f}%")
    print("\nAs a check model on the fast model's words:")
    for m, v in list(vote.items()) + [("all checks", union)]:
        print(f"  {m:11s} catches {v[0]}/{v[1]} wrong words ({100 * v[0] / max(1, v[1]):.0f}%), "
              f"false flags {v[2]}/{v[3]} right words ({100 * v[2] / max(1, v[3]):.0f}%)")


main()
