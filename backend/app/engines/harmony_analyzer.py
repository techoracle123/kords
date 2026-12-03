from __future__ import annotations

import librosa
import numpy as np

from ..models import ChordSegment, KeyAnalysis, TempoAnalysis

SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Keys that conventionally spell accidentals with flats
FLAT_MAJOR_PCS = {5, 10, 3, 8, 1, 6}  # F, Bb, Eb, Ab, Db, Gb
FLAT_MINOR_PCS = {2, 7, 0, 5, 10, 3}  # Dm, Gm, Cm, Fm, Bbm, Ebm

CAMELOT_MAJOR = {
    0: "8B", 7: "9B", 2: "10B", 9: "11B", 4: "12B", 11: "1B",
    6: "2B", 1: "3B", 8: "4B", 3: "5B", 10: "6B", 5: "7B",
}
CAMELOT_MINOR = {
    9: "8A", 4: "9A", 11: "10A", 6: "11A", 1: "12A", 8: "1A",
    3: "2A", 10: "3A", 5: "4A", 0: "5A", 7: "6A", 2: "7A",
}

# Krumhansl-Kessler + Temperley blended key profiles
MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=np.float64,
)
MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=np.float64,
)

# Chord quality definitions: (suffix, simple_suffix, semitone_offsets, weights, interval_labels, complexity_penalty)
CHORD_QUALITIES: list[tuple[str, str, list[int], list[float], list[str], float]] = [
    ("", "", [0, 4, 7], [1.0, 0.9, 0.85], ["1", "3", "5"], 0.0),
    ("m", "m", [0, 3, 7], [1.0, 0.92, 0.85], ["1", "b3", "5"], 0.0),
    ("7", "", [0, 4, 7, 10], [1.0, 0.88, 0.8, 0.86], ["1", "3", "5", "b7"], 0.038),
    ("maj7", "", [0, 4, 7, 11], [1.0, 0.88, 0.8, 0.86], ["1", "3", "5", "7"], 0.042),
    ("m7", "m", [0, 3, 7, 10], [1.0, 0.9, 0.8, 0.85], ["1", "b3", "5", "b7"], 0.036),
    ("dim", "dim", [0, 3, 6], [1.0, 0.9, 0.9], ["1", "b3", "b5"], 0.05),
    ("m7b5", "dim", [0, 3, 6, 10], [1.0, 0.88, 0.88, 0.82], ["1", "b3", "b5", "b7"], 0.06),
    ("aug", "aug", [0, 4, 8], [1.0, 0.9, 0.9], ["1", "3", "#5"], 0.065),
    ("sus4", "sus4", [0, 5, 7], [1.0, 0.92, 0.85], ["1", "4", "5"], 0.048),
    ("sus2", "sus2", [0, 2, 7], [1.0, 0.92, 0.85], ["1", "2", "5"], 0.052),
]


def _use_flats(key_pc: int, scale: str) -> bool:
    return key_pc in (FLAT_MAJOR_PCS if scale == "major" else FLAT_MINOR_PCS)


def _pc_name(pc: int, use_flats: bool) -> str:
    return FLAT_NAMES[pc % 12] if use_flats else SHARP_NAMES[pc % 12]


def _corr(a: np.ndarray, b: np.ndarray) -> float:
    a0 = a - np.mean(a)
    b0 = b - np.mean(b)
    denom = float(np.linalg.norm(a0) * np.linalg.norm(b0))
    if denom < 1e-12:
        return 0.0
    return float(np.dot(a0, b0) / denom)


