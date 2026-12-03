from __future__ import annotations

import asyncio
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from .config import settings
from .engines.lyrics_extractor import get_available_lyrics_providers
from .engines.media_decoder import SUPPORTED_EXTENSIONS, resolve_ffmpeg_binary
from .engines.stem_separator import get_available_stem_providers
from .exporters import build_bundle_zip, export_chords_to_midi, export_lyrics_to_lrc
from .job_queue import EphemeralJobCoordinator
from .models import (
    ComponentHardwareSpec,
    JobResponse,
    SampleSongDescriptor,
    SystemCapabilitiesResponse,
)
from .sample_generator import list_sample_songs, synthesize_sample_song
from .storage import EphemeralStorage

storage = EphemeralStorage()
coordinator = EphemeralJobCoordinator(storage=storage)


async def _periodic_cleanup_task() -> None:
    while True:
        await asyncio.sleep(settings.cleanup_interval_seconds)
        coordinator.purge_expired()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    coordinator.purge_expired()
    cleanup_task = asyncio.create_task(_periodic_cleanup_task())
    try:
        yield
    finally:
        cleanup_task.cancel()


app = FastAPI(
    title="Soundbirdy V1 Processing Engine",
    version="1.0.0",
    description=(
        "Account-free, database-free open-source music intelligence backend. "
        "Performs 4-stem separation, beat-synced chord/key/BPM analysis, and synchronized lyrics extraction."
    ),
    lifespan=lifespan,
)

origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins or ["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _slugify(name: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9_-]+", "-", name).strip("-").lower()
    return clean or "soundbirdy-track"


@app.get("/api/v1/health")
def health_check() -> dict:
    return {
        "status": "ok",
        "service": "soundbirdy-engine",
        "database": "none (stateless backend + browser IndexedDB)",
        "auth": "none (public account-free tool)",
        "active_temp_jobs": storage.count_active(),
        "retention_seconds": storage.retention_seconds,
    }


@app.get("/api/v1/capabilities", response_model=SystemCapabilitiesResponse)
def get_capabilities() -> SystemCapabilitiesResponse:
    ffmpeg_exe = resolve_ffmpeg_binary()
    decoder_active = f"FFmpeg ({Path(ffmpeg_exe).name})" if ffmpeg_exe else "PyAV (FFmpeg C libraries)"
    stem_active, stem_providers = get_available_stem_providers()
    lyrics_active, lyrics_providers = get_available_lyrics_providers()

    components = [
        ComponentHardwareSpec(
            component="Audio & Video Ingestion / Transcoding",
            active_provider=decoder_active,
            available_providers=[decoder_active, "PyAV (Bundled FFmpeg)"],
            preferred_open_source_models=["FFmpeg 7+/9+", "PyAV", "Mutagen (ID3/Vorbis/MP4 Tags)"],
            license="LGPL / GPL / MIT",
            min_cpu_ram="1 vCPU, 512 MB RAM",
            recommended_gpu="None (CPU-bound, < 1s per 4-min song)",
            notes="Extracts stereo 44.1 kHz PCM from MP3, WAV, FLAC, OGG, M4A, AAC, MP4, MOV, WEBM, MKV.",
        ),
        ComponentHardwareSpec(
            component="4-Stem Source Separation (Vocals, Drums, Bass, Other)",
            active_provider=stem_active,
            available_providers=stem_providers,
            preferred_open_source_models=["Demucs v4 (htdemucs / htdemucs_ft)", "BS-RoFormer", "SciPy/Librosa STFT Wiener HPSS + REPET-SIM"],
            license="MIT / BSD-3-Clause",
            min_cpu_ram="DSP Engine: 2 vCPU, 1.5 GB RAM (~4s/song) · Demucs CPU: 4 vCPU, 6 GB RAM (~90s/song)",
            recommended_gpu="NVIDIA T4 / L4 / RTX 3060+ (6–8 GB VRAM) for Demucs or BS-RoFormer (~6–12s/song)",
            notes=(
                "Replaceable adapter architecture. Uses Demucs/BS-RoFormer automatically when neural weights are installed; "
                "otherwise runs phase-coherent STFT Wiener HPSS + REPET-SIM + Bass Crossover on CPU with zero paid APIs."
            ),
        ),
        ComponentHardwareSpec(
            component="Chord, Inversion, Key & BPM Analysis",
            active_provider="Librosa Tuned CQT + Bass-CQT + 120-State Viterbi HMM",
            available_providers=["Librosa CQT + Viterbi HMM + Krumhansl/Temperley Key + Dynamic Beat Tracker"],
            preferred_open_source_models=["Librosa CQT/Beat", "CREPE / Basic-Pitch (optional)", "BTC / madmom (optional)"],
            license="ISC / BSD",
            min_cpu_ram="1–2 vCPU, 1 GB RAM (~1.5s per song)",
            recommended_gpu="None required (fast vectorized NumPy/Numba on CPU)",
            notes="Runs on the isolated harmonic stems (drums removed) for clean chord voicings, slash-bass inversions, Roman numerals, Key, and BPM.",
        ),
        ComponentHardwareSpec(
            component="Synchronized Lyrics & Vocal Transcription",
            active_provider=lyrics_active,
            available_providers=lyrics_providers,
            preferred_open_source_models=["Faster-Whisper (small / medium / large-v3 int8)", "CMU PocketSphinx (offline CPU)", "Embedded SYLT/USLT/LRC"],
            license="MIT / BSD-2-Clause",
            min_cpu_ram="PocketSphinx: 1 vCPU, 512 MB RAM · Faster-Whisper (base/small int8): 2–4 vCPU, 2.5 GB RAM",
            recommended_gpu="Optional NVIDIA GPU (4+ GB VRAM) for Faster-Whisper large-v3 multilingual singing transcription",
            notes="Reads embedded LRC/SYLT tags first, then Faster-Whisper if local weights are mounted, otherwise offline PocketSphinx + in-app LRC editor.",
        ),
    ]

    return SystemCapabilitiesResponse(
        retention_seconds=storage.retention_seconds,
        max_upload_mb=settings.max_upload_mb,
        max_duration_seconds=settings.max_duration_seconds,
        supported_formats=SUPPORTED_EXTENSIONS,
        active_jobs_in_temp_storage=storage.count_active(),
        components=components,
    )


