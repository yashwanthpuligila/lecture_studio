import React from 'react';
import { MousePointerClick, RotateCcw, Trash2 } from 'lucide-react';
import { FONT_CHOICES, updateSegment } from '../../../shared/editor/captions';
import { MAX_REVERSE_SEC } from '../../../shared/editor/exportGraph';
import {
  clipDuration,
  ClipPatch,
  defaultEffects,
  defaultTransform,
  detachAudio,
  findAsset,
  findClip,
  findTrack,
  isAudioTrack,
  updateClips,
} from '../../../shared/editor/timeline';
import type { Clip, EditorProject, TextStyle } from '../../../shared/editor/types';
import { formatDuration } from '../../lib/format';
import { useEditor } from '../EditorContext';
import { ColorField, EmptyState, NumberField, Section, SelectField, Slider, Toggle } from './controls';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const sec = (v: number) => `${v.toFixed(1)} s`;

export const Inspector: React.FC = () => {
  const ed = useEditor();
  const { project, selection } = ed;
  if (!project) return null;

  if (selection.captions.length === 1) return <CaptionInspector />;

  const clips = selection.clips.map((id) => findClip(project, id)).filter(Boolean) as Clip[];
  if (!clips.length) return <ProjectInspector />;
  if (clips.length > 1) {
    return (
      <div className="p-3 space-y-3">
        <p className="text-xs text-gray-300">{clips.length} clips selected</p>
        <Slider label="Volume" value={clips[0].audio.volume} min={0} max={2} format={pct} resetTo={1} onChange={(v) => ed.apply((p) => updateClips(p, selection.clips, { audio: { volume: v } }))} />
        <Slider label="Opacity" value={clips[0].transform.opacity} min={0} max={1} format={pct} resetTo={1} onChange={(v) => ed.apply((p) => updateClips(p, selection.clips, { transform: { opacity: v } }))} />
        <p className="text-[11px] text-muted">Drag the selection on the timeline to move the clips together.</p>
      </div>
    );
  }

  const c = clips[0];
  const track = findTrack(project, c.trackId)!;
  const asset = findAsset(project, c.assetId);
  const patch = (pt: ClipPatch) => ed.apply((p) => updateClips(p, [c.id], pt));
  const audioLane = isAudioTrack(track.kind);
  const hasPicture = !audioLane && (c.kind === 'text' || c.kind === 'freeze' || !!asset?.hasVideo);
  const hasSound = c.kind === 'media' && !!asset?.hasAudio && (audioLane || !c.audioDetached);

  return (
    <div className="text-xs">
      <Section title={c.kind === 'text' ? 'Text clip' : c.kind === 'freeze' ? 'Freeze frame' : 'Clip'}>
        <p className="text-[11px] text-gray-300 truncate" title={asset?.path}>
          {c.kind === 'text' ? c.text?.preset : asset?.name ?? 'Missing media'} · {track.name}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <NumberField label="Start" suffix="s" value={c.start} min={0} onCommit={(v) => patch({ start: v })} />
          <NumberField
            label="Duration"
            suffix="s"
            value={clipDuration(c)}
            min={0.1}
            onCommit={(v) => {
              // Stills and text can be any length; media is limited by the source
              if (c.kind !== 'media' || asset?.kind === 'image') patch({ out: c.in + v * c.speed });
              else patch({ out: Math.min(asset?.durationSec ?? Infinity, c.in + v * c.speed) });
            }}
          />
        </div>
        {c.kind === 'media' && asset?.kind !== 'image' && (
          <>
            <Slider
              label="Speed"
              value={c.speed}
              min={0.25}
              max={4}
              step={0.05}
              format={(v) => `${v.toFixed(2)}×`}
              resetTo={1}
              onChange={(v) => patch({ speed: v })}
            />
            <Toggle
              label="Reverse playback"
              checked={c.reverse}
              hint={`Reversing buffers the clip in memory, so it is limited to ${MAX_REVERSE_SEC / 60} minutes`}
              onChange={(v) => {
                if (v && c.out - c.in > MAX_REVERSE_SEC) return ed.notify('error', `Split the clip first: reverse works on clips under ${MAX_REVERSE_SEC / 60} minutes.`);
                patch({ reverse: v });
              }}
            />
          </>
        )}
      </Section>

      {c.kind === 'text' && c.text && <TextSection clip={c} patch={patch} />}

      {hasPicture && (
        <Section
          title="Transform"
          right={
            <button className="text-[10px] text-muted hover:text-white flex items-center gap-1" onClick={() => patch({ transform: c.kind === 'text' ? { scale: 1, rotation: 0, opacity: 1 } : defaultTransform() })}>
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          }
        >
          <div className="grid grid-cols-2 gap-2">
            <NumberField label="Position X" suffix="%" value={Math.round(c.transform.x * 1000) / 10} onCommit={(v) => patch({ transform: { x: v / 100 } })} />
            <NumberField label="Position Y" suffix="%" value={Math.round(c.transform.y * 1000) / 10} onCommit={(v) => patch({ transform: { y: v / 100 } })} />
          </div>
          <Slider label="Scale" value={c.transform.scale} min={0.05} max={3} format={pct} resetTo={1} onChange={(v) => patch({ transform: { scale: v } })} />
          <Slider label="Rotation" value={c.transform.rotation} min={-180} max={180} step={1} format={(v) => `${Math.round(v)}°`} resetTo={0} onChange={(v) => patch({ transform: { rotation: v } })} />
          <Slider label="Opacity" value={c.transform.opacity} min={0} max={1} format={pct} resetTo={1} onChange={(v) => patch({ transform: { opacity: v } })} />
          {c.kind !== 'text' && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                <Slider
                  key={side}
                  label={`Crop ${side}`}
                  value={c.transform.crop[side]}
                  min={0}
                  max={0.45}
                  format={pct}
                  resetTo={0}
                  onChange={(v) => patch({ transform: { crop: { [side]: v } } })}
                />
              ))}
            </div>
          )}
        </Section>
      )}

      {hasPicture && c.kind !== 'text' && (
        <Section
          title="Color & effects"
          right={
            <button className="text-[10px] text-muted hover:text-white flex items-center gap-1" onClick={() => patch({ effects: { ...defaultEffects(), fadeInSec: c.effects.fadeInSec, fadeOutSec: c.effects.fadeOutSec } })}>
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
          }
        >
          <Slider label="Brightness" value={c.effects.brightness} min={-0.5} max={0.5} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`} resetTo={0} onChange={(v) => patch({ effects: { brightness: v } })} />
          <Slider label="Contrast" value={c.effects.contrast} min={0.5} max={2} format={pct} resetTo={1} onChange={(v) => patch({ effects: { contrast: v } })} />
          <Slider label="Saturation" value={c.effects.saturation} min={0} max={2} format={pct} resetTo={1} onChange={(v) => patch({ effects: { saturation: v } })} />
          <Slider label="Exposure" value={c.effects.exposure} min={-2} max={2} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`} resetTo={0} onChange={(v) => patch({ effects: { exposure: v } })} />
          <Slider label="Sharpness" value={c.effects.sharpness} min={0} max={1.5} format={(v) => v.toFixed(2)} resetTo={0} onChange={(v) => patch({ effects: { sharpness: v } })} />
          <Slider label="Blur" value={c.effects.blur} min={0} max={20} step={0.5} format={(v) => v.toFixed(1)} resetTo={0} onChange={(v) => patch({ effects: { blur: v } })} />
          <p className="text-[10px] text-muted">Sharpness is applied on export only; the preview shows the other effects live.</p>
        </Section>
      )}

      {hasPicture && (
        <Section title="Transitions">
          <Slider label="Fade in" value={c.effects.fadeInSec} min={0} max={Math.min(5, clipDuration(c) / 2)} step={0.1} format={sec} resetTo={0} onChange={(v) => patch({ effects: { fadeInSec: v } })} />
          <Slider label="Fade out" value={c.effects.fadeOutSec} min={0} max={Math.min(5, clipDuration(c) / 2)} step={0.1} format={sec} resetTo={0} onChange={(v) => patch({ effects: { fadeOutSec: v } })} />
          <p className="text-[10px] text-muted">On the main track a fade dips to black; on upper tracks it dissolves over the clips below.</p>
        </Section>
      )}

      {hasSound && (
        <Section title="Audio">
          <Slider label="Volume" value={c.audio.volume} min={0} max={2} format={pct} resetTo={1} onChange={(v) => patch({ audio: { volume: v } })} />
          <Slider label="Fade in" value={c.audio.fadeInSec} min={0} max={Math.min(10, clipDuration(c) / 2)} step={0.1} format={sec} resetTo={0} onChange={(v) => patch({ audio: { fadeInSec: v } })} />
          <Slider label="Fade out" value={c.audio.fadeOutSec} min={0} max={Math.min(10, clipDuration(c) / 2)} step={0.1} format={sec} resetTo={0} onChange={(v) => patch({ audio: { fadeOutSec: v } })} />
          <Toggle label="Mute clip" checked={c.audio.muted} onChange={(v) => patch({ audio: { muted: v } })} />
          <Toggle label="Noise reduction" checked={c.audio.denoise} hint="FFmpeg FFT denoiser, applied on export" onChange={(v) => patch({ audio: { denoise: v } })} />
          {!audioLane && (
            <button
              className="btn w-full"
              onClick={() => {
                const r = detachAudio(project, c.id);
                if (!r.audioClipId) return ed.notify('error', 'Unlock a Voice track to detach audio.');
                ed.apply(() => r.project);
              }}
            >
              Detach audio to its own track
            </button>
          )}
        </Section>
      )}
      {c.kind === 'media' && !audioLane && c.audioDetached && (
        <Section title="Audio">
          <p className="text-[11px] text-muted">This clip's sound was detached to an audio track.</p>
          <button className="btn w-full" onClick={() => patch({ audioDetached: false })}>
            Use the clip's own audio again
          </button>
        </Section>
      )}

      <div className="p-3">
        <button className="btn-danger w-full" onClick={() => ed.apply((p) => ({ ...p, clips: p.clips.filter((x) => x.id !== c.id) }))}>
          <Trash2 className="w-3.5 h-3.5" /> Delete clip
        </button>
      </div>
    </div>
  );
};

