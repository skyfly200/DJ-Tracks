// DJ Tracks desktop shell: one window that starts the Python backend and
// shows the dashboard / DJ desk it serves. The web app itself is unchanged;
// it runs here exactly as it does at http://127.0.0.1:8765 in a browser.
'use strict';

const { app, BrowserWindow, Menu, dialog, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Backend, baseUrl, isLibraryDir } = require('./backend');

const PAGES = { dashboard: 'music_dashboard.html', desk: 'dj_desk.html' };

// The DJ desk starts audio from MIDI / Leap input, not only from clicks.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---- settings (userData/settings.json) ----
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2));
  return next;
}

// Library folder = the DJ Library folder (this repo): code/app/ holds the
// server and web app, DJ Tracks/ holds the music and generated data.
// Order: DJ_TRACKS_LIBRARY env, saved setting, then (in dev) this repo.
function defaultLibraryDir() {
  const env = process.env.DJ_TRACKS_LIBRARY;
  if (isLibraryDir(env)) return env;
  const saved = loadSettings().libraryDir;
  if (isLibraryDir(saved)) return saved;
  const repo = path.resolve(__dirname, '..');
  if (!app.isPackaged && isLibraryDir(repo)) return repo;
  return null;
}

async function askForLibraryDir(win) {
  for (;;) {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose your DJ Library folder',
      message: 'Pick the DJ Library folder: the one that contains code/ and DJ Tracks/.',
      properties: ['openDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    if (isLibraryDir(r.filePaths[0])) return r.filePaths[0];
    await dialog.showMessageBox(win, {
      type: 'warning',
      message: 'That folder does not contain code/app/dashboard_server.py.',
      detail: 'Choose the DJ Library folder (the one with code/ and DJ Tracks/ inside).',
    });
  }
}

async function askForPython(win) {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a Python 3 interpreter',
    message: 'Pick the python executable that has your DJ Tracks packages (librosa, demucs, torch).',
    properties: ['openFile'],
  });
  return r.canceled ? null : r.filePaths[0];
}

// ---- window ----
let win = null;
let backend = null;
let currentPage = 'dashboard';

function statusPage(title, detail = '') {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = `<!doctype html><meta charset="utf-8"><title>DJ Tracks</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#07070d;color:#e8e8f5;font:15px system-ui,sans-serif">
<div style="max-width:640px;padding:24px;text-align:center"><h2 style="font-weight:600">${esc(title)}</h2>
<pre style="white-space:pre-wrap;text-align:left;color:#9a9ab5;font-size:12px">${esc(detail)}</pre></div></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#07070d',
    title: 'DJ Tracks',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // keep decks and MIDI clock running when unfocused
    },
  });
  // Links that leave the local server open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(baseUrl())) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(baseUrl()) && !url.startsWith('data:')) { e.preventDefault(); shell.openExternal(url); }
  });
  win.on('closed', () => { win = null; });
}

function showPage(name) {
  currentPage = name;
  if (win) win.loadURL(`${baseUrl()}/${PAGES[name]}`);
}

// Web MIDI, audio devices and fullscreen are allowed for the local app only.
const ALLOWED_PERMISSIONS = new Set([
  'midi', 'midiSysex', 'media', 'speaker-selection', 'fullscreen',
  'clipboard-read', 'clipboard-sanitized-write', 'keyboardLock', 'pointerLock',
]);
function isLocalOrigin(origin) {
  return typeof origin === 'string' && origin.startsWith(baseUrl());
}
function setupPermissions() {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && isLocalOrigin(details.requestingUrl || wc.getURL()));
  });
  s.setPermissionCheckHandler((wc, permission, origin) => ALLOWED_PERMISSIONS.has(permission) && isLocalOrigin(origin));
}

// ---- backend lifecycle ----
async function startBackend() {
  const settings = loadSettings();
  let libraryDir = defaultLibraryDir();
  if (!libraryDir) {
    win.loadURL(statusPage('Choose your DJ Library folder'));
    libraryDir = await askForLibraryDir(win);
    if (!libraryDir) { app.quit(); return; }
    saveSettings({ libraryDir });
  }

  win.loadURL(statusPage('Starting DJ Tracks…', libraryDir));
  const logDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  backend = new Backend({ libraryDir, pythonPath: settings.pythonPath, logFile: path.join(logDir, 'backend.log') });

  try {
    await backend.start();
    showPage(currentPage);
  } catch (err) {
    win.loadURL(statusPage('The backend could not start', err.message));
    const buttons = ['Retry', 'Choose Python…', 'Choose library folder…', 'Open log', 'Quit'];
    const { response } = await dialog.showMessageBox(win, {
      type: 'error', message: 'The DJ Tracks backend could not start.', detail: err.message, buttons, defaultId: 0, cancelId: 4,
    });
    if (response === 1) {
      const py = await askForPython(win);
      if (py) saveSettings({ pythonPath: py });
    } else if (response === 2) {
      const dir = await askForLibraryDir(win);
      if (dir) saveSettings({ libraryDir: dir });
    } else if (response === 3) {
      shell.openPath(path.join(logDir, 'backend.log'));
    } else if (response === 4) {
      app.quit();
      return;
    }
    return startBackend();
  }
}

async function restartBackend() {
  if (backend) backend.stop();
  await new Promise((r) => setTimeout(r, 500));
  await startBackend();
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Change library folder…', click: async () => {
          const dir = await askForLibraryDir(win);
          if (dir) { saveSettings({ libraryDir: dir }); restartBackend(); }
        } },
        { label: 'Choose Python…', click: async () => {
          const py = await askForPython(win);
          if (py) { saveSettings({ pythonPath: py }); restartBackend(); }
        } },
        { label: 'Restart backend', click: () => restartBackend() },
        { label: 'Open backend log', click: () => shell.openPath(path.join(app.getPath('userData'), 'logs', 'backend.log')) },
        { label: 'Open in browser', click: () => shell.openExternal(`${baseUrl()}/${PAGES[currentPage]}`) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Library dashboard', accelerator: 'CmdOrCtrl+1', click: () => showPage('dashboard') },
        { label: 'DJ desk', accelerator: 'CmdOrCtrl+2', click: () => showPage('desk') },
        { type: 'separator' },
        { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(() => {
  setupPermissions();
  buildMenu();
  createWindow();
  startBackend();
  app.on('activate', () => {
    if (!win) { createWindow(); showPage(currentPage); }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (backend) backend.stop();
});
