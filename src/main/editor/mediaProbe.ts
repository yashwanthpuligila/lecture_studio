import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getFFmpegPath } from '../utils/ffmpegHelper';
import { MediaAsset, MediaKind, WAVEFORM_PEAKS_PER_SEC } from '../../shared/editor/types';
import { uid } from '../../shared/editor/timeline';
import { cacheDir } from './appPaths';
import { JobManager } from './jobManager';

export const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv'];
export const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wma'];
export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];
export const MEDIA_EXT = [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT];

export const extOf = (p: string) => path.extname(p).slice(1).toLowerCase();

export interface ProbeInfo {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
}

/** Parses the stream summary FFmpeg prints for `ffmpeg -i file`. */
export function parseProbe(stderr: string): ProbeInfo {
  const info: ProbeInfo = { durationSec: 0, hasVideo: false, hasAudio: false };
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (d) info.durationSec = +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]);
  for (const line of stderr.split(/\r?\n/)) {
    if (!/Stream #\d+:\d+/.test(line)) continue;
    if (/Video:/.test(line) && !/attached pic/.test(line)) {
      if (!info.hasVideo) {
        const size = /,\s*(\d{2,5})x(\d{2,5})[\s,\[]/.exec(line);
        if (size) {
          info.width = +size[1];
          info.height = +size[2];
        }
        const fps = /([\d.]+)\s*fps/.exec(line) || /([\d.]+)\s*tbr/.exec(line);
        if (fps) info.fps = Math.round(parseFloat(fps[1]) * 100) / 100;
      }
      info.hasVideo = true;
    } else if (/Audio:/.test(line)) {
      info.hasAudio = true;
    }
  }
  return info;
}

export class MediaProbe {
  constructor(private jobs: JobManager) {}

  private ffmpeg(args: string[], extra: Parameters<JobManager['run']>[3] = {}) {
    return this.jobs.run(null, getFFmpegPath(), ['-hide_banner', ...args], extra);
  }

  public async probe(filePath: string): Promise<ProbeInfo> {
    const { stderr } = await this.ffmpeg(['-i', filePath]);
    const info = parseProbe(stderr);
    // WebM from MediaRecorder often has no duration header: measure by reading the packets
    if (!info.durationSec && info.hasVideo && !IMAGE_EXT.includes(extOf(filePath))) {
      const r = await this.ffmpeg(['-i', filePath, '-map', '0', '-c', 'copy', '-f', 'null', '-']);
      const times = [...r.stderr.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
      const last = times[times.length - 1];
      if (last) info.durationSec = +last[1] * 3600 + +last[2] * 60 + parseFloat(last[3]);
    }
    return info;
  }

  /** JPEG data URL of one frame (or the image itself), 320 px wide. */
  public async thumbnail(filePath: string, atSec = 0): Promise<string | undefined> {
    const chunks: Buffer[] = [];
    const args = [
      ...(atSec > 0 ? ['-ss', atSec.toFixed(2)] : []),
      '-i', filePath,
      '-frames:v', '1',
      '-vf', 'scale=320:-2',
      '-f', 'image2pipe',
      '-c:v', 'mjpeg',
      '-q:v', '6',
      'pipe:1',
    ];
    const { code } = await this.ffmpeg(args, { onStdoutData: (b) => chunks.push(b) });
    const buf = Buffer.concat(chunks);
    return code === 0 && buf.length ? `data:image/jpeg;base64,${buf.toString('base64')}` : undefined;
  }

  public async createAsset(filePath: string, recordingId?: string): Promise<MediaAsset> {
    if (!fs.existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
    const ext = extOf(filePath);
    if (!MEDIA_EXT.includes(ext)) throw new Error(`Unsupported file type: .${ext}`);
    const info = await this.probe(filePath);
    let kind: MediaKind = IMAGE_EXT.includes(ext) ? 'image' : info.hasVideo ? 'video' : 'audio';
    if (kind !== 'image' && !info.hasVideo && !info.hasAudio) throw new Error(`"${path.basename(filePath)}" has no readable video or audio.`);
    if (kind === 'image' && !info.hasVideo) throw new Error(`"${path.basename(filePath)}" is not a readable image.`);
    const thumbnail = kind === 'audio' ? undefined : await this.thumbnail(filePath, kind === 'video' ? Math.min(1, info.durationSec / 2) : 0).catch(() => undefined);
    return {
      id: uid('ast'),
      path: filePath,
      name: path.basename(filePath),
      kind,
      durationSec: kind === 'image' ? 0 : Math.round(info.durationSec * 1000) / 1000,
      width: info.width,
      height: info.height,
      fps: info.fps,
      hasVideo: kind !== 'audio',
      hasAudio: kind !== 'image' && info.hasAudio,
      thumbnail,
      recordingId,
    };
  }

  /**
   * Audio peaks for the timeline: `PEAKS_PER_SEC` values per second, 0..255. Cached on disk keyed
   * by path, size and modification time.
   */
  public async waveform(filePath: string): Promise<Uint8Array> {
    const st = fs.statSync(filePath);
    const key = crypto.createHash('sha1').update(`${path.resolve(filePath)}|${st.size}|${st.mtimeMs}|${PEAKS_PER_SEC}`).digest('hex');
    const cacheFile = path.join(cacheDir('waveforms'), `${key}.bin`);
    if (fs.existsSync(cacheFile)) return new Uint8Array(fs.readFileSync(cacheFile));

    const samplesPerPeak = SAMPLE_RATE / PEAKS_PER_SEC;
    const peaks: number[] = [];
    let count = 0;
    let max = 0;
    let carry: Buffer | null = null;
    const { code } = await this.ffmpeg(['-i', filePath, '-vn', '-ac', '1', '-ar', `${SAMPLE_RATE}`, '-f', 's16le', 'pipe:1'], {
      onStdoutData: (chunk) => {
        let buf = carry ? Buffer.concat([carry, chunk]) : chunk;
        const usable = buf.length - (buf.length % 2);
        carry = usable < buf.length ? buf.subarray(usable) : null;
        for (let i = 0; i < usable; i += 2) {
          const v = Math.abs(buf.readInt16LE(i));
          if (v > max) max = v;
          if (++count >= samplesPerPeak) {
            peaks.push(Math.min(255, Math.round(Math.sqrt(max / 32768) * 255)));
            count = 0;
            max = 0;
          }
        }
      },
    });
    if (count > 0) peaks.push(Math.min(255, Math.round(Math.sqrt(max / 32768) * 255)));
    const out = Uint8Array.from(peaks);
    if (code === 0) {
      try {
        fs.writeFileSync(cacheFile, out);
      } catch {}
    }
    return out;
  }
}

const PEAKS_PER_SEC = WAVEFORM_PEAKS_PER_SEC;
const SAMPLE_RATE = 8000;
