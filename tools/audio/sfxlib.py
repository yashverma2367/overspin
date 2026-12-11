"""Layering toolkit for building game SFX from raw sources.

A layer = (source file, varispeed pitch, gain dB, EQ, start offset, length cap, fade).
Every layer is trimmed to its own transient, so all layers hit at the same instant.
Pitch is tape-style varispeed (resampling): lower = slower + heavier, like slowing a recording.
"""
from pathlib import Path

import numpy as np
import soundfile as sf
import librosa
import pyloudnorm as pyln
from pedalboard import (Pedalboard, HighpassFilter, LowpassFilter, PeakFilter, LowShelfFilter, HighShelfFilter,
                        Compressor, Distortion, Reverb, Limiter, Gain)

SR = 48000
ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "sfx_src" / "raw"
_cache = {}


def src(prefix):
    """Load a raw source by its Freesound id prefix, mono float32 at SR."""
    if prefix not in _cache:
        split = ROOT / "sfx_src" / "split" / f"{prefix}.wav"  # pre-split pack hits, e.g. "artninja_hit_3"
        f = split if split.exists() else next(RAW.glob(f"{prefix}_*.ogg"))
        y, sr = sf.read(str(f), always_2d=True, dtype="float32")
        y = y.mean(axis=1)
        if sr != SR:
            y = librosa.resample(y, orig_sr=sr, target_sr=SR)
        _cache[prefix] = y.astype(np.float32)
    return _cache[prefix]


def onset(y, thresh=0.2, pre_ms=1.5):
    """Index just before the first point the 2 ms envelope reaches `thresh` of its max."""
    w = int(SR * 0.002)
    env = np.sqrt(np.convolve(y**2, np.ones(w) / w, mode="same"))
    i = int(np.argmax(env >= thresh * env.max()))
    return max(0, i - int(SR * pre_ms / 1000))


def varispeed(y, pitch):
    """pitch 0.8 = 20% slower and lower (tape style)."""
    if abs(pitch - 1) < 1e-3:
        return y
    return librosa.resample(y, orig_sr=SR, target_sr=int(SR / pitch)).astype(np.float32)


def fade(y, fin_ms=2.0, fout_s=None):
    y = y.copy()
    n = min(len(y), int(SR * fin_ms / 1000))
    if n:
        y[:n] *= np.linspace(0, 1, n, dtype=np.float32)
    if fout_s:
        m = min(len(y), int(SR * fout_s))
        y[-m:] *= np.linspace(1, 0, m, dtype=np.float32) ** 2
    return y


def layer(prefix=None, y=None, pitch=1.0, gain_db=0.0, at_ms=0.0, length_s=None, fout_s=0.1, fx=(), skip_ms=0.0,
          thresh=0.2, reverse=False, normalize=False):
    """Prepare one layer: trim to transient, varispeed, cap length, fade, effects, gain, offset."""
    if y is None:
        y = src(prefix)
    if reverse:
        y = y[::-1].copy()
    else:
        y = y[onset(y, thresh) + int(SR * skip_ms / 1000):]
    y = varispeed(y, pitch)
    if length_s:
        y = y[: int(SR * length_s)]
    if normalize:  # sources differ by 20+ dB; normalize so gain_db means the same thing for every layer
        y = y / (np.max(np.abs(y)) + 1e-9)
    y = fade(y, 1.0, min(fout_s, len(y) / SR * 0.5) if fout_s else None)
    if fx:
        y = Pedalboard(list(fx))(y[None, :], SR)[0]
    y = y * (10 ** (gain_db / 20))
    pad = np.zeros(int(SR * at_ms / 1000), dtype=np.float32)
    return np.concatenate([pad, y]).astype(np.float32)


def sub_drop(f0=70, f1=32, dur=0.5, gain_db=-6):
    """Sine sweeping down with a fast attack: the cinematic 'weight' under a hit."""
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = f0 * (f1 / f0) ** (t / dur)
    ph = 2 * np.pi * np.cumsum(f) / SR
    env = np.minimum(1, t / 0.004) * np.exp(-t / (dur * 0.35))
    return (np.sin(ph) * env * 10 ** (gain_db / 20)).astype(np.float32)


