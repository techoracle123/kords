from __future__ import annotations

import json
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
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
    JobResponse,
    StemName,
    StemTrackInfo,
)
from .storage import EphemeralStorage

STEM_LABELS: dict[StemName, str] = {
    "original": "Original Mix",
    "vocals": "Vocals",
    "drums": "Drums",
    "bass": "Bass",
    "other": "Other / Accompaniment",
}


class EphemeralJobCoordinator:
    """Lightweight temporary job runner without any user database.

    Job progress is kept in process memory (and mirrored to a temporary
    `job_state.json` inside the job's self-expiring temp folder, plus an
    optional ephemeral Redis key with TTL if `SOUNDBIRDY_EPHEMERAL_REDIS_URL` is set).
    """

    def __init__(self, storage: EphemeralStorage) -> None:
        self.storage = storage
        self._lock = threading.Lock()
        self._jobs: dict[str, JobResponse] = {}
        self._executor = ThreadPoolExecutor(max_workers=settings.max_workers, thread_name_prefix="soundbirdy-worker")
        self._redis = self._init_optional_ephemeral_redis()

    def _init_optional_ephemeral_redis(self):
        if not settings.ephemeral_redis_url:
            return None
        try:
            import redis

            client = redis.Redis.from_url(settings.ephemeral_redis_url, decode_responses=True)
            client.ping()
            return client
        except Exception:
            return None

    def _persist_ephemeral_state(self, job: JobResponse) -> None:
        with self._lock:
            self._jobs[job.job_id] = job
        job_dir = self.storage.get_job_dir(job.job_id)
        if job_dir is not None:
            state_path = job_dir / "job_state.json"
            try:
                state_path.write_text(job.model_dump_json(), encoding="utf-8")
            except OSError:
                pass
        if self._redis is not None:
            try:
                ttl = max(60, int(job.expires_at - time.time()))
                self._redis.setex(f"soundbirdy:job:{job.job_id}", ttl, job.model_dump_json())
            except Exception:
                pass

    def get_job(self, job_id: str) -> JobResponse | None:
        job_dir = self.storage.get_job_dir(job_id)
        if job_dir is None:
            with self._lock:
                self._jobs.pop(job_id, None)
            return None

        with self._lock:
            cached = self._jobs.get(job_id)
        if cached is not None:
            return cached

        if self._redis is not None:
            try:
                raw_redis = self._redis.get(f"soundbirdy:job:{job_id}")
                if raw_redis:
                    parsed = JobResponse.model_validate_json(raw_redis)
                    with self._lock:
                        self._jobs[job_id] = parsed
                    return parsed
            except Exception:
                pass

        state_path = job_dir / "job_state.json"
        if state_path.exists():
            try:
                parsed = JobResponse.model_validate_json(state_path.read_text(encoding="utf-8"))
                with self._lock:
                    self._jobs[job_id] = parsed
                return parsed
            except Exception:
                return None
        return None

    def remove_job(self, job_id: str) -> bool:
        with self._lock:
            self._jobs.pop(job_id, None)
        if self._redis is not None:
            try:
                self._redis.delete(f"soundbirdy:job:{job_id}")
            except Exception:
                pass
        return self.storage.delete_job_dir(job_id)

    def purge_expired(self) -> list[str]:
        removed = self.storage.cleanup_expired()
        if removed:
            with self._lock:
                for jid in removed:
                    self._jobs.pop(jid, None)
        return removed

    def enqueue(self, source_file_name: str, uploaded_bytes_writer) -> JobResponse:
        job_id = uuid.uuid4().hex[:16]
        now = time.time()
        expires_at = now + self.storage.retention_seconds
        job_dir = self.storage.create_job_dir(job_id)
        (job_dir / ".created_at").write_text(str(now), encoding="utf-8")

        safe_suffix = Path(source_file_name).suffix.lower() or ".bin"
        input_path = job_dir / f"upload{safe_suffix}"
        uploaded_bytes_writer(input_path)

        initial = JobResponse(
            job_id=job_id,
            status="queued",
            stage="Queued for audio decoding",
            progress=4,
            created_at=now,
            expires_at=expires_at,
            filename=source_file_name,
        )
        self._persist_ephemeral_state(initial)
        self._executor.submit(self._run_pipeline, job_id, input_path, source_file_name, now, expires_at)
        return initial

    def _update(
        self,
        base: JobResponse,
        *,
        status: str | None = None,
        stage: str | None = None,
        progress: int | None = None,
        error: str | None = None,
        result: AnalysisResult | None = None,
    ) -> JobResponse:
        updated = base.model_copy(
            update={
                "status": status or base.status,
                "stage": stage if stage is not None else base.stage,
                "progress": progress if progress is not None else base.progress,
                "error": error,
                "result": result,
            }
        )
        self._persist_ephemeral_state(updated)
        return updated

    def _run_pipeline(
        self,
        job_id: str,
        input_path: Path,
        original_filename: str,
        created_at: float,
        expires_at: float,
    ) -> None:
        t_start = time.perf_counter()
        job = self.get_job(job_id)
        if job is None:
            return
        job_dir = self.storage.get_job_dir(job_id)
        if job_dir is None:
            return

        try:
            job = self._update(job, status="processing", stage="Decoding audio/video stream with FFmpeg", progress=14)
            original_wav = job_dir / "stems" / "original.wav"
            decoded = decode_media_to_stereo_wav(
                input_path=input_path,
                output_wav_path=original_wav,
                target_sr=44100,
                max_duration_seconds=settings.max_duration_seconds,
            )

            job = self._update(
                job,
                stage="Separating vocals, drums, bass & accompaniment stems",
                progress=36,
            )
            stem_res = separate_stems(
                input_wav=original_wav,
                audio=decoded.audio,
                sr=decoded.sample_rate,
                stems_dir=job_dir / "stems",
            )

            job = self._update(
                job,
                stage="Detecting BPM, beat grid, musical key & chord voicings",
                progress=66,
            )
            key_info, tempo_info, chords = analyze_harmony(
                full_audio_stereo=decoded.audio,
                stems=stem_res.stems,
                sr=decoded.sample_rate,
            )

            job = self._update(
                job,
                stage="Extracting & aligning synchronized vocal lyrics",
                progress=84,
            )
            lyrics_info = extract_or_transcribe_lyrics(
                metadata=decoded.metadata,
                vocals_wav=stem_res.stem_paths["vocals"],
                vocals_stereo=stem_res.stems["vocals"],
                full_stereo=decoded.audio,
                sr=decoded.sample_rate,
            )

            job = self._update(job, stage="Building waveform peaks & MIDI/LRC exports", progress=94)

            title = decoded.metadata.title or Path(original_filename).stem.replace("_", " ").replace("-", " ").strip()
            if not title:
                title = "Untitled Track"

            # Compute stem stats & normalized waveform envelopes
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

            # Pre-generate MIDI & LRC files
            export_chords_to_midi(chords, tempo_info.bpm, job_dir / "exports" / "chords.mid", track_title=title)
            export_lyrics_to_lrc(lyrics_info, job_dir / "exports" / "lyrics.lrc", title=title)

            # Remove raw upload once normalized stems exist to save temporary disk space
            if input_path.exists() and input_path != original_wav:
                input_path.unlink(missing_ok=True)

            elapsed = round(time.perf_counter() - t_start, 2)
            analysis = AnalysisResult(
                job_id=job_id,
                title=title,
                original_filename=original_filename,
                duration_seconds=round(decoded.duration_seconds, 3),
                sample_rate=decoded.sample_rate,
                channels=decoded.original_channels,
                expires_at=expires_at,
                retention_seconds=self.storage.retention_seconds,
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
                    harmony_engine="Librosa Tuned CQT + Bass-CQT + 120-State Viterbi HMM + Krumhansl/Temperley Key",
                    lyrics_engine=lyrics_info.engine_label,
                    processing_seconds=elapsed,
                ),
            )

            self._update(job, status="completed", stage="Ready", progress=100, result=analysis)
        except Exception as exc:
            self._update(
                job,
                status="failed",
                stage="Analysis failed",
                progress=100,
                error=str(exc),
            )
