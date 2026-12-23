"""Builds the three demo scenes from synthetic stems.

Every sound is either Windows text-to-speech (tools/tts.ps1) or synthesised here,
so the clips can be redistributed freely. For each scene we write:

  public/demo/<scene>.wav          the mix the app plays
  tools/out/stems/<scene>_speech.wav   the clean talker (ground truth for evaluation)
  tools/out/stems/<scene>_noise.wav    everything else

Run from the project root:  python tools/make_demo_audio.py
"""
import os

import numpy as np
import soundfile as sf
from scipy import signal

SR = 48000
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TTS = os.path.join(ROOT, "tools", "out", "tts")
STEMS = os.path.join(ROOT, "tools", "out", "stems")
DEMO = os.path.join(ROOT, "public", "demo")
rng = np.random.default_rng(7)


def load(name):
    x, sr = sf.read(os.path.join(TTS, name + ".wav"), dtype="float32")
    assert sr == SR, sr
    return x


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)) + 1e-12))


def set_rms(x, target):
    return x * (target / rms(x))


def active_rms(x):
    """RMS over the samples where the talker is actually speaking."""
    frame = SR // 50
    n = len(x) // frame
    e = np.sqrt(np.mean(np.square(x[: n * frame].reshape(n, frame)), axis=1))
    keep = e > 0.1 * e.max()
    return float(np.sqrt(np.mean(np.square(e[keep]))))


def place(total, x, at):
    out = np.zeros(total, dtype=np.float32)
    start = int(at * SR)
    end = min(total, start + len(x))
    out[start:end] = x[: end - start]
    return out


def loop_to(x, total, offset=0):
    reps = int(np.ceil((total + offset) / len(x)))
    return np.tile(x, reps)[offset : offset + total]


def coloured_noise(total, exponent):
    """exponent 1 = pink, 2 = brown."""
    spec = np.fft.rfft(rng.standard_normal(total))
    f = np.fft.rfftfreq(total, 1 / SR)
    f[0] = f[1]
    spec /= f ** (exponent / 2)
    x = np.fft.irfft(spec, total)
    return (x / np.max(np.abs(x))).astype(np.float32)


def band(x, lo=None, hi=None, order=4):
    if lo and hi:
        sos = signal.butter(order, [lo, hi], btype="band", fs=SR, output="sos")
    elif lo:
        sos = signal.butter(order, lo, btype="high", fs=SR, output="sos")
    else:
        sos = signal.butter(order, hi, btype="low", fs=SR, output="sos")
    return signal.sosfilt(sos, x).astype(np.float32)


def reverb(x, seconds=0.5, wet=0.5):
    n = int(seconds * SR)
    ir = rng.standard_normal(n) * np.exp(-6.0 * np.arange(n) / n)
    ir[0] = 0
    tail = signal.fftconvolve(x, ir.astype(np.float32))[: len(x)]
    tail *= rms(x) / rms(tail)
    return ((1 - wet) * x + wet * tail).astype(np.float32)


def repitch(x, ratio):
    """Changes pitch and speed together, enough to make one TTS voice sound like another person."""
    up, down = (100, int(round(100 * ratio)))
    return signal.resample_poly(x, up, down).astype(np.float32)


def fade(x, seconds=0.02):
    n = int(seconds * SR)
    env = np.ones(len(x), dtype=np.float32)
    env[:n] = np.linspace(0, 1, n)
    env[-n:] = np.linspace(1, 0, n)
    return x * env


def babble(total):
    voices = []
    for i, (name, ratio) in enumerate(
        [("babble_1", 0.92), ("babble_2", 1.07), ("babble_3", 1.12), ("babble_4", 0.9), ("babble_1", 1.16), ("babble_2", 0.86)]
    ):
        v = repitch(load(name), ratio)
        v = loop_to(v, total, offset=int(rng.integers(0, len(v))))
        voices.append(set_rms(v, 1.0) * rng.uniform(0.7, 1.0))
    mix = np.sum(voices, axis=0)
    return reverb(band(mix, 150, 3400), seconds=0.7, wet=0.65)


def clink(at_list, total):
    out = np.zeros(total, dtype=np.float32)
    for at in at_list:
        n = int(0.18 * SR)
        t = np.arange(n) / SR
        partials = rng.uniform(2200, 6500, size=4)
        tone = sum(np.sin(2 * np.pi * p * t) * np.exp(-t * rng.uniform(25, 45)) for p in partials)
        out += place(total, (tone / 4).astype(np.float32), at)
    return out


def siren(seconds):
    """Wailing emergency siren: slow sweep between two pitches, rich in harmonics."""
    n = int(seconds * SR)
    t = np.arange(n) / SR
    sweep = 0.5 * (1 - np.cos(2 * np.pi * t / 3.2))
    freq = 620 + (1420 - 620) * sweep
    phase = 2 * np.pi * np.cumsum(freq) / SR
    tone = sum(np.sin(k * phase) / k**1.2 for k in (1, 2, 3, 4, 5))
    approach = np.exp(-0.5 * ((t - seconds * 0.55) / (seconds * 0.3)) ** 2)
    return fade(band((tone * approach).astype(np.float32), 400, 6000), 0.3)


