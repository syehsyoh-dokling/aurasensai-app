"""Builds a two-way conversation to test speaker labels and own-voice removal.

Three voices: the wearer of the device ("U", who also records an enrolment sentence) and
two other people ("A" and "B"). One of the wearer's replies starts while A is still
talking. A car horn and a steady background hum are mixed in.

Limits of this test: the voices are two Windows text-to-speech voices (B is A's voice
re-pitched), and everything is mixed by adding signals, with no room. Real people in a
real room are harder.

  tools/out/dialogue/dialogue.wav      the conversation, 48 kHz
  tools/out/dialogue/enrol.wav         the wearer reading an enrolment sentence
  tools/out/dialogue/truth.json        who spoke when, and what they said

Run from the project root, after tools/tts.ps1:  python tools/make_dialogue.py
"""
import json
import os

import numpy as np
import soundfile as sf

from make_demo_audio import ROOT, SR, band, coloured_noise, fade, horn, load, place, repitch, set_rms

OUT = os.path.join(ROOT, "tools", "out", "dialogue")

# (voice file, speaker, pause before it in seconds; negative = starts before the previous one ends)
SCRIPT = [
    ("dlg_a1", "A", 0.5, "Hi, are you ready to go? The taxi is waiting outside."),
    ("dlg_u1", "U", 0.5, "Almost. I just need to find my keys."),
    ("dlg_a2", "A", 0.5, "They are on the kitchen table, right next to your phone."),
    ("dlg_u2", "U", -0.9, "Oh, thank you, I can see them now."),
    ("dlg_b1", "B", 0.6, "Please do not forget the tickets for the concert tonight."),
    ("dlg_u3", "U", 0.5, "I already have them in my bag."),
    ("dlg_a3", "A", 0.5, "Great. Then we should leave before the traffic gets worse."),
]
LEVEL = {"U": 0.09, "A": 0.05, "B": 0.05}  # the wearer's mouth is closest to the microphone


def voice(name, speaker):
    x = load(name)
    if speaker == "B":
        x = repitch(x, 0.84)
    return set_rms(x, LEVEL[speaker])


def main():
    os.makedirs(OUT, exist_ok=True)
    clips = []
    cursor = 0.0
    for name, speaker, pause, text in SCRIPT:
        x = voice(name, speaker)
        start = cursor + pause
        clips.append((x, start, speaker, text))
        cursor = start + len(x) / SR
    horn_at = cursor + 0.8
    total = int((horn_at + 2.0) * SR)

    mix = np.zeros(total, dtype=np.float32)
    turns = []
    for x, start, speaker, text in clips:
        mix += place(total, x, start)
        turns.append({"speaker": speaker, "start": round(start, 2), "end": round(start + len(x) / SR, 2), "text": text})
    mix += place(total, set_rms(horn(0.9), 0.08), horn_at)
    mix += set_rms(band(coloured_noise(total, 2), 60, 1500), 0.012)

    peak = float(np.max(np.abs(mix)))
    mix = fade(mix * min(1.0, 0.9 / peak), 0.05)
    sf.write(os.path.join(OUT, "dialogue.wav"), mix, SR, subtype="PCM_16")
    sf.write(os.path.join(OUT, "enrol.wav"), fade(set_rms(load("enrol_u"), LEVEL["U"])), SR, subtype="PCM_16")
    truth = {"turns": turns, "events": [{"kind": "horn", "start": round(horn_at, 2), "end": round(horn_at + 0.9, 2)}],
             "background": "low hum, about 12 dB below the other voices"}
    with open(os.path.join(OUT, "truth.json"), "w", encoding="utf-8") as f:
        json.dump(truth, f, indent=1)
    for t in turns:
        print(f"{t['start']:6.2f}-{t['end']:6.2f}  {t['speaker']}  {t['text']}")
    print(f"horn at {horn_at:.2f} s, total {total / SR:.1f} s")


if __name__ == "__main__":
    main()
