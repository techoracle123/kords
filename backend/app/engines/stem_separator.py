from __future__ import annotations

import importlib.util
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import librosa
import numpy as np
import scipy.ndimage
import soundfile as sf

from ..config import settings


@dataclass
class StemSeparationResult:
    # keys: vocals, drums, bass, other. Memory-backed arrays for the neural engines,
    # or lazily file-backed BlockAudio views for the streaming DSP engine.
    stems: dict[str, np.ndarray | "BlockAudio"]  # noqa: F821
    stem_paths: dict[str, Path]
    engine_name: str
    engine_tier: Literal["neural_gpu_or_cpu", "dsp_cpu_lightweight"]
    note: str


def has_demucs_ready() -> bool:
    if importlib.util.find_spec("demucs") is None:
        return False
    # Check if torch hub cache already has htdemucs weights or user explicitly forced demucs
    torch_cache = Path.home() / ".cache" / "torch" / "hub" / "checkpoints"
    if settings.stem_backend == "demucs":
        return True
    return torch_cache.exists() and any(torch_cache.glob("*955717e8*"))


def has_bs_roformer_ready() -> bool:
    if shutil.which("audio-separator") is None and importlib.util.find_spec("audio_separator") is None:
        return False
    model_cache = Path("/models") if Path("/models").exists() else (Path.home() / ".cache" / "audio-separator")
    if settings.stem_backend == "bs_roformer":
        return True
    return model_cache.exists() and any(model_cache.glob("*roformer*"))


def get_available_stem_providers() -> tuple[str, list[str]]:
    providers: list[str] = []
    if has_bs_roformer_ready():
        providers.append("bs_roformer (BS-RoFormer + HTDemucs Neural 4-Stem)")
    if has_demucs_ready():
        providers.append("demucs (Meta HTDemucs Neural 4-Stem)")
    providers.append("dsp_repet_hpss (SciPy/Librosa STFT Wiener HPSS + REPET-SIM 4-Stem)")

    pref = settings.stem_backend.lower()
    if pref == "bs_roformer" and has_bs_roformer_ready():
        active = providers[0]
    elif pref == "demucs" and has_demucs_ready():
        active = "demucs (Meta HTDemucs Neural 4-Stem)"
    elif pref == "auto":
        active = providers[0]
    else:
        active = "dsp_repet_hpss (SciPy/Librosa STFT Wiener HPSS + REPET-SIM 4-Stem)"
    return active, providers


