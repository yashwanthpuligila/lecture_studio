import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderOpen, Loader2, Play, X, XCircle } from 'lucide-react';
import type { CaptionExportMode, ExportCodec, ExportOptions } from '../../../shared/editor/types';
import { errorMessage, formatDuration } from '../../lib/format';
import { waitForJob, useJob } from '../../lib/jobs';
import { useEditor } from '../EditorContext';
import { ProgressBar, SelectField, Toggle } from './controls';

const PRESETS = [
  { id: '1080p', label: '1080p Full HD', h: 1080 },
  { id: '720p', label: '720p HD', h: 720 },
  { id: '2160p', label: '4K UHD', h: 2160 },
  { id: 'custom', label: 'Custom', h: 0 },
] as const;

interface Result {
  path: string;
  sidecars: string[];
  durationSec: number;
  encoder: string;
}

export const ExportDialog: React.FC<{ onClose: () => void; initialCaptions?: CaptionExportMode }> = ({ onClose, initialCaptions }) => {
  const ed = useEditor();
  const p = ed.project!;
  const ratio = p.settings.width / p.settings.height;
  const [preset, setPreset] = useState<(typeof PRESETS)[number]['id']>(p.settings.height >= 2160 ? '2160p' : p.settings.height >= 1080 ? '1080p' : '720p');
  const [customW, setCustomW] = useState(p.settings.width);
  const [customH, setCustomH] = useState(p.settings.height);
  const [fps, setFps] = useState(p.settings.fps);
  const [codec, setCodec] = useState<ExportCodec>('h264');
  const [hardware, setHardware] = useState(true);
  const [quality, setQuality] = useState<ExportOptions['quality']>('balanced');
  const [bitrate, setBitrate] = useState(0);
  const [captions, setCaptions] = useState<CaptionExportMode>(initialCaptions ?? (p.captions.segments.length ? 'burn' : 'none'));
  const [output, setOutput] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useJob(jobId);

  useEffect(() => {
    window.electronAPI.exporter.defaultPath(p.id, p.name).then(setOutput).catch(() => undefined);
  }, [p.id, p.name]);

  const size = (() => {
    if (preset === 'custom') return { w: customW, h: customH };
    const h = PRESETS.find((x) => x.id === preset)!.h;
    // Presets set the short side, so vertical projects export vertical
    return ratio >= 1 ? { w: Math.round((h * ratio) / 2) * 2, h } : { w: h, h: Math.round(h / ratio / 2) * 2 };
  })();

  const running = !!jobId && !result && !error;

  const start = async () => {
    setError(null);
    setResult(null);
    const options: ExportOptions = {
      outputPath: output,
      width: size.w,
      height: size.h,
      fps,
      codec,
      hardware,
      videoBitrateKbps: bitrate,
      quality,
      audioBitrateKbps: 192,
      captions,
    };
    try {
      if (!ed.duration) throw new Error('The timeline is empty.');
      const id = await window.electronAPI.exporter.start(p, options);
      setJobId(id);
      const res = await waitForJob<Result>(id);
      setResult(res);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const noCaptions = !p.captions.segments.length;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-6" onKeyDown={(e) => e.stopPropagation()}>
      <div className="panel w-full max-w-xl shadow-2xl">
        <div className="flex items-center justify-between px-5 h-12 border-b border-ink-600">
          <h2 className="text-sm font-semibold text-white">Export video</h2>
          <button className="icon-btn" onClick={onClose} disabled={running} title={running ? 'Cancel the export first' : 'Close'}>
            <X className="w-4 h-4" />
          </button>
        </div>

        {result ? (
          <div className="p-6 space-y-4 text-center">
            <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto" />
            <div>
              <p className="text-sm font-semibold text-white">Export complete</p>
              <p className="text-[11px] text-muted mt-1 break-all">{result.path}</p>
              <p className="text-[11px] text-muted">
                {formatDuration(result.durationSec)} · {result.encoder}
                {result.sidecars.length ? ` · subtitles: ${result.sidecars.map((s) => s.split(/[\\/]/).pop()).join(', ')}` : ''}
              </p>
            </div>
            <div className="flex justify-center gap-2">
              <button className="btn-primary" onClick={() => window.electronAPI.files.open(result.path)}>
                <Play className="w-3.5 h-3.5" /> Open video
              </button>
              <button className="btn" onClick={() => window.electronAPI.files.reveal(result.path)}>
                <FolderOpen className="w-3.5 h-3.5" /> Show in Explorer
              </button>
              <button className="btn" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <SelectField label="Preset" value={preset} options={PRESETS.map((x) => ({ value: x.id, label: x.label }))} onChange={setPreset} />
              <SelectField
                label="Frame rate"
                value={String(fps)}
                options={[24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: `${f} fps` }))}
                onChange={(v) => setFps(+v)}
              />
              {preset === 'custom' && (
                <>
                  <label className="block">
                    <span className="field-label">Width</span>
                    <input className="input" type="number" min={160} max={7680} step={2} value={customW} onChange={(e) => setCustomW(+e.target.value)} />
                  </label>
                  <label className="block">
                    <span className="field-label">Height</span>
                    <input className="input" type="number" min={120} max={4320} step={2} value={customH} onChange={(e) => setCustomH(+e.target.value)} />
                  </label>
                </>
              )}
              <SelectField
                label="Codec"
                value={codec}
                options={[
                  { value: 'h264', label: 'H.264 (plays everywhere)' },
                  { value: 'h265', label: 'H.265 / HEVC (smaller files)' },
                ]}
                onChange={setCodec}
              />
              <SelectField
                label="Quality"
                value={quality}
                options={[
                  { value: 'high', label: 'High (larger file)' },
                  { value: 'balanced', label: 'Balanced' },
                  { value: 'small', label: 'Small file' },
                ]}
                onChange={setQuality}
              />
              <SelectField
                label="Bitrate"
                value={String(bitrate)}
                options={[
                  { value: '0', label: 'Automatic (by quality)' },
                  { value: '2500', label: '2.5 Mbps' },
                  { value: '5000', label: '5 Mbps' },
                  { value: '8000', label: '8 Mbps' },
                  { value: '12000', label: '12 Mbps' },
                  { value: '20000', label: '20 Mbps' },
                  { value: '40000', label: '40 Mbps (4K)' },
                ]}
                onChange={(v) => setBitrate(+v)}
              />
              <SelectField<CaptionExportMode>
                label="Captions"
                value={noCaptions ? 'none' : captions}
                options={
                  noCaptions
                    ? [{ value: 'none', label: 'No captions in this project' }]
                    : [
                        { value: 'burn', label: 'Burn into video' },
                        { value: 'burn+srt', label: 'Burn in + SRT file' },
                        { value: 'srt', label: 'Separate SRT file' },
                        { value: 'vtt', label: 'Separate VTT file' },
                        { value: 'none', label: 'Export without captions' },
                      ]
                }
                onChange={setCaptions}
              />
            </div>
            <Toggle
              label="Use hardware encoder when available (H.264)"
              checked={hardware && codec === 'h264'}
              hint="NVIDIA NVENC, Intel Quick Sync or AMD AMF; falls back to the CPU encoder automatically"
              onChange={setHardware}
            />
            <div>
              <span className="field-label">Save to</span>
              <div className="flex gap-2">
                <input className="input font-mono-numbers !text-[11px]" value={output} readOnly title={output} />
                <button
                  className="btn"
                  disabled={running}
                  onClick={async () => {
                    const chosen = await window.electronAPI.exporter.chooseOutput(output);
                    if (chosen) setOutput(chosen);
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Browse
                </button>
              </div>
            </div>
            <p className="text-[11px] text-muted">
              {size.w}×{size.h} · {fps} fps · {formatDuration(ed.duration)} · the original recordings are never changed
            </p>

            {running && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-gray-300 flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" /> {job?.message ?? 'Starting'}
                  </span>
                  <span className="text-muted font-mono-numbers">
                    {job && job.progress >= 0 ? `${Math.round(job.progress * 100)}%` : ''}
                    {job?.etaSec !== undefined && job.progress > 0 ? ` · ${formatDuration(job.etaSec)} left` : ''}
                  </span>
                </div>
                <ProgressBar value={job?.progress ?? -1} />
              </div>
            )}
            {error && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-200">
                <XCircle className="w-4 h-4 shrink-0 mt-px" /> <span className="break-words">{error}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              {running ? (
                <button className="btn-danger" onClick={() => jobId && window.electronAPI.jobs.cancel(jobId)}>
                  Cancel export
                </button>
              ) : (
                <>
                  <button className="btn" onClick={onClose}>
                    Close
                  </button>
                  <button className="btn-primary" disabled={!output} onClick={start}>
                    Export MP4
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
