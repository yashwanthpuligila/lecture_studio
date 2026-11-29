import React, { useCallback, useEffect, useState } from 'react';
import { Clapperboard, Film, LayoutDashboard, Radio, Settings, Subtitles, Video } from 'lucide-react';
import { DashboardPage } from './pages/DashboardPage';
import { StudioPage, StudioRequest } from './pages/StudioPage';
import { RecordingsPage } from './pages/RecordingsPage';
import { SettingsPage } from './pages/SettingsPage';
import { VideoEditorPage, EditorStatusBar } from './pages/VideoEditorPage';
import { CaptionsStudioPage } from './pages/CaptionsStudioPage';
import { EditorProvider, useEditor } from './editor/EditorContext';
import { BrandMark } from './components/BrandMark';
import type { RecordingStatus, StreamStatus } from '../shared/types';

export type AppPage = 'dashboard' | 'studio' | 'editor' | 'recordings' | 'captions' | 'settings';

export interface Nav {
  go: (page: AppPage) => void;
  openStudio: (req?: Omit<StudioRequest, 'nonce'>) => void;
  editRecording: (recordingId: string) => void;
  captionRecording: (recordingId: string) => void;
}

const NAV: { id: AppPage; label: string; icon: React.ReactNode }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'studio', label: 'Live Studio', icon: <Video className="w-4 h-4" /> },
  { id: 'editor', label: 'Video Editor', icon: <Clapperboard className="w-4 h-4" /> },
  { id: 'recordings', label: 'Recordings', icon: <Film className="w-4 h-4" /> },
  { id: 'captions', label: 'Captions', icon: <Subtitles className="w-4 h-4" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
];

const Shell: React.FC = () => {
  const ed = useEditor();
  const [page, setPage] = useState<AppPage>('dashboard');
  // Live Studio stays mounted after its first visit so leaving the page never stops a recording or stream
  const [studioMounted, setStudioMounted] = useState(false);
  const [studioRequest, setStudioRequest] = useState<StudioRequest | null>(null);
  const [status, setStatus] = useState<{ recording: RecordingStatus; stream: StreamStatus }>({ recording: 'idle', stream: 'idle' });
  const [profile, setProfile] = useState<{ name: string; dept: string }>({ name: '', dept: '' });

  const go = useCallback((p: AppPage) => {
    if (p === 'studio') setStudioMounted(true);
    // Stop editor playback when leaving it
    if (p !== 'editor' && p !== 'captions') ed.playing.set(false);
    setPage(p);
  }, [ed.playing]);

  const nav: Nav = {
    go,
    openStudio: (req) => {
      if (req) setStudioRequest({ ...req, nonce: Date.now() });
      go('studio');
    },
    editRecording: async (id) => {
      if (await ed.openForRecording(id)) go('editor');
    },
    captionRecording: async (id) => {
      if (await ed.openForRecording(id)) go('captions');
    },
  };

  // Global shortcuts (record, stream...) need the studio to be running
  useEffect(() => {
    return window.electronAPI?.shortcuts.onTriggered(() => setStudioMounted(true));
  }, []);

  const loadProfile = useCallback(() => {
    window.electronAPI?.settings.get().then((s) => {
      const li = s.lectureInfo;
      setProfile({ name: li?.professorName ?? '', dept: li?.subject ?? '' });
    });
  }, []);
  useEffect(loadProfile, [loadProfile, page]);

  const recording = status.recording === 'recording' || status.recording === 'paused';
  const live = status.stream === 'live' || status.stream === 'connecting' || status.stream === 'reconnecting';
  const initials = profile.name.replace(/^(dr|prof|mr|mrs|ms)\.?\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || 'KLH';

  return (
    <div className="w-screen h-screen bg-ink-950 text-gray-100 overflow-hidden font-sans flex flex-col">
      <header className="h-12 shrink-0 flex items-center gap-4 px-4 bg-ink-900 border-b border-ink-600 z-40">
        <button onClick={() => go('dashboard')} className="shrink-0" title="KLH Lecture Studio">
          <BrandMark />
        </button>
        <nav className="flex items-center gap-0.5 overflow-x-auto">
          {NAV.map((n) => (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              className={`flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                page === n.id ? 'bg-ink-700 text-white' : 'text-muted hover:text-gray-100 hover:bg-ink-800'
              }`}
            >
              {n.icon}
              {n.label}
              {n.id === 'studio' && recording && <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />}
              {n.id === 'editor' && ed.project && ed.dirty && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
            </button>
          ))}
        </nav>
        <div className="flex-1" />
        {recording && (
          <button onClick={() => go('studio')} className="chip !bg-red-500/15 !border-red-500/40 !text-red-200">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> {status.recording === 'paused' ? 'Recording paused' : 'Recording'}
          </button>
        )}
        {live && (
          <button onClick={() => go('studio')} className="chip !bg-emerald-500/15 !border-emerald-500/40 !text-emerald-200">
            <Radio className="w-3 h-3" /> {status.stream === 'live' ? 'Live on YouTube' : 'Connecting…'}
          </button>
        )}
        <button onClick={() => go('settings')} className="flex items-center gap-2 pl-2 pr-1 h-8 rounded-lg hover:bg-ink-800" title="Lecturer details (Settings)">
          <span className="text-right leading-tight hidden xl:block">
            <span className="block text-[11px] text-gray-200">{profile.name || 'Set lecturer name'}</span>
            <span className="block text-[10px] text-muted">{profile.dept || 'KLH University'}</span>
          </span>
          <span className="w-7 h-7 rounded-full bg-klh-600 text-white text-[10px] font-semibold flex items-center justify-center">{initials}</span>
        </button>
      </header>

      <div className="flex-1 min-h-0 relative">
        {studioMounted && (
          <div className={page === 'studio' ? 'h-full' : 'hidden'}>
            <StudioPage onNavigateToRecordings={() => go('recordings')} onNavigateToSettings={() => go('settings')} onStatusChange={setStatus} request={studioRequest} />
          </div>
        )}
        {page === 'dashboard' && <DashboardPage nav={nav} />}
        {page === 'editor' && <VideoEditorPage active />}
        {page === 'captions' && <CaptionsStudioPage active onOpenEditor={() => go('editor')} />}
        {page === 'recordings' && <RecordingsPage onBackToStudio={() => go('studio')} nav={nav} />}
        {page === 'settings' && <SettingsPage onBackToStudio={() => go('studio')} />}
      </div>
      <EditorStatusBar />
    </div>
  );
};

export const App: React.FC = () => (
  <EditorProvider>
    <Shell />
  </EditorProvider>
);
