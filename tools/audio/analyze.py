#!/usr/bin/env python3
"""analyze.py <wav> [--png out.png] [--json] [--no-png]

Measures one sound file:
  dur, peak dBFS (sample + 4x true-peak), loudness (LUFS integrated if >= 0.4 s, otherwise K-weighted
  loudness of the whole clip, marked 'short'), max momentary LUFS (400 ms), spectral centroid,
  flatness, attack ms (10% -> 90% of envelope max), tail (peak -> last point above -60 dB rel. peak),
  end level (is the tail cut off?), DC offset, clipped samples, band energy split
  (<200 Hz mud, 200-2k body, 2-8k presence/harsh, >8k air).
Saves a waveform + log-frequency spectrogram PNG next to the wav (or --png path).
"""
import json
import sys
import warnings
from pathlib import Path

import numpy as np
import soundfile as sf
import pyloudnorm as pyln

warnings.filterwarnings("ignore")


def db(x, floor=-120.0):
    return float(max(floor, 20 * np.log10(max(abs(x), 1e-12))))


def kweighted_loudness(mono, sr):
    """BS.1770 K-weighted loudness of the whole clip (for clips too short for integrated LUFS)."""
    meter = pyln.Meter(sr)
    y = mono.copy()
    for f in meter._filters.values():
        y = f.apply_filter(y)
    ms = np.mean(y**2)
    return -0.691 + 10 * np.log10(max(ms, 1e-12))


