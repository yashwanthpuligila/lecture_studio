import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Cpu, Download, ExternalLink, FolderSearch, KeyRound, Loader2, Trash2, XCircle } from 'lucide-react';
import type { CaptionsEngineStatus } from '../../shared/editor/types';
import { WHISPER_MODELS } from '../../shared/editor/types';
import { errorMessage } from '../lib/format';
import { useJob, waitForJob } from '../lib/jobs';
import { ProgressBar } from '../editor/components/controls';

/** Is transcription ready to run with the current settings? */
export function engineReady(s: CaptionsEngineStatus | null): { ok: boolean; reason?: string } {
  if (!s) return { ok: false, reason: 'Checking speech engine…' };
  if (s.config.provider === 'cloud') return s.cloudKeySet ? { ok: true } : { ok: false, reason: 'Add your speech service API key in Speech engine.' };
  if (!s.cliFound) return { ok: false, reason: 'Set up the local speech engine (whisper-cli.exe) in Speech engine.' };
  if (!s.installedModels.includes(s.config.whisperModel)) return { ok: false, reason: `Download the "${s.config.whisperModel}" model in Speech engine.` };
  return { ok: true };
}

export function useEngineStatus() {
  const [status, setStatus] = useState<CaptionsEngineStatus | null>(null);
  const refresh = () => window.electronAPI.captions.status().then(setStatus).catch(() => undefined);
  useEffect(() => {
    refresh();
  }, []);
  return { status, setStatus, refresh };
}

