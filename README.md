# KLH Lecture Studio 2.0

A Windows desktop app for KLH University lecturers to **record**, **live-stream**, **edit** and **caption** lectures.

| Workflow | Path through the app |
|---|---|
| A. Recording | Live Studio → pick a screen → add webcam → set audio → draw on screen → Start Recording → MP4 in the library |
| B. Editing | Recordings → **Edit video** (or Video Editor → New project) → trim/split/titles/audio → **Export** |
| C. Captions | Recordings → **Captions** → choose language → **Generate captions** → review/edit → style → export SRT/VTT or burn into MP4 |
| D. Live streaming | Live Studio → scene → **YouTube Live Stream** → stream key → Go live → watch FPS/bitrate |

Built with Electron 45, React 19, TypeScript, Vite, Tailwind CSS 4 and FFmpeg 6.1 (bundled via `ffmpeg-static`, with libass, HarfBuzz, x264, x265 and NVENC/QSV/AMF support).

---

## 1. Architecture

```
Renderer (React)                                   Main process (Node)
───────────────────────────────────────────        ──────────────────────────────────────────
App shell: top nav, live status, profile           IPC handlers (validated input)
 ├─ Dashboard        (real stats only)              ├─ recording / streaming / scenes (1.x)
 ├─ Live Studio      (kept mounted: leaving the     ├─ ProjectStore   project.json, autosave,
 │                    page never stops a recording) │                 recovery, recent, relink
 ├─ Video Editor ─┐                                 ├─ MediaProbe     probe, thumbnails, waveforms
 ├─ Captions ─────┼─ EditorProvider (one shared     ├─ ExportService  FFmpeg render, progress,
 │                │   project, undo/redo, autosave) │                 hw→sw fallback, SRT/VTT
 ├─ Recordings    │                                 ├─ TranscriptionService whisper.cpp | cloud
 └─ Settings      └─ PreviewEngine (canvas)         ├─ JobManager     background jobs, cancel,
                                                    │                 kills children on quit
src/shared/editor  ← pure TS used by both sides →   └─ klh-media://   allow-listed file server
  timeline · captions · exportGraph · validate                         with HTTP Range support
```

**Non-destructive editing.** A project stores references to the original files plus edit decisions. Nothing is rendered or modified until you export, and the original recording is never touched.

**Preview = export.** The preview canvas and the FFmpeg graph share the same geometry, draw order, fade and caption layout code (`clipFrameSize`, `wrapCaption`, ASS styles), so what you see is what you get. Two approximations, both disclosed in the UI: the preview uses canvas filters for colour, and sharpening appears only in the export.

---

## 2. Features

### Dashboard
Real numbers only: recording count, total recorded time, videos edited, lecture storage use, recording-drive capacity, recent recordings (play / edit / delete) and recent projects. Quick actions open Live Studio on a specific scene, open the YouTube Live dialog, import a video, or open the editor.

### Live Studio (unchanged engine)
Screen/window capture, webcam PiP, background blur, the draw-on-screen ink layer with click-through, hotkeys, annotation compositing, the audio mixer with RNNoise, recording, YouTube RTMPS streaming, OBS WebSocket, and DPAPI-encrypted stream keys. All of these keep their existing IPC and behaviour. Live Studio now stays mounted when you switch pages, so a recording or stream keeps running while you edit. Its status is shown in the top bar on every page.

### Video Editor
- **Media library:** import from disk, drop files from Explorer, import from the recordings library, search, video/audio/image filters, missing-file badge with **Relink**.
- **Preview monitor:** play/pause, frame stepping, timecode, Full/Half/Quarter preview resolution, 16:9 / 9:16 / 1:1 / 4:3, fullscreen, drag the selected picture or text to position it.
- **Timeline:** seven default tracks (Main video, Overlay video, Images & Text, Captions, Voice, Music, Sound effects), plus extra tracks. Each track can be muted, hidden, locked, renamed and reordered.
  - Clips can be moved (including onto other compatible tracks), trimmed, split, deleted (Shift+Del closes the gap), duplicated and merged back together.
  - Snapping to clip edges, captions and the playhead; multi-select; zoom (slider, Ctrl+scroll, Fit); only visible clips are rendered; audio waveforms.
