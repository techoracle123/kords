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
from .engines.streaming_separator import (
    separate_streaming_to_wavs,
    stream_mono_22k,
)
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

    def _analyze_harmony_isolated(self, decoded, stem_res, job_dir: Path):
        """Run harmony analysis in a child process so its CQT working set is released.

        Falls back to in-process analysis if the worker cannot run.
        """
        import json
        import logging

        from .engines.harmony_serialize import deserialize_harmony
        from .engines.isolated import run_worker
        from .engines.harmony_analyzer import analyze_harmony

        logger = logging.getLogger(__name__)
        try:
            proc = run_worker(
                "app.engines.harmony_worker",
                str(job_dir / "stems"),
                str(decoded.sample_rate),
                str(decoded.wav_path),
            )
            if proc.returncode == 0:
                payload = json.loads(proc.stdout.strip().splitlines()[-1])
                return deserialize_harmony(payload)
            logger.warning(
                "Isolated harmony worker failed (rc=%s): %s",
                proc.returncode,
                (proc.stderr or "")[-800:],
            )
        except Exception as exc:  # noqa: BLE001 - never fail a job over isolation
            logger.warning("Isolated harmony worker crashed: %s", exc)

        return analyze_harmony(
            full_audio_stereo=decoded.audio,
            stems=stem_res.stems,
            sr=decoded.sample_rate,
            stem_paths=stem_res.stem_paths,
        )

    def _run_pipeline(
        self,
        job_id: str,
        input_path: Path,
        original_filename: str,
        created_at: float,
        expires_at: float,
    ) -> None:
        """Run analysis in an isolated subprocess, streaming progress back to the API."""
        job = self.get_job(job_id)
        if job is None:
            return
        job_dir = self.storage.get_job_dir(job_id)
        if job_dir is None:
            return

        try:
            result = self._run_pipeline_isolated(
                job_id, job_dir, input_path, original_filename, expires_at
            )
            self._update(job, status="completed", stage="Ready", progress=100, result=result)
        except Exception as exc:  # noqa: BLE001 - surfaced to the client as a failed job
            self._update(
                job,
                status="failed",
                stage="Analysis failed",
                progress=100,
                error=str(exc),
            )

    def _run_pipeline_isolated(self, job_id, job_dir, input_path, original_filename, expires_at):
        """Spawn the pipeline worker and relay its progress events.

        Falls back to running in-process if the worker cannot start, so a constrained
        environment still produces results (just with higher peak memory).
        """
        import logging
        import os
        import subprocess

        from .engines.isolated import _THREAD_ENV, backend_python
        from .models import AnalysisResult

        logger = logging.getLogger(__name__)
        cmd = [
            backend_python(),
            "-m",
            "app.pipeline_worker",
            job_id,
            str(input_path),
            original_filename,
            str(expires_at),
            str(self.storage.retention_seconds),
        ]
        env = dict(os.environ)
        env.update(_THREAD_ENV)
        env["MALLOC_ARENA_MAX"] = env.get("MALLOC_ARENA_MAX", "2")
        backend_root = str(Path(__file__).resolve().parents[1])
        env["PYTHONPATH"] = backend_root + (
            os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
        )

        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning("Could not spawn pipeline worker (%s); running in-process", exc)
            return self._run_pipeline_in_process(
                job_id, input_path, original_filename, expires_at
            )

        result_payload = None
        error_message = None
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            kind = event.get("type")
            current = self.get_job(job_id)
            if current is None:  # job was deleted mid-run
                proc.terminate()
                raise RuntimeError("Job was removed while processing.")
            if kind == "stage":
                self._update(
                    current,
                    status="processing",
                    stage=event.get("label"),
                    progress=event.get("progress"),
                )
            elif kind == "result":
                result_payload = event.get("result")
            elif kind == "error":
                error_message = event.get("error")

        returncode = proc.wait()
        stderr = (proc.stderr.read() if proc.stderr else "") or ""

        if result_payload is None:
            detail = error_message or stderr.strip().splitlines()[-1:] or f"exit {returncode}"
            if returncode != 0:
                logger.warning("Pipeline worker failed: %s", stderr[-1200:])
            raise RuntimeError(str(detail[0] if isinstance(detail, list) else detail))

        return AnalysisResult.model_validate(result_payload)

    def _run_pipeline_in_process(self, job_id, input_path, original_filename, expires_at):
        from .models import AnalysisResult
        from .pipeline import run_pipeline

        result = run_pipeline(
            job_id=job_id,
            input_path=input_path,
            original_filename=original_filename,
            expires_at=expires_at,
            retention_seconds=self.storage.retention_seconds,
        )
        return AnalysisResult.model_validate(result.model_dump())
