/**
 * Validates and normalises project data coming from disk or from the renderer. Anything that
 * isn't a well-formed project throws; numbers are clamped to safe ranges so a hand-edited or
 * corrupted file can't produce absurd FFmpeg arguments.
 */
import { defaultCaptionStyle } from './captions';
import { createProject, defaultAudio, defaultEffects, defaultTransform } from './timeline';
import {
  CaptionSegment,
  CaptionStyle,
  Clip,
  EditorProject,
  MediaAsset,
  PROJECT_SCHEMA_VERSION,
  Track,
  TrackKind,
} from './types';

export class ProjectValidationError extends Error {}

const fail = (msg: string): never => {
  throw new ProjectValidationError(msg);
};

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(v: unknown, field: string, max = 2000, fallback?: string): string {
  if (typeof v === 'string') return v.slice(0, max);
  if (fallback !== undefined) return fallback;
  return fail(`${field} must be text`);
}

function num(v: unknown, min: number, max: number, fallback: number): number {
  const x = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(max, Math.max(min, x));
}

const bool = (v: unknown, fallback = false) => (typeof v === 'boolean' ? v : fallback);

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const color = (v: unknown, fallback: string) => (typeof v === 'string' && HEX.test(v) ? v.toUpperCase() : fallback);

/** Windows absolute path (C:\..., \\server\share) or POSIX absolute path. */
export function isAbsolutePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || /^\\\\[^\\]+\\[^\\]+/.test(p) || p.startsWith('/');
}

const TRACK_KINDS: readonly TrackKind[] = ['video', 'overlay', 'graphics', 'captions', 'voice', 'music', 'sfx'];

function asset(v: unknown): MediaAsset {
  if (!isObj(v)) return fail('Invalid media entry');
  const path = str(v.path, 'media path', 4096);
  if (!isAbsolutePath(path)) fail(`Media path must be absolute: ${path}`);
  return {
    id: str(v.id, 'media id', 100),
    path,
    name: str(v.name, 'media name', 300, path.split(/[\\/]/).pop() || 'media'),
    kind: oneOf(v.kind, ['video', 'audio', 'image'] as const, 'video'),
    durationSec: num(v.durationSec, 0, 24 * 3600, 0),
    width: v.width === undefined ? undefined : num(v.width, 1, 16384, 1920),
    height: v.height === undefined ? undefined : num(v.height, 1, 16384, 1080),
    fps: v.fps === undefined ? undefined : num(v.fps, 1, 240, 30),
    hasVideo: bool(v.hasVideo, v.kind !== 'audio'),
    hasAudio: bool(v.hasAudio),
    thumbnail: typeof v.thumbnail === 'string' && v.thumbnail.startsWith('data:image/') ? v.thumbnail.slice(0, 400_000) : undefined,
    missing: bool(v.missing),
    recordingId: typeof v.recordingId === 'string' ? v.recordingId.slice(0, 100) : undefined,
  };
}

function track(v: unknown): Track {
  if (!isObj(v)) return fail('Invalid track');
  return {
    id: str(v.id, 'track id', 100),
    kind: oneOf(v.kind, TRACK_KINDS, 'overlay'),
    name: str(v.name, 'track name', 80, 'Track'),
    muted: bool(v.muted),
    hidden: bool(v.hidden),
    locked: bool(v.locked),
  };
}

