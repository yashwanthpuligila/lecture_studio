import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Lock,
  Magnet,
  Merge,
  Minus,
  Plus,
  Scissors,
  Snowflake,
  Trash2,
  Type,
  Unlink,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import { moveSegment, updateSegment, MIN_CAPTION_SEC } from '../../../shared/editor/captions';
import {
  addAssetToTimeline,
  addClip,
  addTrack,
  canMerge,
  clipDuration,
  clipEnd,
  deleteClips,
  detachAudio,
  duplicateClips,
  findAsset,
  findClip,
  freezeFrame,
  isAudioTrack,
  isVisualTrack,
  makeTextClip,
  mergeClips,
  moveClips,
  moveTrack,
  renameTrack,
  setTrackFlag,
  snapPoints,
  snapTime,
  splitAt,
  trimClip,
} from '../../../shared/editor/timeline';
import type { CaptionSegment, Clip, EditorProject, MediaAsset, TextPreset, Track, TrackKind } from '../../../shared/editor/types';
import { WAVEFORM_PEAKS_PER_SEC } from '../../../shared/editor/types';
import { formatDuration } from '../../lib/format';
import { useStoreValue } from '../../lib/store';
import { loadWaveform, useEditor } from '../EditorContext';

export const ASSET_DRAG_TYPE = 'application/x-klh-asset';

const HEADER_W = 188;
const RULER_H = 26;
const TRACK_H: Record<TrackKind, number> = { video: 58, overlay: 48, graphics: 44, captions: 42, voice: 46, music: 46, sfx: 40 };
const TRACK_COLOR: Record<TrackKind, string> = {
  video: 'bg-blue-600/35 border-blue-400/60',
  overlay: 'bg-violet-600/30 border-violet-400/60',
  graphics: 'bg-amber-500/25 border-amber-400/60',
  captions: 'bg-emerald-600/25 border-emerald-400/60',
  voice: 'bg-sky-600/25 border-sky-400/60',
  music: 'bg-pink-600/25 border-pink-400/60',
  sfx: 'bg-orange-600/25 border-orange-400/60',
};
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];

type Drag =
  | { kind: 'move'; ids: string[]; base: EditorProject; origStart: number; dur: number; x0: number; moved: boolean }
  | { kind: 'trim'; id: string; edge: 'start' | 'end'; base: EditorProject; x0: number; moved: boolean }
  | { kind: 'capMove'; id: string; base: EditorProject; origStart: number; dur: number; x0: number; moved: boolean }
  | { kind: 'capTrim'; id: string; edge: 'start' | 'end'; base: EditorProject; x0: number; moved: boolean }
  | { kind: 'scrub' };

