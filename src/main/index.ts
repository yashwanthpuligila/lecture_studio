import { app, BrowserWindow, dialog, globalShortcut, Menu, session, desktopCapturer } from 'electron';
import path from 'path';
import fs from 'fs';
import { ConfigStore } from './storage/configStore';
import { RecordingsStore } from './storage/recordingsStore';
import { ScenesStore } from './storage/scenesStore';
import { BrandingStore } from './storage/brandingStore';
import { ScreenCaptureManager } from './capture/screenCapture';
import { RecordingManager } from './recording/recordingManager';
import { StreamingManager } from './streaming/streamingManager';
import { EncoderDetector } from './recording/encoderDetector';
import { getHardwareProfile } from './system/hardwareProfile';
import { registerIpcHandlers } from './ipc';
import { OverlayManager } from './overlay/overlayManager';
import { loadRendererPage, preloadPath } from './window/rendererPage';
import { OverlayCommand, ShortcutAction } from '../shared/types';
import { handleMediaProtocol, registerMediaScheme } from './editor/mediaProtocol';
import { JobManager, killAllChildren } from './editor/jobManager';
import { MediaProbe } from './editor/mediaProbe';
import { ProjectStore } from './editor/projectStore';
import { ExportService } from './editor/exportService';
import { TranscriptionService } from './captions/transcriptionService';
import { registerEditorIpc } from './ipc/editorIpc';

// Custom schemes must be declared before the app is ready
registerMediaScheme();

app.setName('Lecture Studio');
if (process.platform === 'win32') app.setAppUserModelId('com.lecturestudio.app');

// Keep existing settings, recordings and editor indexes available after the rename.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const appData = app.getPath('appData');
  const profile = path.join(appData, 'Lecture Studio');
  const legacyProfile = ['KLH Lecture Studio', 'live-studio']
    .map((name) => path.join(appData, name))
    .find((dir) => fs.existsSync(path.join(dir, 'live_studio_settings.json')));
  if (legacyProfile && !fs.existsSync(path.join(profile, 'live_studio_settings.json'))) {
    app.setPath('userData', legacyProfile);
  }
}

// --- Critical Chromium Flags to Prevent Background / Occlusion Throttling ---
// Without these, Windows minimizes or occluded windows freeze video capture to 0 FPS!
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

let mainWindow: BrowserWindow | null = null;
let configStore: ConfigStore;
let recordingsStore: RecordingsStore;
let scenesStore: ScenesStore;
let brandingStore: BrandingStore;
let screenCaptureManager: ScreenCaptureManager;
let recordingManager: RecordingManager;
let streamingManager: StreamingManager;
let overlayManager: OverlayManager | null = null;
let jobManager: JobManager | null = null;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0c0d10',
    title: 'Lecture Studio',
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false, // Keep full FPS when window is blurred
    },
    frame: true,
    show: false,
  });

  // Remove default menu bar for sleek custom studio header
  // (macOS needs a menu: Cmd+C/V/X/A/Z and Cmd+Q are dispatched through it)
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null
  );

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  const win = mainWindow;
  loadRendererPage(win).catch((error) => {
    if (!win.isDestroyed()) reportStartupError(error);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    // The overlay windows would otherwise keep the app alive with no studio behind them
    overlayManager?.hide();
  });
}

function reportStartupError(error: unknown) {
  console.error('[Startup]', error);
  dialog.showErrorBox('Lecture Studio could not open', error instanceof Error ? error.message : String(error));
  app.quit();
}

// While the on-screen ink layer is up, drawing hotkeys act on it instead of the preview canvas
const OVERLAY_SHORTCUT_COMMANDS: Partial<Record<ShortcutAction, OverlayCommand>> = {
  toggleAnnotation: { type: 'toggleDraw' },
  clearAnnotation: { type: 'clear' },
  undoAnnotation: { type: 'undo' },
};

