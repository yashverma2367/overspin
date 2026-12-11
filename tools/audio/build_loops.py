#!/usr/bin/env python3
"""build_loops.py -> sfx_src/masters/<loop>_<A|B>.wav  (seamless loops, checked with loopcheck.py)

spin_loop  : the top's spin voice. Base = "wooshing vortex" (489396, the user's pick) + jet whine pitched up
             (metallic singing) + engine body + air hiss + beating metal shimmer. In game: playbackRate and a
             lowpass follow RPM, so one loop covers fast and dying tops.
tip_grind  : the tip scraping the stadium floor. Granular: hundreds of crackle / spark / metal-tick grains
             scattered over a periodic scrape-noise bed. In game: gain follows ground speed.
lock_grind : two locked tops grinding: screech grains + ratchet-chopped metal resonance + dense sparks.

Seamless by construction: recorded layers are crossfade-looped; noise/synth layers are built periodic
(FFT-filtered circular noise, partials snapped to whole cycles per loop); grains wrap around the end.
"""
import random

import numpy as np

from sfxlib import (src, onset, varispeed, measure_lufs, write, SR, ROOT, Pedalboard, HighpassFilter, LowpassFilter,
                    PeakFilter, HighShelfFilter, Limiter)

OUT = ROOT / "sfx_src" / "masters"


def xfade_loop(y, L, X):
    """Loop of L samples from y (needs L+X): the tail past L is crossfaded into the head (equal power)."""
    y = y[: L + X].astype(np.float64)
    out = y[:L].copy()
    t = np.linspace(0, 1, X)
    out[:X] = y[:X] * np.sin(t * np.pi / 2) + y[L : L + X] * np.cos(t * np.pi / 2)
    return out


def rec_loop(prefix, start_s, L, pitch=1.0, X_s=0.15, fx=()):
    y = src(prefix)
    y = varispeed(y[int(start_s * SR) :], pitch)
    X = int(X_s * SR)
    if fx:
        y = Pedalboard(list(fx))(y[None, :].astype(np.float32), SR)[0]
    return xfade_loop(y, L, X)


def periodic_noise(L, lo, hi, rng, tilt=0.0):
    """Band-limited noise that loops perfectly (shaped in the FFT domain of exactly L samples)."""
    spec = np.fft.rfft(rng.standard_normal(L))
    f = np.fft.rfftfreq(L, 1 / SR)
    band = ((f >= lo) & (f <= hi)).astype(float)
    # soft edges + optional tilt (dB/octave relative to lo)
    edge = np.exp(-(((np.minimum(np.abs(f - lo), np.abs(f - hi))) / (0.15 * (hi - lo) + 1)) ** 2))
    shape = np.maximum(band, (f > 0) * edge * 0.0)
    if tilt:
        shape *= (np.maximum(f, lo) / lo) ** (tilt / 6.02)
    y = np.fft.irfft(spec * shape, n=L)
    return y / (np.std(y) + 1e-12)


def periodic_mod(L, rate_hz, rng, depth=1.0):
    """Smooth random modulation (0..1) that loops: low-passed periodic noise."""
    spec = np.fft.rfft(rng.standard_normal(L))
    f = np.fft.rfftfreq(L, 1 / SR)
    m = np.fft.irfft(spec * (f <= rate_hz) * (f > 0), n=L)
    m = (m - m.min()) / (np.ptp(m) + 1e-12)
    return 1 - depth + depth * m


def partials(L, freqs_amps, beat_hz=0.0):
    """Sum of sines, each snapped to a whole number of cycles per loop (seamless), with beating twins."""
    t = np.arange(L) / SR
    T = L / SR
    y = np.zeros(L)
    for f, a in freqs_amps:
        for det in ([0, beat_hz] if beat_hz else [0]):
            k = round((f + det) * T)
            y += a * np.sin(2 * np.pi * k / T * t)
    return y


