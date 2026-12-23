// Electron Main Process for Alfnimator Desktop App
const { app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { startServer } = require('./server/index.js');

const APP_ID = 'com.alfajri.alfnimator';
const VERSION = 'v2026.12.20';

// Allow startup splash ringtone to play immediately on launch without user gesture
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Set Windows AppUserModelId before creating any window so taskbar groups under Alfnimator icon
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

/**
 * Extract a .alf file path from a process argv array.
 * @param {Array<string>} argv
 * @return {string|null}
 */
function findAlfArg(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv.slice(1)) {
    if (typeof arg === 'string' && !arg.startsWith('-') && arg.toLowerCase().endsWith('.alf')) {
      return arg;
    }
  }
  return null;
}

// Single-instance lock: focus existing window and open any .alf file passed in second launch
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let serverHandle = null;
let pendingAlfPath = findAlfArg(process.argv);
let rendererDirtyState = { isDirty: false, projectName: '' };
let allowForceClose = false;

/**
 * Resolve asset paths cleanly for both development and packaged app.asar builds.
 * @return {{publicDir: string, nodeModulesDir: string, iconPath: string}}
 */
function resolveAssetPaths() {
  const baseDir = app.isPackaged ? path.join(process.resourcesPath, 'app.asar') : __dirname;
  return {
    publicDir: path.join(baseDir, 'public'),
    nodeModulesDir: path.join(baseDir, 'node_modules'),
    iconPath: path.join(baseDir, 'build', 'icon.ico'),
  };
}

/**
 * Import a .alf file path via the local server and send it to the renderer window.
 * @param {string} filePath
 */
async function openAlfInRenderer(filePath) {
  if (!serverHandle || !filePath) return;
  try {
    const project = await serverHandle.importAlfFile(filePath);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('alf:open-project', project);
    }
  } catch (err) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Alfnimator',
        message: 'Failed to open .alf project file.',
        detail: err?.message || String(err),
      });
    }
  }
}

app.on('second-instance', (_event, commandLine) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    const alfArg = findAlfArg(commandLine);
    if (alfArg) {
      openAlfInRenderer(alfArg);
    }
  }
});

/**
 * Create the main Alfnimator desktop BrowserWindow.
 * @param {string} appUrl
 * @param {string} iconPath
 */
function createMainWindow(appUrl, iconPath) {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#000000',
    icon: iconPath,
    title: `Alfnimator — ${VERSION}`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    mainWindow.show();
  });

  // Keyboard accelerators: F11 fullscreen, Ctrl+Shift+I devtools (dev builds only)
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      event.preventDefault();
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
    } else if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === 'i') {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    }
  });

  // Native unsaved-changes confirmation on window close
  mainWindow.on('close', async (e) => {
    if (allowForceClose || !rendererDirtyState.isDirty) return;
    e.preventDefault();
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Alfnimator',
      message: `Save changes to "${rendererDirtyState.projectName || 'Untitled'}" before closing?`,
      buttons: ['Save & Close', 'Close Without Saving', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });

    if (res.response === 2) return; // Cancel
    if (res.response === 1) {
      allowForceClose = true;
      mainWindow.close();
      return;
    }
    if (res.response === 0) {
      ipcMain.once('alf:save-before-close-done', () => {
        allowForceClose = true;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      });
      mainWindow.webContents.send('alf:request-save-before-close');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(appUrl);
}

/**
 * Register IPC handlers for native OS dialogs, window title, and .alf file launch.
 */
function registerIpcHandlers() {
  ipcMain.on('alf:set-title', (_ev, title) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(String(title || `Alfnimator — ${VERSION}`));
    }
  });

  ipcMain.on('alf:set-dirty', (_ev, state) => {
    rendererDirtyState = {
      isDirty: Boolean(state?.isDirty),
      projectName: String(state?.projectName || ''),
    };
  });

  ipcMain.handle('alf:choose-projects-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Projects Folder',
      defaultPath: serverHandle?.getProjectsDir?.(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('alf:open-alf-file', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Open Alfnimator Project',
      defaultPath: serverHandle?.getProjectsDir?.(),
      properties: ['openFile'],
      filters: [{ name: 'Alfnimator Project', extensions: ['alf'] }],
    });
    if (res.canceled || !res.filePaths?.[0]) return null;
    const project = await serverHandle.importAlfFile(res.filePaths[0]);
    return { project };
  });

  ipcMain.handle('alf:save-file', async (_ev, payload) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: payload?.defaultName || 'export.mp4',
      filters: payload?.filters || [{ name: 'MP4 Video', extensions: ['mp4'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    const buf = Buffer.from(payload.data);
    await fsp.writeFile(res.filePath, buf);
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle('alf:consume-pending-project', async () => {
    if (!pendingAlfPath || !serverHandle) return null;
    const fp = pendingAlfPath;
    pendingAlfPath = null;
    try {
      const project = await serverHandle.importAlfFile(fp);
      return { project };
    } catch {
      return null;
    }
  });
}

app.whenReady().then(async () => {
  const { publicDir, nodeModulesDir, iconPath } = resolveAssetPaths();
  serverHandle = await startServer({
    publicDir,
    nodeModulesDir,
    version: VERSION,
    port: 0, // OS assigns a free port on 127.0.0.1
  });
  registerIpcHandlers();
  createMainWindow(serverHandle.url, iconPath);
});

app.on('window-all-closed', () => {
  if (serverHandle?.server) {
    serverHandle.server.close();
  }
  app.quit();
});
