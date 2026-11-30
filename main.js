const { app, BrowserWindow, ipcMain, dialog, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const configStore = require('./lib/config-store');
const network = require('./lib/network');
const modDiscovery = require('./lib/mod-discovery');
const loadOrder = require('./lib/load-order');
const steamDetect = require('./lib/steam-detect');
const steamApi = require('./lib/steam-api');
const updater = require('./lib/updater');

let mainWindow;

// --- Worker process -------------------------------------------------------
// Conflict detection parses every active .mod/.level file and walks every mod
// directory. Running that on the main process blocked its event loop, which is
// the one the OS services, so the window went unresponsive for the duration.
// It now runs in a long-lived utility process: the UI stays responsive, progress
// can be reported, and a malformed file can no longer take the whole app down.

let worker = null;
let workerRequestId = 0;
const workerPending = new Map(); // request id -> { resolve, reject, sender }

function ensureWorker() {
  if (worker) return worker;

  // In a packaged build __dirname points inside app.asar; worker/ is unpacked beside
  // it (asarUnpack in package.json), so resolve to the real file on disk.
  const workerEntry = path.join(__dirname, 'worker', 'conflict-worker.js')
    .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);

  // Fail loudly instead of leaving requests waiting on a process that never starts.
  if (!require('fs').existsSync(workerEntry)) {
    throw new Error(`Worker entry not found: ${workerEntry}`);
  }

  const child = utilityProcess.fork(workerEntry, [], {
    stdio: 'inherit',
  });

  child.on('message', (msg) => {
    const entry = workerPending.get(msg.id);
    if (!entry) return;

    if (msg.type === 'progress') {
      if (entry.sender && !entry.sender.isDestroyed()) {
        entry.sender.send('worker-progress', {
          phase: msg.phase,
          done: msg.done,
          total: msg.total,
        });
      }
      return;
    }

    workerPending.delete(msg.id);
    if (msg.type === 'result') entry.resolve(msg.data);
    else entry.reject(new Error(msg.message || 'Worker failed'));
  });

  child.on('exit', (code) => {
    if (worker === child) worker = null;
    // Nothing is left to answer these.
    for (const entry of workerPending.values()) {
      entry.reject(new Error(`Worker stopped (exit code ${code})`));
    }
    workerPending.clear();
  });

  worker = child;
  return child;
}

