import React, { useEffect, useState } from 'react';
import { Clapperboard, FolderOpen, History, Plus, Video } from 'lucide-react';
import type { ProjectSummary } from '../../../shared/editor/types';
import type { RecordingItem } from '../../../shared/types';
import { formatDate, formatDuration } from '../../lib/format';
import { useEditor } from '../EditorContext';
import { EmptyState } from './controls';

const SIZES = [
  { id: '1080', label: '1080p · 16:9', settings: { width: 1920, height: 1080, aspect: '16:9' as const } },
  { id: '720', label: '720p · 16:9', settings: { width: 1280, height: 720, aspect: '16:9' as const } },
  { id: '2160', label: '4K · 16:9', settings: { width: 3840, height: 2160, aspect: '16:9' as const } },
  { id: 'v1080', label: '1080×1920 · 9:16 (Shorts)', settings: { width: 1080, height: 1920, aspect: '9:16' as const } },
  { id: 's1080', label: '1080×1080 · 1:1', settings: { width: 1080, height: 1080, aspect: '1:1' as const } },
];

/** Shown in the editor (and captions studio) when no project is open. */
export const ProjectHome: React.FC<{ purpose?: 'edit' | 'captions' }> = ({ purpose = 'edit' }) => {
  const ed = useEditor();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [name, setName] = useState('');
  const [size, setSize] = useState('1080');

  useEffect(() => {
    window.electronAPI.projects.list().then(setProjects).catch(() => undefined);
    window.electronAPI.recordings.getAll().then(setRecordings).catch(() => undefined);
  }, []);

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-8 space-y-8">
        <div>
          <h1 className="text-xl font-semibold text-white">{purpose === 'captions' ? 'Captions Studio' : 'Video Editor'}</h1>
          <p className="text-xs text-muted mt-1">
            {purpose === 'captions'
              ? 'Pick a lecture recording to transcribe, review and style its captions.'
              : 'Edit lectures non-destructively: your original recordings are never changed.'}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {purpose === 'edit' && (
            <form
              className="panel p-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                ed.createProject(name || 'Untitled Project', SIZES.find((s) => s.id === size)!.settings);
              }}
            >
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-400" /> New project
              </h2>
              <label className="block">
                <span className="field-label">Name</span>
                <input className="input" placeholder="e.g. Data Structures — Lecture 4" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="block">
                <span className="field-label">Canvas</span>
                <select className="input" value={size} onChange={(e) => setSize(e.target.value)}>
                  {SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex gap-2">
                <button type="submit" className="btn-primary flex-1">
                  Create project
                </button>
                <button type="button" className="btn" onClick={() => ed.openProjectFile()} title="Open a project.json from disk">
                  <FolderOpen className="w-3.5 h-3.5" /> Open…
                </button>
              </div>
            </form>
          )}

          <div className={`panel overflow-hidden ${purpose === 'edit' ? 'lg:col-span-2' : 'lg:col-span-3'}`}>
            <div className="panel-header">
              <span className="flex items-center gap-1.5">
                <Video className="w-3.5 h-3.5" /> {purpose === 'captions' ? 'Choose a recording' : 'Start from a recording'}
              </span>
            </div>
            {recordings.length === 0 ? (
              <EmptyState icon={<Video className="w-5 h-5" />} title="No recordings yet">
                Record a lecture in Live Studio first.
              </EmptyState>
            ) : (
              <ul className="max-h-72 overflow-y-auto divide-y divide-ink-600/60">
                {recordings.map((r) => {
                  const linked = projects.find((p) => p.sourceRecordingId === r.id);
                  return (
                    <li key={r.id} className="flex items-center gap-3 px-3 py-2 hover:bg-ink-700/60">
                      <div className="w-20 aspect-video rounded bg-black overflow-hidden shrink-0">
                        {r.thumbnailPath?.startsWith('data:') && <img src={r.thumbnailPath} alt="" className="w-full h-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-gray-100 truncate">{r.title}</p>
                        <p className="text-[10px] text-muted">
                          {formatDuration(r.durationSec)} · {r.resolution} · {formatDate(r.createdAt)}
                          {linked ? ' · has a project' : ''}
                        </p>
                      </div>
                      <button className="btn-primary !h-7" onClick={() => ed.openForRecording(r.id)}>
                        {purpose === 'captions' ? 'Caption' : linked ? 'Continue editing' : 'Edit'}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="panel overflow-hidden">
          <div className="panel-header">
            <span className="flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" /> Recent projects
            </span>
          </div>
          {projects.length === 0 ? (
            <EmptyState icon={<Clapperboard className="w-5 h-5" />} title="No projects yet">
              Projects are saved in Documents\KLH Lecture Studio\Projects.
            </EmptyState>
          ) : (
            <ul className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3 p-3">
              {projects.map((p) => (
                <li key={p.id}>
                  <button onClick={() => ed.openProject(p.id)} className="w-full text-left rounded-lg border border-ink-600 bg-ink-900 hover:border-blue-500/60 overflow-hidden">
                    <div className="aspect-video bg-black relative">
                      {p.thumbnail && <img src={p.thumbnail} alt="" className="w-full h-full object-cover opacity-90" />}
                      {p.hasRecovery && <span className="absolute top-1.5 left-1.5 chip !bg-amber-500/20 !border-amber-500/40 !text-amber-200">Unsaved changes</span>}
                    </div>
                    <div className="p-2">
                      <p className="text-xs text-gray-100 truncate">{p.name}</p>
                      <p className="text-[10px] text-muted">
                        {formatDuration(p.durationSec)} · {formatDate(p.updatedAt)}
                        {p.exportCount ? ` · ${p.exportCount} export${p.exportCount > 1 ? 's' : ''}` : ''}
                      </p>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