const TextSection: React.FC<{ clip: Clip; patch: (p: ClipPatch) => void }> = ({ clip, patch }) => {
  const t = clip.text!;
  const style = (s: Partial<TextStyle>) => patch({ text: { style: s } });
  return (
    <Section title="Text">
      <textarea
        className="input !h-20 py-2 resize-none"
        value={t.text}
        onChange={(e) => patch({ text: { text: e.target.value }, name: e.target.value.slice(0, 40) })}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Type your text"
      />
      <div className="grid grid-cols-2 gap-2">
        <SelectField label="Font" value={t.style.fontFamily} options={FONT_CHOICES.map((f) => ({ value: f, label: f }))} onChange={(v) => style({ fontFamily: v })} />
        <SelectField
          label="Align"
          value={t.style.align}
          options={[
            { value: 'left', label: 'Left' },
            { value: 'center', label: 'Center' },
            { value: 'right', label: 'Right' },
          ]}
          onChange={(v) => style({ align: v })}
        />
      </div>
      <Slider label="Size" value={t.style.fontSize} min={12} max={200} step={1} format={(v) => `${Math.round(v)} px`} onChange={(v) => style({ fontSize: v })} />
      <div className="flex gap-4">
        <Toggle label="Bold" checked={t.style.bold} onChange={(v) => style({ bold: v })} />
        <Toggle label="Italic" checked={t.style.italic} onChange={(v) => style({ italic: v })} />
      </div>
      <ColorField label="Text color" value={t.style.color} onChange={(v) => style({ color: v })} />
      <ColorField label="Background" value={t.style.backgroundColor} onChange={(v) => style({ backgroundColor: v })} />
      <Slider label="Background opacity" value={t.style.backgroundOpacity} min={0} max={1} format={pct} onChange={(v) => style({ backgroundOpacity: v })} />
      <ColorField label="Outline" value={t.style.outlineColor} onChange={(v) => style({ outlineColor: v })} />
      <Slider label="Outline width" value={t.style.outlineWidth} min={0} max={10} step={0.5} format={(v) => `${v}`} onChange={(v) => style({ outlineWidth: v })} />
      <Slider label="Shadow" value={t.style.shadow} min={0} max={10} step={0.5} format={(v) => `${v}`} onChange={(v) => style({ shadow: v })} />
    </Section>
  );
};

