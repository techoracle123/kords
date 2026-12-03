"""Subprocess entry point: stream-separate one decoded WAV into 4 stem files.

Usage: python -m app.engines.separate_worker <input.wav> <stems_dir> <sample_rate>
Prints a JSON summary to stdout; exits non-zero on failure.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from .streaming_separator import separate_streaming_to_wavs


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print("usage: separate_worker <input.wav> <stems_dir> <sample_rate>", file=sys.stderr)
        return 2

    input_wav = Path(argv[1])
    stems_dir = Path(argv[2])
    sample_rate = int(argv[3])

    paths = separate_streaming_to_wavs(input_wav, stems_dir, sample_rate)
    print(json.dumps({name: str(path) for name, path in paths.items()}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
