// SipCord desktop: a locked-down Electron shell around the web app.
const { app, BrowserWindow, ipcMain, safeStorage, session, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('node:path');

const DEV_URL = process.env.SIPCORD_URL; // e.g. http://localhost:5173 while developing
const API_URL = process.env.SIPCORD_API_URL || 'http://localhost:4000';

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: 'SipCord',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      additionalArguments: [`--sipcord-api=${API_URL}`],
    },
  });

  // Open external links in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = DEV_URL ? url.startsWith(DEV_URL) : url.startsWith('file://');
    if (!allowed) e.preventDefault();
  });

  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(path.join(process.resourcesPath, 'web', 'index.html'));
}

app.whenReady().then(() => {
  // Only allow the microphone (and notifications); deny camera, location, etc.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
    if (permission === 'notifications') return cb(true);
    if (permission === 'media') {
      const types = details.mediaTypes || [];
      return cb(types.length > 0 && types.every((t) => t === 'audio'));
    }
    cb(false);
  });

  // Encrypt secrets with the OS keychain (Keychain, DPAPI, libsecret).
  ipcMain.handle('vault:encrypt', (_e, plain) => {
    if (typeof plain !== 'string' || !safeStorage.isEncryptionAvailable()) throw new Error('unavailable');
    return safeStorage.encryptString(plain).toString('base64');
  });
  ipcMain.handle('vault:decrypt', (_e, cipher) => {
    if (typeof cipher !== 'string' || !safeStorage.isEncryptionAvailable()) throw new Error('unavailable');
    return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
  });

  setupUpdates();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit());

// ---- Updates -------------------------------------------------------------------
// Releases are published to GitHub (see "publish" in package.json). electron-updater
// verifies the download's checksum, and on Windows/macOS its code signature.
function setupUpdates() {
  const send = (status) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('update:status', status));
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => send({ state: 'checking' }));
  autoUpdater.on('update-available', (i) => send({ state: 'available', version: i.version }));
  autoUpdater.on('update-not-available', () => send({ state: 'latest' }));
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', percent: p.percent }));
  autoUpdater.on('update-downloaded', (i) => send({ state: 'ready', version: i.version }));
  autoUpdater.on('error', (e) => send({ state: 'error', message: 'Update failed: ' + (e && e.message ? e.message : 'unknown error') }));

  ipcMain.handle('update:check', async () => {
    if (!app.isPackaged) {
      send({ state: 'unsupported', reason: 'Updates work in the installed app, not in development mode.' });
      return;
    }
    await autoUpdater.checkForUpdates();
  });
  ipcMain.on('update:install', () => autoUpdater.quitAndInstall());

  if (app.isPackaged) {
    // Check on launch and every 4 hours.
    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 4 * 3600 * 1000);
  }
}