function clip(v: unknown, trackIds: Set<string>, assetIds: Set<string>): Clip {
  if (!isObj(v)) return fail('Invalid clip');
  const kind = oneOf(v.kind, ['media', 'text', 'freeze'] as const, 'media');
  const trackId = str(v.trackId, 'clip track', 100);
  if (!trackIds.has(trackId)) fail('Clip refers to an unknown track');
  const assetId = typeof v.assetId === 'string' ? v.assetId : undefined;
  if (kind !== 'text' && (!assetId || !assetIds.has(assetId))) fail('Clip refers to unknown media');
  const t = isObj(v.transform) ? v.transform : {};
  const crop = isObj(t.crop) ? t.crop : {};
  const fx = isObj(v.effects) ? v.effects : {};
  const au = isObj(v.audio) ? v.audio : {};
  const dt = defaultTransform();
  const de = defaultEffects();
  const da = defaultAudio();
  const inPt = num(v.in, 0, 24 * 3600, 0);
  const out = num(v.out, inPt + 0.05, 24 * 3600, inPt + 5);
  const c: Clip = {
    id: str(v.id, 'clip id', 100),
    trackId,
    kind,
    assetId: kind === 'text' ? undefined : assetId,
    start: num(v.start, 0, 24 * 3600, 0),
    in: inPt,
    out,
    speed: num(v.speed, 0.25, 4, 1),
    reverse: bool(v.reverse),
    transform: {
      x: num(t.x, -1, 2, dt.x),
      y: num(t.y, -1, 2, dt.y),
      scale: num(t.scale, 0.05, 10, 1),
      rotation: num(t.rotation, -360, 360, 0),
      opacity: num(t.opacity, 0, 1, 1),
      crop: {
        left: num(crop.left, 0, 0.9, 0),
        top: num(crop.top, 0, 0.9, 0),
        right: num(crop.right, 0, 0.9, 0),
        bottom: num(crop.bottom, 0, 0.9, 0),
      },
    },
    effects: {
      brightness: num(fx.brightness, -1, 1, de.brightness),
      contrast: num(fx.contrast, 0, 3, de.contrast),
      saturation: num(fx.saturation, 0, 3, de.saturation),
      exposure: num(fx.exposure, -3, 3, de.exposure),
      sharpness: num(fx.sharpness, 0, 2, de.sharpness),
      blur: num(fx.blur, 0, 20, de.blur),
      fadeInSec: num(fx.fadeInSec, 0, 30, 0),
      fadeOutSec: num(fx.fadeOutSec, 0, 30, 0),
    },
    audio: {
      volume: num(au.volume, 0, 2, da.volume),
      muted: bool(au.muted),
      fadeInSec: num(au.fadeInSec, 0, 30, 0),
      fadeOutSec: num(au.fadeOutSec, 0, 30, 0),
      denoise: bool(au.denoise),
    },
    audioDetached: bool(v.audioDetached),
    freezeAt: v.freezeAt === undefined ? undefined : num(v.freezeAt, 0, 24 * 3600, 0),
    name: typeof v.name === 'string' ? v.name.slice(0, 200) : undefined,
  };
  if (kind === 'text') {
    const tx = isObj(v.text) ? v.text : fail('Text clip has no text');
    const st = isObj(tx.style) ? tx.style : {};
    c.text = {
      text: str(tx.text, 'text', 2000, ''),
      preset: oneOf(tx.preset, ['title', 'lowerThird', 'caption', 'plain', 'branding'] as const, 'plain'),
      style: {
        fontFamily: str(st.fontFamily, 'font', 80, 'Segoe UI'),
        fontSize: num(st.fontSize, 6, 400, 56),
        bold: bool(st.bold, true),
        italic: bool(st.italic),
        color: color(st.color, '#FFFFFF'),
        backgroundColor: color(st.backgroundColor, '#000000'),
        backgroundOpacity: num(st.backgroundOpacity, 0, 1, 0),
        outlineColor: color(st.outlineColor, '#000000'),
        outlineWidth: num(st.outlineWidth, 0, 20, 2),
        shadow: num(st.shadow, 0, 20, 1),
        align: oneOf(st.align, ['left', 'center', 'right'] as const, 'center'),
      },
    };
  }
  return c;
}

