"""Find speech that fast (batched) Whisper left out, and listen to it again.

Batched Whisper silently drops whole sentences (2026-12-22: in all 12 ten-minute test lessons,
some of them recited ayat). A dropped sentence is the worst error a transcript can have, because nothing
shows it is missing. So: where the voice detector hears speech and there are no words, that
stretch is listened to again on its own. Used by the PC engine and by the free cloud GPU
(cloud/hf_space), so both write the same words.
"""
from __future__ import annotations

import re

RATE = 16000
VERSION = 1         # kept in the transcript: older ones were not checked
MIN_HOLE = 2.0      # seconds without words worth a look
MIN_SPEECH = 1.5    # seconds of speech inside it
MAX_WORD = 1.2      # a word next to a hole can be stretched over it: count only this much
PAD = 0.25
# What Whisper writes over noise or silence (it learned from subtitles), never said in a lesson.
JUNK = re.compile(r"المترجم للقناة|اشتركوا في القناة|نانسي قنقر|Sous-titres|Merci d'avoir regardé|Thanks for watching", re.I)


def find(words: list[dict], speech: list[tuple[float, float]], duration: float) -> list[tuple[float, float]]:
    """[(start, end)] holes between words that hold speech."""
    out, at = [], 0.0
    # whole lines (old transcripts keep no word times) count in full
    spans = [(w["start"], min(w["end"], w["start"] + MAX_WORD) if "word" in w else w["end"]) for w in sorted(words, key=lambda w: w["start"])]
    for s, e in spans + [(duration, duration)]:
        if s - at >= MIN_HOLE:
            inside = [(max(a, at), min(b, s)) for a, b in speech if min(b, s) > max(a, at)]
            if sum(b - a for a, b in inside) >= MIN_SPEECH:
                out.append((max(at, inside[0][0] - PAD), min(s, inside[-1][1] + PAD)))
        at = max(at, e)
    return out


def _speech(audio) -> list[tuple[float, float]]:
    from faster_whisper.vad import VadOptions, get_speech_timestamps
    return [(t["start"] / RATE, t["end"] / RATE)
            for t in get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=300, speech_pad_ms=100))]


def _plausible(ws: list[dict], hole: float) -> bool:
    """Real speech, not a guess on noise: fair confidence, a human pace, no loop."""
    if not ws:
        return False
    p = sum(w["p"] or 0 for w in ws) / len(ws)
    texts = [w["word"].strip() for w in ws]
    if JUNK.search(" ".join(texts)) or len(ws) / max(hole, 0.5) < 0.3:
        return False
    return p >= 0.5 and len(ws) / max(hole, 0.5) <= 6 and len(set(texts)) >= max(1, len(texts) // 3)


def samples(file: str):
    from faster_whisper import decode_audio
    return decode_audio(file, sampling_rate=RATE)


def flat(segments: list[dict]) -> list[dict]:
    """All words of [{start, end, words: [[start, end, word, p]]}]."""
    return [{"start": w[0], "end": w[1], "word": w[2]} for s in segments for w in s.get("words") or []] \
        + [{"start": s["start"], "end": s["end"]} for s in segments if not s.get("words")]


def as_segment(ws: list[dict]) -> dict:
    return {"start": ws[0]["start"], "end": ws[-1]["end"], "text": "".join(w["word"] for w in ws),
            "words": [[w["start"], w["end"], w["word"], w["p"]] for w in ws]}


def fill(model, audio, words: list[dict], lang: str | None, stop=lambda: False) -> list[list[dict]]:
    """Groups of new words (one group per hole), with times in the whole audio.
    `model` is the plain WhisperModel, `audio` the 16 kHz samples."""
    out = []
    for a, b in find(words, _speech(audio), len(audio) / RATE):
        if stop():
            break
        segs, _ = model.transcribe(audio[int(a * RATE):int(b * RATE)], language=lang, beam_size=5,
                                   word_timestamps=True, condition_on_previous_text=False)
        ws = [{"start": round(a + float(w.start), 3), "end": round(a + float(w.end), 3), "word": w.word,
               "p": round(float(w.probability or 0), 3)}
              for s in segs if s.no_speech_prob < 0.7 for w in (s.words or [])]
        if _plausible(ws, b - a):
            out.append(ws)
    return out
