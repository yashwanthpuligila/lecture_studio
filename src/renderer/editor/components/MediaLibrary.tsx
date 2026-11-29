import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Film, Image as ImageIcon, Link2, Music, Plus, Search, Trash2, Upload, Video } from 'lucide-react';
import { addAssetToTimeline, removeAsset } from '../../../shared/editor/timeline';
import type { MediaAsset, MediaKind } from '../../../shared/editor/types';
import type { RecordingItem } from '../../../shared/types';
import { formatDate, formatDuration } from '../../lib/format';
import { useEditor } from '../EditorContext';
import { EmptyState } from './controls';
import { ASSET_DRAG_TYPE } from './Timeline';

type Tab = 'all' | MediaKind | 'recordings';

const KIND_ICON: Record<MediaKind, React.ReactNode> = {
  video: <Video className="w-3 h-3" />,
  audio: <Music className="w-3 h-3" />,
  image: <ImageIcon className="w-3 h-3" />,
};

export const MediaLibrary: React.FC = () => {
  const ed = useEditor();
  const { project } = ed;
  const [tab, setTab] = useState<Tab>('all');
  const [query, setQuery] = useState('');
  const [recordings, setRecordings] = useState<RecordingItem[]>([]);
  const [dropping, setDropping] = useState(false);

  useEffect(() => {
    if (tab === 'recordings') window.electronAPI.recordings.getAll().then(setRecordings).catch(() => undefined);
  }, [tab]);

  const assets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (project?.assets ?? []).filter((a) => (tab === 'all' || a.kind === tab) && (!q || a.name.toLowerCase().includes(q)));
  }, [project?.assets, tab, query]);

  if (!project) return null;

  const usage = (id: string) => project.clips.filter((c) => c.assetId === id).length;

  const addToTimeline = (a: MediaAsset) => {
    const r = addAssetToTimeline(project, a.id, undefined, a.kind === 'video' ? undefined : ed.playhead.get());
    if (!r.clipId) return ed.notify('error', 'No unlocked track can hold this media.');
    ed.apply(() => r.project);
    ed.setSelection({ clips: [r.clipId], captions: [] });
  };

  const onDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropping(false);
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.electronAPI.media.pathForFile(f))
      .filter(Boolean);
    if (paths.length) await ed.importPaths(paths);
  };

  const importedRecordingIds = new Set(project.assets.map((a) => a.recordingId).filter(Boolean));

  return (
    <div
      className={`flex flex-col h-full min-h-0 ${dropping ? 'ring-2 ring-inset ring-blue-500' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={onDropFiles}
    >
      <div className="panel-header">
        <span>Media</span>
        <button className="btn-primary !h-7 !px-2.5 normal-case tracking-normal" onClick={() => ed.importMedia()}>
          <Upload className="w-3.5 h-3.5" /> Import
        </button>
      </div>
      <div className="p-2 space-y-2 border-b border-ink-600">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input !pl-8" placeholder="Search media" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        </div>
        <div className="flex gap-1 flex-wrap">
          {(
            [
              ['all', 'All'],
              ['video', 'Video'],
              ['audio', 'Audio'],
              ['image', 'Images'],
              ['recordings', 'Recordings'],
            ] as [Tab, string][]
          ).map(([t, label]) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium ${tab === t ? 'bg-blue-600/20 text-blue-300' : 'text-muted hover:bg-ink-700 hover:text-white'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        {tab === 'recordings' ? (
          recordings.length === 0 ? (
            <EmptyState icon={<Film className="w-5 h-5" />} title="No recordings yet">
              Record a lecture in Live Studio and it will appear here.
            </EmptyState>
          ) : (
            <ul className="space-y-1.5">
              {recordings
                .filter((r) => !query || r.title.toLowerCase().includes(query.toLowerCase()))
                .map((r) => (
                  <li key={r.id} className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-ink-700 [content-visibility:auto]">
                    <div className="w-16 aspect-video rounded bg-black overflow-hidden shrink-0">
                      {r.thumbnailPath?.startsWith('data:') && <img src={r.thumbnailPath} alt="" className="w-full h-full object-cover" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] text-gray-200 truncate">{r.title}</p>
                      <p className="text-[10px] text-muted">
                        {formatDuration(r.durationSec)} · {formatDate(r.createdAt)}
                      </p>
                    </div>
                    <button
                      className="btn !h-7 !px-2"
                      disabled={importedRecordingIds.has(r.id)}
                      onClick={async () => {
                        const a = await ed.importRecording(r.id);
                        if (a) setTab('all');
                      }}
                    >
                      {importedRecordingIds.has(r.id) ? 'Added' : 'Import'}
                    </button>
                  </li>
                ))}
            </ul>
          )
        ) : assets.length === 0 ? (
          <EmptyState icon={<Upload className="w-5 h-5" />} title={project.assets.length ? 'No matches' : 'Your media appears here'}>
            {project.assets.length ? 'Try another search or filter.' : 'Click Import, drop files here from Explorer, or add a recording from the Recordings tab.'}
          </EmptyState>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {assets.map((a) => (
              <li
                key={a.id}
                draggable={!a.missing}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ASSET_DRAG_TYPE, a.id);
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                onDoubleClick={() => !a.missing && addToTimeline(a)}
                className="group rounded-lg border border-ink-600 bg-ink-900 overflow-hidden cursor-grab [content-visibility:auto]"
                title={`${a.name}\n${a.path}\nDouble-click or drag to add to the timeline`}
              >
                <div className="relative aspect-video bg-black flex items-center justify-center">
                  {a.thumbnail ? (
                    <img src={a.thumbnail} alt="" className="w-full h-full object-cover" draggable={false} />
                  ) : (
                    <Music className="w-6 h-6 text-pink-400/80" />
                  )}
                  {a.kind !== 'image' && (
                    <span className="absolute bottom-1 right-1 px-1 rounded bg-black/70 text-[9px] font-mono-numbers text-white">{formatDuration(a.durationSec)}</span>
                  )}
                  {a.missing && (
                    <div className="absolute inset-0 bg-red-950/80 flex flex-col items-center justify-center gap-1 text-[10px] text-red-200">
                      <AlertTriangle className="w-4 h-4" /> Missing
                    </div>
                  )}
                  <div className="absolute top-1 right-1 hidden group-hover:flex gap-1">
                    {!a.missing && (
                      <button className="w-6 h-6 rounded bg-blue-600 text-white flex items-center justify-center" title="Add to timeline" onClick={() => addToTimeline(a)}>
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      className="w-6 h-6 rounded bg-black/70 text-gray-200 hover:text-red-300 flex items-center justify-center"
                      title="Remove from project (the file is not deleted)"
                      onClick={() => {
                        const n = usage(a.id);
                        if (n && !window.confirm(`"${a.name}" is used by ${n} clip(s) on the timeline. Remove it and those clips?`)) return;
                        ed.apply((p) => removeAsset(p, a.id));
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="px-1.5 py-1 flex items-center gap-1 text-[10px] text-gray-300">
                  <span className="text-muted">{KIND_ICON[a.kind]}</span>
                  <span className="truncate flex-1">{a.name}</span>
                  {a.missing && (
                    <button className="text-amber-300 hover:text-amber-200 flex items-center gap-0.5" onClick={() => ed.relink(a.id)} title="Locate the moved file">
                      <Link2 className="w-3 h-3" /> Relink
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
