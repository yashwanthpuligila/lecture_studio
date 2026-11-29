/**
 * Pure, immutable timeline operations. Every function returns a new project and never mutates
 * its input, which is what makes undo/redo a matter of keeping old snapshots.
 */
import {
  Clip,
  ClipAudio,
  ClipEffects,
  ClipTransform,
  EditorProject,
  MediaAsset,
  PROJECT_SCHEMA_VERSION,
  ProjectSettings,
  TextContent,
  TextPreset,
  TextStyle,
  Track,
  TrackKind,
} from './types';
import { defaultCaptionStyle } from './captions';

export const MIN_CLIP_SEC = 0.1;

let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

// --- Defaults -------------------------------------------------------------------------------

export const defaultTransform = (): ClipTransform => ({
  x: 0.5,
  y: 0.5,
  scale: 1,
  rotation: 0,
  opacity: 1,
  crop: { left: 0, top: 0, right: 0, bottom: 0 },
});

export const defaultEffects = (): ClipEffects => ({
  brightness: 0,
  contrast: 1,
  saturation: 1,
  exposure: 0,
  sharpness: 0,
  blur: 0,
  fadeInSec: 0,
  fadeOutSec: 0,
});

export const defaultAudio = (): ClipAudio => ({ volume: 1, muted: false, fadeInSec: 0, fadeOutSec: 0, denoise: false });

export function defaultTextStyle(preset: TextPreset, outputHeight = 1080): TextStyle {
  const k = outputHeight / 1080;
  const base: TextStyle = {
    fontFamily: 'Segoe UI',
    fontSize: Math.round(56 * k),
    bold: true,
    italic: false,
    color: '#FFFFFF',
    backgroundColor: '#000000',
    backgroundOpacity: 0,
    outlineColor: '#000000',
    outlineWidth: 2,
    shadow: 1,
    align: 'center',
  };
  switch (preset) {
    case 'title':
      return { ...base, fontSize: Math.round(84 * k), outlineWidth: 3 };
    case 'lowerThird':
      return { ...base, fontSize: Math.round(40 * k), align: 'left', backgroundColor: '#6366F1', backgroundOpacity: 0.9, outlineWidth: 0, shadow: 0 };
    case 'branding':
      return { ...base, fontSize: Math.round(32 * k), bold: false, backgroundColor: '#0B0D12', backgroundOpacity: 0.6, outlineWidth: 0, shadow: 0 };
    default:
      return base;
  }
}

/** Default placement of a new text clip, as a fraction of the frame. */
export function textPresetPosition(preset: TextPreset): { x: number; y: number } {
  switch (preset) {
    case 'lowerThird':
      return { x: 0.06, y: 0.8 }; // left-aligned text: x is the left edge
    case 'branding':
      return { x: 0.86, y: 0.08 };
    default:
      return { x: 0.5, y: 0.5 };
  }
}

export const DEFAULT_TRACKS: { kind: TrackKind; name: string }[] = [
  { kind: 'video', name: 'Main Video' },
  { kind: 'overlay', name: 'Overlay Video' },
  { kind: 'graphics', name: 'Images & Text' },
  { kind: 'captions', name: 'Captions' },
  { kind: 'voice', name: 'Voice' },
  { kind: 'music', name: 'Music' },
  { kind: 'sfx', name: 'Sound Effects' },
];

export function createProject(name: string, settings?: Partial<ProjectSettings>): EditorProject {
  const now = new Date().toISOString();
  const s: ProjectSettings = { width: 1920, height: 1080, fps: 30, aspect: '16:9', ...settings };
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: uid('prj'),
    name: name.trim() || 'Untitled Project',
    createdAt: now,
    updatedAt: now,
    settings: s,
    assets: [],
    tracks: DEFAULT_TRACKS.map((t) => ({ id: uid('trk'), kind: t.kind, name: t.name, muted: false, hidden: false, locked: false })),
    clips: [],
    captions: { language: 'en', segments: [], style: defaultCaptionStyle() },
    exports: [],
  };
}

// --- Geometry --------------------------------------------------------------------------------

export const clipDuration = (c: Clip) => (c.out - c.in) / c.speed;
export const clipEnd = (c: Clip) => c.start + clipDuration(c);

