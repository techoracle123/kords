from __future__ import annotations

import shutil
import time
from pathlib import Path
from typing import Iterable

from .config import settings


class EphemeralStorage:
    """Manages temporary upload and output directories per processing job.

    Files live strictly in `settings.temp_dir` and are automatically purged
    once older than `settings.retention_seconds`. No user database is used.
    """

    def __init__(self, base_dir: Path | None = None, retention_seconds: int | None = None) -> None:
        self.base_dir = (base_dir or settings.temp_dir).resolve()
        self.retention_seconds = retention_seconds if retention_seconds is not None else settings.retention_seconds
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def create_job_dir(self, job_id: str) -> Path:
        job_dir = (self.base_dir / job_id).resolve()
        if self.base_dir not in job_dir.parents:
            raise ValueError("Invalid job_id path")
        job_dir.mkdir(parents=True, exist_ok=True)
        (job_dir / "stems").mkdir(exist_ok=True)
        (job_dir / "exports").mkdir(exist_ok=True)
        return job_dir

    def get_job_dir(self, job_id: str) -> Path | None:
        # Guard against path traversal
        if not job_id or "/" in job_id or "\\" in job_id or ".." in job_id:
            return None
        job_dir = (self.base_dir / job_id).resolve()
        if self.base_dir not in job_dir.parents:
            return None
        return job_dir if job_dir.exists() and job_dir.is_dir() else None

    def delete_job_dir(self, job_id: str) -> bool:
        job_dir = self.get_job_dir(job_id)
        if job_dir is None:
            return False
        shutil.rmtree(job_dir, ignore_errors=True)
        return True

    def list_job_dirs(self) -> Iterable[Path]:
        if not self.base_dir.exists():
            return []
        return [p for p in self.base_dir.iterdir() if p.is_dir()]

    def cleanup_expired(self, now: float | None = None) -> list[str]:
        """Remove job directories older than retention_seconds."""
        current = now if now is not None else time.time()
        removed: list[str] = []
        for job_dir in self.list_job_dirs():
            try:
                mtime = job_dir.stat().st_mtime
                marker = job_dir / ".created_at"
                if marker.exists():
                    mtime = float(marker.read_text(encoding="utf-8").strip())
                if current - mtime >= self.retention_seconds:
                    shutil.rmtree(job_dir, ignore_errors=True)
                    removed.append(job_dir.name)
            except OSError:
                continue
        return removed

    def count_active(self) -> int:
        return sum(1 for _ in self.list_job_dirs())