- **Editing:** speed 0.25×–4× (pitch-preserving audio), reverse (clips under 2 minutes, because FFmpeg buffers them in memory), freeze frame, crop, scale, rotate, opacity, position, aspect-ratio change.
- **Enhancement:** brightness, contrast, saturation, exposure, sharpness, blur, fade in/out. A fade on the main track dips to black; on upper tracks it dissolves over the clips below.
- **Audio:** volume 0–200 %, mute, fade in/out, FFT noise reduction, detach audio to its own track, trim audio clips.
- **Text & graphics:** titles, lower thirds, plain text and university branding presets, with font, size, bold/italic, colour, background box, outline, shadow and alignment; image/logo overlays.
- **Undo/redo:** 100 steps. A whole drag or slider move counts as one step.

**Shortcuts:** Space play/pause · S split · Delete delete · Shift+Delete ripple delete · Ctrl+D duplicate · Ctrl+Z / Ctrl+Y undo/redo · Ctrl+S save · Home/End · ←/→ one frame (Shift = 1 s) · Esc deselect.

### Captions Studio
- **Generate captions** from the timeline's mixed audio. FFmpeg extracts 16 kHz mono audio, the speech engine transcribes it, and long sentences are re-flowed to your line limits.
- **Languages:** English, Telugu, Hindi, Tamil, Kannada, Malayalam, Marathi, Bengali, Gujarati, Urdu, Punjabi, or auto-detect. For Indic languages the caption font switches to *Nirmala UI* automatically. Telugu and Devanagari shaping was verified in a real burned-in render.
- **Editing:**
  - Edit text inline and search captions.
  - Adjust start/end times: click a timestamp to jump there, or scroll over it to nudge by 0.1 s.
  - Split at the cursor, merge with the next caption, delete, add at the playhead.
  - **Regenerate** one caption: this re-transcribes just that stretch and keeps its neighbours.
