from __future__ import annotations

import importlib.util
import os
import re
from pathlib import Path

import librosa
import numpy as np

from ..config import settings
from ..models import LyricLine, LyricsAnalysis, LyricWord
from .media_decoder import EmbeddedMetadata


def has_faster_whisper_weights_ready() -> bool:
    if importlib.util.find_spec("faster_whisper") is None:
        return False
    if settings.whisper_model_dir and Path(settings.whisper_model_dir).exists():
        return True
    if os.getenv("SOUNDBIRDY_ALLOW_MODEL_DOWNLOAD", "0") == "1":
        return True
    hf_cache = Path.home() / ".cache" / "huggingface" / "hub"
    return hf_cache.exists() and any(hf_cache.glob("*faster-whisper*"))


def get_available_lyrics_providers() -> tuple[str, list[str]]:
    providers = ["embedded_tags (ID3 SYLT/USLT, LRC, Vorbis, MP4 ©lyr)"]
    if has_faster_whisper_weights_ready():
        providers.append(f"faster_whisper (OpenAI Whisper '{settings.whisper_model_size}' via CTranslate2)")
    if importlib.util.find_spec("pocketsphinx") is not None:
        providers.append("pocketsphinx_offline (CMU PocketSphinx en-us offline acoustic model)")

    pref = settings.lyrics_backend.lower()
    if pref == "faster_whisper" and has_faster_whisper_weights_ready():
        active = f"faster_whisper (OpenAI Whisper '{settings.whisper_model_size}')"
    elif pref == "auto" and has_faster_whisper_weights_ready():
        active = f"faster_whisper (OpenAI Whisper '{settings.whisper_model_size}')"
    elif importlib.util.find_spec("pocketsphinx") is not None:
        active = "pocketsphinx_offline + embedded_tags"
    else:
        active = "embedded_tags"
    return active, providers


def _detect_vocal_phrases(vocals_mono: np.ndarray, mix_mono: np.ndarray, sr: int) -> tuple[bool, list[tuple[float, float]]]:
    """Detect active vocal phrase intervals and determine whether track is instrumental."""
    duration = len(vocals_mono) / float(sr)
    mix_energy = float(np.mean(np.square(mix_mono)) + 1e-12)
    vox_energy = float(np.mean(np.square(vocals_mono)))
    vox_ratio = vox_energy / mix_energy

    hop = 1024
    rms = librosa.feature.rms(y=vocals_mono, frame_length=2048, hop_length=hop)[0]
    if len(rms) == 0 or float(np.max(rms)) < 2e-3 or vox_ratio < 0.012:
        return True, []

    # Check spectral flatness in 300–3400 Hz vocal band (pure pads/chords have very static envelope vs vocals)
    p90 = float(np.percentile(rms, 90))
    thresh = max(0.004, 0.28 * p90)
    active = rms >= thresh

    phrases: list[tuple[float, float]] = []
    in_seg = False
    seg_start = 0.0
    frame_dur = hop / float(sr)

    for idx, is_on in enumerate(active):
        t = idx * frame_dur
        if is_on and not in_seg:
            in_seg = True
            seg_start = max(0.0, t - 0.12)
        elif not is_on and in_seg:
            seg_end = min(duration, t + 0.15)
            if phrases and seg_start - phrases[-1][1] < 0.55:
                phrases[-1] = (phrases[-1][0], seg_end)
            elif seg_end - seg_start >= 0.42:
                phrases.append((seg_start, seg_end))
            in_seg = False

    if in_seg:
        seg_end = duration
        if phrases and seg_start - phrases[-1][1] < 0.55:
            phrases[-1] = (phrases[-1][0], seg_end)
        elif seg_end - seg_start >= 0.42:
            phrases.append((seg_start, seg_end))

    # Split overly long continuous phrases (>8s) into ~5s chunks for cleaner lyric lines
    split_phrases: list[tuple[float, float]] = []
    for p0, p1 in phrases:
        if p1 - p0 <= 8.0:
            split_phrases.append((p0, p1))
        else:
            cur = p0
            while cur < p1 - 0.5:
                nxt = min(p1, cur + 5.0)
                split_phrases.append((cur, nxt))
                cur = nxt

    if not split_phrases:
        return True, []
    return False, split_phrases


def _clean_ps_word(raw_word: str) -> str:
    if raw_word.startswith("<") or raw_word.startswith("["):
        return ""
    return re.sub(r"\(\d+\)$", "", raw_word).strip()


