/**
 * Caption model helpers: timestamp formatting, SRT/VTT/ASS conversion, parsing, line wrapping
 * and segment editing. Pure functions shared by the main process (export) and the renderer.
 *
 * Keyword highlighting: words wrapped in asterisks (`*gradient*`) are drawn in the style's
 * highlight colour in the preview and in burned-in captions. SRT/VTT files get plain text.
 */
import type { CaptionSegment, CaptionStyle, Clip, TextStyle } from './types';

// --- Timestamps -------------------------------------------------------------------------------

function parts(sec: number) {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return { h, m, s, ms };
}
const p2 = (n: number) => String(n).padStart(2, '0');
const p3 = (n: number) => String(n).padStart(3, '0');

export function formatSrtTime(sec: number): string {
  const { h, m, s, ms } = parts(sec);
  return `${p2(h)}:${p2(m)}:${p2(s)},${p3(ms)}`;
}

export function formatVttTime(sec: number): string {
  const { h, m, s, ms } = parts(sec);
  return `${p2(h)}:${p2(m)}:${p2(s)}.${p3(ms)}`;
}

/** ASS uses centiseconds and a single-digit hour. */
export function formatAssTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360_000);
  const m = Math.floor((cs % 360_000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${p2(m)}:${p2(s)}.${p2(cs % 100)}`;
}

/** Parses `HH:MM:SS,mmm`, `HH:MM:SS.mmm` or `MM:SS.mmm`. Returns NaN if malformed. */
export function parseTimestamp(text: string): number {
  const m = text.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const [, h, mm, ss, frac] = m;
  return (h ? +h * 3600 : 0) + +mm * 60 + +ss + (frac ? +frac.padEnd(3, '0') / 1000 : 0);
}

// --- Markup -----------------------------------------------------------------------------------

/** Removes keyword markers: "*word*" -> "word". */
export const stripMarkup = (text: string) => text.replace(/\*([^*\n]+)\*/g, '$1');

/** Splits text into plain and highlighted runs. */
export function markupRuns(text: string): { text: string; highlight: boolean }[] {
  const runs: { text: string; highlight: boolean }[] = [];
  const re = /\*([^*\n]+)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), highlight: false });
    runs.push({ text: m[1], highlight: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), highlight: false });
  return runs;
}

// --- Wrapping ---------------------------------------------------------------------------------

/** Greedy word wrap. Words longer than a line are kept whole rather than broken mid-word. */
export function wrapCaption(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const visible = stripMarkup(line ? `${line} ${w}` : w);
    if (line && visible.length > maxChars) {
      lines.push(line);
      line = w;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Splits segments whose text needs more than `maxLines` lines into consecutive segments.
 * Time is shared out in proportion to text length, which tracks speech closely enough.
 */
export function reflowSegments(segments: CaptionSegment[], maxChars: number, maxLines: number): CaptionSegment[] {
  const out: CaptionSegment[] = [];
  for (const seg of segments) {
    const lines = wrapCaption(seg.text, maxChars);
    if (lines.length <= maxLines) {
      out.push(seg);
      continue;
    }
    const chunks: string[] = [];
    for (let i = 0; i < lines.length; i += maxLines) chunks.push(lines.slice(i, i + maxLines).join(' '));
    const total = chunks.reduce((n, c) => n + c.length, 0) || 1;
    let t = seg.start;
    chunks.forEach((chunk, i) => {
      const end = i === chunks.length - 1 ? seg.end : t + ((seg.end - seg.start) * chunk.length) / total;
      out.push({ id: i === 0 ? seg.id : `${seg.id}_${i}`, start: round3(t), end: round3(end), text: chunk });
      t = end;
    });
  }
  return out;
}

// --- Subtitle files ---------------------------------------------------------------------------

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function sortSegments(segments: CaptionSegment[]): CaptionSegment[] {
  return [...segments].sort((a, b) => a.start - b.start || a.end - b.end);
}

const cleanForFile = (s: CaptionSegment, maxChars?: number) => {
  const text = stripMarkup(s.text).trim();
  return maxChars ? wrapCaption(text, maxChars).join('\n') : text;
};

export function toSrt(segments: CaptionSegment[], maxChars?: number): string {
  return sortSegments(segments)
    .filter((s) => s.text.trim() && s.end > s.start)
    .map((s, i) => `${i + 1}\n${formatSrtTime(s.start)} --> ${formatSrtTime(s.end)}\n${cleanForFile(s, maxChars)}\n`)
    .join('\n');
}

export function toVtt(segments: CaptionSegment[], maxChars?: number): string {
  const body = sortSegments(segments)
    .filter((s) => s.text.trim() && s.end > s.start)
    .map((s) => `${formatVttTime(s.start)} --> ${formatVttTime(s.end)}\n${cleanForFile(s, maxChars)}\n`)
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/** Parses SRT or WebVTT text. Unknown blocks are skipped. */
export function parseSubtitles(text: string, makeId: () => string): CaptionSegment[] {
  const blocks = text.replace(/\r/g, '').replace(/^﻿/, '').split(/\n\s*\n/);
  const out: CaptionSegment[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, b] = lines[idx].split('-->');
    const start = parseTimestamp(a);
    const end = parseTimestamp(b.trim().split(/\s+/)[0]);
    const body = lines.slice(idx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && body) {
      out.push({ id: makeId(), start: round3(start), end: round3(end), text: body });
    }
  }
  return sortSegments(out);
}

// --- Segment editing --------------------------------------------------------------------------

export const MIN_CAPTION_SEC = 0.2;

export function findSegmentAt(sorted: CaptionSegment[], t: number): CaptionSegment | undefined {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = sorted[mid];
    if (t < s.start) hi = mid - 1;
    else if (t >= s.end) lo = mid + 1;
    else return s;
  }
  return undefined;
}

export function updateSegment(segments: CaptionSegment[], id: string, patch: Partial<Omit<CaptionSegment, 'id'>>): CaptionSegment[] {
  return sortSegments(
    segments.map((s) => {
      if (s.id !== id) return s;
      const next = { ...s, ...patch };
      next.start = round3(Math.max(0, next.start));
      next.end = round3(Math.max(next.start + MIN_CAPTION_SEC, next.end));
      return next;
    })
  );
}

/** Moves a caption block by `delta` seconds, keeping its length. */
export function moveSegment(segments: CaptionSegment[], id: string, delta: number): CaptionSegment[] {
  const s = segments.find((x) => x.id === id);
  if (!s) return segments;
  const d = Math.max(delta, -s.start);
  return updateSegment(segments, id, { start: s.start + d, end: s.end + d });
}

/**
 * Splits a caption at a character position (snapped to the nearest word gap). The split time is
 * proportional to the text before the split unless `atTime` is given.
 */
export function splitSegment(segments: CaptionSegment[], id: string, charIndex: number, newId: string, atTime?: number): CaptionSegment[] {
  const s = segments.find((x) => x.id === id);
  if (!s) return segments;
  const text = s.text;
  const gaps: number[] = [];
  for (let i = 0; i < text.length; i++) if (text[i] === ' ') gaps.push(i);
  if (!gaps.length) return segments;
  const cut = gaps.reduce((best, g) => (Math.abs(g - charIndex) < Math.abs(best - charIndex) ? g : best), gaps[0]);
  const left = text.slice(0, cut).trim();
  const right = text.slice(cut + 1).trim();
  if (!left || !right) return segments;
  const t = atTime ?? s.start + ((s.end - s.start) * left.length) / (left.length + right.length);
  const mid = Math.min(Math.max(t, s.start + MIN_CAPTION_SEC), s.end - MIN_CAPTION_SEC);
  return sortSegments([
    ...segments.filter((x) => x.id !== id),
    { id: s.id, start: s.start, end: round3(mid), text: left },
    { id: newId, start: round3(mid), end: s.end, text: right },
  ]);
}

/** Merges the given captions (must be at least two) into one spanning all of them. */
export function mergeSegments(segments: CaptionSegment[], ids: string[]): CaptionSegment[] {
  const sel = sortSegments(segments.filter((s) => ids.includes(s.id)));
  if (sel.length < 2) return segments;
  const merged: CaptionSegment = {
    id: sel[0].id,
    start: sel[0].start,
    end: Math.max(...sel.map((s) => s.end)),
    text: sel.map((s) => s.text.trim()).join(' '),
  };
  return sortSegments([...segments.filter((s) => !ids.includes(s.id)), merged]);
}

export function deleteSegments(segments: CaptionSegment[], ids: string[]): CaptionSegment[] {
  return segments.filter((s) => !ids.includes(s.id));
}

/** Adds an empty caption at `t`, shortened so it doesn't overlap the next one. */
export function insertSegment(segments: CaptionSegment[], t: number, id: string, text = 'New caption', length = 2): CaptionSegment[] {
  const sorted = sortSegments(segments);
  const next = sorted.find((s) => s.start > t);
  const end = next ? Math.min(t + length, next.start) : t + length;
  if (end - t < MIN_CAPTION_SEC) return segments;
  return sortSegments([...segments, { id, start: round3(t), end: round3(end), text }]);
}

/**
 * Replaces the captions inside [start, end] with freshly transcribed ones. The range is usually
 * padded around one caption, so neighbours that only overlap the padding are kept, and new text
 * that falls inside a kept neighbour (its words re-heard in the padding) is dropped.
 */
export function replaceRange(segments: CaptionSegment[], start: number, end: number, fresh: CaptionSegment[]): CaptionSegment[] {
  const overlap = (s: CaptionSegment) => Math.max(0, Math.min(s.end, end) - Math.max(s.start, start));
  const kept = sortSegments(segments.filter((s) => overlap(s) < 0.5 * (s.end - s.start)));
  const inside = (t: number) => kept.some((k) => t >= k.start && t < k.end);
  const added: CaptionSegment[] = [];
  for (const f of fresh) {
    const mid = (f.start + f.end) / 2;
    if (inside(mid)) continue;
    const prev = [...kept].reverse().find((k) => k.end <= mid);
    const next = kept.find((k) => k.start >= mid);
    const s = Math.max(f.start, prev?.end ?? -Infinity);
    const e = Math.min(f.end, next?.start ?? Infinity);
    if (e - s >= MIN_CAPTION_SEC) added.push({ ...f, start: round3(s), end: round3(e) });
  }
  return sortSegments([...kept, ...added]);
}

export function searchSegments(segments: CaptionSegment[], query: string): CaptionSegment[] {
  const q = query.trim().toLowerCase();
  if (!q) return segments;
  return segments.filter((s) => stripMarkup(s.text).toLowerCase().includes(q));
}

// --- Styles -----------------------------------------------------------------------------------

export function defaultCaptionStyle(): CaptionStyle {
  return { ...CAPTION_PRESETS[0].style };
}

const baseStyle: CaptionStyle = {
  presetId: 'classic',
  fontFamily: 'Segoe UI',
  fontSize: 48,
  bold: true,
  color: '#FFFFFF',
  highlightColor: '#FACC15',
  backgroundColor: '#000000',
  backgroundOpacity: 0,
  outlineColor: '#000000',
  outlineWidth: 3,
  shadow: 1,
  position: 'bottom',
  align: 'center',
  marginV: 60,
  maxCharsPerLine: 42,
  maxLines: 2,
};

export const CAPTION_PRESETS: { id: string; name: string; style: CaptionStyle }[] = [
  { id: 'classic', name: 'Classic White', style: { ...baseStyle } },
  {
    id: 'minimal',
    name: 'Modern Minimal',
    style: { ...baseStyle, presetId: 'minimal', bold: false, fontSize: 42, backgroundOpacity: 0.55, outlineWidth: 0, shadow: 0 },
  },
  {
    id: 'bold',
    name: 'Bold Lecture',
    style: { ...baseStyle, presetId: 'bold', fontSize: 58, color: '#FFD60A', outlineWidth: 4, shadow: 2, maxCharsPerLine: 36 },
  },
  {
    id: 'youtube',
    name: 'YouTube Style',
    style: { ...baseStyle, presetId: 'youtube', fontFamily: 'Arial', bold: false, fontSize: 44, backgroundOpacity: 0.75, outlineWidth: 0, shadow: 0, marginV: 50 },
  },
  {
    id: 'keywords',
    name: 'Highlighted Keywords',
    style: { ...baseStyle, presetId: 'keywords', highlightColor: '#22D3EE', outlineWidth: 3, shadow: 1 },
  },
  {
    id: 'academic',
    name: 'Clean Academic',
    style: {
      ...baseStyle,
      presetId: 'academic',
      fontFamily: 'Georgia',
      bold: false,
      fontSize: 40,
      color: '#F1F5F9',
      backgroundColor: '#0B0D12',
      backgroundOpacity: 0.6,
      outlineWidth: 0,
      shadow: 0,
      maxCharsPerLine: 48,
    },
  },
];

/** Fonts with good Indic script coverage on Windows. */
export const INDIC_FONT = 'Nirmala UI';

export const FONT_CHOICES = ['Segoe UI', 'Arial', 'Calibri', 'Verdana', 'Tahoma', 'Georgia', 'Times New Roman', 'Consolas', 'Nirmala UI', 'Impact'];

// --- ASS (burned-in captions and text overlays) -----------------------------------------------

/** "#RRGGBB" + opacity -> ASS "&HAABBGGRR" (alpha 00 = opaque). */
export function assColor(hex: string, opacity = 1): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const rgb = m ? m[1] : 'FFFFFF';
  const r = rgb.slice(0, 2);
  const g = rgb.slice(2, 4);
  const b = rgb.slice(4, 6);
  const a = Math.round((1 - Math.min(1, Math.max(0, opacity))) * 255)
    .toString(16)
    .padStart(2, '0');
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

/** Escapes text for an ASS Dialogue line ({} start override blocks, \ starts escapes). */
export function escapeAssText(text: string): string {
  return text.replace(/\\/g, '⧵').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N');
}

const alignCode = (position: 'bottom' | 'middle' | 'top', align: 'left' | 'center' | 'right') => {
  const col = align === 'left' ? 1 : align === 'right' ? 3 : 2;
  const row = position === 'bottom' ? 0 : position === 'middle' ? 3 : 6;
  return row + col;
};

interface AssStyleInput {
  name: string;
  fontFamily: string;
  fontSize: number;
  bold: boolean;
  italic?: boolean;
  color: string;
  backgroundColor: string;
  backgroundOpacity: number;
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  alignment: number;
  marginV: number;
  marginH: number;
}

function assStyleLine(s: AssStyleInput): string {
  const box = s.backgroundOpacity > 0.01;
  // BorderStyle 3 draws an opaque box behind each line; libass fills it with OutlineColour
  // and pads it by Outline pixels.
  const outlineColour = box ? assColor(s.backgroundColor, s.backgroundOpacity) : assColor(s.outlineColor);
  const outline = box ? Math.max(4, Math.round(s.fontSize * 0.22)) : s.outlineWidth;
  const back = box ? assColor(s.backgroundColor, s.backgroundOpacity) : assColor('#000000', 0.5);
  return [
    `Style: ${s.name}`,
    s.fontFamily.replace(/,/g, ' '),
    Math.round(s.fontSize),
    assColor(s.color),
    assColor(s.color),
    outlineColour,
    back,
    s.bold ? -1 : 0,
    s.italic ? -1 : 0,
    0,
    0,
    100,
    100,
    0,
    0,
    box ? 3 : 1,
    outline,
    box ? 0 : s.shadow,
    s.alignment,
    s.marginH,
    s.marginH,
    s.marginV,
    1,
  ].join(',');
}

export interface AssBuildInput {
  width: number;
  height: number;
  captions?: { segments: CaptionSegment[]; style: CaptionStyle };
  /** Text clips (titles, lower thirds, branding) in draw order. */
  textClips?: { clip: Clip; start: number; end: number }[];
}

const textAlignCode = (align: TextStyle['align']) => (align === 'left' ? 4 : align === 'right' ? 6 : 5);

export function captionDialogueText(text: string, style: CaptionStyle): string {
  const lines = wrapCaption(text, style.maxCharsPerLine);
  const hl = assColor(style.highlightColor).replace('&H00', '&H');
  const base = assColor(style.color).replace('&H00', '&H');
  return lines
    .map((line) =>
      markupRuns(line)
        .map((r) => (r.highlight ? `{\\1c${hl}&}${escapeAssText(r.text)}{\\1c${base}&}` : escapeAssText(r.text)))
        .join('')
    )
    .join('\\N');
}

/** Builds an ASS script with captions and text clips. Times are timeline seconds. */
export function buildAss(input: AssBuildInput): string {
  const { width, height } = input;
  const styles: string[] = [];
  const events: string[] = [];
  const marginH = Math.round(width * 0.05);

  // Text clips first so captions draw on top of titles
  (input.textClips ?? []).forEach(({ clip, start, end }, i) => {
    const t = clip.text;
    if (!t || !t.text.trim()) return;
    const name = `Text${i + 1}`;
    const st = t.style;
    styles.push(
      assStyleLine({
        name,
        fontFamily: st.fontFamily,
        fontSize: st.fontSize,
        bold: st.bold,
        italic: st.italic,
        color: st.color,
        backgroundColor: st.backgroundColor,
        backgroundOpacity: st.backgroundOpacity,
        outlineColor: st.outlineColor,
        outlineWidth: st.outlineWidth,
        shadow: st.shadow,
        alignment: textAlignCode(st.align),
        marginV: 0,
        marginH: 0,
      })
    );
    const tr = clip.transform;
    const x = Math.round(tr.x * width);
    const y = Math.round(tr.y * height);
    const alpha = Math.round((1 - Math.min(1, Math.max(0, tr.opacity))) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
    const tags = [
      `\\an${textAlignCode(st.align)}`,
      `\\pos(${x},${y})`,
      tr.scale !== 1 ? `\\fscx${Math.round(tr.scale * 100)}\\fscy${Math.round(tr.scale * 100)}` : '',
      tr.rotation ? `\\frz${-tr.rotation}` : '',
      alpha !== '00' ? `\\alpha&H${alpha}&` : '',
      clip.effects.fadeInSec || clip.effects.fadeOutSec
        ? `\\fad(${Math.round(clip.effects.fadeInSec * 1000)},${Math.round(clip.effects.fadeOutSec * 1000)})`
        : '',
    ].join('');
    events.push(`Dialogue: ${i},${formatAssTime(start)},${formatAssTime(end)},${name},,0,0,0,,{${tags}}${escapeAssText(t.text)}`);
  });

  if (input.captions && input.captions.segments.length) {
    const cs = input.captions.style;
    styles.push(
      assStyleLine({
        name: 'Caption',
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        bold: cs.bold,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        backgroundOpacity: cs.backgroundOpacity,
        outlineColor: cs.outlineColor,
        outlineWidth: cs.outlineWidth,
        shadow: cs.shadow,
        alignment: alignCode(cs.position, cs.align),
        marginV: cs.position === 'middle' ? 0 : cs.marginV,
        marginH,
      })
    );
    const layer = (input.textClips?.length ?? 0) + 1;
    for (const s of sortSegments(input.captions.segments)) {
      if (!s.text.trim() || s.end <= s.start) continue;
      events.push(`Dialogue: ${layer},${formatAssTime(s.start)},${formatAssTime(s.end)},Caption,,0,0,0,,${captionDialogueText(s.text, cs)}`);
    }
  }

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styles,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}
