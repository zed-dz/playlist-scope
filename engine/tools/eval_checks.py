"""Score the Arabic check settings on real lessons. usage: python eval_checks.py <engine dir> <clip dir>
Needs eval_asr.py runs first (same clip dir)."""
import os; os.chdir(os.path.dirname(os.path.abspath(__file__)))
"""Score the app's own compare (doubts.from_second_model) with different filters."""
import sys, json, copy
SHOW = "--misses" in sys.argv
sys.argv = [sys.argv[0], sys.argv[1], sys.argv[2]]
exec(open("eval_asr.py", encoding="utf-8").read().replace("\nmain()\n", "\n"))
import second_ear

def marks(words_t, words_l, pass1=False, **kw):
    segs = split_by_words([{"start": w[0], "end": w[1], "word": w[2], "p": w[3]} for w in words_t])
    if pass1:
        doubts.from_low_probability(segs); doubts.from_mushaf(segs)
    flat = [w for s in segs for w in s["_w"]]
    doubts.from_second_model(segs, second_ear.join_clitics([w[2].strip() for w in words_l]), fix=second_ear.spell, **kw)
    out = set(); k = 0
    for s in segs:
        idx = {d["i"] for d in s.get("doubt") or [] if d["alts"]}
        toks = s["text"].split()
        # map token index -> flat word index
        acc = ""; ti = []
        for w in s["_w"]:
            ti.append(len(acc.split())); acc += w["word"]
        for j, t in enumerate(ti):
            if t in idx: out.add(k + j)
        k += len(s["_w"])
    return flat, out

V = {"now (live)": {}, "+real words": {"known": second_ear.known},
     "+real, no inserts": {"known": second_ear.known, "inserts": False},
     "+real, no inserts, no deletes": {"known": second_ear.known, "inserts": False, "deletes": False},
     "pass 1 only (low p + mushaf)": {"pass1": True, "known": lambda w: False, "inserts": False, "deletes": False},
     "FINAL: pass 1 + chosen check": {"pass1": True, "known": second_ear.known, "inserts": False, "deletes": False}}
for name, kw in V.items():
    caught = wrong = ff = right = total = mins = 0
    for clip in sorted(CLIPS.glob("*.wav")):
        if clip.stem.startswith("probe"): continue
        tw = json.loads((OUT / f"{clip.stem}.turbo.json").read_text(encoding="utf-8"))["words"]
        lw = json.loads((OUT / f"{clip.stem}.lemura.json").read_text(encoding="utf-8"))["words"]
        flat, mk = marks(tw, lw, **kw)
        total += len(mk); mins += (tw[-1][1] - tw[0][0]) / 60
        for s, e, su, ay, ex, (jlo, jhi) in recitations(tw):
            ref = [K(t) for t in ex[jlo:jhi]]
            ids = [i for i, w in enumerate(flat) if w["end"] > s - 0.6 and w["start"] < e + 0.6 and K(w["word"])]
            base = [K(flat[i]["word"]) for i in ids]
            sm = difflib.SequenceMatcher(None, base, ref, autojunk=False)
            ok = set()
            for b in sm.get_matching_blocks(): ok.update(range(b.a, b.a + b.size))
            bl = [b for b in sm.get_matching_blocks() if b.size]
            bl = trim_basmala(bl, ex, jlo)
            if not bl: continue
            for p in range(bl[0].a, bl[-1].a + bl[-1].size):
                flagged = ids[p] in mk
                if p in ok: right += 1; ff += flagged
                else:
                    wrong += 1; caught += flagged
                    if SHOW and not flagged and name.startswith("FINAL"):
                        w = flat[ids[p]]
                        ctx = " ".join(flat[i]["word"].strip() for i in ids[max(0, p - 3):p + 4])
                        print(f"  MISS {clip.stem} {w['start']:.1f}s heard={w['word'].strip()!r} p={w.get('p', 0):.2f} | {ctx} | mushaf {su}:{ay} {' '.join(ex[max(0, jlo):jhi])[:90]}")
    print(f"{name:32s} catches {caught}/{wrong} wrong ({100*caught/max(1,wrong):.0f}%), false {ff}/{right} ({100*ff/max(1,right):.0f}%), marks per 10 min {10*total/mins:.0f}")
