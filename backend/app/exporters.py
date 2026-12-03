from __future__ import annotations

import json
import zipfile
from pathlib import Path

import mido

from .models import AnalysisResult, ChordSegment, LyricsAnalysis


def export_chords_to_midi(
    chords: list[ChordSegment],
    bpm: float,
    output_path: Path,
    track_title: str = "Soundbirdy Chords",
) -> Path:
    """Write detected chords and bass notes to a standard multi-track MIDI file."""
    mid = mido.MidiFile(ticks_per_beat=480)
    tempo_us = mido.bpm2tempo(max(30.0, min(260.0, bpm)))

    meta_track = mido.MidiTrack()
    mid.tracks.append(meta_track)
    meta_track.append(mido.MetaMessage("track_name", name=track_title, time=0))
    meta_track.append(mido.MetaMessage("set_tempo", tempo=tempo_us, time=0))

    chord_track = mido.MidiTrack()
    mid.tracks.append(chord_track)
    chord_track.append(mido.MetaMessage("track_name", name="Chords (Piano)", time=0))
    chord_track.append(mido.Message("program_change", program=4, channel=0, time=0))  # Electric Piano 1

    def sec_to_ticks(sec: float) -> int:
        return max(0, int(round(mido.second2tick(sec, mid.ticks_per_beat, tempo_us))))

    events: list[tuple[int, int, mido.Message | mido.MetaMessage]] = []
    for seg in chords:
        start_tick = sec_to_ticks(seg.start)
        end_tick = max(start_tick + 60, sec_to_ticks(seg.end) - 10)
        events.append((start_tick, 0, mido.MetaMessage("text", text=seg.symbol, time=0)))
        vel = max(56, min(102, int(round(62 + 34 * seg.confidence))))
        for n_i, note in enumerate(seg.midi_notes):
            note_vel = min(110, vel + 6) if n_i == 0 else vel
            events.append((start_tick, 1, mido.Message("note_on", note=int(note), velocity=note_vel, channel=0, time=0)))
            events.append((end_tick, 2, mido.Message("note_off", note=int(note), velocity=0, channel=0, time=0)))

    events.sort(key=lambda item: (item[0], item[1]))
    prev_tick = 0
    for tick, _, msg in events:
        delta = max(0, tick - prev_tick)
        chord_track.append(msg.copy(time=delta))
        prev_tick = tick

    mid.save(str(output_path))
    return output_path


def format_lrc(lyrics: LyricsAnalysis, title: str = "") -> str:
    lines_out = []
    if title:
        lines_out.append(f"[ti:{title}]")
    lines_out.append("[by:Soundbirdy V1]")
    for line in lyrics.lines:
        mins = int(line.start // 60)
        secs = line.start - mins * 60
        lines_out.append(f"[{mins:02d}:{secs:05.2f}]{line.text}")
    return "\n".join(lines_out) + "\n"


def export_lyrics_to_lrc(lyrics: LyricsAnalysis, output_path: Path, title: str = "") -> Path:
    output_path.write_text(format_lrc(lyrics, title=title), encoding="utf-8")
    return output_path


def build_bundle_zip(
    job_dir: Path,
    result: AnalysisResult,
    output_zip: Path,
) -> Path:
    """Create a complete downloadable ZIP archive of stems, MIDI, LRC, and JSON analysis."""
    midi_path = job_dir / "exports" / "chords.mid"
    lrc_path = job_dir / "exports" / "lyrics.lrc"
    json_path = job_dir / "exports" / "analysis.json"

    if not midi_path.exists():
        export_chords_to_midi(result.chords, result.tempo.bpm, midi_path, track_title=result.title)
    if not lrc_path.exists():
        export_lyrics_to_lrc(result.lyrics, lrc_path, title=result.title)
    json_path.write_text(result.model_dump_json(indent=2), encoding="utf-8")

    with zipfile.ZipFile(str(output_zip), "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for stem_name in ("vocals", "drums", "bass", "other"):
            stem_wav = job_dir / "stems" / f"{stem_name}.wav"
            if stem_wav.exists():
                zf.write(str(stem_wav), arcname=f"stems/{stem_name}.wav")
        if midi_path.exists():
            zf.write(str(midi_path), arcname="chords.mid")
        if lrc_path.exists() and result.lyrics.lines:
            zf.write(str(lrc_path), arcname="lyrics.lrc")
        zf.write(str(json_path), arcname="analysis.json")

    return output_zip