def mix(layers):
    n = max(len(l) for l in layers)
    out = np.zeros(n, dtype=np.float32)
    for l in layers:
        out[: len(l)] += l
    return out


def short_lufs(y):
    meter = pyln.Meter(SR)
    k = y.astype(np.float64)
    for f in meter._filters.values():
        k = f.apply_filter(k)
    return -0.691 + 10 * np.log10(max(np.mean(k**2), 1e-12))


def measure_lufs(y):
    """Same measurement analyze.py reports: integrated LUFS if >= 0.4 s, else K-weighted whole-clip loudness."""
    if len(y) >= int(0.4 * SR):
        return pyln.Meter(SR).integrated_loudness(y.astype(np.float64))
    return short_lufs(y)


def env_follow(x, att_ms, rel_ms):
    a = np.exp(-1 / (SR * att_ms / 1000))
    r = np.exp(-1 / (SR * rel_ms / 1000))
    out = np.empty_like(x)
    e = 0.0
    for i, v in enumerate(x):
        c = a if v > e else r
        e = c * e + (1 - c) * v
        out[i] = e
    return out


def transient_shape(y, amount=0.6, lo=0.45, hi=2.5):
    """Transient designer: gain = (fast env / slow env)^amount -> attacks jump out, sustain sits back."""
    x = np.abs(y).astype(np.float64)
    # decimate for speed (envelopes are slow), then interpolate back
    k = 16
    xd = x[: len(x) // k * k].reshape(-1, k).max(axis=1)
    fast = env_follow(xd, 0.5 * k / 16, 25)
    slow = env_follow(xd, 40, 250)
    g = np.clip((fast / (slow + 1e-6)) ** amount, lo, hi)
    g = np.interp(np.arange(len(x)) / k, np.arange(len(g)), g)
    return (y * g / np.max(g)).astype(np.float32)


def master(y, lufs=-12.0, max_len=1.5, verb=None, glue=True, peak_db=-1.7, hpf=38, max_push_db=14, punch=0.6,
           tone=(), soft_ms=2.0):
    """Glue + reverb + HPF, trim, fades, DC removal, then drive into a limiter until the FINAL
    measured loudness hits `lufs` (loud events get denser, not just peak-normalized)."""
    y = y - np.mean(y)
    chain = [HighpassFilter(hpf)]
    if glue:
        chain += [Compressor(threshold_db=-16, ratio=3, attack_ms=3, release_ms=120)]
    if verb:
        chain += [Reverb(**verb)]
    chain += list(tone)  # final tone shaping (e.g. de-sharpening)
    y = Pedalboard(chain)(y[None, :], SR)[0]
    if punch:
        y = transient_shape(y, punch)
    y = y[: int(SR * max_len)]
    # trim trailing silence below -60 dB rel. peak
    env = np.abs(y)
    last = np.where(env > np.max(env) * 10 ** (-60 / 20))[0]
    if len(last):
        y = y[: min(len(y), last[-1] + int(SR * 0.02))]
    y = fade(y, soft_ms, min(0.25, len(y) / SR * 0.3))
    y = y / (np.max(np.abs(y)) + 1e-9) * 10 ** (-12 / 20)
    lim = Pedalboard([Limiter(threshold_db=peak_db - 0.5, release_ms=50)])
    g_db, out = 0.0, y
    for _ in range(8):
        out = lim((y * 10 ** (g_db / 20))[None, :], SR)[0]
        err = lufs - measure_lufs(out)
        if abs(err) < 0.2:
            break
        g_db = min(max_push_db + 12, g_db + err)
    pk = np.max(np.abs(out)) + 1e-9
    if pk > 10 ** (peak_db / 20):
        out = out * (10 ** (peak_db / 20) / pk)
    out = fade(out, 2.0, 0.02)
    return out.astype(np.float32)


def write(y, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), y, SR, subtype="PCM_16")
    return path