const CaptionInspector: React.FC = () => {
  const ed = useEditor();
  const p = ed.project!;
  const seg = p.captions.segments.find((s) => s.id === ed.selection.captions[0]);
  if (!seg) return <ProjectInspector />;
  const set = (patch: { start?: number; end?: number; text?: string }) =>
    ed.apply((pr) => ({ ...pr, captions: { ...pr.captions, segments: updateSegment(pr.captions.segments, seg.id, patch) } }));
  return (
    <Section title="Caption">
      <textarea className="input !h-24 py-2 resize-none" value={seg.text} onChange={(e) => set({ text: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
      <p className="text-[10px] text-muted">Wrap a word in *asterisks* to highlight it.</p>
      <div className="grid grid-cols-2 gap-2">
        <NumberField label="Start" suffix="s" value={seg.start} min={0} onCommit={(v) => set({ start: Math.min(v, seg.end - 0.2) })} />
        <NumberField label="End" suffix="s" value={seg.end} min={0} onCommit={(v) => set({ end: Math.max(v, seg.start + 0.2) })} />
      </div>
      <button className="btn w-full" onClick={() => ed.playhead.set(seg.start)}>
        Jump to caption
      </button>
    </Section>
  );
};

const RESOLUTIONS = [
  { label: '720p', h: 720 },
  { label: '1080p', h: 1080 },
  { label: '1440p', h: 1440 },
  { label: '4K', h: 2160 },
];

const ProjectInspector: React.FC = () => {
  const ed = useEditor();
  const p = ed.project as EditorProject;
  const s = p.settings;
  const setHeight = (h: number) => {
    const ratio = s.width / s.height;
    const width = Math.round((h * ratio) / 2) * 2;
    ed.apply((pr) => ({ ...pr, settings: { ...pr.settings, width, height: h } }));
  };
  const short = Math.min(s.width, s.height);
  return (
    <div className="text-xs">
      <EmptyState icon={<MousePointerClick className="w-5 h-5" />} title="Select a clip to edit it">
        Its position, color, speed, audio and text settings appear here.
      </EmptyState>
      <Section title="Project">
        <SelectField
          label="Resolution"
          value={String(short)}
          options={RESOLUTIONS.map((r) => ({ value: String(r.h), label: `${r.label} (${s.aspect})` }))}
          onChange={(v) => setHeight(s.width >= s.height ? +v : Math.round((+v * s.height) / s.width / 2) * 2)}
        />
        <SelectField
          label="Frame rate"
          value={String(s.fps)}
          options={[24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: `${f} fps` }))}
          onChange={(v) => ed.apply((pr) => ({ ...pr, settings: { ...pr.settings, fps: +v } }))}
        />
        <dl className="grid grid-cols-2 gap-y-1 text-[11px]">
          <dt className="text-muted">Canvas</dt>
          <dd className="text-gray-300 text-right font-mono-numbers">
            {s.width}×{s.height}
          </dd>
          <dt className="text-muted">Length</dt>
          <dd className="text-gray-300 text-right font-mono-numbers">{formatDuration(ed.duration)}</dd>
          <dt className="text-muted">Clips</dt>
          <dd className="text-gray-300 text-right">{p.clips.length}</dd>
          <dt className="text-muted">Captions</dt>
          <dd className="text-gray-300 text-right">{p.captions.segments.length}</dd>
        </dl>
      </Section>
    </div>
  );
};
