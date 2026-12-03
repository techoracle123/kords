from __future__ import annotations

import math
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import av
import mutagen
import numpy as np
import soundfile as sf

SUPPORTED_EXTENSIONS = [
    ".mp3",
    ".wav",
    ".flac",
    ".ogg",
    ".opus",
    ".m4a",
    ".aac",
    ".aiff",
    ".aif",
    ".mp4",
    ".m4v",
    ".mov",
    ".webm",
    ".mkv",
]


@dataclass
class EmbeddedMetadata:
    title: str = ""
    synced_lyrics: list[tuple[float, str]] = field(default_factory=list)
    unsynced_lyrics: str = ""


class BlockAudio:
    """Lazy, memory-bounded view of a decoded WAV file.

    Holds no PCM in RAM: every access streams from disk. Analysis code folds this to
    mono block-wise, so a 10-minute upload never materialises hundreds of MB at once.
    Supports the small subset of ndarray behaviour the pipeline needs:
    ``shape``, ``ndim``, ``__len__``, ``__getitem__`` (slice of samples -> (2, n) array)
    and ``mono()`` for block-wise downmix.
    """

    def __init__(self, wav_path: Path) -> None:
        self.wav_path = wav_path
        info = sf.info(str(wav_path))
        self.sample_rate = int(info.samplerate)
        self.channels = int(info.channels)
        self.frames = int(info.frames)

    @property
    def shape(self) -> tuple[int, int]:
        return (self.channels, self.frames)

    @property
    def ndim(self) -> int:
        return 2

    def __len__(self) -> int:
        return self.frames

    def __getitem__(self, item):
        if not isinstance(item, slice):
            raise TypeError("BlockAudio only supports sample slices")
        start = 0 if item.start is None else int(item.start)
        stop = self.frames if item.stop is None else int(item.stop)
        start = max(0, start)
        stop = min(self.frames, stop)
        if stop <= start:
            return np.zeros((self.channels, 0), dtype=np.float32)
        data, _ = sf.read(
            str(self.wav_path),
            start=start,
            stop=stop,
            dtype="float32",
            always_2d=True,
        )
        return np.ascontiguousarray(data.T)

    def mono(self, block_frames: int = 1 << 20) -> np.ndarray:
        """Fold to mono using a float32 accumulator (bounded peak memory)."""
        mono = np.zeros(self.frames, dtype=np.float32)
        with sf.SoundFile(str(self.wav_path)) as fh:
            pos = 0
            while pos < self.frames:
                block = fh.read(block_frames, dtype="float32", always_2d=True)
                if block.shape[0] == 0:
                    break
                mono[pos : pos + block.shape[0]] = block.mean(axis=1)
                pos += block.shape[0]
        return mono


@dataclass
class DecodedMedia:
    wav_path: Path
    audio: BlockAudio  # lazy (2, N) float32 view backed by the WAV on disk
    sample_rate: int
    duration_seconds: float
    original_channels: int
    decoder_name: str
    metadata: EmbeddedMetadata


def resolve_ffmpeg_binary() -> str | None:
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    return None


LRC_LINE_RE = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\](.*)")


def parse_lrc_text(raw_text: str) -> list[tuple[float, str]]:
    """Parse LRC-formatted `[mm:ss.xx] lyric` lines if present."""
    entries: list[tuple[float, str]] = []
    for raw_line in raw_text.splitlines():
        match = LRC_LINE_RE.match(raw_line.strip())
        if not match:
            continue
        minutes = int(match.group(1))
        seconds = int(match.group(2))
        frac_str = match.group(3) or "0"
        frac = int(frac_str) / (1000.0 if len(frac_str) == 3 else 100.0)
        text = re.sub(r"\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]", "", match.group(4)).strip()
        if text:
            entries.append((minutes * 60.0 + seconds + frac, text))
    entries.sort(key=lambda item: item[0])
    return entries


def extract_embedded_metadata(input_path: Path) -> EmbeddedMetadata:
    meta = EmbeddedMetadata()
    try:
        mf = mutagen.File(str(input_path))
        if mf is None or mf.tags is None:
            return meta
        tags = mf.tags

        # Title extraction across ID3, Vorbis, MP4
        for key in ("TIT2", "title", "TITLE", "\xa9nam"):
            if key in tags:
                val = tags[key]
                meta.title = str(val[0] if isinstance(val, list) else val).strip()
                if meta.title:
                    break

        # ID3 SYLT (Synchronised lyrics) & USLT (Unsynchronised / LRC lyrics)
        for key in list(tags.keys()):
            val = tags[key]
            key_upper = str(key).upper()
            if key_upper.startswith("SYLT"):
                frames = val if isinstance(val, list) else [val]
                for frame in frames:
                    for text, ts_ms in getattr(frame, "text", []):
                        clean = str(text).strip()
                        if clean:
                            meta.synced_lyrics.append((float(ts_ms) / 1000.0, clean))
            elif (
                key_upper.startswith("USLT")
                or key_upper in ("LYRICS", "UNSYNCEDLYRICS")
                or str(key) == "\xa9lyr"
            ):
                raw = str(val[0] if isinstance(val, list) else getattr(val, "text", val)).strip()
                if raw:
                    lrc_parsed = parse_lrc_text(raw)
                    if lrc_parsed:
                        meta.synced_lyrics.extend(lrc_parsed)
                    elif not meta.unsynced_lyrics:
                        meta.unsynced_lyrics = raw

        meta.synced_lyrics.sort(key=lambda x: x[0])
    except Exception:
        pass
    return meta