export const Timeline: React.FC = () => {
  const ed = useEditor();
  const { project, selection, playhead, playing } = ed;
  const scroller = useRef<HTMLDivElement>(null);
  const [pps, setPps] = useState(40); // pixels per second
  const [snap, setSnap] = useState(true);
  const [view, setView] = useState({ left: 0, width: 1200 });
  const [editingCaption, setEditingCaption] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const pressY = useRef(0);
  const ppsRef = useRef(pps);
  ppsRef.current = pps;

  const duration = ed.duration;
  const contentW = Math.max(view.width - HEADER_W, (duration + 30) * pps);

  // Fit the whole timeline when a project opens
  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!project || fittedFor.current === project.id || !scroller.current) return;
    fittedFor.current = project.id;
    const w = scroller.current.clientWidth - HEADER_W - 40;
    setPps(Math.min(200, Math.max(2, w / Math.max(20, projectEndSafe(project)))));
  }, [project]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) setView({ left: el.scrollLeft, width: el.clientWidth });
  };
  useEffect(() => {
    onScroll();
    const ro = new ResizeObserver(onScroll);
    if (scroller.current) ro.observe(scroller.current);
    return () => ro.disconnect();
  }, []);

  /** Timeline seconds under a client X coordinate. */
  const timeAt = useCallback((clientX: number) => {
    const el = scroller.current!;
    const rect = el.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left - HEADER_W + el.scrollLeft) / ppsRef.current);
  }, []);

  const zoomTo = (next: number, anchorClientX?: number) => {
    const el = scroller.current;
    const clamped = Math.min(400, Math.max(1, next));
    if (!el) return setPps(clamped);
    const anchorT = anchorClientX !== undefined ? timeAt(anchorClientX) : playhead.get();
    const anchorPx = anchorClientX !== undefined ? anchorClientX - el.getBoundingClientRect().left - HEADER_W : anchorT * pps - el.scrollLeft;
    setPps(clamped);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, anchorT * clamped - anchorPx);
    });
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey) {
      e.preventDefault();
      zoomTo(pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX);
    }
  };

  // --- Pointer interactions ---
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || !project) return;
      if (d.kind === 'scrub') {
        playhead.set(Math.min(timeAt(e.clientX), Math.max(duration, 0)));
        return;
      }
      const dx = e.clientX - d.x0;
      if (!d.moved) {
        // Ignore tiny jitters so a click selects without nudging the clip
        if (Math.abs(dx) < 3 && Math.abs(e.clientY - pressY.current) < 6) return;
        d.moved = true;
        ed.beginGesture();
      }
      const th = snap ? 8 / ppsRef.current : 0;
      const dt = dx / ppsRef.current;
      if (d.kind === 'move') {
        const pts = snapPoints(d.base, new Set(d.ids), playhead.get());
        const target = Math.max(0, d.origStart + dt);
        const s1 = snapTime(target, pts, th);
        const s2 = snapTime(target + d.dur, pts, th) - d.dur;
        const start = Math.abs(s1 - target) <= Math.abs(s2 - target) ? s1 : s2;
        const trackId = laneUnder(e);
        ed.apply(() => moveClips(d.base, d.ids, start - d.origStart, trackId ?? undefined), { record: false });
      } else if (d.kind === 'trim') {
        const pts = snapPoints(d.base, new Set([d.id]), playhead.get());
        const t = snapTime(timeAt(e.clientX), pts, th);
        ed.apply(() => trimClip(d.base, d.id, d.edge, t), { record: false });
      } else if (d.kind === 'capMove') {
        const pts = snapPoints(d.base, new Set(), playhead.get()).filter((p) => Math.abs(p - d.origStart) > 1e-3 && Math.abs(p - d.origStart - d.dur) > 1e-3);
        const target = Math.max(0, d.origStart + dt);
        const start = snapTime(target, pts, th);
        ed.apply((p) => ({ ...p, captions: { ...p.captions, segments: moveSegment(d.base.captions.segments, d.id, start - d.origStart) } }), { record: false });
      } else if (d.kind === 'capTrim') {
        const seg = d.base.captions.segments.find((s) => s.id === d.id);
        if (!seg) return;
        let t = snapTime(timeAt(e.clientX), snapPoints(d.base, new Set(), playhead.get()), th);
        const patch = d.edge === 'start' ? { start: Math.min(t, seg.end - MIN_CAPTION_SEC) } : { end: Math.max(t, seg.start + MIN_CAPTION_SEC) };
        ed.apply((p) => ({ ...p, captions: { ...p.captions, segments: updateSegment(d.base.captions.segments, d.id, patch) } }), { record: false });
      }
    };
    const up = () => {
      const d = drag.current;
      drag.current = null;
      if (d && d.kind !== 'scrub' && d.moved) ed.endGesture();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [project, snap, duration, ed, playhead, timeAt]);

  const onClipPointerDown = (e: React.PointerEvent, c: Clip) => {
    if (e.button !== 0 || !project) return;
    e.stopPropagation();
    pressY.current = e.clientY;
    const edge = (e.target as HTMLElement).dataset.edge as 'start' | 'end' | undefined;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    let ids = selection.clips;
    if (additive) {
      ids = ids.includes(c.id) ? ids.filter((x) => x !== c.id) : [...ids, c.id];
    } else if (!ids.includes(c.id) || edge) {
      ids = [c.id];
    }
    ed.setSelection({ clips: ids, captions: [] });
    if (additive && !ids.includes(c.id)) return;
    if (edge) {
      drag.current = { kind: 'trim', id: c.id, edge, base: project, x0: e.clientX, moved: false };
    } else {
      const group = ids.map((id) => findClip(project, id)).filter(Boolean) as Clip[];
      const origStart = Math.min(...group.map((g) => g.start));
      const dur = Math.max(...group.map(clipEnd)) - origStart;
      drag.current = { kind: 'move', ids, base: project, origStart, dur, x0: e.clientX, moved: false };
    }
  };

  const onCaptionPointerDown = (e: React.PointerEvent, s: CaptionSegment) => {
    if (e.button !== 0 || !project) return;
    e.stopPropagation();
    pressY.current = e.clientY;
    const edge = (e.target as HTMLElement).dataset.edge as 'start' | 'end' | undefined;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const ids = additive ? (selection.captions.includes(s.id) ? selection.captions.filter((x) => x !== s.id) : [...selection.captions, s.id]) : [s.id];
    ed.setSelection({ captions: ids, clips: [] });
    if (additive) return;
    drag.current = edge
      ? { kind: 'capTrim', id: s.id, edge, base: project, x0: e.clientX, moved: false }
      : { kind: 'capMove', id: s.id, base: project, origStart: s.start, dur: s.end - s.start, x0: e.clientX, moved: false };
  };

  const startScrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    playing.set(false);
    playhead.set(timeAt(e.clientX));
    drag.current = { kind: 'scrub' };
  };

  const onLanePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    ed.setSelection({ clips: [], captions: [] });
    startScrub(e);
  };

  const onDrop = (e: React.DragEvent, track: Track) => {
    const assetId = e.dataTransfer.getData(ASSET_DRAG_TYPE);
    if (!assetId || !project) return;
    e.preventDefault();
    const asset = findAsset(project, assetId);
    const t = snapTime(timeAt(e.clientX), snapPoints(project, new Set(), playhead.get()), snap ? 8 / pps : 0);
    const r = addAssetToTimeline(project, assetId, track.id, t);
    if (!r.clipId) {
      ed.notify('error', track.locked ? `"${track.name}" is locked.` : `${asset?.kind === 'audio' ? 'Audio' : asset?.kind === 'image' ? 'Images' : 'This media'} can't go on the "${track.name}" track.`);
      return;
    }
    ed.apply(() => r.project);
    ed.setSelection({ clips: [r.clipId], captions: [] });
  };

  if (!project) return null;

  const visibleFrom = Math.max(0, (view.left - 300) / pps);
  const visibleTo = (view.left + view.width + 300) / pps;
  const selClips = selection.clips;

  // --- Edit actions (also bound to keys in the editor page) ---
  const textTrack = project.tracks.find((t) => t.kind === 'graphics' && !t.locked) ?? project.tracks.find((t) => t.kind === 'overlay' && !t.locked);
  const addText = (preset: TextPreset) => {
    if (!textTrack) return ed.notify('error', 'Unlock the Images & Text track to add text.');
    const label = preset === 'title' ? 'Lecture Title' : preset === 'lowerThird' ? 'Dr. Name — KLH University' : preset === 'branding' ? 'KLH University' : 'Your text';
    const clip = makeTextClip(preset, label, textTrack.id, playhead.get(), project.settings.height);
    ed.apply((p) => addClip(p, clip));
    ed.setSelection({ clips: [clip.id], captions: [] });
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-ink-900">
      {/* Timeline toolbar */}
      <div className="h-10 shrink-0 flex items-center gap-1 px-2 border-b border-ink-600">
        <button className="icon-btn" title="Split at playhead (S)" onClick={() => ed.apply((p) => splitAt(p, playhead.get(), selClips.length ? selClips : undefined))}>
          <Scissors className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Delete (Del) — Shift+Del closes the gap" disabled={!selClips.length} onClick={() => ed.apply((p) => deleteClips(p, selClips))}>
          <Trash2 className="w-4 h-4" />
        </button>
        <button
          className="icon-btn"
          title="Duplicate (Ctrl+D)"
          disabled={!selClips.length}
          onClick={() => {
            const r = duplicateClips(project, selClips);
            ed.apply(() => r.project);
            ed.setSelection({ clips: r.newIds });
          }}
        >
          <Copy className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Merge two adjacent pieces of the same clip" disabled={!canMerge(project, selClips)} onClick={() => ed.apply((p) => mergeClips(p, selClips))}>
          <Merge className="w-4 h-4" />
        </button>
        <button
          className="icon-btn"
          title="Detach audio to the Voice track"
          disabled={selClips.length !== 1}
          onClick={() => {
            const r = detachAudio(project, selClips[0]);
            if (!r.audioClipId) return ed.notify('error', 'Select a video clip with sound that is not already detached.');
            ed.apply(() => r.project);
          }}
        >
          <Unlink className="w-4 h-4" />
        </button>
        <button
          className="icon-btn"
          title="Freeze frame at playhead (2 s)"
          disabled={selClips.length !== 1}
          onClick={() => {
            const next = freezeFrame(project, selClips[0], playhead.get(), 2);
            if (next === project) return ed.notify('error', 'Put the playhead over a video clip to freeze a frame.');
            ed.apply(() => next);
          }}
        >
          <Snowflake className="w-4 h-4" />
        </button>
        <div className="w-px h-5 bg-ink-600 mx-1" />
        <TextMenu onAdd={addText} />
        <AddTrackMenu onAdd={(k) => ed.apply((p) => addTrack(p, k))} />
        <div className="flex-1" />
        <button className={`icon-btn ${snap ? 'icon-btn-active' : ''}`} title="Snap to clips and playhead" onClick={() => setSnap(!snap)}>
          <Magnet className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Zoom out" onClick={() => zoomTo(pps / 1.4)}>
          <Minus className="w-4 h-4" />
        </button>
        <input type="range" className="range !w-28" min={0} max={100} value={Math.round((Math.log(pps) / Math.log(400)) * 100)} onChange={(e) => zoomTo(Math.pow(400, +e.target.value / 100))} title="Timeline zoom (Ctrl+scroll)" />
        <button className="icon-btn" title="Zoom in" onClick={() => zoomTo(pps * 1.4)}>
          <Plus className="w-4 h-4" />
        </button>
        <button
          className="btn-ghost !h-7"
          title="Fit timeline"
          onClick={() => {
            const w = (scroller.current?.clientWidth ?? 1000) - HEADER_W - 40;
            zoomTo(w / Math.max(10, duration));
            if (scroller.current) scroller.current.scrollLeft = 0;
          }}
        >
          <ZoomIn className="w-3.5 h-3.5" /> Fit
        </button>
      </div>

      {/* Tracks */}
      <div ref={scroller} className="flex-1 min-h-0 overflow-auto relative select-none" onScroll={onScroll} onWheel={onWheel}>
        <div style={{ width: HEADER_W + contentW }} className="relative">
          {/* Ruler */}
          <div className="sticky top-0 z-20 flex" style={{ height: RULER_H }}>
            <div className="sticky left-0 z-30 bg-ink-900 border-b border-r border-ink-600 text-[10px] text-muted flex items-center px-3" style={{ width: HEADER_W, minWidth: HEADER_W }}>
              {project.tracks.length} tracks · {formatDuration(duration)}
            </div>
            <Ruler pps={pps} from={visibleFrom} to={visibleTo} width={contentW} onPointerDown={startScrub} />
          </div>

          {project.tracks.map((track, i) => (
            <div key={track.id} className="flex border-b border-ink-600/70" style={{ height: TRACK_H[track.kind] }}>
              <TrackHeader
                track={track}
                index={i}
                count={project.tracks.length}
                renaming={renaming === track.id}
                onRename={(name) => {
                  setRenaming(null);
                  if (name !== null) ed.apply((p) => renameTrack(p, track.id, name));
                }}
                onStartRename={() => setRenaming(track.id)}
                onToggle={(flag) => ed.apply((p) => setTrackFlag(p, track.id, flag))}
                onMove={(dir) => ed.apply((p) => moveTrack(p, track.id, dir))}
              />
              <div
                data-lane={track.id}
                className={`relative timeline-grid ${track.locked ? 'bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgba(148,163,184,0.05)_6px,rgba(148,163,184,0.05)_12px)]' : ''} ${track.hidden ? 'opacity-50' : ''}`}
                style={{ width: contentW, backgroundSize: `${Math.max(20, pps * tickStep(pps))}px 100%` }}
                onPointerDown={onLanePointerDown}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                  }
                }}
                onDrop={(e) => onDrop(e, track)}
              >
                {track.kind === 'captions'
                  ? project.captions.segments
                      .filter((s) => s.end >= visibleFrom && s.start <= visibleTo)
                      .map((s) => (
                        <CaptionBlock
                          key={s.id}
                          seg={s}
                          pps={pps}
                          selected={selection.captions.includes(s.id)}
                          editing={editingCaption === s.id}
                          locked={track.locked}
                          onPointerDown={(e) => !track.locked && onCaptionPointerDown(e, s)}
                          onStartEdit={() => !track.locked && setEditingCaption(s.id)}
                          onCommit={(text) => {
                            setEditingCaption(null);
                            if (text !== null && text.trim() && text !== s.text) {
                              ed.apply((p) => ({ ...p, captions: { ...p.captions, segments: updateSegment(p.captions.segments, s.id, { text: text.trim() }) } }));
                            }
                          }}
                        />
                      ))
                  : project.clips
                      .filter((c) => c.trackId === track.id && clipEnd(c) >= visibleFrom && c.start <= visibleTo)
                      .map((c) => (
                        <ClipBlock
                          key={c.id}
                          clip={c}
                          asset={findAsset(project, c.assetId)}
                          track={track}
                          pps={pps}
                          selected={selClips.includes(c.id)}
                          onPointerDown={(e) => !track.locked && onClipPointerDown(e, c)}
                        />
                      ))}
              </div>
            </div>
          ))}

          <PlayheadLine pps={pps} scroller={scroller} />
        </div>
      </div>
    </div>
  );
};

