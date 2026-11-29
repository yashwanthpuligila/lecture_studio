import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, FileDown, FileUp, Loader2, Merge, Plus, RefreshCw, Scissors, Search, Sparkles, Trash2 } from 'lucide-react';
import {
  CAPTION_PRESETS,
  deleteSegments,
  FONT_CHOICES,
  INDIC_FONT,
  insertSegment,
  mergeSegments,
  replaceRange,
  searchSegments,
  sortSegments,
  splitSegment,
  updateSegment,
} from '../../shared/editor/captions';
import { uid } from '../../shared/editor/timeline';
import type { CaptionSegment, CaptionStyle, EditorProject } from '../../shared/editor/types';
import { CAPTION_LANGUAGES } from '../../shared/editor/types';
import { errorMessage, timecode } from '../lib/format';
import { useJob, waitForJob } from '../lib/jobs';
import { useStoreValue } from '../lib/store';
import { useEditor } from '../editor/EditorContext';
import { ColorField, EmptyState, ProgressBar, SelectField, Slider, Toggle } from '../editor/components/controls';
import { EnginePanel, engineReady, useEngineStatus } from './EnginePanel';

type Tab = 'transcript' | 'style' | 'engine';

const withSegments = (p: EditorProject, segments: CaptionSegment[]): EditorProject => ({ ...p, captions: { ...p.captions, segments } });