/** Source media time shown at timeline time `t` (clamped to the clip). */
export function sourceTimeAt(c: Clip, t: number): number {
  const local = Math.min(Math.max(t - c.start, 0), clipDuration(c)) * c.speed;
  if (c.kind === 'freeze') return c.freezeAt ?? c.in;
  return c.reverse ? c.out - local : c.in + local;
}

export function projectDuration(p: EditorProject): number {
  let end = 0;
  for (const c of p.clips) end = Math.max(end, clipEnd(c));
  for (const s of p.captions.segments) end = Math.max(end, s.end);
  return round(end);
}

export const isAudioTrack = (k: TrackKind) => k === 'voice' || k === 'music' || k === 'sfx';
export const isVisualTrack = (k: TrackKind) => k === 'video' || k === 'overlay' || k === 'graphics';

/** Which tracks can hold this kind of content. */
export function trackAccepts(track: Track, content: { asset?: MediaAsset; text?: boolean }): boolean {
  if (track.kind === 'captions') return false;
  if (content.text) return track.kind === 'graphics' || track.kind === 'overlay';
  const a = content.asset;
  if (!a) return false;
  if (isAudioTrack(track.kind)) return a.hasAudio;
  if (a.kind === 'image') return track.kind === 'graphics' || track.kind === 'overlay' || track.kind === 'video';
  return a.hasVideo && isVisualTrack(track.kind);
}

export const findTrack = (p: EditorProject, id: string) => p.tracks.find((t) => t.id === id);
export const findClip = (p: EditorProject, id: string) => p.clips.find((c) => c.id === id);
export const findAsset = (p: EditorProject, id?: string) => (id ? p.assets.find((a) => a.id === id) : undefined);

/** First track of a kind, used for "add to timeline" without a drop target. */
export const firstTrack = (p: EditorProject, kind: TrackKind) => p.tracks.find((t) => t.kind === kind);

/** Default track for an asset dropped without an explicit target. */
export function defaultTrackFor(p: EditorProject, asset: MediaAsset): Track | undefined {
  if (asset.kind === 'audio') return firstTrack(p, 'music') ?? p.tracks.find((t) => isAudioTrack(t.kind));
  if (asset.kind === 'image') return firstTrack(p, 'graphics');
  const main = firstTrack(p, 'video');
  return main;
}

export const trackEnd = (p: EditorProject, trackId: string) =>
  p.clips.filter((c) => c.trackId === trackId).reduce((m, c) => Math.max(m, clipEnd(c)), 0);

function touch(p: EditorProject, patch: Partial<EditorProject>): EditorProject {
  return { ...p, ...patch, updatedAt: new Date().toISOString() };
}

const mapClips = (p: EditorProject, ids: Set<string>, fn: (c: Clip) => Clip) =>
  touch(p, { clips: p.clips.map((c) => (ids.has(c.id) ? fn(c) : c)) });

const lockedTrackIds = (p: EditorProject) => new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));

// --- Assets ---------------------------------------------------------------------------------

export function addAssets(p: EditorProject, assets: MediaAsset[]): EditorProject {
  const known = new Set(p.assets.map((a) => a.path.toLowerCase()));
  const fresh = assets.filter((a) => !known.has(a.path.toLowerCase()));
  return fresh.length ? touch(p, { assets: [...p.assets, ...fresh] }) : p;
}

/** Removes an asset and every clip that uses it. */
export function removeAsset(p: EditorProject, assetId: string): EditorProject {
  return touch(p, {
    assets: p.assets.filter((a) => a.id !== assetId),
    clips: p.clips.filter((c) => c.assetId !== assetId),
  });
}

export function relinkAsset(p: EditorProject, assetId: string, updated: MediaAsset): EditorProject {
  return touch(p, { assets: p.assets.map((a) => (a.id === assetId ? { ...updated, id: assetId, missing: false } : a)) });
}

// --- Clip creation ---------------------------------------------------------------------------

const STILL_DEFAULT_SEC = 5;

