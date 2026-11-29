/**
 * Video editor project model. Shared by the main process (storage, validation, FFmpeg export)
 * and the renderer (timeline, preview). Everything here is plain JSON so a project file can be
 * saved, diffed and recovered. Bump PROJECT_SCHEMA_VERSION and add a migration in
 * `migrateProject` whenever the shape changes.
 */

export const PROJECT_SCHEMA_VERSION = 1;

/** Resolution of the audio waveform peaks the main process returns for the timeline. */
export const WAVEFORM_PEAKS_PER_SEC = 50;

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaAsset {
  id: string;
  /** Absolute path of the original file. Originals are never modified. */
  path: string;
  name: string;
  kind: MediaKind;
  durationSec: number; // 0 for still images
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Small JPEG data URL for the media library. */
  thumbnail?: string;
  /** Set when the file could not be found on open; the UI offers to relink it. */
  missing?: boolean;
  /** Recording this asset came from, if any. */
  recordingId?: string;
}

export type TrackKind = 'video' | 'overlay' | 'graphics' | 'captions' | 'voice' | 'music' | 'sfx';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export interface ClipCrop {
  left: number; // fractions of the source frame, 0..0.9
  top: number;
  right: number;
  bottom: number;
}

export interface ClipTransform {
  /** Centre of the clip as a fraction of the output frame (0.5, 0.5 = centred). */
  x: number;
  y: number;
  /** 1 = fit inside the output frame, keeping aspect ratio. */
  scale: number;
  rotation: number; // degrees, clockwise
  opacity: number; // 0..1
  crop: ClipCrop;
}

export interface ClipEffects {
  brightness: number; // -1..1, 0 = unchanged
  contrast: number; // 0..3, 1 = unchanged
  saturation: number; // 0..3, 1 = unchanged
  exposure: number; // -3..3 stops, 0 = unchanged
  sharpness: number; // 0..2, 0 = off
  blur: number; // 0..20, 0 = off
  fadeInSec: number;
  fadeOutSec: number;
}

export interface ClipAudio {
  volume: number; // 0..2 (1 = 100 %)
  muted: boolean;
  fadeInSec: number;
  fadeOutSec: number;
  denoise: boolean;
}

export type TextPreset = 'title' | 'lowerThird' | 'caption' | 'plain' | 'branding';

export interface TextStyle {
  fontFamily: string;
  fontSize: number; // pixels at the project's output height
  bold: boolean;
  italic: boolean;
  color: string; // #RRGGBB
  backgroundColor: string; // #RRGGBB
  backgroundOpacity: number; // 0..1, 0 = no box
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  align: 'left' | 'center' | 'right';
}

export interface TextContent {
  text: string;
  preset: TextPreset;
  style: TextStyle;
}

export type ClipKind = 'media' | 'text' | 'freeze';

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  /** Media clips and freeze frames reference an asset. */
  assetId?: string;
  /** Timeline position in seconds. */
  start: number;
  /** Source in/out points in seconds. For text clips and stills, `in` is 0 and `out` is the length. */
  in: number;
  out: number;
  speed: number; // 0.25..4
  reverse: boolean;
  transform: ClipTransform;
  effects: ClipEffects;
  audio: ClipAudio;
  /** Audio was moved to its own clip on an audio track ("detach audio"). */
  audioDetached: boolean;
  text?: TextContent;
  /** Source time captured by a freeze frame. */
  freezeAt?: number;
  name?: string;
}

export interface CaptionSegment {
  id: string;
  start: number;
  end: number;
  text: string;
}

export type CaptionPosition = 'bottom' | 'middle' | 'top';

export interface CaptionStyle {
  presetId: string;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  color: string;
  highlightColor: string; // used for *keywords*
  backgroundColor: string;
  backgroundOpacity: number;
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  position: CaptionPosition;
  align: 'left' | 'center' | 'right';
  marginV: number; // pixels at output height
  maxCharsPerLine: number;
  maxLines: number;
}

