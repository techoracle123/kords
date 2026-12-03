from __future__ import annotations

import subprocess
from pathlib import Path

import mutagen.id3
import numpy as np
import soundfile as sf

from .engines.media_decoder import resolve_ffmpeg_binary
from .models import SampleSongDescriptor

SAMPLE_SONGS: dict[str, dict] = {
    "midnight-soul": {
        "descriptor": SampleSongDescriptor(
            id="midnight-soul",
            title="Midnight Soul Groove",
            subtitle="Electric Rhodes, Sub Bass, Crisp Kit & Vocal Lead",
            bpm=96,
            key_hint="A minor",
            duration_seconds=20.0,
            description="Neo-soul progression (Am7 – Dm7 – G7 – Cmaj7) with wide stereo Rhodes, punchy drums, deep bass, and synchronized lyrics.",
        ),
        "chords": [
            # (root_midi, chord_midis, melody_midis)
            (45, [57, 60, 64, 67], [72, 71, 69, 67]),  # Am7
            (50, [62, 65, 69, 72], [69, 72, 74, 72]),  # Dm7
            (43, [59, 62, 65, 67], [71, 74, 72, 71]),  # G7
            (48, [60, 64, 67, 71], [72, 67, 64, 60]),  # Cmaj7
        ],
        "lyrics": [
            "City lights shimmer on the midnight rain",
            "Warm chords drifting through the windowpane",
            "Every heartbeat locks into the groove",
            "Let the rhythm carry every move",
            "Isolate the stems and hear each part",
            "Follow every voicing from the start",
            "Slow the tempo down and loop the bar",
            "Play the keys right where the harmonies are",
        ],
    },
    "sunlit-pop": {
        "descriptor": SampleSongDescriptor(
            id="sunlit-pop",
            title="Sunlit Acoustic Pop",
            subtitle="Upbeat 4-Chord Anthem with Driving Backbeat",
            bpm=120,
            key_hint="C major",
            duration_seconds=16.0,
            description="Classic C – G – Am – F pop arrangement ideal for testing chord detection, stem soloing, and A–B loop practice.",
        ),
        "chords": [
            (48, [60, 64, 67], [76, 74, 72, 67]),  # C
            (43, [59, 62, 67], [74, 72, 71, 67]),  # G
            (45, [57, 60, 64], [72, 71, 69, 64]),  # Am
            (41, [57, 60, 65], [69, 67, 65, 64]),  # F
        ],
        "lyrics": [
            "Golden morning breaking through the clouds",
            "Singing melodies above the crowds",
            "Four bright chords that everybody knows",
            "Watch the piano light up as it goes",
            "Turn the drums down low or solo bass",
            "Practise every chorus at your pace",
            "Local storage keeps your session free",
            "Open music tools for you and me",
        ],
    },
    "velvet-waltz": {
        "descriptor": SampleSongDescriptor(
            id="velvet-waltz",
            title="Velvet Jazz Progression",
            subtitle="Warm ii–V–I–VI Harmony in D Minor",
            bpm=104,
            key_hint="D minor",
            duration_seconds=18.5,
            description="Rich jazz-inflected progression (Dm7 – Gm7 – C7 – Fmaj7) showcasing 7th chords, flat-key spelling, and bass motion.",
        ),
        "chords": [
            (50, [62, 65, 69, 72], [74, 77, 76, 74]),  # Dm7
            (43, [58, 62, 65, 69], [74, 72, 70, 69]),  # Gm7
            (48, [60, 64, 67, 70], [72, 70, 69, 67]),  # C7
            (41, [57, 60, 64, 65], [69, 72, 69, 65]),  # Fmaj7
        ],
        "lyrics": [
            "Velvet shadows dance across the floor",
            "Minor sevenths open up the door",
            "Dominant tension leans into release",
            "Gentle cadences that bring us peace",
            "Read the Roman numerals in time",
            "Trace each voice along the harmonic climb",
            "Transpose any key with just one click",
            "Master tricky changes smooth and quick",
        ],
    },
}


def list_sample_songs() -> list[SampleSongDescriptor]:
    return [item["descriptor"] for item in SAMPLE_SONGS.values()]


def _midi_to_hz(midi_note: float) -> float:
    return 440.0 * (2.0 ** ((midi_note - 69.0) / 12.0))


