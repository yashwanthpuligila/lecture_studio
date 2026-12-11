import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { createProject, projectDuration, uid } from '../../shared/editor/timeline';
import { EditorProject, OpenedProject, ProjectSettings, ProjectSummary } from '../../shared/editor/types';
import { validateProject } from '../../shared/editor/validate';
import { legacyProjectsRoot, projectsRoot, safeName } from './appPaths';
import { allowMediaPath } from './mediaProtocol';

const PROJECT_FILE = 'project.json';
const AUTOSAVE_FILE = 'project.autosave.json';
const SUBDIRS = ['media', 'captions', 'thumbnails', 'exports'];

interface IndexEntry {
  id: string;
  dir: string;
}

/** Writes via a temp file and rename so a crash mid-write never leaves a half-written project. */
function writeAtomic(file: string, data: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, 'utf-8');
  fs.renameSync(tmp, file);
}

/**
 * Editing projects live in Documents/Lecture Studio/Projects/<name>/ with a versioned
 * project.json. Media is referenced in place (originals are never modified or copied), so a
 * moved or deleted file is flagged as missing and can be relinked.
 */
export class ProjectStore {
  private indexPath = path.join(app.getPath('userData'), 'projects_index.json');
  private index: IndexEntry[] = [];

  constructor() {
    try {
      this.index = JSON.parse(fs.readFileSync(this.indexPath, 'utf-8'));
      if (!Array.isArray(this.index)) this.index = [];
    } catch {
      this.index = [];
    }
    this.scanRoot();
  }

  /** Picks up project folders that exist on disk but aren't in the index (e.g. copied in). */
  private scanRoot() {
    try {
      for (const root of [projectsRoot(), legacyProjectsRoot()]) {
        if (!fs.existsSync(root)) continue;
        for (const name of fs.readdirSync(root)) {
          const dir = path.join(root, name);
          const file = path.join(dir, PROJECT_FILE);
          if (!fs.existsSync(file) || this.index.some((e) => path.resolve(e.dir) === path.resolve(dir))) continue;
          try {
            const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
            if (typeof raw.id === 'string' && !this.index.some((e) => e.id === raw.id && fs.existsSync(path.join(e.dir, PROJECT_FILE)))) {
              this.index = this.index.filter((e) => e.id !== raw.id);
              this.index.push({ id: raw.id, dir });
            }
          } catch {}
        }
      }
      this.saveIndex();
    } catch (e) {
      console.warn('[Projects] Could not scan projects folder:', e);
    }
  }

  private saveIndex() {
    try {
      writeAtomic(this.indexPath, JSON.stringify(this.index, null, 2));
    } catch (e) {
      console.error('[Projects] Could not save index:', e);
    }
  }

  public dirOf(id: string): string {
    const entry = this.index.find((e) => e.id === id);
    if (!entry || !fs.existsSync(path.join(entry.dir, PROJECT_FILE))) throw new Error('Project not found. It may have been moved or deleted.');
    return entry.dir;
  }