/** A video placed on an audio track contributes only its sound (see exportGraph/preview). */
export function makeMediaClip(asset: MediaAsset, trackId: string, start: number): Clip {
  const length = asset.kind === 'image' ? STILL_DEFAULT_SEC : Math.max(MIN_CLIP_SEC, asset.durationSec);
  return {
    id: uid('clp'),
    trackId,
    kind: 'media',
    assetId: asset.id,
    start: round(Math.max(0, start)),
    in: 0,
    out: round(length),
    speed: 1,
    reverse: false,
    transform: defaultTransform(),
    effects: defaultEffects(),
    audio: defaultAudio(),
    audioDetached: false,
    name: asset.name,
  };
}

export function makeTextClip(preset: TextPreset, text: string, trackId: string, start: number, outputHeight = 1080, length = 5): Clip {
  const pos = textPresetPosition(preset);
  const content: TextContent = { text, preset, style: defaultTextStyle(preset, outputHeight) };
  return {
    id: uid('clp'),
    trackId,
    kind: 'text',
    start: round(Math.max(0, start)),
    in: 0,
    out: length,
    speed: 1,
    reverse: false,
    transform: { ...defaultTransform(), x: pos.x, y: pos.y },
    effects: { ...defaultEffects(), fadeInSec: 0.3, fadeOutSec: 0.3 },
    audio: defaultAudio(),
    audioDetached: false,
    text: content,
    name: text.slice(0, 40),
  };
}

export function addClip(p: EditorProject, clip: Clip): EditorProject {
  const track = findTrack(p, clip.trackId);
  if (!track || track.locked) return p;
  return touch(p, { clips: [...p.clips, clip] });
}

/** Adds an asset to the timeline at `start` (defaults to the end of its default track). */
export function addAssetToTimeline(p: EditorProject, assetId: string, trackId?: string, start?: number): { project: EditorProject; clipId?: string } {
  const asset = findAsset(p, assetId);
  if (!asset) return { project: p };
  const track = trackId ? findTrack(p, trackId) : defaultTrackFor(p, asset);
  if (!track || track.locked || !trackAccepts(track, { asset })) return { project: p };
  const clip = makeMediaClip(asset, track.id, start ?? trackEnd(p, track.id));
  return { project: addClip(p, clip), clipId: clip.id };
}

// --- Editing operations ----------------------------------------------------------------------

/**
 * Moves clips by `delta` seconds and optionally onto another track. Clips on locked tracks, and
 * moves onto tracks that can't hold the clip, are ignored.
 */
export function moveClips(p: EditorProject, ids: string[], delta: number, targetTrackId?: string): EditorProject {
  const locked = lockedTrackIds(p);
  const target = targetTrackId ? findTrack(p, targetTrackId) : undefined;
  const set = new Set(ids.filter((id) => {
    const c = findClip(p, id);
    return c && !locked.has(c.trackId);
  }));
  if (!set.size) return p;
  // Never move any clip before 0: shift the whole group by the same clamped amount
  const minStart = Math.min(...p.clips.filter((c) => set.has(c.id)).map((c) => c.start));
  const d = Math.max(delta, -minStart);
  return mapClips(p, set, (c) => {
    let trackId = c.trackId;
    if (target && !target.locked && set.size === 1) {
      const ok = c.kind === 'text' ? trackAccepts(target, { text: true }) : trackAccepts(target, { asset: findAsset(p, c.assetId) });
      if (ok) trackId = target.id;
    }
    return { ...c, start: round(c.start + d), trackId };
  });
}

/** Maximum source length a clip may extend to. Stills and text can be any length. */
function sourceLimit(p: EditorProject, c: Clip): number {
  if (c.kind !== 'media') return Infinity;
  const a = findAsset(p, c.assetId);
  if (!a || a.kind === 'image') return Infinity;
  return a.durationSec;
}