export const CaptionsPanel: React.FC<{ onBurnIn?: () => void }> = ({ onBurnIn }) => {
  const [tab, setTab] = useState<Tab>('transcript');
  const engine = useEngineStatus();
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex border-b border-ink-600 px-2 pt-2 gap-1">
        {(
          [
            ['transcript', 'Transcript'],
            ['style', 'Style'],
            ['engine', 'Speech engine'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-1.5 text-[11px] font-medium rounded-t-md border-b-2 ${tab === t ? 'border-blue-500 text-white' : 'border-transparent text-muted hover:text-gray-200'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'transcript' && <TranscriptTab engine={engine} onSetupEngine={() => setTab('engine')} onBurnIn={onBurnIn} />}
        {tab === 'style' && <StyleTab />}
        {tab === 'engine' && <EnginePanel {...engine} />}
      </div>
    </div>
  );
};

const TranscriptTab: React.FC<{ engine: ReturnType<typeof useEngineStatus>; onSetupEngine: () => void; onBurnIn?: () => void }> = ({ engine, onSetupEngine, onBurnIn }) => {
  const ed = useEditor();
  const p = ed.project!;
  const segments = p.captions.segments;
  const [language, setLanguage] = useState(p.captions.language || 'en');
  const [jobId, setJobId] = useState<string | null>(null);
  const [regenId, setRegenId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const job = useJob(jobId);
  const t = useStoreValue(ed.playhead);
  const ready = engineReady(engine.status);
  const listRef = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => searchSegments(sortSegments(segments), query), [segments, query]);
  const current = shown.find((s) => t >= s.start && t < s.end)?.id;

  // Keep the spoken line in view during playback
  useEffect(() => {
    if (!current || !ed.playing.get()) return;
    listRef.current?.querySelector(`[data-seg="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current, ed.playing]);

  const transcribe = async (range?: { start: number; end: number }) => {
    setError(null);
    try {
      if (!ed.duration) throw new Error('Add the recording to the timeline first.');
      const id = await window.electronAPI.captions.transcribe(p, { language, range });
      setJobId(id);
      const fresh = await waitForJob<CaptionSegment[]>(id);
      ed.apply((pr) => {
        const segs = range ? replaceRange(pr.captions.segments, range.start, range.end, fresh) : fresh;
        // Telugu, Hindi and other Indic scripts need a font that has their glyphs
        const indic = !['en', 'auto'].includes(language);
        const style = indic && pr.captions.style.fontFamily !== INDIC_FONT ? { ...pr.captions.style, fontFamily: INDIC_FONT } : pr.captions.style;
        return { ...pr, captions: { ...pr.captions, language, segments: segs, style } };
      });
      ed.notify('info', range ? 'Caption regenerated' : `${fresh.length} captions generated. Review them, then export.`);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg !== 'Cancelled') setError(msg);
    } finally {
      setJobId(null);
      setRegenId(null);
    }
  };

  const generate = () => {
    if (segments.length && !window.confirm('Replace the existing captions with a new transcription?')) return;
    transcribe();
  };

  const set = (fn: (s: CaptionSegment[]) => CaptionSegment[]) => ed.apply((pr) => withSegments(pr, fn(pr.captions.segments)));
  const running = !!jobId;

  return (
    <div className="flex flex-col h-full min-h-0 text-xs">
      <div className="p-3 space-y-2.5 border-b border-ink-600">
        <div className="flex gap-2">
          <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running} title="Spoken language">
            {CAPTION_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          <button className="btn-primary shrink-0" disabled={running || !ready.ok} onClick={generate} title={ready.reason}>
            <Sparkles className="w-3.5 h-3.5" /> {segments.length ? 'Regenerate' : 'Generate captions'}
          </button>
        </div>
        {!ready.ok && engine.status && (
          <button onClick={onSetupEngine} className="w-full flex items-start gap-2 p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-left text-[11px] text-amber-200 hover:bg-amber-500/15">
            <AlertCircle className="w-4 h-4 shrink-0" /> {ready.reason}
          </button>
        )}
        {running && (
          <div className="space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-gray-300 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" /> {job?.message ?? 'Starting'}
              </span>
              <button className="text-muted hover:text-red-300" onClick={() => jobId && window.electronAPI.jobs.cancel(jobId)}>
                Cancel
              </button>
            </div>
            <ProgressBar value={job?.progress ?? -1} />
          </div>
        )}
        {error && <p className="text-[11px] text-red-300 break-words">{error}</p>}
      </div>

      <div className="px-3 py-2 flex items-center gap-1 border-b border-ink-600">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input !h-7 !pl-7" placeholder="Search captions" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        </div>
        <button className="icon-btn" title="Add caption at playhead" onClick={() => set((s) => insertSegment(s, ed.playhead.get(), uid('cap')))}>
          <Plus className="w-4 h-4" />
        </button>
        <button
          className="icon-btn"
          title="Import SRT or VTT"
          onClick={async () => {
            try {
              const segs = await window.electronAPI.captions.importFile();
              if (segs && (!segments.length || window.confirm('Replace the current captions with the imported file?'))) set(() => segs);
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          <FileUp className="w-4 h-4" />
        </button>
      </div>

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto">
        {!segments.length ? (
          <EmptyState icon={<Sparkles className="w-5 h-5" />} title="No captions yet">
            Choose the lecture's language and click Generate captions, import an SRT/VTT file, or add captions by hand with +.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-ink-600/60">
            {shown.map((s, i) => (
              <SegmentRow
                key={s.id}
                seg={s}
                fps={p.settings.fps}
                active={s.id === current}
                selected={ed.selection.captions.includes(s.id)}
                regenerating={regenId === s.id}
                canMerge={i < shown.length - 1}
                busy={running}
                onSelect={() => {
                  ed.setSelection({ captions: [s.id], clips: [] });
                  ed.playing.set(false);
                  ed.playhead.set(s.start + 0.01);
                }}
                onText={(text) => set((all) => updateSegment(all, s.id, { text }))}
                onTime={(patch) => set((all) => updateSegment(all, s.id, patch))}
                onSplit={(at) => set((all) => splitSegment(all, s.id, at, uid('cap')))}
                onMergeNext={() => shown[i + 1] && set((all) => mergeSegments(all, [s.id, shown[i + 1].id]))}
                onDelete={() => set((all) => deleteSegments(all, [s.id]))}
                onRegenerate={
                  ready.ok
                    ? () => {
                        setRegenId(s.id);
                        transcribe({ start: Math.max(0, s.start - 0.3), end: s.end + 0.3 });
                      }
                    : undefined
                }
              />
            ))}
          </ul>
        )}
      </div>

      {segments.length > 0 && (
        <div className="p-2 border-t border-ink-600 grid grid-cols-3 gap-1.5">
          <ExportFileButton format="srt" />
          <ExportFileButton format="vtt" />
          {onBurnIn && (
            <button className="btn-primary" onClick={onBurnIn}>
              <Download className="w-3.5 h-3.5" /> Burn in MP4
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const ExportFileButton: React.FC<{ format: 'srt' | 'vtt' }> = ({ format }) => {
  const ed = useEditor();
  return (
    <button
      className="btn"
      onClick={async () => {
        try {
          const path = await window.electronAPI.captions.exportFile(ed.project!, format);
          if (path) ed.notify('info', `Saved ${path.split(/[\\/]/).pop()}`);
        } catch (e) {
          ed.notify('error', errorMessage(e));
        }
      }}
    >
      <FileDown className="w-3.5 h-3.5" /> {format.toUpperCase()}
    </button>
  );
};

const SegmentRow: React.FC<{
  seg: CaptionSegment;
  fps: number;
  active: boolean;
  selected: boolean;
  regenerating: boolean;
  canMerge: boolean;
  busy: boolean;
  onSelect: () => void;
  onText: (t: string) => void;
  onTime: (p: { start?: number; end?: number }) => void;
  onSplit: (charIndex: number) => void;
  onMergeNext: () => void;
  onDelete: () => void;
  onRegenerate?: () => void;
}> = React.memo(({ seg, fps, active, selected, regenerating, canMerge, busy, onSelect, onText, onTime, onSplit, onMergeNext, onDelete, onRegenerate }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const nudge = (field: 'start' | 'end', d: number) => onTime({ [field]: Math.max(0, seg[field] + d) });
  return (
    <li data-seg={seg.id} className={`group px-3 py-2 [content-visibility:auto] ${active ? 'bg-blue-600/10' : ''} ${selected ? 'bg-ink-700' : ''}`}>
      <div className="flex items-center gap-1 mb-1">
        <TimeButton value={seg.start} fps={fps} onSeek={onSelect} onNudge={(d) => nudge('start', d)} />
        <span className="text-muted">→</span>
        <TimeButton value={seg.end} fps={fps} onSeek={onSelect} onNudge={(d) => nudge('end', d)} />
        <div className="flex-1" />
        <div className="hidden group-hover:flex items-center">
          <button className="icon-btn !w-6 !h-6" title="Split at the text cursor" onClick={() => onSplit(ref.current?.selectionStart ?? Math.floor(seg.text.length / 2))}>
            <Scissors className="w-3 h-3" />
          </button>
          {canMerge && (
            <button className="icon-btn !w-6 !h-6" title="Merge with next caption" onClick={onMergeNext}>
              <Merge className="w-3 h-3" />
            </button>
          )}
          {onRegenerate && (
            <button className="icon-btn !w-6 !h-6" title="Transcribe this part again" disabled={busy} onClick={onRegenerate}>
              <RefreshCw className={`w-3 h-3 ${regenerating ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button className="icon-btn !w-6 !h-6 hover:!text-red-300" title="Delete caption" onClick={onDelete}>
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
      <textarea
        ref={ref}
        rows={Math.min(4, Math.max(1, Math.ceil(seg.text.length / 42)))}
        className="w-full resize-none bg-transparent text-[12px] leading-snug text-gray-100 rounded px-1 -mx-1 focus:bg-ink-950 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
        value={seg.text}
        onFocus={onSelect}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
    </li>
  );
});

/** Timestamp that seeks on click and nudges by 0.1 s with the mouse wheel. */
const TimeButton: React.FC<{ value: number; fps: number; onSeek: () => void; onNudge: (d: number) => void }> = ({ value, fps, onSeek, onNudge }) => (
  <button
    className="font-mono-numbers text-[10px] text-blue-300 hover:text-blue-200 px-1 rounded hover:bg-ink-700"
    title="Click to jump here · scroll to adjust by 0.1 s"
    onClick={onSeek}
    onWheel={(e) => onNudge(e.deltaY < 0 ? 0.1 : -0.1)}
  >
    {timecode(value, fps).slice(3)}
  </button>
);

const StyleTab: React.FC = () => {
  const ed = useEditor();
  const style = ed.project!.captions.style;
  const set = (patch: Partial<CaptionStyle>) => ed.apply((p) => ({ ...p, captions: { ...p.captions, style: { ...p.captions.style, ...patch } } }));
  return (
    <div className="p-3 space-y-4 text-xs">
      <div>
        <p className="field-label">Presets</p>
        <div className="grid grid-cols-2 gap-1.5">
          {CAPTION_PRESETS.map((pr) => (
            <button
              key={pr.id}
              onClick={() => set({ ...pr.style, fontFamily: style.fontFamily === INDIC_FONT && pr.style.fontFamily === 'Segoe UI' ? INDIC_FONT : pr.style.fontFamily })}
              className={`h-14 rounded-lg border text-[11px] flex items-center justify-center ${style.presetId === pr.id ? 'border-blue-500' : 'border-ink-600 hover:border-ink-500'}`}
              style={{ background: 'linear-gradient(135deg,#334155,#1e293b)' }}
            >
              <span
                style={{
                  fontFamily: pr.style.fontFamily,
                  fontWeight: pr.style.bold ? 700 : 400,
                  color: pr.style.color,
                  background: pr.style.backgroundOpacity ? `${pr.style.backgroundColor}${Math.round(pr.style.backgroundOpacity * 255).toString(16).padStart(2, '0')}` : undefined,
                  padding: '1px 5px',
                  WebkitTextStroke: pr.style.outlineWidth && !pr.style.backgroundOpacity ? `0.6px ${pr.style.outlineColor}` : undefined,
                }}
              >
                {pr.id === 'keywords' ? (
                  <>
                    {pr.name.split(' ')[0]} <span style={{ color: pr.style.highlightColor }}>{pr.name.split(' ')[1]}</span>
                  </>
                ) : (
                  pr.name
                )}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <SelectField label="Font" value={style.fontFamily} options={FONT_CHOICES.map((f) => ({ value: f, label: f }))} onChange={(v) => set({ fontFamily: v, presetId: 'custom' })} />
        <SelectField
          label="Position"
          value={style.position}
          options={[
            { value: 'bottom', label: 'Bottom' },
            { value: 'middle', label: 'Middle' },
            { value: 'top', label: 'Top' },
          ]}
          onChange={(v) => set({ position: v })}
        />
        <SelectField
          label="Alignment"
          value={style.align}
          options={[
            { value: 'left', label: 'Left' },
            { value: 'center', label: 'Center' },
            { value: 'right', label: 'Right' },
          ]}
          onChange={(v) => set({ align: v })}
        />
        <SelectField label="Lines per caption" value={String(style.maxLines)} options={[1, 2, 3].map((n) => ({ value: String(n), label: String(n) }))} onChange={(v) => set({ maxLines: +v })} />
      </div>
      <Slider label="Font size" value={style.fontSize} min={16} max={120} step={1} format={(v) => `${Math.round(v)} px`} onChange={(v) => set({ fontSize: v, presetId: 'custom' })} />
      <Toggle label="Bold" checked={style.bold} onChange={(v) => set({ bold: v, presetId: 'custom' })} />
      <Slider label="Max characters per line" value={style.maxCharsPerLine} min={16} max={80} step={1} format={(v) => String(Math.round(v))} onChange={(v) => set({ maxCharsPerLine: Math.round(v) })} />
      <Slider label="Distance from edge" value={style.marginV} min={0} max={300} step={2} format={(v) => `${Math.round(v)} px`} onChange={(v) => set({ marginV: v })} />
      <ColorField label="Text color" value={style.color} onChange={(v) => set({ color: v, presetId: 'custom' })} />
      <ColorField label="Keyword highlight" value={style.highlightColor} onChange={(v) => set({ highlightColor: v })} />
      <ColorField label="Background" value={style.backgroundColor} onChange={(v) => set({ backgroundColor: v, presetId: 'custom' })} />
      <Slider label="Background opacity" value={style.backgroundOpacity} min={0} max={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set({ backgroundOpacity: v, presetId: 'custom' })} />
      <ColorField label="Outline" value={style.outlineColor} onChange={(v) => set({ outlineColor: v, presetId: 'custom' })} />
      <Slider label="Outline width" value={style.outlineWidth} min={0} max={8} step={0.5} format={(v) => `${v}`} onChange={(v) => set({ outlineWidth: v, presetId: 'custom' })} />
      <Slider label="Shadow" value={style.shadow} min={0} max={8} step={0.5} format={(v) => `${v}`} onChange={(v) => set({ shadow: v, presetId: 'custom' })} />
      <p className="text-[10px] text-muted">Tip: in a caption, wrap a word in *asterisks* to show it in the highlight color.</p>
    </div>
  );
};
