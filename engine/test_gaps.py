"""Missed sentences: where speech has no words, and which new words are believed."""
import gaps


def w(s, e, word="كلمة", p=0.9):
    return {"start": s, "end": e, "word": word, "p": p}


def test_finds_a_hole_with_speech():
    words = [w(0, 1), w(1, 2), w(9, 10)]
    assert gaps.find(words, [(0, 2), (3, 8), (9, 10)], 10) == [(2.75, 8.25)]


def test_silence_and_short_sounds_are_not_holes():
    words = [w(0, 1), w(9, 10)]
    assert gaps.find(words, [(0, 1), (9, 10)], 10) == []
    assert gaps.find(words, [(4, 5)], 10) == []            # one second of sound: a cough


def test_hole_at_the_start_and_at_the_end():
    assert gaps.find([w(10, 11)], [(0, 5), (13, 19)], 20) == [(0.0, 5.25), (12.75, 19.25)]
    assert gaps.find([], [(1, 6)], 10) == [(0.75, 6.25)]


def test_a_word_stretched_over_a_hole_does_not_hide_it():
    assert gaps.find([w(0, 9), w(9, 10)], [(0, 10)], 10)
    assert gaps.find([{"start": 0, "end": 9}, w(9, 10)], [(0, 10)], 10) == []   # an old whole line counts in full


def test_believed_words():
    good = [w(i * .5, i * .5 + .4, x) for i, x in enumerate("قال الله تعالى في كتابه".split())]
    assert gaps._plausible(good, 3)
    assert not gaps._plausible([], 3)
    assert not gaps._plausible([{**x, "p": 0.3} for x in good], 3)           # a guess
    assert not gaps._plausible(good, 60)                                     # five words for a minute of speech
    assert not gaps._plausible(good, 0.5)                                    # too fast for a human
    assert not gaps._plausible([w(i, i + .5, "نعم") for i in range(9)], 9)   # a loop
    assert not gaps._plausible([w(0, 1, "اشتركوا"), w(1, 2, "في"), w(2, 3, "القناة")], 3)


def test_fill_gives_times_in_the_whole_audio(monkeypatch):
    from types import SimpleNamespace as N
    calls = []

    class Model:
        def transcribe(self, audio, **k):
            calls.append(len(audio))
            return [N(no_speech_prob=0.1, words=[N(start=0.5 * i, end=0.5 * i + .4, word=f" w{i}", probability=0.9) for i in range(6)]),
                    N(no_speech_prob=0.9, words=[N(start=4, end=5, word=" noise", probability=0.9)])], None
    monkeypatch.setattr(gaps, "_speech", lambda a: [(3, 8)])
    out = gaps.fill(Model(), [0] * (10 * gaps.RATE), [w(0, 2, "a"), w(9, 10, "b")], "ar")
    assert len(out) == 1 and out[0][0]["start"] == 2.75 and [x["word"] for x in out[0]] == [f" w{i}" for i in range(6)]
    assert calls == [int(8.25 * gaps.RATE) - int(2.75 * gaps.RATE)]
    assert gaps.fill(Model(), [0] * (10 * gaps.RATE), [], "ar", stop=lambda: True) == []
