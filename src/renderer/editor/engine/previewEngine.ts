/**
 * Real-time preview of an editor project on a <canvas>. Mirrors the export pipeline:
 * same draw order, frame geometry (clipFrameSize), fades, text anchoring and caption layout,
 * so what you see is what FFmpeg renders. Colour effects use canvas filters, which are a close
 * approximation of FFmpeg's eq/exposure/gblur.
 *
 * Media elements are pooled per clip and kept in sync with the timeline clock.
 */
import { findSegmentAt, markupRuns, sortSegments, wrapCaption } from '../../../shared/editor/captions';
import { clipFrameSize } from '../../../shared/editor/exportGraph';
import { clipDuration, clipEnd, findAsset, findTrack, isAudioTrack, projectDuration, sourceTimeAt, visualDrawOrder } from '../../../shared/editor/timeline';
import type { CaptionSegment, CaptionStyle, Clip, EditorProject, MediaAsset, TextStyle } from '../../../shared/editor/types';
import { mediaUrl } from '../../lib/format';

type MediaEl = HTMLVideoElement | HTMLAudioElement;

const PRELOAD_SEC = 1.5;

export function fadeFactor(c: Clip, t: number, fadeIn: number, fadeOut: number): number {
  const local = t - c.start;
  const dur = clipDuration(c);
  let f = 1;
  if (fadeIn > 0 && local < fadeIn) f = Math.min(f, Math.max(0, local / fadeIn));
  if (fadeOut > 0 && local > dur - fadeOut) f = Math.min(f, Math.max(0, (dur - local) / fadeOut));
  return f;
}

export class PreviewEngine {
  private ctx: CanvasRenderingContext2D;
  private project: EditorProject | null = null;
  private sortedCaptions: CaptionSegment[] = [];
  private elements = new Map<string, MediaEl>();
  private images = new Map<string, HTMLImageElement>();
  private scale = 0.5;
  public showCaptions = true;
  /** Asks for a redraw when an image or video frame becomes available while paused. */
  public onNeedsRedraw: (() => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }

  public setScale(scale: number) {
    this.scale = scale;
    this.resize();
  }

  public setProject(p: EditorProject | null) {
    this.project = p;
    this.sortedCaptions = p ? sortSegments(p.captions.segments) : [];
    this.resize();
    // Drop players for clips that no longer exist
    const live = new Set(p?.clips.map((c) => c.id) ?? []);
    for (const [key, el] of this.elements) {
      if (!live.has(key.split('|')[0])) this.release(key, el);
    }
  }

  private resize() {
    if (!this.project) return;
    const w = Math.round(this.project.settings.width * this.scale);
    const h = Math.round(this.project.settings.height * this.scale);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private release(key: string, el: MediaEl) {
    el.pause();
    el.removeAttribute('src');
    el.load();
    this.elements.delete(key);
  }

  private element(key: string, asset: MediaAsset, kind: 'video' | 'audio'): MediaEl {
    let el = this.elements.get(key);
    if (!el) {
      el = document.createElement(kind);
      el.preload = 'auto';
      el.crossOrigin = 'anonymous';
      el.src = mediaUrl(asset.path);
      if (el instanceof HTMLVideoElement) el.playsInline = true;
      el.addEventListener('seeked', () => this.onNeedsRedraw?.());
      el.addEventListener('loadeddata', () => this.onNeedsRedraw?.());
      this.elements.set(key, el);
    }
    return el;
  }

  private image(asset: MediaAsset): HTMLImageElement {
    let img = this.images.get(asset.path);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => this.onNeedsRedraw?.();
      img.src = mediaUrl(asset.path);
      this.images.set(asset.path, img);
    }
    return img;
  }

