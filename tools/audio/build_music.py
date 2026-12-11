#!/usr/bin/env python3
"""build_music.py -> sfx_src/masters/music_<name>.wav (stereo)

Battle music bed (CC0 tracks, see CREDITS.md). Made to sit UNDER the sfx:
  - same loudness for both tracks (-16 LUFS integrated; the game plays them much lower)
  - less sub/low end (the hits and booms own that), a small dip around 3 kHz so clashes cut through
  - gentle fade-in, long fade-out so the game can crossfade from one track to the other
"""
import numpy as np
import soundfile as sf
import librosa
import pyloudnorm as pyln
from pedalboard import Pedalboard, HighpassFilter, LowShelfFilter, PeakFilter, Limiter

from sfxlib import ROOT, RAW, SR

OUT = ROOT / "sfx_src" / "masters"
TRACKS = {"throttle": "621382", "glitch_rock": "585515"}


def build(name, prefix):
    f = next(RAW.glob(f"{prefix}_*.ogg"))
    y, sr = sf.read(str(f), always_2d=True, dtype="float32")
    if sr != SR:
        y = librosa.resample(y.T, orig_sr=sr, target_sr=SR).T
    y = y * 0.5  # headroom (the glitch track clips at the source)
    fx = Pedalboard([HighpassFilter(45), LowShelfFilter(cutoff_frequency_hz=120, gain_db=-3), PeakFilter(3000, -3, 0.8)])
    y = fx(y.T, SR).T
    # trim leading/trailing near-silence
    env = np.abs(y).max(axis=1)
    idx = np.where(env > env.max() * 10 ** (-50 / 20))[0]
    y = y[idx[0] : idx[-1] + 1]
    meter = pyln.Meter(SR)
    y = y * 10 ** ((-16 - meter.integrated_loudness(y)) / 20)
    # (no pedalboard Limiter here: it adds make-up gain up to 0 dBFS) -- just cap the peak if needed
    pk = np.abs(y).max()
    if pk > 10 ** (-1.5 / 20):
        y = y * 10 ** (-1.5 / 20) / pk
    fi, fo = int(0.4 * SR), int(3.0 * SR)
    y[:fi] *= np.linspace(0, 1, fi)[:, None]
    y[-fo:] *= (np.linspace(1, 0, fo) ** 1.5)[:, None]
    p = OUT / f"music_{name}.wav"
    sf.write(str(p), y.astype(np.float32), SR, subtype="PCM_16")
    print(f"{p.name}: {len(y) / SR:.1f}s  {meter.integrated_loudness(y):.1f} LUFS  peak {20 * np.log10(np.abs(y).max()):.1f} dBFS")


if __name__ == "__main__":
    for n, p in TRACKS.items():
        build(n, p)
