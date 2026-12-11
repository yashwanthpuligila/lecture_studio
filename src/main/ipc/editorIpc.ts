import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { parseSubtitles, reflowSegments, toSrt, toVtt } from '../../shared/editor/captions';
import { addAssets, addAssetToTimeline, uid } from '../../shared/editor/timeline';
import { CaptionsConfig, ExportOptions, OpenedProject, ProjectSettings, TranscribeRequest } from '../../shared/editor/types';
import { isAbsolutePath, validateProject } from '../../shared/editor/validate';
import { RecordingsStore } from '../storage/recordingsStore';
import { TranscriptionService } from '../captions/transcriptionService';
import { safeName } from '../editor/appPaths';
import { ExportService } from '../editor/exportService';
import { JobManager } from '../editor/jobManager';
import { allowMediaPath, isMediaAllowed } from '../editor/mediaProtocol';
import { IMAGE_EXT, MEDIA_EXT, MediaProbe, extOf, AUDIO_EXT, VIDEO_EXT } from '../editor/mediaProbe';
import { ProjectStore } from '../editor/projectStore';

const WHISPER_RELEASES_URL = 'https://github.com/ggml-org/whisper.cpp/releases';

const str = (v: unknown, field: string, max = 500): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`Invalid ${field}`);
  return v;
};

function mediaPath(v: unknown): string {
  const p = str(v, 'file path', 4096);
  if (!isAbsolutePath(p)) throw new Error('Invalid file path');
  if (!MEDIA_EXT.includes(extOf(p))) throw new Error(`Unsupported file type: .${extOf(p)}`);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw new Error(`File not found: ${path.basename(p)}`);
  return p;
}

function settingsArg(v: unknown): Partial<ProjectSettings> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as Record<string, unknown>;
  const out: Partial<ProjectSettings> = {};
  if (typeof s.width === 'number' && s.width >= 160 && s.width <= 7680) out.width = Math.round(s.width / 2) * 2;
  if (typeof s.height === 'number' && s.height >= 120 && s.height <= 4320) out.height = Math.round(s.height / 2) * 2;
  if (typeof s.fps === 'number' && s.fps >= 1 && s.fps <= 120) out.fps = s.fps;
  if (s.aspect === '16:9' || s.aspect === '9:16' || s.aspect === '1:1' || s.aspect === '4:3') out.aspect = s.aspect;
  return out;
}

export interface EditorServices {
  jobs: JobManager;
  probe: MediaProbe;
  projects: ProjectStore;
  exporter: ExportService;
  transcription: TranscriptionService;
}

