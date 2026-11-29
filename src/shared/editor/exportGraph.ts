/**
 * Turns an editor project into FFmpeg arguments (an array: never a shell string).
 *
 * Video: a black base canvas at the project size; each visual clip is trimmed, retimed, cropped,
 * scaled, colour-corrected, faded (alpha) and overlaid at its timeline position. Text clips and
 * burned-in captions are rendered by libass from one ASS file that sits in FFmpeg's working
 * directory, so no Windows path ever has to be escaped inside the filter graph.
 *
 * Audio: every audible clip is trimmed, retimed, faded and delayed to its timeline position, then
 * all of them are mixed.
 */
import { buildAss } from './captions';
import { clipDuration, clipEnd, findAsset, findTrack, isAudioTrack, isVisualTrack, projectDuration, visualDrawOrder } from './timeline';
import type { Clip, EditorProject, MediaAsset } from './types';

export const ASS_FILE_NAME = 'overlay.ass';
export const MAX_REVERSE_SEC = 120;

export interface GraphOptions {
  mode: 'video' | 'audio';
  /** Export size; the project is composed at its own size and scaled. */
  width?: number;
  height?: number;
  fps?: number;
  burnCaptions?: boolean;
  range?: { start: number; end: number };
  /** Video encoder arguments (e.g. ['-c:v','libx264',...]). Video mode only. */
  videoCodecArgs?: string[];
  audioBitrateKbps?: number;
  outputPath: string;
}

export interface GraphResult {
  args: string[];
  durationSec: number;
  /** Contents of overlay.ass to write into FFmpeg's working directory, if the graph uses it. */
  ass?: string;
}

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) {
    out.push('atempo=2');
    s /= 2;
  }
  while (s < 0.5) {
    out.push('atempo=0.5');
    s /= 0.5;
  }
  if (Math.abs(s - 1) > 1e-3) out.push(`atempo=${n(s)}`);
  return out;
}

/** Size of a clip on the output canvas (before rotation). */
export function clipFrameSize(c: Clip, a: MediaAsset, W: number, H: number): { w: number; h: number } {
  const sw = a.width || W;
  const sh = a.height || H;
  const cr = c.transform.crop;
  const cw = sw * Math.max(0.05, 1 - cr.left - cr.right);
  const ch = sh * Math.max(0.05, 1 - cr.top - cr.bottom);
  const fit = Math.min(W / cw, H / ch) * c.transform.scale;
  return { w: even(cw * fit), h: even(ch * fit) };
}

function audible(p: EditorProject, c: Clip): boolean {
  const track = findTrack(p, c.trackId);
  const asset = findAsset(p, c.assetId);
  if (!track || track.muted || c.kind !== 'media' || !asset?.hasAudio || c.audio.muted || c.audio.volume <= 0) return false;
  if (isAudioTrack(track.kind)) return true;
  return isVisualTrack(track.kind) && !c.audioDetached;
}

export function missingMedia(p: EditorProject): MediaAsset[] {
  const used = new Set(p.clips.map((c) => c.assetId).filter(Boolean));
  return p.assets.filter((a) => used.has(a.id) && a.missing);
}

