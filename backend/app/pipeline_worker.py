"""Subprocess entry point: run the complete analysis pipeline for one job.

Keeps every large audio/FFT allocation inside a short-lived process, so the API server's
own memory stays flat no matter how long the upload is.

Usage:
  python -m app.pipeline_worker <job_id> <input_path> <original_filename>
                                 <expires_at> <retention_seconds>

Emits newline-delimited JSON on stdout:
  {"type": "stage", "stage": "...", "label": "...", "progress": 36}
  {"type": "result", "result": {...AnalysisResult...}}
  {"type": "error", "error": "..."}
"""

from __future__ import annotations

import json
import sys
import traceback
from pathlib import Path

from .pipeline import run_pipeline


def _emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main(argv: list[str]) -> int:
    if len(argv) != 6:
        _emit({"type": "error", "error": "bad arguments"})
        return 2

    job_id = argv[1]
    input_path = Path(argv[2])
    original_filename = argv[3]
    expires_at = float(argv[4])
    retention_seconds = int(argv[5])

    try:
        result = run_pipeline(
            job_id=job_id,
            input_path=input_path,
            original_filename=original_filename,
            expires_at=expires_at,
            retention_seconds=retention_seconds,
            on_stage=lambda key, label, progress: _emit(
                {"type": "stage", "stage": key, "label": label, "progress": progress}
            ),
        )
    except Exception as exc:  # noqa: BLE001 - reported to the parent as a failed job
        traceback.print_exc(file=sys.stderr)
        _emit({"type": "error", "error": str(exc) or exc.__class__.__name__})
        return 1

    _emit({"type": "result", "result": result.model_dump()})
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
