# Archived: the Python backend

`backend-python-reference.tar.gz` is the FastAPI + PostgreSQL + Demucs server that this
project used before the browser-only rewrite. It is kept for reference only:

- it is not built, tested, or deployed by anything in this repository
- the `frontend/` app does not talk to it, fetch it, or require it
- extract it with `tar xzf backend-python-reference.tar.gz` if you need to read the
  original librosa harmony engine or the streaming separator

The equivalent functionality now lives in `frontend/src/lib/`:

| Was | Now |
| --- | --- |
| `app/engines/harmony_analyzer.py` | `lib/analysis/` (chroma, key, tempo, chords) |
| `app/engines/stem_separator.py` | `lib/separation/` (HT-Demucs via ONNX Runtime Web) |
| `app/engines/media_decoder.py` | `AudioContext.decodeAudioData` |
| `app/storage.py` (Postgres) | `lib/storage/projects.ts` (IndexedDB) |
| `app/exporters.py` | `lib/export/` (WAV, MIDI, JSON backup) |

Written in 2026; superseded deliberately, not by accident.