function projectEndSafe(p: EditorProject) {
  return Math.max(0, ...p.clips.map(clipEnd), ...p.captions.segments.map((s) => s.end));
}

function laneUnder(e: PointerEvent): string | null {
  const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
  return (el?.closest('[data-lane]') as HTMLElement | null)?.dataset.lane ?? null;
}

const tickStep = (pps: number) => TICK_STEPS.find((s) => s * pps >= 70) ?? 3600;

const Ruler: React.FC<{ pps: number; from: number; to: number; width: number; onPointerDown: (e: React.PointerEvent) => void }> = ({ pps, from, to, width, onPointerDown }) => {
  const step = tickStep(pps);
  const ticks: number[] = [];
  for (let t = Math.floor(from / step) * step; t <= to; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return (
    <div className="relative bg-ink-900 border-b border-ink-600 cursor-col-resize" style={{ width }} onPointerDown={onPointerDown}>
      {ticks.map((t) => (
        <div key={t} className="absolute top-0 h-full border-l border-ink-500/70" style={{ left: t * pps }}>
          <span className="absolute top-1 left-1 text-[10px] font-mono-numbers text-muted whitespace-nowrap">{formatRulerTime(t, step)}</span>
        </div>
      ))}
    </div>
  );
};

function formatRulerTime(t: number, step: number) {
  if (step < 1) return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  return formatDuration(t);
}

const PlayheadLine: React.FC<{ pps: number; scroller: React.RefObject<HTMLDivElement | null> }> = ({ pps, scroller }) => {
  const { playhead, playing } = useEditor();
  const t = useStoreValue(playhead);
  const isPlaying = useStoreValue(playing);
  const x = HEADER_W + t * pps;
  // Follow the playhead while playing
  useEffect(() => {
    const el = scroller.current;
    if (!el || !isPlaying) return;
    const local = x - el.scrollLeft;
    if (local > el.clientWidth - 40 || local < HEADER_W) el.scrollLeft = x - HEADER_W - 40;
  }, [x, isPlaying, scroller]);
  return (
    <div className="absolute top-0 bottom-0 z-10 pointer-events-none" style={{ left: x }}>
      <div className="absolute -left-[5px] top-0 w-[11px] h-3 bg-red-500 rounded-b-sm" />
      <div className="absolute left-0 top-0 bottom-0 w-px bg-red-500" />
    </div>
  );
};

const TrackHeader: React.FC<{
  track: Track;
  index: number;
  count: number;
  renaming: boolean;
  onStartRename: () => void;
  onRename: (name: string | null) => void;
  onToggle: (flag: 'muted' | 'hidden' | 'locked') => void;
  onMove: (dir: -1 | 1) => void;
}> = ({ track, index, count, renaming, onStartRename, onRename, onToggle, onMove }) => {
  const visual = isVisualTrack(track.kind);
  const audible = track.kind !== 'graphics' && track.kind !== 'captions';
  return (
    <div className="sticky left-0 z-10 bg-ink-800 border-r border-ink-600 flex items-center gap-1 px-2 group" style={{ width: HEADER_W, minWidth: HEADER_W }}>
      <span className={`w-1 self-stretch my-2 rounded-full ${TRACK_COLOR[track.kind].split(' ')[0]}`} />
      <div className="flex-1 min-w-0" onDoubleClick={onStartRename} title="Double-click to rename">
        {renaming ? (
          <input
            autoFocus
            defaultValue={track.name}
            className="input !h-6 !px-1.5"
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') onRename((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') onRename(null);
            }}
            onBlur={(e) => onRename(e.target.value)}
          />
        ) : (
          <p className="text-[11px] font-medium text-gray-200 truncate">{track.name}</p>
        )}
      </div>
      <div className="flex items-center">
        {visual && (
          <button className="icon-btn !w-6 !h-6" title={track.hidden ? 'Show track' : 'Hide track'} onClick={() => onToggle('hidden')}>
            {track.hidden ? <EyeOff className="w-3.5 h-3.5 text-amber-400" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        )}
        {audible && (
          <button className="icon-btn !w-6 !h-6" title={track.muted ? 'Unmute track' : 'Mute track'} onClick={() => onToggle('muted')}>
            {track.muted ? <VolumeX className="w-3.5 h-3.5 text-red-400" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
        )}
        <button className="icon-btn !w-6 !h-6" title={track.locked ? 'Unlock track' : 'Lock track'} onClick={() => onToggle('locked')}>
          {track.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5" />}
        </button>
        <div className="hidden group-hover:flex flex-col">
          <button className="text-muted hover:text-white disabled:opacity-20" disabled={index === 0} onClick={() => onMove(-1)} title="Move track up">
            <ArrowUp className="w-3 h-3" />
          </button>
          <button className="text-muted hover:text-white disabled:opacity-20" disabled={index === count - 1} onClick={() => onMove(1)} title="Move track down">
            <ArrowDown className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
};

const ClipBlock = memo(function ClipBlock({
  clip,
  asset,
  track,
  pps,
  selected,
  onPointerDown,
}: {
  clip: Clip;
  asset?: MediaAsset;
  track: Track;
  pps: number;
  selected: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  const w = Math.max(4, clipDuration(clip) * pps);
  const audioLane = isAudioTrack(track.kind);
  const showThumb = !audioLane && asset?.thumbnail && clip.kind !== 'text';
  const showWave = !!asset?.hasAudio && clip.kind === 'media' && (audioLane || (track.kind === 'video' && !clip.audioDetached));
  const label = clip.kind === 'text' ? clip.text?.text || 'Text' : clip.name || asset?.name || 'Clip';
  return (
    <div
      className={`absolute top-1 bottom-1 rounded-md border overflow-hidden cursor-grab active:cursor-grabbing ${TRACK_COLOR[track.kind]} ${
        selected ? 'ring-2 ring-white/90 z-[5]' : ''
      } ${asset?.missing ? '!bg-red-900/50 !border-red-500' : ''}`}
      style={{ left: clip.start * pps, width: w }}
      onPointerDown={onPointerDown}
      title={`${label} — ${formatDuration(clipDuration(clip))}`}
    >
      {showThumb && (
        <div className="absolute inset-0 opacity-35" style={{ backgroundImage: `url(${asset!.thumbnail})`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' }} />
      )}
      {showWave && <Waveform asset={asset!} clip={clip} width={w} height={audioLane ? 30 : 16} />}
      <div className="relative flex items-center gap-1 px-1.5 pt-0.5 text-[10px] font-medium text-white/95 whitespace-nowrap">
        {clip.kind === 'text' && <Type className="w-3 h-3 shrink-0" />}
        {asset?.kind === 'image' && <ImageIcon className="w-3 h-3 shrink-0" />}
        {clip.kind === 'freeze' && <Snowflake className="w-3 h-3 shrink-0" />}
        <span className="truncate">{asset?.missing ? `Missing: ${label}` : label}</span>
        {clip.speed !== 1 && <span className="px-1 rounded bg-black/40">{clip.speed}×</span>}
        {clip.reverse && <span className="px-1 rounded bg-black/40">rev</span>}
        {(clip.audio.muted || clip.audioDetached) && !audioLane && asset?.hasAudio && <VolumeX className="w-3 h-3 shrink-0 text-white/70" />}
      </div>
      <div data-edge="start" className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
      <div data-edge="end" className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
    </div>
  );
});

const CaptionBlock = memo(function CaptionBlock({
  seg,
  pps,
  selected,
  editing,
  locked,
  onPointerDown,
  onStartEdit,
  onCommit,
}: {
  seg: CaptionSegment;
  pps: number;
  selected: boolean;
  editing: boolean;
  locked: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onStartEdit: () => void;
  onCommit: (text: string | null) => void;
}) {
  const w = Math.max(6, (seg.end - seg.start) * pps);
  return (
    <div
      className={`absolute top-1 bottom-1 rounded border ${TRACK_COLOR.captions} ${selected ? 'ring-2 ring-white/90 z-[5]' : ''} ${locked ? '' : 'cursor-grab'}`}
      style={{ left: seg.start * pps, width: w }}
      onPointerDown={onPointerDown}
      onDoubleClick={onStartEdit}
      title={`${seg.text}\nDouble-click to edit`}
    >
      {editing ? (
        <input
          autoFocus
          defaultValue={seg.text}
          className="absolute inset-0 z-10 bg-ink-950 text-[11px] text-white px-1 outline-none border border-blue-500 rounded min-w-[220px]"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') onCommit((e.target as HTMLInputElement).value);
            if (e.key === 'Escape') onCommit(null);
          }}
          onBlur={(e) => onCommit(e.target.value)}
        />
      ) : (
        <span className="block px-1.5 pt-1 text-[10px] text-white/90 leading-tight line-clamp-2 pointer-events-none">{seg.text}</span>
      )}
      <div data-edge="start" className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
      <div data-edge="end" className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40" />
    </div>
  );
});

/** Audio peaks for the part of the source the clip uses. */
const Waveform: React.FC<{ asset: MediaAsset; clip: Clip; width: number; height: number }> = ({ asset, clip, width, height }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Uint8Array | null>(null);
  useEffect(() => {
    let alive = true;
    if (!asset.missing) loadWaveform(asset.path).then((p) => alive && setPeaks(p)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [asset.path, asset.missing]);
  const cw = Math.min(4000, Math.max(1, Math.round(width)));
  useEffect(() => {
    const cv = ref.current;
    if (!cv || !peaks) return;
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, cw, height);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const srcLen = clip.out - clip.in;
    for (let x = 0; x < cw; x++) {
      const frac = x / cw;
      const src = clip.reverse ? clip.out - frac * srcLen : clip.in + frac * srcLen;
      const i0 = Math.floor(src * WAVEFORM_PEAKS_PER_SEC);
      const i1 = Math.max(i0 + 1, Math.floor((src + srcLen / cw) * WAVEFORM_PEAKS_PER_SEC));
      let m = 0;
      for (let i = i0; i < i1 && i < peaks.length; i++) m = Math.max(m, peaks[i]);
      const h = Math.max(1, (m / 255) * height * clip.audio.volume);
      ctx.fillRect(x, height - h, 1, h);
    }
  }, [peaks, cw, height, clip.in, clip.out, clip.reverse, clip.audio.volume]);
  return <canvas ref={ref} width={cw} height={height} className="absolute bottom-0 left-0 pointer-events-none" style={{ width, height }} />;
};

const TextMenu: React.FC<{ onAdd: (p: TextPreset) => void }> = ({ onAdd }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button className="btn-ghost !h-7" onClick={() => setOpen(!open)} title="Add text, titles and branding">
        <Type className="w-3.5 h-3.5" /> Text
      </button>
      {open && (
        <div className="absolute left-0 top-8 z-40 w-44 panel p-1 shadow-xl" onMouseLeave={() => setOpen(false)}>
          {(
            [
              ['title', 'Title'],
              ['lowerThird', 'Lower third'],
              ['plain', 'Text'],
              ['branding', 'University branding'],
            ] as [TextPreset, string][]
          ).map(([p, label]) => (
            <button
              key={p}
              className="w-full text-left px-2.5 py-1.5 rounded-md text-xs text-gray-200 hover:bg-ink-700"
              onClick={() => {
                setOpen(false);
                onAdd(p);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const AddTrackMenu: React.FC<{ onAdd: (k: TrackKind) => void }> = ({ onAdd }) => {
  const [open, setOpen] = useState(false);
  const kinds: [TrackKind, string][] = [
    ['overlay', 'Overlay video'],
    ['graphics', 'Images & text'],
    ['voice', 'Voice'],
    ['music', 'Music'],
    ['sfx', 'Sound effects'],
  ];
  return (
    <div className="relative">
      <button className="btn-ghost !h-7" onClick={() => setOpen(!open)}>
        <Plus className="w-3.5 h-3.5" /> Track
      </button>
      {open && (
        <div className="absolute left-0 top-8 z-40 w-40 panel p-1 shadow-xl" onMouseLeave={() => setOpen(false)}>
          {kinds.map(([k, label]) => (
            <button
              key={k}
              className="w-full text-left px-2.5 py-1.5 rounded-md text-xs text-gray-200 hover:bg-ink-700"
              onClick={() => {
                setOpen(false);
                onAdd(k);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