@app.get("/api/v1/samples", response_model=list[SampleSongDescriptor])
def get_samples() -> list[SampleSongDescriptor]:
    return list_sample_songs()


@app.post("/api/v1/samples/{sample_id}", response_model=JobResponse)
def analyze_sample_song(sample_id: str) -> JobResponse:
    coordinator.purge_expired()
    tmp_synth_dir = storage.base_dir / "_synth_tmp"
    tmp_synth_dir.mkdir(parents=True, exist_ok=True)
    try:
        generated_file, filename = synthesize_sample_song(sample_id, tmp_synth_dir)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    def _move_into_job(dest: Path) -> None:
        shutil.move(str(generated_file), str(dest))

    return coordinator.enqueue(source_file_name=filename, uploaded_bytes_writer=_move_into_job)


@app.post("/api/v1/jobs", response_model=JobResponse)
async def create_analysis_job(file: UploadFile = File(...)) -> JobResponse:
    coordinator.purge_expired()
    filename = file.filename or "uploaded_track.wav"
    ext = Path(filename).suffix.lower()
    if ext and ext not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file extension '{ext}'. Supported: {', '.join(SUPPORTED_EXTENSIONS)}",
        )

    max_bytes = settings.max_upload_mb * 1024 * 1024
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"File exceeds the {settings.max_upload_mb} MB upload limit.",
            )
        chunks.append(chunk)

    if total < 128:
        raise HTTPException(status_code=400, detail="Uploaded file is empty or corrupted.")

    payload = b"".join(chunks)

    def _write_upload(dest: Path) -> None:
        dest.write_bytes(payload)

    return coordinator.enqueue(source_file_name=filename, uploaded_bytes_writer=_write_upload)


@app.get("/api/v1/jobs/{job_id}", response_model=JobResponse)
def get_job_status(job_id: str) -> JobResponse:
    job = coordinator.get_job(job_id)
    if job is None:
        raise HTTPException(
            status_code=404,
            detail="Job not found or temporary server files have expired.",
        )
    return job


@app.delete("/api/v1/jobs/{job_id}")
def delete_job(job_id: str) -> dict:
    deleted = coordinator.remove_job(job_id)
    return {"deleted": deleted, "job_id": job_id}


@app.get("/api/v1/jobs/{job_id}/audio/{track}")
def stream_or_download_audio(
    job_id: str,
    track: str,
    download: int = Query(default=0),
):
    if track not in ("original", "vocals", "drums", "bass", "other"):
        raise HTTPException(status_code=400, detail="Invalid stem track name.")
    job = coordinator.get_job(job_id)
    job_dir = storage.get_job_dir(job_id)
    if job is None or job_dir is None:
        raise HTTPException(status_code=404, detail="Temporary audio file has expired or does not exist.")

    wav_path = job_dir / "stems" / f"{track}.wav"
    if not wav_path.exists():
        raise HTTPException(status_code=404, detail=f"Stem '{track}' is not ready yet.")

    slug = _slugify(job.result.title if job.result else Path(job.filename).stem)
    dl_filename = f"{slug}-{track}.wav" if download else None
    return FileResponse(
        path=str(wav_path),
        media_type="audio/wav",
        filename=dl_filename,
    )


@app.get("/api/v1/jobs/{job_id}/export/{export_kind}")
def download_export(job_id: str, export_kind: str):
    job = coordinator.get_job(job_id)
    job_dir = storage.get_job_dir(job_id)
    if job is None or job.result is None or job_dir is None:
        raise HTTPException(status_code=404, detail="Analysis exports not found or expired.")

    slug = _slugify(job.result.title)
    exports_dir = job_dir / "exports"
    exports_dir.mkdir(exist_ok=True)

    if export_kind in ("midi", "chords.mid"):
        midi_path = exports_dir / "chords.mid"
        if not midi_path.exists():
            export_chords_to_midi(job.result.chords, job.result.tempo.bpm, midi_path, track_title=job.result.title)
        return FileResponse(str(midi_path), media_type="audio/midi", filename=f"{slug}-chords.mid")

    if export_kind in ("lrc", "lyrics.lrc"):
        lrc_path = exports_dir / "lyrics.lrc"
        export_lyrics_to_lrc(job.result.lyrics, lrc_path, title=job.result.title)
        return FileResponse(str(lrc_path), media_type="text/plain; charset=utf-8", filename=f"{slug}-lyrics.lrc")

    if export_kind in ("bundle.zip", "zip"):
        zip_path = exports_dir / "bundle.zip"
        if not zip_path.exists():
            build_bundle_zip(job_dir, job.result, zip_path)
        return FileResponse(str(zip_path), media_type="application/zip", filename=f"{slug}-soundbirdy-bundle.zip")

    raise HTTPException(status_code=400, detail=f"Unknown export type '{export_kind}'.")