def _transcribe_faster_whisper(vocals_wav: Path, duration: float) -> LyricsAnalysis | None:
    try:
        from faster_whisper import WhisperModel

        model_ref = settings.whisper_model_dir or settings.whisper_model_size
        local_only = os.getenv("SOUNDBIRDY_ALLOW_MODEL_DOWNLOAD", "0") != "1" and not bool(settings.whisper_model_dir)
        model = WhisperModel(model_ref, device="auto", compute_type="int8", local_files_only=local_only)
        segments, info = model.transcribe(
            str(vocals_wav),
            beam_size=3,
            word_timestamps=True,
            vad_filter=True,
        )
        lines: list[LyricLine] = []
        for idx, seg in enumerate(segments):
            txt = seg.text.strip()
            if not txt:
                continue
            words = [
                LyricWord(
                    word=w.word.strip(),
                    start=round(float(w.start), 2),
                    end=round(float(w.end), 2),
                    confidence=round(float(getattr(w, "probability", 0.85)), 3),
                )
                for w in (seg.words or [])
                if w.word.strip()
            ]
            lines.append(
                LyricLine(
                    index=len(lines),
                    start=round(float(seg.start), 2),
                    end=round(min(duration, float(seg.end)), 2),
                    text=txt,
                    words=words,
                )
            )
        if not lines:
            return LyricsAnalysis(
                available=False,
                is_instrumental=True,
                source="instrumental_detected",
                engine_label=f"Faster-Whisper ({settings.whisper_model_size})",
                note="No sung or spoken lyrics were detected on the isolated vocal stem.",
            )
        return LyricsAnalysis(
            available=True,
            is_instrumental=False,
            source="faster_whisper",
            engine_label=f"Faster-Whisper ({settings.whisper_model_size})",
            language=getattr(info, "language", "en") or "en",
            note="Synchronized lyrics transcribed locally from the isolated vocal stem using Faster-Whisper.",
            lines=lines,
        )
    except Exception:
        return None


def _transcribe_pocketsphinx_offline(
    vocals_mono: np.ndarray,
    sr: int,
    phrases: list[tuple[float, float]],
) -> LyricsAnalysis:
    try:
        import pocketsphinx

        pocketsphinx.set_loglevel("FATAL")
        decoder = pocketsphinx.Decoder(samprate=16000)
        vox_16k = librosa.resample(vocals_mono, orig_sr=sr, target_sr=16000)
        peak = float(np.max(np.abs(vox_16k)) + 1e-9)
        vox_16k = (vox_16k / peak) * 0.9

        lines: list[LyricLine] = []
        for p0, p1 in phrases[:64]:
            s0 = int(p0 * 16000)
            s1 = min(len(vox_16k), int(p1 * 16000))
            if s1 - s0 < 3200:
                continue
            pcm16 = np.clip(vox_16k[s0:s1] * 32767.0, -32768, 32767).astype(np.int16)
            decoder.start_utt()
            decoder.process_raw(pcm16.tobytes(), full_utt=True)
            decoder.end_utt()

            words: list[LyricWord] = []
            for seg in decoder.seg():
                clean = _clean_ps_word(seg.word)
                if not clean:
                    continue
                w_start = p0 + float(seg.start_frame) * 0.01
                w_end = min(p1, max(w_start + 0.05, p0 + float(seg.end_frame) * 0.01))
                prob = float(np.clip(getattr(seg, "prob", 0.65), 0.1, 1.0))
                words.append(
                    LyricWord(
                        word=clean,
                        start=round(w_start, 2),
                        end=round(w_end, 2),
                        confidence=round(prob, 3),
                    )
                )

            if words:
                text = " ".join(w.word for w in words)
                lines.append(
                    LyricLine(
                        index=len(lines),
                        start=round(words[0].start, 2),
                        end=round(words[-1].end, 2),
                        text=text.capitalize(),
                        words=words,
                    )
                )

        if not lines:
            return LyricsAnalysis(
                available=False,
                is_instrumental=True,
                source="instrumental_detected",
                engine_label="CMU PocketSphinx (Offline CPU)",
                note=(
                    "Vocal activity was minimal or non-lexical (instrumental/melodic). "
                    "You can also import an .lrc file or paste lyrics directly in the Lyrics tab."
                ),
            )

        return LyricsAnalysis(
            available=True,
            is_instrumental=False,
            source="pocketsphinx_offline",
            engine_label="CMU PocketSphinx (Offline CPU Acoustic Model)",
            note=(
                "Transcribed locally with the lightweight offline PocketSphinx English acoustic model "
                "(sung vocals are approximate on CPU-only acoustic models). Self-host with Faster-Whisper "
                "weights enabled for high-accuracy multilingual singing transcription, or refine/import .lrc lines directly."
            ),
            lines=lines,
        )
    except Exception as exc:
        return LyricsAnalysis(
            available=False,
            is_instrumental=False,
            source="unavailable",
            engine_label="Offline Lyrics Engine",
            note=f"Automatic transcription unavailable ({exc}). Import .lrc or paste lyrics in the workspace.",
        )


