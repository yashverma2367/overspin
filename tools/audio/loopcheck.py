#!/usr/bin/env python3
"""loopcheck.py <loop.wav> [--png out.png] [--json]

Concatenates the loop 3x and inspects the 2 seams:
  - sample discontinuity: |last - first| sample step, relative to the loop's typical
    sample-to-sample step (95th percentile). A clean seam is ~ <= 1.
  - slope discontinuity: change of first derivative across the seam (catches 'kinks').
  - spectral jump: spectral flux across the seam vs the loop's own frame-to-frame flux
    (95th percentile). Clean ~ <= 1.5.
PASS if step ratio <= 2 and spectral ratio <= 1.5. Saves a PNG zoomed on a seam.
"""
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf


def check(path, png=None):
    import librosa

    y, sr = sf.read(str(path), always_2d=True, dtype="float64")
    n = len(y)
    res = {"file": str(path), "dur_s": round(n / sr, 3), "channels": y.shape[1]}
    steps = np.abs(np.diff(y, axis=0))
    typical = np.percentile(steps, 95, axis=0) + 1e-9
    seam_step = np.abs(y[0] - y[-1])  # what the seam adds: going from last sample back to first
    step_ratio = float(np.max(seam_step / typical))
    d1_end = y[-1] - y[-2]
    d1_start = y[1] - y[0]
    slope_jump = float(np.max(np.abs(d1_start - d1_end) / typical))

    tiled = np.concatenate([y, y, y], axis=0).mean(axis=1)
    hop, nfft = 256, 1024
    S = np.abs(librosa.stft(tiled, n_fft=nfft, hop_length=hop, center=False)) + 1e-9
    L = np.log(S)
    flux = np.sqrt(np.mean(np.diff(L, axis=1) ** 2, axis=0))  # flux between frame i and i+1
    centers = (np.arange(L.shape[1]) * hop + nfft / 2)
    seam_samples = [n, 2 * n]
    seam_flux = []
    for s in seam_samples:
        # frames whose window straddles the seam
        idx = [i for i in range(len(flux)) if abs(centers[i] + hop / 2 - s) < nfft / 2]
        if idx:
            seam_flux.append(float(np.max(flux[idx])))
    # the loop's own typical flux (middle copy, away from seams)
    mid = [i for i in range(len(flux)) if n + nfft < centers[i] < 2 * n - nfft]
    base = float(np.percentile(flux[mid], 95)) if mid else float(np.percentile(flux, 95))
    spec_ratio = max(seam_flux) / (base + 1e-9) if seam_flux else 0.0

    res.update(
        seam_step_ratio=round(step_ratio, 3),
        seam_slope_ratio=round(slope_jump, 3),
        seam_spectral_ratio=round(spec_ratio, 3),
        first_sample=[round(float(v), 5) for v in y[0]],
        last_sample=[round(float(v), 5) for v in y[-1]],
    )
    res["pass"] = bool(step_ratio <= 2.0 and spec_ratio <= 1.5)
    if png is not False:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        png = Path(png) if png else Path(path).with_name(Path(path).stem + "_loopcheck.png")
        w = int(0.01 * sr)
        seg = tiled[n - w : n + w]
        fig, ax = plt.subplots(2, 1, figsize=(10, 5))
        ax[0].plot((np.arange(len(seg)) - w) / sr * 1000, seg, lw=0.8)
        ax[0].axvline(0, color="r", lw=0.8)
        ax[0].set_title(f"{Path(path).name} seam (+-10 ms)  step {res['seam_step_ratio']}  spectral {res['seam_spectral_ratio']}  {'PASS' if res['pass'] else 'FAIL'}", fontsize=9)
        ax[0].set_xlabel("ms from seam")
        ax[1].plot(centers[:-1] / sr, flux, lw=0.6)
        for s in seam_samples:
            ax[1].axvline(s / sr, color="r", lw=0.8)
        ax[1].set_title("spectral flux over 3 copies (red = seams)", fontsize=9)
        fig.tight_layout()
        fig.savefig(png, dpi=100)
        plt.close(fig)
        res["png"] = str(png)
    return res


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    png = None
    if "--png" in sys.argv:
        png = sys.argv[sys.argv.index("--png") + 1]
        args = [a for a in args if a != png]
    if not args:
        print(__doc__)
        sys.exit(1)
    for a in args:
        r = check(a, png)
        if "--json" in sys.argv:
            print(json.dumps(r))
        else:
            print(r["file"])
            for k, v in r.items():
                if k != "file":
                    print(f"  {k:22s} {v}")
