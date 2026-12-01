// Bridge between the existing renderer code and Tauri commands.
//
// The Electron build exposes window.api via preload.js. Under Tauri there is no
// preload, so this file defines the same shape and forwards each call to
// invoke(). app.js stays untouched — it only ever talks to window.api.
//
// Commands are added incrementally as the Rust backend migrates. Until a command
// exists, the stub rejects with a clear message instead of failing silently.

(function () {
  const isTauri = typeof window.__TAURI_INTERNALS__ !== 'undefined';
  if (!isTauri) return; // Electron build keeps its own preload API.

  const invoke = window.__TAURI_INTERNALS__.invoke;
  const pending = new Map();
  let nextId = 1;

  function unimplemented(name) {
    return () => Promise.reject(new Error(`[Tauri] ${name} is not migrated yet`));
  }

  // Event subscription shim: Tauri's plugin-event API is loaded lazily, so we
  // keep a local emitter that Rust commands can push into via emit().
  function subscribable(name) {
    const key = `api:${name}`;
    return (callback) => {
      if (!pending.has(key)) pending.set(key, new Set());
      pending.get(key).add(callback);
      return () => pending.get(key)?.delete(callback);
    };
  }

  window.api = {
    platform: navigator.userAgent.includes('Windows') ? 'win32' : 'linux',

    // --- migrated -----------------------------------------------------------
    getConfig: () => invoke('get_config'),
    saveConfig: (config) => invoke('save_config', { config }),
    discoverMods: (config) => invoke('discover_mods', { config }),
    saveLoadOrder: (data) => invoke('save_load_order', {
      gamePath: data.gamePath,
      activeModFilenames: data.activeModFilenames,
    }),
    getPacks: () => invoke('get_packs'),
    savePack: (pack) => invoke('save_pack', { pack }),
    deletePack: (packName) => invoke('delete_pack', { packName }),
    loadModDatabase: () => invoke('load_mod_database'),
    saveModDatabase: (data) => invoke('save_mod_database', { data }),
    pickFolder: () => invoke('pick_folder'),
    openFileDialog: (filters) => invoke('open_file_dialog', { filters }),
    saveFileDialog: (defaultName) => invoke('save_file_dialog', { defaultName }),
    writeFile: (path, content) => invoke('write_file', { filePath: path, content }),
    allowAssetFile: (path) => invoke('allow_asset_file', { path }),
    launchGame: (gamePath) => invoke('launch_game', { gamePath }),
    launchFcs: (gamePath) => invoke('launch_fcs', { gamePath }),
    relaunchAsAdmin: () => invoke('relaunch_as_admin'),
    openModsFolder: (gamePath) => invoke('open_mods_folder', { gamePath }),
    openExternal: (url) => invoke('open_external', { url }),
    showInFolder: (filePath) => invoke('show_in_folder', { filePath }),
    checkModLinks: (data) => invoke('check_mod_links', {
      gamePath: data.gamePath, steamMods: data.steamMods,
    }),
    createModLinks: (data) => invoke('create_mod_links', {
      gamePath: data.gamePath, mods: data.mods,
    }),
    removeModLinks: (data) => invoke('remove_mod_links', {
      gamePath: data.gamePath, mods: data.mods,
    }),

    detectSteam: () => invoke('detect_steam'),
    fetchWorkshopDetails: (workshopIds) => invoke('fetch_workshop_details', { workshopIds }),
    checkForUpdate: () => invoke('check_for_update'),
    downloadUpdate: (downloadUrl) => invoke('download_update', { downloadUrl }),
    testProxy: (proxy) => invoke('test_proxy', { proxy }),
    setZoomFactor: (factor) => {
      const win = window.__TAURI__?.window?.getCurrentWindow?.();
      return win?.setZoom ? win.setZoom(factor) : undefined;
    },
    // Tauri exposes setZoom but no getZoom, so the current factor is not
    // readable back; the renderer only ever sets it from config.
    getZoomFactor: () => 1,

    // --- progress subscriptions ----------------------------------------------
    generateConflicts: (activeMods, gamePath) => invoke('generate_conflicts', { activeMods, gamePath }),
    invalidateConflictCache: () => invoke('invalidate_conflict_cache'),
    diffSector: (zonePath, gamePath, zx, zy) => invoke('diff_sector', { zonePath, gamePath, zx, zy }),
    diffSectorConflict: (zonePathsByMod, gamePath, zx, zy) => invoke('diff_sector_conflict', { zonePathsByMod, gamePath, zx, zy }),
    onWorkerProgress: (callback) => {
      // Rust emits app events named "worker-progress" ({ phase, done, total }).
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('worker-progress', (event) => {
          callback(event.payload);
        });
        if (unlisten && typeof unlisten.then === 'function') {
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('workerProgress')(callback);
    },
    onUpdateProgress: (callback) => {
      // Rust emits app events named "update-progress"; bridge them here.
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('update-progress', (event) => {
          callback(event.payload);
        });
        if (unlisten && typeof unlisten.then === 'function') {
          // listen returns a promise in the global API.
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('updateProgress')(callback);
    },
  };

  // Expose the emitter so Rust-side events can be forwarded in a later stage.
  window.__beepEmit = (name, payload) => {
    pending.get(`api:${name}`)?.forEach((cb) => cb(payload));
  };

  // Tauri has no <webview> element. app.js caches element references while the
  // page parses, so swap each webview for a placeholder NOW (this script runs at
  // the end of <body>, before app.js). The placeholder keeps the same id/classes
  // and a `src` property, and opens the page in the system browser when its tab
  // is shown; otherwise the Guide / Workshop / Mod page tabs stay blank.
  (function installWebviewFallback() {
    const views = document.querySelectorAll('webview');
    if (views.length === 0) return;
    const chinese = (navigator.language || '').toLowerCase().startsWith('zh');
    const hint = chinese
      ? '此页面在系统浏览器中打开。若未打开，点击此处。'
      : 'This page opens in your system browser. Click here if it did not.';

    for (const view of views) {
      const placeholder = document.createElement('div');
      placeholder.id = view.id;
      placeholder.className = view.className;
      let url = view.getAttribute('src') || '';
      let lastOpened = '';

      const note = document.createElement('div');
      note.textContent = hint;
      note.style.cssText = 'padding:20px 24px;color:#9a9aa5;font-size:13px;line-height:1.7;cursor:pointer;';
      note.addEventListener('click', () => openUrl(true));
      placeholder.appendChild(note);

      function openUrl(force) {
        if (!url || url === 'about:blank') return;
        if (!force && url === lastOpened) return;
        lastOpened = url;
        invoke('open_external', { url }).catch(() => {});
      }

      function openIfVisible() {
        if (!placeholder.classList.contains('hidden')) openUrl(false);
      }

      Object.defineProperty(placeholder, 'src', {
        configurable: true,
        get: () => url,
        set: (value) => {
          // Do not open here: app.js also updates the URL while the tab is
          // already visible (selecting another mod), which would spam browser
          // windows. Opening happens on the tab's hidden -> visible transition.
          url = String(value || '');
        },
      });

      // switchTab only toggles the `hidden` class.
      new MutationObserver(openIfVisible).observe(placeholder, {
        attributes: true,
        attributeFilter: ['class'],
      });

      view.replaceWith(placeholder);
    }
  })();
})();