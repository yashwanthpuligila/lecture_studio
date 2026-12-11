/**
 * Video editor, captions, project storage and export tests. Exercises the real modules (no
 * re-implemented logic); the FFmpeg tests render actual files with the bundled binary.
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import {
  addAssets,
  addAssetToTimeline,
  addClip,
  clipDuration,
  clipEnd,
  createHistory,
  createProject,
  deleteClips,
  detachAudio,
  duplicateClips,
  findClip,
  firstTrack,
  freezeFrame,
  makeTextClip,
  mergeClips,
  moveClips,
  projectDuration,
  pushHistory,
  redoHistory,
  setTrackFlag,
  snapTime,
  sourceTimeAt,
  splitAt,
  splitClip,
  trimClip,
  undoHistory,
  updateClips,
} from '../src/shared/editor/timeline';
import {
  assColor,
  buildAss,
  escapeAssText,
  findSegmentAt,
  formatAssTime,
  formatSrtTime,
  formatVttTime,
  insertSegment,
  mergeSegments,
  parseSubtitles,
  parseTimestamp,
  reflowSegments,
  replaceRange,
  splitSegment,
  stripMarkup,
  toSrt,
  toVtt,
  wrapCaption,
  CAPTION_PRESETS,
} from '../src/shared/editor/captions';
import { atempoChain, buildExportGraph, parseProgressSeconds } from '../src/shared/editor/exportGraph';
import { validateProject, ProjectValidationError } from '../src/shared/editor/validate';
import { EditorProject, MediaAsset, PROJECT_SCHEMA_VERSION } from '../src/shared/editor/types';
import { parseProbe } from '../src/main/editor/mediaProbe';
import { parseCloudJson, parseWhisperJson } from '../src/main/captions/transcriptionService';
import { validateExportOptions } from '../src/main/editor/exportService';
import { ProjectStore } from '../src/main/editor/projectStore';
import { getFFmpegPath } from '../src/main/utils/ffmpegHelper';
import { TEST_ROOT } from './electronStub';

type It = (description: string, fn: () => void | Promise<void>) => void | Promise<void>;

const video = (id = 'v1', durationSec = 60, p = 'C:\\media\\lecture.mp4'): MediaAsset => ({
  id,
  path: p,
  name: path.basename(p),
  kind: 'video',
  durationSec,
  width: 1920,
  height: 1080,
  hasVideo: true,
  hasAudio: true,
});

function withMainClip(asset = video()): { p: EditorProject; clipId: string } {
  let p = addAssets(createProject('Test'), [asset]);
  const r = addAssetToTimeline(p, asset.id);
  return { p: r.project, clipId: r.clipId! };
}

const close = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) < eps;

export async function runEditorTests(it: It) {
  console.log('\n12. Timeline Editing Tests:');

  it('Should place a recording on the main track at full length', () => {
    const { p, clipId } = withMainClip();
    const c = findClip(p, clipId)!;
    assert.strictEqual(c.trackId, firstTrack(p, 'video')!.id);
    assert.strictEqual(clipDuration(c), 60);
    assert.strictEqual(projectDuration(p), 60);
  });

  it('Should split a clip into two contiguous pieces at the playhead', () => {
    const { p, clipId } = withMainClip();
    const s = splitClip(p, clipId, 20);
    assert.strictEqual(s.clips.length, 2);
    const [a, b] = s.clips;
    assert.strictEqual(a.out, 20);
    assert.strictEqual(b.in, 20);
    assert.strictEqual(b.start, 20);
    assert.strictEqual(clipEnd(b), 60);
    assert.strictEqual(splitClip(p, clipId, 0), p, 'splitting at the clip edge does nothing');
  });

  it('Should split speed-changed clips in source time', () => {
    const { p, clipId } = withMainClip();
    const fast = updateClips(p, [clipId], { speed: 2 });
    assert.strictEqual(clipDuration(findClip(fast, clipId)!), 30);
    const s = splitClip(fast, clipId, 10);
    assert.strictEqual(s.clips[0].out, 20, '10 s of timeline at 2x is 20 s of source');
    assert.strictEqual(s.clips[1].start, 10);
  });

  it('Should trim both edges and never past the source media', () => {
    const { p, clipId } = withMainClip();
    let t = trimClip(p, clipId, 'start', 5);
    let c = findClip(t, clipId)!;
    assert.strictEqual(c.in, 5);
    assert.strictEqual(c.start, 5);
    t = trimClip(t, clipId, 'end', 40);
    c = findClip(t, clipId)!;
    assert.strictEqual(c.out, 40);
    const grown = findClip(trimClip(t, clipId, 'end', 500), clipId)!;
    assert.strictEqual(grown.out, 60, 'cannot extend beyond the 60 s source');
    const back = findClip(trimClip(t, clipId, 'start', -10), clipId)!;
    assert.strictEqual(back.in, 0, 'cannot trim before the source start');
  });

  it('Should move clips, clamp at zero and refuse incompatible tracks', () => {
    const { p, clipId } = withMainClip();
    const moved = moveClips(p, [clipId], 12);
    assert.strictEqual(findClip(moved, clipId)!.start, 12);
    assert.strictEqual(findClip(moveClips(moved, [clipId], -100), clipId)!.start, 0);
    const music = firstTrack(p, 'captions')!;
    assert.strictEqual(findClip(moveClips(p, [clipId], 0, music.id), clipId)!.trackId, firstTrack(p, 'video')!.id);
  });

  it('Should delete with and without ripple', () => {
    const { p, clipId } = withMainClip();
    const s = splitAt(p, 20);
    const [a, b] = s.clips;
    assert.strictEqual(deleteClips(s, [a.id]).clips[0].start, 20, 'plain delete leaves a gap');
    assert.strictEqual(deleteClips(s, [a.id], true).clips[0].start, 0, 'ripple delete closes the gap');
    assert(b && clipId);
  });

  it('Should duplicate after the original and merge split pieces back', () => {
    const { p, clipId } = withMainClip();
    const d = duplicateClips(p, [clipId]);
    assert.strictEqual(d.project.clips.length, 2);
    assert.strictEqual(findClip(d.project, d.newIds[0])!.start, 60);
    const s = splitClip(p, clipId, 25);
    const merged = mergeClips(s, s.clips.map((c) => c.id));
    assert.strictEqual(merged.clips.length, 1);
    assert.strictEqual(merged.clips[0].out, 60);
  });

  it('Should detach audio onto the voice track', () => {
    const { p, clipId } = withMainClip();
    const r = detachAudio(p, clipId);
    assert(r.audioClipId);
    assert.strictEqual(findClip(r.project, clipId)!.audioDetached, true);
    assert.strictEqual(findClip(r.project, r.audioClipId!)!.trackId, firstTrack(p, 'voice')!.id);
  });

  it('Should insert a freeze frame and push later footage right', () => {
    const { p, clipId } = withMainClip();
    const f = freezeFrame(p, clipId, 10, 3);
    const freeze = f.clips.find((c) => c.kind === 'freeze')!;
    assert.strictEqual(freeze.start, 10);
    assert.strictEqual(freeze.freezeAt, 10);
    assert.strictEqual(projectDuration(f), 63);
  });

  it('Should not edit clips on a locked track', () => {
    const { p, clipId } = withMainClip();
    const locked = setTrackFlag(p, firstTrack(p, 'video')!.id, 'locked', true);
    assert.strictEqual(splitClip(locked, clipId, 10), locked);
    assert.strictEqual(moveClips(locked, [clipId], 5), locked);
    assert.strictEqual(deleteClips(locked, [clipId]), locked);
  });

  it('Should map reversed clips to source time from the end', () => {
    const { p, clipId } = withMainClip();
    const r = findClip(updateClips(p, [clipId], { reverse: true }), clipId)!;
    assert.strictEqual(sourceTimeAt(r, 0), 60);
    assert.strictEqual(sourceTimeAt(r, 15), 45);
  });

  it('Should snap to nearby points only within the threshold', () => {
    assert.strictEqual(snapTime(9.9, [0, 10, 20], 0.2), 10);
    assert.strictEqual(snapTime(9.5, [0, 10, 20], 0.2), 9.5);
  });

  it('Should undo and redo edits in order', () => {
    const { p, clipId } = withMainClip();
    let h = createHistory(p);
    h = pushHistory(h, splitClip(h.present, clipId, 10));
    h = pushHistory(h, moveClips(h.present, [h.present.clips[1].id], 5));
    assert.strictEqual(h.present.clips.length, 2);
    h = undoHistory(h);
    assert.strictEqual(h.present.clips[1].start, 10);
    h = undoHistory(h);
    assert.strictEqual(h.present, p);
    h = redoHistory(redoHistory(h));
    assert.strictEqual(h.present.clips[1].start, 15);
    assert.strictEqual(pushHistory(undoHistory(h), p).future.length, 0, 'a new edit clears redo');
  });

  console.log('\n13. Caption Format Tests:');

  it('Should format SRT, VTT and ASS timestamps exactly', () => {
    assert.strictEqual(formatSrtTime(3723.456), '01:02:03,456');
    assert.strictEqual(formatVttTime(0.5), '00:00:00.500');
    assert.strictEqual(formatAssTime(61.239), '0:01:01.24');
    assert.strictEqual(parseTimestamp('01:02:03,456'), 3723.456);
    assert.strictEqual(parseTimestamp('02:03.5'), 123.5);
    assert(Number.isNaN(parseTimestamp('nope')));
  });

  const segs = [
    { id: 'b', start: 2.5, end: 5, text: 'second *line*' },
    { id: 'a', start: 0, end: 2.5, text: 'first line' },
  ];

  it('Should export ordered SRT and VTT without highlight markers', () => {
    const srt = toSrt(segs);
    assert(srt.startsWith('1\n00:00:00,000 --> 00:00:02,500\nfirst line\n'));
    assert(srt.includes('2\n00:00:02,500 --> 00:00:05,000\nsecond line'));
    const vtt = toVtt(segs);
    assert(vtt.startsWith('WEBVTT\n\n00:00:00.000 --> 00:00:02.500'));
    assert(!vtt.includes('*'));
  });

  it('Should round-trip SRT and VTT through the parser', () => {
    let n = 0;
    const back = parseSubtitles(toSrt(segs), () => `p${n++}`);
    assert.deepStrictEqual(back.map((s) => [s.start, s.end, s.text]), [[0, 2.5, 'first line'], [2.5, 5, 'second line']]);
    const vttBack = parseSubtitles('WEBVTT\n\n00:01.000 --> 00:02.000 align:start\n<b>Hello</b> world\n', () => 'x');
    assert.deepStrictEqual(vttBack.map((s) => [s.start, s.end, s.text]), [[1, 2, 'Hello world']]);
  });

  it('Should wrap and reflow long captions within line limits', () => {
    const text = 'The gradient points in the direction of steepest ascent of the loss function surface';
    const lines = wrapCaption(text, 30);
    assert(lines.every((l) => l.length <= 30), lines.join('|'));
    const flowed = reflowSegments([{ id: 's', start: 0, end: 9, text }], 30, 2);
    assert(flowed.length >= 2);
    assert.strictEqual(flowed[0].start, 0);
    assert.strictEqual(flowed[flowed.length - 1].end, 9);
    for (let i = 1; i < flowed.length; i++) assert.strictEqual(flowed[i].start, flowed[i - 1].end, 'no gaps or overlaps');
  });

  it('Should split, merge, insert and replace caption segments', () => {
    const one = [{ id: 's', start: 0, end: 4, text: 'hello there students' }];
    const split = splitSegment(one, 's', 6, 's2');
    assert.deepStrictEqual(split.map((s) => s.text), ['hello', 'there students']);
    assert(split[0].end > 0 && split[0].end < 4 && split[1].start === split[0].end);
    assert.deepStrictEqual(mergeSegments(split, ['s', 's2'])[0], { id: 's', start: 0, end: 4, text: 'hello there students' });
    const ins = insertSegment([{ id: 'n', start: 1, end: 2, text: 'x' }], 0.2, 'new', 'manual', 2);
    assert.strictEqual(ins[0].end, 1, 'a new caption stops before the next one');
    // Regenerating "b" with padding keeps neighbour "a" and drops text re-heard inside it
    const rep = replaceRange([...segs], 2.2, 5.3, [
      { id: 'echo', start: 2.2, end: 2.45, text: 'line' },
      { id: 'r', start: 2.3, end: 4.9, text: 'redo' },
    ]);
    assert.deepStrictEqual(rep.map((s) => s.id), ['a', 'r']);
    assert.strictEqual(rep[1].start, 2.5, 'new caption starts after the kept neighbour');
    assert.strictEqual(findSegmentAt(rep, 3)?.id, 'r');
    assert.strictEqual(findSegmentAt(rep, 10), undefined);
  });

  it('Should build ASS with correct colors, escaping and keyword highlight', () => {
    assert.strictEqual(assColor('#FF8000'), '&H000080FF');
    assert.strictEqual(assColor('#000000', 0.5), '&H80000000');
    assert.strictEqual(escapeAssText('a {b} c\\d\nnext'), 'a (b) c\u29F5d\\Nnext');
    assert.strictEqual(stripMarkup('the *key* idea'), 'the key idea');
    const ass = buildAss({ width: 1920, height: 1080, captions: { segments: [{ id: 'k', start: 1, end: 2, text: 'the *key* idea' }], style: CAPTION_PRESETS[4].style } });
    assert(ass.includes('PlayResY: 1080'));
    assert(ass.includes('Style: Caption,Segoe UI,48'));
    assert(/Dialogue: \d+,0:00:01\.00,0:00:02\.00,Caption,,0,0,0,,the \{\\1c&HEED322&\}key\{\\1c&HFFFFFF&\} idea/.test(ass), ass);
    const boxed = buildAss({ width: 1280, height: 720, captions: { segments: [{ id: 'k', start: 0, end: 1, text: 'x' }], style: CAPTION_PRESETS[3].style } });
    assert(/Style: Caption,Arial,44,&H00FFFFFF,&H00FFFFFF,&H40000000,&H40000000,0,0,0,0,100,100,0,0,3,/.test(boxed), 'YouTube preset uses an opaque box');
  });

  console.log('\n14. Project Validation & Storage Tests:');

  it('Should reject malformed or unsafe project data', () => {
    const { p } = withMainClip();
    assert.throws(() => validateProject(null), ProjectValidationError);
    assert.throws(() => validateProject({ ...p, tracks: [] }), /no tracks/);
    assert.throws(() => validateProject({ ...p, assets: [{ ...p.assets[0], path: '..\\relative.mp4' }] }), /absolute/);
    assert.throws(() => validateProject({ ...p, clips: [{ ...p.clips[0], trackId: 'nope' }] }), /unknown track/);
    assert.throws(() => validateProject({ ...p, schemaVersion: PROJECT_SCHEMA_VERSION + 1 }), /newer version/);
  });

  it('Should clamp out-of-range values instead of trusting them', () => {
    const { p } = withMainClip();
    const bad = JSON.parse(JSON.stringify(p));
    bad.clips[0].speed = 1000;
    bad.clips[0].transform.opacity = 7;
    bad.clips[0].effects.blur = -3;
    bad.settings.width = 99999;
    const v = validateProject(bad);
    assert.strictEqual(v.clips[0].speed, 4);
    assert.strictEqual(v.clips[0].transform.opacity, 1);
    assert.strictEqual(v.clips[0].effects.blur, 0);
    assert.strictEqual(v.settings.width, 7680);
  });

  it('Should migrate a version-0 project file', () => {
    const { p } = withMainClip();
    const old: any = JSON.parse(JSON.stringify(p));
    delete old.schemaVersion;
    assert.strictEqual(validateProject(old).schemaVersion, PROJECT_SCHEMA_VERSION);
  });

  it('Should save, autosave, recover and save-as projects on disk', () => {
    const store = new ProjectStore();
    const media = path.join(TEST_ROOT, 'lecture.mp4');
    fs.writeFileSync(media, 'not really a video');
    const { project } = store.create('Lecture 1', { width: 1280, height: 720 });
    const withMedia = addAssets(project, [video('m1', 30, media)]);
    store.save(withMedia);
    const reopened = store.open(project.id);
    assert.strictEqual(reopened.project.assets.length, 1);
    assert.strictEqual(reopened.project.settings.width, 1280);
    assert.strictEqual(reopened.recovery, undefined);

    // Unsaved work: autosave newer than the saved file is offered for recovery
    const edited = addAssetToTimeline(withMedia, 'm1').project;
    const later = Date.now() + 2000;
    store.autosave(edited);
    fs.utimesSync(path.join(reopened.dir, 'project.autosave.json'), later / 1000, later / 1000);
    assert(store.open(project.id).recovery, 'recovery offered');
    assert.strictEqual(store.recover(project.id).project.clips.length, 1);
    store.discardRecovery(project.id);
    assert.strictEqual(store.open(project.id).recovery, undefined);

    // Missing media is flagged, not fatal
    fs.unlinkSync(media);
    assert.strictEqual(store.open(project.id).project.assets[0].missing, true);

    const copy = store.saveAs(edited, 'Lecture 1 short');
    assert.notStrictEqual(copy.project.id, project.id);
    assert.notStrictEqual(copy.dir, reopened.dir);
    assert(store.list().some((s) => s.id === copy.project.id));
    for (const sub of ['media', 'captions', 'thumbnails', 'exports']) assert(fs.existsSync(path.join(reopened.dir, sub)), `${sub} folder`);
  });

  it('Should find the project that belongs to a recording', () => {
    const store = new ProjectStore();
    const created = store.create('From recording', undefined, 'rec_123');
    assert.strictEqual(store.findForRecording('rec_123')?.id, created.project.id);
    assert.strictEqual(store.findForRecording('rec_missing'), undefined);
  });

  it('Should discover existing projects after the app folder is renamed', () => {
    const legacyDir = path.join(TEST_ROOT, 'documents', 'KLH Lecture Studio', 'Projects', 'Previous lecture');
    const project = createProject('Previous lecture');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'project.json'), JSON.stringify(project));

    const store = new ProjectStore();
    assert.strictEqual(store.open(project.id).dir, legacyDir);
    assert.strictEqual(store.list().filter((entry) => entry.id === project.id).length, 1);
    assert.strictEqual(path.dirname(store.create('New lecture').dir), path.join(TEST_ROOT, 'documents', 'Lecture Studio', 'Projects'));
  });

  console.log('\n15. Media, Transcription & Export Parsing Tests:');

  it('Should parse FFmpeg stream info for video, audio and images', () => {
    const v = parseProbe(`Input #0, mov,mp4, from 'x.mp4':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1234 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 4999 kb/s, 29.97 fps, 30 tbr, 15360 tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 160 kb/s (default)`);
    assert.deepStrictEqual([v.durationSec, v.width, v.height, v.fps, v.hasVideo, v.hasAudio], [62.5, 1920, 1080, 29.97, true, true]);
    const mp3 = parseProbe(`  Duration: 00:00:10.00, start: 0.025057, bitrate: 128 kb/s
  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 128 kb/s
  Stream #0:1: Video: mjpeg (Baseline), yuvj420p(pc), 500x500 [SAR 1:1 DAR 1:1], 90k tbr, 90k tbn (attached pic)`);
    assert.strictEqual(mp3.hasVideo, false, 'cover art is not video');
    assert.strictEqual(mp3.hasAudio, true);
  });

  it('Should convert whisper.cpp and cloud transcripts to timed captions', () => {
    const w = parseWhisperJson(
      JSON.stringify({
        transcription: [
          { offsets: { from: 0, to: 2480 }, text: ' Good morning everyone.' },
          { offsets: { from: 2480, to: 3000 }, text: ' [BLANK_AUDIO]' },
          { offsets: { from: 3000, to: 5200 }, text: ' నమస్కారం' },
        ],
      }),
      10
    );
    assert.deepStrictEqual(w.map((s) => [s.start, s.end, s.text]), [[10, 12.48, 'Good morning everyone.'], [13, 15.2, 'నమస్కారం']]);
    const c = parseCloudJson(JSON.stringify({ segments: [{ start: 0.5, end: 1.75, text: ' Hello ' }] }));
    assert.deepStrictEqual(c.map((s) => [s.start, s.end, s.text]), [[0.5, 1.75, 'Hello']]);
    assert.throws(() => parseCloudJson(JSON.stringify({ text: 'no timestamps' })), /without timestamps/);
  });

  it('Should parse export progress and build tempo chains', () => {
    assert.strictEqual(parseProgressSeconds('frame=10\nout_time_us=2500000\nout_time_ms=2500000\nprogress=continue'), 2.5);
    assert.strictEqual(parseProgressSeconds('frame=1'), null);
    assert.deepStrictEqual(atempoChain(4), ['atempo=2', 'atempo=2']);
    assert.deepStrictEqual(atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
    assert.deepStrictEqual(atempoChain(1), []);
  });

  it('Should validate export options before running FFmpeg', () => {
    const ok = { outputPath: path.join(TEST_ROOT, 'out.mp4'), width: 1920, height: 1080, fps: 30, codec: 'h264', hardware: false, videoBitrateKbps: 0, quality: 'balanced', audioBitrateKbps: 192, captions: 'none' } as const;
    validateExportOptions({ ...ok });
    assert.throws(() => validateExportOptions({ ...ok, outputPath: 'relative.mp4' }), /save/);
    assert.throws(() => validateExportOptions({ ...ok, outputPath: path.join(TEST_ROOT, 'x.exe') }), /\.mp4/);
    assert.throws(() => validateExportOptions({ ...ok, outputPath: path.join(TEST_ROOT, 'nope', 'x.mp4') }), /folder/);
    assert.throws(() => validateExportOptions({ ...ok, fps: 0 }), /frame rate/);
  });

  it('Should refuse to export an empty timeline or missing media', () => {
    assert.throws(() => buildExportGraph(createProject('e'), { mode: 'video', outputPath: 'C:\\x.mp4' }), /empty/);
    const { p } = withMainClip();
    const missing = { ...p, assets: p.assets.map((a) => ({ ...a, missing: true })) };
    assert.throws(() => buildExportGraph(missing, { mode: 'video', outputPath: 'C:\\x.mp4' }), /Relink/);
  });

  it('Should build a filter graph with trims, speed, effects, overlays and mixing', () => {
    let { p, clipId } = withMainClip();
    p = updateClips(p, [clipId], { speed: 2, effects: { brightness: 0.1, fadeInSec: 1 }, audio: { volume: 0.5 } });
    const g = firstTrack(p, 'graphics')!;
    p = addClip(p, makeTextClip('title', 'Week 3', g.id, 0, 1080));
    const music = { ...video('mu', 120, 'C:\\media\\music.mp3'), kind: 'audio' as const, hasVideo: false };
    p = addAssets(p, [music]);
    p = addAssetToTimeline(p, 'mu', firstTrack(p, 'music')!.id, 3).project;
    const res = buildExportGraph(p, { mode: 'video', outputPath: 'C:\\out.mp4' });
    const fc = res.args[res.args.indexOf('-filter_complex') + 1];
    assert(fc.includes('setpts=PTS/2'), 'video speed');
    assert(fc.includes('atempo=2'), 'audio speed');
    assert(fc.includes('eq=brightness=0.1'), 'color');
    assert(fc.includes('fade=t=in:st=0:d=1:alpha=1'), 'fade');
    assert(fc.includes('volume=0.5'), 'clip volume');
    assert(fc.includes('adelay=3000:all=1'), 'music placed at 3 s');
    assert(fc.includes('amix=inputs=2'), 'two audio sources mixed');
    assert(fc.includes('ass=overlay.ass'), 'text rendered by libass');
    assert(res.ass?.includes('Week 3'));
    assert.strictEqual(res.durationSec, 123, 'music runs to 123 s');
    assert(!res.args.some((a) => /[;&|]/.test(a) && a !== fc), 'no shell metacharacters outside the filter graph');
  });

  console.log('\n16. FFmpeg Render Integration Tests:');
  await runRenderTests(it);
}

async function runRenderTests(it: It) {
  const ff = getFFmpegPath();
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'render-'));
  const src = path.join(dir, 'src.mp4');
  const gen = spawnSync(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', src]);
  if (gen.status !== 0) {
    it('Should generate a test source video', () => assert.fail(gen.stderr.toString()));
    return;
  }

  let p = addAssets(createProject('render', { width: 640, height: 360, fps: 30 }), [
    { id: 's', path: src, name: 'src.mp4', kind: 'video', durationSec: 4, width: 640, height: 360, hasVideo: true, hasAudio: true },
  ]);
  const r = addAssetToTimeline(p, 's');
  p = splitClip(r.project, r.clipId!, 2);
  p = updateClips(p, [p.clips[1].id], { speed: 2 }); // 2 s of source plays in 1 s -> total 3 s
  p = { ...p, captions: { ...p.captions, segments: [{ id: 'c', start: 0.2, end: 2.8, text: 'Hello *students* — నమస్కారం' }] } };
  const fontsConf = path.join(dir, 'fonts.conf');
  fs.writeFileSync(fontsConf, `<?xml version="1.0"?><fontconfig><dir>${(process.env.WINDIR || 'C:\\Windows').replace(/\\/g, '/')}/Fonts</dir><cachedir>${dir.replace(/\\/g, '/')}/fc</cachedir></fontconfig>`);

  await it('Should render an edited timeline with burned-in captions to MP4', () => {
    const out = path.join(dir, 'out.mp4');
    const g = buildExportGraph(p, { mode: 'video', burnCaptions: true, outputPath: out, videoCodecArgs: ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p'] });
    fs.writeFileSync(path.join(dir, 'overlay.ass'), g.ass!);
    const res = spawnSync(ff, g.args, { cwd: dir, env: { ...process.env, FONTCONFIG_FILE: fontsConf }, encoding: 'utf-8' });
    assert.strictEqual(res.status, 0, res.stderr?.slice(-800));
    const probe = parseProbe(spawnSync(ff, ['-hide_banner', '-i', out], { encoding: 'utf-8' }).stderr);
    assert(close(probe.durationSec, 3, 0.1), `duration ${probe.durationSec}`);
    assert(probe.hasVideo && probe.hasAudio);
    assert.strictEqual(probe.width, 640);
  });

  await it('Should extract a range of the timeline audio as 16 kHz mono WAV for speech recognition', () => {
    const wav = path.join(dir, 'a.wav');
    const g = buildExportGraph(p, { mode: 'audio', outputPath: wav, range: { start: 1, end: 2.5 } });
    const res = spawnSync(ff, g.args, { encoding: 'utf-8' });
    assert.strictEqual(res.status, 0, res.stderr?.slice(-800));
    const probe = spawnSync(ff, ['-hide_banner', '-i', wav], { encoding: 'utf-8' }).stderr;
    assert(/16000 Hz, (mono|1 channels)/.test(probe), probe);
    assert(close(parseProbe(probe).durationSec, 1.5, 0.05));
  });
}
