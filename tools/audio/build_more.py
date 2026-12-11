#!/usr/bin/env python3
"""build_more.py [event ...] -> sfx_src/masters/<event>_<A-D>.wav

Replaces the last synthesized sounds: walls, landing, dash, launch, speed rush (loop), rub/scrape grains,
critical + combo stingers. All layered from the CC0/CC BY sources already in sfx_src/raw (see CREDITS.md).
Every layer is peak-normalized first (normalize=True) so gain_db reads the same across sources.
"""
import random
import sys

import numpy as np

from sfxlib import (layer, sub_drop, mix, master, write, ROOT, SR, HighpassFilter, LowpassFilter, PeakFilter,
                    HighShelfFilter, LowShelfFilter)
from build_loops import rec_loop, periodic_noise, periodic_mod, periodic_fx, flatten, finish_loop, norm, grains

OUT = ROOT / "sfx_src" / "masters"
AN = [f"artninja_hit_{k}" for k in range(6)]
SOFT = [LowpassFilter(9000), HighShelfFilter(cutoff_frequency_hz=3500, gain_db=-5), PeakFilter(5500, -4, 1.0)]


def L(*a, **k):
    k.setdefault("normalize", True)
    return layer(*a, **k)


def wall_hit(v, r):
    # top slams a brick/stone wall: dull thud + stone crunch + a little metal from the top itself
    return master(mix([
        L("841804", pitch=r.uniform(0.85, 0.95), gain_db=-2, length_s=0.6, fout_s=0.4, fx=[LowpassFilter(2500), HighpassFilter(70)]),
        L("879267", pitch=r.uniform(1.2, 1.35), gain_db=-8, length_s=0.6, fout_s=0.4, fx=[HighpassFilter(60), LowpassFilter(900)]),
        L("703248", pitch=r.uniform(0.9, 1.1), gain_db=-8, skip_ms=r.uniform(0, 300), length_s=0.5, fout_s=0.35, fx=[HighpassFilter(250), LowpassFilter(6000)]),
        L("186957", pitch=r.uniform(0.55, 0.65), gain_db=-12, length_s=0.5, fout_s=0.3, fx=[LowpassFilter(1800), HighpassFilter(80)]),
        L(AN[v], pitch=r.uniform(0.75, 0.85), gain_db=-20, length_s=0.5, fout_s=0.3, fx=[HighpassFilter(220)]),
        sub_drop(110, 55, 0.25, -8),
    ]), lufs=-18, max_len=0.8, punch=0.35, tone=SOFT, soft_ms=3, hpf=50,
        verb=dict(room_size=0.5, damping=0.6, wet_level=0.15, dry_level=0.9, width=0))


def wall_break(v, r):
    # smashing through: explosion + bricks crashing down + heavy slam
    return master(mix([
        L("186957", pitch=r.uniform(0.75, 0.9), gain_db=-2, length_s=0.9, fout_s=0.5, fx=[HighpassFilter(70)]),
        L("703248", pitch=r.uniform(0.9, 1.05), gain_db=-3, length_s=1.5, fout_s=0.7, fx=[HighpassFilter(120)]),
        L("879269", pitch=r.uniform(1.2, 1.35), gain_db=-9, length_s=1.2, fout_s=0.6, fx=[HighpassFilter(70)]),
        L("841804", pitch=r.uniform(0.8, 0.9), gain_db=-5, length_s=1.0, fout_s=0.5, fx=[LowpassFilter(3000), HighpassFilter(70)]),
        L("825790", pitch=r.uniform(1.3, 1.5), gain_db=-12, length_s=1.2, fout_s=0.6, fx=[HighpassFilter(55)]),
        sub_drop(100, 45, 0.6, -7),
    ]), lufs=-14, max_len=1.5, punch=0.35, tone=SOFT, soft_ms=3, hpf=50,
        verb=dict(room_size=0.65, damping=0.5, wet_level=0.2, dry_level=0.9, width=0))


