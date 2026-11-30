const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  getConfig: () => ipcRenderer.invoke('get-config'),
  detectSteam: () => ipcRenderer.invoke('detect-steam'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  discoverMods: (config) => ipcRenderer.invoke('discover-mods', config),
  saveLoadOrder: (data) => ipcRenderer.invoke('save-load-order', data),
  getPacks: () => ipcRenderer.invoke('get-packs'),
  savePack: (pack) => ipcRenderer.invoke('save-pack', pack),
  deletePack: (name) => ipcRenderer.invoke('delete-pack', name),
  fetchWorkshopDetails: (ids) => ipcRenderer.invoke('fetch-workshop-details', ids),
  loadModDatabase: () => ipcRenderer.invoke('load-mod-database'),
  saveModDatabase: (data) => ipcRenderer.invoke('save-mod-database', data),
  openFileDialog: (filters) => ipcRenderer.invoke('open-file-dialog', filters),
  saveFileDialog: (name) => ipcRenderer.invoke('save-file-dialog', name),
  writeFile: (path, content) => ipcRenderer.invoke('write-file', path, content),
  generateConflicts: (activeMods, gamePath) => ipcRenderer.invoke('generate-conflicts', activeMods, gamePath),
  invalidateConflictCache: () => ipcRenderer.invoke('invalidate-conflict-cache'),
  // Subscribe to progress from the worker process. Returns an unsubscribe function.
  onWorkerProgress: (callback) => {
    const listener = (_event, msg) => callback(msg);
    ipcRenderer.on('worker-progress', listener);
    return () => ipcRenderer.removeListener('worker-progress', listener);
  },
  diffSector: (zonePath, gamePath, zx, zy) => ipcRenderer.invoke('diff-sector', zonePath, gamePath, zx, zy),
  diffSectorConflict: (zonePathsByMod, gamePath, zx, zy) => ipcRenderer.invoke('diff-sector-conflict', zonePathsByMod, gamePath, zx, zy),
  checkForUpdate: () => ipcRenderer.invoke('check-for-update'),
  downloadUpdate: (url) => ipcRenderer.invoke('download-update', url),
  launchGame: (gamePath) => ipcRenderer.invoke('launch-game', gamePath),
  launchFcs: (gamePath) => ipcRenderer.invoke('launch-fcs', gamePath),
  openModsFolder: (gamePath) => ipcRenderer.invoke('open-mods-folder', gamePath),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  showInFolder: (filePath) => ipcRenderer.invoke('show-in-folder', filePath),
  checkModLinks: (data) => ipcRenderer.invoke('check-mod-links', data),
  createModLinks: (data) => ipcRenderer.invoke('create-mod-links', data),
  removeModLinks: (data) => ipcRenderer.invoke('remove-mod-links', data),
  relaunchAsAdmin: () => ipcRenderer.invoke('relaunch-as-admin'),
  // Interface scale: Chromium's own zoom, so every size scales together instead of
  // only the text (which would overflow fixed-width rows).
  setZoomFactor: (factor) => webFrame.setZoomFactor(factor),
  getZoomFactor: () => webFrame.getZoomFactor(),
  testProxy: (proxyUrl) => ipcRenderer.invoke('test-proxy', proxyUrl),
  onUpdateProgress: (cb) => {
    const handler = (_event, progress) => cb(progress);
    ipcRenderer.on('update-progress', handler);
    return () => ipcRenderer.removeListener('update-progress', handler);
  },
});
