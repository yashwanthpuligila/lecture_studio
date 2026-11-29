import React, { useEffect, useRef, useState } from 'react';
import { ChevronFirst, ChevronLast, Expand, Pause, Play, StepBack, StepForward, Subtitles } from 'lucide-react';
import { findClip, findTrack, isVisualTrack, updateClips } from '../../../shared/editor/timeline';
import type { AspectRatio } from '../../../shared/editor/types';
import { timecode } from '../../lib/format';
import { useStoreValue } from '../../lib/store';
import { useEditor } from '../EditorContext';
import { PreviewEngine } from '../engine/previewEngine';

const ASPECTS: { value: AspectRatio; label: string; size: (h: number) => [number, number] }[] = [
  { value: '16:9', label: '16:9 Landscape', size: (h) => [Math.round((h * 16) / 9 / 2) * 2, h] },
  { value: '9:16', label: '9:16 Vertical', size: (h) => [h, Math.round((h * 16) / 9 / 2) * 2] },
  { value: '1:1', label: '1:1 Square', size: (h) => [h, h] },
  { value: '4:3', label: '4:3 Classic', size: (h) => [Math.round((h * 4) / 3 / 2) * 2, h] },
];

const QUALITIES = [
  { value: 1, label: 'Full' },
  { value: 0.5, label: 'Half' },
  { value: 0.25, label: 'Quarter' },
];

