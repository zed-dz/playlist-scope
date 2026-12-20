"""One-time export of the Arabic check model to ONNX (the engine itself never needs NeMo).

Model: lemuralabs/lemura-arabic-asr-lite (CC-BY-4.0, FastConformer-CTC, 115M parameters).
https://huggingface.co/lemuralabs/lemura-arabic-asr-lite

Steps (Python 3.11 venv; NeMo 3.0 needs torch 2.7, not newer):
    uv venv --python 3.11 nemo-export
    uv pip install --python nemo-export/Scripts/python.exe "torch==2.7.1" "torchaudio==2.7.1" --index-url https://download.pytorch.org/whl/cpu
    uv pip install --python nemo-export/Scripts/python.exe "nemo_toolkit[asr]" onnx
    curl -L -o asr_final.nemo https://huggingface.co/lemuralabs/lemura-arabic-asr-lite/resolve/main/asr_final.nemo
    nemo-export/Scripts/python.exe export_lemura.py <folder with asr_final.nemo>

Then copy model.onnx and vocab.txt to %LOCALAPPDATA%/PlaylistScope/models/lemura-ar/.
Checked 2026-12-20: the ONNX output matched NeMo word for word on a 30 s lesson clip.
"""
import sys
from pathlib import Path

import nemo.collections.asr as nemo_asr

d = Path(sys.argv[1])
m = nemo_asr.models.ASRModel.restore_from(str(d / "asr_final.nemo"), map_location="cpu")
m.eval()
m.export(str(d / "model.onnx"))
with (d / "vocab.txt").open("w", encoding="utf-8") as f:
    for i, tok in enumerate([*m.tokenizer.vocab, "<blk>"]):
        f.write(f"{tok} {i}\n")
print("exported", len(m.tokenizer.vocab))
