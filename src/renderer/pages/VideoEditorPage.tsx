import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronLeft, CopyPlus, Download, FolderOpen, Loader2, Redo2, Save, Undo2, Upload } from 'lucide-react';
import { deleteSegments } from '../../shared/editor/captions';
import { deleteClips, duplicateClips, splitAt } from '../../shared/editor/timeline';
import type { CaptionExportMode } from '../../shared/editor/types';
import { formatDate } from '../lib/format';
import { useEditor } from '../editor/EditorContext';
import { ExportDialog } from '../editor/components/ExportDialog';
import { Inspector } from '../editor/components/Inspector';
import { MediaLibrary } from '../editor/components/MediaLibrary';
import { PreviewMonitor } from '../editor/components/PreviewMonitor';
import { ProjectHome } from '../editor/components/ProjectHome';
import { PromptDialog } from '../editor/components/PromptDialog';
import { Timeline } from '../editor/components/Timeline';
import { CaptionsPanel } from '../captions/CaptionsPanel';

const isTyping = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** Editing keys: Space, Ctrl+Z/Y, Delete, S, Ctrl+S, Ctrl+D, Home/End, arrows. Active while `enabled`. */
export function useEditorShortcuts(enabled: boolean) {
  const ed = useEditor();
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const p = ed.project;
      if (!p || isTyping(e) || document.querySelector('.fixed.inset-0.z-50')) return;
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const fps = p.settings.fps;
      const handled = () => e.preventDefault();
      if (key === ' ') {
        handled();
        ed.playing.set(!ed.playing.get());
      } else if (ctrl && key === 'z' && !e.shiftKey) {
        handled();
        ed.undo();
      } else if ((ctrl && key === 'y') || (ctrl && e.shiftKey && key === 'z')) {
        handled();
        ed.redo();
      } else if (ctrl && key === 's') {
        handled();
        ed.save();
      } else if (ctrl && key === 'd') {
        handled();
        const r = duplicateClips(p, ed.selection.clips);
        if (r.newIds.length) {
          ed.apply(() => r.project);
          ed.setSelection({ clips: r.newIds });
        }
      } else if (key === 'delete' || key === 'backspace') {
        handled();
        if (ed.selection.captions.length) {
          ed.apply((pr) => ({ ...pr, captions: { ...pr.captions, segments: deleteSegments(pr.captions.segments, ed.selection.captions) } }));
          ed.setSelection({ captions: [] });
        } else if (ed.selection.clips.length) {
          ed.apply((pr) => deleteClips(pr, ed.selection.clips, e.shiftKey));
          ed.setSelection({ clips: [] });
        }
      } else if (key === 's' && !ctrl) {
        handled();
        ed.apply((pr) => splitAt(pr, ed.playhead.get(), ed.selection.clips.length ? ed.selection.clips : undefined));
      } else if (key === 'home') {
        handled();
        ed.playing.set(false);
        ed.playhead.set(0);
      } else if (key === 'end') {
        handled();
        ed.playing.set(false);
        ed.playhead.set(ed.duration);
      } else if (key === 'arrowleft' || key === 'arrowright') {
        handled();
        ed.playing.set(false);
        const step = e.shiftKey ? 1 : 1 / fps;
        ed.playhead.set(Math.min(ed.duration, Math.max(0, ed.playhead.get() + (key === 'arrowleft' ? -step : step))));
      } else if (key === 'escape') {
        ed.setSelection({ clips: [], captions: [] });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, ed]);
}

export const EditorStatusBar: React.FC = () => {
  const ed = useEditor();
  return (
    <>
      {ed.busy && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 chip !text-xs !px-3 !py-1.5 shadow-xl">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> {ed.busy}…
        </div>
      )}
      {ed.notice && (
        <div
          className={`fixed bottom-4 right-4 z-50 max-w-sm px-3.5 py-2.5 rounded-lg text-xs shadow-2xl border whitespace-pre-line ${
            ed.notice.kind === 'error' ? 'bg-red-950/95 border-red-500/40 text-red-100' : 'bg-ink-800 border-ink-500 text-gray-100'
          }`}
        >
          {ed.notice.text}
        </div>
      )}
    </>
  );
};

export const RecoveryBanner: React.FC = () => {
  const ed = useEditor();
  if (!ed.recovery) return null;
  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-amber-500/10 border-b border-amber-500/30 text-xs text-amber-100">
      <AlertTriangle className="w-4 h-4 text-amber-400" />
      <span className="flex-1">This project has unsaved changes from {formatDate(ed.recovery.savedAt)} {new Date(ed.recovery.savedAt).toLocaleTimeString()} that were not saved (the app may have closed unexpectedly).</span>
      <button className="btn-primary !h-7" onClick={ed.recover}>
        Recover changes
      </button>
      <button className="btn !h-7" onClick={ed.discardRecovery}>
        Discard
      </button>
    </div>
  );
};