def horn(seconds=0.7):
    n = int(seconds * SR)
    t = np.arange(n) / SR
    tone = sum(signal.sawtooth(2 * np.pi * f * t) for f in (415, 495))
    return fade(band(tone.astype(np.float32), 300, 5000), 0.015)


def smoke_alarm(cycles=2):
    """Temporal-three pattern used by smoke alarms: three beeps, pause, repeat."""
    beep_n = int(0.5 * SR)
    t = np.arange(beep_n) / SR
    beep = fade((np.sign(np.sin(2 * np.pi * 3150 * t)) * 0.6 + np.sin(2 * np.pi * 3150 * t) * 0.4).astype(np.float32), 0.004)
    gap = np.zeros(beep_n, dtype=np.float32)
    cycle = np.concatenate([beep, gap, beep, gap, beep, np.zeros(int(1.5 * SR), dtype=np.float32)])
    return np.tile(cycle, cycles)


def finish(name, speech, noise, snr_db):
    """Scales the noise so the talker sits snr_db above it, then writes mix and stems."""
    speech = set_rms(speech, 1.0) * (0.09 / active_rms(set_rms(speech, 1.0)))
    noise = noise * (active_rms(speech) / rms(noise)) * 10 ** (-snr_db / 20)
    mix = speech + noise
    peak = float(np.max(np.abs(mix)))
    gain = min(1.0, 0.95 / peak)
    for path, x in (
        (os.path.join(DEMO, name + ".wav"), mix),
        (os.path.join(STEMS, name + "_speech.wav"), speech),
        (os.path.join(STEMS, name + "_noise.wav"), noise),
    ):
        sf.write(path, fade(x * gain, 0.05), SR, subtype="PCM_16")
    print(f"{name}: {len(mix) / SR:.1f}s  talker-to-noise {snr_db} dB  peak {peak * gain:.2f}")


def cafe():
    total = 15 * SR
    talker = place(total, load("cafe_talker"), 1.0)
    noise = (
        1.0 * babble(total)
        + 0.5 * set_rms(band(coloured_noise(total, 1), 80, 9000), rms(babble(total)))
        + 0.9 * clink([2.7, 6.1, 6.35, 9.8, 12.9], total)
    )
    finish("cafe", talker, noise, snr_db=2)


def street():
    total = 16 * SR
    talker = place(total, load("street_talker"), 0.8)
    rumble = band(coloured_noise(total, 2), 40, 1800)
    t = np.arange(total) / SR
    rumble *= 0.75 + 0.25 * np.sin(2 * np.pi * 0.21 * t) * np.sin(2 * np.pi * 0.07 * t + 1)
    hiss = band(coloured_noise(total, 1), 600, 8000)
    bed = set_rms(rumble, 1.0) + 0.35 * set_rms(hiss, 1.0)
    events = place(total, 5.0 * horn(1.0), 4.3) + place(total, 5.0 * horn(0.7), 5.55) + place(total, 2.6 * siren(7.0), 8.5)
    finish("street", talker, set_rms(bed, 1.0) + events, snr_db=0)


def phone_bell(rings=1):
    """Old-style telephone bell: two gongs struck about 24 times a second."""
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    tone = sum(a * np.sin(2 * np.pi * f * t) for f, a in ((1350, 1.0), (2050, 0.8), (3400, 0.4), (4700, 0.25)))
    hammer = 0.5 * (1 + signal.square(2 * np.pi * 24 * t))
    ring = fade((tone * (0.35 + 0.65 * hammer)).astype(np.float32), 0.01)
    return np.concatenate([ring, np.zeros(int(0.5 * SR), dtype=np.float32)] * rings)


def home():
    total = 16 * SR
    talker = place(total, load("home_talker"), 0.6)
    t = np.arange(total) / SR
    hum = sum(np.sin(2 * np.pi * f * t) / (i + 1) for i, f in enumerate((50, 100, 150, 250)))
    fan = set_rms(band(coloured_noise(total, 1), 100, 5000), 1.0) + 0.5 * set_rms(hum.astype(np.float32), 1.0)
    tv = reverb(band(loop_to(load("tv_murmur"), total, offset=SR), 200, 3000), seconds=0.4, wet=0.5)
    bed = set_rms(fan, 1.0) + 0.6 * set_rms(tv, 1.0)
    events = place(total, 6.0 * phone_bell(2), 5.0) + place(total, 4.5 * smoke_alarm(2), 10.0)
    finish("home", talker, set_rms(bed, 1.0) + events, snr_db=4)


if __name__ == "__main__":
    os.makedirs(STEMS, exist_ok=True)
    os.makedirs(DEMO, exist_ok=True)
    cafe()
    street()
    home()
