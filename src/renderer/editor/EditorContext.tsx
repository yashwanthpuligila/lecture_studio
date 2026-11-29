import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  addAssets,
  createHistory,
  History,
  projectDuration,
  pushHistory,
  redoHistory,
  relinkAsset,
  replacePresent,
  undoHistory,
} from '../../shared/editor/timeline';
import type { EditorProject, MediaAsset, OpenedProject, ProjectSettings } from '../../shared/editor/types';
import { errorMessage } from '../lib/format';
import { ValueStore } from '../lib/store';

const AUTOSAVE_MS = 30_000;

export interface Selection {
  clips: string[];
  captions: string[];
}

interface EditorState {
  history: History<EditorProject>;
  dir: string;
}

export interface EditorApi {
  project: EditorProject | null;
  dir: string;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  recovery: { savedAt: string } | null;
  selection: Selection;
  setSelection: (s: Partial<Selection>) => void;
  playhead: ValueStore<number>;
  playing: ValueStore<boolean>;
  duration: number;
  notice: { kind: 'info' | 'error'; text: string } | null;
  notify: (kind: 'info' | 'error', text: string) => void;
  busy: string | null;

  /** Applies an edit. With `record: false` the change joins the current gesture (no new undo step). */
  apply: (fn: (p: EditorProject) => EditorProject, opts?: { record?: boolean }) => void;
  beginGesture: () => void;
  endGesture: () => void;
  undo: () => void;
  redo: () => void;

  createProject: (name: string, settings?: Partial<ProjectSettings>) => Promise<void>;
  openProject: (id: string) => Promise<void>;
  openProjectFile: () => Promise<void>;
  openForRecording: (recordingId: string) => Promise<boolean>;
  closeProject: () => Promise<boolean>;
  save: () => Promise<boolean>;
  saveAs: (name: string) => Promise<void>;
  recover: () => Promise<void>;
  discardRecovery: () => Promise<void>;

  importMedia: () => Promise<MediaAsset[]>;
  importPaths: (paths: string[]) => Promise<MediaAsset[]>;
  importRecording: (recordingId: string) => Promise<MediaAsset | null>;
  relink: (assetId: string) => Promise<void>;
}

const Ctx = createContext<EditorApi | null>(null);

export function useEditor(): EditorApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('useEditor must be used inside <EditorProvider>');
  return v;
}