export const EnginePanel: React.FC<{ status: CaptionsEngineStatus | null; setStatus: (s: CaptionsEngineStatus) => void; refresh: () => void }> = ({
  status,
  setStatus,
  refresh,
}) => {
  const [downloadJob, setDownloadJob] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const job = useJob(downloadJob);
  if (!status) return <div className="p-4 text-xs text-muted">Loading…</div>;
  const cfg = status.config;

  const call = async (fn: () => Promise<CaptionsEngineStatus>) => {
    setError(null);
    try {
      setStatus(await fn());
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const download = async (file: string) => {
    setError(null);
    setDownloading(file);
    try {
      const id = await window.electronAPI.captions.downloadModel(file);
      setDownloadJob(id);
      await waitForJob(id);
      await call(() => window.electronAPI.captions.setConfig({ whisperModel: file }));
    } catch (e) {
      if (errorMessage(e) !== 'Cancelled') setError(errorMessage(e));
    } finally {
      setDownloading(null);
      setDownloadJob(null);
      refresh();
    }
  };

  return (
    <div className="p-3 space-y-4 text-xs">
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ['whisper-cpp', 'Local (offline)', <Cpu key="c" className="w-4 h-4" />, 'Free. Runs on this PC with whisper.cpp; nothing is uploaded.'],
            ['cloud', 'Cloud service', <Cloud key="d" className="w-4 h-4" />, 'OpenAI-compatible API. Faster on slow PCs; needs internet and an API key.'],
          ] as const
        ).map(([id, label, icon, hint]) => (
          <button
            key={id}
            onClick={() => call(() => window.electronAPI.captions.setConfig({ provider: id }))}
            className={`text-left p-2.5 rounded-lg border ${cfg.provider === id ? 'border-blue-500 bg-blue-600/10' : 'border-ink-600 hover:bg-ink-700'}`}
          >
            <span className="flex items-center gap-1.5 font-medium text-gray-100">
              {icon} {label}
            </span>
            <span className="block mt-1 text-[10px] text-muted leading-snug">{hint}</span>
          </button>
        ))}
      </div>

      {cfg.provider === 'whisper-cpp' ? (
        <>
          <div className="space-y-1.5">
            <p className="field-label">1. Speech engine program</p>
            <div className={`flex items-center gap-2 p-2 rounded-lg border ${status.cliFound ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-amber-500/30 bg-amber-500/5'}`}>
              {status.cliFound ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <XCircle className="w-4 h-4 text-amber-400 shrink-0" />}
              <span className="flex-1 truncate text-[11px] text-gray-300" title={cfg.whisperCliPath}>
                {status.cliFound ? cfg.whisperCliPath || 'whisper-cli.exe found' : 'whisper-cli.exe not set up'}
              </span>
              <button className="btn !h-7" onClick={() => call(() => window.electronAPI.captions.chooseCli())}>
                <FolderSearch className="w-3.5 h-3.5" /> Locate
              </button>
            </div>
            {!status.cliFound && (
              <p className="text-[10px] text-muted leading-relaxed">
                Download the Windows build of whisper.cpp (the <span className="text-gray-300">whisper-bin-x64.zip</span> asset), unzip it anywhere, then click Locate and pick{' '}
                <span className="text-gray-300">whisper-cli.exe</span>.{' '}
                <button className="text-blue-400 hover:underline inline-flex items-center gap-0.5" onClick={() => window.electronAPI.captions.openEngineDownloadPage()}>
                  Open download page <ExternalLink className="w-3 h-3" />
                </button>
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <p className="field-label">2. Speech model</p>
            <ul className="space-y-1">
              {WHISPER_MODELS.map((m) => {
                const installed = status.installedModels.includes(m.file);
                const active = cfg.whisperModel === m.file;
                return (
                  <li key={m.file} className={`flex items-center gap-2 p-2 rounded-lg border ${active ? 'border-blue-500/60 bg-blue-600/5' : 'border-ink-600'}`}>
                    <input
                      type="radio"
                      checked={active}
                      disabled={!installed}
                      onChange={() => call(() => window.electronAPI.captions.setConfig({ whisperModel: m.file }))}
                      className="accent-blue-600"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-[11px] text-gray-200">{m.label}</p>
                      <p className="text-[10px] text-muted">
                        {m.sizeMb >= 1000 ? `${(m.sizeMb / 1000).toFixed(1)} GB` : `${m.sizeMb} MB`} · {m.multilingual ? 'English, Telugu, Hindi and more' : 'English only'}
                      </p>
                    </div>
                    {installed ? (
                      <button className="icon-btn !w-7 !h-7" title="Delete model" onClick={() => call(() => window.electronAPI.captions.deleteModel(m.file))}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : downloading === m.file ? (
                      <button className="btn !h-7" onClick={() => downloadJob && window.electronAPI.jobs.cancel(downloadJob)}>
                        Cancel
                      </button>
                    ) : (
                      <button className="btn !h-7" disabled={!!downloading} onClick={() => download(m.file)}>
                        <Download className="w-3.5 h-3.5" /> Get
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {downloading && (
              <div className="space-y-1">
                <p className="text-[10px] text-muted flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> {job?.message ?? 'Starting download'}
                </p>
                <ProgressBar value={job?.progress ?? -1} />
              </div>
            )}
            <p className="text-[10px] text-muted">Models download from Hugging Face (ggerganov/whisper.cpp) into {status.modelsDir}.</p>
          </div>

          <label className="block">
            <span className="field-label">CPU threads</span>
            <input
              className="input"
              type="number"
              min={1}
              max={32}
              value={cfg.threads}
              onChange={(e) => call(() => window.electronAPI.captions.setConfig({ threads: Math.max(1, +e.target.value || 1) }))}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </label>
        </>
      ) : (
        <>
          <label className="block">
            <span className="field-label">Service URL</span>
            <input
              className="input"
              defaultValue={cfg.cloudBaseUrl}
              onBlur={(e) => e.target.value !== cfg.cloudBaseUrl && call(() => window.electronAPI.captions.setConfig({ cloudBaseUrl: e.target.value }))}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </label>
          <label className="block">
            <span className="field-label">Model</span>
            <input
              className="input"
              defaultValue={cfg.cloudModel}
              onBlur={(e) => e.target.value !== cfg.cloudModel && call(() => window.electronAPI.captions.setConfig({ cloudModel: e.target.value }))}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </label>
          <div>
            <span className="field-label">API key</span>
            {status.cloudKeySet ? (
              <div className="flex items-center gap-2 p-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5">
                <KeyRound className="w-4 h-4 text-emerald-400" />
                <span className="flex-1 text-[11px] text-gray-300">Saved (encrypted with Windows DPAPI)</span>
                <button className="btn !h-7" onClick={() => call(() => window.electronAPI.captions.setCloudKey(''))}>
                  Remove
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input className="input" type="password" placeholder="Paste API key" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
                <button
                  className="btn-primary"
                  disabled={!keyDraft.trim()}
                  onClick={async () => {
                    await call(() => window.electronAPI.captions.setCloudKey(keyDraft));
                    setKeyDraft('');
                  }}
                >
                  Save
                </button>
              </div>
            )}
          </div>
          <p className="text-[10px] text-muted leading-relaxed">
            The lecture audio is compressed and uploaded to the service you configure. Uploads are limited to 25 MB (about 1 h 40 min of speech). The key is never shown again or
            sent to the app's windows.
          </p>
        </>
      )}
      {error && <p className="text-[11px] text-red-300">{error}</p>}
    </div>
  );
};