def grains(L, out, sources, rate_per_s, rng, glen=(0.02, 0.12), pitch=(0.8, 1.4), gain_db=(-12, 0), hp=0, region=None):
    """Scatter random snippets of the sources over the loop, wrapping past the end (seamless)."""
    n = int(rate_per_s * L / SR)
    pool = [src(p) for p in sources]
    for _ in range(n):
        y = pool[rng.integers(len(pool))]
        gl = int(rng.uniform(*glen) * SR)
        if region:  # only take grains from a steady stretch of the source (seconds)
            a, b = int(region[0] * SR), int(region[1] * SR)
            start = rng.integers(a, max(a + 1, b - gl * 2))
        else:
            a = onset(y, 0.05)
            start = rng.integers(a, max(a + 1, len(y) - gl * 2))
        g = varispeed(y[start : start + gl * 2], rng.uniform(*pitch))[:gl].astype(np.float64)
        if len(g) < 16:
            continue
        w = np.hanning(len(g))
        g = g * w * 10 ** (rng.uniform(*gain_db) / 20)
        pos = rng.integers(L)
        idx = (pos + np.arange(len(g))) % L
        np.add.at(out, idx, g)
    if hp:
        out[:] = Pedalboard([HighpassFilter(hp)])(out[None, :].astype(np.float32), SR)[0]
    return out


def finish_loop(y, lufs, peak_db=-3.0):
    """Normalize a loop to a loudness target with a peak ceiling. No fades (it must stay seamless)."""
    y = y - y.mean()
    y = y / (np.max(np.abs(y)) + 1e-9) * 0.25
    # periodic-safe limiting: process 3 copies, keep the middle one
    lim = Pedalboard([Limiter(threshold_db=peak_db - 0.3, release_ms=80)])
    g = 0.0
    for _ in range(8):
        z = lim(np.tile(y * 10 ** (g / 20), 3)[None, :].astype(np.float32), SR)[0]
        mid = z[len(y) : 2 * len(y)]
        err = lufs - measure_lufs(mid)
        if abs(err) < 0.2:
            break
        g += err
    pk = np.max(np.abs(mid))
    if pk > 10 ** (peak_db / 20):
        mid = mid * 10 ** (peak_db / 20) / pk
    return mid.astype(np.float32)


def periodic_fx(y, fx):
    """Run effects on 3 copies and keep the middle one, so filter state wraps across the seam."""
    z = Pedalboard(list(fx))(np.tile(y, 3)[None, :].astype(np.float32), SR)[0]
    return z[len(y) : 2 * len(y)].astype(np.float64)


def norm(y):
    return y / (np.sqrt(np.mean(y**2)) + 1e-12)


def periodic_lowpass(x, hz):
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(np.fft.rfft(x) * (f <= hz), n=len(x))


def flatten(y, hz=2.0, amount=0.8):
    """Even out slow loudness swells (periodic), so no moment stands out as 'the loop start'."""
    env = np.sqrt(np.maximum(periodic_lowpass(y**2, hz), 1e-12))
    g = (env.mean() / env) ** amount
    return y * np.clip(g, 0.5, 2.0)


def fm_partials(L, f0, ratios_amps, vib_hz=0.4, vib_cents=6, beat_hz=1.2):
    """Steady metallic singing: partials with beating twins and a slow vibrato, all whole-cycle per loop."""
    T = L / SR
    t = np.arange(L) / SR
    snap = lambda f: round(f * T) / T
    vib = snap(vib_hz)
    y = np.zeros(L)
    for r, a in ratios_amps:
        for det in (0.0, beat_hz * r):
            f = snap(f0 * r + det)
            beta = f * (2 ** (vib_cents / 1200) - 1) / max(vib, 1e-6)  # FM index for the vibrato depth
            y += a * np.sin(2 * np.pi * f * t + beta * np.sin(2 * np.pi * vib * t))
    return y


