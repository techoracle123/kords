from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for Soundbirdy's stateless processing backend.

    By design:
    - No user database (PostgreSQL/MySQL/etc.)
    - No authentication or billing keys
    - Temporary filesystem storage with automatic TTL cleanup
    - Replaceable open-source AI/DSP engines
    """

    temp_dir: Path = Path(os.getenv("SOUNDBIRDY_TEMP_DIR", "/tmp/soundbirdy_jobs"))
    retention_seconds: int = int(os.getenv("SOUNDBIRDY_RETENTION_SECONDS", "3600"))
    cleanup_interval_seconds: int = int(os.getenv("SOUNDBIRDY_CLEANUP_INTERVAL_SECONDS", "180"))
    max_upload_mb: int = int(os.getenv("SOUNDBIRDY_MAX_UPLOAD_MB", "100"))
    max_duration_seconds: float = float(os.getenv("SOUNDBIRDY_MAX_DURATION_SECONDS", "900"))
    max_workers: int = int(os.getenv("SOUNDBIRDY_MAX_WORKERS", "2"))

    # Engine preferences: "auto" selects best locally-available open-source model
    # without making paid API calls or hanging on unreachable hosts.
    stem_backend: str = os.getenv("SOUNDBIRDY_STEM_BACKEND", "auto")  # auto | bs_roformer | demucs | dsp_repet_hpss
    lyrics_backend: str = os.getenv("SOUNDBIRDY_LYRICS_BACKEND", "auto")  # auto | faster_whisper | pocketsphinx | metadata_only
    whisper_model_dir: str = os.getenv("SOUNDBIRDY_WHISPER_MODEL_DIR", "")
    whisper_model_size: str = os.getenv("SOUNDBIRDY_WHISPER_MODEL_SIZE", "base")

    # Optional Redis URL used strictly for ephemeral job progress state (never user persistence)
    ephemeral_redis_url: str = os.getenv("SOUNDBIRDY_EPHEMERAL_REDIS_URL", "")
    cors_origins: str = os.getenv("SOUNDBIRDY_CORS_ORIGINS", "*")


settings = Settings()