  /** Keeps a media element at the right source time and play state. */
  private sync(el: MediaEl, c: Clip, t: number, playing: boolean, fps: number) {
    const desired = c.kind === 'freeze' ? c.freezeAt ?? 0 : sourceTimeAt(c, t);
    const canPlay = playing && !c.reverse && c.kind !== 'freeze';
    // Never start a seek while one is in flight: back-to-back seeks keep the element from ever
    // presenting a frame.
    if (el.seeking) return;
    if (canPlay) {
      if (el.playbackRate !== c.speed) el.playbackRate = c.speed;
      // Generous tolerance: play() takes a moment to start, and re-seeking for small drift stutters
      if (Math.abs(el.currentTime - desired) > 0.5) el.currentTime = desired;
      if (el.paused) el.play().catch(() => undefined);
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - desired) > 1 / fps) el.currentTime = desired;
    }
  }

  /** Draws the frame at `t` and drives audio/video playback. */
  public render(t: number, playing: boolean) {
    const p = this.project;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    if (!p) return;
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    // Parked exactly at the end: show the last frame rather than black
    const end = projectDuration(p);
    if (end > 0 && t >= end) t = Math.max(0, end - 1e-3);
    const W = p.settings.width;
    const H = p.settings.height;
    const fps = p.settings.fps;
    const used = new Set<string>();

    // --- Pictures ---
    for (const c of visualDrawOrder(p)) {
      const active = t >= c.start && t < clipEnd(c);
      const upcoming = !active && c.start > t && c.start - t < PRELOAD_SEC;
      if (c.kind === 'text') {
        if (active) drawTextClip(ctx, c, t, W, H);
        continue;
      }
      const a = findAsset(p, c.assetId);
      if (!a || a.missing) {
        if (active) drawMissing(ctx, W, H, a?.name ?? 'media');
        continue;
      }
      if (a.kind === 'image') {
        const img = this.image(a);
        if (active && img.complete && img.naturalWidth) this.drawSource(ctx, c, img, img.naturalWidth, img.naturalHeight, a, t, W, H);
        continue;
      }
      if (!active && !upcoming) continue;
      const key = `${c.id}|v`;
      const el = this.element(key, a, 'video') as HTMLVideoElement;
      used.add(key);
      if (upcoming) {
        // Park it on the first frame so the cut is instant
        if (!el.paused) el.pause();
        const first = c.kind === 'freeze' ? c.freezeAt ?? 0 : c.reverse ? c.out : c.in;
        if (!el.seeking && Math.abs(el.currentTime - first) > 0.05) el.currentTime = first;
        continue;
      }
      this.sync(el, c, t, playing, fps);
      const track = findTrack(p, c.trackId)!;
      el.muted = c.kind === 'freeze' || track.muted || c.audio.muted || c.audioDetached || !a.hasAudio;
      if (!el.muted) el.volume = Math.min(1, c.audio.volume * fadeFactor(c, t, c.audio.fadeInSec, c.audio.fadeOutSec));
      // While seeking the element keeps its last decoded frame, so draw whenever one exists
      if (el.videoWidth > 0 && (el.readyState >= 2 || el.seeking)) this.drawSource(ctx, c, el, el.videoWidth, el.videoHeight, a, t, W, H);
    }

    // --- Sound from audio tracks ---
    for (const c of p.clips) {
      const track = findTrack(p, c.trackId);
      if (!track || !isAudioTrack(track.kind) || c.kind !== 'media') continue;
      const a = findAsset(p, c.assetId);
      if (!a || a.missing) continue;
      const active = t >= c.start && t < clipEnd(c);
      const upcoming = !active && c.start > t && c.start - t < PRELOAD_SEC;
      if (!active && !upcoming) continue;
      const key = `${c.id}|a`;
      const el = this.element(key, a, 'audio');
      used.add(key);
      if (upcoming) {
        if (!el.paused) el.pause();
        continue;
      }
      this.sync(el, c, t, playing, fps);
      el.muted = track.muted || c.audio.muted;
      el.volume = Math.min(1, c.audio.volume * fadeFactor(c, t, c.audio.fadeInSec, c.audio.fadeOutSec));
    }

    // Pause everything that isn't on screen or audible right now
    for (const [key, el] of this.elements) if (!used.has(key) && !el.paused) el.pause();

    // --- Captions ---
    if (this.showCaptions) {
      const seg = findSegmentAt(this.sortedCaptions, t);
      if (seg) drawCaption(ctx, seg.text, p.captions.style, W, H);
    }
  }

  private drawSource(ctx: CanvasRenderingContext2D, c: Clip, src: CanvasImageSource, sw: number, sh: number, a: MediaAsset, t: number, W: number, H: number) {
    if (!sw || !sh) return;
    const tr = c.transform;
    const fx = c.effects;
    const { w, h } = clipFrameSize(c, { ...a, width: sw, height: sh }, W, H);
    const cr = tr.crop;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, tr.opacity * fadeFactor(c, t, fx.fadeInSec, fx.fadeOutSec)));
    const filters: string[] = [];
    const bright = (1 + fx.brightness) * Math.pow(2, fx.exposure);
    if (Math.abs(bright - 1) > 1e-3) filters.push(`brightness(${bright.toFixed(3)})`);
    if (fx.contrast !== 1) filters.push(`contrast(${fx.contrast})`);
    if (fx.saturation !== 1) filters.push(`saturate(${fx.saturation})`);
    if (fx.blur > 0) filters.push(`blur(${fx.blur * 0.6}px)`);
    ctx.filter = filters.length ? filters.join(' ') : 'none';
    ctx.translate(tr.x * W, tr.y * H);
    if (tr.rotation) ctx.rotate((tr.rotation * Math.PI) / 180);
    ctx.drawImage(src, sw * cr.left, sh * cr.top, sw * (1 - cr.left - cr.right), sh * (1 - cr.top - cr.bottom), -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  /** Grabs the current preview as a PNG data URL (used for snapshots). */
  public snapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public pauseAll() {
    for (const el of this.elements.values()) el.pause();
  }

  public destroy() {
    for (const [key, el] of this.elements) this.release(key, el);
    this.images.clear();
  }
}

