"""Cut a run of timed words into subtitle-sized lines (engine and cloud/hf_space)."""
from __future__ import annotations

import re

SENTENCE_END = re.compile(r"[.!?؟۔…]$")
SOFT_BREAK = re.compile(r"[,،;:؛]$")


def split_by_words(words: list[dict], max_words: int = 16, max_sec: float = 7.0, gap: float = 0.8) -> list[dict]:
    """Batched Whisper returns ~30 s chunks. Re-cut them into subtitle-sized
    lines using word timestamps: end a line at a full stop, at a pause, or
    when it gets too long (soft-breaking at a comma when possible)."""
    lines, cur = [], []

    def flush():
        if cur:
            text = "".join(w["word"] for w in cur).strip()
            text = re.sub(r"\s+", " ", text)
            if text:
                lines.append({"start": round(cur[0]["start"], 2), "end": round(cur[-1]["end"], 2), "text": text,
                              "_w": list(cur)})
        cur.clear()

    for w in words:
        if cur and (w["start"] - cur[-1]["end"]) > gap:
            flush()
        cur.append(w)
        token = w["word"].strip()
        dur = cur[-1]["end"] - cur[0]["start"]
        if SENTENCE_END.search(token) and len(cur) >= 3:
            flush()
        elif len(cur) >= max_words or dur >= max_sec:
            # back off to the last comma inside the line if there is one
            cut = next((i for i in range(len(cur) - 1, 2, -1) if SOFT_BREAK.search(cur[i]["word"].strip())), None)
            if cut is not None and cut < len(cur) - 1:
                rest = cur[cut + 1:]
                del cur[cut + 1:]
                flush()
                cur.extend(rest)
            else:
                flush()
    flush()
    return lines
