# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "numpy>=1.26",
#     "sounddevice>=0.4.6",
# ]
# ///
"""鸭叫合成器 — Microduck quack synthesizer, live-tweakable.

Faithful numpy port of `microduck/sounds` (Rust): synth.rs, voices.rs, personality.rs,
rng.rs. Same seed -> same duck, same traits -> same audible result.

    uv run quack_sim.py              # GUI
    uv run quack_sim.py --selftest   # render all 7 tags without a GUI
    uv run quack_sim.py --export-board out/board --seed 244   # 27 board-named WAVs for the files page
"""

from __future__ import annotations

import argparse
import dataclasses
import json
import math
import queue
import random as pyrandom
import sys
import threading
import time
import wave
import zlib
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np

SR = 48_000
TUNED_SR = 22_050.0
TAU = 2.0 * math.pi
M64 = (1 << 64) - 1


# --------------------------------------------------------------------------- rng

class Rng:
    """xoshiro256++ seeded through splitmix64, Box–Muller normals — rng.rs line for line."""

    def __init__(self, seed: int):
        x = seed & 0xFFFFFFFF
        words = []
        for _ in range(4):
            x = (x + 0x9E3779B97F4A7C15) & M64
            z = x
            z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & M64
            z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & M64
            z ^= z >> 31
            words.append(z)
        self.s = words
        self.spare: float | None = None

    def next_u64(self) -> int:
        s = self.s
        result = ((s[0] + s[3]) & M64)
        result = ((result << 23) | (result >> 41)) & M64
        result = (result + s[0]) & M64
        t = (s[1] << 17) & M64
        s[2] ^= s[0]
        s[3] ^= s[1]
        s[1] ^= s[2]
        s[0] ^= s[3]
        s[2] ^= t
        s[3] = ((s[3] << 45) | (s[3] >> 19)) & M64
        return result

    def random(self) -> float:
        return (self.next_u64() >> 11) * (1.0 / float(1 << 53))

    def uniform(self, lo: float, hi: float) -> float:
        return lo + (hi - lo) * self.random()

    def integers(self, lo: int, hi: int) -> int:
        return lo + int(math.floor(self.random() * (hi - lo)))

    def choice(self, choices):
        return choices[self.integers(0, len(choices))]

    def standard_normal(self) -> float:
        if self.spare is not None:
            z = self.spare
            self.spare = None
            return z
        r = 1.0 - self.random()
        theta = TAU * self.random()
        mag = math.sqrt(-2.0 * math.log(r))
        self.spare = mag * math.sin(theta)
        return mag * math.cos(theta)


# --------------------------------------------------------------------------- synth

def t_axis(duration_s: float) -> np.ndarray:
    n = max(1, int(math.floor(duration_s * SR + 0.5)))
    return np.arange(n, dtype=np.float64) / SR


def lerp(t: np.ndarray, points: list[tuple[float, float]]) -> np.ndarray:
    xs = np.array([p[0] for p in points], dtype=np.float64)
    ys = np.array([p[1] for p in points], dtype=np.float64)
    return np.interp(t, xs, ys)


def expdecay(t: np.ndarray, attack_s: float, decay_s: float) -> np.ndarray:
    attack = max(attack_s, 1e-4)
    decay = max(decay_s, 1e-4)
    a = np.clip(t / attack, 0.0, 1.0)
    d = np.exp(-np.maximum(t - attack, 0.0) / decay)
    return a * d


def bell(t: np.ndarray, attack_s: float, release_s: float) -> np.ndarray:
    total = float(t[-1]) if len(t) else 0.0
    rel_start = max(total - release_s, 0.0)
    attack = max(attack_s, 1e-4)
    release = max(release_s, 1e-4)
    v = np.ones_like(t)
    rising = t < attack_s
    v[rising] = t[rising] / attack
    falling = t > rel_start
    v[falling] = np.maximum(1.0 - (t[falling] - rel_start) / release, 0.0)
    return np.clip(v, 0.0, 1.0)


def phase_from_freq(freq: np.ndarray) -> np.ndarray:
    acc = np.cumsum(freq, dtype=np.float64)
    return TAU * acc / SR


def harmonic_osc(phase: np.ndarray, weights) -> np.ndarray:
    out = np.zeros_like(phase)
    for i, w in enumerate(weights):
        if w == 0.0:
            continue
        out += w * np.sin((i + 1) * phase)
    return out


def vibrato(t: np.ndarray, rate_hz: float, depth_semitones: float, phase: float) -> np.ndarray:
    if rate_hz <= 0.0 or depth_semitones <= 0.0:
        return np.ones_like(t)
    lfo = np.sin(TAU * rate_hz * t + phase)
    return np.power(2.0, depth_semitones * lfo / 12.0)


def moving_average_same(x: np.ndarray, k: int) -> np.ndarray:
    n = len(x)
    offset = (k - 1) // 2
    i = np.arange(n)
    hi = np.minimum(i + offset + 1, n)
    lo = np.maximum(i + offset + 1 - k, 0)
    cs = np.concatenate(([0.0], np.cumsum(x, dtype=np.float64)))
    return (cs[hi] - cs[lo]) / k


def jitter(t: np.ndarray, depth_semitones: float, rng: Rng) -> np.ndarray:
    if depth_semitones <= 0.0:
        return np.ones_like(t)
    raw = np.fromiter((rng.standard_normal() for _ in range(len(t))), dtype=np.float64, count=len(t))
    window = max(1, int(math.floor(64.0 * SR / TUNED_SR + 0.5)))
    smoothed = moving_average_same(raw, window)
    return np.power(2.0, depth_semitones * smoothed / 12.0)