function registerShortcuts() {
  globalShortcut.unregisterAll();
  const shortcuts = configStore.getSettings().shortcuts;
  if (!shortcuts) return;

  for (const action of Object.keys(shortcuts) as ShortcutAction[]) {
    const accelerator = shortcuts[action];
    if (!accelerator) continue;
    // Register one at a time so a single invalid or taken key doesn't disable the rest
    try {
      const ok = globalShortcut.register(accelerator, () => {
        const overlayCmd = OVERLAY_SHORTCUT_COMMANDS[action];
        if (overlayCmd && overlayManager?.isVisible()) {
          overlayManager.sendCommand(overlayCmd);
          return;
        }
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shortcut', action);
      });
      if (!ok) console.warn(`[Shortcuts] ${accelerator} (${action}) is already in use by another app`);
    } catch (e) {
      console.warn(`[Shortcuts] Invalid shortcut ${accelerator} (${action}):`, e);
    }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configStore = new ConfigStore();
    recordingsStore = new RecordingsStore();
    scenesStore = new ScenesStore();
    brandingStore = new BrandingStore();
    screenCaptureManager = new ScreenCaptureManager();
    recordingManager = new RecordingManager(recordingsStore);
    streamingManager = new StreamingManager(() => mainWindow);
    overlayManager = new OverlayManager(() => mainWindow);

    // Video editor, captions and export services
    handleMediaProtocol();
    jobManager = new JobManager(() => mainWindow);
    const exporter = new ExportService(jobManager);
    registerEditorIpc(() => mainWindow, recordingsStore, {
      jobs: jobManager,
      probe: new MediaProbe(jobManager),
      projects: new ProjectStore(),
      exporter,
      transcription: new TranscriptionService(jobManager, exporter),
    });

    // Modern Electron getDisplayMedia handler with system loopback audio
    // Passes the raw DesktopCapturerSource for exact native C++ WebRTC compatibility
    session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const rawSources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 1, height: 1 },
        });
        const targetId = screenCaptureManager.getSelectedDisplayId();
        const chosenRaw = rawSources.find((s) => s.id === targetId) ||
                          rawSources.find((s) => s.id.startsWith('screen:')) ||
                          rawSources[0];

        if (chosenRaw) {
          console.log(`[DisplayMedia] Granting display capture for: "${chosenRaw.name}" (${chosenRaw.id})`);
          callback({ video: chosenRaw, audio: 'loopback' });
        } else {
          callback({});
        }
      } catch (err) {
        console.error('[DisplayMedia] Error in handler:', err);
        callback({});
      }
    });

    // Classify the machine and, on first launch only, pick capture settings it can sustain.
    // Users who later change settings keep their choice (autoTuned stays true).
    const profile = await getHardwareProfile();
    console.log(`[Hardware] ${profile.cpuModel} | ${profile.logicalCores} threads | ${profile.totalMemoryGb} GB | ${profile.gpus.join(', ') || 'unknown GPU'} -> tier "${profile.tier}"`);
    const current = configStore.getSettings();
    if (!current.autoTuned) {
      configStore.updateSettings({ ...profile.recommended, recordingProfile: 'balanced', hardwareTier: profile.tier, autoTuned: true });
    } else if (current.hardwareTier !== profile.tier) {
      configStore.updateSettings({ hardwareTier: profile.tier });
    }
    EncoderDetector.setPreferred(current.selectedEncoderId);

    registerIpcHandlers(
      () => mainWindow,
      configStore,
      recordingsStore,
      scenesStore,
      recordingManager,
      streamingManager,
      screenCaptureManager,
      brandingStore,
      registerShortcuts
    );

    createWindow();
    registerShortcuts();

    // Detect hardware encoders after the window is up so probing doesn't compete with startup.
    // Results are cached on disk, so this is instant after the first launch.
    const detect = () => EncoderDetector.detectEncoders(profile.gpus.join('|')).then((encoders) => {
      console.log(`[Hardware Detection] Available encoders: ${encoders.filter(e => e.isAvailable).map(e => e.name).join(', ')}`);
    }).catch(console.error);
    if (mainWindow) mainWindow.once('ready-to-show', () => setTimeout(detect, 1500));
    else detect();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  }).catch(reportStartupError);

  app.on('before-quit', () => {
    // Never leave FFmpeg or Whisper running after the window is gone
    jobManager?.cancelAll();
    killAllChildren();
    streamingManager?.stopStream().catch(() => undefined);
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
