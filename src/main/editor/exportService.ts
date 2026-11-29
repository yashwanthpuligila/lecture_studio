import fs from 'fs';
import path from 'path';
import { getFFmpegPath } from '../utils/ffmpegHelper';
import { EncoderDetector, buildEncoderArgs } from '../recording/encoderDetector';
import { ASS_FILE_NAME, buildExportGraph, parseProgressSeconds } from '../../shared/editor/exportGraph';
import { reflowSegments, toSrt, toVtt } from '../../shared/editor/captions';
import { EditorProject, ExportOptions } from '../../shared/editor/types';
import { isAbsolutePath } from '../../shared/editor/validate';
import { fontconfigEnv, jobTempDir } from './appPaths';
import { JobManager } from './jobManager';
import { allowMediaPath } from './mediaProtocol';

const CRF = { high: 18, balanced: 22, small: 27 } as const;

export function defaultBitrateKbps(height: number, fps: number): number {
  const base = height >= 2160 ? 35000 : height >= 1440 ? 16000 : height >= 1080 ? 8000 : height >= 720 ? 5000 : 2500;
  return fps > 30 ? Math.round(base * 1.5) : base;
}

/** Encoder arguments for an export. `useHardware` picks the detected H.264 hardware encoder. */
export function exportCodecArgs(o: ExportOptions, useHardware: boolean): string[] {
  const kbps = o.videoBitrateKbps;
  const rate = kbps > 0 ? ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`] : [];
  if (o.codec === 'h265') {
    return ['-c:v', 'libx265', '-preset', o.quality === 'high' ? 'medium' : 'fast', ...(kbps > 0 ? rate : ['-crf', `${CRF[o.quality] + 4}`]), '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p'];
  }
  if (useHardware) {
    const enc = EncoderDetector.getActiveEncoder();
    if (enc.type === 'hardware' && enc.isAvailable && enc.codec.startsWith('h264')) {
      return buildEncoderArgs(enc.codec, { bitrateKbps: kbps || defaultBitrateKbps(o.height, o.fps), fps: o.fps, mode: 'file' });
    }
  }
  return ['-c:v', 'libx264', '-preset', o.quality === 'high' ? 'medium' : 'veryfast', ...(kbps > 0 ? rate : ['-crf', `${CRF[o.quality]}`]), '-pix_fmt', 'yuv420p'];
}

export function validateExportOptions(o: ExportOptions) {
  if (!o || typeof o.outputPath !== 'string' || !isAbsolutePath(o.outputPath)) throw new Error('Choose where to save the video.');
  if (path.extname(o.outputPath).toLowerCase() !== '.mp4') throw new Error('The export file must end in .mp4');
  if (!fs.existsSync(path.dirname(o.outputPath))) throw new Error('The export folder does not exist.');
  const okNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  if (!okNum(o.width, 160, 7680) || !okNum(o.height, 120, 4320)) throw new Error('Invalid export resolution.');
  if (!okNum(o.fps, 1, 120)) throw new Error('Invalid frame rate.');
  if (!okNum(o.videoBitrateKbps, 0, 200000) || !okNum(o.audioBitrateKbps, 32, 512)) throw new Error('Invalid bitrate.');
  if (!['h264', 'h265'].includes(o.codec)) throw new Error('Invalid codec.');
  if (!['high', 'balanced', 'small'].includes(o.quality)) throw new Error('Invalid quality.');
  if (!['none', 'burn', 'srt', 'vtt', 'burn+srt'].includes(o.captions)) throw new Error('Invalid caption option.');
}

export interface ExportResult {
  path: string;
  sidecars: string[];
  durationSec: number;
  encoder: string;
}

export class ExportService {
  constructor(private jobs: JobManager) {}

  /** Renders the project to MP4 in the background. Progress is reported through the job. */
  public async exportVideo(jobId: string, project: EditorProject, o: ExportOptions): Promise<ExportResult> {
    validateExportOptions(o);
    await EncoderDetector.detectEncoders().catch(() => undefined);
    const burn = o.captions === 'burn' || o.captions === 'burn+srt';
    const tempDir = jobTempDir(jobId);
    const tmpOut = path.join(path.dirname(o.outputPath), `.${path.basename(o.outputPath, '.mp4')}.part.mp4`);

    const attempt = async (hardware: boolean) => {
      const codecArgs = exportCodecArgs(o, hardware);
      const graph = buildExportGraph(project, {
        mode: 'video',
        width: o.width,
        height: o.height,
        fps: o.fps,
        burnCaptions: burn,
        range: o.range,
        videoCodecArgs: codecArgs,
        audioBitrateKbps: o.audioBitrateKbps,
        outputPath: tmpOut,
      });
      if (graph.ass) fs.writeFileSync(path.join(tempDir, ASS_FILE_NAME), graph.ass, 'utf-8');
      const r = await this.jobs.run(jobId, getFFmpegPath(), graph.args, {
        cwd: tempDir,
        env: fontconfigEnv(),
        onStdout: (s) => {
          const t = parseProgressSeconds(s);
          if (t !== null) this.jobs.progress(jobId, t / graph.durationSec, `Rendering ${hardware ? '(hardware)' : '(software)'}`);
        },
      });
      return { ok: r.code === 0 && fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 1000, stderr: r.stderr, codec: codecArgs[1], duration: graph.durationSec };
    };

    try {
      const enc = EncoderDetector.getActiveEncoder();
      const tryHardware = o.hardware && o.codec === 'h264' && enc.type === 'hardware' && enc.isAvailable;
      let res = await attempt(tryHardware);
      if (!res.ok && tryHardware) {
        console.warn('[Export] Hardware encoder failed, retrying in software:', res.stderr.slice(-400));
        res = await attempt(false);
      }
      if (!res.ok) {
        const lines = res.stderr.trim().split(/\r?\n/).filter((l) => !/^\s*(frame|size|time|bitrate|speed)=/.test(l));
        throw new Error(`FFmpeg could not render the video. ${lines.slice(-3).join(' ').slice(0, 400)}`);
      }
      if (fs.existsSync(o.outputPath)) fs.unlinkSync(o.outputPath);
      fs.renameSync(tmpOut, o.outputPath);
      allowMediaPath(o.outputPath);

      const sidecars = this.writeSidecars(project, o);
      return { path: o.outputPath, sidecars, durationSec: res.duration, encoder: res.codec };
    } finally {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {}
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  private writeSidecars(project: EditorProject, o: ExportOptions): string[] {
    const segs = project.captions.segments;
    if (!segs.length) return [];
    const range = o.range;
    const shifted = range
      ? segs.filter((s) => s.end > range.start && s.start < range.end).map((s) => ({ ...s, start: Math.max(0, s.start - range.start), end: s.end - range.start }))
      : segs;
    const style = project.captions.style;
    const flowed = reflowSegments(shifted, style.maxCharsPerLine, style.maxLines);
    const base = o.outputPath.replace(/\.mp4$/i, '');
    const out: string[] = [];
    if (o.captions === 'srt' || o.captions === 'burn+srt') {
      fs.writeFileSync(`${base}.srt`, '﻿' + toSrt(flowed, style.maxCharsPerLine), 'utf-8');
      out.push(`${base}.srt`);
    }
    if (o.captions === 'vtt') {
      fs.writeFileSync(`${base}.vtt`, toVtt(flowed, style.maxCharsPerLine), 'utf-8');
      out.push(`${base}.vtt`);
    }
    return out;
  }

  /** Mixes the timeline's audio (or a range of it) to 16 kHz mono WAV for speech recognition. */
  public async extractAudio(jobId: string, project: EditorProject, outWav: string, range?: { start: number; end: number }) {
    const graph = buildExportGraph(project, { mode: 'audio', range, outputPath: outWav });
    const r = await this.jobs.run(jobId, getFFmpegPath(), graph.args, {
      onStdout: (s) => {
        const t = parseProgressSeconds(s);
        if (t !== null) this.jobs.progress(jobId, (t / graph.durationSec) * 0.1, 'Extracting audio');
      },
    });
    if (r.code !== 0 || !fs.existsSync(outWav)) throw new Error(`Could not extract audio: ${r.stderr.trim().split(/\r?\n/).slice(-2).join(' ')}`);
    return graph.durationSec;
  }
}
