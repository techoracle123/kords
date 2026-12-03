from __future__ import annotations

import io
import subprocess
import time
import zipfile
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from app.engines.harmony_analyzer import analyze_harmony
from app.engines.streaming_separator import separate_streaming_to_wavs
from app.engines.media_decoder import resolve_ffmpeg_binary
from app.engines.stem_separator import _separate_with_dsp_repet_hpss
from app.main import app
from app.storage import EphemeralStorage


def _make_chord_progression_audio(sr: int = 44100, bpm: float = 120.0) -> np.ndarray:
    """Create a 16-second C - G - Am - F progression with kick/hat pulses at 120 BPM."""
    beat_dur = 60.0 / bpm
    bar_dur = 4.0 * beat_dur  # 2.0s per bar
    chords_hz = [
        (65.41, [261.63, 329.63, 392.00]),  # C: C2 + C4 E4 G4
        (98.00, [246.94, 293.66, 392.00]),  # G: G2 + B3 D4 G4
        (110.00, [220.00, 261.63, 329.63]),  # Am: A2 + A3 C4 E4
        (87.31, [220.00, 261.63, 349.23]),  # F: F2 + A3 C4 F4
    ]
    n_bars = 8
    total_samples = int(n_bars * bar_dur * sr)
    left = np.zeros(total_samples, dtype=np.float32)
    right = np.zeros(total_samples, dtype=np.float32)
    rng = np.random.default_rng(7)

    for bar in range(n_bars):
        s0 = int(bar * bar_dur * sr)
        s1 = min(total_samples, int((bar + 1) * bar_dur * sr))
        t = np.arange(s1 - s0, dtype=np.float32) / sr
        bass_hz, upper_hz = chords_hz[bar % 4]

        # Bass
        bass = 0.28 * np.sin(2 * np.pi * bass_hz * t) * np.exp(-t * 0.6)
        left[s0:s1] += bass
        right[s0:s1] += bass

        # Stereo chords
        for idx, f in enumerate(upper_hz):
            tone = 0.16 * (np.sin(2 * np.pi * f * t) + 0.25 * np.sin(4 * np.pi * f * t))
            left[s0:s1] += tone * (0.85 if idx % 2 == 0 else 0.45)
            right[s0:s1] += tone * (0.45 if idx % 2 == 0 else 0.85)

        # Beat transients for BPM tracker
        for b in range(4):
            bs0 = int((bar * bar_dur + b * beat_dur) * sr)
            blen = min(int(0.08 * sr), total_samples - bs0)
            if blen > 0:
                tb = np.arange(blen, dtype=np.float32) / sr
                click = (0.32 if b % 2 == 0 else 0.22) * rng.standard_normal(blen).astype(np.float32) * np.exp(-tb * 45.0)
                left[bs0 : bs0 + blen] += click
                right[bs0 : bs0 + blen] += click

    return np.vstack([left, right])


def test_stem_unity_and_harmony_accuracy() -> None:
    sr = 44100
    stereo = _make_chord_progression_audio(sr=sr, bpm=120.0)
    stems = _separate_with_dsp_repet_hpss(stereo, sr=sr)

    assert set(stems.keys()) == {"vocals", "drums", "bass", "other"}
    reconstructed = stems["vocals"] + stems["drums"] + stems["bass"] + stems["other"]
    assert reconstructed.shape == stereo.shape

    # Soft Wiener masks sum to 1.0 -> ISTFT reconstruction error should be negligible
    err_rms = float(np.sqrt(np.mean((reconstructed - stereo) ** 2)))
    sig_rms = float(np.sqrt(np.mean(stereo ** 2)))
    assert err_rms / sig_rms < 0.02

    key_info, tempo_info, chords = analyze_harmony(stereo, stems, sr=sr)
    assert abs(tempo_info.bpm - 120.0) <= 4.0
    assert key_info.name in ("C major", "A minor")
    roots = [c.root for c in chords]
    for expected_root in ("C", "G", "A", "F"):
        assert expected_root in roots


def test_streaming_separation_bounded_and_unity(tmp_path: Path) -> None:
    """Long tracks must stream in blocks and still sum back to the original."""
    sr = 44100
    stereo = _make_chord_progression_audio(sr=sr, bpm=120.0)
    # Repeat to ~40 s so the streaming path uses several blocks with overlap.
    reps = max(1, int(np.ceil(40.0 / (stereo.shape[1] / sr))))
    long_stereo = np.concatenate([stereo] * reps, axis=1)
    in_wav = tmp_path / "long.wav"
    sf.write(str(in_wav), long_stereo.T, sr, subtype="PCM_16")

    stem_paths = separate_streaming_to_wavs(
        in_wav, tmp_path / "stems", sr, block_seconds=8.0, overlap_seconds=1.0
    )
    assert set(stem_paths) == {"vocals", "drums", "bass", "other"}

    total = None
    for name, path in stem_paths.items():
        data, _ = sf.read(str(path), dtype="float32", always_2d=True)
        assert data.shape[0] == long_stereo.shape[1], f"{name} frame count mismatch"
        cur = data.T.astype(np.float64)
        total = cur if total is None else total + cur

    original = long_stereo.astype(np.float64)
    err = float(np.sqrt(np.mean((total - original) ** 2)))
    sig = float(np.sqrt(np.mean(original ** 2)))
    assert err / sig < 0.05, f"streamed stems do not reconstruct original ({err / sig:.3f})"

    # Harmony must still work when fed file-backed stems.
    key_info, tempo_info, chords = analyze_harmony(
        long_stereo, {}, sr=sr, stem_paths=stem_paths
    )
    assert key_info.name
    assert tempo_info.bpm > 0
    assert len(chords) > 0