def land(v, r):
    # top drops back onto the stadium floor: small slam + light metal ting
    return master(mix([
        L("841804", pitch=r.uniform(1.25, 1.4), gain_db=-2, length_s=0.35, fout_s=0.25, fx=[LowpassFilter(3000), HighpassFilter(90)]),
        L(AN[3 + v % 3], pitch=r.uniform(1.0, 1.1), gain_db=-12, length_s=0.4, fout_s=0.3, fx=[HighpassFilter(300)]),
        L("547042", pitch=r.uniform(1.1, 1.25), gain_db=-8, length_s=0.25, fout_s=0.15, fx=[LowpassFilter(3500)]),
        sub_drop(140, 70, 0.15, -8),
    ]), lufs=-21, max_len=0.5, punch=0.3, tone=SOFT, soft_ms=3,
        verb=dict(room_size=0.3, damping=0.6, wet_level=0.1, dry_level=0.9, width=0))


def dash(v, r):
    # burst of speed: layered whooshes + a small blade shing
    srcs = [("877978", 1.0), ("19307", 0.9), ("333515", 1.3), ("877978", 0.85)]
    s0, p0 = srcs[v]
    return master(mix([
        L(s0, pitch=p0 * r.uniform(0.95, 1.05), gain_db=0, length_s=0.6, fout_s=0.35, thresh=0.1, fx=[HighpassFilter(150)]),
        L("19307" if s0 != "19307" else "449993", pitch=r.uniform(1.0, 1.2), gain_db=-6, length_s=0.5, fout_s=0.3, thresh=0.1, fx=[HighpassFilter(200)]),
        L("107589", pitch=r.uniform(1.0, 1.15), gain_db=-16, length_s=0.5, fout_s=0.3, at_ms=40, thresh=0.1, fx=[LowpassFilter(8000)]),
    ]), lufs=-19, max_len=0.7, punch=0, tone=[LowpassFilter(10000), HighShelfFilter(cutoff_frequency_hz=5000, gain_db=-3)], soft_ms=8, glue=False)


def launch(v, r):
    # ripcord zip (ratchet) -> release snap + shing -> top hits the stadium with a clank and spins off
    zip_ = L("386204", pitch=r.uniform(1.15, 1.3), gain_db=-4, length_s=0.45, fout_s=0.1, thresh=0.05, fx=[HighpassFilter(300)])
    rise = L("449993", pitch=r.uniform(1.1, 1.25), gain_db=-6, length_s=0.5, fout_s=0.1, thresh=0.05, fx=[HighpassFilter(200)])
    snap_at = len(zip_) / SR * 1000
    return master(mix([
        zip_, rise,
        L("326864", pitch=r.uniform(1.3, 1.5), gain_db=-6, length_s=0.15, fout_s=0.1, at_ms=snap_at),
        L("107589", pitch=r.uniform(0.95, 1.05), gain_db=-10, length_s=0.7, fout_s=0.4, at_ms=snap_at, thresh=0.1, fx=[LowpassFilter(8500)]),
        L("877978", pitch=r.uniform(0.95, 1.1), gain_db=-8, length_s=0.6, fout_s=0.35, at_ms=snap_at, thresh=0.1, fx=[HighpassFilter(200)]),
        L(AN[v], pitch=r.uniform(0.95, 1.05), gain_db=-6, length_s=0.6, fout_s=0.4, at_ms=snap_at + 120, fx=[HighpassFilter(250)]),
        L("841804", pitch=r.uniform(1.2, 1.35), gain_db=-6, length_s=0.4, fout_s=0.3, at_ms=snap_at + 120, fx=[LowpassFilter(2500), HighpassFilter(80)]),
    ]), lufs=-16, max_len=1.5, punch=0.2, tone=SOFT, soft_ms=5,
        verb=dict(room_size=0.45, damping=0.5, wet_level=0.15, dry_level=0.9, width=0))


