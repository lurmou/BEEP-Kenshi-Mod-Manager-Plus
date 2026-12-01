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
  const workerProgressListeners = new Set();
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
    // Scan progress is streamed through a Channel (ordered, high-throughput);
    // the listeners registered through onWorkerProgress receive those messages.
    generateConflicts: (activeMods, gamePath) => {
      const channel = new window.__TAURI__.core.Channel();
      channel.onmessage = (payload) => {
        for (const listener of workerProgressListeners) {
          try {
            listener(payload);
          } catch { /* a renderer listener failed; keep the scan going */ }
        }
      };
      return invoke('generate_conflicts', { activeMods, gamePath, onProgress: channel });
    },
    cancelConflicts: () => invoke('cancel_conflicts'),
    invalidateConflictCache: () => invoke('invalidate_conflict_cache'),
    diffSector: (zonePath, gamePath, zx, zy) => invoke('diff_sector', { zonePath, gamePath, zx, zy }),
    diffSectorConflict: (zonePathsByMod, gamePath, zx, zy) => invoke('diff_sector_conflict', { zonePathsByMod, gamePath, zx, zy }),
    onWorkerProgress: (callback) => {
      workerProgressListeners.add(callback);
      return () => { workerProgressListeners.delete(callback); };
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
  // the end of <body>, before app.js).
  //
  // Guide and Workshop are hosted in one native child webview positioned over
  // the panel (multiwebview API). Mod page and any failure fall back to opening
  // the URL in the system browser.
  (function installWebviewFallback() {
    const views = Array.from(document.querySelectorAll('webview'));
    if (views.length === 0) return;

    const EMBEDDED = new Set(['guide-view', 'workshop-view']);
    const chinese = (navigator.language || '').toLowerCase().startsWith('zh');
    const hint = chinese
      ? '此页面在应用内浏览器中打开。若未显示，点击此处改用系统浏览器。'
      : 'This page opens in the in-app browser. Click here to open it in your system browser instead.';

    let uiScale = 1;
    let activeId = null;
    let activeUrl = '';
    let loadedUrl = '';
    let embeddedVisible = false;
    let embeddedBroken = false;
    let dragging = false;
    let lastBounds = '';
    let pendingFrame = 0;

    const overlaysOpen = () =>
      !!document.querySelector('.modal-overlay:not(.hidden), .context-menu:not(.hidden)');

    const rectOf = (element) => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return null;
      return {
        x: rect.left * uiScale,
        y: rect.top * uiScale,
        width: rect.width * uiScale,
        height: rect.height * uiScale,
      };
    };

    const hideEmbedded = () => {
      if (!embeddedVisible) return;
      embeddedVisible = false;
      invoke('hide_embedded_panel').catch(() => {});
    };

    const keyOf = (rect) => `${rect.x},${rect.y},${rect.width},${rect.height}`;

    const placeEmbedded = (rect) => {
      const key = keyOf(rect);
      if (key !== lastBounds) {
        lastBounds = key;
        invoke('set_embedded_bounds', rect).catch(() => {});
      }
      if (!embeddedVisible) {
        embeddedVisible = true;
        invoke('show_embedded_panel').catch(() => {});
      }
    };

    const syncEmbedded = () => {
      if (!activeId || embeddedBroken) return;
      const element = document.getElementById(activeId);
      if (!element || element.classList.contains('hidden')) return;
      // The native child webview always paints above the page, so it must not
      // cover modals, context menus or an in-progress drag.
      if (dragging || overlaysOpen()) {
        hideEmbedded();
        return;
      }
      const rect = rectOf(element);
      if (!rect) {
        hideEmbedded();
        return;
      }
      if (loadedUrl !== activeUrl) {
        const url = activeUrl;
        loadedUrl = url;
        invoke('open_embedded_panel', { url, ...rect }).then(
          () => {
            embeddedVisible = true;
            lastBounds = keyOf(rect);
          },
          () => {
            // Feature unavailable (or creation failed): fall back to the
            // system browser and do not retry on every tab switch.
            embeddedBroken = true;
            activeId = null;
            loadedUrl = '';
            openInBrowser(url);
          },
        );
        return;
      }
      placeEmbedded(rect);
    };

    const scheduleSync = () => {
      if (pendingFrame) return;
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = 0;
        syncEmbedded();
      });
    };

    const openInBrowser = (url) => {
      if (!url || url === 'about:blank') return;
      window.api.openExternal(url).catch(() => {});
    };

    const activate = (id, url) => {
      if (!url || url === 'about:blank') return;
      activeId = id;
      activeUrl = url;
      if (embeddedBroken) {
        openInBrowser(url);
        return;
      }
      syncEmbedded();
    };

    const deactivate = (id) => {
      if (activeId !== id) return;
      activeId = null;
      hideEmbedded();
    };

    window.addEventListener('resize', scheduleSync);
    window.addEventListener('scroll', scheduleSync, true);
    document.addEventListener('dragstart', () => { dragging = true; hideEmbedded(); }, true);
    document.addEventListener('dragend', () => { dragging = false; scheduleSync(); }, true);
    document.addEventListener('drop', () => { dragging = false; scheduleSync(); }, true);

    // Modals and context menus are HTML; the native child webview would cover
    // them, so hide it while any of them is open.
    new MutationObserver(scheduleSync).observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style'],
      childList: true,
      subtree: true,
    });

    // Panel resize (drag handle) does not fire window resize.
    const resizeObserver = new ResizeObserver(scheduleSync);

    for (const view of views) {
      const placeholder = document.createElement('div');
      placeholder.id = view.id;
      placeholder.className = view.className;
      let url = view.getAttribute('src') || '';
      let lastOpened = '';

      const note = document.createElement('div');
      note.textContent = hint;
      note.style.cssText = 'padding:20px 24px;color:#9a9aa5;font-size:13px;line-height:1.7;cursor:pointer;';
      note.addEventListener('click', () => {
        if (EMBEDDED.has(placeholder.id) && !embeddedBroken) activate(placeholder.id, url);
        else openInBrowser(url);
      });
      placeholder.appendChild(note);

      Object.defineProperty(placeholder, 'src', {
        configurable: true,
        get: () => url,
        set: (value) => {
          // Do not navigate here: app.js also updates the URL while the tab is
          // already visible. Activation happens on the hidden -> visible change.
          url = String(value || '');
        },
      });

      new MutationObserver(() => {
        if (placeholder.classList.contains('hidden')) {
          deactivate(placeholder.id);
          return;
        }
        if (EMBEDDED.has(placeholder.id)) {
          activate(placeholder.id, url);
        } else if (url && url !== lastOpened) {
          lastOpened = url;
          openInBrowser(url);
        }
      }).observe(placeholder, { attributes: true, attributeFilter: ['class'] });

      resizeObserver.observe(placeholder);
      view.replaceWith(placeholder);
    }

    // The embedded panel must follow the UI scale applied to the page.
    const baseSetZoom = window.api.setZoomFactor;
    window.api.setZoomFactor = (factor) => {
      const scale = Number(factor);
      if (Number.isFinite(scale) && scale > 0) uiScale = scale;
      const result = baseSetZoom(factor);
      scheduleSync();
      return result;
    };
  })();
})();