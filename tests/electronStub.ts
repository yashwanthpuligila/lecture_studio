/**
 * Minimal stand-in for the `electron` module so main-process services (project store, stores,
 * encoder detection) can run under plain Node in the test suite. Paths point into a fresh
 * temporary folder per run.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

export const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'lecture-studio-tests-'));
const dirs: Record<string, string> = {};
const dir = (name: string) => {
  if (!dirs[name]) {
    dirs[name] = path.join(TEST_ROOT, name);
    fs.mkdirSync(dirs[name], { recursive: true });
  }
  return dirs[name];
};

export const app = {
  getPath: (name: string) => dir(name),
  isPackaged: false,
};

export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b: Buffer) => Buffer.from(b.toString().replace(/^enc:/, ''), 'base64').toString(),
};

export const shell = { showItemInFolder: () => undefined, openPath: async () => '', openExternal: async () => undefined };
export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) };
export const protocol = { registerSchemesAsPrivileged: () => undefined, handle: () => undefined };
export const net = { fetch: (...args: Parameters<typeof fetch>) => fetch(...args) };
export const ipcMain = { handle: () => undefined, on: () => undefined };
export class BrowserWindow {}
export default { app, safeStorage, shell, dialog, protocol, net, ipcMain, BrowserWindow };