export const EditorProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<EditorState | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [saved, setSaved] = useState<EditorProject | null>(null);
  const [recovery, setRecovery] = useState<{ savedAt: string } | null>(null);
  const [selection, setSelectionState] = useState<Selection>({ clips: [], captions: [] });
  const [notice, setNotice] = useState<EditorApi['notice']>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const playhead = useMemo(() => new ValueStore(0), []);
  const playing = useMemo(() => new ValueStore(false), []);
  const gestureBase = useRef<EditorProject | null>(null);
  const lastAutosaved = useRef<EditorProject | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const project = state?.history.present ?? null;
  const dirty = !!project && project !== saved;

  const notify = useCallback((kind: 'info' | 'error', text: string) => {
    setNotice({ kind, text });
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), kind === 'error' ? 8000 : 3500);
  }, []);

  const setSelection = useCallback((s: Partial<Selection>) => setSelectionState((prev) => ({ ...prev, ...s })), []);

  const load = useCallback(
    (opened: OpenedProject) => {
      setState({ history: createHistory(opened.project), dir: opened.dir });
      setSaved(opened.project);
      lastAutosaved.current = opened.project;
      setRecovery(opened.recovery ?? null);
      setSelectionState({ clips: [], captions: [] });
      playing.set(false);
      playhead.set(0);
      const missing = opened.project.assets.filter((a) => a.missing);
      if (missing.length) notify('error', `${missing.length} media file(s) are missing. Use Relink in the media library.`);
    },
    [notify, playhead, playing]
  );

  const apply = useCallback((fn: (p: EditorProject) => EditorProject, opts?: { record?: boolean }) => {
    setState((s) => {
      if (!s) return s;
      const next = fn(s.history.present);
      if (next === s.history.present) return s;
      const record = opts?.record ?? gestureBase.current === null;
      return { ...s, history: record ? pushHistory(s.history, next) : replacePresent(s.history, next) };
    });
  }, []);

  const beginGesture = useCallback(() => {
    gestureBase.current = stateRef.current?.history.present ?? null;
  }, []);

  const endGesture = useCallback(() => {
    const base = gestureBase.current;
    gestureBase.current = null;
    setState((s) => {
      if (!s || !base || s.history.present === base) return s;
      // The whole drag becomes one undo step back to where it started
      return { ...s, history: { past: [...s.history.past, base].slice(-100), present: s.history.present, future: [] } };
    });
  }, []);

  const undo = useCallback(() => setState((s) => (s ? { ...s, history: undoHistory(s.history) } : s)), []);
  const redo = useCallback(() => setState((s) => (s ? { ...s, history: redoHistory(s.history) } : s)), []);

  const run = useCallback(
    async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
      setBusy(label);
      try {
        return await fn();
      } catch (e) {
        notify('error', errorMessage(e));
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [notify]
  );

  const save = useCallback(async () => {
    const p = stateRef.current?.history.present;
    if (!p) return false;
    const ok = await run('Saving', () => window.electronAPI.projects.save(p));
    if (ok) {
      setSaved(p);
      lastAutosaved.current = p;
      setRecovery(null);
      notify('info', 'Project saved');
      return true;
    }
    return false;
  }, [notify, run]);

  /** Returns false if the user chose to keep the current project open. */
  const confirmLeave = useCallback(async () => {
    const s = stateRef.current;
    if (!s || s.history.present === saved) return true;
    const choice = window.confirm(`Save changes to "${s.history.present.name}" before closing it?\n\nOK = Save, Cancel = Discard changes`);
    if (choice) return save();
    await window.electronAPI.projects.discardRecovery(s.history.present.id).catch(() => undefined);
    return true;
  }, [save, saved]);

  const openWith = useCallback(
    async (label: string, fn: () => Promise<OpenedProject | null>) => {
      if (!(await confirmLeave())) return false;
      const opened = await run(label, fn);
      if (opened) {
        load(opened);
        return true;
      }
      return false;
    },
    [confirmLeave, load, run]
  );

  const api: EditorApi = {
    project,
    dir: state?.dir ?? '',
    dirty,
    canUndo: !!state?.history.past.length,
    canRedo: !!state?.history.future.length,
    recovery,
    selection,
    setSelection,
    playhead,
    playing,
    duration: project ? projectDuration(project) : 0,
    notice,
    notify,
    busy,
    apply,
    beginGesture,
    endGesture,
    undo,
    redo,

    createProject: async (name, settings) => {
      await openWith('Creating project', () => window.electronAPI.projects.create(name, settings));
    },
    openProject: async (id) => {
      if (stateRef.current?.history.present.id === id) return;
      await openWith('Opening project', () => window.electronAPI.projects.open(id));
    },
    openProjectFile: async () => {
      await openWith('Opening project', () => window.electronAPI.projects.openFile());
    },
    openForRecording: async (recordingId) => {
      const cur = stateRef.current?.history.present;
      if (cur?.sourceRecordingId === recordingId) return true;
      return openWith('Preparing recording', () => window.electronAPI.projects.forRecording(recordingId));
    },
    closeProject: async () => {
      if (!(await confirmLeave())) return false;
      setState(null);
      setSaved(null);
      setRecovery(null);
      playing.set(false);
      return true;
    },
    save,
    saveAs: async (name) => {
      const p = stateRef.current?.history.present;
      if (!p) return;
      const opened = await run('Saving copy', () => window.electronAPI.projects.saveAs(p, name));
      if (opened) {
        load(opened);
        notify('info', `Saved as "${opened.project.name}"`);
      }
    },
    recover: async () => {
      const p = stateRef.current?.history.present;
      if (!p) return;
      const opened = await run('Recovering', () => window.electronAPI.projects.recover(p.id));
      if (opened) {
        setState({ history: pushHistory(createHistory(p), opened.project), dir: opened.dir });
        setRecovery(null);
        notify('info', 'Unsaved changes recovered. Save to keep them.');
      }
    },
    discardRecovery: async () => {
      const p = stateRef.current?.history.present;
      if (p) await window.electronAPI.projects.discardRecovery(p.id).catch(() => undefined);
      setRecovery(null);
    },

    importMedia: async () => {
      const r = await run('Importing media', () => window.electronAPI.media.importDialog());
      if (!r) return [];
      if (r.errors.length) notify('error', r.errors.join('\n'));
      if (r.assets.length) apply((p) => addAssets(p, r.assets));
      return r.assets;
    },
    importPaths: async (paths) => {
      const r = await run('Importing media', () => window.electronAPI.media.importPaths(paths));
      if (!r) return [];
      if (r.errors.length) notify('error', r.errors.join('\n'));
      if (r.assets.length) apply((p) => addAssets(p, r.assets));
      return r.assets;
    },
    importRecording: async (recordingId) => {
      const a = await run('Importing recording', () => window.electronAPI.media.importRecording(recordingId));
      if (!a) return null;
      apply((p) => addAssets(p, [a]));
      return a;
    },
    relink: async (assetId) => {
      const p = stateRef.current?.history.present;
      const asset = p?.assets.find((a) => a.id === assetId);
      if (!asset) return;
      const found = await run('Relinking', () => window.electronAPI.media.relink(asset.name));
      if (found) {
        if (asset.kind !== found.kind) {
          notify('error', `That file is ${found.kind}, but "${asset.name}" was ${asset.kind}.`);
          return;
        }
        apply((pr) => relinkAsset(pr, assetId, found));
        notify('info', `Relinked ${asset.name}`);
      }
    },
  };

  // Autosave unsaved work so a crash or forced quit can be recovered
  useEffect(() => {
    const t = setInterval(() => {
      const p = stateRef.current?.history.present;
      if (!p || p === lastAutosaved.current) return;
      lastAutosaved.current = p;
      window.electronAPI.projects.autosave(p).catch((e) => console.warn('[Autosave]', e));
    }, AUTOSAVE_MS);
    return () => clearInterval(t);
  }, []);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
};

// --- Waveforms (shared cache) ---

const waveformCache = new Map<string, Promise<Uint8Array>>();

export function loadWaveform(path: string): Promise<Uint8Array> {
  let p = waveformCache.get(path);
  if (!p) {
    p = window.electronAPI.media.waveform(path).catch((e) => {
      waveformCache.delete(path);
      throw e;
    });
    waveformCache.set(path, p);
  }
  return p;
}