export const VideoEditorPage: React.FC<{ active: boolean }> = ({ active }) => {
  const ed = useEditor();
  const { project } = ed;
  const [rightTab, setRightTab] = useState<'properties' | 'captions'>('properties');
  const [exportOpen, setExportOpen] = useState<null | { captions?: CaptionExportMode }>(null);
  const [prompt, setPrompt] = useState<null | 'rename' | 'saveAs'>(null);
  useEditorShortcuts(active && !exportOpen && !prompt);

  // A selected caption shows its own editor on the right
  useEffect(() => {
    if (ed.selection.clips.length) setRightTab('properties');
  }, [ed.selection.clips]);

  if (!project) return <ProjectHome />;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="h-12 shrink-0 flex items-center gap-1.5 px-3 border-b border-ink-600 bg-ink-900">
        <button className="icon-btn" title="Close project" onClick={() => ed.closeProject()}>
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button className="px-2 py-1 rounded-md hover:bg-ink-700 text-sm font-semibold text-white max-w-[280px] truncate" title="Rename project" onClick={() => setPrompt('rename')}>
          {project.name}
        </button>
        <span className={`text-[10px] ${ed.dirty ? 'text-amber-300' : 'text-muted'}`}>{ed.dirty ? '● Unsaved' : 'Saved'}</span>
        <div className="w-px h-5 bg-ink-600 mx-1" />
        <button className="icon-btn" title="Save (Ctrl+S)" onClick={ed.save} disabled={!ed.dirty}>
          <Save className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Save as a new project" onClick={() => setPrompt('saveAs')}>
          <CopyPlus className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Undo (Ctrl+Z)" onClick={ed.undo} disabled={!ed.canUndo}>
          <Undo2 className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Redo (Ctrl+Y)" onClick={ed.redo} disabled={!ed.canRedo}>
          <Redo2 className="w-4 h-4" />
        </button>
        <div className="w-px h-5 bg-ink-600 mx-1" />
        <button className="btn-ghost" onClick={() => ed.importMedia()}>
          <Upload className="w-3.5 h-3.5" /> Import
        </button>
        <button className="btn-ghost" title="Open the project folder" onClick={() => window.electronAPI.projects.reveal(project.id)}>
          <FolderOpen className="w-3.5 h-3.5" /> Folder
        </button>
        <div className="flex-1" />
        <span className="text-[11px] text-muted font-mono-numbers mr-2">
          {project.settings.width}×{project.settings.height} · {project.settings.fps} fps
        </span>
        <button className="btn-primary" onClick={() => setExportOpen({})} disabled={!ed.duration}>
          <Download className="w-3.5 h-3.5" /> Export
        </button>
      </div>
      <RecoveryBanner />

      {/* Workspace */}
      <div className="flex-1 min-h-0 min-w-0 grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_minmax(220px,38%)]">
        <div className="min-h-0 grid grid-cols-[272px_minmax(0,1fr)_300px]">
          <aside className="min-h-0 border-r border-ink-600 bg-ink-900">
            <MediaLibrary />
          </aside>
          <main className="min-h-0 min-w-0">
            <PreviewMonitor />
          </main>
          <aside className="min-h-0 border-l border-ink-600 bg-ink-900 flex flex-col">
            <div className="flex border-b border-ink-600 px-2 pt-2 gap-1">
              {(
                [
                  ['properties', 'Properties'],
                  ['captions', `Captions${project.captions.segments.length ? ` (${project.captions.segments.length})` : ''}`],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  onClick={() => setRightTab(t)}
                  className={`px-3 py-1.5 text-[11px] font-medium border-b-2 ${rightTab === t ? 'border-blue-500 text-white' : 'border-transparent text-muted hover:text-gray-200'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
              {rightTab === 'properties' ? <Inspector /> : <CaptionsPanel onBurnIn={() => setExportOpen({ captions: 'burn' })} />}
            </div>
          </aside>
        </div>
        <section className="min-h-0 min-w-0 border-t border-ink-600">
          <Timeline />
        </section>
      </div>

      {exportOpen && <ExportDialog initialCaptions={exportOpen.captions} onClose={() => setExportOpen(null)} />}
      {prompt === 'rename' && (
        <PromptDialog
          title="Rename project"
          label="Project name"
          initial={project.name}
          confirmLabel="Rename"
          onCancel={() => setPrompt(null)}
          onSubmit={(name) => {
            setPrompt(null);
            ed.apply((p) => ({ ...p, name }));
          }}
        />
      )}
      {prompt === 'saveAs' && (
        <PromptDialog
          title="Save as new project"
          label="New project name"
          initial={`${project.name} (copy)`}
          confirmLabel="Save copy"
          onCancel={() => setPrompt(null)}
          onSubmit={(name) => {
            setPrompt(null);
            ed.saveAs(name);
          }}
        />
      )}
    </div>
  );
};
