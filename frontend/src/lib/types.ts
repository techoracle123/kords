export type JobStatus = "queued" | "processing" | "completed" | "failed";
export type StemName = "original" | "vocals" | "drums" | "bass" | "other";
export type MixableStemName = "vocals" | "drums" | "bass" | "other";

export interface StemTrackInfo {
  name: StemName;
  label: string;
  url: string;
  download_url: string;
  rms_db: number;
  peak_db: number;
  energy_ratio: number;
  peaks: number[];
}

export interface KeyAnalysis {
  root: string;
  scale: "major" | "minor";
  name: string;
  relative_key: string;
  camelot: string;
  confidence: number;
  tuning_cents: number;
}

export interface TempoAnalysis {
  bpm: number;
  time_signature: string;
  beats: number[];
  downbeats: number[];
  confidence: number;
}

export interface ChordSegment {
  index: number;
  start: number;
  end: number;
  symbol: string;
  simple_symbol: string;
  root: string;
  quality: string;
  bass: string;
  roman: string;
  function: "tonic" | "subdominant" | "dominant" | "secondary" | "other";
  midi_notes: number[];
  note_names: string[];
  intervals: string[];
  confidence: number;
}

export interface LyricWord {
  word: string;
  start: number;
  end: number;
  confidence: number;
}

export interface LyricLine {
  index: number;
  start: number;
  end: number;
  text: string;
  words: LyricWord[];
}

export interface LyricsAnalysis {
  available: boolean;
  is_instrumental: boolean;
  source:
    | "embedded_lrc"
    | "embedded_text_aligned"
    | "faster_whisper"
    | "pocketsphinx_offline"
    | "instrumental_detected"
    | "unavailable"
    | "user_edited";
  engine_label: string;
  note: string;
  language: string;
  lines: LyricLine[];
}

export interface EngineProvenance {
  decoder: string;
  stem_engine: string;
  stem_engine_tier: "neural_gpu_or_cpu" | "dsp_cpu_lightweight";
  stem_note: string;
  harmony_engine: string;
  lyrics_engine: string;
  processing_seconds: number;
}

export interface AnalysisResult {
  job_id: string;
  title: string;
  original_filename: string;
  duration_seconds: number;
  sample_rate: number;
  channels: number;
  expires_at: number;
  retention_seconds: number;
  key: KeyAnalysis;
  tempo: TempoAnalysis;
  chords: ChordSegment[];
  lyrics: LyricsAnalysis;
  stems: Record<StemName, StemTrackInfo>;
  midi_export_url: string;
  lrc_export_url: string;
  bundle_export_url: string;
  provenance: EngineProvenance;
}

export interface JobResponse {
  job_id: string;
  status: JobStatus;
  stage: string;
  progress: number;
  created_at: number;
  expires_at: number;
  filename: string;
  error?: string | null;
  result?: AnalysisResult | null;
}

export interface ComponentHardwareSpec {
  component: string;
  active_provider: string;
  available_providers: string[];
  preferred_open_source_models: string[];
  license: string;
  min_cpu_ram: string;
  recommended_gpu: string;
  notes: string;
}

export interface SystemCapabilitiesResponse {
  app: string;
  architecture: string;
  retention_seconds: number;
  max_upload_mb: number;
  max_duration_seconds: number;
  supported_formats: string[];
  active_jobs_in_temp_storage: number;
  components: ComponentHardwareSpec[];
}

export interface SampleSongDescriptor {
  id: string;
  title: string;
  subtitle: string;
  bpm: number;
  key_hint: string;
  duration_seconds: number;
  description: string;
}

export interface StemChannelState {
  volume: number; // 0..1.25
  pan: number; // -1..1
  muted: boolean;
  solo: boolean;
}

export interface PracticeSettings {
  playbackRate: number;
  transposeSemitones: number;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  metronomeEnabled: boolean;
  chordDisplayMode: "extended" | "simple" | "roman";
  listenSource: "stems" | "original";
  stemMix: Record<MixableStemName, StemChannelState>;
}

export interface LocalSavedProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  hasCachedAudio: boolean;
  analysis: AnalysisResult;
  practice: PracticeSettings;
}