/** Drags a clip edge to timeline time `t`. */
export function trimClip(p: EditorProject, id: string, edge: 'start' | 'end', t: number): EditorProject {
  const c = findClip(p, id);
  if (!c || lockedTrackIds(p).has(c.trackId)) return p;
  const limit = sourceLimit(p, c);
  const fixedSource = c.kind !== 'media' || findAsset(p, c.assetId)?.kind === 'image';
  let next: Clip = c;

  if (edge === 'end') {
    const newDur = Math.max(MIN_CLIP_SEC, t - c.start);
    if (fixedSource) next = { ...c, out: round(c.in + newDur * c.speed) };
    else if (c.reverse) next = { ...c, in: round(Math.max(0, c.out - newDur * c.speed)) };
    else next = { ...c, out: round(Math.min(limit, c.in + newDur * c.speed)) };
  } else {
    const end = clipEnd(c);
    const newStart = Math.min(Math.max(0, t), end - MIN_CLIP_SEC);
    const deltaSrc = (newStart - c.start) * c.speed;
    if (fixedSource) {
      next = { ...c, start: round(newStart), out: round(c.out - deltaSrc) };
    } else if (c.reverse) {
      const out = Math.min(limit, c.out - deltaSrc);
      next = { ...c, out: round(out), start: round(c.start + (c.out - out) / c.speed) };
    } else {
      const inPt = Math.max(0, c.in + deltaSrc);
      next = { ...c, in: round(inPt), start: round(c.start + (inPt - c.in) / c.speed) };
    }
  }
  if (next.out - next.in < MIN_CLIP_SEC * next.speed) return p;
  return mapClips(p, new Set([id]), () => next);
}

/** Splits one clip at timeline time `t`. Returns the same project if `t` is not inside it. */
export function splitClip(p: EditorProject, id: string, t: number): EditorProject {
  const c = findClip(p, id);
  if (!c || lockedTrackIds(p).has(c.trackId)) return p;
  if (t <= c.start + MIN_CLIP_SEC / 2 || t >= clipEnd(c) - MIN_CLIP_SEC / 2) return p;
  const src = round(sourceTimeAt(c, t));
  let left: Clip;
  let right: Clip;
  if (c.kind === 'media' && !c.reverse) {
    left = { ...c, out: src };
    right = { ...c, id: uid('clp'), in: src, start: round(t) };
  } else if (c.kind === 'media' && c.reverse) {
    left = { ...c, in: src };
    right = { ...c, id: uid('clp'), out: src, start: round(t) };
  } else {
    const leftLen = (t - c.start) * c.speed;
    left = { ...c, out: round(c.in + leftLen) };
    right = { ...c, id: uid('clp'), in: 0, out: round(c.out - c.in - leftLen), start: round(t) };
  }
  left = { ...left, effects: { ...left.effects, fadeOutSec: 0 }, audio: { ...left.audio, fadeOutSec: 0 } };
  right = { ...right, effects: { ...right.effects, fadeInSec: 0 }, audio: { ...right.audio, fadeInSec: 0 } };
  const idx = p.clips.findIndex((x) => x.id === id);
  const clips = [...p.clips];
  clips.splice(idx, 1, left, right);
  return touch(p, { clips });
}

/** Splits every clip under the playhead (or only the given ones). */
export function splitAt(p: EditorProject, t: number, ids?: string[]): EditorProject {
  const targets = (ids?.length ? p.clips.filter((c) => ids.includes(c.id)) : p.clips).filter((c) => c.start < t && clipEnd(c) > t);
  return targets.reduce((acc, c) => splitClip(acc, c.id, t), p);
}

/** Deletes clips. With `ripple`, later clips on the same track close the gap. */
export function deleteClips(p: EditorProject, ids: string[], ripple = false): EditorProject {
  const locked = lockedTrackIds(p);
  const doomed = p.clips.filter((c) => ids.includes(c.id) && !locked.has(c.trackId));
  if (!doomed.length) return p;
  let clips = p.clips.filter((c) => !doomed.includes(c));
  if (ripple) {
    for (const d of doomed.sort((a, b) => b.start - a.start)) {
      const len = clipDuration(d);
      clips = clips.map((c) => (c.trackId === d.trackId && c.start >= clipEnd(d) - 1e-6 ? { ...c, start: round(c.start - len) } : c));
    }
  }
  return touch(p, { clips });
}

/** Duplicates clips and places each copy right after the original on its track. */
export function duplicateClips(p: EditorProject, ids: string[]): { project: EditorProject; newIds: string[] } {
  const locked = lockedTrackIds(p);
  const newIds: string[] = [];
  let next = p;
  for (const id of ids) {
    const c = findClip(next, id);
    if (!c || locked.has(c.trackId)) continue;
    const copy: Clip = { ...structuredCloneSafe(c), id: uid('clp'), start: round(Math.max(clipEnd(c), trackEnd(next, c.trackId))) };
    newIds.push(copy.id);
    next = touch(next, { clips: [...next.clips, copy] });
  }
  return { project: next, newIds };
}

