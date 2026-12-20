"""Reproduce the listening examples and calibration figures for these two clips.

Run tools/render.mjs first, then pass the original reference FLAC as argv[1].
Only the preview WAVs use audio. Nothing here is loaded by the plugin.
"""
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfiltfilt, stft, welch

RATE = 44_100
OUT = Path("previews")
DI_STARTS = (1.20, 5.26)
REF_STARTS = (0.41, 4.40)
CENTRES = 1000 * 2 ** (np.arange(-12, 9) / 3)
OCTAVES = (125, 250, 500, 1000, 2000, 4000)


def read(path, channels):
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-ar", str(RATE),
        "-ac", str(channels), "-f", "f32le", "-",
    ])
    return np.frombuffer(raw, dtype="<f4").reshape(-1, channels).astype(float)


def excerpt(audio, start, duration):
    first = round(start * RATE)
    part = audio[first:first + round(duration * RATE)]
    if len(part) != round(duration * RATE):
        raise ValueError("Expected the original clip with both phrases and leading space")
    return part


def played(audio, starts):
    return np.concatenate([excerpt(audio, s, 2.08) for s in starts])


def db(power):
    return 10 * np.log10(np.maximum(power, 1e-16))


def bands(audio):
    freqs, power = welch(audio, RATE, nperseg=8192, axis=0)
    # Mean channel power, so side cancellation cannot darken a stereo signal.
    density = power.mean(axis=1)
    half = 2 ** (1 / 6)
    return db([density[(freqs >= c / half) & (freqs < c * half)].sum() * RATE / 8192
               for c in CENTRES])


def report(name, audio, target):
    correlation = np.corrcoef(audio.T)[0, 1] if audio.shape[1] == 2 else None
    diff = bands(audio) - bands(target)
    print(name, "RMS dBFS", db(np.mean(audio**2)).round(2),
          "peak dBFS", db(np.max(audio**2)).round(2),
          "L/R correlation", round(correlation, 3) if correlation is not None else "mono",
          "mean absolute band difference (dB)", np.abs(diff).mean().round(2))
    print("  band deltas", np.round(diff, 1))


def movement(channel):
    """How each octave's 10 ms level moves while playing (10-90 % range, dB),
    and how noise-like 2-5 kHz is in 46 ms frames (spectral flatness)."""
    hop = round(0.01 * RATE)
    ranges = []
    for centre in OCTAVES:
        sos = butter(4, [centre / 2 ** 0.5, centre * 2 ** 0.5], "band", fs=RATE, output="sos")
        x = sosfiltfilt(sos, channel)
        n = len(x) // hop
        level = db(np.mean(x[:n * hop].reshape(n, hop) ** 2, axis=1))
        level = level[level > level.max() - 35]
        ranges.append(np.subtract(*np.percentile(level, [90, 10])))
    freqs, _, frames = stft(channel, RATE, nperseg=2048)
    power = np.abs(frames) ** 2
    power = power[:, power.sum(0) > power.sum(0).max() * 1e-3]
    band = power[(freqs >= 2000) & (freqs < 5000)] + 1e-20
    flatness = np.mean(np.exp(np.mean(np.log(band), 0)) / np.mean(band, 0))
    return np.array(ranges), flatness


def report_movement(name, channels):
    # Each reference channel is its own performance, so measure them apart.
    results = [movement(c) for c in channels]
    ranges = np.mean([r for r, _ in results], axis=0)
    print(name, "octave level range (dB)", np.round(ranges, 1),
          "2-5 kHz flatness", round(float(np.mean([f for _, f in results])), 3))


def save(name, audio):
    assert np.isfinite(audio).all() and np.max(np.abs(audio)) < 1
    wavfile.write(OUT / name, RATE, np.rint(audio * 32767).astype("<i2"))


def main():
    ref = read(sys.argv[1], 2)
    mono = read(OUT / "Mono.wav", 1)
    double = read(OUT / "Double.wav", 2)
    assert np.array_equal(mono[:, 0], double[:, 0])
    target = played(ref, REF_STARTS)
    print("Band centres (Hz)", np.round(CENTRES))
    report("Reference", target, target)
    report("Mono", played(mono, DI_STARTS), target)
    report("Double", played(double, DI_STARTS), target)
    print("Octaves (Hz)", OCTAVES)
    report_movement("Reference", target.T)
    report_movement("Mono", played(mono, DI_STARTS).T)

    # Reference A, render A, reference B, render B. Preserve actual gain.
    ab = []
    for r, d in zip(REF_STARTS, DI_STARTS):
        ab.extend([excerpt(ref, r - 0.12, 2.4), excerpt(double, d - 0.12, 2.4)])
    save("Reference-then-Double.wav", np.concatenate(ab))

    # Two different passes, panned hard left/right. Align the pick at the
    # first chord, then move the second pass 40 ms at the muted change.
    # A 12 ms crossfade keeps the join clean. No pitch or time stretching.
    left = excerpt(mono, 1.04, 2.65)
    early = excerpt(mono, 5.09, 2.65)
    late = excerpt(mono, 5.05, 2.65)
    fade = np.clip((np.arange(len(left)) / RATE - 0.906) / 0.012, 0, 1)[:, None]
    pair = np.hstack([left, early * (1 - fade) + late * fade])
    save("Two-performances.wav", pair)
    print("Real pair correlation", round(np.corrcoef(pair.T)[0, 1], 3))


if __name__ == "__main__":
    main()
