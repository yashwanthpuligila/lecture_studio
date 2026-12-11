import { app } from 'electron';
import fs from 'fs';
import path from 'path';

const ensure = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

/** New projects are stored in Documents/Lecture Studio/Projects. */
export const projectsRoot = () => ensure(path.join(app.getPath('documents'), 'Lecture Studio', 'Projects'));

export const legacyProjectsRoot = () => path.join(app.getPath('documents'), 'KLH Lecture Studio', 'Projects');

export const cacheDir = (sub: string) => ensure(path.join(app.getPath('userData'), 'cache', sub));

export const whisperDir = () => ensure(path.join(app.getPath('userData'), 'whisper'));
export const whisperModelsDir = () => ensure(path.join(whisperDir(), 'models'));

export const jobTempDir = (jobId: string) => ensure(path.join(app.getPath('temp'), 'lecture-studio', jobId));

/**
 * FFmpeg's libass finds fonts through fontconfig, which has no config on Windows out of the box.
 * Point it at the system and per-user font folders so captions in any installed font (including
 * Nirmala UI for Telugu/Hindi) render correctly.
 */
export function fontconfigEnv(): NodeJS.ProcessEnv {
  const dir = cacheDir('fontconfig');
  const conf = path.join(dir, 'fonts.conf');
  const fontDirs =
    process.platform === 'darwin'
      ? ['/System/Library/Fonts', '/Library/Fonts', path.join(app.getPath('home'), 'Library', 'Fonts')]
      : [
          path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
          ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')] : []),
        ];
  const xml = (p: string) => p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\\/g, '/');
  const body = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
    '<fontconfig>',
    ...fontDirs.map((d) => `  <dir>${xml(d)}</dir>`),
    `  <cachedir>${xml(path.join(dir, 'cache'))}</cachedir>`,
    '</fontconfig>',
    '',
  ].join('\n');
  try {
    if (!fs.existsSync(conf) || fs.readFileSync(conf, 'utf-8') !== body) fs.writeFileSync(conf, body, 'utf-8');
  } catch (e) {
    console.warn('[Fonts] Could not write fonts.conf:', e);
  }
  return { ...process.env, FONTCONFIG_FILE: conf, FONTCONFIG_PATH: dir };
}

/** Folder-safe version of a user-supplied name. */
export function safeName(name: string, max = 60): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  return (cleaned || 'Untitled').slice(0, max);
}