def envelope(mono, sr, hop_ms=1.0, win_ms=3.0):
    hop = max(1, int(sr * hop_ms / 1000))
    win = max(hop, int(sr * win_ms / 1000))
    n = 1 + max(0, (len(mono) - win) // hop)
    idx = np.arange(win)[None, :] + hop * np.arange(n)[:, None]
    env = np.sqrt(np.mean(mono[idx] ** 2, axis=1))
    return env, hop


def analyze(path, png=None):
    import librosa

    data, sr = sf.read(str(path), always_2d=True, dtype="float64")
    ch = data.shape[1]
    mono = data.mean(axis=1)
    dur = len(mono) / sr
    out = {"file": str(path), "sr": sr, "channels": ch, "dur_s": round(dur, 3)}

    peak = np.max(np.abs(data)) if len(data) else 0.0
    out["peak_dbfs"] = round(db(peak), 2)
    try:
        up = librosa.resample(data.T, orig_sr=sr, target_sr=sr * 4)
        out["true_peak_dbfs"] = round(db(np.max(np.abs(up))), 2)
    except Exception:
        out["true_peak_dbfs"] = None
    out["clipped_samples"] = int(np.sum(np.abs(data) >= 0.999))
    out["dc_offset"] = round(float(np.mean(mono)), 5)

    meter = pyln.Meter(sr)
    if dur >= 0.4:
        out["lufs"] = round(float(meter.integrated_loudness(data if ch > 1 else mono)), 2)
        out["lufs_kind"] = "integrated"
        # max momentary (400 ms windows, 100 ms hop)
        w, h = int(0.4 * sr), int(0.1 * sr)
        mom = [kweighted_loudness(mono[i : i + w], sr) for i in range(0, len(mono) - w + 1, h)]
        out["lufs_max_momentary"] = round(float(max(mom)), 2) if mom else None
    else:
        out["lufs"] = round(float(kweighted_loudness(mono, sr)), 2)
        out["lufs_kind"] = "short (whole clip, K-weighted)"
        out["lufs_max_momentary"] = out["lufs"]

    # spectral shape (frames weighted by their energy so silence doesn't dominate)
    S = np.abs(librosa.stft(mono, n_fft=2048, hop_length=512)) + 1e-12
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    fe = np.sum(S**2, axis=0)
    wts = fe / (np.sum(fe) + 1e-20)
    cent = np.sum(freqs[:, None] * S, axis=0) / np.sum(S, axis=0)
    flat = np.exp(np.mean(np.log(S), axis=0)) / np.mean(S, axis=0)
    out["centroid_hz"] = round(float(np.sum(cent * wts)), 1)
    out["flatness"] = round(float(np.sum(flat * wts)), 4)
    P = np.sum(S**2, axis=1)
    tot = np.sum(P) + 1e-20
    bands = {"lt200": (0, 200), "b200_2k": (200, 2000), "b2k_8k": (2000, 8000), "gt8k": (8000, sr / 2 + 1)}
    out["band_pct"] = {k: round(100 * float(np.sum(P[(freqs >= lo) & (freqs < hi)]) / tot), 1) for k, (lo, hi) in bands.items()}
    out["harsh_3k_8k_pct"] = round(100 * float(np.sum(P[(freqs >= 3000) & (freqs < 8000)]) / tot), 1)

    # envelope timing
    env, hop = envelope(mono, sr)
    if len(env) and env.max() > 0:
        m = env.max()
        ipk = int(np.argmax(env))
        above10 = np.where(env >= 0.1 * m)[0]
        a0 = above10[0] if len(above10) else 0
        a1 = np.where(env[: ipk + 1] >= 0.9 * m)[0]
        a1 = a1[0] if len(a1) else ipk
        out["attack_ms"] = round((a1 - a0) * hop / sr * 1000, 1)
        thr = m * 10 ** (-60 / 20)
        last = np.where(env >= thr)[0]
        last = last[-1] if len(last) else ipk
        out["tail_60db_s"] = round((last - ipk) * hop / sr, 3)
        out["end_level_db_rel_peak"] = round(db(env[-1] / m), 1)  # > -40 means the tail is cut off
        out["lead_silence_ms"] = round(a0 * hop / sr * 1000, 1)
    else:
        out.update(attack_ms=None, tail_60db_s=None, end_level_db_rel_peak=None, lead_silence_ms=None)

    # warnings against the house rules
    warn = []
    if out["peak_dbfs"] > -1.0:
        warn.append("peak above -1 dBFS")
    if out["clipped_samples"]:
        warn.append(f"{out['clipped_samples']} clipped samples")
    if abs(out["dc_offset"]) > 0.002:
        warn.append("DC offset")
    if out["end_level_db_rel_peak"] is not None and out["end_level_db_rel_peak"] > -40:
        warn.append("tail cut off (ends above -40 dB rel. peak)")
    if out["band_pct"]["lt200"] > 45:
        warn.append("heavy <200 Hz energy (mud?)")
    if out["harsh_3k_8k_pct"] > 45:
        warn.append("heavy 3-8 kHz energy (harsh?)")
    out["warnings"] = warn

    if png is not False:
        png = Path(png) if png else Path(path).with_suffix(".png")
        plot(mono, sr, S, out, png)
        out["png"] = str(png)
    return out


def plot(mono, sr, S, info, png):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import librosa
    import librosa.display

    fig, ax = plt.subplots(2, 1, figsize=(10, 6), sharex=False, gridspec_kw={"height_ratios": [1, 2]})
    t = np.arange(len(mono)) / sr
    ax[0].plot(t, mono, lw=0.5, color="#2a7fff")
    ax[0].set_xlim(0, max(t[-1] if len(t) else 1, 1e-3))
    ax[0].set_ylim(-1.05, 1.05)
    ax[0].axhline(10 ** (-1 / 20), color="r", lw=0.5, ls="--")
    ax[0].axhline(-(10 ** (-1 / 20)), color="r", lw=0.5, ls="--")
    ax[0].set_title(
        f"{Path(info['file']).name}  dur {info['dur_s']}s  peak {info['peak_dbfs']} dBFS  "
        f"{info['lufs']} LUFS  centroid {info['centroid_hz']:.0f} Hz  attack {info['attack_ms']} ms  tail {info['tail_60db_s']} s",
        fontsize=8,
    )
    Sdb = librosa.amplitude_to_db(S, ref=np.max)
    librosa.display.specshow(Sdb, sr=sr, hop_length=512, x_axis="time", y_axis="log", ax=ax[1], cmap="magma", vmin=-90, vmax=0)
    ax[1].set_ylim(30, sr / 2)
    fig.tight_layout()
    fig.savefig(png, dpi=110)
    plt.close(fig)


def fmt(o):
    keys = ["dur_s", "peak_dbfs", "true_peak_dbfs", "lufs", "lufs_kind", "lufs_max_momentary", "centroid_hz", "flatness",
            "attack_ms", "tail_60db_s", "end_level_db_rel_peak", "lead_silence_ms", "dc_offset", "clipped_samples",
            "band_pct", "harsh_3k_8k_pct", "warnings", "png"]
    lines = [o["file"]]
    for k in keys:
        if k in o:
            lines.append(f"  {k:24s} {o[k]}")
    return "\n".join(lines)


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        sys.exit(1)
    png = None
    if "--png" in sys.argv:
        png = sys.argv[sys.argv.index("--png") + 1]
        args = [a for a in args if a != png]
    if "--no-png" in sys.argv:
        png = False
    for a in args:
        o = analyze(a, png)
        print(json.dumps(o) if "--json" in sys.argv else fmt(o))