def detect_key(chroma: np.ndarray, tuning_bins: float = 0.0) -> tuple[KeyAnalysis, int, bool]:
    """Estimate musical key from harmonic CQT chroma."""
    mean_chroma = np.mean(chroma, axis=1).astype(np.float64)
    if float(np.sum(mean_chroma)) < 1e-9:
        mean_chroma = np.ones(12, dtype=np.float64)

    scores: list[tuple[float, int, str]] = []
    for pc in range(12):
        maj_score = _corr(mean_chroma, np.roll(MAJOR_PROFILE, pc))
        min_score = _corr(mean_chroma, np.roll(MINOR_PROFILE, pc))
        scores.append((maj_score, pc, "major"))
        scores.append((min_score, pc, "minor"))

    scores.sort(key=lambda item: item[0], reverse=True)
    best_score, best_pc, best_scale = scores[0]
    second_score = scores[1][0] if len(scores) > 1 else 0.0

    use_flats = _use_flats(best_pc, best_scale)
    root_name = _pc_name(best_pc, use_flats)
    key_name = f"{root_name} {best_scale}"

    if best_scale == "major":
        rel_pc = (best_pc + 9) % 12
        rel_name = f"{_pc_name(rel_pc, use_flats)} minor"
        camelot = CAMELOT_MAJOR[best_pc]
    else:
        rel_pc = (best_pc + 3) % 12
        rel_name = f"{_pc_name(rel_pc, use_flats)} major"
        camelot = CAMELOT_MINOR[best_pc]

    margin = max(0.0, best_score - second_score)
    confidence = round(float(np.clip(0.52 + 0.42 * best_score + 0.65 * margin, 0.35, 0.99)), 3)

    return (
        KeyAnalysis(
            root=root_name,
            scale=best_scale,  # type: ignore[arg-type]
            name=key_name,
            relative_key=rel_name,
            camelot=camelot,
            confidence=confidence,
            tuning_cents=round(float(tuning_bins * 100.0), 1),
        ),
        best_pc,
        use_flats,
    )


def detect_tempo_and_beats(
    full_mono_22k: np.ndarray,
    drums_mono_22k: np.ndarray | None,
    sr: int,
    duration: float,
) -> TempoAnalysis:
    """Detect BPM, beat timestamps, time signature, and downbeats."""
    onset_src = 0.65 * drums_mono_22k + 0.35 * full_mono_22k if drums_mono_22k is not None else full_mono_22k
    onset_env = librosa.onset.onset_strength(y=onset_src, sr=sr, hop_length=512)

    tempo_arr, beat_frames = librosa.beat.beat_track(
        onset_envelope=onset_env,
        sr=sr,
        hop_length=512,
        start_bpm=112.0,
        tightness=100,
    )
    raw_bpm = float(np.atleast_1d(tempo_arr)[0]) if np.size(tempo_arr) > 0 else 110.0
    if not np.isfinite(raw_bpm) or raw_bpm <= 0:
        raw_bpm = 110.0

    while raw_bpm < 66.0:
        raw_bpm *= 2.0
    while raw_bpm > 182.0:
        raw_bpm /= 2.0

    beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=512).tolist()

    # Fallback regular beat grid for ambient/rubato/short solo passages
    if len(beats) < 4:
        step = 60.0 / raw_bpm
        beats = list(np.arange(0.0, max(duration - 0.05, step), step))

    # Estimate 3/4 vs 4/4 meter via beat-strength periodicity
    beats_per_bar = 4
    if len(beat_frames) >= 12:
        b_strengths = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)]
        b_norm = b_strengths - np.mean(b_strengths)
        ac3 = float(np.mean(b_norm[:-3] * b_norm[3:])) if len(b_norm) > 6 else 0.0
        ac4 = float(np.mean(b_norm[:-4] * b_norm[4:])) if len(b_norm) > 8 else 0.0
        if ac3 > ac4 * 1.18 and ac3 > 0:
            beats_per_bar = 3

    # Choose downbeat phase with strongest average accent
    best_phase = 0
    if len(beat_frames) >= beats_per_bar:
        b_strengths = onset_env[np.clip(beat_frames, 0, len(onset_env) - 1)]
        phase_means = [float(np.mean(b_strengths[p::beats_per_bar])) for p in range(beats_per_bar)]
        best_phase = int(np.argmax(phase_means))

    downbeats = [round(float(b), 3) for b in beats[best_phase::beats_per_bar]]
    clean_beats = [round(float(b), 3) for b in beats]
    conf = round(float(np.clip(0.55 + 0.35 * min(1.0, len(beat_frames) / max(8.0, duration * 1.4)), 0.45, 0.96)), 3)

    return TempoAnalysis(
        bpm=round(raw_bpm, 1),
        time_signature=f"{beats_per_bar}/4",
        beats=clean_beats,
        downbeats=downbeats,
        confidence=conf,
    )