def spin_loop(v):
    """Long (9/11 s) and steady: vortex base + generated metal whine + soft air. Subtle."""
    rng = np.random.default_rng(10 + v)
    L = int([9.0, 11.0][v] * SR)
    base = norm(rec_loop("489396", [11.5, 40.0][v], L, X_s=1.5, fx=[HighpassFilter(90), LowpassFilter(7000)]))
    whine = norm(fm_partials(L, [940, 1120][v], [(1, 1.0), (2.76, 0.4), (5.4, 0.12)], vib_hz=0.3 + 0.1 * v))
    whine *= periodic_mod(L, 0.5, rng, 0.3)  # slow breathing, no repeating landmark
    air = periodic_noise(L, 4000, 9000, rng)
    y = base * 1.0 + whine * 0.16 + air * 0.03
    y = flatten(y, 2.0, 0.8)
    y = periodic_fx(y, [LowpassFilter(7500), HighShelfFilter(cutoff_frequency_hz=3000, gain_db=-3)])
    return finish_loop(y, lufs=-26, peak_db=-8)


def tip_grind(v):
    # A = sharp metal tip (bright, fine, fast crackle) / B = flat tip (rougher, lower, denser). Subtle, 6 s.
    rng = np.random.default_rng(20 + v)
    L = int(6.0 * SR)
    lo, hi = [(2500, 9000), (1200, 5000)][v]
    bed = periodic_noise(L, lo, hi, rng) * periodic_mod(L, 18, rng, 0.6)  # scrape "shhrrr" with grit flutter
    y = bed * 0.35
    y = grains(L, y, ["582631", "881276"], [55, 80][v], rng, glen=(0.015, 0.07), pitch=[(1.0, 1.6), (0.7, 1.1)][v], gain_db=(-14, -2))
    y = grains(L, y, ["326864", "326866", "270589"], [10, 6][v], rng, glen=(0.01, 0.03), pitch=[(1.6, 2.4), (1.1, 1.6)][v], gain_db=(-20, -8))
    y = periodic_fx(y, [HighpassFilter([700, 400][v]), LowpassFilter(8000), HighShelfFilter(cutoff_frequency_hz=5000, gain_db=-4)])
    y = flatten(y, 3.0, 0.6)
    return finish_loop(y, lufs=-28, peak_db=-10)


def lock_grind(v):
    """v3: real grinding. Core = steady stretch of a metal grinder with sparks (453327), crossfade-looped;
    on top, a continuous screaming whine from overlapping grains of an angle grinder's steady part (461728);
    plus a spark shower and pressure rumble. B is lower and heavier."""
    rng = np.random.default_rng(30 + v)
    L = int(5.5 * SR)
    core = norm(rec_loop("453327", [4.0, 4.6][v], L, pitch=[1.0, 0.88][v], X_s=1.0, fx=[HighpassFilter(40)]))
    screech = grains(L, np.zeros(L), ["461728"], 9, rng, glen=(0.3, 0.6), pitch=[(0.86, 0.94), (0.74, 0.82)][v],
                     gain_db=(-2, 0), region=(1.0, 3.5))
    screech = norm(periodic_fx(flatten(screech, 4.0, 0.9), [LowpassFilter(9000), HighShelfFilter(cutoff_frequency_hz=6000, gain_db=-4)]))
    sparks = norm(grains(L, np.zeros(L), ["582631", "881276"], 70, rng, glen=(0.01, 0.05), pitch=(1.0, 1.6), gain_db=(-14, 0)))
    rumble = periodic_noise(L, 45, 200, rng) * periodic_mod(L, 3, rng, 0.4)
    y = core * 1.0 + screech * 0.45 + sparks * 0.18 + norm(rumble) * 0.3
    y = periodic_fx(y, [HighpassFilter(40), LowpassFilter(11000), HighShelfFilter(cutoff_frequency_hz=6000, gain_db=-3), PeakFilter(160, 2, 0.8)])
    y = flatten(y, 2.0, 0.7)
    return finish_loop(y, lufs=-19, peak_db=-3)


if __name__ == "__main__":
    import subprocess, sys
    for name, fn in [("spin_loop", spin_loop), ("tip_grind", tip_grind), ("lock_grind", lock_grind)]:
        for v in range(2):
            p = write(fn(v), OUT / f"{name}_{'AB'[v]}.wav")
            print(p.name)
