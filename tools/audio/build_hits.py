#!/usr/bin/env python3
"""build_hits.py [event ...]  -> sfx_src/masters/<event>_<A-D>.wav

Collision + burst one-shots, each layered from several CC0 sources (see CREDITS.md):
  transient (sword clash / anvil)  +  body (sword impact / metallic slam, low-passed)
  +  ring tail (anime sword hit "kiiin", bell)  +  air (blade shing)  +  sparks  +  weight (sub / boom)
Every number here is a tuning knob; feedback like "less hiss" maps to the fx lists.
"""
import sys
import random

from sfxlib import (layer, sub_drop, mix, master, write, ROOT, HighpassFilter, LowpassFilter, PeakFilter,
                    LowShelfFilter, HighShelfFilter, Distortion, Compressor)

OUT = ROOT / "sfx_src" / "masters"
# "too sharp" fix (user feedback): roll off the top, dip the bite band, a little more body, softer click
SOFTEN = [LowpassFilter(9000), HighShelfFilter(cutoff_frequency_hz=3500, gain_db=-5), PeakFilter(5500, -4, 1.0),
          PeakFilter(260, 2.5, 0.8)]
CLASHES = ["326864", "326862", "326858", "326866"]  # sword clashes (bright transients)
ANVILS = ["270588", "270589"]
AN = [f"artninja_hit_{k}" for k in range(6)]  # Artninja anime sword hits + ringouts (CC BY 4.0, credited in-game)
AN_FX = [HighpassFilter(220)]  # drop the hum/rumble under the ring


def hit_light(v, rnd):
    # quick bright "kin!": clash transient + a touch of body + spark spit
    return master(mix([
        layer(AN[3 + v % 3], pitch=rnd.uniform(0.95, 1.05), gain_db=-9, length_s=0.5, fout_s=0.35, fx=AN_FX + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-7)]),
        layer(CLASHES[v % 4], pitch=rnd.uniform(0.85, 0.95), gain_db=-8, length_s=0.5, fout_s=0.3,
              fx=[HighShelfFilter(cutoff_frequency_hz=4500, gain_db=-7), PeakFilter(1200, 4, 0.9)]),
        layer("547042", pitch=rnd.uniform(1.0, 1.1), gain_db=-1, length_s=0.35, fout_s=0.2,
              fx=[LowpassFilter(3000), PeakFilter(500, 5, 0.8)]),
        layer("841804", pitch=rnd.uniform(1.35, 1.5), gain_db=-9, length_s=0.3, fout_s=0.2,
              fx=[HighpassFilter(150), LowpassFilter(2500)]),
        layer("881276", pitch=rnd.uniform(1.0, 1.2), gain_db=-15, length_s=0.25, fout_s=0.15, fx=[HighpassFilter(2500)]),
        sub_drop(160, 90, 0.1, -12),
    ]), lufs=-19.5, max_len=0.6, punch=0.25, tone=SOFTEN, soft_ms=4, verb=dict(room_size=0.25, damping=0.6, wet_level=0.12, dry_level=0.9, width=0))


def hit_medium(v, rnd):
    # "GAKIN": lower clash + slam body + sword-hit ring + sparks
    return master(mix([
        layer(AN[v], pitch=rnd.uniform(0.86, 0.94), gain_db=-8, length_s=0.9, fout_s=0.5, fx=AN_FX + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-6)]),
        layer(CLASHES[(v + 1) % 4], pitch=rnd.uniform(0.78, 0.88), gain_db=-7, length_s=0.7, fout_s=0.4,
              fx=[HighShelfFilter(cutoff_frequency_hz=5000, gain_db=-6)]),
        layer("547042", pitch=rnd.uniform(0.85, 0.95), gain_db=-4, length_s=0.6, fout_s=0.3,
              fx=[LowpassFilter(4000), PeakFilter(300, 4, 0.8)]),
        layer("841804", pitch=rnd.uniform(1.15, 1.3), gain_db=-9, length_s=0.6, fout_s=0.4,
              fx=[LowpassFilter(2500), HighpassFilter(90)]),
        layer("706204", pitch=rnd.uniform(1.0, 1.12), gain_db=-17, length_s=1.0, fout_s=0.6, thresh=0.1),
        layer("881276", pitch=rnd.uniform(0.9, 1.1), gain_db=-12, length_s=0.4, fout_s=0.25, fx=[HighpassFilter(2500)]),
        sub_drop(130, 70, 0.22, -9),
    ]), lufs=-17, max_len=1.0, punch=0.3, tone=SOFTEN, soft_ms=4, max_push_db=24, verb=dict(room_size=0.45, damping=0.5, wet_level=0.18, dry_level=0.9, width=0))