def _roman_and_function(
    chord_root_pc: int,
    quality: str,
    key_pc: int,
    key_scale: str,
) -> tuple[str, str]:
    rel = (chord_root_pc - key_pc) % 12
    is_minor_like = quality in ("m", "m7", "dim", "m7b5")
    is_dim_like = quality in ("dim", "m7b5")

    if key_scale == "major":
        deg_map = {
            0: "I", 1: "bII", 2: "II", 3: "bIII", 4: "III", 5: "IV",
            6: "#IV", 7: "V", 8: "bVI", 9: "VI", 10: "bVII", 11: "VII",
        }
        base = deg_map[rel]
        if is_minor_like:
            base = base.lower()
        if is_dim_like:
            base += "°"
        elif quality in ("7", "maj7", "m7"):
            base += "7" if quality != "maj7" else "maj7"

        if rel in (0, 9, 4):
            func = "tonic"
        elif rel in (2, 5):
            func = "subdominant"
        elif rel in (7, 11):
            func = "dominant"
        elif quality == "7":
            func = "secondary"
        else:
            func = "other"
    else:
        deg_map = {
            0: "I", 1: "bII", 2: "II", 3: "III", 4: "#III", 5: "IV",
            6: "#IV", 7: "V", 8: "VI", 9: "#VI", 10: "VII", 11: "#VII",
        }
        base = deg_map[rel]
        if is_minor_like:
            base = base.lower()
        if is_dim_like:
            base += "°"
        elif quality in ("7", "maj7", "m7"):
            base += "7" if quality != "maj7" else "maj7"

        if rel in (0, 3, 8):
            func = "tonic"
        elif rel in (2, 5):
            func = "subdominant"
        elif rel in (7, 10, 11):
            func = "dominant"
        elif quality == "7":
            func = "secondary"
        else:
            func = "other"

    return base, func


def _build_voicing(
    root_pc: int,
    bass_pc: int,
    semitones: list[int],
    use_flats: bool,
) -> tuple[list[int], list[str]]:
    """Build playable piano voicing: bass in octave 2/3 + closed/open chord around C4."""
    bass_midi = 36 + bass_pc  # C2..B2
    if bass_midi < 40:
        bass_midi += 12  # E2..D#3 for rich low-piano clarity

    upper_midis: list[int] = []
    base_root_midi = 60 + root_pc  # C4..B4
    if base_root_midi > 67:
        base_root_midi -= 12  # Keep voicings centered around F3..B4

    for offset in semitones:
        note = base_root_midi + offset
        while note <= bass_midi + 2:
            note += 12
        upper_midis.append(note)

    all_midis = sorted({bass_midi, *upper_midis})
    names = [f"{_pc_name(m % 12, use_flats)}{(m // 12) - 1}" for m in all_midis]
    return all_midis, names