export const PreviewMonitor: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const ed = useEditor();
  const { project, playhead, playing, duration } = ed;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<PreviewEngine | null>(null);
  const [quality, setQuality] = useState(compact ? 0.5 : 0.5);
  const [captionsOn, setCaptionsOn] = useState(true);
  const isPlaying = useStoreValue(playing);
  const t = useStoreValue(playhead);
  const projectRef = useRef(project);
  projectRef.current = project;
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const redraw = useRef<() => void>(() => undefined);

  // Engine lifecycle
  useEffect(() => {
    const engine = new PreviewEngine(canvasRef.current!);
    engineRef.current = engine;    redraw.current = () => engine.render(playhead.get(), playing.get());
    engine.onNeedsRedraw = () => {
      if (!playing.get()) redraw.current();
    };
    return () => {
      playing.set(false);
      engine.destroy();
      engineRef.current = null;
    };
  }, [playhead, playing]);

  useEffect(() => {
    engineRef.current?.setProject(project);
    redraw.current();
  }, [project]);

  useEffect(() => {
    engineRef.current?.setScale(quality);
    redraw.current();
  }, [quality]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.showCaptions = captionsOn;
    redraw.current();
  }, [captionsOn]);

  // Redraw on seek while paused
  useEffect(() => {
    if (!isPlaying) redraw.current();
  }, [t, isPlaying]);

  // Playback clock: wall time drives the playhead; media elements follow it
  useEffect(() => {
    if (!isPlaying) {
      engineRef.current?.pauseAll();
      redraw.current();
      return;
    }
    if (playhead.get() >= durationRef.current - 0.01) playhead.set(0);
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = playhead.get() + dt;
      if (next >= durationRef.current) {
        playhead.set(durationRef.current);
        playing.set(false);
        return;
      }
      playhead.set(next);
      engineRef.current?.render(next, true);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, playhead, playing]);

  const fps = project?.settings.fps ?? 30;
  const step = (frames: number) => {
    playing.set(false);
    playhead.set(Math.min(duration, Math.max(0, playhead.get() + frames / fps)));
  };

  // Drag the selected picture or text in the monitor to reposition it
  const drag = useRef<{ id: string; x0: number; y0: number; px: number; py: number } | null>(null);
  const selectedVisual = (() => {
    if (!project || ed.selection.clips.length !== 1) return null;
    const c = findClip(project, ed.selection.clips[0]);
    const tr = c && findTrack(project, c.trackId);
    return c && tr && isVisualTrack(tr.kind) && !tr.locked ? c : null;
  })();

  const onPointerDown = (e: React.PointerEvent) => {
    if (!selectedVisual || !canvasRef.current) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: selectedVisual.id, x0: selectedVisual.transform.x, y0: selectedVisual.transform.y, px: e.clientX, py: e.clientY };
    ed.beginGesture();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!d || !rect) return;
    const x = d.x0 + (e.clientX - d.px) / rect.width;
    const y = d.y0 + (e.clientY - d.py) / rect.height;
    const snap = (v: number) => (Math.abs(v - 0.5) < 0.01 ? 0.5 : Math.round(v * 1000) / 1000);
    ed.apply((p) => updateClips(p, [d.id], { transform: { x: snap(x), y: snap(y) } }), { record: false });
  };
  const onPointerUp = () => {
    if (drag.current) ed.endGesture();
    drag.current = null;
  };

  const setAspect = (aspect: AspectRatio) => {
    if (!project) return;
    const base = Math.min(project.settings.width, project.settings.height);
    const [width, height] = ASPECTS.find((a) => a.value === aspect)!.size(base);
    ed.apply((p) => ({ ...p, settings: { ...p.settings, aspect, width, height } }));
  };

  const aspect = project ? project.settings.width / project.settings.height : 16 / 9;

  // Fit the canvas inside the available area while keeping the project's aspect ratio
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setBox({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fitW = Math.max(0, Math.min(box.w, box.h * aspect));
  const fitH = fitW / aspect;

  return (
    <div className="flex flex-col h-full min-h-0 bg-ink-950">
      <div ref={boxRef} className="flex-1 min-h-0 flex items-center justify-center m-3">
        <div className="relative shadow-2xl shadow-black/50" style={{ width: fitW, height: fitH }}>
          <canvas
            ref={canvasRef}
            className={`w-full h-full bg-black rounded-md ${selectedVisual ? 'cursor-move' : ''}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onDoubleClick={() => canvasRef.current?.requestFullscreen().catch(() => undefined)}
          />
          {!project?.clips.length && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-muted pointer-events-none">
              Drag media onto the timeline to start editing
            </div>
          )}
        </div>
      </div>

      <div className="h-11 shrink-0 flex items-center gap-1 px-3 border-t border-ink-600 bg-ink-900">
        <span className="font-mono-numbers text-xs text-gray-200 w-24">{timecode(t, fps)}</span>
        <span className="font-mono-numbers text-[11px] text-muted w-24">/ {timecode(duration, fps)}</span>
        <div className="flex-1 flex items-center justify-center gap-0.5">
          <button className="icon-btn" title="Go to start (Home)" onClick={() => { playing.set(false); playhead.set(0); }}>
            <ChevronFirst className="w-4 h-4" />
          </button>
          <button className="icon-btn" title="Previous frame (←)" onClick={() => step(-1)}>
            <StepBack className="w-4 h-4" />
          </button>
          <button
            className="w-9 h-9 rounded-full bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center disabled:opacity-40"
            title="Play / Pause (Space)"
            disabled={!duration}
            onClick={() => playing.set(!playing.get())}
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button className="icon-btn" title="Next frame (→)" onClick={() => step(1)}>
            <StepForward className="w-4 h-4" />
          </button>
          <button className="icon-btn" title="Go to end (End)" onClick={() => { playing.set(false); playhead.set(duration); }}>
            <ChevronLast className="w-4 h-4" />
          </button>
        </div>
        <button className={`icon-btn ${captionsOn ? 'icon-btn-active' : ''}`} title="Show captions in preview" onClick={() => setCaptionsOn(!captionsOn)}>
          <Subtitles className="w-4 h-4" />
        </button>
        <select
          className="input !w-auto !h-7 !text-[11px]"
          value={quality}
          title="Preview resolution (export is always full quality)"
          onChange={(e) => setQuality(parseFloat(e.target.value))}
        >
          {QUALITIES.map((q) => (
            <option key={q.value} value={q.value}>
              {q.label}
            </option>
          ))}
        </select>
        {!compact && (
          <select className="input !w-auto !h-7 !text-[11px]" value={project?.settings.aspect ?? '16:9'} title="Project aspect ratio" onChange={(e) => setAspect(e.target.value as AspectRatio)}>
            {ASPECTS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        )}
        <button className="icon-btn" title="Fullscreen preview" onClick={() => canvasRef.current?.requestFullscreen().catch(() => undefined)}>
          <Expand className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