def hit_heavy(v, rnd):
    # the big anime clash: anvil + low clash + full slam + cinematic metal boom + sub + long "kiiin" + shing + sparks
    return master(mix([
        layer(AN[v % 3], pitch=rnd.uniform(0.76, 0.84), gain_db=-7, length_s=1.3, fout_s=0.7, fx=AN_FX + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-5)]),
        layer(ANVILS[v % 2], pitch=rnd.uniform(0.7, 0.8), gain_db=-6, length_s=0.8, fout_s=0.4,
              fx=[HighShelfFilter(cutoff_frequency_hz=6000, gain_db=-4)]),
        layer(CLASHES[(v + 2) % 4], pitch=rnd.uniform(0.66, 0.74), gain_db=-3, length_s=0.8, fout_s=0.4),
        layer("841804", pitch=rnd.uniform(1.0, 1.1), gain_db=-5, length_s=1.1, fout_s=0.6, fx=[HighpassFilter(110)]),
        layer("879267", pitch=rnd.uniform(1.25, 1.4), gain_db=-10, length_s=1.0, fout_s=0.5, fx=[HighpassFilter(90), LowpassFilter(900)]),
        layer("706204", pitch=rnd.uniform(0.88, 1.0), gain_db=-13, length_s=1.4, fout_s=0.8, thresh=0.1),
        layer("320521", pitch=rnd.uniform(0.95, 1.05), gain_db=-17, length_s=1.0, fout_s=0.6, at_ms=10,
              fx=[LowpassFilter(9000)]),
        layer("881276", pitch=rnd.uniform(0.85, 1.0), gain_db=-8, length_s=0.7, fout_s=0.4, fx=[HighpassFilter(2000)]),
        sub_drop(120, 60, 0.4, -9),
    ]), lufs=-13.5, max_len=1.4, hpf=70, punch=0.3, tone=SOFTEN, soft_ms=4,
        verb=dict(room_size=0.6, damping=0.45, wet_level=0.22, dry_level=0.9, width=0))


def burst(v, rnd):
    # the loudest event: distorted boom + explosion + slam + clash + ring + sparks (debris ticks come separately)
    y = mix([
        layer("879269", pitch=rnd.uniform(1.2, 1.35), gain_db=-10, length_s=1.4, fout_s=0.7, fx=[HighpassFilter(80)]),
        layer("186957", pitch=rnd.uniform(0.85, 1.0), gain_db=-3, length_s=0.8, fout_s=0.4, fx=[HighpassFilter(90)]),
        layer("825790", pitch=rnd.uniform(1.3, 1.5), gain_db=-12, length_s=1.4, fout_s=0.8, fx=[HighpassFilter(60)]),
        layer("841804", pitch=rnd.uniform(0.85, 0.95), gain_db=-2, length_s=1.2, fout_s=0.6, fx=[HighpassFilter(100)]),
        layer(AN[(v + 2) % 6], pitch=rnd.uniform(0.62, 0.7), gain_db=-7, length_s=1.4, fout_s=0.7, fx=AN_FX + [HighShelfFilter(cutoff_frequency_hz=4000, gain_db=-4)]),
        layer(CLASHES[v % 4], pitch=rnd.uniform(0.58, 0.66), gain_db=-5, length_s=0.8, fout_s=0.4),
        layer(ANVILS[(v + 1) % 2], pitch=rnd.uniform(0.6, 0.7), gain_db=-3, length_s=0.8, fout_s=0.4),
        layer("706204", pitch=rnd.uniform(0.78, 0.86), gain_db=-8, length_s=1.5, fout_s=0.8, thresh=0.1),
        layer("320521", pitch=rnd.uniform(0.8, 0.9), gain_db=-15, length_s=1.4, fout_s=0.7, at_ms=15, fx=[LowpassFilter(9000)]),
        layer("881276", pitch=rnd.uniform(0.75, 0.9), gain_db=-6, length_s=1.0, fout_s=0.5, fx=[HighpassFilter(1500)]),
        sub_drop(110, 50, 0.6, -8),
    ])
    y = __import__("pedalboard").Pedalboard([Distortion(drive_db=4)])(y[None, :], 48000)[0]
    return master(y, lufs=-11.5, max_len=1.5, hpf=60, verb=dict(room_size=0.75, damping=0.4, wet_level=0.25, dry_level=0.9, width=0))


def burst_debris(v, rnd):
    # one small part clinking away (the game schedules 3-5 of these 30-120 ms apart after a burst)
    src_, skip = [("624283", 0), ("624283", 420), ("624283", 900), ("549897", 0)][v]
    return master(mix([
        layer(src_, pitch=rnd.uniform(1.1, 1.5), skip_ms=skip, gain_db=0, length_s=0.3, fout_s=0.2, fx=[HighpassFilter(600), LowpassFilter(7000)]),
        layer(CLASHES[v], pitch=rnd.uniform(1.4, 1.7), gain_db=-12, length_s=0.15, fout_s=0.1),
    ]), lufs=-21, max_len=0.35, glue=False)


EVENTS = {"hit_light": hit_light, "hit_medium": hit_medium, "hit_heavy": hit_heavy, "burst": burst, "burst_debris": burst_debris}

if __name__ == "__main__":
    names = sys.argv[1:] or list(EVENTS)
    for name in names:
        for v in range(4):
            rnd = random.Random(hash((name, v)) & 0xFFFF)
            y = EVENTS[name](v, rnd)
            p = write(y, OUT / f"{name}_{'ABCD'[v]}.wav")
            print(f"{p.name:22s} {len(y) / 48000:.2f}s")