def analyze_harmony(
    full_audio_stereo,
    stems: dict,
    sr: int,
    stem_paths: dict | None = None,
) -> tuple[KeyAnalysis, TempoAnalysis, list[ChordSegment]]:
    """Analyze musical key, BPM/beat grid, and beat-synchronized chord progression.

    Works with in-memory arrays or file-backed streaming stems. When ``stem_paths`` is
    supplied the 22.05 kHz analysis signals are built blockwise from disk, so no
    full-rate buffers are allocated for long uploads.
    """
    duration = float(full_audio_stereo.shape[1]) / float(sr)
    analysis_sr = 22050

    if stem_paths:
        from .streaming_separator import stream_mono_22k

        resampled = stream_mono_22k(stem_paths, sr, analysis_sr)
        bass_22k = resampled["bass"]
        drums_22k = resampled["drums"]
        # Harmonic content = vocals + bass + accompaniment (drums excluded elsewhere too).
        n = max(len(resampled[k]) for k in ("vocals", "bass", "other"))
        harm_22k = np.zeros(n, dtype=np.float32)
        for k in ("vocals", "bass", "other"):
            v = resampled[k]
            harm_22k[: len(v)] += v
        if hasattr(full_audio_stereo, "mono"):
            full_mono = full_audio_stereo.mono()
            full_22k = librosa.resample(full_mono, orig_sr=sr, target_sr=analysis_sr)
        else:
            full_22k = librosa.resample(
                np.mean(full_audio_stereo, axis=0), orig_sr=sr, target_sr=analysis_sr
            )
    else:
        # Combine harmonic stems (exclude percussive drums so chords & key stay rock-clean)
        harm_stereo = stems["vocals"] + stems["bass"] + stems["other"]
        harm_mono = np.mean(harm_stereo, axis=0)
        full_mono = np.mean(full_audio_stereo, axis=0)
        drums_mono = np.mean(stems["drums"], axis=0)

        harm_22k = librosa.resample(harm_mono, orig_sr=sr, target_sr=analysis_sr)
        full_22k = librosa.resample(full_mono, orig_sr=sr, target_sr=analysis_sr)
        drums_22k = librosa.resample(drums_mono, orig_sr=sr, target_sr=analysis_sr)
        bass_22k = librosa.resample(np.mean(stems["bass"], axis=0), orig_sr=sr, target_sr=analysis_sr)

    # 1. Tempo & Beat Grid
    tempo = detect_tempo_and_beats(full_22k, drums_22k, analysis_sr, duration)

    # 2. Tuning + Full & Bass CQT Chromagrams
    try:
        tuning = float(librosa.estimate_tuning(y=harm_22k, sr=analysis_sr))
    except Exception:
        tuning = 0.0

    hop = 512
    chroma_full = librosa.feature.chroma_cqt(
        y=harm_22k,
        sr=analysis_sr,
        hop_length=hop,
        fmin=float(librosa.note_to_hz("C2")),
        n_octaves=5,
        tuning=tuning,
    )
    chroma_bass = librosa.feature.chroma_cqt(
        y=bass_22k + 0.25 * harm_22k,
        sr=analysis_sr,
        hop_length=hop,
        fmin=float(librosa.note_to_hz("C1")),
        n_octaves=2,
        tuning=tuning,
    )

    # 3. Key Detection
    key_info, key_pc, use_flats = detect_key(chroma_full, tuning)

    # 4. Build analysis windows aligned to beats (group 2 beats when BPM > 105 for cleaner harmonic rhythm)
    beat_times = tempo.beats
    stride_beats = 2 if tempo.bpm >= 104.0 and len(beat_times) >= 8 else 1
    grid_times = [0.0] + [t for t in beat_times[::stride_beats] if 0.12 < t < duration - 0.12] + [duration]
    grid_frames = np.unique(
        np.clip(
            librosa.time_to_frames(grid_times, sr=analysis_sr, hop_length=hop),
            0,
            chroma_full.shape[1],
        )
    )
    if len(grid_frames) < 2:
        grid_frames = np.array([0, chroma_full.shape[1]])

    n_windows = len(grid_frames) - 1

    # Diatonic pitch classes in detected key for gentle harmonic tie-breaking
    diatonic_offsets = [0, 2, 4, 5, 7, 9, 11] if key_info.scale == "major" else [0, 2, 3, 5, 7, 8, 10]
    diatonic_pcs = {(key_pc + o) % 12 for o in diatonic_offsets}

    # Build 120 normalized chord templates
    templates: list[np.ndarray] = []
    meta_states: list[tuple[int, str, str, list[int], list[str], float]] = []
    for root_pc in range(12):
        for suffix, simple_suffix, offsets, weights, intervals, penalty in CHORD_QUALITIES:
            vec = np.zeros(12, dtype=np.float64)
            chord_pcs = [(root_pc + o) % 12 for o in offsets]
            for pc_val, w in zip(chord_pcs, weights):
                vec[pc_val] = w
            vec /= np.linalg.norm(vec) + 1e-12
            # Gentle diatonic bonus when all chord tones belong to the song's key
            diatonic_bonus = 0.022 if all(p in diatonic_pcs for p in chord_pcs) else 0.0
            templates.append(vec)
            meta_states.append((root_pc, suffix, simple_suffix, offsets, intervals, penalty - diatonic_bonus))

    template_mat = np.vstack(templates)  # (120, 12)
    n_states = template_mat.shape[0]

    obs_scores = np.zeros((n_windows, n_states), dtype=np.float64)
    win_bass_pcs: list[int] = []
    win_bass_ratio: list[float] = []
    win_rms: list[float] = []

    penalties = np.array([m[5] for m in meta_states], dtype=np.float64)

    for w_idx in range(n_windows):
        f0, f1 = int(grid_frames[w_idx]), max(int(grid_frames[w_idx]) + 1, int(grid_frames[w_idx + 1]))
        c_slice = np.median(chroma_full[:, f0:f1], axis=1)
        b_slice = np.median(chroma_bass[:, f0:f1], axis=1)

        c_energy = float(np.linalg.norm(c_slice))
        win_rms.append(c_energy)
        c_norm = c_slice / (c_energy + 1e-12)
        b_norm = b_slice / (float(np.linalg.norm(b_slice)) + 1e-12)

        # Blend 82% harmonic chroma + 18% root/bass reinforcement
        sim = template_mat @ c_norm
        root_indices = [m[0] for m in meta_states]
        bass_root_boost = 0.065 * b_norm[root_indices]
        obs_scores[w_idx, :] = sim + bass_root_boost - penalties

        top_bass = int(np.argmax(b_norm))
        sorted_b = np.sort(b_norm)
        ratio = float(sorted_b[-1] / (sorted_b[-2] + 1e-6)) if len(sorted_b) > 1 else 1.0
        win_bass_pcs.append(top_bass)
        win_bass_ratio.append(ratio)

    # 5. Viterbi smoothing across windows so chords don't jitter on passing notes
    stay_bonus = 0.11
    dp = np.zeros((n_windows, n_states), dtype=np.float64)
    backptr = np.zeros((n_windows, n_states), dtype=np.int32)
    dp[0, :] = obs_scores[0, :]

    for t in range(1, n_windows):
        prev = dp[t - 1, :]
        best_other_idx = int(np.argmax(prev))
        best_other_val = prev[best_other_idx]
        for s in range(n_states):
            stay_val = prev[s] + stay_bonus
            if stay_val >= best_other_val:
                dp[t, s] = stay_val + obs_scores[t, s]
                backptr[t, s] = s
            else:
                dp[t, s] = best_other_val + obs_scores[t, s]
                backptr[t, s] = best_other_idx

    path = [0] * n_windows
    path[-1] = int(np.argmax(dp[-1, :]))
    for t in range(n_windows - 1, 0, -1):
        path[t - 1] = int(backptr[t, path[t]])

    # 6. Convert window states into merged ChordSegments with slash-bass detection
    raw_segments: list[dict] = []
    frame_times = librosa.frames_to_time(grid_frames, sr=analysis_sr, hop_length=hop)
    frame_times[0] = 0.0
    frame_times[-1] = duration

    for w_idx, state_idx in enumerate(path):
        t0 = float(frame_times[w_idx])
        t1 = float(frame_times[w_idx + 1])
        if t1 - t0 < 0.05:
            continue

        root_pc, suffix, simple_suffix, offsets, intervals, _ = meta_states[state_idx]
        chord_pcs = {(root_pc + o) % 12 for o in offsets}
        detected_bass_pc = win_bass_pcs[w_idx]
        bass_pc = (
            detected_bass_pc
            if (detected_bass_pc in chord_pcs and detected_bass_pc != root_pc and win_bass_ratio[w_idx] > 1.38)
            else root_pc
        )

        conf = float(np.clip((obs_scores[w_idx, state_idx] - 0.35) / 0.62, 0.25, 0.99))
        if raw_segments and raw_segments[-1]["state_idx"] == state_idx and raw_segments[-1]["bass_pc"] == bass_pc:
            prev_seg = raw_segments[-1]
            prev_dur = prev_seg["end"] - prev_seg["start"]
            new_dur = t1 - prev_seg["start"]
            prev_seg["confidence"] = (prev_seg["confidence"] * prev_dur + conf * (t1 - t0)) / max(new_dur, 1e-6)
            prev_seg["end"] = t1
        else:
            raw_segments.append(
                {
                    "state_idx": state_idx,
                    "start": t0,
                    "end": t1,
                    "root_pc": root_pc,
                    "bass_pc": bass_pc,
                    "suffix": suffix,
                    "simple_suffix": simple_suffix,
                    "offsets": offsets,
                    "intervals": intervals,
                    "confidence": conf,
                }
            )

    chords: list[ChordSegment] = []
    for idx, seg in enumerate(raw_segments):
        root_name = _pc_name(seg["root_pc"], use_flats)
        bass_name = _pc_name(seg["bass_pc"], use_flats)
        symbol = f"{root_name}{seg['suffix']}"
        simple_symbol = f"{root_name}{seg['simple_suffix']}"
        if seg["bass_pc"] != seg["root_pc"]:
            symbol = f"{symbol}/{bass_name}"

        roman, func = _roman_and_function(seg["root_pc"], seg["suffix"], key_pc, key_info.scale)
        midi_notes, note_names = _build_voicing(seg["root_pc"], seg["bass_pc"], seg["offsets"], use_flats)

        chords.append(
            ChordSegment(
                index=idx,
                start=round(seg["start"], 3),
                end=round(seg["end"], 3),
                symbol=symbol,
                simple_symbol=simple_symbol,
                root=root_name,
                quality=seg["suffix"] or "maj",
                bass=bass_name,
                roman=roman,
                function=func,  # type: ignore[arg-type]
                midi_notes=midi_notes,
                note_names=note_names,
                intervals=seg["intervals"],
                confidence=round(float(seg["confidence"]), 3),
            )
        )

    return key_info, tempo, chords