def rub(v, r):
    # tops brushing past each other (plays often -> short and quiet)
    return master(mix([
        L("453327", pitch=r.uniform(0.9, 1.15), skip_ms=2500 + v * 900, gain_db=-2, length_s=0.16, fout_s=0.08, fx=[HighpassFilter(400)]),
        L("881276", pitch=r.uniform(1.0, 1.4), skip_ms=v * 150, gain_db=-8, length_s=0.12, fout_s=0.06, fx=[HighpassFilter(1500)]),
    ]), lufs=-26, max_len=0.2, punch=0, tone=SOFT, soft_ms=6, glue=False)


def scrape(v, r):
    # top scraping along a wall: metal scrape + stone grit
    return master(mix([
        L("534850", pitch=r.uniform(0.9, 1.15), skip_ms=6000 + v * 700, gain_db=-2, length_s=0.2, fout_s=0.1, fx=[HighpassFilter(300)]),
        L("703248", pitch=r.uniform(1.0, 1.3), skip_ms=200 + v * 250, gain_db=-8, length_s=0.18, fout_s=0.1, fx=[HighpassFilter(500), LowpassFilter(6000)]),
    ]), lufs=-26, max_len=0.25, punch=0, tone=SOFT, soft_ms=6, glue=False)


def critical(v, r):
    # CRITICAL! accent (non-positional): anime blade shing + bright hit + charged "ready" sparkle
    return master(mix([
        L("320521", pitch=r.uniform(1.0, 1.08), gain_db=-4, length_s=1.0, fout_s=0.6, thresh=0.1, fx=[LowpassFilter(9000)]),
        L(AN[4 + v % 2], pitch=r.uniform(1.05, 1.15), gain_db=-3, length_s=0.9, fout_s=0.5, fx=[HighpassFilter(300)]),
        # (removed 881265 "quick charge ready": its tone sweeps up ~11 semitones = the "whoop" on strong clashes)
        L("549897", pitch=r.uniform(1.0, 1.06), gain_db=-14, length_s=0.6, fout_s=0.4, thresh=0.1, fx=[HighpassFilter(800), LowpassFilter(6000)]),
        L("881276", pitch=r.uniform(1.0, 1.2), gain_db=-14, length_s=0.4, fout_s=0.25, fx=[HighpassFilter(2500)]),
    ]), lufs=-19, max_len=1.0, punch=0.2, tone=SOFT + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-4)], soft_ms=3, verb=dict(room_size=0.6, damping=0.4, wet_level=0.2, dry_level=0.9, width=0))


def combo(v, r):
    # combo counter tick (game raises the pitch per hit): short bright bell ting
    return master(mix([
        L("549897", pitch=r.uniform(1.0, 1.03), gain_db=-2, length_s=0.45, fout_s=0.3, thresh=0.1, fx=[HighpassFilter(500)]),
        L(AN[5], pitch=1.25, gain_db=-12, length_s=0.3, fout_s=0.2, fx=[HighpassFilter(500)]),
    ]), lufs=-23, max_len=0.5, punch=0.2, tone=SOFT, soft_ms=2, glue=False)


def rush_loop(v):
    # wind roar when the player is fast: airy top of the vortex + soft periodic wind. Subtle, 8 s, seamless.
    rng = np.random.default_rng(40 + v)
    Ln = int(8.0 * SR)
    air = norm(rec_loop("489396", [25.0, 52.0][v], Ln, pitch=[1.15, 1.3][v], X_s=1.5, fx=[HighpassFilter(1200), LowpassFilter(9000)]))
    wind = periodic_noise(Ln, 400, 3000, rng) * periodic_mod(Ln, 1.5, rng, 0.5)
    y = flatten(air * 1.0 + wind * 0.35, 2.0, 0.6)
    y = periodic_fx(y, [HighShelfFilter(cutoff_frequency_hz=5000, gain_db=-4)])
    return finish_loop(y, lufs=-26, peak_db=-8)