def synthesize_sample_song(sample_id: str, output_dir: Path) -> tuple[Path, str]:
    """Synthesize a multi-instrument stereo song (Drums + Bass + Wide Keys + Center Vocal) and embed LRC tags."""
    if sample_id not in SAMPLE_SONGS:
        raise KeyError(f"Unknown sample song '{sample_id}'")

    spec = SAMPLE_SONGS[sample_id]
    desc: SampleSongDescriptor = spec["descriptor"]
    bpm = float(desc.bpm)
    sr = 44100
    beat_sec = 60.0 / bpm
    bar_sec = 4.0 * beat_sec
    n_bars = 8
    total_sec = n_bars * bar_sec
    n_samples = int(round(total_sec * sr))

    rng = np.random.default_rng(42 + len(sample_id))
    drums_l = np.zeros(n_samples, dtype=np.float32)
    drums_r = np.zeros(n_samples, dtype=np.float32)
    bass_c = np.zeros(n_samples, dtype=np.float32)
    keys_l = np.zeros(n_samples, dtype=np.float32)
    keys_r = np.zeros(n_samples, dtype=np.float32)
    vox_c = np.zeros(n_samples, dtype=np.float32)

    chords = spec["chords"]

    for bar in range(n_bars):
        bar_t0 = bar * bar_sec
        bass_midi, chord_midis, mel_midis = chords[bar % len(chords)]

        # 1. Stereo Electric Piano / Rhodes pad (wide stereo chorus detune so Side channel is rich)
        s0 = int(bar_t0 * sr)
        s1 = min(n_samples, int((bar_t0 + bar_sec) * sr))
        t_bar = np.arange(s1 - s0, dtype=np.float32) / sr
        env_keys = np.minimum(1.0, t_bar / 0.025) * np.exp(-t_bar * 0.65)
        for idx_n, m_note in enumerate(chord_midis):
            freq = _midi_to_hz(m_note)
            pan_l = 0.82 if idx_n % 2 == 0 else 0.28
            pan_r = 0.28 if idx_n % 2 == 0 else 0.82
            sig_l = np.sin(2.0 * np.pi * freq * 1.002 * t_bar) + 0.3 * np.sin(2.0 * np.pi * 2.0 * freq * t_bar)
            sig_r = np.sin(2.0 * np.pi * freq * 0.998 * t_bar) + 0.3 * np.sin(2.0 * np.pi * 2.0 * freq * t_bar + 0.7)
            keys_l[s0:s1] += 0.085 * pan_l * sig_l * env_keys
            keys_r[s0:s1] += 0.085 * pan_r * sig_r * env_keys

        # 2. Deep Warm Electric Bass (below 200 Hz)
        for beat in range(4):
            bt0 = bar_t0 + beat * beat_sec
            bs0 = int(bt0 * sr)
            bs1 = min(n_samples, int((bt0 + beat_sec * 0.92) * sr))
            tb = np.arange(bs1 - bs0, dtype=np.float32) / sr
            b_freq = _midi_to_hz(bass_midi if beat != 3 else bass_midi + 7 - 12)
            b_env = np.minimum(1.0, tb / 0.012) * np.exp(-tb * 2.4)
            bass_c[bs0:bs1] += 0.24 * (np.sin(2 * np.pi * b_freq * tb) + 0.35 * np.sin(4 * np.pi * b_freq * tb)) * b_env

        # 3. Crisp Drum Kit (Kick on 1 & 3, Snare on 2 & 4, 8th-note Hi-Hats)
        for eighth in range(8):
            et0 = bar_t0 + eighth * (beat_sec * 0.5)
            es0 = int(et0 * sr)
            # Hi-hat
            hh_len = min(int(0.055 * sr), n_samples - es0)
            if hh_len > 0:
                th = np.arange(hh_len, dtype=np.float32) / sr
                hh_noise = rng.standard_normal(hh_len).astype(np.float32)
                # High-frequency metallic shimmer
                hh_sig = 0.065 * hh_noise * np.sin(2 * np.pi * 7800.0 * th) * np.exp(-th * 55.0)
                drums_l[es0 : es0 + hh_len] += hh_sig * 0.9
                drums_r[es0 : es0 + hh_len] += hh_sig * 1.1

            if eighth in (0, 4):  # Kick
                k_len = min(int(0.18 * sr), n_samples - es0)
                if k_len > 0:
                    tk = np.arange(k_len, dtype=np.float32) / sr
                    f_sweep = 52.0 * tk + 1.8 * (1.0 - np.exp(-tk * 45.0))
                    kick = 0.28 * np.sin(2 * np.pi * f_sweep) * np.exp(-tk * 16.0)
                    drums_l[es0 : es0 + k_len] += kick
                    drums_r[es0 : es0 + k_len] += kick
            elif eighth in (2, 6):  # Snare
                sn_len = min(int(0.16 * sr), n_samples - es0)
                if sn_len > 0:
                    ts = np.arange(sn_len, dtype=np.float32) / sr
                    sn_body = 0.12 * np.sin(2 * np.pi * 195.0 * ts) * np.exp(-ts * 26.0)
                    sn_wires = 0.16 * rng.standard_normal(sn_len).astype(np.float32) * np.exp(-ts * 22.0)
                    drums_l[es0 : es0 + sn_len] += sn_body + sn_wires
                    drums_r[es0 : es0 + sn_len] += sn_body + sn_wires * 0.96

        # 4. Expressive Center-Panned Vocal Formant Lead (non-repeating vibrato + vowel formants)
        for note_i, mel_midi in enumerate(mel_midis):
            vt0 = bar_t0 + note_i * beat_sec + 0.04
            vs0 = int(vt0 * sr)
            vs1 = min(n_samples, int((vt0 + beat_sec * 0.82) * sr))
            if vs1 <= vs0:
                continue
            tv = np.arange(vs1 - vs0, dtype=np.float32) / sr
            vib = 1.0 + 0.006 * np.sin(2 * np.pi * (5.2 + 0.2 * bar) * tv)
            f0 = _midi_to_hz(mel_midi + (12 if bar >= 4 and note_i == 1 else 0)) * vib
            phase = 2 * np.pi * np.cumsum(f0) / sr
            # Rich vocal-formant harmonic stack (fundamental + 2nd/3rd/4th formant-shaped harmonics)
            vowel_mod = 0.6 + 0.4 * np.sin(2 * np.pi * 1.7 * tv + note_i)
            v_sig = (
                0.55 * np.sin(phase)
                + 0.35 * vowel_mod * np.sin(2 * phase)
                + 0.22 * (1.1 - 0.5 * vowel_mod) * np.sin(3 * phase)
                + 0.10 * np.sin(4 * phase)
            )
            v_env = np.minimum(1.0, tv / 0.04) * np.minimum(1.0, (tv[-1] - tv + 0.01) / 0.06)
            vox_c[vs0:vs1] += 0.14 * v_sig * v_env

    left = drums_l + bass_c + keys_l + vox_c
    right = drums_r + bass_c + keys_r + vox_c
    stereo = np.vstack([left, right])
    peak = float(np.max(np.abs(stereo)) + 1e-9)
    stereo = (stereo / peak) * 0.88

    raw_wav = output_dir / f"{sample_id}.wav"
    sf.write(str(raw_wav), stereo.T, sr, subtype="PCM_16")

    # Build LRC text aligned one line per bar
    lrc_lines: list[str] = []
    for bar_idx, line_txt in enumerate(spec["lyrics"][:n_bars]):
        t_sec = bar_idx * bar_sec + 0.05
        mins = int(t_sec // 60)
        secs = t_sec - mins * 60
        lrc_lines.append(f"[{mins:02d}:{secs:05.2f}]{line_txt}")
    lrc_payload = "\n".join(lrc_lines)

    # Encode to MP3 with embedded ID3 TIT2 + USLT synchronized LRC so the full MP3 + metadata decoder runs
    ffmpeg_bin = resolve_ffmpeg_binary()
    mp3_path = output_dir / f"{sample_id}.mp3"
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(raw_wav),
            "-codec:a",
            "libmp3lame",
            "-qscale:a",
            "2",
            str(mp3_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if proc.returncode == 0 and mp3_path.exists():
            tags = mutagen.id3.ID3()
            tags.add(mutagen.id3.TIT2(encoding=3, text=desc.title))
            tags.add(mutagen.id3.USLT(encoding=3, lang="eng", desc="Synced", text=lrc_payload))
            tags.save(str(mp3_path))
            raw_wav.unlink(missing_ok=True)
            return mp3_path, f"{sample_id}.mp3"

    return raw_wav, f"{sample_id}.wav"
