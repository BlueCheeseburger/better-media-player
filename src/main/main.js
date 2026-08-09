'use strict';
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { ffprobe } = require('./ffmpeg');
const exporter = require('./exporter');
const picker = require('./picker-data');

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts']);

// The file passed on the command line, if any (Explorer "Open with"/double-click).
function fileArgFrom(argv) {
  // In a packaged app argv[1..] are the args; in dev, electron path + '.' precede them.
  const args = argv.slice(app.isPackaged ? 1 : 2);
  for (const a of args) {
    if (a.startsWith('--')) continue;
    if (a === '.') continue;
    try {
      if (fs.existsSync(a) && fs.statSync(a).isFile()) return path.resolve(a);
    } catch (_) { /* ignore */ }
  }
  return null;
}

let mainWindow = null;
let pendingFile = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 520,
    minHeight: 340,
    backgroundColor: '#000000',
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (process.env.QTP_DEBUG) {
    mainWindow.webContents.on('console-message', (_e, level, message, line, src) => {
      console.log(`[renderer] ${message}  (${src}:${line})`);
    });
    mainWindow.webContents.on('render-process-gone', (_e, d) => console.log('[gone]', d.reason));
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.env.QTP_DEBUG) {
      const delay = parseInt(process.env.QTP_SHOT_MS || '5000', 10);
      setTimeout(async () => {
        try {
          // Optional scripted interaction before the screenshot (dev only).
          if (process.env.QTP_TEST) {
            const script = fs.readFileSync(path.join(process.cwd(), 'test-script.js'), 'utf8');
            const r = await mainWindow.webContents.executeJavaScript(script);
            fs.writeFileSync(path.join(process.cwd(), 'test-result.json'), JSON.stringify(r, null, 2));
            await new Promise((res) => setTimeout(res, 400));
          }
          const img = await mainWindow.webContents.capturePage();
          fs.writeFileSync(path.join(process.cwd(), 'shot.png'), img.toPNG());
          console.log('captured shot.png');
        } catch (e) {
          fs.writeFileSync(path.join(process.cwd(), 'test-result.json'), 'ERR ' + e.message);
        }
      }, delay);
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---- Single-instance: forward file args to the running window ----
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const f = fileArgFrom(argv);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (f) mainWindow.webContents.send('open-file', f);
    }
  });

  app.whenReady().then(() => {
    pendingFile = fileArgFrom(process.argv);
    if (process.env.QTP_DEBUG) {
      try {
        require('fs').writeFileSync(path.join(process.cwd(), 'main-debug.log'),
          'argv=' + JSON.stringify(process.argv) + '\nisPackaged=' + app.isPackaged + '\npendingFile=' + pendingFile + '\n');
      } catch (_) {}
    }
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => { app.quit(); });
}

// macOS open-file (harmless on Windows)
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (mainWindow) mainWindow.webContents.send('open-file', filePath);
  else pendingFile = filePath;
});

// ---------------- IPC ----------------

// Renderer signals it's ready to receive; avoids a send/listen race.
ipcMain.on('renderer-ready', (e) => {
  if (pendingFile) {
    e.sender.send('open-file', pendingFile);
    pendingFile = null;
  } else {
    e.sender.send('show-picker');
  }
});

ipcMain.handle('probe', async (_e, file) => ffprobe(file));

ipcMain.handle('list-obs-folder', async (_e, dir) => picker.listVideos(dir, VIDEO_EXTS));

ipcMain.handle('window-control', (_e, action) => {
  if (!mainWindow) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === 'close') mainWindow.close();
});

ipcMain.handle('open-file-dialog', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Video',
    properties: ['openFile'],
    filters: [{ name: 'Video', extensions: [...VIDEO_EXTS].map((e) => e.slice(1)) }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

// Ask the user where to save; returns a chosen absolute file path or null.
ipcMain.handle('choose-save-path', async (_e, { defaultName, folder }) => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'Save As',
    defaultPath: folder ? path.join(folder, defaultName) : defaultName,
  });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
});

ipcMain.handle('choose-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('path-exists', (_e, p) => {
  try { return fs.existsSync(p); } catch (_) { return false; }
});

// Start an export/re-encode job. Progress is streamed back on 'export-progress'.
ipcMain.handle('start-export', async (_e, job) => {
  return exporter.run(job, (progress) => {
    if (mainWindow) mainWindow.webContents.send('export-progress', { id: job.id, ...progress });
  });
});

ipcMain.handle('cancel-export', (_e, id) => exporter.cancel(id));