def test_ephemeral_storage_ttl_cleanup(tmp_path: Path) -> None:
    store = EphemeralStorage(base_dir=tmp_path / "jobs", retention_seconds=10)
    j1 = store.create_job_dir("oldjob123")
    (j1 / ".created_at").write_text("100.0", encoding="utf-8")
    j2 = store.create_job_dir("freshjob456")
    (j2 / ".created_at").write_text("108.0", encoding="utf-8")

    removed = store.cleanup_expired(now=112.0)
    assert removed == ["oldjob123"]
    assert store.get_job_dir("oldjob123") is None
    assert store.get_job_dir("freshjob456") is not None


def test_end_to_end_sample_and_exports() -> None:
    client = TestClient(app)

    health = client.get("/api/v1/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    caps = client.get("/api/v1/capabilities")
    assert caps.status_code == 200
    assert len(caps.json()["components"]) == 4

    samples = client.get("/api/v1/samples")
    assert samples.status_code == 200
    assert any(s["id"] == "sunlit-pop" for s in samples.json())

    enqueue_res = client.post("/api/v1/samples/sunlit-pop")
    assert enqueue_res.status_code == 200
    job_id = enqueue_res.json()["job_id"]

    # Poll until complete
    job_data = None
    for _ in range(80):
        poll = client.get(f"/api/v1/jobs/{job_id}")
        assert poll.status_code == 200
        job_data = poll.json()
        if job_data["status"] in ("completed", "failed"):
            break
        time.sleep(0.25)

    assert job_data is not None
    assert job_data["status"] == "completed", job_data.get("error")
    res = job_data["result"]
    assert res["lyrics"]["available"] is True
    assert len(res["lyrics"]["lines"]) == 8
    assert len(res["chords"]) >= 4

    # Verify stem audio streaming & range/download
    for stem in ("original", "vocals", "drums", "bass", "other"):
        audio_resp = client.get(f"/api/v1/jobs/{job_id}/audio/{stem}")
        assert audio_resp.status_code == 200
        assert len(audio_resp.content) > 4096

    # Verify MIDI export
    midi_resp = client.get(res["midi_export_url"])
    assert midi_resp.status_code == 200
    assert midi_resp.content[:4] == b"MThd"

    # Verify LRC export
    lrc_resp = client.get(res["lrc_export_url"])
    assert lrc_resp.status_code == 200
    assert "[00:" in lrc_resp.text

    # Verify ZIP bundle export
    zip_resp = client.get(res["bundle_export_url"])
    assert zip_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(zip_resp.content)) as zf:
        names = set(zf.namelist())
        assert "stems/vocals.wav" in names
        assert "stems/drums.wav" in names
        assert "stems/bass.wav" in names
        assert "stems/other.wav" in names
        assert "chords.mid" in names
        assert "analysis.json" in names


def test_mp4_video_upload_pipeline(tmp_path: Path) -> None:
    ffmpeg = resolve_ffmpeg_binary()
    assert ffmpeg is not None

    # Create a short 5-second MP4 video with stereo audio
    sr = 44100
    t = np.linspace(0, 5.0, int(5.0 * sr), endpoint=False, dtype=np.float32)
    chord_sig = 0.25 * (np.sin(2 * np.pi * 220.0 * t) + np.sin(2 * np.pi * 261.63 * t) + np.sin(2 * np.pi * 329.63 * t))
    wav_in = tmp_path / "src.wav"
    mp4_in = tmp_path / "video_clip.mp4"
    sf.write(str(wav_in), np.vstack([chord_sig, chord_sig]).T, sr)

    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=160x90:d=5",
            "-i",
            str(wav_in),
            "-shortest",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(mp4_in),
        ],
        check=True,
        capture_output=True,
    )

    client = TestClient(app)
    with mp4_in.open("rb") as fh:
        resp = client.post("/api/v1/jobs", files={"file": ("video_clip.mp4", fh, "video/mp4")})
    assert resp.status_code == 200
    job_id = resp.json()["job_id"]

    job_data = None
    for _ in range(60):
        job_data = client.get(f"/api/v1/jobs/{job_id}").json()
        if job_data["status"] in ("completed", "failed"):
            break
        time.sleep(0.25)

    assert job_data is not None
    assert job_data["status"] == "completed", job_data.get("error")
    assert job_data["result"]["duration_seconds"] >= 4.5
    assert len(job_data["result"]["chords"]) >= 1

    # Clean up job explicitly
    del_resp = client.delete(f"/api/v1/jobs/{job_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["deleted"] is True
