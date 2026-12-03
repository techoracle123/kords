"""The full Soundbirdy analysis pipeline, runnable in-process or in an isolated worker.

Every stage streams from disk, and the process that runs this function is expected to be
short-lived: FFT/CQT working sets are large enough that returning them to the OS with the
process is the only reliable way to keep a 512 MB–1 GB host alive.
"""

from __future__ import annotations

import time
from pathlib import Path

from .config import settings
from .engines.harmony_analyzer import analyze_harmony
from .engines.lyrics_extractor import extract_or_transcribe_lyrics
from .engines.media_decoder import compute_audio_stats, decode_media_to_stereo_wav
from .engines.stem_separator import separate_stems
from .exporters import export_chords_to_midi, export_lyrics_to_lrc
from .models import (
    AnalysisResult,
    EngineProvenance,
    StemName,
    StemTrackInfo,
)

STEM_LABELS: dict[StemName, str] = {
    "original": "Original Mix",
    "vocals": "Vocals",
    "drums": "Drums",
    "bass": "Bass",
    "other": "Other / Accompaniment",
}

_STAGES = {
    "decode": ("Decoding audio/video stream with FFmpeg", 14),
    "separate": ("Separating vocals, drums, bass & accompaniment stems", 36),
    "harmony": ("Detecting BPM, beat grid, musical key & chord voicings", 66),
    "lyrics": ("Extracting & aligning synchronized vocal lyrics", 84),
    "exports": ("Building waveform peaks & MIDI/LRC exports", 94),
}


def run_pipeline(
    *,
    job_id: str,
    input_path: Path,
    original_filename: str,
    expires_at: float,
    retention_seconds: int,
    on_stage=None,
) -> AnalysisResult:
    """Analyse one uploaded file and return its complete :class:`AnalysisResult`.

    ``on_stage(stage_key, stage_label, progress)`` is invoked as work proceeds so the API
    layer can report progress even when this runs inside a separate process.
    """

    def stage(key: str) -> None:
        label, progress = _STAGES[key]
        if on_stage is not None:
            on_stage(key, label, progress)

    t_start = time.perf_counter()
    job_dir = input_path.parent

    stage("decode")
    original_wav = job_dir / "stems" / "original.wav"
    decoded = decode_media_to_stereo_wav(
        input_path=input_path,
        output_wav_path=original_wav,
        target_sr=44100,
        max_duration_seconds=settings.max_duration_seconds,
    )

    stage("separate")
    # Stream separation in bounded blocks; the worker process absorbs the peak RAM.
    stem_res = separate_stems(
        input_wav=original_wav,
        audio=None,
        sr=decoded.sample_rate,
        stems_dir=job_dir / "stems",
    )

    stage("harmony")
    from .engines.streaming_separator import stream_mono_22k

    key_info, tempo_info, chords = analyze_harmony(
        full_audio_stereo=decoded.audio,
        stems=stem_res.stems,
        sr=decoded.sample_rate,
        stem_paths=stem_res.stem_paths,
    )

    stage("lyrics")
    lyrics_info = extract_or_transcribe_lyrics(
        metadata=decoded.metadata,
        vocals_wav=stem_res.stem_paths["vocals"],
        vocals_stereo=stem_res.stems["vocals"],
        full_stereo=decoded.audio,
        sr=decoded.sample_rate,
    )

    stage("exports")
    title = (
        decoded.metadata.title
        or Path(original_filename).stem.replace("_", " ").replace("-", " ").strip()
    )
    if not title:
        title = "Untitled Track"

    raw_stats: dict[StemName, tuple[float, float, float, list[float]]] = {}
    raw_stats["original"] = compute_audio_stats(decoded.audio)
    stem_total_energy = 0.0
    for sname in ("vocals", "drums", "bass", "other"):
        st = compute_audio_stats(stem_res.stems[sname])
        raw_stats[sname] = st  # type: ignore[index]
        stem_total_energy += st[2]

    stem_infos: dict[StemName, StemTrackInfo] = {}
    for sname in ("original", "vocals", "drums", "bass", "other"):
        rms_db, peak_db, energy, peaks = raw_stats[sname]  # type: ignore[index]
        ratio = 1.0 if sname == "original" else round(energy / max(stem_total_energy, 1e-12), 4)
        stem_infos[sname] = StemTrackInfo(  # type: ignore[index]
            name=sname,  # type: ignore[arg-type]
            label=STEM_LABELS[sname],  # type: ignore[index]
            url=f"/api/v1/jobs/{job_id}/audio/{sname}",
            download_url=f"/api/v1/jobs/{job_id}/audio/{sname}?download=1",
            rms_db=rms_db,
            peak_db=peak_db,
            energy_ratio=ratio,
            peaks=peaks,
        )

    export_chords_to_midi(
        chords, tempo_info.bpm, job_dir / "exports" / "chords.mid", track_title=title
    )
    export_lyrics_to_lrc(lyrics_info, job_dir / "exports" / "lyrics.lrc", title=title)

    # Drop the raw upload once normalised stems exist to save temporary disk space.
    if input_path.exists() and input_path != original_wav:
        input_path.unlink(missing_ok=True)

    elapsed = round(time.perf_counter() - t_start, 2)
    return AnalysisResult(
        job_id=job_id,
        title=title,
        original_filename=original_filename,
        duration_seconds=round(decoded.duration_seconds, 3),
        sample_rate=decoded.sample_rate,
        channels=decoded.original_channels,
        expires_at=expires_at,
        retention_seconds=retention_seconds,
        key=key_info,
        tempo=tempo_info,
        chords=chords,
        lyrics=lyrics_info,
        stems=stem_infos,
        midi_export_url=f"/api/v1/jobs/{job_id}/export/midi",
        lrc_export_url=f"/api/v1/jobs/{job_id}/export/lrc",
        bundle_export_url=f"/api/v1/jobs/{job_id}/export/bundle.zip",
        provenance=EngineProvenance(
            decoder=decoded.decoder_name,
            stem_engine=stem_res.engine_name,
            stem_engine_tier=stem_res.engine_tier,
            stem_note=stem_res.note,
            harmony_engine=(
                "Librosa Tuned CQT + Bass-CQT + 120-State Viterbi HMM + "
                "Krumhansl/Temperley Key"
            ),
            lyrics_engine=lyrics_info.engine_label,
            processing_seconds=elapsed,
        ),
    )