function callWorker(type, payload, sender) {
  const child = ensureWorker();
  const id = ++workerRequestId;
  return new Promise((resolve, reject) => {
    workerPending.set(id, { resolve, reject, sender });
    child.postMessage({ id, type, payload });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    show: false,
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#18181e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Any window.open(url) opens in the user's real browser, never a blank Electron window
  // (the old update "Download" link used window.open and spawned an empty window).
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// IPC Handlers

ipcMain.handle('get-config', () => {
  const cfg = configStore.loadConfig(app.getPath('userData'));
  // The proxy lives in the config file but is needed by the main-process fetchers,
  // so every config read is also a chance to sync it.
  if (cfg && cfg.proxyUrl) network.setProxy(cfg.proxyUrl);
  return cfg;
});

ipcMain.handle('save-config', (_event, config) => {
  configStore.saveConfig(app.getPath('userData'), config);
  if (config && typeof config.proxyUrl === 'string') network.setProxy(config.proxyUrl);
});

// Settings dialog "Test" button: opens a CONNECT tunnel to the update endpoint.
// The configured proxy is restored afterwards, so testing a bad address cannot
// break update checks that were working.
ipcMain.handle('test-proxy', async (_event, proxyUrl) => {
  const previous = network.getProxy();
  network.setProxy(proxyUrl);
  try {
    return await network.testProxy();
  } finally {
    network.setProxy(previous);
  }
});

ipcMain.handle('pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('detect-steam', () => {
  return steamDetect.detectKenshiPaths();
});

ipcMain.handle('discover-mods', (_event, config) => {
  return modDiscovery.discoverMods(config.gamePath, config.steamModsPath);
});

ipcMain.handle('save-load-order', (_event, data) => {
  return loadOrder.saveLoadOrder(data.gamePath, data.activeModFilenames);
});

// Mod Packs — stored alongside the app for portability
const packsBasePath = app.isPackaged
  ? path.dirname(app.getPath('exe'))
  : __dirname;

ipcMain.handle('get-packs', () => {
  return configStore.loadPacks(packsBasePath);
});

ipcMain.handle('save-pack', (_event, pack) => {
  configStore.savePack(packsBasePath, pack);
});

ipcMain.handle('delete-pack', (_event, packName) => {
  configStore.deletePack(packsBasePath, packName);
});

// Steam API
ipcMain.handle('fetch-workshop-details', (_event, workshopIds) => {
  return steamApi.fetchWorkshopDetails(workshopIds);
});

// Mod database
ipcMain.handle('load-mod-database', () => {
  const fs = require('fs');
  // Look for database in app directory (portable)
  const basePath = app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname;
  const dbPath = path.join(basePath, 'mod-database.json');
  if (!fs.existsSync(dbPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch {
    return null;
  }
});

ipcMain.handle('save-mod-database', (_event, data) => {
  const fs = require('fs');
  const basePath = app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname;
  const dbPath = path.join(basePath, 'mod-database.json');
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
  return dbPath;
});

// Open file dialog
ipcMain.handle('open-file-dialog', async (_event, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    filters: filters || [{ name: 'Text Files', extensions: ['txt'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const fs = require('fs');
  return { path: result.filePaths[0], content: fs.readFileSync(result.filePaths[0], 'utf8') };
});

// Save file dialog
ipcMain.handle('save-file-dialog', async (_event, defaultName) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: [{ name: 'Text Files', extensions: ['txt'] }],
  });
  if (result.canceled) return null;
  return result.filePath;
});

ipcMain.handle('write-file', (_event, filePath, content) => {
  const fs = require('fs');
  fs.writeFileSync(filePath, content, 'utf8');
});

// Launch game
ipcMain.handle('launch-game', (_event, gamePath) => {
  const fs = require('fs');
  const { spawn } = require('child_process');

  // Find Kenshi executable
  const candidates = ['kenshi_x64.exe', 'kenshi_GOG_x64.exe', 'kenshi.exe'];
  let exePath = null;
  for (const name of candidates) {
    const p = path.join(gamePath, name);
    if (fs.existsSync(p)) { exePath = p; break; }
  }
  if (!exePath) {
    return { success: false, error: 'Could not find Kenshi executable in ' + gamePath };
  }

  if (process.platform === 'linux') {
    // On Linux, launch via Steam (Proton) or directly with Wine
    const steamRunUrl = `steam://rungameid/233860`;
    const { exec } = require('child_process');
    // Try Steam first, fall back to xdg-open
    exec(`xdg-open "${steamRunUrl}"`, { timeout: 5000 }, (err) => {
      if (err) {
        // Fallback: try running the exe directly (may work under Wine/Proton)
        spawn('wine', [exePath], { detached: true, cwd: gamePath, stdio: 'ignore' }).unref();
      }
    });
  } else {
    spawn(exePath, [], { detached: true, cwd: gamePath, stdio: 'ignore' }).unref();
  }
  return { success: true };
});

// Launch FCS
ipcMain.handle('launch-fcs', (_event, gamePath) => {
  const fs = require('fs');
  const { spawn } = require('child_process');

  // FCS executable name differs by store: Steam = "forgotten construction set.exe", GOG = "FCS_gog.exe"
  const fcsCandidates = ['forgotten construction set.exe', 'FCS_gog.exe'];
  let fcsPath = null;
  for (const name of fcsCandidates) {
    const candidate = path.join(gamePath, name);
    if (fs.existsSync(candidate)) { fcsPath = candidate; break; }
  }
  if (!fcsPath) {
    return { success: false, error: 'Could not find the FCS executable (forgotten construction set.exe or FCS_gog.exe) in ' + gamePath };
  }

  if (process.platform === 'linux') {
    const { exec } = require('child_process');
    // Try Steam launch first (FCS app ID 285220), fall back to Wine
    exec(`xdg-open "steam://rungameid/285220"`, { timeout: 5000 }, (err) => {
      if (err) {
        spawn('wine', [fcsPath], { detached: true, cwd: gamePath, stdio: 'ignore' }).unref();
      }
    });
  } else {
    spawn(fcsPath, [], { detached: true, cwd: gamePath, stdio: 'ignore' }).unref();
  }
  return { success: true };
});

// Open the game's local Mods folder in the file explorer
ipcMain.handle('open-mods-folder', async (_event, gamePath) => {
  const fs = require('fs');
  // Kenshi's folder is "mods" (lowercase); resolve case-insensitively so it works on Linux too
  let modsDir = path.join(gamePath, 'Mods');
  if (!fs.existsSync(modsDir)) {
    try {
      const match = fs.readdirSync(gamePath, { withFileTypes: true })
        .find((e) => e.isDirectory() && e.name.toLowerCase() === 'mods');
      if (match) modsDir = path.join(gamePath, match.name);
    } catch { /* gamePath missing or unreadable */ }
  }
  if (!fs.existsSync(modsDir)) {
    return { success: false, error: 'Mods folder not found in ' + gamePath };
  }
  const err = await shell.openPath(modsDir);
  if (err) return { success: false, error: err };
  return { success: true };
});

// Conflict detection — runs in the worker so the window stays responsive
ipcMain.handle('generate-conflicts', (event, activeMods, gamePath) => {
  return callWorker('detect-conflicts', { activeMods, gamePath }, event.sender);
});

// Drop cached conflict results (the renderer calls this after re-discovering mods)
ipcMain.handle('invalidate-conflict-cache', () => {
  if (!worker) return Promise.resolve({ cleared: true }); // nothing cached yet
  return callWorker('invalidate-conflict-cache', {}).catch(() => ({ cleared: false }));
});

// Object-level diff of a mod's edited sector against the base game (lazy — on sector click)
ipcMain.handle('diff-sector', (event, zonePath, gamePath, zx, zy) => {
  return callWorker('diff-sector', { zonePath, gamePath, zx, zy }, event.sender).catch(() => null);
});

// Object-level overlap between the mods that contest the same sector (lazy — on conflict-zone click)
ipcMain.handle('diff-sector-conflict', (event, zonePathsByMod, gamePath, zx, zy) => {
  return callWorker('diff-sector-conflict', { zonePathsByMod, gamePath, zx, zy }, event.sender).catch(() => null);
});

// Updater
ipcMain.handle('check-for-update', () => {
  return updater.checkForUpdate();
});

ipcMain.handle('download-update', async (event, downloadUrl) => {
  let lastProgressAt = 0;
  const appPath = path.dirname(app.getPath('exe'));
  const exeName = path.basename(app.getPath('exe'));
  const result = await updater.downloadAndApplyUpdate(downloadUrl, appPath, exeName, (progress) => {
    // Chunks arrive ~64KB apart; forwarding every one would flood the IPC channel.
    const now = Date.now();
    if (now - lastProgressAt < 120) return;
    lastProgressAt = now;
    if (!event.sender.isDestroyed()) event.sender.send('update-progress', progress);
  });
  if (result.success && result.willRestart) {
    // A detached helper waits for this process to exit, copies the staged files over
    // the locked .exe, then relaunches — so quit instead of app.relaunch() here.
    setTimeout(() => app.quit(), 400);
  }
  return result;
});

ipcMain.handle('open-external', (_event, url) => {
  shell.openExternal(url);
});

ipcMain.handle('show-in-folder', (_event, filePath) => {
  shell.showItemInFolder(filePath);
});

// Relaunch the app with admin privileges
ipcMain.handle('relaunch-as-admin', () => {
  const { spawn } = require('child_process');
  const exePath = app.isPackaged ? app.getPath('exe') : process.argv[0];
  const psArgs = [
    '-Command',
    `Start-Process -FilePath "${exePath}" -Verb RunAs`
  ];
  const child = spawn('powershell.exe', psArgs, { detached: true, stdio: 'ignore' });
  child.unref();
  child.on('error', () => {}); // ignore spawn errors
  // Give PowerShell a moment to launch the UAC prompt before quitting
  setTimeout(() => app.quit(), 500);
});

// Symlink management for Steam mods → game Mods folder
// Uses mod filename (without .mod extension) as the link folder name,
// matching how the old Kenshi Mod Manager worked and how FCS expects it.

function getModLinkName(modFilename) {
  // "TameBeasties.mod" → "TameBeasties"
  return path.parse(modFilename).name;
}

ipcMain.handle('check-mod-links', (_event, { gamePath, steamMods }) => {
  const fs = require('fs');
  const linkedMods = [];
  for (const mod of steamMods) {
    const linkPath = path.join(gamePath, 'Mods', getModLinkName(mod.filename));
    try {
      if (fs.lstatSync(linkPath).isSymbolicLink()) {
        linkedMods.push(mod.filename);
      }
    } catch {
      // Path doesn't exist — not linked
    }
  }
  return { linkedMods };
});

ipcMain.handle('create-mod-links', (_event, { gamePath, mods }) => {
  const fs = require('fs');
  const modsDir = path.join(gamePath, 'Mods');
  if (!fs.existsSync(modsDir)) fs.mkdirSync(modsDir, { recursive: true });

  const created = [];
  const skipped = [];
  const errors = [];

  for (const mod of mods) {
    const workshopDir = path.dirname(mod.filePath);
    const linkName = getModLinkName(mod.filename);
    const linkPath = path.join(modsDir, linkName);
    try {
      if (fs.existsSync(linkPath)) {
        skipped.push(mod.filename);
        continue;
      }
      // Use 'dir' symlinks (same as old Kenshi Mod Manager) — works with FCS.
      // On Windows this requires admin privileges.
      // On Linux, regular symlinks work without special privileges.
      fs.symlinkSync(workshopDir, linkPath, 'dir');
      created.push(mod.filename);
    } catch (err) {
      if (err.code === 'EPERM' && process.platform === 'win32') {
        return { created, skipped, errors, needsAdmin: true };
      }
      errors.push({ filename: mod.filename, error: err.message });
    }
  }
  return { created, skipped, errors, needsAdmin: false };
});

ipcMain.handle('remove-mod-links', (_event, { gamePath, mods }) => {
  const fs = require('fs');
  const modsDir = path.join(gamePath, 'Mods');
  const removed = [];
  const skipped = [];
  const errors = [];

  for (const mod of mods) {
    const linkName = getModLinkName(mod.filename);
    const linkPath = path.join(modsDir, linkName);
    try {
      const stat = fs.lstatSync(linkPath);
      if (!stat.isSymbolicLink()) {
        skipped.push(mod.filename);
        continue;
      }
      if (process.platform === 'win32') {
        fs.rmSync(linkPath);
      } else {
        fs.unlinkSync(linkPath);
      }
      removed.push(mod.filename);
    } catch (err) {
      if (err.code === 'ENOENT') {
        skipped.push(mod.filename);
      } else {
        errors.push({ filename: mod.filename, error: err.message });
      }
    }
  }
  return { removed, skipped, errors };
});

// Renaming the product moves Electron's userData folder, which is where the config
// lives (categories, mod assignments, notes, packs). Copy it once so anyone
// upgrading from the original BEEP keeps their setup instead of an empty list.
const LEGACY_PRODUCT_NAME = 'BEEP Kenshi Mod Manager';
const PRODUCT_NAME = 'BEEP Kenshi Mod Manager Plus';

function migrateLegacyUserData() {
  try {
    const appDataRoot = app.getPath('appData'); // %APPDATA% on Windows
    const legacyDir = path.join(appDataRoot, LEGACY_PRODUCT_NAME);
    const currentDir = path.join(appDataRoot, PRODUCT_NAME);

    if (!fs.existsSync(path.join(legacyDir, 'config.json'))) return;
    if (fs.existsSync(path.join(currentDir, 'config.json'))) return;

    fs.mkdirSync(currentDir, { recursive: true });
    fs.cpSync(legacyDir, currentDir, { recursive: true, force: false });
    console.log('[BEEP Plus] migrated settings from', legacyDir);
  } catch (err) {
    console.warn('[BEEP Plus] settings migration skipped:', err.message);
  }
}

app.whenReady().then(() => {
  migrateLegacyUserData();
  createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  if (worker) {
    worker.kill();
    worker = null;
  }
});
