"""Unit tests for the engine's pure parts. Run: python -m pytest engine -q"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import clips  # noqa: E402
import downloads  # noqa: E402
import llm  # noqa: E402
import media  # noqa: E402
import transcribe  # noqa: E402


def test_parse_json3_clips_overlaps_and_skips_empty():
    raw = json.dumps({"events": [
        {"tStartMs": 0, "dDurationMs": 4000, "segs": [{"utf8": "hello "}, {"utf8": "world"}]},
        {"tStartMs": 2000, "dDurationMs": 3000, "segs": [{"utf8": "next line"}]},
        {"tStartMs": 5000, "dDurationMs": 1000, "segs": [{"utf8": "\n"}]},
        {"tStartMs": 6000, "dDurationMs": 1000},
    ]})
    segs = media.parse_json3(raw)
    assert [s["text"] for s in segs] == ["hello world", "next line"]
    assert segs[0]["end"] == 2.0  # clipped at next start


def test_parse_vtt_dedupes_and_strips_tags():
    raw = "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<c>مرحبا</c> بكم\n\n00:00:02.500 --> 00:00:04.000\nمرحبا بكم\n\n01:02.000 --> 01:03.000\nBonjour à tous\n"
    segs = media.parse_vtt(raw)
    assert segs[0] == {"start": 1.0, "end": 2.5, "text": "مرحبا بكم"}
    assert len(segs) == 2 and segs[1]["start"] == 62.0


def test_merge_segments_respects_sentence_end():
    segs = [{"start": 0, "end": 1, "text": "this is"}, {"start": 1, "end": 2, "text": "one sentence."},
            {"start": 2, "end": 3, "text": "New one"}]
    out = media.merge_segments(segs)
    assert [s["text"] for s in out] == ["this is one sentence.", "New one"]
    assert out[0]["end"] == 2


def test_pick_caption_prefers_manual_in_video_language_then_orig_auto():
    info = {"language": "fr", "subtitles": {"en": [{"ext": "json3", "url": "u"}], "fr-FR": [{"ext": "json3", "url": "u"}]},
            "automatic_captions": {}}
    assert media.pick_caption_track(info)[:2] == ("youtube_manual", "fr-FR")
    info = {"language": None, "subtitles": {}, "automatic_captions": {"ar-orig": [{"ext": "json3", "url": "u"}], "en": []}}
    assert media.pick_caption_track(info)[:2] == ("youtube_auto", "ar")
    assert media.pick_caption_track({"subtitles": {}, "automatic_captions": {}}) is None


def test_shape_video_extracts_links_and_chapters():
    info = {"id": "abc", "title": "T", "duration": 3725, "description": "See https://x.com/a. and https://x.com/a",
            "chapters": [{"start_time": 0, "title": "Intro"}]}
    v = media.shape_video(info, 1, {"source": "youtube_manual", "lang": "en", "segments": [{"start": 0, "end": 1, "text": "hi"}]})
    assert v["duration_hms"] == "1:02:05" and v["description_links"] == ["https://x.com/a"]
    assert v["transcript"] == "hi" and v["chapters"][0]["title"] == "Intro"


def test_srt_and_vtt_format():
    segs = [{"start": 61.5, "end": 63.0, "text": "a"}]
    assert "00:01:01,500 --> 00:01:03,000" in clips.to_srt(segs)
    assert clips.to_srt(segs, offset=60).startswith("1\n00:00:01,500")
    assert clips.to_vtt(segs).startswith("WEBVTT")
    assert clips.fmt_ts(0.9999) == "00:00:01,000"


def test_build_format_video_and_audio():
    v = downloads.build_format("video", "720")
    assert "[height<=720]" in v["format"] and v["merge_output_format"] == "mp4"
    a = downloads.build_format("audio", "m4a")
    assert a["postprocessors"][0]["preferredcodec"] == "m4a"
    assert downloads.build_format("video", "nonsense")["format"].startswith("bv*[height<=1080]")


def test_safe_folder():
    assert downloads.safe_folder('a/b:c*?"') == "a_b_c___"
    assert downloads.safe_folder("") == "Downloads"


def test_llm_classify_and_estimate():
    assert llm.classify(429, "Quota exceeded per day") == "quota_exceeded"
    assert llm.classify(429, "slow down") == "rate_limit"
    assert llm.classify(413, "") == "too_large"
    assert llm.classify(401, "") == "auth"
    assert llm.est_tokens({"messages": [{"content": "x" * 3000}], "max_tokens": 100}) == 1100


def test_hallucination_filter():
    segs = [{"start": i, "end": i + 1, "text": "same"} for i in range(5)] + [{"start": 9, "end": 10, "text": "Thanks for watching"}]
    out = transcribe.detect_hallucination_loops(segs)
    assert len(out) == 2


def test_split_by_words_breaks_on_sentence_pause_and_length():
    words = [{"start": i * 0.4, "end": i * 0.4 + 0.3, "word": f" w{i}"} for i in range(40)]
    words[4]["word"] = " end."
    words[10]["start"], words[10]["end"] = 10.0, 10.3  # long pause before word 10
    for w in words[11:]:
        w["start"] += 6; w["end"] += 6
    lines = transcribe.split_by_words(words, max_words=16)
    assert lines[0]["text"] == "w0 w1 w2 w3 end."
    assert lines[1]["text"].endswith("w9") and lines[2]["text"].startswith("w10")
    assert all(len(l["text"].split()) <= 16 for l in lines)


def test_phone_return_is_noted_only_after_a_gap(monkeypatch):
    import types
    import server
    monkeypatch.setattr(server, "_phone", {"last": 0.0, "ip": "", "returns": []})
    t = [1000.0]
    monkeypatch.setattr(server.time, "time", lambda: t[0])
    req = types.SimpleNamespace(client=types.SimpleNamespace(host="192.168.1.5"),
                                url=types.SimpleNamespace(path="/api/engine/health"))
    server._phone_seen(req)          # first visit
    t[0] += 10; server._phone_seen(req)   # still here: no new return
    t[0] += 600; server._phone_seen(req)  # back after 10 min away
    r = server._phone["returns"]
    assert len(r) == 2 and r[0]["away_s"] is None and r[1]["away_s"] == 600


def test_cloud_sync_roundtrip(tmp_path, monkeypatch):
    """Files made on a cloud engine come to the PC; newer PC files and other folders are left alone."""
    import os, time, zipfile, io
    import cloud_sync
    monkeypatch.setattr(cloud_sync, "DATA_DIR", tmp_path)
    (tmp_path / "transcripts").mkdir()
    (tmp_path / "transcripts" / "a.json").write_text("cloud", encoding="utf-8")
    (tmp_path / "settings.json").write_text("{}", encoding="utf-8")
    (tmp_path / "study").mkdir()
    (tmp_path / "study" / "_mushaf.json").write_text("cache", encoding="utf-8")
    z = cloud_sync.export_zip(0)
    names = zipfile.ZipFile(io.BytesIO(z)).namelist()
    assert names == ["transcripts/a.json"]
    pc = tmp_path / "pc"
    monkeypatch.setattr(cloud_sync, "DATA_DIR", pc)
    assert cloud_sync.import_zip(z) == {"added": 1, "updated": 0, "kept": 0}
    assert (pc / "transcripts" / "a.json").read_text(encoding="utf-8") == "cloud"
    (pc / "transcripts" / "a.json").write_text("newer on pc", encoding="utf-8")
    future = time.time() + 3600
    os.utime(pc / "transcripts" / "a.json", (future, future))
    assert cloud_sync.import_zip(z)["kept"] == 1
    assert (pc / "transcripts" / "a.json").read_text(encoding="utf-8") == "newer on pc"
    bad = io.BytesIO()
    with zipfile.ZipFile(bad, "w") as w:
        w.writestr("transcripts/../../evil.txt", "x")
        w.writestr("settings.json", "x")
    assert cloud_sync.import_zip(bad.getvalue()) == {"added": 0, "updated": 0, "kept": 0}