export interface CaptionTrackData {
  language: string; // ISO code or 'auto'
  segments: CaptionSegment[];
  style: CaptionStyle;
}

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3';

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  aspect: AspectRatio;
}

export interface ExportRecord {
  path: string;
  at: string;
  durationSec: number;
}

export interface EditorProject {
  schemaVersion: number;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: ProjectSettings;
  assets: MediaAsset[];
  tracks: Track[];
  clips: Clip[];
  captions: CaptionTrackData;
  sourceRecordingId?: string;
  exports: ExportRecord[];
}

/** Lightweight entry for recent-projects lists. */
export interface ProjectSummary {
  id: string;
  name: string;
  dir: string;
  updatedAt: string;
  durationSec: number;
  thumbnail?: string;
  sourceRecordingId?: string;
  exportCount: number;
  hasRecovery?: boolean;
}

export interface OpenedProject {
  project: EditorProject;
  dir: string;
  /** An autosave newer than the saved project exists. */
  recovery?: { savedAt: string };
}

// --- Export ---

export type ExportCodec = 'h264' | 'h265';
export type CaptionExportMode = 'none' | 'burn' | 'srt' | 'vtt' | 'burn+srt';

export interface ExportOptions {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  codec: ExportCodec;
  /** Use a detected hardware encoder for H.264 when available. */
  hardware: boolean;
  /** kbps; 0 = constant quality (CRF) */
  videoBitrateKbps: number;
  quality: 'high' | 'balanced' | 'small';
  audioBitrateKbps: number;
  captions: CaptionExportMode;
  /** Export only this range of the timeline (seconds). */
  range?: { start: number; end: number };
}

// --- Background jobs (export, transcription, downloads) ---

export type JobKind = 'export' | 'transcribe' | 'waveform' | 'download' | 'extract';
export type JobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface JobUpdate {
  id: string;
  kind: JobKind;
  status: JobStatus;
  progress: number; // 0..1, -1 = unknown
  etaSec?: number;
  message?: string;
  result?: unknown;
}

// --- Captions / speech-to-text ---

export type SttProvider = 'whisper-cpp' | 'cloud';

export interface CaptionsConfig {
  provider: SttProvider;
  whisperCliPath: string;
  whisperModel: string; // file name inside the models folder
  threads: number;
  cloudBaseUrl: string;
  cloudModel: string;
}

export interface CaptionsEngineStatus {
  config: CaptionsConfig;
  cliFound: boolean;
  modelsDir: string;
  installedModels: string[];
  cloudKeySet: boolean;
}

export interface TranscribeRequest {
  projectId: string;
  language: string;
  /** Re-transcribe only this timeline range (seconds). */
  range?: { start: number; end: number };
}

export interface WhisperModelInfo {
  file: string;
  label: string;
  sizeMb: number;
  multilingual: boolean;
}

export const WHISPER_MODELS: WhisperModelInfo[] = [
  { file: 'ggml-tiny.bin', label: 'Tiny (fastest, lowest accuracy)', sizeMb: 75, multilingual: true },
  { file: 'ggml-base.bin', label: 'Base (recommended for laptops)', sizeMb: 142, multilingual: true },
  { file: 'ggml-small.bin', label: 'Small (better accuracy, slower)', sizeMb: 466, multilingual: true },
  { file: 'ggml-medium.bin', label: 'Medium (best accuracy, needs a fast PC)', sizeMb: 1500, multilingual: true },
  { file: 'ggml-base.en.bin', label: 'Base English-only', sizeMb: 142, multilingual: false },
];

export const CAPTION_LANGUAGES: { code: string; label: string }[] = [
  { code: 'auto', label: 'Auto-detect' },
  { code: 'en', label: 'English' },
  { code: 'te', label: 'Telugu' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'ur', label: 'Urdu' },
  { code: 'pa', label: 'Punjabi' },
];