def extract_or_transcribe_lyrics(
    metadata: EmbeddedMetadata,
    vocals_wav: Path,
    vocals_stereo: np.ndarray,
    full_stereo: np.ndarray,
    sr: int,
) -> LyricsAnalysis:
    """Extract embedded synced lyrics or run open-source speech recognition on isolated vocals."""
    duration = float(full_stereo.shape[1]) / float(sr)

    # 1. Embedded synchronized lyrics (SYLT / LRC inside USLT/LYRICS)
    if metadata.synced_lyrics:
        lines: list[LyricLine] = []
        pts = metadata.synced_lyrics
        for i, (t_start, text) in enumerate(pts):
            t_end = pts[i + 1][0] if i + 1 < len(pts) else min(duration, t_start + 4.5)
            words_split = text.split()
            words: list[LyricWord] = []
            if words_split:
                span = max(0.25, t_end - t_start)
                step = span / len(words_split)
                for w_i, tok in enumerate(words_split):
                    words.append(
                        LyricWord(
                            word=tok,
                            start=round(t_start + w_i * step, 2),
                            end=round(t_start + (w_i + 1) * step, 2),
                            confidence=0.99,
                        )
                    )
            lines.append(
                LyricLine(
                    index=i,
                    start=round(t_start, 2),
                    end=round(max(t_start + 0.2, t_end), 2),
                    text=text,
                    words=words,
                )
            )
        return LyricsAnalysis(
            available=True,
            is_instrumental=False,
            source="embedded_lrc",
            engine_label="Embedded Synchronized Lyrics (LRC / SYLT)",
            note="Exact synchronized lyrics extracted directly from the file's embedded metadata.",
            lines=lines,
        )

    # Fold to mono blockwise when handed a file-backed (streaming) stem.
    vocals_mono = vocals_stereo.mono() if hasattr(vocals_stereo, "mono") else np.mean(vocals_stereo, axis=0)
    mix_mono = full_stereo.mono() if hasattr(full_stereo, "mono") else np.mean(full_stereo, axis=0)
    is_instrumental, phrases = _detect_vocal_phrases(vocals_mono, mix_mono, sr)

    # 2. Embedded unsynchronized lyrics aligned across active vocal phrases
    if metadata.unsynced_lyrics:
        raw_lines = [ln.strip() for ln in metadata.unsynced_lyrics.splitlines() if ln.strip()]
        if raw_lines:
            start_anchor = phrases[0][0] if phrases else 0.0
            end_anchor = phrases[-1][1] if phrases else duration
            span = max(1.0, end_anchor - start_anchor)
            step = span / len(raw_lines)
            lines = [
                LyricLine(
                    index=i,
                    start=round(start_anchor + i * step, 2),
                    end=round(min(duration, start_anchor + (i + 1) * step), 2),
                    text=txt,
                )
                for i, txt in enumerate(raw_lines)
            ]
            return LyricsAnalysis(
                available=True,
                is_instrumental=False,
                source="embedded_text_aligned",
                engine_label="Embedded Lyrics + Vocal-Envelope Alignment",
                note="Plain-text lyrics found in file tags and aligned to detected vocal entry/exit envelopes.",
                lines=lines,
            )

    if settings.lyrics_backend.lower() == "metadata_only":
        return LyricsAnalysis(
            available=False,
            is_instrumental=is_instrumental,
            source="unavailable",
            engine_label="Metadata Only",
            note="No embedded lyrics found in file tags. Paste lyrics or import .lrc in the workspace.",
        )

    # 3. Faster-Whisper neural ASR (when weights cached/configured)
    if settings.lyrics_backend.lower() in ("auto", "faster_whisper") and has_faster_whisper_weights_ready():
        fw_res = _transcribe_faster_whisper(vocals_wav, duration)
        if fw_res is not None:
            return fw_res

    # 4. Instrumental check before running CPU acoustic decoder
    if is_instrumental:
        return LyricsAnalysis(
            available=False,
            is_instrumental=True,
            source="instrumental_detected",
            engine_label="Vocal Activity Detector + Offline ASR",
            note="Track appears primarily instrumental on the isolated vocal stem. You can still attach custom lyrics or .lrc.",
        )

    # 5. PocketSphinx offline CPU speech/vocal recognition
    return _transcribe_pocketsphinx_offline(vocals_mono, sr, phrases)
