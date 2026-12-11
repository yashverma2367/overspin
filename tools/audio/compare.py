#!/usr/bin/env python3
"""compare.py <candidate.wav> <ref.wav> [--png out.png] [--json]

Analyzes both files, prints candidate - ref deltas for every metric, and saves a side-by-side
waveform + spectrogram PNG (default: <candidate>_vs_<ref>.png next to the candidate).
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).parent))
from analyze import analyze  # noqa: E402

NUM = ["dur_s", "peak_dbfs", "true_peak_dbfs", "lufs", "lufs_max_momentary", "centroid_hz", "flatness",
       "attack_ms", "tail_60db_s", "end_level_db_rel_peak", "harsh_3k_8k_pct"]


def side_by_side(a, b, png):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import librosa
    import librosa.display

    fig, ax = plt.subplots(2, 2, figsize=(14, 6), gridspec_kw={"height_ratios": [1, 2]})
    tmax = 0
    loaded = []
    for p in (a, b):
        y, sr = sf.read(str(p), always_2d=True)
        y = y.mean(axis=1)
        loaded.append((y, sr))
        tmax = max(tmax, len(y) / sr)
    for col, ((y, sr), p) in enumerate(zip(loaded, (a, b))):
        t = np.arange(len(y)) / sr
        ax[0][col].plot(t, y, lw=0.5, color="#2a7fff" if col == 0 else "#ff7a2a")
        ax[0][col].set_xlim(0, tmax)
        ax[0][col].set_ylim(-1.05, 1.05)
        ax[0][col].set_title(("CANDIDATE: " if col == 0 else "REF: ") + Path(p).name, fontsize=9)
        S = librosa.amplitude_to_db(np.abs(librosa.stft(y, n_fft=2048, hop_length=512)) + 1e-12, ref=np.max)
        librosa.display.specshow(S, sr=sr, hop_length=512, x_axis="time", y_axis="log", ax=ax[1][col], cmap="magma", vmin=-90, vmax=0)
        ax[1][col].set_xlim(0, tmax)
        ax[1][col].set_ylim(30, sr / 2)
    fig.tight_layout()
    fig.savefig(png, dpi=100)
    plt.close(fig)


if __name__ == "__main__":
    args = [x for x in sys.argv[1:] if not x.startswith("--")]
    png = None
    if "--png" in sys.argv:
        png = sys.argv[sys.argv.index("--png") + 1]
        args = [x for x in args if x != png]
    if len(args) != 2:
        print(__doc__)
        sys.exit(1)
    cand, ref = args
    A = analyze(cand, png=False)
    B = analyze(ref, png=False)
    d = {}
    for k in NUM:
        if A.get(k) is not None and B.get(k) is not None:
            d[k] = {"cand": A[k], "ref": B[k], "delta": round(A[k] - B[k], 3)}
    for band in A["band_pct"]:
        d["band_" + band] = {"cand": A["band_pct"][band], "ref": B["band_pct"][band], "delta": round(A["band_pct"][band] - B["band_pct"][band], 1)}
    png = Path(png) if png else Path(cand).with_name(f"{Path(cand).stem}_vs_{Path(ref).stem}.png")
    side_by_side(cand, ref, png)
    if "--json" in sys.argv:
        print(json.dumps({"candidate": cand, "ref": ref, "deltas": d, "png": str(png), "cand_warnings": A["warnings"]}))
    else:
        print(f"candidate {cand}\nref       {ref}")
        print(f"  {'metric':24s} {'cand':>10s} {'ref':>10s} {'delta':>10s}")
        for k, v in d.items():
            print(f"  {k:24s} {v['cand']:>10} {v['ref']:>10} {v['delta']:>+10}")
        print(f"  candidate warnings: {A['warnings']}\n  png: {png}")
