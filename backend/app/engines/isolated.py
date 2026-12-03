"""Run one pipeline stage in an isolated worker process.

Why: numpy/librosa/scipy hold large FFT work arrays for the life of the process, and
glibc rarely returns that memory to the OS. On a 512 MB–1 GB host that means the
service dies on a single long song even though the maths is streamed. Executing the
stage in a short-lived child process guarantees all of its memory is returned when the
child exits, so the long-lived API server stays small.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

# Keeps BLAS/OpenMP from spawning a thread pool per worker (each thread reserves stack).
_THREAD_ENV = {
    "OMP_NUM_THREADS": "1",
    "OPENBLAS_NUM_THREADS": "1",
    "MKL_NUM_THREADS": "1",
    "NUMEXPR_NUM_THREADS": "1",
    "VECLIB_MAXIMUM_THREADS": "1",
}


def backend_python() -> str:
    return sys.executable


def run_worker(module: str, *args: str, timeout: float = 1800.0) -> subprocess.CompletedProcess:
    """Execute ``python -m <module> <args>`` with a bounded thread pool."""
    env = dict(os.environ)
    env.update(_THREAD_ENV)
    backend_root = str(Path(__file__).resolve().parents[2])
    env["PYTHONPATH"] = backend_root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")

    return subprocess.run(
        [backend_python(), "-m", module, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        env=env,
    )