def pink_noise(n: int, rng: Rng) -> np.ndarray:
    a = 0.985 ** (TUNED_SR / SR)
    leak = 0.0
    out = np.empty(n, dtype=np.float64)
    normals = [rng.standard_normal() for _ in range(n)]
    for i in range(n):
        leak = a * leak + normals[i]
        out[i] = leak
    peak = float(np.max(np.abs(out))) + 1e-9
    return out / peak


def click(n: int, rng: Rng, length: int) -> np.ndarray:
    out = np.zeros(n, dtype=np.float64)
    l = min(length, n)
    for i in range(l):
        fade = 1.0 - i / l
        out[i] = rng.uniform(-1.0, 1.0) * fade * fade
    return out


def normalise(x: np.ndarray, peak_dbfs: float) -> None:
    peak = float(np.max(np.abs(x))) + 1e-9
    target = 10.0 ** (peak_dbfs / 20.0)
    x *= target / peak


def to_i16(x: np.ndarray) -> np.ndarray:
    v = np.clip(x * 32767.0, -32768.0, 32767.0)
    return np.trunc(v).astype("<i2")


# --------------------------------------------------------------------- personality

@dataclass
class Personality:
    seed: int = 100

    pitch_center_hz: float = 260.0
    register: float = 0.0
    pitch_spread: float = 0.8
    glide_bias: float = 0.0

    brightness: float = 0.30
    tilt: float = 2.1
    nasal: float = 0.55
    harmonic_skew: float = 0.0
    formant_n: int = 3
    formant_gain: float = 0.7

    vibrato_rate_hz: float = 6.5
    vibrato_depth: float = 0.35
    jitter_depth: float = 0.19
    breath: float = 0.15
    quackiness: float = 0.6
    am_rate_hz: float = 36.0
    am_depth: float = 0.42
    warble_hz: float = 12.0
    warble_depth: float = 0.7

    attack_sharpness: float = 0.5
    speed: float = 1.0

    @classmethod
    def from_seed(cls, seed: int) -> "Personality":
        rng = Rng(seed)
        register = rng.choice([-1.0, 0.0, 0.0, 1.0]) + rng.uniform(-0.4, 0.4)
        base = rng.uniform(160.0, 380.0)
        pitch = min(max(base * 2.0 ** (register * 0.45), 110.0), 620.0)
        return cls(
            seed=seed,
            pitch_center_hz=pitch,
            register=register,
            pitch_spread=rng.uniform(0.4, 1.2),
            glide_bias=rng.uniform(-1.0, 1.0),
            brightness=rng.uniform(0.05, 0.55),
            tilt=rng.uniform(1.4, 2.8),
            nasal=rng.uniform(0.1, 1.0),
            harmonic_skew=rng.uniform(-1.0, 1.0),
            formant_n=int(rng.integers(1, 6)),
            formant_gain=rng.uniform(0.0, 1.4),
            vibrato_rate_hz=rng.uniform(3.5, 9.5),
            vibrato_depth=rng.uniform(0.0, 0.7),
            jitter_depth=rng.uniform(0.03, 0.35),
            breath=rng.uniform(0.0, 0.30),
            quackiness=rng.uniform(0.2, 1.0),
            am_rate_hz=rng.uniform(18.0, 55.0),
            am_depth=rng.uniform(0.15, 0.70),
            warble_hz=rng.uniform(7.0, 18.0),
            warble_depth=rng.uniform(0.0, 1.4),
            attack_sharpness=rng.uniform(0.0, 1.0),
            speed=rng.uniform(0.82, 1.22),
        )

    def variant_rng(self, tag: str, variant: int) -> Rng:
        h = (self.seed * 1_000_003) & M64
        h ^= zlib.crc32(tag.encode("utf-8")) & 0xFFFFFFFF
        h ^= (variant * 2_654_435_761) & M64
        return Rng(h & 0xFFFFFFFF)

    def harmonics(self) -> list[float]:
        n_harm = 7
        weights = []
        for n in range(1, n_harm + 1):
            base = 1.0 / (n ** self.tilt)
            high_lift = self.brightness * (n / n_harm) ** 1.5
            nasal = self.nasal * (0.6 if n in (2, 3) else 0.0)
            if self.harmonic_skew >= 0.0:
                skew = self.harmonic_skew * (0.4 if n % 2 == 0 else -0.2)
            else:
                skew = -self.harmonic_skew * (-0.3 if n % 2 == 0 else 0.4)
            formant = self.formant_gain if n == self.formant_n else 0.0
            weights.append(max(base + high_lift + nasal + skew + formant * base * 1.5, 0.0))
        weights[0] = max(weights[0], 0.7)
        return weights


DEFAULT_SEED = 100
DEFAULT_PERSONALITY = Personality.from_seed(DEFAULT_SEED)


# ----------------------------------------------------------------------- recipes

def _attack(p: Personality, dur: float, snappy: float) -> float:
    soft = 0.04 * dur
    sharp = 0.003 * dur
    return max(soft + (sharp - soft) * p.attack_sharpness * snappy, 0.001)


def voice(p: Personality, t, freq, rng: Rng, am_scale: float, breath_scale: float) -> np.ndarray:
    vib = vibrato(t, p.vibrato_rate_hz, p.vibrato_depth, rng.uniform(0.0, TAU))
    jit = jitter(t, p.jitter_depth, rng)
    f = freq * vib * jit
    body = harmonic_osc(phase_from_freq(f), p.harmonics())

    am_d = p.am_depth * am_scale * p.quackiness
    if am_d > 0.01:
        body *= 1.0 - am_d * (0.5 + 0.5 * np.sin(TAU * p.am_rate_hz * t))

    breath = p.breath * breath_scale
    if breath > 0.0:
        body += breath * pink_noise(len(t), rng)
    return body


