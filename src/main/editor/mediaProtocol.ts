import { protocol } from 'electron';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';

const MIME: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', wma: 'audio/x-ms-wma',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif',
};

/**
 * Parses a single-range "bytes=start-end" header. Returns null for no/unsupported ranges and
 * 'invalid' for ranges outside the file.
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | 'invalid' {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2])); // suffix range: last N bytes
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  return start > end || start >= size ? 'invalid' : { start, end };
}

/** Streams a file with Range support so video seeking reads only what it needs. */
function serveFile(p: string, rangeHeader: string | null): Response {
  const size = fs.statSync(p).size;
  const headers: Record<string, string> = {
    'Content-Type': MIME[path.extname(p).slice(1).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    // CORS header so the preview canvas stays untainted (snapshots, frame reads)
    'Access-Control-Allow-Origin': '*',
  };
  const range = parseRange(rangeHeader, size);
  if (range === 'invalid') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const body = size === 0 ? null : (Readable.toWeb(fs.createReadStream(p, { start, end })) as unknown as ReadableStream);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: { ...headers, 'Content-Length': String(size === 0 ? 0 : end - start + 1), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) },
  });
}

/**
 * `lecture-media://` serves local video, audio and images to the renderer (preview, library player)
 * in both the dev server and the packaged app. Only files the app has explicitly allowed
 * (recordings, imported media, export results) are served; anything else gets a 403, so the
 * renderer can't use it to read arbitrary files.
 */
export const MEDIA_SCHEME = 'lecture-media';

const allowed = new Set<string>();
const norm = (p: string) => path.resolve(p).toLowerCase();

export function allowMediaPath(p: string) {
  if (p) allowed.add(norm(p));
}

export function isMediaAllowed(p: string) {
  return allowed.has(norm(p));
}

/** Must run before app 'ready'. */
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

export function handleMediaProtocol() {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    try {
      const url = new URL(req.url);
      const p = url.searchParams.get('p') || '';
      if (!p || !isMediaAllowed(p) || !fs.existsSync(p)) return new Response('Not allowed', { status: 403 });
      return serveFile(p, req.headers.get('range'));
    } catch (e) {
      return new Response('Bad request', { status: 400 });
    }
  });
}