function drawMissing(ctx: CanvasRenderingContext2D, W: number, H: number, name: string) {
  ctx.save();
  ctx.fillStyle = '#2a1215';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fca5a5';
  ctx.font = `600 ${Math.round(H / 24)}px Segoe UI`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`Missing media: ${name}`, W / 2, H / 2);
  ctx.restore();
}

const hexA = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
};

interface Run {
  text: string;
  color: string;
}

/** Draws lines of styled runs, ASS-like: optional box per line, outline, shadow. */
function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: Run[][],
  opts: { x: number; y: number; align: 'left' | 'center' | 'right'; vAnchor: 'top' | 'middle' | 'bottom'; style: Pick<TextStyle, 'fontFamily' | 'fontSize' | 'bold' | 'italic' | 'backgroundColor' | 'backgroundOpacity' | 'outlineColor' | 'outlineWidth' | 'shadow'> }
) {
  const s = opts.style;
  ctx.font = `${s.italic ? 'italic ' : ''}${s.bold ? 700 : 400} ${s.fontSize}px "${s.fontFamily}", "Nirmala UI", sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const lineH = s.fontSize * 1.2;
  const total = lineH * lines.length;
  let y0 = opts.vAnchor === 'top' ? opts.y : opts.vAnchor === 'bottom' ? opts.y - total : opts.y - total / 2;
  const box = s.backgroundOpacity > 0.01;
  const pad = Math.max(4, s.fontSize * 0.22);
  for (const line of lines) {
    const widths = line.map((r) => ctx.measureText(r.text).width);
    const lw = widths.reduce((a, b) => a + b, 0);
    let x = opts.align === 'left' ? opts.x : opts.align === 'right' ? opts.x - lw : opts.x - lw / 2;
    const cy = y0 + lineH / 2;
    if (box) {
      ctx.fillStyle = hexA(s.backgroundColor, s.backgroundOpacity);
      ctx.fillRect(x - pad, cy - lineH / 2 - pad * 0.2, lw + pad * 2, lineH + pad * 0.4);
    }
    line.forEach((r, i) => {
      if (!box && s.shadow > 0) {
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.fillText(r.text, x + s.shadow, cy + s.shadow);
      }
      if (!box && s.outlineWidth > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = s.outlineWidth * 2;
        ctx.strokeStyle = s.outlineColor;
        ctx.strokeText(r.text, x, cy);
      }
      ctx.fillStyle = r.color;
      ctx.fillText(r.text, x, cy);
      x += widths[i];
    });
    y0 += lineH;
  }
}

export function drawTextClip(ctx: CanvasRenderingContext2D, c: Clip, t: number, W: number, H: number) {
  const tx = c.text;
  if (!tx || !tx.text.trim()) return;
  const tr = c.transform;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, tr.opacity * fadeFactor(c, t, c.effects.fadeInSec, c.effects.fadeOutSec)));
  ctx.translate(tr.x * W, tr.y * H);
  if (tr.rotation) ctx.rotate((tr.rotation * Math.PI) / 180);
  if (tr.scale !== 1) ctx.scale(tr.scale, tr.scale);
  const lines = tx.text.split('\n').map((l) => [{ text: l, color: tx.style.color }]);
  drawLines(ctx, lines, { x: 0, y: 0, align: tx.style.align, vAnchor: 'middle', style: tx.style });
  ctx.restore();
}

export function drawCaption(ctx: CanvasRenderingContext2D, text: string, style: CaptionStyle, W: number, H: number) {
  const lines = wrapCaption(text, style.maxCharsPerLine).map((line) =>
    markupRuns(line).map((r) => ({ text: r.text, color: r.highlight ? style.highlightColor : style.color }))
  );
  const marginH = W * 0.05;
  const x = style.align === 'left' ? marginH : style.align === 'right' ? W - marginH : W / 2;
  const y = style.position === 'bottom' ? H - style.marginV : style.position === 'top' ? style.marginV : H / 2;
  const vAnchor = style.position === 'bottom' ? 'bottom' : style.position === 'top' ? 'top' : 'middle';
  ctx.save();
  drawLines(ctx, lines, { x, y, align: style.align, vAnchor, style: { ...style, italic: false } });
  ctx.restore();
}
