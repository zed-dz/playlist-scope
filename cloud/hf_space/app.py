"""Fahm Ear: Whisper turbo on the free Hugging Face ZeroGPU.

One call = one piece of audio (the engine cuts long lessons at silences). Same model, same
settings as engine/transcribe.py, so the words are the same as on the PC. Nothing is kept:
the uploaded piece is deleted after the call.
"""
import ctypes
import glob
import hmac
import json
import os
import site
import time

import gradio as gr
import spaces
from huggingface_hub import snapshot_download

import gaps  # engine/gaps.py and engine/lines.py: copied here by cloud/hf_deploy.py
import lines

MODEL = snapshot_download("deepdml/faster-whisper-large-v3-turbo-ct2")
KEY = os.environ.get("FAHM_KEY", "")
_pipe = None


def _cuda_libs():
    """CTranslate2 opens cuBLAS and cuDNN by name: load the copies that came with torch."""
    for root in site.getsitepackages():
        for pat in ("nvidia/cublas/lib/libcublas*.so*", "nvidia/cudnn/lib/libcudnn*.so*"):
            for f in sorted(glob.glob(os.path.join(root, pat))):
                try:
                    ctypes.CDLL(f, mode=ctypes.RTLD_GLOBAL)
                except OSError:
                    pass


def _seconds(path, lang, prompt, dur):
    return int(min(90, 15 + float(dur or 600) / 30))  # measured: 4-9 s for 10 minutes of audio


@spaces.GPU(duration=_seconds)
def _listen(path, lang, prompt, dur):
    global _pipe
    t0 = time.time()
    if _pipe is None:
        _cuda_libs()
        from faster_whisper import BatchedInferencePipeline, WhisperModel
        _pipe = BatchedInferencePipeline(model=WhisperModel(MODEL, device="cuda", compute_type="float16"))
    t1 = time.time()
    segs, info = _pipe.transcribe(path, batch_size=8, language=lang or None, beam_size=5, vad_filter=True,
                                  word_timestamps=True, initial_prompt=prompt or None)
    out = [{"start": s.start, "end": s.end, "text": s.text,
            "words": [[round(float(w.start), 3), round(float(w.end), 3), w.word, round(float(w.probability or 0), 3)]
                      for w in (s.words or [])]} for s in segs]
    for ws in gaps.fill(_pipe.model, gaps.samples(path), gaps.flat(out), info.language):
        out.append(gaps.as_segment(ws))
    out.sort(key=lambda s: s["start"])
    cut = [ln for s in out for ln in lines.split_by_words(
        [{"start": w[0], "end": w[1], "word": w[2], "p": w[3]} for w in s["words"]])]
    return {"segments": out, "lines": [{k: ln[k] for k in ("start", "end", "text")} for ln in cut], "lang": info.language, "lang_probability": info.language_probability,
            "duration": info.duration, "load_s": round(t1 - t0, 1), "gpu_s": round(time.time() - t0, 1)}


def transcribe(audio, lang, prompt, dur, key):
    if not KEY or not hmac.compare_digest(str(key or "").encode(), KEY.encode()):
        raise gr.Error("not allowed")
    try:
        return json.dumps(_listen(audio, lang, prompt, dur), ensure_ascii=False)
    finally:
        try:
            os.remove(audio)
        except OSError:
            pass


with gr.Blocks(title="Fahm Ear") as demo:
    gr.Markdown("Fahm Ear: speech to text for the Fahm app.")
    a, l, p, d, k = gr.File(visible=False), gr.Textbox(visible=False), gr.Textbox(visible=False), gr.Number(visible=False), gr.Textbox(visible=False)
    o = gr.Textbox(visible=False)
    gr.Button(visible=False).click(transcribe, [a, l, p, d, k], o, api_name="transcribe")

if __name__ == "__main__":
    demo.queue(max_size=8).launch(show_error=True)
