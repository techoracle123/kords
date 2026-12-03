"""JSON (de)serialisation for harmony analysis results, shared by the API server and
the isolated harmony worker process."""

from __future__ import annotations

from ..models import ChordSegment, KeyAnalysis, TempoAnalysis


def serialize_harmony(
    key: KeyAnalysis, tempo: TempoAnalysis, chords: list[ChordSegment]
) -> dict:
    return {
        "key": key.model_dump(),
        "tempo": tempo.model_dump(),
        "chords": [c.model_dump() for c in chords],
    }


def deserialize_harmony(payload: dict) -> tuple[KeyAnalysis, TempoAnalysis, list[ChordSegment]]:
    return (
        KeyAnalysis.model_validate(payload["key"]),
        TempoAnalysis.model_validate(payload["tempo"]),
        [ChordSegment.model_validate(c) for c in payload["chords"]],
    )