export function registerEditorIpc(getWin: () => BrowserWindow | null, recordings: RecordingsStore, s: EditorServices) {
  const { jobs, probe, projects, exporter, transcription } = s;
  const revealable = new Set<string>();
  const remember = (p: string) => revealable.add(path.resolve(p).toLowerCase());
  const canTouch = (p: string) => isMediaAllowed(p) || revealable.has(path.resolve(p).toLowerCase());

  const showOpen = async (opts: Electron.OpenDialogOptions) => {
    const win = getWin();
    return win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts);
  };
  const showSave = async (opts: Electron.SaveDialogOptions) => {
    const win = getWin();
    return win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts);
  };

  /** Starts background work and returns the job id at once; the result arrives via jobs:update. */
  const startJob = (kind: Parameters<JobManager['create']>[0], message: string, work: (id: string) => Promise<unknown>) => {
    const id = jobs.create(kind, message);
    work(id).then(
      (result) => jobs.finish(id, result),
      (err) => jobs.fail(id, err)
    );
    return id;
  };

  const importAsset = async (p: string, recordingId?: string) => {
    const asset = await probe.createAsset(p, recordingId);
    allowMediaPath(asset.path);
    return asset;
  };

  // --- Projects ---
  ipcMain.handle('projects:list', () => projects.list());
  ipcMain.handle('projects:create', (_e, name: unknown, settings: unknown) => projects.create(str(name, 'project name', 120), settingsArg(settings)));
  ipcMain.handle('projects:open', (_e, id: unknown) => projects.open(str(id, 'project id', 100)));
  ipcMain.handle('projects:openFile', async () => {
    const r = await showOpen({ title: 'Open project', properties: ['openFile'], filters: [{ name: 'Lecture Studio project', extensions: ['json'] }] });
    return r.canceled || !r.filePaths[0] ? null : projects.openFile(r.filePaths[0]);
  });
  ipcMain.handle('projects:save', (_e, p: unknown) => projects.save(p));
  ipcMain.handle('projects:autosave', (_e, p: unknown) => projects.autosave(p));
  ipcMain.handle('projects:recover', (_e, id: unknown) => projects.recover(str(id, 'project id', 100)));
  ipcMain.handle('projects:discardRecovery', (_e, id: unknown) => projects.discardRecovery(str(id, 'project id', 100)));
  ipcMain.handle('projects:saveAs', (_e, p: unknown, name: unknown) => projects.saveAs(p, str(name, 'project name', 120)));
  ipcMain.handle('projects:reveal', (_e, id: unknown) => {
    shell.openPath(projects.dirOf(str(id, 'project id', 100)));
    return true;
  });

  /** Opens (or creates) the editing project for a recording, with the recording on the timeline. */
  ipcMain.handle('projects:forRecording', async (_e, recordingId: unknown): Promise<OpenedProject> => {
    const id = str(recordingId, 'recording id', 100);
    const existing = projects.findForRecording(id);
    if (existing) return projects.open(existing.id);
    const rec = recordings.getAll().find((r) => r.id === id);
    if (!rec) throw new Error('Recording not found');
    const asset = await importAsset(rec.filePath, rec.id);
    const [w, h] = (rec.resolution || '').split('x').map(Number);
    const created = projects.create(
      rec.title,
      settingsArg({ width: asset.width || w || 1920, height: asset.height || h || 1080, fps: Math.round(asset.fps || rec.fps || 30) }),
      rec.id
    );
    let project = addAssets(created.project, [asset]);
    project = addAssetToTimeline(project, asset.id, undefined, 0).project;
    projects.save(project);
    return { project, dir: created.dir };
  });

  // --- Media ---
  ipcMain.handle('media:importDialog', async () => {
    const r = await showOpen({
      title: 'Import media',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'All media', extensions: MEDIA_EXT },
        { name: 'Video', extensions: VIDEO_EXT },
        { name: 'Audio', extensions: AUDIO_EXT },
        { name: 'Images', extensions: IMAGE_EXT },
      ],
    });
    if (r.canceled) return { assets: [], errors: [] };
    return importMany(r.filePaths);
  });

  const importMany = async (paths: string[]) => {
    const assets = [];
    const errors: string[] = [];
    for (const p of paths.slice(0, 100)) {
      try {
        assets.push(await importAsset(mediaPath(p)));
      } catch (e: any) {
        errors.push(e?.message ?? String(e));
      }
    }
    return { assets, errors };
  };

  // Files dropped onto the window: paths come from webUtils.getPathForFile in the preload
  ipcMain.handle('media:importPaths', (_e, paths: unknown) => {
    if (!Array.isArray(paths)) throw new Error('Invalid file list');
    return importMany(paths.filter((p): p is string => typeof p === 'string'));
  });

  ipcMain.handle('media:importRecording', async (_e, recordingId: unknown) => {
    const rec = recordings.getAll().find((r) => r.id === str(recordingId, 'recording id', 100));
    if (!rec) throw new Error('Recording not found');
    return importAsset(rec.filePath, rec.id);
  });

  ipcMain.handle('media:relink', async (_e, name: unknown) => {
    const r = await showOpen({ title: `Locate ${typeof name === 'string' ? name : 'media'}`, properties: ['openFile'], filters: [{ name: 'Media', extensions: MEDIA_EXT }] });
    return r.canceled || !r.filePaths[0] ? null : importAsset(mediaPath(r.filePaths[0]));
  });

  ipcMain.handle('media:waveform', async (_e, p: unknown) => {
    const file = mediaPath(p);
    if (!isMediaAllowed(file)) throw new Error('Media not imported');
    return probe.waveform(file);
  });

  // --- Export ---
  ipcMain.handle('export:defaultPath', (_e, projectId: unknown, name: unknown) => {
    const dir = projects.exportsDir(str(projectId, 'project id', 100));
    const base = safeName(typeof name === 'string' ? name : 'Export');
    let file = path.join(dir, `${base}.mp4`);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${base} (${i}).mp4`);
    return file;
  });

  ipcMain.handle('export:chooseOutput', async (_e, defaultPath: unknown) => {
    const r = await showSave({
      title: 'Export video',
      defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
    });
    if (r.canceled || !r.filePath) return null;
    return r.filePath.toLowerCase().endsWith('.mp4') ? r.filePath : `${r.filePath}.mp4`;
  });

  ipcMain.handle('export:start', (_e, input: unknown, options: unknown) => {
    const project = validateProject(input);
    const o = options as ExportOptions;
    return startJob('export', 'Preparing export', async (id) => {
      const res = await exporter.exportVideo(id, project, o);
      remember(res.path);
      res.sidecars.forEach(remember);
      try {
        projects.recordExport(project.id, { path: res.path, durationSec: res.durationSec });
      } catch (e) {
        console.warn('[Export] Could not record export on project:', e);
      }
      return res;
    });
  });

  // --- Jobs ---
  ipcMain.handle('jobs:cancel', (_e, id: unknown) => jobs.cancel(str(id, 'job id', 100)));
  ipcMain.handle('jobs:active', () => jobs.active());

  // --- Files produced by the app ---
  ipcMain.handle('files:reveal', (_e, p: unknown) => {
    const file = str(p, 'path', 4096);
    if (!canTouch(file) || !fs.existsSync(file)) return false;
    shell.showItemInFolder(file);
    return true;
  });
  ipcMain.handle('files:open', async (_e, p: unknown) => {
    const file = str(p, 'path', 4096);
    if (!canTouch(file) || !fs.existsSync(file)) return false;
    return (await shell.openPath(file)) === '';
  });

  // --- Captions ---
  ipcMain.handle('captions:status', () => transcription.status());
  ipcMain.handle('captions:setConfig', (_e, partial: unknown) => transcription.setConfig((partial ?? {}) as Partial<CaptionsConfig>));
  ipcMain.handle('captions:chooseCli', () => transcription.chooseCli(getWin()));
  ipcMain.handle('captions:setCloudKey', (_e, key: unknown) => transcription.setCloudKey(typeof key === 'string' ? key : ''));
  ipcMain.handle('captions:deleteModel', (_e, file: unknown) => transcription.deleteModel(str(file, 'model', 80)));
  ipcMain.handle('captions:downloadModel', (_e, file: unknown) => {
    const f = str(file, 'model', 80);
    return startJob('download', `Downloading ${f}`, (id) => transcription.downloadModel(id, f));
  });
  ipcMain.handle('captions:openEngineDownloadPage', () => shell.openExternal(WHISPER_RELEASES_URL));

  ipcMain.handle('captions:transcribe', (_e, input: unknown, req: unknown) => {
    const project = validateProject(input);
    const r = (req ?? {}) as TranscribeRequest;
    const language = str(r.language, 'language', 10);
    const range =
      r.range && typeof r.range.start === 'number' && typeof r.range.end === 'number' && r.range.end > r.range.start
        ? { start: Math.max(0, r.range.start), end: r.range.end }
        : undefined;
    return startJob('transcribe', 'Preparing transcription', (id) => transcription.transcribe(id, project, { projectId: project.id, language, range }));
  });

  ipcMain.handle('captions:exportFile', async (_e, input: unknown, format: unknown) => {
    const project = validateProject(input);
    if (format !== 'srt' && format !== 'vtt') throw new Error('Invalid format');
    const style = project.captions.style;
    const segs = reflowSegments(project.captions.segments, style.maxCharsPerLine, style.maxLines);
    if (!segs.length) throw new Error('There are no captions to export.');
    const r = await showSave({
      title: `Export ${format.toUpperCase()} subtitles`,
      defaultPath: path.join(projects.captionsDir(project.id), `${safeName(project.name)}.${format}`),
      filters: [{ name: `${format.toUpperCase()} subtitles`, extensions: [format] }],
    });
    if (r.canceled || !r.filePath) return null;
    const content = format === 'srt' ? '﻿' + toSrt(segs, style.maxCharsPerLine) : toVtt(segs, style.maxCharsPerLine);
    fs.writeFileSync(r.filePath, content, 'utf-8');
    remember(r.filePath);
    return r.filePath;
  });

  ipcMain.handle('captions:importFile', async () => {
    const r = await showOpen({ title: 'Import subtitles', properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: ['srt', 'vtt'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const stat = fs.statSync(r.filePaths[0]);
    if (stat.size > 10 * 1024 * 1024) throw new Error('Subtitle file is too large.');
    const segs = parseSubtitles(fs.readFileSync(r.filePaths[0], 'utf-8'), () => uid('cap'));
    if (!segs.length) throw new Error('No captions were found in that file.');
    return segs;
  });
}
