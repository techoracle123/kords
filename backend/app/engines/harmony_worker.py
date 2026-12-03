"""Subprocess entry point for harmony analysis (key, BPM, chords).

Runs in its own process so the CQT/chroma working set is returned to the OS instead of
inflating the long-lived API server.

Usage:
  python -m app.engines.harmony_worker <stems_dir> <sr> [full_wav]

Writes the AnalysisResult-shaped JSON to stdout.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from .harmony_analyzer import analyze_harmony
from .media_decoder import BlockAudio
from .harmony_serialize import serialize_harmony


def main(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: harmony_worker <stems_dir> <sr> [full_wav]", file=sys.stderr)
        return 2

    stems_dir = Path(argv[1])
    sr = int(argv[2])
    full_wav = Path(argv[3]) if len(argv) > 3 else stems_dir / "original.wav"

    stem_paths = {
        name: stems_dir / f"{name}.wav" for name in ("vocals", "drums", "bass", "other")
    }
    if not all(p.exists() for p in stem_paths.values()):
        print(f"missing stem files in {stems_dir}", file=sys.stderr)
        return 3

    key_info, tempo_info, chords = analyze_harmony(
        BlockAudio(full_wav), {}, sr=sr, stem_paths=stem_paths
    )
    print(json.dumps(serialize_harmony(key_info, tempo_info, chords)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