def _separate_with_demucs(
    input_wav: Path,
    stems_dir: Path,
    target_samples: int,
    sr: int,
) -> dict[str, np.ndarray]:
    tmp_out = stems_dir / "_demucs_out"
    cmd = [
        "python3",
        "-m",
        "demucs.separate",
        "-n",
        "htdemucs",
        "-o",
        str(tmp_out),
        str(input_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    if proc.returncode != 0:
        raise RuntimeError(f"Demucs failed: {proc.stderr[-400:]}")

    track_folder = tmp_out / "htdemucs" / input_wav.stem
    loaded: dict[str, np.ndarray] = {}
    for name in ("vocals", "drums", "bass", "other"):
        wav_file = track_folder / f"{name}.wav"
        data, file_sr = sf.read(str(wav_file), dtype="float32", always_2d=True)
        stereo = data[:, :2].T if data.shape[1] >= 2 else np.vstack([data[:, 0], data[:, 0]])
        if file_sr != sr:
            stereo = librosa.resample(stereo, orig_sr=file_sr, target_sr=sr)
        if stereo.shape[1] < target_samples:
            stereo = np.pad(stereo, ((0, 0), (0, target_samples - stereo.shape[1])))
        else:
            stereo = stereo[:, :target_samples]
        loaded[name] = stereo.astype(np.float32)
    shutil.rmtree(tmp_out, ignore_errors=True)
    return loaded


def _separate_with_dsp_repet_hpss(audio: np.ndarray, sr: int) -> dict[str, np.ndarray]:
    """Phase-coherent 4-stem separator on CPU (Vocals, Drums, Bass, Other).

    Algorithm:
    1. Full-bandwidth stereo STFT (n_fft=4096, hop=1024).
    2. Median-filter Harmonic-Percussive Source Separation (HPSS) with high-frequency
       and sub-kick transient weighting -> Percussive Wiener mask `M_drums`.
    3. Smooth 6th-order Linkwitz-style harmonic sub-band crossover (~205 Hz) -> `M_bass`.
    4. REPET-SIM non-local cosine-similarity repeating-background model (`nn_filter`)
       combined with stereo Mid/Side center-pan coherence in the vocal formant band
       (165 Hz – 8.2 kHz) -> `M_vocals` vs repeating/wide accompaniment `M_other`.
    5. Exact partition of unity: M_drums + M_bass + M_vocals + M_other == 1.0,
       ensuring artifact-free phase reconstruction and exact mix summation.
    """
    n_samples = audio.shape[1]
    n_fft = 4096
    hop = 1024

    stft_l = librosa.stft(audio[0], n_fft=n_fft, hop_length=hop, window="hann")
    stft_r = librosa.stft(audio[1], n_fft=n_fft, hop_length=hop, window="hann")

    mid_c = 0.5 * (stft_l + stft_r)
    side_c = 0.5 * (stft_l - stft_r)
    mag_total = np.sqrt(0.5 * (np.abs(stft_l) ** 2 + np.abs(stft_r) ** 2)) + 1e-10

    n_bins, n_frames = mag_total.shape
    freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)[:, np.newaxis]

    # 1. Harmonic vs Percussive separation via anisotropic median filtering
    k_time = max(5, min(25, (n_frames // 6) | 1))
    k_freq = 21
    harm_est = scipy.ndimage.median_filter(mag_total, size=(1, k_time))
    perc_est = scipy.ndimage.median_filter(mag_total, size=(k_freq, 1))

    # Give crisp hi-hats (>5.5 kHz) and sharp drum transients slight percussive priority
    perc_boost = 1.0 + 0.35 * (1.0 / (1.0 + np.exp(-(freqs - 5500.0) / 900.0)))
    p_pow = (perc_est * perc_boost) ** 2.2
    h_pow = harm_est ** 2.2
    m_drums = p_pow / (p_pow + h_pow + 1e-12)
    m_harm = 1.0 - m_drums

    # 2. Bass mask on the harmonic component (fundamentals + low warmth <= 215 Hz)
    g_bass = 1.0 / (1.0 + (freqs / 215.0) ** 6.0)
    m_bass = m_harm * g_bass
    m_upper_harm = m_harm * (1.0 - g_bass)

    # 3. Vocals vs Other accompaniment on upper harmonic component
    # Vocal frequency envelope: smooth highpass at 155 Hz, smooth rolloff above 8.5 kHz
    hp_vox = 1.0 / (1.0 + (155.0 / np.maximum(freqs, 1.0)) ** 5.0)
    lp_vox = 1.0 / (1.0 + (freqs / 8500.0) ** 4.0)
    g_vox_band = hp_vox * lp_vox

    # Cue A: Stereo center-panning coherence (if genuine stereo mix)
    stereo_diff_energy = float(np.mean(np.abs(side_c) ** 2))
    mid_energy = float(np.mean(np.abs(mid_c) ** 2)) + 1e-12
    is_true_stereo = (stereo_diff_energy / mid_energy) > 0.015
    if is_true_stereo:
        c_pan = (np.abs(mid_c) ** 2) / (np.abs(mid_c) ** 2 + 2.1 * (np.abs(side_c) ** 2) + 1e-12)
    else:
        c_pan = np.ones_like(mag_total, dtype=np.float32)

    # Cue B: REPET-SIM non-repeating foreground vocal mask on vocal band (150–4800 Hz)
    vox_bin_lo = int(np.searchsorted(freqs[:, 0], 150.0))
    vox_bin_hi = int(np.searchsorted(freqs[:, 0], 4800.0))
    harm_mid_band = (np.abs(mid_c[vox_bin_lo:vox_bin_hi, :]) * m_upper_harm[vox_bin_lo:vox_bin_hi, :]).astype(
        np.float32
    )

    if n_frames >= 16:
        # Subsample frames if long track so k-NN stays O(<=1800^2) and fast (<1.5s on CPU)
        stride = max(1, int(np.ceil(n_frames / 1600)))
        sub_band = harm_mid_band[:, ::stride]
        sub_frames = sub_band.shape[1]
        min_gap = max(2, min(sub_frames // 4, int(round(1.5 * sr / (hop * stride)))))
        if sub_frames > min_gap + 4:
            rep_bg = librosa.decompose.nn_filter(
                sub_band,
                aggregate=np.median,
                metric="cosine",
                width=min_gap,
            )
            fg_sub = np.clip((sub_band ** 2 - 0.82 * (rep_bg ** 2)) / (sub_band ** 2 + 1e-10), 0.0, 1.0)
            fg_sub = scipy.ndimage.median_filter(fg_sub, size=(3, 3))
            if stride > 1:
                x_sub = np.arange(sub_frames) * stride
                x_full = np.arange(n_frames)
                fg_band = np.vstack([np.interp(x_full, x_sub, row) for row in fg_sub])
            else:
                fg_band = fg_sub
        else:
            fg_band = np.full_like(harm_mid_band, 0.5)
    else:
        fg_band = np.full_like(harm_mid_band, 0.5)

    c_fg = np.zeros_like(mag_total, dtype=np.float32)
    c_fg[vox_bin_lo:vox_bin_hi, :] = fg_band
    # Extend gentle harmonic overtone mask into 4.8–8.5 kHz vocal brilliance region
    if vox_bin_hi < n_bins:
        top_contour = np.mean(fg_band[-16:, :], axis=0, keepdims=True)
        c_fg[vox_bin_hi:, :] = 0.75 * top_contour

    if is_true_stereo:
        vox_rel = np.clip(g_vox_band * (0.55 * c_fg + 0.45 * c_pan) * (0.45 + 0.55 * c_pan), 0.0, 1.0)
    else:
        vox_rel = np.clip(g_vox_band * c_fg, 0.0, 1.0)

    m_vocals = m_upper_harm * vox_rel
    m_other = np.maximum(0.0, 1.0 - (m_drums + m_bass + m_vocals))

    masks = {
        "vocals": m_vocals.astype(np.float32),
        "drums": m_drums.astype(np.float32),
        "bass": m_bass.astype(np.float32),
        "other": m_other.astype(np.float32),
    }

    stems: dict[str, np.ndarray] = {}
    for name, mask in masks.items():
        ch_l = librosa.istft(stft_l * mask, hop_length=hop, window="hann", length=n_samples)
        ch_r = librosa.istft(stft_r * mask, hop_length=hop, window="hann", length=n_samples)
        stems[name] = np.vstack([ch_l, ch_r]).astype(np.float32)

    return stems


def _run_separation_worker(input_wav: Path, stems_dir: Path, sr: int) -> dict[str, Path]:
    """Separate in a short-lived subprocess; falls back to in-process on failure."""
    import json
    import logging

    from .isolated import run_worker

    try:
        proc = run_worker(
            "app.engines.separate_worker",
            str(input_wav),
            str(stems_dir),
            str(sr),
        )
        if proc.returncode == 0:
            payload = json.loads(proc.stdout.strip().splitlines()[-1])
            resolved = {name: Path(path) for name, path in payload.items()}
            if all(p.exists() for p in resolved.values()):
                return resolved
        logging.getLogger(__name__).warning(
            "Isolated separator failed (rc=%s): %s", proc.returncode, (proc.stderr or "")[-800:]
        )
    except Exception as exc:  # noqa: BLE001 - any worker problem falls back in-process
        logging.getLogger(__name__).warning("Isolated separator crashed: %s", exc)

    return separate_streaming_to_wavs(input_wav, stems_dir, sr)


def separate_stems(
    input_wav: Path,
    audio: np.ndarray | None,
    sr: int,
    stems_dir: Path,
) -> StemSeparationResult:
    """Run 4-stem separation using the best available open-source engine.

    The CPU DSP engine streams the file block-by-block to disk, so ``audio`` may be
    ``None`` and peak RAM stays flat for long tracks.
    """
    from .streaming_separator import separate_streaming_to_wavs
    from .media_decoder import BlockAudio

    target_samples = audio.shape[1] if audio is not None else sf.info(str(input_wav)).frames
    pref = settings.stem_backend.lower()

    stems: dict[str, np.ndarray] | None = None
    engine_name = "SciPy/Librosa STFT Wiener (HPSS + REPET-SIM + Bass Crossover)"
    engine_tier: Literal["neural_gpu_or_cpu", "dsp_cpu_lightweight"] = "dsp_cpu_lightweight"
    note = (
        "Separated locally on CPU using phase-coherent STFT Wiener masking (HPSS + REPET-SIM + stereo Mid/Side). "
        "For studio neural isolation on self-hosted GPU/high-RAM servers, enable Demucs (htdemucs) or BS-RoFormer."
    )

    if pref in ("auto", "demucs") and audio is not None and has_demucs_ready():
        try:
            stems = _separate_with_demucs(input_wav, stems_dir, target_samples, sr)
            engine_name = "Meta Demucs v4 (htdemucs)"
            engine_tier = "neural_gpu_or_cpu"
            note = "Separated with open-source Meta HTDemucs neural 4-stem model."
        except Exception as exc:
            note = f"Demucs unavailable ({exc}); fell back cleanly to CPU STFT Wiener separator."

    if stems is None:
        # Streaming path in an isolated child process: identical maths, and all of the
        # FFT buffers are handed back to the OS when the worker exits, so a long song
        # can never inflate the long-lived API server.
        stem_paths = _run_separation_worker(input_wav, stems_dir, sr)
        stems = {name: BlockAudio(path) for name, path in stem_paths.items()}
        return StemSeparationResult(
            stems=stems,
            stem_paths=stem_paths,
            engine_name=engine_name,
            engine_tier=engine_tier,
            note=note,
        )

    stem_paths = {}
    for name, stem_audio in stems.items():
        out_path = stems_dir / f"{name}.wav"
        sf.write(str(out_path), np.clip(stem_audio.T, -1.0, 1.0), sr, subtype="PCM_16")
        stem_paths[name] = out_path

    return StemSeparationResult(
        stems=stems,
        stem_paths=stem_paths,
        engine_name=engine_name,
        engine_tier=engine_tier,
        note=note,
    )