def alarm(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("alarm", variant)
    dur = (0.20 + 0.12 * rng.random()) / p.speed
    t = t_axis(dur)
    f0 = p.pitch_center_hz * (1.25 + 0.35 * p.pitch_spread) * (0.94 + 0.12 * rng.random())
    peak_mul = 1.15 + 0.25 * p.pitch_spread + 0.10 * rng.random()
    fall_mul = 0.75 + 0.20 * (1.0 - p.pitch_spread)
    freq = lerp(t, [(0.0, f0), (0.05 * dur, f0 * peak_mul), (dur, f0 * fall_mul)])
    env = expdecay(t, _attack(p, dur, 1.0), dur * (0.40 + 0.20 * rng.random()))
    sig = voice(p, t, freq, rng, 0.5, 1.0) * env
    crackle = 0.04 + 0.10 * p.brightness
    noise = np.fromiter((rng.standard_normal() for _ in range(len(t))), dtype=np.float64, count=len(t))
    sig += crackle * noise * env
    normalise(sig, -3.0)
    return sig


def _greet_syllable(p: Personality, rng: Rng, dur_scale: float, f0_scale: float) -> np.ndarray:
    dur = (0.32 + 0.25 * rng.random()) * dur_scale / p.speed
    t = t_axis(dur)
    f0 = p.pitch_center_hz * (0.9 + 0.15 * rng.random()) * f0_scale
    bias = p.glide_bias
    bend = 0.10 + 0.15 * p.pitch_spread
    start = f0 * (1.0 - bias * bend * 0.5)
    mid = f0 * (1.0 + bias * bend)
    end = f0 * (1.0 - bias * bend * 0.3) * (0.92 + 0.08 * rng.random())
    freq = lerp(t, [(0.0, start), (0.18 * dur, mid), (dur, end)])
    env = expdecay(t, _attack(p, dur, 0.5), dur * 0.7)
    return voice(p, t, freq, rng, 1.0, 1.0) * env


def greet(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("greet", variant)
    sig = _greet_syllable(p, rng, 1.0, 1.0)
    if rng.random() < 0.4:
        gap_n = int((0.05 + 0.06 * rng.random()) / p.speed * SR)
        sig = np.concatenate([sig, np.zeros(gap_n)])
        f0_scale = 0.95 + 0.06 * rng.random()
        sig = np.concatenate([sig, _greet_syllable(p, rng, 0.8, f0_scale)])
    normalise(sig, -3.0)
    return sig


def inquire(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("inquire", variant)
    dur = (0.42 + 0.25 * rng.random()) / p.speed
    t = t_axis(dur)
    f0 = p.pitch_center_hz * (0.88 + 0.10 * rng.random())
    rise = 1.15 + 0.50 * p.pitch_spread + 0.20 * max(p.glide_bias, 0.0) + 0.10 * rng.random()
    freq = lerp(t, [(0.0, f0 * 0.92), (0.30 * dur, f0 * 0.95), (dur, f0 * rise)])
    env = bell(t, dur * (0.06 + 0.10 * (1.0 - p.attack_sharpness)), dur * 0.32)
    sig = voice(p, t, freq, rng, 0.6, 1.0) * env
    normalise(sig, -3.0)
    return sig


def peck(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("peck", variant)
    dur = (0.16 + 0.12 * rng.random()) / p.speed
    t = t_axis(dur)
    f0 = p.pitch_center_hz * (0.45 + 0.20 * rng.random())
    freq = lerp(t, [(0.0, f0 * 1.5), (0.04 * dur, f0), (dur, f0 * 0.80)])
    env = expdecay(t, _attack(p, dur, 1.0), dur * 0.35)
    body = voice(p, t, freq, rng, 0.3, 0.5) * env
    click_len = int((0.003 + 0.006 * p.attack_sharpness) * SR)
    click_gain = 0.4 + 0.4 * p.attack_sharpness
    body += click_gain * click(len(t), rng, click_len)
    normalise(body, -3.0)
    return body


def _chirp_syllable(p: Personality, rng: Rng, f0: float, dur: float, contour) -> np.ndarray:
    t = t_axis(dur)
    warble = vibrato(t, p.warble_hz, p.warble_depth, rng.uniform(0.0, TAU))
    shape = lerp(t, contour)
    freq = f0 * shape * warble
    env = expdecay(t, _attack(p, dur, 0.7), dur * 0.55)
    p_soft = dataclasses.replace(
        p,
        quackiness=p.quackiness * 0.2,
        brightness=p.brightness * 0.5,
        formant_gain=p.formant_gain * 0.5,
    )
    return voice(p_soft, t, freq, rng, 1.0, 0.4) * env


def chirp(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("chirp", variant)
    shape = variant % 4
    f0 = p.pitch_center_hz * (0.95 + 0.75 * rng.random())
    if shape == 0:
        dur = (0.10 + 0.10 * rng.random()) / p.speed
        peak = 1.12 + 0.10 * rng.random()
        sig = _chirp_syllable(p, rng, f0, dur, [(0.0, 0.88), (0.5 * dur, peak), (dur, 1.05)])
    elif shape == 1:
        dur = (0.10 + 0.10 * rng.random()) / p.speed
        start = 1.12 + 0.10 * rng.random()
        sig = _chirp_syllable(p, rng, f0, dur, [(0.0, start), (0.3 * dur, 1.0), (dur, 0.78)])
    elif shape == 2:
        dur = (0.22 + 0.14 * rng.random()) / p.speed
        p_trill = dataclasses.replace(p, warble_depth=max(p.warble_depth, 0.7) * 1.6)
        sig = _chirp_syllable(p_trill, rng, f0, dur, [(0.0, 1.0), (0.5 * dur, 1.06), (dur, 0.94)])
    else:
        dur = (0.08 + 0.05 * rng.random()) / p.speed
        sig = _chirp_syllable(p, rng, f0, dur, [(0.0, 0.95), (0.4 * dur, 1.10), (dur, 0.88)])
        gap_n = int((0.03 + 0.03 * rng.random()) / p.speed * SR)
        sig = np.concatenate([sig, np.zeros(gap_n)])
        dur_b = dur * 0.9
        f0_b = f0 * (0.92 + 0.10 * rng.random())
        sig = np.concatenate([
            sig,
            _chirp_syllable(p, rng, f0_b, dur_b, [(0.0, 0.95), (0.4 * dur_b, 1.10), (dur_b, 0.88)]),
        ])
    normalise(sig, -6.0)
    return sig


def coo(p: Personality, variant: int) -> np.ndarray:
    rng = p.variant_rng("coo", variant)
    dur = (0.85 + 0.55 * rng.random()) / p.speed
    t = t_axis(dur)
    f0 = p.pitch_center_hz * (0.42 + 0.15 * (1.0 - p.attack_sharpness)) * (0.94 + 0.12 * rng.random())
    drift_a = 1.0 + 0.05 * rng.random() + 0.04 * p.glide_bias
    freq = lerp(t, [(0.0, f0 * 0.94), (dur * 0.5, f0 * drift_a), (dur, f0 * 0.90)])
    env = bell(t, dur * (0.18 + 0.10 * (1.0 - p.attack_sharpness)), dur * 0.30)
    p_soft = dataclasses.replace(
        p,
        breath=max(p.breath, 0.12) + 0.10,
        quackiness=p.quackiness * 0.25,
        am_rate_hz=p.am_rate_hz * 0.30,
        vibrato_rate_hz=p.vibrato_rate_hz * 0.45,
        vibrato_depth=p.vibrato_depth * 0.7,
    )
    sig = voice(p_soft, t, freq, rng, 1.0, 1.0) * env
    normalise(sig, -5.0)
    return sig


def wheee_segments(p: Personality, variant: int):
    rng = p.variant_rng("wheee", variant)
    d_start = (0.80 + 0.30 * rng.random()) / p.speed
    d_loop = (1.60 + 0.60 * rng.random()) / p.speed
    d_end = (0.55 + 0.25 * rng.random()) / p.speed
    total = d_start + d_loop + d_end
    t = t_axis(total)
    t1, t2 = d_start, d_start + d_loop

    f0 = p.pitch_center_hz * (0.95 + 0.10 * rng.random())
    top = 1.6 + 0.5 * p.pitch_spread + 0.25 * rng.random()
    base = lerp(t, [
        (0.0, f0 * 0.85),
        (0.15 * d_start, f0),
        (t1, f0 * top),
        (t2, f0 * top),
        (t2 + 0.25 * d_end, f0 * top * 1.04),
        (total, f0 * 0.60),
    ])
    wob_hz = 4.5 + 3.0 * rng.random()
    swell = lerp(t, [(0.0, 0.15), (t1, 1.0), (total, 1.0)])
    wob = np.sin(TAU * wob_hz * t)
    freq = base * np.power(2.0, 0.5 * swell * wob / 12.0)

    env = lerp(t, [
        (0.0, 0.0),
        (min(0.06, 0.5 * d_start), 1.0),
        (t2 + 0.40 * d_end, 1.0),
        (total, 0.0),
    ])
    p_joy = dataclasses.replace(
        p,
        vibrato_depth=p.vibrato_depth * 0.5,
        quackiness=p.quackiness * 0.5,
    )
    sig = voice(p_joy, t, freq, rng, 0.5, 0.5) * env
    normalise(sig, -4.0)

    n1 = int(t1 * SR)
    n2 = int(t2 * SR)
    start = sig[:n1].copy()
    loop = sig[n1:n2].copy()
    end = sig[n2:].copy()
    nx = min(int(0.08 * SR), len(loop) // 2, n1)
    for i in range(nx):
        w = i / max(nx - 1, 1)
        tail = len(loop) - nx + i
        loop[tail] = (1.0 - w) * loop[tail] + w * sig[n1 - nx + i]
    return start, loop, end


def wheee(p: Personality, variant: int) -> np.ndarray:
    start, loop, end = wheee_segments(p, variant)
    return np.concatenate([start, loop, loop, end])


TAGS = [
    ("alarm", "报警", alarm),
    ("greet", "打招呼", greet),
    ("inquire", "询问", inquire),
    ("peck", "啄一下", peck),
    ("chirp", "啾一声", chirp),
    ("coo", "嘀咕", coo),
    ("wheee", "滑行", wheee),
]
TAG_NAMES = {tag: (label, fn) for tag, label, fn in TAGS}


def variant_count(tag: str) -> int:
    return 12 if tag in ("greet", "chirp") else 6 if tag == "wheee" else 10


def render(tag: str, p: Personality, variant: int) -> np.ndarray:
    label, fn = TAG_NAMES[tag]
    return np.asarray(fn(p, variant), dtype=np.float64)


# --------------------------------------------------------------------------- wav

def resample(audio: np.ndarray, sr_in: int, sr_out: int) -> np.ndarray:
    if sr_in == sr_out:
        return audio
    spectrum = np.fft.rfft(audio)
    freqs = np.fft.rfftfreq(len(audio), 1.0 / sr_in)
    spectrum[freqs > 0.45 * sr_out] = 0.0
    bandlimited = np.fft.irfft(spectrum, n=len(audio))
    # 与固件流水线的 resample_poly 一致：输出长度向上取整
    n_out = max(1, int(math.ceil(len(audio) * sr_out / sr_in)))
    x_out = np.arange(n_out, dtype=np.float64) * sr_in / sr_out
    return np.interp(x_out, np.arange(len(audio), dtype=np.float64), bandlimited)


def write_wav(path: Path, audio: np.ndarray, sr: int = SR) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = to_i16(audio).tobytes()
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(data)
    return path


def peak_dbfs(audio: np.ndarray) -> float:
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    return 20.0 * math.log10(max(peak, 1e-12))


# ------------------------------------------------------------------ 板上叫声

# 固件开机从文件区读叫声：16 kHz / 16 位 / 单声道 WAV，文件名 <叫法>_<变体号>.wav（规则在固件
# lib/assets/src/asset_layout.h；MiniDuck-Dev 的 tests/test_firmware_assets.py 核对这里的叫法与它一致）。
# 每个叫法出 3 个变体，播放时随机挑一个；wheee 拆成开始 / 循环 / 结束三段，循环段首尾可无缝拼接。
BOARD_RATE = 16_000
BOARD_VARIANTS = 3
BOARD_TAGS = ["alarm", "greet", "inquire", "peck", "chirp", "coo"]
BOARD_WHEEE_PARTS = ["wheee_start", "wheee_loop", "wheee_end"]


def _fnv1a(text: str) -> str:
    h = 0x811C9DC5
    for byte in text.encode("utf-8"):
        h ^= byte
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"0x{h:08x}"


def _params_fingerprint(p: Personality) -> tuple[str, str]:
    parts = []
    for _title, group in PARAM_GROUPS:
        for _label, key, _lo, _hi, _unit, dec in group:
            v = getattr(p, key)
            text = f"{int(round(v))}" if dec == 0 else f"{v:.6f}"
            parts.append(json.dumps(key) + ":" + text)
    params_json = "{" + ",".join(parts) + "}"
    return params_json, _fnv1a(f"{p.seed}|{params_json}")


def board_sounds(p: Personality) -> list[tuple[str, np.ndarray]]:
    """按板上的命名渲染 27 段叫声：[(文件名主干, 16 kHz int16 PCM)]。"""
    sounds: list[tuple[str, np.ndarray]] = []

    def add(stem: str, floats: np.ndarray) -> None:
        if not np.all(np.isfinite(floats)):
            raise ValueError(f"{stem} 含非有限值")
        pcm = to_i16(resample(floats, SR, BOARD_RATE))
        if pcm.size == 0:
            raise ValueError(f"{stem} 长度为 0")
        sounds.append((stem, pcm))

    for tag in BOARD_TAGS:
        for v in range(BOARD_VARIANTS):
            add(f"{tag}_{v}", render(tag, p, v))
    joy = [wheee_segments(p, v) for v in range(BOARD_VARIANTS)]
    for part, name in enumerate(BOARD_WHEEE_PARTS):
        for v in range(BOARD_VARIANTS):
            add(f"{name}_{v}", joy[v][part])
    return sounds


def export_board_sounds(p: Personality, out_dir: Path) -> tuple[int, int]:
    """写出 27 个板上命名的 WAV 和记着种子与参数的 manifest.tsv；返回 (总样点数, WAV 总字节数)。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    params_json, params_hash = _params_fingerprint(p)
    rows = []
    samples = size = 0
    for stem, pcm in board_sounds(p):
        path = out_dir / f"{stem}.wav"
        with wave.open(str(path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(BOARD_RATE)
            wf.writeframes(pcm.tobytes())
        rows.append(f"{stem}\t{len(pcm)}\t{len(pcm) / BOARD_RATE:.4f}\t{peak_dbfs(pcm / 32767.0):.2f}")
        samples += len(pcm)
        size += path.stat().st_size
    (out_dir / "manifest.tsv").write_text(
        f"# quack-simulator 导出：seed={p.seed}，params_hash={params_hash}，{date.today().isoformat()}；"
        f"{BOARD_RATE} Hz / 16 位 / 单声道 WAV，文件名 = 板上 /audio/ 下的名字\n"
        f"# params={params_json}\n"
        "name\tsamples\tseconds\tpeak_dbfs\n" + "\n".join(rows) + "\n",
        encoding="utf-8",
    )
    return samples, size


# --------------------------------------------------------------------------- gui

_sd = None
_sd_error: str | None = None


def get_sounddevice():
    global _sd, _sd_error
    if _sd is None and _sd_error is None:
        try:
            import sounddevice as sd

            _sd = sd
        except Exception as exc:  # noqa: BLE001 - surfaced in the status bar
            _sd_error = str(exc)
    return _sd


PARAM_GROUPS = [
    ("音高", [
        ("音高中心", "pitch_center_hz", 110.0, 620.0, "Hz", 0),
        ("音区偏移", "register", -1.4, 1.4, "", 2),
        ("滑音幅度", "pitch_spread", 0.4, 1.2, "", 2),
        ("滑音偏向", "glide_bias", -1.0, 1.0, "", 2),
    ]),
    ("音色", [
        ("明亮度", "brightness", 0.05, 0.55, "", 2),
        ("谐波滚降", "tilt", 1.4, 2.8, "", 2),
        ("鼻音", "nasal", 0.1, 1.0, "", 2),
        ("谐波奇偶", "harmonic_skew", -1.0, 1.0, "", 2),
        ("共振峰阶次", "formant_n", 1, 5, "", 0),
        ("共振峰强度", "formant_gain", 0.0, 1.4, "", 2),
    ]),
    ("调制", [
        ("颤音速率", "vibrato_rate_hz", 3.5, 9.5, "Hz", 1),
        ("颤音深度", "vibrato_depth", 0.0, 0.7, "半音", 2),
        ("抖动深度", "jitter_depth", 0.03, 0.35, "半音", 2),
        ("气声", "breath", 0.0, 0.30, "", 2),
        ("鸭嗓度", "quackiness", 0.2, 1.0, "", 2),
        ("AM 速率", "am_rate_hz", 18.0, 55.0, "Hz", 1),
        ("AM 深度", "am_depth", 0.15, 0.70, "", 2),
        ("啭音速率", "warble_hz", 7.0, 18.0, "Hz", 1),
        ("啭音深度", "warble_depth", 0.0, 1.4, "半音", 2),
    ]),
    ("包络 / 时序", [
        ("起音锐度", "attack_sharpness", 0.0, 1.0, "", 2),
        ("语速", "speed", 0.82, 1.22, "×", 2),
    ]),
]
PARAM_SPEC = {name: (lo, hi, unit, dec) for _, group in PARAM_GROUPS for _, name, lo, hi, unit, dec in group}


def _tk_main():
    try:
        import tkinter as tk
        from tkinter import filedialog, ttk
    except Exception as exc:  # noqa: BLE001
        print(f"tkinter 不可用：{exc}", file=sys.stderr)
        return 1

    root = tk.Tk()
    root.title("鸭叫合成器 · Microduck Quack Simulator")
    root.geometry("1180x820")
    root.minsize(980, 640)
    try:
        root.option_add("*Font", ("Microsoft YaHei UI", 9))
        style = ttk.Style(root)
        style.configure(".", font=("Microsoft YaHei UI", 9))
        if "vista" in style.theme_names():
            style.theme_use("vista")
    except Exception:  # noqa: BLE001
        pass

    class QuackApp:
        def __init__(self):
            self.job = 0
            self.preview_timer = None
            self.current_audio: np.ndarray | None = None
            self.current_meta = None
            self.alive = True
            self.results: queue.Queue = queue.Queue()
            self.variant_var = tk.IntVar(value=0)
            self.seed_var = tk.StringVar(value=str(DEFAULT_SEED))
            self.auto_var = tk.BooleanVar(value=False)
            self.fw16_var = tk.BooleanVar(value=False)
            self.tag_var = tk.StringVar(value=TAG_NAMES["greet"][0])
            self.tag_lookup = {label: tag for tag, label, _ in TAGS}
            self.vars: dict[str, tk.DoubleVar] = {}

            self._build()
            self.load_personality(DEFAULT_PERSONALITY)
            self.bind_events()
            self.on_tag_change()
            root.after(40, self._poll)
            root.protocol("WM_DELETE_WINDOW", self.close)

        # ---- layout
        def _build(self):
            header = ttk.Frame(root, padding=(16, 12, 16, 4))
            header.pack(fill="x")
            ttk.Label(header, text="鸭叫合成器", font=("Microsoft YaHei UI", 18, "bold")).pack(anchor="w")
            ttk.Label(
                header,
                text="Microduck 叫声引擎的 numpy 移植 · 48 kHz · 同一组参数听感与固件一致",
                foreground="#666666",
            ).pack(anchor="w")

            controls = ttk.Frame(root, padding=(16, 8))
            controls.pack(fill="x")
            ttk.Label(controls, text="叫声类型").grid(row=0, column=0, padx=(0, 6), sticky="w")
            self.tag_box = ttk.Combobox(
                controls, textvariable=self.tag_var, state="readonly", width=10,
                values=[label for _, label, _ in TAGS],
            )
            self.tag_box.grid(row=0, column=1, padx=(0, 14), sticky="w")

            ttk.Label(controls, text="变体").grid(row=0, column=2, padx=(0, 6), sticky="w")
            self.variant_spin = ttk.Spinbox(
                controls, from_=0, to=11, textvariable=self.variant_var, width=5,
            )
            self.variant_spin.grid(row=0, column=3, padx=(0, 6), sticky="w")
            ttk.Button(controls, text="随机变体", command=self.random_variant).grid(row=0, column=4, padx=(0, 20))

            ttk.Label(controls, text="种子").grid(row=0, column=5, padx=(0, 6), sticky="w")
            seed_entry = ttk.Entry(controls, textvariable=self.seed_var, width=12)
            seed_entry.grid(row=0, column=6, padx=(0, 6), sticky="w")
            seed_entry.bind("<Return>", lambda _e: self.load_seed())
            ttk.Button(controls, text="载入种子", command=self.load_seed).grid(row=0, column=7)

            actions = ttk.Frame(root, padding=(16, 2, 16, 8))
            actions.pack(fill="x")
            self.play_btn = ttk.Button(actions, text="播放", command=self.play)
            self.play_btn.grid(row=0, column=0, padx=(0, 8))
            ttk.Button(actions, text="停止", command=self.stop).grid(row=0, column=1, padx=(0, 24))
            ttk.Button(actions, text="随机个性", command=self.random_personality).grid(row=0, column=2, padx=(0, 8))
            ttk.Button(actions, text="重置默认", command=self.reset_default).grid(row=0, column=3, padx=(0, 24))
            ttk.Button(actions, text="导出 WAV", command=self.export_wav).grid(row=0, column=4, padx=(0, 8))
            ttk.Checkbutton(actions, text="16 kHz 固件格式", variable=self.fw16_var).grid(row=0, column=5, padx=(0, 24))
            ttk.Checkbutton(actions, text="自动试听（松开滑块即播放）", variable=self.auto_var).grid(row=0, column=6)

            body = ttk.Frame(root, padding=(16, 0, 16, 8))
            body.pack(fill="both", expand=True)
            canvas = tk.Canvas(body, borderwidth=0, highlightthickness=0)
            scroll = ttk.Scrollbar(body, orient="vertical", command=canvas.yview)
            canvas.configure(yscrollcommand=scroll.set)
            canvas.pack(side="left", fill="both", expand=True)
            scroll.pack(side="right", fill="y")

            inner = ttk.Frame(canvas)
            inner_id = canvas.create_window((0, 0), window=inner, anchor="nw")
            inner.bind("<Configure>", lambda _e: canvas.configure(scrollregion=canvas.bbox("all")))
            canvas.bind("<Configure>", lambda e: canvas.itemconfigure(inner_id, width=e.width))
            canvas.bind_all(
                "<MouseWheel>",
                lambda e: canvas.yview_scroll(int(-e.delta / 120), "units"),
            )

            left = ttk.Frame(inner)
            right = ttk.Frame(inner)
            left.grid(row=0, column=0, sticky="nsew", padx=(0, 12))
            right.grid(row=0, column=1, sticky="nsew")
            inner.grid_columnconfigure(0, weight=1)
            inner.grid_columnconfigure(1, weight=1)

            columns = [(left, PARAM_GROUPS[:2]), (right, PARAM_GROUPS[2:])]
            for column, groups in columns:
                for group_index, (title, specs) in enumerate(groups):
                    box = ttk.LabelFrame(column, text=title, padding=(10, 6, 10, 8))
                    box.pack(fill="x", pady=(0, 10))
                    box.grid_columnconfigure(1, weight=1)
                    for row, (label, name, lo, hi, unit, dec) in enumerate(specs):
                        self._add_slider(box, row, label, name, lo, hi, unit, dec)

            self.status = tk.StringVar(value="就绪")
            status_bar = ttk.Frame(root, relief="sunken", padding=(12, 4))
            status_bar.pack(fill="x", side="bottom")
            ttk.Label(status_bar, textvariable=self.status).pack(anchor="w")

        def _add_slider(self, parent, row, label, name, lo, hi, unit, dec):
            var = tk.DoubleVar(value=lo)
            self.vars[name] = var
            caption = f"{label}  {name}"
            ttk.Label(parent, text=caption, width=25).grid(row=row, column=0, sticky="w", pady=1)
            scale = ttk.Scale(parent, from_=lo, to=hi, variable=var, orient="horizontal", length=230)
            scale.grid(row=row, column=1, sticky="ew", padx=(4, 8), pady=1)
            value = ttk.Label(parent, width=9, anchor="e")
            value.grid(row=row, column=2, sticky="e")

            def show(*_args):
                raw = var.get()
                text = f"{raw:.{dec}f}" if dec else f"{int(round(raw))}"
                value.configure(text=f"{text} {unit}".strip())

            var.trace_add("write", show)
            scale.bind("<ButtonRelease-1>", self.on_slider_release)
            show()

        def bind_events(self):
            self.tag_box.bind("<<ComboboxSelected>>", self.on_tag_change)

            def on_space(event):
                if isinstance(event.widget, (tk.Entry, ttk.Entry)):
                    return
                self.play()

            root.bind("<space>", on_space)

        # ---- state
        def personality(self) -> Personality:
            values = {}
            for name, (lo, hi, _unit, _dec) in PARAM_SPEC.items():
                raw = min(max(self.vars[name].get(), lo), hi)
                values[name] = int(round(raw)) if name == "formant_n" else raw
            seed_text = self.seed_var.get().strip()
            seed = int(seed_text) & 0xFFFFFFFF if seed_text.isdigit() else DEFAULT_SEED
            return dataclasses.replace(DEFAULT_PERSONALITY, seed=seed, **values)

        def load_personality(self, p: Personality):
            for name, (lo, hi, _unit, _dec) in PARAM_SPEC.items():
                self.vars[name].set(min(max(getattr(p, name), lo), hi))
            self.seed_var.set(str(p.seed))

        def on_slider_release(self, _event=None):
            if not self.auto_var.get():
                return
            if self.preview_timer is not None:
                root.after_cancel(self.preview_timer)
            self.preview_timer = root.after(160, self.play)

        def on_tag_change(self, _event=None):
            tag = self.tag_lookup[self.tag_var.get()]
            self.variant_spin.configure(to=variant_count(tag) - 1)
            if self.variant_var.get() >= variant_count(tag):
                self.variant_var.set(0)

        def random_variant(self):
            tag = self.tag_lookup[self.tag_var.get()]
            self.variant_var.set(pyrandom.randrange(variant_count(tag)))

        def random_personality(self):
            seed = pyrandom.randrange(0, 2**32)
            self.load_personality(Personality.from_seed(seed))
            self.status.set(f"随机个性：种子 {seed}")

        def reset_default(self):
            self.load_personality(DEFAULT_PERSONALITY)
            self.status.set(f"已重置为默认鸭子（种子 {DEFAULT_SEED}）")

        def load_seed(self):
            text = self.seed_var.get().strip()
            if not text.isdigit():
                self.status.set("种子需为 0 – 4294967295 的整数")
                return
            seed = int(text) & 0xFFFFFFFF
            self.load_personality(Personality.from_seed(seed))
            self.status.set(f"已载入种子 {seed} 的个性")

        # ---- playback
        def play(self):
            self.preview_timer = None
            tag = self.tag_lookup[self.tag_var.get()]
            p = self.personality()
            variant = max(0, min(self.variant_var.get(), variant_count(tag) - 1))
            self.job += 1
            job = self.job
            sd = get_sounddevice()
            if sd is not None:
                try:
                    sd.stop()
                except Exception:  # noqa: BLE001
                    pass
            self.status.set(f"渲染中… {tag} v{variant}")
            threading.Thread(target=self._render_worker, args=(job, p, tag, variant), daemon=True).start()

        def _render_worker(self, job, p, tag, variant):
            started = time.perf_counter()
            try:
                audio = render(tag, p, variant)
                elapsed = time.perf_counter() - started
                self.results.put((job, tag, variant, audio, elapsed, None))
            except Exception as exc:  # noqa: BLE001
                self.results.put((job, tag, variant, None, 0.0, str(exc)))

        def _poll(self):
            if not self.alive:
                return
            try:
                while True:
                    job, tag, variant, audio, elapsed, error = self.results.get_nowait()
                    if error is not None:
                        self.status.set(f"渲染失败：{error}")
                    elif job == self.job:
                        self._on_rendered(job, tag, variant, audio, elapsed)
            except queue.Empty:
                pass
            root.after(40, self._poll)

        def _on_rendered(self, job, tag, variant, audio, elapsed):
            if job != self.job:
                return
            self.current_audio = audio
            self.current_meta = (tag, variant)
            seconds = len(audio) / SR
            self.status.set(
                f"{tag} v{variant} · {seconds:.2f} s · {len(audio):,} 样点 @48 kHz · "
                f"渲染 {elapsed * 1000:.0f} ms · 峰值 {peak_dbfs(audio):.1f} dBFS"
            )
            sd = get_sounddevice()
            if sd is None:
                self.status.set(self.status.get() + " · 音频设备不可用，可导出 WAV")
                return
            try:
                sd.play(audio.astype(np.float32), SR, blocking=False)
                self.status.set(self.status.get() + " · 播放中")
            except Exception as exc:  # noqa: BLE001
                self.status.set(f"播放失败：{exc}")

        def stop(self):
            self.job += 1
            sd = get_sounddevice()
            if sd is not None:
                try:
                    sd.stop()
                except Exception:  # noqa: BLE001
                    pass
            self.status.set("已停止")

        # ---- export
        def export_wav(self):
            tag = self.tag_lookup[self.tag_var.get()]
            variant = max(0, min(self.variant_var.get(), variant_count(tag) - 1))
            audio = render(tag, self.personality(), variant)
            self.current_audio = audio
            self.current_meta = (tag, variant)
            sr = 16_000 if self.fw16_var.get() else SR
            suffix = "_16k" if sr != SR else ""
            path = filedialog.asksaveasfilename(
                title="导出 WAV",
                defaultextension=".wav",
                initialfile=f"{tag}_v{variant}{suffix}.wav",
                filetypes=[("WAV 音频", "*.wav")],
            )
            if not path:
                return
            data = audio if sr == SR else resample(audio, SR, sr)
            write_wav(Path(path), data, sr)
            self.status.set(f"已导出 {path} · {len(data) / sr:.2f} s @ {sr} Hz / 16 bit")

        def close(self):
            self.stop()
            self.alive = False
            root.destroy()

    QuackApp()
    root.mainloop()
    return 0


# ----------------------------------------------------------------------- selftest

def selftest() -> int:
    out_dir = Path(__file__).resolve().parent / "out" / "selftest"
    out_dir.mkdir(parents=True, exist_ok=True)
    p = DEFAULT_PERSONALITY
    print(f"鸭叫合成器自检 · 种子 {p.seed} · 音高 {p.pitch_center_hz:.1f} Hz")
    print("-" * 78)
    failures = []
    for tag, label, _fn in TAGS:
        audio = render(tag, p, 0)
        path = out_dir / f"{tag}_v0.wav"
        write_wav(path, audio)
        ok = len(audio) > 0 and np.all(np.isfinite(audio)) and float(np.max(np.abs(audio))) <= 1.0
        if not ok:
            failures.append(tag)
        peak = float(np.max(np.abs(audio)))
        print(
            f"{label:<5} {tag:<7} v0  {len(audio) / SR:6.2f} s  "
            f"{len(audio):>7,} 样点  峰值 {peak_dbfs(audio):6.2f} dBFS  "
            f"max {peak:.3f}  {'OK' if ok else 'FAIL'}"
        )
    print("-" * 78)
    if failures:
        print(f"自检失败：{', '.join(failures)}")
        return 1

    greet_audio = render("greet", p, 0)
    demo = Path(__file__).resolve().parent / "out" / "greet_demo.wav"
    write_wav(demo, greet_audio)
    print(f"7 个 WAV 已写入 {out_dir}")
    print(f"greet 演示已写入 {demo}（{len(greet_audio) / SR:.2f} s，峰值 {peak_dbfs(greet_audio):.2f} dBFS）")
    print("自检通过")
    return 0


def main() -> int:
    if not sys.stdout.isatty():
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            pass
    parser = argparse.ArgumentParser(description="Microduck 鸭叫合成器")
    parser.add_argument("--selftest", action="store_true", help="无 GUI 渲染全部 7 种叫声并写入 out/selftest/")
    parser.add_argument("--export-board", type=Path, metavar="DIR",
                        help="按 --seed 渲染 27 段板上命名的 16 kHz WAV（可直接在文件页上传）写进 DIR")
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED, help="导出板上叫声时使用的种子")
    args = parser.parse_args()
    if args.selftest:
        return selftest()
    if args.export_board:
        p = Personality.from_seed(args.seed & 0xFFFFFFFF)
        samples, size = export_board_sounds(p, args.export_board)
        print(f"已写出 {args.export_board}/ · 27 段 · {samples:,} 样点 · {size:,} B；"
              f"在文件页（83 口）多选上传，或 uv run tools/assets.py upload {args.export_board}/*.wav")
        return 0
    return _tk_main()


if __name__ == "__main__":
    sys.exit(main())