  private uniqueDir(name: string): string {
    const root = projectsRoot();
    const base = safeName(name);
    let dir = path.join(root, base);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, `${base} (${i})`);
    return dir;
  }

  private writeNew(project: EditorProject): string {
    const dir = this.uniqueDir(project.name);
    fs.mkdirSync(dir, { recursive: true });
    for (const s of SUBDIRS) fs.mkdirSync(path.join(dir, s), { recursive: true });
    writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(project, null, 2));
    this.index = this.index.filter((e) => e.id !== project.id);
    this.index.push({ id: project.id, dir });
    this.saveIndex();
    return dir;
  }

  public create(name: string, settings?: Partial<ProjectSettings>, sourceRecordingId?: string): OpenedProject {
    const project = createProject(name, settings);
    if (sourceRecordingId) project.sourceRecordingId = sourceRecordingId;
    const dir = this.writeNew(project);
    return { project, dir };
  }

  /** Marks media that no longer exists and lets the media protocol serve the rest. */
  private prepare(project: EditorProject): EditorProject {
    return {
      ...project,
      assets: project.assets.map((a) => {
        const exists = fs.existsSync(a.path);
        if (exists) allowMediaPath(a.path);
        return { ...a, missing: !exists };
      }),
    };
  }

  public open(id: string): OpenedProject {
    const dir = this.dirOf(id);
    const project = this.prepare(validateProject(JSON.parse(fs.readFileSync(path.join(dir, PROJECT_FILE), 'utf-8'))));
    const recovery = this.recoveryInfo(dir);
    return { project, dir, recovery };
  }

  /** Opens a project.json chosen by the user from anywhere on disk. */
  public openFile(file: string): OpenedProject {
    if (path.basename(file).toLowerCase() !== PROJECT_FILE) throw new Error('Choose a project.json file.');
    const project = validateProject(JSON.parse(fs.readFileSync(file, 'utf-8')));
    const dir = path.dirname(file);
    this.index = this.index.filter((e) => e.id !== project.id);
    this.index.push({ id: project.id, dir });
    this.saveIndex();
    return { project: this.prepare(project), dir, recovery: this.recoveryInfo(dir) };
  }

  private recoveryInfo(dir: string): { savedAt: string } | undefined {
    const auto = path.join(dir, AUTOSAVE_FILE);
    const main = path.join(dir, PROJECT_FILE);
    if (!fs.existsSync(auto)) return undefined;
    const a = fs.statSync(auto).mtimeMs;
    const m = fs.existsSync(main) ? fs.statSync(main).mtimeMs : 0;
    return a > m ? { savedAt: new Date(a).toISOString() } : undefined;
  }

  public save(input: unknown): ProjectSummary {
    const project = validateProject(input);
    const dir = this.dirOf(project.id);
    const toSave = { ...project, updatedAt: new Date().toISOString(), assets: project.assets.map(({ missing, ...a }) => a) };
    writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(toSave, null, 2));
    try {
      fs.unlinkSync(path.join(dir, AUTOSAVE_FILE));
    } catch {}
    return this.summary(toSave, dir);
  }

  public autosave(input: unknown) {
    const project = validateProject(input);
    const dir = this.dirOf(project.id);
    writeAtomic(path.join(dir, AUTOSAVE_FILE), JSON.stringify(project));
  }

  /** Loads the autosaved copy (unsaved work from a crash or forced quit). */
  public recover(id: string): OpenedProject {
    const dir = this.dirOf(id);
    const file = path.join(dir, AUTOSAVE_FILE);
    if (!fs.existsSync(file)) throw new Error('No unsaved changes to recover.');
    return { project: this.prepare(validateProject(JSON.parse(fs.readFileSync(file, 'utf-8')))), dir };
  }

  public discardRecovery(id: string) {
    try {
      fs.unlinkSync(path.join(this.dirOf(id), AUTOSAVE_FILE));
    } catch {}
  }

  public saveAs(input: unknown, newName: string): OpenedProject {
    const project = validateProject(input);
    const copy: EditorProject = { ...project, id: uid('prj'), name: newName.trim() || `${project.name} copy`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), exports: [] };
    const dir = this.writeNew(copy);
    // Carry over generated captions/thumbnails; exports stay with the original
    const src = this.index.find((e) => e.id === project.id)?.dir;
    if (src) {
      for (const sub of ['captions', 'thumbnails']) {
        try {
          fs.cpSync(path.join(src, sub), path.join(dir, sub), { recursive: true });
        } catch {}
      }
    }
    return { project: this.prepare(copy), dir };
  }

  public summary(p: EditorProject, dir: string): ProjectSummary {
    return {
      id: p.id,
      name: p.name,
      dir,
      updatedAt: p.updatedAt,
      durationSec: projectDuration(p),
      thumbnail: p.assets.find((a) => a.thumbnail)?.thumbnail,
      sourceRecordingId: p.sourceRecordingId,
      exportCount: p.exports.length,
      hasRecovery: !!this.recoveryInfo(dir),
    };
  }

  public list(): ProjectSummary[] {
    const out: ProjectSummary[] = [];
    const alive: IndexEntry[] = [];
    for (const e of this.index) {
      const file = path.join(e.dir, PROJECT_FILE);
      if (!fs.existsSync(file)) continue;
      alive.push(e);
      try {
        out.push(this.summary(validateProject(JSON.parse(fs.readFileSync(file, 'utf-8'))), e.dir));
      } catch (err) {
        console.warn(`[Projects] Skipping unreadable project in ${e.dir}:`, err);
      }
    }
    if (alive.length !== this.index.length) {
      this.index = alive;
      this.saveIndex();
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public findForRecording(recordingId: string): ProjectSummary | undefined {
    return this.list().find((p) => p.sourceRecordingId === recordingId);
  }

  public exportsDir(id: string) {
    const dir = path.join(this.dirOf(id), 'exports');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  public captionsDir(id: string) {
    const dir = path.join(this.dirOf(id), 'captions');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** Records a finished export on the saved project (used for library statistics). */
  public recordExport(id: string, record: { path: string; durationSec: number }) {
    const dir = this.dirOf(id);
    const file = path.join(dir, PROJECT_FILE);
    const p = validateProject(JSON.parse(fs.readFileSync(file, 'utf-8')));
    p.exports = [...p.exports, { ...record, at: new Date().toISOString() }];
    writeAtomic(file, JSON.stringify(p, null, 2));
  }
}