/** Joins two neighbouring pieces of the same source back into one clip. */
export function mergeClips(p: EditorProject, ids: string[]): EditorProject {
  const sel = p.clips.filter((c) => ids.includes(c.id)).sort((a, b) => a.start - b.start);
  if (sel.length !== 2) return p;
  const [a, b] = sel;
  const contiguous =
    a.kind === 'media' && b.kind === 'media' &&
    a.trackId === b.trackId && a.assetId === b.assetId &&
    a.speed === b.speed && !a.reverse && !b.reverse &&
    Math.abs(a.out - b.in) < 0.01 && Math.abs(clipEnd(a) - b.start) < 0.01;
  if (!contiguous || lockedTrackIds(p).has(a.trackId)) return p;
  const merged: Clip = { ...a, out: b.out, effects: { ...a.effects, fadeOutSec: b.effects.fadeOutSec }, audio: { ...a.audio, fadeOutSec: b.audio.fadeOutSec } };
  return touch(p, { clips: p.clips.filter((c) => c.id !== b.id).map((c) => (c.id === a.id ? merged : c)) });
}

export const canMerge = (p: EditorProject, ids: string[]) => mergeClips(p, ids) !== p;

type DeepPartial<T> = { [K in keyof T]?: NonNullable<T[K]> extends object ? DeepPartial<NonNullable<T[K]>> : T[K] };
export type ClipPatch = DeepPartial<Omit<Clip, 'id'>>;

function mergeDeep<T>(base: T, patch: any): T {
  if (patch === undefined || patch === null || typeof patch !== 'object' || Array.isArray(patch)) return (patch ?? base) as T;
  const out: any = { ...(base as any) };
  for (const k of Object.keys(patch)) out[k] = mergeDeep((base as any)?.[k], patch[k]);
  return out;
}

/** Updates clip properties (speed changes keep the source range and change the timeline length). */
export function updateClips(p: EditorProject, ids: string[], patch: ClipPatch): EditorProject {
  const locked = lockedTrackIds(p);
  const set = new Set(ids.filter((id) => {
    const c = findClip(p, id);
    return c && !locked.has(c.trackId);
  }));
  if (!set.size) return p;
  return mapClips(p, set, (c) => {
    const next = mergeDeep(c, patch) as Clip;
    next.speed = Math.min(4, Math.max(0.25, next.speed));
    return next;
  });
}

/** Copies a video clip's sound to the first voice track and silences it on the video. */
export function detachAudio(p: EditorProject, id: string): { project: EditorProject; audioClipId?: string } {
  const c = findClip(p, id);
  const asset = findAsset(p, c?.assetId);
  const voice = p.tracks.find((t) => isAudioTrack(t.kind) && !t.locked);
  if (!c || !asset?.hasAudio || c.audioDetached || !voice || isAudioTrack(findTrack(p, c.trackId)!.kind)) return { project: p };
  const audioClip: Clip = { ...structuredCloneSafe(c), id: uid('clp'), trackId: voice.id, audioDetached: false };
  const next = touch(p, {
    clips: [...p.clips.map((x) => (x.id === id ? { ...x, audioDetached: true } : x)), audioClip],
  });
  return { project: next, audioClipId: audioClip.id };
}

/** Inserts a still of the frame at `t` for `holdSec`, pushing later clips on that track right. */
export function freezeFrame(p: EditorProject, id: string, t: number, holdSec = 2): EditorProject {
  const c = findClip(p, id);
  const asset = findAsset(p, c?.assetId);
  if (!c || c.kind !== 'media' || asset?.kind !== 'video' || t < c.start || t > clipEnd(c)) return p;
  if (lockedTrackIds(p).has(c.trackId)) return p;
  const at = round(sourceTimeAt(c, t));
  let next = splitClip(p, id, t);
  next = touch(next, {
    clips: next.clips.map((x) => (x.trackId === c.trackId && x.start >= t - 1e-6 ? { ...x, start: round(x.start + holdSec) } : x)),
  });
  const freeze: Clip = {
    ...structuredCloneSafe(c),
    id: uid('clp'),
    kind: 'freeze',
    start: round(t),
    in: 0,
    out: holdSec,
    speed: 1,
    reverse: false,
    freezeAt: at,
    effects: { ...c.effects, fadeInSec: 0, fadeOutSec: 0 },
    audio: { ...c.audio, muted: true },
    name: `Freeze ${asset.name}`,
  };
  return touch(next, { clips: [...next.clips, freeze] });
}

