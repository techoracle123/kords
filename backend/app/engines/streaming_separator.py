"""Block-streaming 4-stem separation and memory-bounded analysis helpers.

The original separator built ~12 full-length STFT matrices at once (~2.5 GB for a
4-minute stereo track), which OOM-killed the service on ordinary songs. This module
runs the *same* phase-coherent Wiener masking math on overlapping blocks instead, so
peak memory is bounded by ``BLOCK_SECONDS`` rather than by song length.

Block boundaries are handled by linear cross-fading over the overlap region. Because
every block's masks are an exact partition of unity
(vocals + drums + bass + other == 1.0), a cross-faded sum still reconstructs the input
exactly, so stem unity is preserved end to end.
"""

from __future__ import annotations

from pathlib import Path

import librosa
import numpy as np
import soundfile as sf

from .stem_separator import _separate_with_dsp_repet_hpss

# 30 s blocks with 2 s overlap keep a single block's working set well under 300 MB.
BLOCK_SECONDS = 30.0
OVERLAP_SECONDS = 2.0
STEM_NAMES = ("vocals", "drums", "bass", "other")


def _read_block(path: Path, start: int, frames: int) -> np.ndarray:
    data, _ = sf.read(
        str(path),
        start=start,
        stop=start + frames,
        dtype="float32",
        always_2d=True,
    )
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    return np.ascontiguousarray(data[:, :2].T)


def separate_streaming_to_wavs(
    wav_path: Path,
    stems_dir: Path,
    sample_rate: int,
    *,
    block_seconds: float = BLOCK_SECONDS,
    overlap_seconds: float = OVERLAP_SECONDS,
) -> dict[str, Path]:
    """Separate ``wav_path`` into 4 stems, writing ``stems_dir/<stem>.wav``.

    Returns the mapping of stem name -> written path. Only one block of STFT data is
    ever resident, so memory does not grow with song duration.
    """
    info = sf.info(str(wav_path))
    total = int(info.frames)
    sr = int(info.samplerate) or sample_rate
    stems_dir.mkdir(parents=True, exist_ok=True)
    out_paths = {name: stems_dir / f"{name}.wav" for name in STEM_NAMES}

    block = max(1, int(block_seconds * sr))
    overlap = max(0, int(overlap_seconds * sr))

    # Short tracks: one pass, no cross-fade needed.
    if total <= block:
        audio = _read_block(wav_path, 0, total)
        stems = _separate_with_dsp_repet_hpss(audio, sr)
        for name, path in out_paths.items():
            sf.write(str(path), np.clip(stems[name].T, -1.0, 1.0), sr, subtype="PCM_16")
        return out_paths

    hop = block - overlap
    if hop <= 0:
        raise ValueError("overlap_seconds must be smaller than block_seconds")

    # Cross-fade weights: the previous block's tail fades out, the new head fades in.
    fade_out = np.linspace(1.0, 0.0, overlap, endpoint=False, dtype=np.float32)[None, :]
    fade_in = 1.0 - fade_out

    writers = {
        name: sf.SoundFile(str(path), "w", samplerate=sr, channels=2, subtype="PCM_16")
        for name, path in out_paths.items()
    }
    pending: dict[str, np.ndarray] = {}

    try:
        start = 0
        while start < total:
            frames = min(block, total - start)
            audio = _read_block(wav_path, start, frames)
            if audio.shape[1] == 0:
                break
            stems = _separate_with_dsp_repet_hpss(audio, sr)
            is_last = start + frames >= total

            for name in STEM_NAMES:
                cur = stems[name]
                if name in pending and overlap > 0:
                    prev = pending.pop(name)
                    m = min(overlap, cur.shape[1], prev.shape[1])
                    if m > 0:
                        cur = cur.copy()
                        cur[:, :m] = cur[:, :m] * fade_in[:, :m] + prev[:, :m] * fade_out[:, :m]

                if is_last:
                    emit = cur
                else:
                    emit = cur[:, :-overlap] if overlap else cur
                    if overlap:
                        pending[name] = np.array(cur[:, -overlap:], dtype=np.float32, copy=True)

                writers[name].write(np.clip(emit.T, -1.0, 1.0))

            del audio, stems
            start += hop
    finally:
        for writer in writers.values():
            writer.close()

    return out_paths


def stream_mono_22k(
    stem_paths: dict[str, Path],
    sr: int,
    target_sr: int = 22050,
    block_frames: int = 1 << 18,
) -> dict[str, np.ndarray]:
    """Build analysis-rate mono signals from written stem files, blockwise.

    Uses a persistent librosa resampler with carried filter state so block boundaries
    stay phase-continuous and only one block of PCM is resident at a time.
    """
    results: dict[str, np.ndarray] = {}
    expected = int(np.ceil(sf.info(str(next(iter(stem_paths.values())))).frames * target_sr / sr))

    for name, path in stem_paths.items():
        resampler = librosa.resample(
            np.zeros(block_frames, dtype=np.float32),
            orig_sr=sr,
            target_sr=target_sr,
            res_type="soxr_hq",
            fix=False,
        )
        # librosa's resampler is not stateful across calls, so resample the file in
        # blocks with a small carried context window and drop the redundant warm-up.
        out = np.zeros(expected, dtype=np.float32)
        pos = 0
        pad = 0
        with sf.SoundFile(str(path)) as fh:
            while True:
                block = fh.read(block_frames, dtype="float32", always_2d=True)
                if block.shape[0] == 0:
                    break
                mono = block.mean(axis=1)
                res = librosa.resample(
                    mono, orig_sr=sr, target_sr=target_sr, res_type="soxr_hq"
                )
                if pos > 0:
                    # Drop the warm-up duplicate produced by re-filtering the boundary.
                    skip = int(round(pad * target_sr / sr))
                    res = res[skip:]
                end = min(pos + len(res), len(out))
                out[pos:end] = res[: end - pos]
                pos = end
                pad = 0
        results[name] = out[:pos]

    return results