function captionStyle(v: unknown): CaptionStyle {
  const d = defaultCaptionStyle();
  if (!isObj(v)) return d;
  return {
    presetId: str(v.presetId, 'preset', 40, d.presetId),
    fontFamily: str(v.fontFamily, 'font', 80, d.fontFamily),
    fontSize: num(v.fontSize, 8, 200, d.fontSize),
    bold: bool(v.bold, d.bold),
    color: color(v.color, d.color),
    highlightColor: color(v.highlightColor, d.highlightColor),
    backgroundColor: color(v.backgroundColor, d.backgroundColor),
    backgroundOpacity: num(v.backgroundOpacity, 0, 1, d.backgroundOpacity),
    outlineColor: color(v.outlineColor, d.outlineColor),
    outlineWidth: num(v.outlineWidth, 0, 20, d.outlineWidth),
    shadow: num(v.shadow, 0, 20, d.shadow),
    position: oneOf(v.position, ['bottom', 'middle', 'top'] as const, d.position),
    align: oneOf(v.align, ['left', 'center', 'right'] as const, d.align),
    marginV: num(v.marginV, 0, 1000, d.marginV),
    maxCharsPerLine: num(v.maxCharsPerLine, 10, 120, d.maxCharsPerLine),
    maxLines: num(v.maxLines, 1, 4, d.maxLines),
  };
}

function segment(v: unknown): CaptionSegment {
  if (!isObj(v)) return fail('Invalid caption');
  const start = num(v.start, 0, 24 * 3600, 0);
  return {
    id: str(v.id, 'caption id', 100),
    start,
    end: num(v.end, start + 0.05, 24 * 3600, start + 2),
    text: str(v.text, 'caption text', 2000, ''),
  };
}

/** Upgrades older project files in place. Add a case per schema bump. */
export function migrateProject(raw: Record<string, any>): Record<string, any> {
  const version = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 0;
  if (version > PROJECT_SCHEMA_VERSION) {
    fail('This project was saved by a newer version of KLH Lecture Studio. Please update the app.');
  }
  // version 0 -> 1: no structural change, only the version field was introduced
  return { ...raw, schemaVersion: PROJECT_SCHEMA_VERSION };
}

export function validateProject(input: unknown): EditorProject {
  if (!isObj(input)) return fail('Project data is not an object');
  const raw = migrateProject(input);
  const base = createProject('x');
  const assets = (Array.isArray(raw.assets) ? raw.assets : []).slice(0, 2000).map(asset);
  const tracks = (Array.isArray(raw.tracks) ? raw.tracks : []).slice(0, 50).map(track);
  if (!tracks.length) fail('Project has no tracks');
  const trackIds = new Set(tracks.map((t) => t.id));
  const assetIds = new Set(assets.map((a) => a.id));
  if (trackIds.size !== tracks.length) fail('Duplicate track ids');
  const clips = (Array.isArray(raw.clips) ? raw.clips : []).slice(0, 5000).map((c: unknown) => clip(c, trackIds, assetIds));
  const caps = isObj(raw.captions) ? raw.captions : {};
  const s = isObj(raw.settings) ? raw.settings : {};
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: str(raw.id, 'project id', 100),
    name: str(raw.name, 'project name', 120, 'Untitled Project').trim() || 'Untitled Project',
    createdAt: str(raw.createdAt, 'createdAt', 40, base.createdAt),
    updatedAt: str(raw.updatedAt, 'updatedAt', 40, base.updatedAt),
    settings: {
      width: Math.round(num(s.width, 160, 7680, 1920) / 2) * 2,
      height: Math.round(num(s.height, 120, 4320, 1080) / 2) * 2,
      fps: num(s.fps, 1, 120, 30),
      aspect: oneOf(s.aspect, ['16:9', '9:16', '1:1', '4:3'] as const, '16:9'),
    },
    assets,
    tracks,
    clips,
    captions: {
      language: str(caps.language, 'language', 10, 'en'),
      segments: (Array.isArray(caps.segments) ? caps.segments : []).slice(0, 20000).map(segment),
      style: captionStyle(caps.style),
    },
    sourceRecordingId: typeof raw.sourceRecordingId === 'string' ? raw.sourceRecordingId.slice(0, 100) : undefined,
    exports: (Array.isArray(raw.exports) ? raw.exports : [])
      .filter(isObj)
      .slice(-200)
      .map((e: any) => ({ path: str(e.path, 'export path', 4096, ''), at: str(e.at, 'export time', 40, ''), durationSec: num(e.durationSec, 0, 1e6, 0) })),
  };
}
