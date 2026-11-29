import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  Clapperboard,
  Clock,
  Film,
  HardDrive,
  Monitor,
  MonitorPlay,
  Play,
  Radio,
  Scissors,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { ProjectSummary } from '../../shared/editor/types';
import type { DiskSpaceInfo, RecordingItem } from '../../shared/types';
import { formatBytes, formatDate, formatDuration, formatHours, mediaUrl } from '../lib/format';
import { useEditor } from '../editor/EditorContext';
import type { Nav } from '../App';

export const DashboardPage: React.FC<{ nav: Nav }> = ({ nav }) => {
  const ed = useEditor();
  const [recordings, setRecordings] = useState<RecordingItem[] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [disk, setDisk] = useState<DiskSpaceInfo | null>(null);
  const [name, setName] = useState('');
  const [playing, setPlaying] = useState<RecordingItem | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = () => {
    window.electronAPI.recordings.getAll().then(setRecordings).catch(() => setRecordings([]));
    window.electronAPI.projects.list().then(setProjects).catch(() => undefined);
    window.electronAPI.system.getDiskSpace().then(setDisk).catch(() => undefined);
    window.electronAPI.settings.get().then((s) => setName(s.lectureInfo?.professorName ?? '')).catch(() => undefined);
  };
  useEffect(load, []);

  const stats = useMemo(() => {
    const list = recordings ?? [];
    return {
      count: list.length,
      seconds: list.reduce((n, r) => n + (r.durationSec || 0), 0),
      bytes: list.reduce((n, r) => n + (r.fileSize || 0), 0),
      edited: projects.filter((p) => p.exportCount > 0).length,
      exports: projects.reduce((n, p) => n + p.exportCount, 0),
    };
  }, [recordings, projects]);

  const importVideo = async () => {
    if (!ed.project) await ed.createProject('Imported video');
    nav.go('editor');
    await ed.importMedia();
  };

  const diskKnown = !!disk && disk.totalBytes > 0;
  const usedPct = diskKnown ? Math.round(((disk!.totalBytes - disk!.freeBytes) / disk!.totalBytes) * 100) : 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-8 py-8 space-y-8">
        {/* A. Welcome */}
        <section className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div>
            <p className="text-xs text-muted">KLH University · Aziznagar Campus</p>
            <h1 className="text-2xl font-semibold tracking-tight text-white mt-1">Welcome{name ? `, ${name}` : ' to KLH Lecture Studio'}</h1>
            <p className="text-sm text-muted mt-1">Record, stream, edit and caption your lectures in one place.</p>
          </div>
          <div className="flex gap-2">
            <button className="btn-primary !h-9 !px-4" onClick={() => nav.openStudio()}>
              <Video className="w-4 h-4" /> Start recording
            </button>
            <button className="btn !h-9 !px-4" onClick={() => nav.openStudio({ openLive: true })}>
              <Radio className="w-4 h-4" /> Go live
            </button>
            <button className="btn !h-9 !px-4" onClick={() => nav.go('editor')}>
              <Clapperboard className="w-4 h-4" /> Video editor
            </button>
          </div>
        </section>

        {/* B. Quick actions */}
        <section>
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-3">Quick actions</h2>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <QuickAction icon={<Monitor />} title="Record screen" hint="Full-screen scene" onClick={() => nav.openStudio({ sceneName: 'Full Screen' })} />
            <QuickAction icon={<MonitorPlay />} title="Screen + webcam" hint="Picture-in-picture" onClick={() => nav.openStudio({ sceneName: 'Screen + Webcam PiP' })} />
            <QuickAction icon={<Camera />} title="Webcam talk" hint="Presenter camera" onClick={() => nav.openStudio({ sceneName: 'Webcam Presentation' })} />
            <QuickAction icon={<Radio />} title="YouTube Live" hint="Stream this class" accent="text-emerald-400" onClick={() => nav.openStudio({ openLive: true })} />
            <QuickAction icon={<Upload />} title="Import video" hint="Edit any MP4 or MOV" onClick={importVideo} />
            <QuickAction icon={<Scissors />} title="Video editor" hint="Trim, titles, captions" onClick={() => nav.go('editor')} />
          </div>
        </section>

        {/* C. Statistics */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Stat icon={<Film />} label="Recordings" value={recordings ? String(stats.count) : '–'} />
          <Stat icon={<Clock />} label="Recorded time" value={recordings ? formatHours(stats.seconds) : '–'} />
          <Stat icon={<Clapperboard />} label="Videos edited" value={String(stats.edited)} sub={stats.exports ? `${stats.exports} export${stats.exports > 1 ? 's' : ''}` : 'No exports yet'} />
          <Stat icon={<HardDrive />} label="Storage used by lectures" value={recordings ? formatBytes(stats.bytes) : '–'} />
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* D. Recent recordings */}
          <section className="lg:col-span-2 panel overflow-hidden">
            <div className="panel-header">
              <span>Recent recordings</span>
              <button className="normal-case tracking-normal text-blue-400 hover:text-blue-300 font-medium" onClick={() => nav.go('recordings')}>
                View all
              </button>
            </div>
            {recordings && recordings.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted">
                No recordings yet.{' '}
                <button className="text-blue-400 hover:underline" onClick={() => nav.openStudio()}>
                  Record your first lecture
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-ink-600/60">
                {(recordings ?? []).slice(0, 6).map((r) => (
                  <li key={r.id} className="flex items-center gap-3 px-3 py-2.5">
                    <button className="relative w-28 aspect-video rounded-md bg-black overflow-hidden shrink-0 group" onClick={() => setPlaying(r)} title="Play">
                      {r.thumbnailPath?.startsWith('data:') && <img src={r.thumbnailPath} alt="" className="w-full h-full object-cover" />}
                      <span className="absolute inset-0 hidden group-hover:flex items-center justify-center bg-black/40">
                        <Play className="w-5 h-5 text-white fill-current" />
                      </span>
                      <span className="absolute bottom-1 right-1 px-1 rounded bg-black/75 text-[9px] font-mono-numbers">{formatDuration(r.durationSec)}</span>
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-gray-100 truncate">{r.title}</p>
                      <p className="text-[11px] text-muted mt-0.5">
                        {formatDate(r.createdAt)} · {r.resolution} · {formatBytes(r.fileSize)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button className="btn !h-7" onClick={() => nav.editRecording(r.id)}>
                        <Scissors className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button className="icon-btn" title="Play" onClick={() => setPlaying(r)}>
                        <Play className="w-4 h-4" />
                      </button>
                      {confirmDelete === r.id ? (
                        <button
                          className="btn-danger !h-7"
                          onClick={async () => {
                            await window.electronAPI.recordings.delete(r.id);
                            setConfirmDelete(null);
                            load();
                          }}
                        >
                          Delete file?
                        </button>
                      ) : (
                        <button className="icon-btn hover:!text-red-300" title="Delete recording" onClick={() => setConfirmDelete(r.id)}>
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="space-y-6">
            {/* E. Storage */}
            <section className="panel p-4 space-y-3">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" /> Recording drive
              </h2>
              {diskKnown ? (
                <>
                  <div className="h-2 rounded-full bg-ink-950 overflow-hidden">
                    <div className={`h-full rounded-full ${usedPct > 90 ? 'bg-red-500' : usedPct > 75 ? 'bg-amber-500' : 'bg-blue-600'}`} style={{ width: `${usedPct}%` }} />
                  </div>
                  <dl className="grid grid-cols-3 text-center">
                    <div>
                      <dt className="text-[10px] text-muted">Total</dt>
                      <dd className="text-xs text-gray-100 font-mono-numbers">{formatBytes(disk!.totalBytes)}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted">Used</dt>
                      <dd className="text-xs text-gray-100 font-mono-numbers">{formatBytes(disk!.totalBytes - disk!.freeBytes)}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted">Free</dt>
                      <dd className="text-xs text-gray-100 font-mono-numbers">{formatBytes(disk!.freeBytes)}</dd>
                    </div>
                  </dl>
                  <p className="text-[10px] text-muted">About {formatHours((disk!.freeBytes * 8) / (5000 * 1000))} of 1080p lectures fit in the free space.</p>
                </>
              ) : (
                <p className="text-xs text-muted">Disk space is unavailable for the recording folder.</p>
              )}
            </section>

            {/* Recent projects */}
            <section className="panel overflow-hidden">
              <div className="panel-header">
                <span>Recent projects</span>
              </div>
              {projects.length === 0 ? (
                <p className="p-4 text-xs text-muted">Edited projects will appear here.</p>
              ) : (
                <ul className="divide-y divide-ink-600/60">
                  {projects.slice(0, 5).map((p) => (
                    <li key={p.id}>
                      <button
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-ink-700/60"
                        onClick={async () => {
                          await ed.openProject(p.id);
                          nav.go('editor');
                        }}
                      >
                        <div className="w-14 aspect-video rounded bg-black overflow-hidden shrink-0">{p.thumbnail && <img src={p.thumbnail} alt="" className="w-full h-full object-cover" />}</div>
                        <div className="min-w-0">
                          <p className="text-xs text-gray-100 truncate">{p.name}</p>
                          <p className="text-[10px] text-muted">
                            {formatDuration(p.durationSec)} · {formatDate(p.updatedAt)}
                          </p>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>

      {playing && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-8" onClick={() => setPlaying(null)}>
          <div className="panel w-full max-w-4xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 h-11 border-b border-ink-600">
              <span className="text-sm font-medium text-white truncate">{playing.title}</span>
              <button className="icon-btn" onClick={() => setPlaying(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <video src={mediaUrl(playing.filePath)} controls autoPlay className="w-full aspect-video bg-black" />
          </div>
        </div>
      )}
    </div>
  );
};

const QuickAction: React.FC<{ icon: React.ReactElement; title: string; hint: string; onClick: () => void; accent?: string }> = ({ icon, title, hint, onClick, accent }) => (
  <button onClick={onClick} className="panel p-3.5 text-left hover:border-blue-500/50 hover:bg-ink-700/60 transition-colors group">
    <span className={`w-9 h-9 rounded-lg bg-ink-700 group-hover:bg-ink-600 flex items-center justify-center ${accent ?? 'text-blue-400'}`}>
      {React.cloneElement(icon as React.ReactElement<{ className?: string }>, { className: 'w-4.5 h-4.5' })}
    </span>
    <span className="block mt-3 text-xs font-semibold text-gray-100">{title}</span>
    <span className="block text-[11px] text-muted">{hint}</span>
  </button>
);

const Stat: React.FC<{ icon: React.ReactElement; label: string; value: string; sub?: string }> = ({ icon, label, value, sub }) => (
  <div className="panel p-4 flex items-center gap-3">
    <span className="w-10 h-10 rounded-lg bg-ink-700 text-blue-400 flex items-center justify-center">
      {React.cloneElement(icon as React.ReactElement<{ className?: string }>, { className: 'w-5 h-5' })}
    </span>
    <div>
      <p className="text-lg font-semibold text-white leading-tight">{value}</p>
      <p className="text-[11px] text-muted">{label}</p>
      {sub && <p className="text-[10px] text-muted/80">{sub}</p>}
    </div>
  </div>
);