- **Timeline integration:** captions are blocks on the Captions track. Drag to move, drag edges to retime, double-click to edit. The preview shows the caption at the playhead.
- **Styles:** six presets (Classic White, Modern Minimal, Bold Lecture, YouTube Style, Highlighted Keywords, Clean Academic), plus font, size, bold, colours, background opacity, outline, shadow, position, alignment, characters per line and lines per caption. Wrap a word in `*asterisks*` to highlight it.
- **Output:** burn into MP4 (rendered by libass from an ASS file in FFmpeg's working folder, so Windows paths never need escaping), separate SRT (UTF-8 with BOM for Windows players), separate VTT, or both burn-in and SRT. Captions always stay editable in the project. SRT/VTT import is also supported.

### Projects
Saved in `Documents\KLH Lecture Studio\Projects\<name>\` with `project.json`, `media/`, `captions/`, `thumbnails/` and `exports/`.
- **Format:** versioned schema with migration. Every load and save is validated and clamped in the main process.
- **Saving:** atomic writes, Save As, autosave every 30 s.
- **Recovery:** if unsaved work exists, the project offers **Recover changes** after a crash.
- **Media:** missing files are flagged and can be relinked. Opening **Edit video** on a recording reuses that recording's project.

### Export
- **Settings:** presets for 1080p, 720p, 4K or a custom size; H.264 or H.265; 24/25/30/50/60 fps; quality or fixed bitrate; caption mode; output folder.
- **Encoding:** NVENC / Quick Sync / AMF hardware encoding when detected, falling back to x264 automatically.
- **Progress:** live progress with time remaining, and Cancel. The render runs in the main process, so the UI stays responsive.
- **Output:** written to a temporary `.part.mp4` and renamed only on success. Open the file or show it in Explorer when done.

### Security
- **Isolation:** `contextIsolation: true`, `nodeIntegration: false`, and a typed preload bridge with no raw filesystem or Node access.
- **Media access:** `klh-media://` serves only files the app has allow-listed (recordings, imported media, exports).
- **Input checks:** IPC inputs are validated, and `recordings:update` accepts only title and tags.
- **Processes:** FFmpeg and whisper run with argument arrays, never shell strings.
- **Secrets:** the YouTube stream key and the speech-service API key are DPAPI-encrypted. The API key is never sent back to the UI, and the stream key is redacted from logs.

---

## 3. Setting up captions (speech-to-text)

**Local and free (recommended).** Nothing is uploaded and no paid API is needed.
1. Download the Windows build of whisper.cpp from <https://github.com/ggml-org/whisper.cpp/releases> (the `whisper-bin-x64.zip` asset) and unzip it anywhere.
2. In **Captions → Speech engine**, click **Locate** and choose `whisper-cli.exe`.
3. Click **Get** next to a model. *Base* (142 MB) suits most laptops; *Small* is more accurate but slower. Use a multilingual model for Telugu/Hindi. Models download from Hugging Face (`ggerganov/whisper.cpp`) into `%APPDATA%\live-studio\whisper\models`.

**Cloud (optional).** Choose **Cloud service** and enter an OpenAI-compatible endpoint (default `https://api.openai.com/v1`, model `whisper-1`) and API key. The audio is compressed to about 14 MB per hour and uploaded. The 25 MB upload limit allows roughly 1 h 40 min per request.

**Limitations.** Speed depends on the CPU: on a laptop, *Base* runs at roughly 2–6× real time. Accuracy for Telugu and Hindi is noticeably lower than for English with small models, so review generated captions before publishing. Auto-detect picks one language per run; mixed-language lectures may need manual fixes.

## 4. Editing and exporting

1. **Recordings → Edit video.** The recording is placed on the main track of its own project. Or use **Video Editor → New project** and import media.
2. Move the playhead and press **S** to split; select unwanted parts and press **Delete** (Shift+Delete closes the gap). Drag clip edges to trim.
3. Use **Text** on the timeline toolbar to add a title, lower third or branding. Style and position it in **Properties**.
4. Adjust **Volume / Fade / Noise reduction** in Properties; add music by dropping an audio file on the *Music* track.
5. **Export**, choose a preset and caption option, then **Export MP4**.

## 5. Installation and running

```powershell
cd klh-screen
npm install
npm test          # automated tests
npm run typecheck # TypeScript
npm start         # build and launch the app
npm run dev       # Vite dev server + Electron with hot reload
```

## 6. Windows build

```powershell
npm run dist
```
Produces `release/KLH Lecture Studio Setup <version>.exe` (installer) and `release/KLH Lecture Studio <version>.exe` (portable). The installers exceed GitHub's 100 MB file limit, so attach them to a GitHub **Release** rather than committing them. Builds are unsigned, so Windows SmartScreen warns on first run.

## 7. Tests

`npm test` runs 51 tests on the real modules (not re-implementations):
- **Timeline:** split, trim limits, speed, move/track rules, ripple delete, duplicate/merge, detach audio, freeze frame, locked tracks, reverse mapping, snapping, undo/redo.
- **Captions:** SRT/VTT/ASS timestamps, export, parse round-trip, wrapping/reflow, split/merge/insert/regenerate-range, ASS colours/escaping/highlighting.
- **Projects:** validation and clamping, schema migration, save/autosave/recovery/Save As on disk (with an Electron stub), recording lookup.
- **Parsers and options:** FFmpeg probe parsing, whisper.cpp and cloud transcript parsing, export progress parsing, export option validation, filter-graph construction.
- **FFmpeg integration:** renders an edited timeline with burned-in Telugu/English captions to MP4 and extracts 16 kHz speech audio.
- **Earlier suites:** recording pause handling, thumbnail cleanup and stream-key redaction.

## 8. Not yet implemented

- **Transitions:** only fade in/out (dip to black, or dissolve on upper tracks) is supported. There are no wipe or slide transitions.
- **Preview limits:**
  - Sharpness is visible only in the export.
  - Reverse playback previews by seeking frame by frame, so it is jerky.
  - Audio above 100 % volume previews at 100 % but exports correctly.
- **Live Studio redesign:**
  - The studio received the new colour system and shell, but its panel layout is the 1.x layout.
  - Preview zoom, crop handles in the studio preview, image/browser sources and a snapshot button were not added.
- **Global shortcuts:** these act only after Live Studio has been opened once in a session, because the studio loads on first visit.
- **Captions:** the app does not download `whisper-cli.exe` itself (see §3); the model download is in-app.
- **Profile area:** shows the lecturer name and subject from Lecture Details. There are no user accounts.
- **Auto-update:** `app-update.yml` points at `sweteamlead1/klh-screen`, so releases published elsewhere are not offered as updates.