// --- Tracks ---------------------------------------------------------------------------------

export function setTrackFlag(p: EditorProject, trackId: string, flag: 'muted' | 'hidden' | 'locked', value?: boolean): EditorProject {
  return touch(p, { tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, [flag]: value ?? !t[flag] } : t)) });
}

export function renameTrack(p: EditorProject, trackId: string, name: string): EditorProject {
  return touch(p, { tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, name: name.trim() || t.name } : t)) });
}

/** Moves a track up (-1) or down (+1). Visual stacking follows track order: lower rows draw on top. */
export function moveTrack(p: EditorProject, trackId: string, dir: -1 | 1): EditorProject {
  const i = p.tracks.findIndex((t) => t.id === trackId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= p.tracks.length) return p;
  const tracks = [...p.tracks];
  [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
  return touch(p, { tracks });
}

export function addTrack(p: EditorProject, kind: TrackKind): EditorProject {
  const count = p.tracks.filter((t) => t.kind === kind).length + 1;
  const label = DEFAULT_TRACKS.find((t) => t.kind === kind)?.name ?? kind;
  const track: Track = { id: uid('trk'), kind, name: `${label} ${count}`, muted: false, hidden: false, locked: false };
  return touch(p, { tracks: [...p.tracks, track] });
}

export function removeTrack(p: EditorProject, trackId: string): EditorProject {
  const t = findTrack(p, trackId);
  if (!t || p.tracks.filter((x) => x.kind === t.kind).length <= 1) return p; // keep one of each kind
  return touch(p, { tracks: p.tracks.filter((x) => x.id !== trackId), clips: p.clips.filter((c) => c.trackId !== trackId) });
}

/**
 * Visual layers in draw order (bottom first). Track order in the list is top-to-bottom in the
 * UI; the main video track is the base and tracks listed below it draw above it, matching how
 * the default layout reads (Main, Overlay, Images & Text).
 */
export function visualDrawOrder(p: EditorProject): Clip[] {
  const order = new Map(p.tracks.filter((t) => isVisualTrack(t.kind) && !t.hidden).map((t, i) => [t.id, i]));
  return p.clips
    .filter((c) => order.has(c.trackId))
    .sort((a, b) => order.get(a.trackId)! - order.get(b.trackId)! || a.start - b.start);
}

export function clipsAt(p: EditorProject, t: number): Clip[] {
  return p.clips.filter((c) => t >= c.start && t < clipEnd(c));
}

// --- Snapping -------------------------------------------------------------------------------

export function snapPoints(p: EditorProject, exclude: Set<string>, playhead: number): number[] {
  const pts = [0, playhead];
  for (const c of p.clips) {
    if (exclude.has(c.id)) continue;
    pts.push(c.start, clipEnd(c));
  }
  for (const s of p.captions.segments) pts.push(s.start, s.end);
  return pts;
}

/** Returns the nearest snap point within `threshold` seconds, or `t` itself. */
export function snapTime(t: number, points: number[], threshold: number): number {
  let best = t;
  let bestDist = threshold;
  for (const pt of points) {
    const d = Math.abs(pt - t);
    if (d < bestDist) {
      best = pt;
      bestDist = d;
    }
  }
  return best;
}

// --- Undo / redo ----------------------------------------------------------------------------

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
}

export const HISTORY_LIMIT = 100;

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

export function pushHistory<T>(h: History<T>, next: T): History<T> {
  if (next === h.present) return h;
  const past = [...h.past, h.present];
  if (past.length > HISTORY_LIMIT) past.shift();
  return { past, present: next, future: [] };
}

/** Replaces the present without a new undo step (used while a drag is in progress). */
export const replacePresent = <T>(h: History<T>, next: T): History<T> => ({ ...h, present: next });

export function undoHistory<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  const prev = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redoHistory<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  const [next, ...rest] = h.future;
  return { past: [...h.past, h.present], present: next, future: rest };
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}
