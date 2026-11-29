import React, { useState } from 'react';
import { ChevronLeft, Clapperboard, Download, Redo2, Save, Undo2 } from 'lucide-react';
import type { CaptionExportMode } from '../../shared/editor/types';
import { useEditor } from '../editor/EditorContext';
import { ExportDialog } from '../editor/components/ExportDialog';
import { PreviewMonitor } from '../editor/components/PreviewMonitor';
import { ProjectHome } from '../editor/components/ProjectHome';
import { Timeline } from '../editor/components/Timeline';
import { CaptionsPanel } from '../captions/CaptionsPanel';
import { RecoveryBanner, useEditorShortcuts } from './VideoEditorPage';

/**
 * Captions workspace. It edits the same project as the Video Editor, so captions generated here
 * appear on the editor's caption track and vice versa.
 */
export const CaptionsStudioPage: React.FC<{ active: boolean; onOpenEditor: () => void }> = ({ active, onOpenEditor }) => {
  const ed = useEditor();
  const [exportMode, setExportMode] = useState<CaptionExportMode | null>(null);
  useEditorShortcuts(active && !exportMode);
  const p = ed.project;
  if (!p) return <ProjectHome purpose="captions" />;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="h-12 shrink-0 flex items-center gap-1.5 px-3 border-b border-ink-600 bg-ink-900">
        <button className="icon-btn" title="Choose another recording" onClick={() => ed.closeProject()}>
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="text-sm font-semibold text-white truncate max-w-[320px]">{p.name}</span>
        <span className={`text-[10px] ${ed.dirty ? 'text-amber-300' : 'text-muted'}`}>{ed.dirty ? '● Unsaved' : 'Saved'}</span>
        <div className="w-px h-5 bg-ink-600 mx-1" />
        <button className="icon-btn" title="Save (Ctrl+S)" onClick={ed.save} disabled={!ed.dirty}>
          <Save className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Undo (Ctrl+Z)" onClick={ed.undo} disabled={!ed.canUndo}>
          <Undo2 className="w-4 h-4" />
        </button>
        <button className="icon-btn" title="Redo (Ctrl+Y)" onClick={ed.redo} disabled={!ed.canRedo}>
          <Redo2 className="w-4 h-4" />
        </button>
        <div className="flex-1" />
        <span className="text-[11px] text-muted mr-2">{p.captions.segments.length} captions</span>
        <button className="btn" onClick={onOpenEditor}>
          <Clapperboard className="w-3.5 h-3.5" /> Open in Video Editor
        </button>
        <button className="btn-primary" disabled={!p.captions.segments.length} onClick={() => setExportMode('burn')}>
          <Download className="w-3.5 h-3.5" /> Export video with captions
        </button>
      </div>
      <RecoveryBanner />
      <div className="flex-1 min-h-0 min-w-0 grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_minmax(180px,30%)]">
        <div className="min-h-0 grid grid-cols-[minmax(0,1fr)_420px]">
          <PreviewMonitor compact />
          <aside className="min-h-0 border-l border-ink-600 bg-ink-900">
            <CaptionsPanel onBurnIn={() => setExportMode('burn')} />
          </aside>
        </div>
        <section className="min-h-0 min-w-0 border-t border-ink-600">
          <Timeline />
        </section>
      </div>
      {exportMode && <ExportDialog initialCaptions={exportMode} onClose={() => setExportMode(null)} />}
    </div>
  );
};
