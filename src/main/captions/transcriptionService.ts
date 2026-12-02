import { app, BrowserWindow, dialog, net, safeStorage } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { getFFmpegPath } from '../utils/ffmpegHelper';
import { reflowSegments } from '../../shared/editor/captions';
import { uid } from '../../shared/editor/timeline';
import {
  CaptionSegment,
  CaptionsConfig,
  CaptionsEngineStatus,
  CAPTION_LANGUAGES,
  EditorProject,
  TranscribeRequest,
  WHISPER_MODELS,
} from '../../shared/editor/types';
import { jobTempDir, whisperDir, whisperModelsDir } from '../editor/appPaths';
import { ExportService } from '../editor/exportService';
import { JobCancelledError, JobManager } from '../editor/jobManager';

const MODEL_BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';
const CLOUD_MAX_BYTES = 25 * 1024 * 1024; // OpenAI-compatible APIs reject larger uploads

/** whisper.cpp JSON (`-oj`): { transcription: [{ offsets: { from, to } (ms), text }] } */
export function parseWhisperJson(raw: string, offsetSec = 0): CaptionSegment[] {
  const data = JSON.parse(raw);
  const items: any[] = Array.isArray(data?.transcription) ? data.transcription : [];
  return items
    .map((it) => ({
      id: uid('cap'),
      start: Math.round(((it?.offsets?.from ?? 0) / 1000 + offsetSec) * 1000) / 1000,
      end: Math.round(((it?.offsets?.to ?? 0) / 1000 + offsetSec) * 1000) / 1000,
      text: String(it?.text ?? '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((s) => s.text && s.end > s.start && !isNonSpeech(s.text));
}

/** OpenAI-style verbose_json: { segments: [{ start, end, text }] } (seconds). */
export function parseCloudJson(raw: string, offsetSec = 0): CaptionSegment[] {
  const data = JSON.parse(raw);
  const items: any[] = Array.isArray(data?.segments) ? data.segments : [];
  if (!items.length && typeof data?.text === 'string' && data.text.trim()) {
    throw new Error('The speech service returned text without timestamps. Use a model that supports verbose_json segments.');
  }
  return items
    .map((it) => ({
      id: uid('cap'),
      start: Math.round((Number(it.start) + offsetSec) * 1000) / 1000,
      end: Math.round((Number(it.end) + offsetSec) * 1000) / 1000,
      text: String(it.text ?? '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((s) => s.text && Number.isFinite(s.start) && s.end > s.start && !isNonSpeech(s.text));
}

/** Whisper marks silence and noise like "[BLANK_AUDIO]" or "(music)". */
const isNonSpeech = (t: string) => /^[\[(][^\])]*[\])]$/.test(t.trim());

const defaults = (): CaptionsConfig => ({
  provider: 'whisper-cpp',
  whisperCliPath: '',
  whisperModel: 'ggml-base.bin',
  threads: Math.min(8, Math.max(2, os.cpus().length - 1)),
  cloudBaseUrl: 'https://api.openai.com/v1',
  cloudModel: 'whisper-1',
});

const CLI_NAME = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';

export class TranscriptionService {
  private configPath = path.join(app.getPath('userData'), 'captions_config.json');
  private keyPath = path.join(app.getPath('userData'), 'stt_key.bin');
  private config: CaptionsConfig;

  constructor(private jobs: JobManager, private exporter: ExportService) {
    let saved: Partial<CaptionsConfig> = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
    } catch {}
    this.config = { ...defaults(), ...saved };
  }

  // --- Configuration ---

  private findCli(): string | null {
    const candidates = [this.config.whisperCliPath, path.join(whisperDir(), 'bin', CLI_NAME), path.join(whisperDir(), CLI_NAME), ...(process.platform === 'darwin' ? ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'] : [])];
    return candidates.find((c) => c && fs.existsSync(c)) ?? null;
  }

  public status(): CaptionsEngineStatus {
    const modelsDir = whisperModelsDir();
    const installed = fs.readdirSync(modelsDir).filter((f) => /^ggml-.*\.bin$/.test(f));
    return {
      config: { ...this.config },
      cliFound: !!this.findCli(),
      modelsDir,
      installedModels: installed,
      cloudKeySet: fs.existsSync(this.keyPath),
    };
  }

  public setConfig(partial: Partial<CaptionsConfig>): CaptionsEngineStatus {
    const next = { ...this.config };
    if (partial.provider === 'whisper-cpp' || partial.provider === 'cloud') next.provider = partial.provider;
    if (typeof partial.whisperModel === 'string' && /^ggml-[\w.-]+\.bin$/.test(partial.whisperModel)) next.whisperModel = partial.whisperModel;
    if (typeof partial.threads === 'number' && partial.threads >= 1 && partial.threads <= 64) next.threads = Math.round(partial.threads);
    if (typeof partial.cloudBaseUrl === 'string') {
      const u = partial.cloudBaseUrl.trim().replace(/\/+$/, '');
      if (!/^https:\/\/[^\s]+$/i.test(u)) throw new Error('The speech service URL must start with https://');
      next.cloudBaseUrl = u;
    }
    if (typeof partial.cloudModel === 'string' && /^[\w.:-]{1,80}$/.test(partial.cloudModel)) next.cloudModel = partial.cloudModel;
    this.config = next;
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), 'utf-8');
    return this.status();
  }

  public async chooseCli(win: BrowserWindow | null): Promise<CaptionsEngineStatus> {
    const opts = { title: `Locate ${CLI_NAME}`, properties: ['openFile' as const], filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe'] }] : [] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (!r.canceled && r.filePaths[0]) {
      this.config.whisperCliPath = r.filePaths[0];
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
    }
    return this.status();
  }

  /** The API key is encrypted with Windows DPAPI and never sent back to the renderer. */
  public setCloudKey(key: string): CaptionsEngineStatus {
    const k = String(key ?? '').trim();
    if (!k) {
      try {
        fs.unlinkSync(this.keyPath);
      } catch {}
      return this.status();
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable, so the API key cannot be stored safely.');
    fs.writeFileSync(this.keyPath, safeStorage.encryptString(k));
    return this.status();
  }

  private cloudKey(): string {
    if (!fs.existsSync(this.keyPath)) throw new Error('Add your speech service API key first.');
    return safeStorage.decryptString(fs.readFileSync(this.keyPath));
  }

  // --- Models ---

  public async downloadModel(jobId: string, file: string): Promise<string> {
    const info = WHISPER_MODELS.find((m) => m.file === file);
    if (!info) throw new Error('Unknown model');
    const dest = path.join(whisperModelsDir(), file);
    const part = `${dest}.part`;
    const res = await net.fetch(MODEL_BASE_URL + file, { signal: this.jobs.signal(jobId) } as any);
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
    const total = Number(res.headers.get('content-length')) || info.sizeMb * 1024 * 1024;
    let received = 0;
    const body = Readable.fromWeb(res.body as any);
    body.on('data', (chunk: Buffer) => {
      received += chunk.length;
      this.jobs.progress(jobId, received / total, `Downloading ${info.label.split(' (')[0]} model — ${Math.round(received / 1048576)} of ${Math.round(total / 1048576)} MB`);
    });
    try {
      await pipeline(body, fs.createWriteStream(part));
      if (this.jobs.isCancelled(jobId)) throw new JobCancelledError();
      fs.renameSync(part, dest);
    } catch (e) {
      try {
        fs.unlinkSync(part);
      } catch {}
      throw this.jobs.isCancelled(jobId) ? new JobCancelledError() : e;
    }
    return dest;
  }

  public deleteModel(file: string): CaptionsEngineStatus {
    if (!/^ggml-[\w.-]+\.bin$/.test(file)) throw new Error('Unknown model');
    try {
      fs.unlinkSync(path.join(whisperModelsDir(), file));
    } catch {}
    return this.status();
  }

  // --- Transcription ---

  public async transcribe(jobId: string, project: EditorProject, req: TranscribeRequest): Promise<CaptionSegment[]> {
    if (!CAPTION_LANGUAGES.some((l) => l.code === req.language)) throw new Error('Unsupported language');
    const tmp = jobTempDir(jobId);
    try {
      const wav = path.join(tmp, 'audio.wav');
      this.jobs.progress(jobId, 0, 'Extracting audio');
      const durationSec = await this.exporter.extractAudio(jobId, project, wav, req.range);
      const offset = req.range?.start ?? 0;
      const segments =
        this.config.provider === 'cloud'
          ? await this.transcribeCloud(jobId, wav, tmp, req.language, offset)
          : await this.transcribeLocal(jobId, wav, tmp, req.language, offset, durationSec);
      const style = project.captions.style;
      return reflowSegments(segments, style.maxCharsPerLine, style.maxLines);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  private async transcribeLocal(jobId: string, wav: string, tmp: string, language: string, offset: number, durationSec: number) {
    const cli = this.findCli();
    if (!cli) throw new Error('The local speech engine (whisper-cli.exe) is not set up. Open Captions → Speech engine to locate it.');
    const model = path.join(whisperModelsDir(), this.config.whisperModel);
    if (!fs.existsSync(model)) throw new Error(`The speech model "${this.config.whisperModel}" is not downloaded yet.`);
    if (this.config.whisperModel.includes('.en.') && language !== 'en') {
      throw new Error('The selected model only understands English. Choose a multilingual model for this language.');
    }
    const outBase = path.join(tmp, 'transcript');
    const args = ['-m', model, '-f', wav, '-l', language, '-t', String(this.config.threads), '-oj', '-of', outBase, '-pp'];
    const started = Date.now();
    const r = await this.jobs.run(jobId, cli, args, {
      cwd: path.dirname(cli),
      onStderr: (s) => {
        const m = /progress\s*=\s*(\d+)%/.exec(s);
        if (m) this.jobs.progress(jobId, 0.1 + 0.9 * (+m[1] / 100), `Transcribing (${m[1]}%)`);
      },
      onStdout: () => {
        // Some builds print no progress; estimate from elapsed time (~realtime/4 on a laptop CPU)
        const guess = Math.min(0.95, (Date.now() - started) / 1000 / Math.max(10, durationSec / 4));
        this.jobs.progress(jobId, 0.1 + 0.85 * guess, 'Transcribing');
      },
    });
    const jsonFile = `${outBase}.json`;
    if (r.code !== 0 || !fs.existsSync(jsonFile)) {
      throw new Error(`The speech engine failed: ${r.stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300) || `exit code ${r.code}`}`);
    }
    return parseWhisperJson(fs.readFileSync(jsonFile, 'utf-8'), offset);
  }

  private async transcribeCloud(jobId: string, wav: string, tmp: string, language: string, offset: number) {
    const key = this.cloudKey();
    const mp3 = path.join(tmp, 'audio.mp3');
    this.jobs.progress(jobId, 0.1, 'Compressing audio for upload');
    const enc = await this.jobs.run(jobId, getFFmpegPath(), ['-y', '-hide_banner', '-i', wav, '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', mp3]);
    if (enc.code !== 0) throw new Error('Could not compress audio for upload.');
    const size = fs.statSync(mp3).size;
    if (size > CLOUD_MAX_BYTES) {
      throw new Error('This recording is too long for the cloud service (25 MB limit, about 1 h 40 min). Use the local engine or caption it in parts.');
    }
    const form = new FormData();
    form.append('file', new Blob([fs.readFileSync(mp3)], { type: 'audio/mpeg' }), 'audio.mp3');
    form.append('model', this.config.cloudModel);
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'segment');
    if (language !== 'auto') form.append('language', language);
    this.jobs.progress(jobId, 0.3, 'Uploading to speech service');
    const res = await net.fetch(`${this.config.cloudBaseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: this.jobs.signal(jobId),
    } as any);
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        msg = JSON.parse(text)?.error?.message ?? msg;
      } catch {}
      throw new Error(`Speech service error (HTTP ${res.status}): ${msg}`);
    }
    this.jobs.progress(jobId, 0.95, 'Processing transcript');
    return parseCloudJson(text, offset);
  }
}
