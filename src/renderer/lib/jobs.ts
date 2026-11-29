import { useEffect, useState } from 'react';
import type { JobUpdate } from '../../shared/editor/types';

type Listener = (u: JobUpdate) => void;
const listeners = new Set<Listener>();
const latest = new Map<string, JobUpdate>();
let subscribed = false;

function ensureSubscribed() {
  if (subscribed || !window.electronAPI) return;
  subscribed = true;
  window.electronAPI.jobs.onUpdate((u) => {
    latest.set(u.id, u);
    listeners.forEach((l) => l(u));
  });
}

export function onJobUpdate(l: Listener): () => void {
  ensureSubscribed();
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Resolves with the job result when it finishes; rejects on error or cancel. */
export function waitForJob<T = unknown>(id: string, onProgress?: (u: JobUpdate) => void): Promise<T> {
  ensureSubscribed();
  return new Promise((resolve, reject) => {
    const handle = (u: JobUpdate) => {
      if (u.id !== id) return;
      if (u.status === 'running') return onProgress?.(u);
      off();
      if (u.status === 'done') resolve(u.result as T);
      else reject(new Error(u.message || (u.status === 'cancelled' ? 'Cancelled' : 'Failed')));
    };
    const off = onJobUpdate(handle);
    const seen = latest.get(id);
    if (seen) handle(seen);
  });
}

/** Live state of one job, or null once nothing is known about it. */
export function useJob(id: string | null): JobUpdate | null {
  const [state, setState] = useState<JobUpdate | null>(id ? latest.get(id) ?? null : null);
  useEffect(() => {
    if (!id) {
      setState(null);
      return;
    }
    setState(latest.get(id) ?? null);
    return onJobUpdate((u) => {
      if (u.id === id) setState(u);
    });
  }, [id]);
  return state;
}
