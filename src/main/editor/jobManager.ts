import { BrowserWindow } from 'electron';
import { ChildProcess, spawn, SpawnOptions } from 'child_process';
import { JobKind, JobUpdate } from '../../shared/editor/types';

interface Job {
  update: JobUpdate;
  procs: Set<ChildProcess>;
  cancelled: boolean;
  startedAt: number;
  abort?: AbortController;
}

export class JobCancelledError extends Error {
  constructor() {
    super('Cancelled');
  }
}

/**
 * Tracks long-running background work (exports, transcription, downloads), reports progress to
 * the renderer, and guarantees no child process outlives the app.
 */
export class JobManager {
  private jobs = new Map<string, Job>();
  private seq = 0;

  constructor(private getWindow: () => BrowserWindow | null) {}

  public create(kind: JobKind, message?: string): string {
    const id = `job_${Date.now().toString(36)}_${++this.seq}`;
    this.jobs.set(id, {
      update: { id, kind, status: 'running', progress: -1, message },
      procs: new Set(),
      cancelled: false,
      startedAt: Date.now(),
    });
    this.emit(id);
    return id;
  }

  public isCancelled(id: string) {
    return this.jobs.get(id)?.cancelled ?? true;
  }

  public signal(id: string): AbortSignal {
    const job = this.jobs.get(id);
    if (!job) throw new JobCancelledError();
    job.abort ??= new AbortController();
    return job.abort.signal;
  }

  /** progress in 0..1; ETA is derived from elapsed time. */
  public progress(id: string, progress: number, message?: string) {
    const job = this.jobs.get(id);
    if (!job || job.update.status !== 'running') return;
    const p = Math.min(1, Math.max(0, progress));
    const elapsed = (Date.now() - job.startedAt) / 1000;
    const etaSec = p > 0.02 && elapsed > 2 ? Math.max(0, Math.round((elapsed / p) * (1 - p))) : undefined;
    job.update = { ...job.update, progress: p, etaSec, message: message ?? job.update.message };
    this.emit(id);
  }

  public finish(id: string, result?: unknown, message?: string) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.update = { ...job.update, status: 'done', progress: 1, etaSec: 0, result, message: message ?? job.update.message };
    this.emit(id);
    this.jobs.delete(id);
  }

  public fail(id: string, err: unknown) {
    const job = this.jobs.get(id);
    if (!job) return;
    const cancelled = job.cancelled || err instanceof JobCancelledError;
    job.update = {
      ...job.update,
      status: cancelled ? 'cancelled' : 'error',
      message: cancelled ? 'Cancelled' : err instanceof Error ? err.message : String(err),
    };
    this.emit(id);
    this.jobs.delete(id);
  }

  public cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancelled = true;
    job.abort?.abort();
    for (const p of job.procs) killTree(p);
    return true;
  }

  /** Called on app quit: no orphaned FFmpeg or Whisper processes. */
  public cancelAll() {
    for (const id of [...this.jobs.keys()]) this.cancel(id);
  }

  public active(): JobUpdate[] {
    return [...this.jobs.values()].map((j) => j.update);
  }

  /**
   * Runs a process as part of a job. Resolves with exit code and the tail of stderr; rejects
   * with JobCancelledError if the job is cancelled.
   */
  public run(
    jobId: string | null,
    cmd: string,
    args: string[],
    opts: SpawnOptions & {
      onStdout?: (s: string) => void;
      onStderr?: (s: string) => void;
      /** Raw stdout bytes (binary output such as JPEG or PCM); stdout text is not collected then. */
      onStdoutData?: (b: Buffer) => void;
    } = {}
  ): Promise<{ code: number | null; stderr: string; stdout: string }> {
    const job = jobId ? this.jobs.get(jobId) : undefined;
    if (jobId && (!job || job.cancelled)) return Promise.reject(new JobCancelledError());
    return new Promise((resolve, reject) => {
      const proc = spawn(cmd, args, { windowsHide: true, ...opts });
      job?.procs.add(proc);
      untracked.add(proc);
      let stderr = '';
      let stdout = '';
      proc.stdout?.on('data', (d: Buffer) => {
        if (opts.onStdoutData) return opts.onStdoutData(d);
        const s = d.toString();
        stdout = (stdout + s).slice(-200_000);
        opts.onStdout?.(s);
      });
      proc.stderr?.on('data', (d: Buffer) => {
        const s = d.toString();
        stderr = (stderr + s).slice(-8000);
        opts.onStderr?.(s);
      });
      proc.on('error', (err) => {
        job?.procs.delete(proc);
        untracked.delete(proc);
        reject(err);
      });
      proc.on('close', (code) => {
        job?.procs.delete(proc);
        untracked.delete(proc);
        if (job?.cancelled) reject(new JobCancelledError());
        else resolve({ code, stderr, stdout });
      });
    });
  }

  private emit(id: string) {
    const job = this.jobs.get(id);
    const win = this.getWindow();
    if (job && win && !win.isDestroyed()) win.webContents.send('jobs:update', job.update);
  }
}

/** Every process started through JobManager.run, so app shutdown can stop them all. */
const untracked = new Set<ChildProcess>();

export function killAllChildren() {
  for (const p of untracked) killTree(p);
  untracked.clear();
}

function killTree(p: ChildProcess) {
  if (p.exitCode !== null || p.killed) return;
  try {
    // FFmpeg exits cleanly on 'q'; whisper and others need a hard stop
    p.stdin?.write('q');
  } catch {}
  try {
    p.kill('SIGKILL');
  } catch {}
}