def decode_media_to_stereo_wav(
    input_path: Path,
    output_wav_path: Path,
    target_sr: int = 44100,
    max_duration_seconds: float = 900.0,
) -> DecodedMedia:
    """Decode any supported audio or video container into 44.1 kHz stereo WAV."""
    metadata = extract_embedded_metadata(input_path)
    ffmpeg_bin = resolve_ffmpeg_binary()
    decoder_used = "PyAV (FFmpeg libs)"
    original_channels = 2

    # Probe channel count softly via PyAV if possible
    try:
        with av.open(str(input_path)) as container:
            audio_streams = [s for s in container.streams if s.type == "audio"]
            if not audio_streams:
                raise ValueError("Uploaded file does not contain an audio track.")
            original_channels = int(audio_streams[0].channels or 2)
    except ValueError:
        raise
    except Exception:
        pass

    decoded_ok = False
    if ffmpeg_bin:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-vn",
            "-t",
            str(max_duration_seconds),
            "-ac",
            "2",
            "-ar",
            str(target_sr),
            "-acodec",
            "pcm_s16le",
            str(output_wav_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and output_wav_path.exists() and output_wav_path.stat().st_size > 256:
            decoded_ok = True
            decoder_used = f"FFmpeg ({Path(ffmpeg_bin).name})"

    if not decoded_ok:
        # Fallback to PyAV pure in-process decode + resample
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=target_sr)
        chunks: list[np.ndarray] = []
        max_samples = int(max_duration_seconds * target_sr)
        collected = 0
        with av.open(str(input_path)) as container:
            audio_streams = [s for s in container.streams if s.type == "audio"]
            if not audio_streams:
                raise ValueError("Uploaded file does not contain an audio stream.")
            stream = audio_streams[0]
            original_channels = int(stream.channels or 2)
            for frame in container.decode(stream):
                for out_frame in resampler.resample(frame):
                    arr = out_frame.to_ndarray()  # (2, samples)
                    chunks.append(arr)
                    collected += arr.shape[-1]
                if collected >= max_samples:
                    break
        if not chunks:
            raise ValueError("Could not decode any audio samples from file.")
        stereo = np.concatenate(chunks, axis=-1)[:, :max_samples].astype(np.float32)
        sf.write(str(output_wav_path), stereo.T, target_sr, subtype="PCM_16")

    info = sf.info(str(output_wav_path))
    sr = int(info.samplerate)
    if info.frames == 0:
        raise ValueError("Decoded audio stream is empty.")
    if info.channels == 1:
        # Up-mix mono to stereo on disk (streamed) so every downstream stage sees 2 channels.
        tmp_stereo = output_wav_path.with_suffix(".stereo.wav")
        with sf.SoundFile(str(output_wav_path)) as src, sf.SoundFile(
            str(tmp_stereo), "w", samplerate=sr, channels=2, subtype="PCM_16"
        ) as dst:
            while True:
                block = src.read(1 << 18, dtype="float32", always_2d=True)
                if block.shape[0] == 0:
                    break
                dst.write(np.repeat(block, 2, axis=1))
        tmp_stereo.replace(output_wav_path)
        info = sf.info(str(output_wav_path))

    stereo_audio = BlockAudio(output_wav_path)
    duration = float(stereo_audio.frames) / float(sr)
    if duration < 0.25:
        raise ValueError("Audio clip is too short to analyze (< 0.25 seconds).")

    return DecodedMedia(
        wav_path=output_wav_path,
        audio=stereo_audio,
        sample_rate=sr,
        duration_seconds=duration,
        original_channels=original_channels,
        decoder_name=decoder_used,
        metadata=metadata,
    )


def compute_audio_stats(
    audio: np.ndarray | BlockAudio, num_peaks: int = 360
) -> tuple[float, float, float, list[float]]:
    """Return (rms_db, peak_db, total_energy, normalized_peaks). Accepts ndarray or BlockAudio."""
    if isinstance(audio, BlockAudio):
        mono = audio.mono()
    else:
        mono = np.mean(audio, axis=0) if audio.ndim == 2 else audio
    n = len(mono)
    if n == 0:
        return -96.0, -96.0, 0.0, [0.0] * num_peaks

    rms = float(np.sqrt(np.mean(np.square(mono, dtype=np.float64)) + 1e-12))
    peak = float(np.max(np.abs(mono)) + 1e-12)
    energy = float(np.sum(np.square(mono, dtype=np.float64)))
    rms_db = round(max(-96.0, 20.0 * math.log10(rms)), 2)
    peak_db = round(max(-96.0, 20.0 * math.log10(peak)), 2)

    bins = min(num_peaks, max(16, n // 64))
    edges = np.linspace(0, n, bins + 1, dtype=int)
    raw_peaks = [
        float(np.max(np.abs(mono[edges[i] : max(edges[i] + 1, edges[i + 1])])))
        for i in range(bins)
    ]
    max_p = max(raw_peaks) if raw_peaks else 1.0
    scale = max(max_p, 1e-4)
    norm_peaks = [round(min(1.0, p / scale), 4) for p in raw_peaks]
    return rms_db, peak_db, energy, norm_peaks
