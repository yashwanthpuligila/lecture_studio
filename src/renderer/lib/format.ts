/** URL for a local file served by the main process's lecture-media:// protocol. */
export const mediaUrl = (filePath: string) => `lecture-media://local/?p=${encodeURIComponent(filePath)}`;

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Long-form duration for statistics, e.g. "3 h 12 m". */
export function formatHours(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} m`;
}

/** HH:MM:SS:FF timecode. */
export function timecode(sec: number, fps: number): string {
  const total = Math.max(0, sec);
  const frames = Math.floor((total % 1) * fps + 1e-6);
  const s = Math.floor(total);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s % 60)}:${pad(Math.min(frames, Math.ceil(fps) - 1))}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function errorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Errors thrown in the main process arrive as "Error invoking remote method 'x': Error: message"
  return msg.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}