def ratchet(v, r):
    # one click of the launcher's ratchet as you wind it
    return master(mix([
        L("386204", pitch=r.uniform(0.95, 1.15), skip_ms=[0, 120, 240, 360][v], gain_db=0, length_s=0.07, fout_s=0.04, thresh=0.05, fx=[HighpassFilter(500)]),
        L(AN[v], pitch=r.uniform(1.6, 1.8), gain_db=-16, length_s=0.08, fout_s=0.05, fx=[HighpassFilter(800)]),
    ]), lufs=-21, max_len=0.12, punch=0.3, tone=SOFT + [LowpassFilter(6500), HighShelfFilter(cutoff_frequency_hz=3500, gain_db=-4)], soft_ms=1, glue=False)


def slip(v, r):
    # missed beat: the cord slips a notch (dull scrape)
    return master(mix([
        L("534850", pitch=r.uniform(1.3, 1.5), skip_ms=6200 + v * 500, gain_db=0, length_s=0.16, fout_s=0.08, fx=[HighpassFilter(300), LowpassFilter(5000)]),
        L("386204", pitch=0.7, gain_db=-8, length_s=0.12, fout_s=0.06, thresh=0.05, fx=[LowpassFilter(3000)]),
    ]), lufs=-22, max_len=0.2, punch=0, tone=SOFT, soft_ms=4, glue=False)


def beat(v, r):
    # quiet metronome tick so the wind rhythm can be heard
    return master(mix([
        L("549897", pitch=1.6, gain_db=0, length_s=0.12, fout_s=0.08, thresh=0.1, fx=[HighpassFilter(800), LowpassFilter(7000)]),
    ]), lufs=-27, max_len=0.14, punch=0, tone=SOFT, soft_ms=2, glue=False)


def count(v, r):
    # 3-2-1 beep of the standoff (no voice)
    return master(mix([
        L("549897", pitch=1.25, gain_db=0, length_s=0.35, fout_s=0.2, thresh=0.1, fx=[HighpassFilter(500), LowpassFilter(7000)]),
        L(AN[4], pitch=1.4, gain_db=-14, length_s=0.25, fout_s=0.15, fx=[HighpassFilter(600)]),
    ]), lufs=-19, max_len=0.4, punch=0.2, tone=SOFT, soft_ms=2, glue=False)


def go(v, r):
    # GO: bright strike + blade shing + whoosh (the launch itself follows)
    return master(mix([
        L(AN[5 - v], pitch=1.0, gain_db=0, length_s=0.8, fout_s=0.5, fx=[HighpassFilter(300)]),
        L("320521", pitch=1.0, gain_db=-8, length_s=0.8, fout_s=0.5, thresh=0.1, fx=[LowpassFilter(9000)]),
        L("877978", pitch=1.0, gain_db=-10, length_s=0.6, fout_s=0.35, thresh=0.1, fx=[HighpassFilter(200)]),
        sub_drop(130, 80, 0.2, -10),
    ]), lufs=-16, max_len=1.0, punch=0.3, tone=SOFT + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-4)], soft_ms=2,
        verb=dict(room_size=0.5, damping=0.5, wet_level=0.15, dry_level=0.9, width=0))


ONESHOTS = {"ratchet": ratchet, "slip": slip, "beat": beat, "count": count, "go": go, "wall_hit": wall_hit, "wall_break": wall_break, "land": land, "dash": dash, "launch": launch,
            "rub": rub, "scrape": scrape, "critical": critical, "combo": combo}
COUNTS = {"critical": 2, "combo": 2, "beat": 1, "count": 1, "go": 2}

if __name__ == "__main__":
    names = sys.argv[1:] or list(ONESHOTS) + ["rush_loop"]
    for name in names:
        if name == "rush_loop":
            for v in range(2):
                print(write(rush_loop(v), OUT / f"rush_loop_{'AB'[v]}.wav").name)
            continue
        for v in range(COUNTS.get(name, 4)):
            r = random.Random(hash((name, v)) & 0xFFFF)
            y = ONESHOTS[name](v, r)
            print(f"{write(y, OUT / f'{name}_{chr(65 + v)}.wav').name:18s} {len(y) / SR:.2f}s")
