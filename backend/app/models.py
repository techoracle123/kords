from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


JobStatus = Literal["queued", "processing", "completed", "failed"]
StemName = Literal["original", "vocals", "drums", "bass", "other"]


class StemTrackInfo(BaseModel):
    name: StemName
    label: str
    url: str
    download_url: str
    rms_db: float
    peak_db: float
    energy_ratio: float = Field(description="Relative energy share in 0..1")
    peaks: list[float] = Field(default_factory=list, description="Normalized 0..1 waveform peaks")


class KeyAnalysis(BaseModel):
    root: str
    scale: Literal["major", "minor"]
    name: str
    relative_key: str
    camelot: str
    confidence: float
    tuning_cents: float = 0.0


class TempoAnalysis(BaseModel):
    bpm: float
    time_signature: str = "4/4"
    beats: list[float] = Field(default_factory=list)
    downbeats: list[float] = Field(default_factory=list)
    confidence: float = 0.8


class ChordSegment(BaseModel):
    index: int
    start: float
    end: float
    symbol: str
    simple_symbol: str
    root: str
    quality: str
    bass: str
    roman: str
    function: Literal["tonic", "subdominant", "dominant", "secondary", "other"] = "other"
    midi_notes: list[int]
    note_names: list[str]
    intervals: list[str]
    confidence: float


class LyricWord(BaseModel):
    word: str
    start: float
    end: float
    confidence: float = 0.8


class LyricLine(BaseModel):
    index: int
    start: float
    end: float
    text: str
    words: list[LyricWord] = Field(default_factory=list)


class LyricsAnalysis(BaseModel):
    available: bool
    is_instrumental: bool = False
    source: Literal[
        "embedded_lrc",
        "embedded_text_aligned",
        "faster_whisper",
        "pocketsphinx_offline",
        "instrumental_detected",
        "unavailable",
    ]
    engine_label: str
    note: str = ""
    language: str = "en"
    lines: list[LyricLine] = Field(default_factory=list)


class EngineProvenance(BaseModel):
    decoder: str
    stem_engine: str
    stem_engine_tier: Literal["neural_gpu_or_cpu", "dsp_cpu_lightweight"]
    stem_note: str
    harmony_engine: str
    lyrics_engine: str
    processing_seconds: float


class AnalysisResult(BaseModel):
    job_id: str
    title: str
    original_filename: str
    duration_seconds: float
    sample_rate: int
    channels: int
    expires_at: float
    retention_seconds: int
    key: KeyAnalysis
    tempo: TempoAnalysis
    chords: list[ChordSegment]
    lyrics: LyricsAnalysis
    stems: dict[StemName, StemTrackInfo]
    midi_export_url: str
    lrc_export_url: str
    bundle_export_url: str
    provenance: EngineProvenance


class JobResponse(BaseModel):
    job_id: str
    status: JobStatus
    stage: str
    progress: int = Field(ge=0, le=100)
    created_at: float
    expires_at: float
    filename: str
    error: Optional[str] = None
    result: Optional[AnalysisResult] = None


class ComponentHardwareSpec(BaseModel):
    component: str
    active_provider: str
    available_providers: list[str]
    preferred_open_source_models: list[str]
    license: str
    min_cpu_ram: str
    recommended_gpu: str
    notes: str


class SystemCapabilitiesResponse(BaseModel):
    app: str = "Soundbirdy V1"
    architecture: str = "Account-free, database-free, local IndexedDB + stateless processing engine"
    retention_seconds: int
    max_upload_mb: int
    max_duration_seconds: float
    supported_formats: list[str]
    active_jobs_in_temp_storage: int
    components: list[ComponentHardwareSpec]


class SampleSongDescriptor(BaseModel):
    id: str
    title: str
    subtitle: str
    bpm: int
    key_hint: str
    duration_seconds: float
    description: str