export function buildExportGraph(p: EditorProject, o: GraphOptions): GraphResult {
  const W = p.settings.width;
  const H = p.settings.height;
  const fps = o.fps || p.settings.fps;
  const full = projectDuration(p);
  const range = o.range ? { start: Math.max(0, o.range.start), end: Math.min(full, o.range.end) } : { start: 0, end: full };
  const total = range.end - range.start;
  if (total <= 0.05) throw new Error('The timeline is empty. Add a clip before exporting.');

  const missing = missingMedia(p);
  if (missing.length) throw new Error(`Relink missing media before exporting: ${missing.map((m) => m.name).join(', ')}`);

  for (const c of p.clips) {
    if (c.reverse && c.out - c.in > MAX_REVERSE_SEC) {
      throw new Error(`Reverse playback is limited to clips shorter than ${MAX_REVERSE_SEC / 60} minutes ("${c.name ?? 'clip'}").`);
    }
  }

  const inputs: string[] = [];
  const filters: string[] = [];
  let inputCount = 0;
  const addInput = (args: string[]) => {
    inputs.push(...args);
    return inputCount++;
  };
  // Only clips that overlap the export range matter
  const inRange = (c: Clip) => clipEnd(c) > range.start + 1e-3 && c.start < range.end - 1e-3;
  const clipInput = new Map<string, number>();
  const mediaInput = (c: Clip, a: MediaAsset) => {
    const existing = clipInput.get(c.id);
    if (existing !== undefined) return existing;
    const idx = addInput(['-ss', n(c.in), '-t', n(c.out - c.in), '-i', a.path]);
    clipInput.set(c.id, idx);
    return idx;
  };

  let vOut = '';
  let ass: string | undefined;

  if (o.mode === 'video') {
    const base = addInput(['-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${fps}:d=${n(full)}`]);
    let cur = `[${base}:v]`;
    let k = 0;

    for (const c of visualDrawOrder(p)) {
      if (c.kind === 'text' || !inRange(c)) continue;
      const a = findAsset(p, c.assetId);
      if (!a) continue;
      const dur = clipDuration(c);
      let idx: number;
      const chain: string[] = [];
      if (a.kind === 'image') {
        idx = addInput(['-loop', '1', '-framerate', `${fps}`, '-t', n(dur), '-i', a.path]);
        chain.push('setpts=PTS-STARTPTS');
      } else if (c.kind === 'freeze') {
        idx = addInput(['-ss', n(c.freezeAt ?? 0), '-i', a.path]);
        chain.push('trim=end_frame=1', 'setpts=PTS-STARTPTS', `tpad=stop_mode=clone:stop_duration=${n(dur)}`);
      } else {
        idx = mediaInput(c, a);
        chain.push('setpts=PTS-STARTPTS');
        if (c.reverse) chain.push('reverse');
        if (c.speed !== 1) chain.push(`setpts=PTS/${n(c.speed)}`);
      }
      chain.push(`fps=${fps}`);

      const cr = c.transform.crop;
      if (cr.left || cr.top || cr.right || cr.bottom) {
        chain.push(`crop=w=iw*${n(1 - cr.left - cr.right)}:h=ih*${n(1 - cr.top - cr.bottom)}:x=iw*${n(cr.left)}:y=ih*${n(cr.top)}`);
      }
      const { w, h } = clipFrameSize(c, a, W, H);
      chain.push(`scale=${w}:${h}`);

      const fx = c.effects;
      if (fx.brightness || fx.contrast !== 1 || fx.saturation !== 1) {
        chain.push(`eq=brightness=${n(fx.brightness)}:contrast=${n(fx.contrast)}:saturation=${n(fx.saturation)}`);
      }
      if (fx.exposure) chain.push(`exposure=exposure=${n(fx.exposure)}`);
      if (fx.sharpness > 0) chain.push(`unsharp=5:5:${n(fx.sharpness)}`);
      if (fx.blur > 0) chain.push(`gblur=sigma=${n(fx.blur)}`);
      chain.push('format=rgba');
      const rot = ((c.transform.rotation % 360) + 360) % 360;
      if (rot) {
        const r = n((rot * Math.PI) / 180);
        chain.push(`rotate=a=${r}:ow=rotw(${r}):oh=roth(${r}):c=none`);
      }
      if (c.transform.opacity < 1) chain.push(`colorchannelmixer=aa=${n(Math.max(0, c.transform.opacity))}`);
      if (fx.fadeInSec > 0) chain.push(`fade=t=in:st=0:d=${n(Math.min(fx.fadeInSec, dur))}:alpha=1`);
      if (fx.fadeOutSec > 0) chain.push(`fade=t=out:st=${n(Math.max(0, dur - fx.fadeOutSec))}:d=${n(Math.min(fx.fadeOutSec, dur))}:alpha=1`);
      chain.push(`trim=duration=${n(dur)}`, `setpts=PTS+${n(c.start)}/TB`);

      const label = `[v${k}]`;
      filters.push(`[${idx}:v]${chain.join(',')}${label}`);
      const out = `[o${k}]`;
      filters.push(
        `${cur}${label}overlay=x=${n(c.transform.x)}*W-w/2:y=${n(c.transform.y)}*H-h/2:eof_action=pass:enable='between(t,${n(c.start)},${n(clipEnd(c))})'${out}`
      );
      cur = out;
      k++;
    }

    const post: string[] = [];
    if (range.start > 0 || range.end < full) post.push(`trim=start=${n(range.start)}:end=${n(range.end)}`, 'setpts=PTS-STARTPTS');
    const outW = o.width || W;
    const outH = o.height || H;
    if (outW !== W || outH !== H) post.push(`scale=${even(outW)}:${even(outH)}`);

    // Text clips on visible tracks plus (optionally) captions, shifted into the export range
    const textClips = visualDrawOrder(p)
      .filter((c) => c.kind === 'text' && inRange(c))
      .map((clip) => ({ clip, start: clip.start - range.start, end: clipEnd(clip) - range.start }));
    const captions = o.burnCaptions
      ? {
          segments: p.captions.segments
            .filter((s) => s.end > range.start && s.start < range.end)
            .map((s) => ({ ...s, start: Math.max(0, s.start - range.start), end: s.end - range.start })),
          style: p.captions.style,
        }
      : undefined;
    if (textClips.length || captions?.segments.length) {
      ass = buildAss({ width: W, height: H, captions, textClips });
      post.push(`ass=${ASS_FILE_NAME}`);
    }
    post.push('format=yuv420p');
    filters.push(`${cur}${post.join(',')}[vout]`);
    vOut = '[vout]';
  }

  // --- Audio ---
  const audioLabels: string[] = [];
  let ai = 0;
  for (const c of p.clips) {
    if (!audible(p, c) || !inRange(c)) continue;
    const a = findAsset(p, c.assetId)!;
    const idx = mediaInput(c, a);
    const dur = clipDuration(c);
    const chain = ['asetpts=PTS-STARTPTS'];
    if (c.reverse) chain.push('areverse');
    chain.push(...atempoChain(c.speed));
    if (c.audio.volume !== 1) chain.push(`volume=${n(c.audio.volume)}`);
    if (c.audio.denoise) chain.push('afftdn=nr=12:nf=-40');
    if (c.audio.fadeInSec > 0) chain.push(`afade=t=in:st=0:d=${n(Math.min(c.audio.fadeInSec, dur))}`);
    if (c.audio.fadeOutSec > 0) chain.push(`afade=t=out:st=${n(Math.max(0, dur - c.audio.fadeOutSec))}:d=${n(Math.min(c.audio.fadeOutSec, dur))}`);
    chain.push(`atrim=duration=${n(dur)}`, 'aresample=48000', 'aformat=channel_layouts=stereo');
    const delayMs = Math.round(c.start * 1000);
    if (delayMs > 0) chain.push(`adelay=${delayMs}:all=1`);
    const label = `[a${ai++}]`;
    filters.push(`[${idx}:a]${chain.join(',')}${label}`);
    audioLabels.push(label);
  }

  let aSource: string;
  const aTail = [`apad=whole_dur=${n(full)}`, `atrim=start=${n(range.start)}:end=${n(range.end)}`, 'asetpts=PTS-STARTPTS'];
  if (audioLabels.length === 0) {
    const silent = addInput(['-f', 'lavfi', '-t', n(full), '-i', 'anullsrc=r=48000:cl=stereo']);
    filters.push(`[${silent}:a]${aTail.join(',')}[aout]`);
  } else if (audioLabels.length === 1) {
    filters.push(`${audioLabels[0]}${aTail.join(',')}[aout]`);
  } else {
    filters.push(`${audioLabels.join('')}amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0,${aTail.join(',')}[aout]`);
  }
  aSource = '[aout]';

  const common = ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1'];
  const args =
    o.mode === 'video'
      ? [
          ...common,
          ...inputs,
          '-filter_complex', filters.join(';'),
          '-map', vOut,
          '-map', aSource,
          ...(o.videoCodecArgs ?? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p']),
          '-r', `${fps}`,
          '-c:a', 'aac',
          '-b:a', `${o.audioBitrateKbps || 192}k`,
          '-ar', '48000',
          '-movflags', '+faststart',
          '-t', n(total),
          o.outputPath,
        ]
      : [
          ...common,
          ...inputs,
          '-filter_complex', filters.join(';'),
          '-map', aSource,
          '-ac', '1',
          '-ar', '16000',
          '-c:a', 'pcm_s16le',
          '-t', n(total),
          o.outputPath,
        ];

  return { args, durationSec: total, ass };
}

/** Parses `out_time_ms=` / `out_time_us=` lines from `-progress pipe:1`. Returns seconds or null. */
export function parseProgressSeconds(chunk: string): number | null {
  let last: number | null = null;
  for (const line of chunk.split(/\r?\n/)) {
    const m = /^out_time_(?:ms|us)=(\d+)/.exec(line.trim());
    if (m) last = +m[1] / 1_000_000; // FFmpeg reports both keys in microseconds
  }
  return last;
}
