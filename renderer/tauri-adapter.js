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
  let uiScale = 1;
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
    validateGamePath: (gamePath) => invoke('validate_game_path', { gamePath }),
    setUnsavedChanges: (dirty) => invoke('set_unsaved_changes', { dirty: Boolean(dirty) }),
    confirmClose: () => invoke('confirm_close'),
    onCloseRequested: (callback) => {
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('app-close-requested', () => {
          callback();
        });
        if (unlisten && typeof unlisten.then === 'function') {
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('closeRequested')(callback);
    },
    discoverMods: (config) => invoke('discover_mods', { config }),
    saveLoadOrder: (data) => invoke('save_load_order', {
      gamePath: data.gamePath,
      activeModFilenames: data.activeModFilenames,
    }),
    listLoadOrderBackups: (gamePath) => invoke('list_load_order_backups', { gamePath }),
    restoreLoadOrderBackup: (data) => invoke('restore_load_order_backup', {
      gamePath: data.gamePath, name: data.name,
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
    onAdminRelaunchFailed: (callback) => {
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('admin-relaunch-failed', () => {
          callback();
        });
        if (unlisten && typeof unlisten.then === 'function') {
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('adminRelaunchFailed')(callback);
    },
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
    setDuplicatePrimary: (data) => invoke('set_duplicate_primary', {
      gamePath: data.gamePath, filename: data.filename, filePath: data.filePath,
    }),

    detectSteam: () => invoke('detect_steam'),
    checkSteamUgcReady: (gamePath) => invoke('check_steam_ugc_ready', { gamePath }),
    subscribeWorkshopItems: (gamePath, workshopIds) => invoke('subscribe_workshop_items', { gamePath, workshopIds }),
    unsubscribeWorkshopItems: (gamePath, workshopIds) => invoke('unsubscribe_workshop_items', { gamePath, workshopIds }),
    fetchWorkshopDetails: (workshopIds) => invoke('fetch_workshop_details', { workshopIds }),
    fetchSteamCollection: (input) => invoke('fetch_steam_collection', { input }),
    findMissingDependencies: (requests) => invoke('find_missing_dependencies', { requests }),
    submitFeedback: (payload) => invoke('submit_feedback', { payload }),
    getFeedbackStatus: (id) => invoke('get_feedback_status', { id }),
    discoverTranslateProviders: () => invoke('discover_translate_providers'),
    ensureTranslateProvider: (providerId) => invoke('ensure_translate_provider', { providerId }),
    openTranslateProviderUi: (providerId, route) => invoke('open_translate_provider_ui', { providerId, route }),
    ecoTranslatePreview: (providerId, gamePath, mods, targetLang) => invoke('eco_translate_preview', { providerId, gamePath, mods, targetLang }),
    ecoTranslateSync: (providerId, gamePath, mods, options) => invoke('eco_translate_sync', {
      providerId,
      gamePath,
      mods,
      useMt: options?.useMt,
      excludeMods: options?.excludeMods,
      targetLang: options?.targetLang,
    }),
    ecoTranslateCancel: (providerId, jobId) => invoke('eco_translate_cancel', { providerId, jobId }),
    checkUnilangUpdate: () => invoke('check_unilang_update'),
    installUnilangExtension: () => invoke('install_unilang_extension'),
    importLocalUnilangExe: () => invoke('import_local_unilang_exe'),
    onUnilangInstallProgress: (callback) => {
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('unilang-install-progress', (event) => {
          callback(event.payload);
        });
        if (unlisten && typeof unlisten.then === 'function') {
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('unilangInstallProgress')(callback);
    },
    onTranslateProgress: (callback) => {
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('translate-progress', (event) => {
          callback(event.payload);
        });
        if (unlisten && typeof unlisten.then === 'function') {
          return () => { unlisten.then((fn) => fn()); };
        }
        return unlisten;
      }
      return subscribable('translateProgress')(callback);
    },
    getAppVersion: () => invoke('get_app_version'),
    createDesktopShortcut: () => invoke('create_desktop_shortcut'),
    checkForUpdate: () => invoke('check_for_update'),
    downloadUpdate: (downloadUrl) => invoke('download_update', { downloadUrl }),
    triggerSteamWorkshopUpdate: () => invoke('trigger_steam_workshop_update'),
    testProxy: (proxy) => invoke('test_proxy', { proxy }),
    setZoomFactor: (factor) => {
      // Zoom belongs to the webview API; getCurrentWindow() has no setZoom().
      const view = window.__TAURI__?.webview?.getCurrentWebview?.();
      return view?.setZoom ? view.setZoom(factor) : undefined;
    },
    // The UI scale we last applied (Tauri exposes no getter).
    getZoomFactor: () => uiScale,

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
    diagnoseCrashes: (gamePath, mods) => invoke('diagnose_crashes', { gamePath, mods }),
    scanDanglingReferences: (gamePath, activeMods) => invoke('scan_dangling_references', { gamePath, activeMods }),
    generateAutofixPatch: (gamePath, activeMods) => invoke('generate_autofix_patch', { gamePath, activeMods }),
    detectExternalTools: (gamePath, steamPath, customPatcherPath) => invoke('detect_external_tools', {
      gamePath,
      steamPath: steamPath || null,
      customPatcherPath: customPatcherPath || null,
    }),
    runKenshiPatcher: (exePath, action, modFilenames, gamePath, steamPath) => invoke('run_kenshi_patcher', {
      exePath,
      action,
      modFilenames: modFilenames || [],
      gamePath: gamePath || null,
      steamPath: steamPath || null,
    }),
    launchKenshiFixer: (exePath, gamePath, steamPath) => invoke('launch_kenshi_fixer', {
      exePath,
      gamePath: gamePath || null,
      steamPath: steamPath || null,
    }),
    installDotnet9Desktop: () => invoke('install_dotnet9_desktop'),
    onDotnetInstallProgress: (callback) => {
      const globalTauri = window.__TAURI__;
      if (globalTauri?.event?.listen) {
        const unlisten = globalTauri.event.listen('dotnet-install-progress', (event) => {
          callback(event.payload);
        });
        return () => { unlisten.then((fn) => fn()); };
      }
      return () => {};
    },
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

    const EMBEDDED = new Set(['guide-view', 'workshop-view', 'modpage-view']);
    const chinese = (navigator.language || '').toLowerCase().startsWith('zh');
    const hint = chinese
      ? '此页面在应用内浏览器中打开。若未显示，点击此处改用系统浏览器。'
      : 'This page opens in the in-app browser. Click here to open it in your system browser instead.';

    let activeId = null;
    let activeUrl = '';
    let loadedUrl = '';
    let embeddedVisible = false;
    let embeddedBroken = false;
    let brokenAt = 0;
    let openInFlight = null;
    let openFailures = 0;
    let retryTimer = 0;
    let dragging = false;
    let lastBounds = '';
    let pendingFrame = 0;

    const overlaysOpen = () =>
      !!document.querySelector('.modal-overlay:not(.hidden), .context-menu:not(.hidden), .dropdown:not(.hidden), .uncat-warning-popover:not(.hidden), .board-filter-popover:not(.hidden), .panel-resize-handle.dragging');

    const rectOf = (element) => {
      const rect = element.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return null;
      // Whole logical pixels: fractional bounds jitter on every scroll frame
      // and force needless set_bounds calls on the native view.
      return {
        x: Math.round(rect.left * uiScale),
        y: Math.round(rect.top * uiScale),
        width: Math.round(rect.width * uiScale),
        height: Math.round(rect.height * uiScale),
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
        // One create/navigate at a time: the completion handler re-syncs, so a
        // URL that changed meanwhile is never lost, and two concurrent creates
        // cannot race for the same webview label.
        if (openInFlight) return;
        const url = activeUrl;
        let succeeded = false;
        openInFlight = invoke('open_embedded_panel', { url, ...rect }).then(
          () => {
            succeeded = true;
            loadedUrl = url;
            embeddedVisible = true;
            lastBounds = keyOf(rect);
            openFailures = 0;
          },
          (error) => {
            openFailures += 1;
            console.warn('[embedded] open failed', url, error);
            // A transient failure (webview still being created, tab switch in
            // flight) must not disable the embedded browser for the whole
            // session — retry a couple of times, then fall back to the system
            // browser. activate() re-arms the panel after a short cooldown.
            if (openFailures >= 3) {
              embeddedBroken = true;
              brokenAt = Date.now();
              activeId = null;
              loadedUrl = '';
              openInBrowser(url);
              return;
            }
            clearTimeout(retryTimer);
            retryTimer = setTimeout(scheduleSync, 300);
          },
        ).finally(() => {
          openInFlight = null;
          if (succeeded) scheduleSync();
        });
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
        if (Date.now() - brokenAt < 5000) {
          openInBrowser(url);
          return;
        }
        // Retry after the cooldown: the earlier failure may have been a
        // creation race rather than a missing feature.
        embeddedBroken = false;
        openFailures = 0;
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
        if (url && url !== 'about:blank') openInBrowser(url);
      });
      placeholder.appendChild(note);

      Object.defineProperty(placeholder, 'src', {
        configurable: true,
        get: () => url,
        set: (value) => {
          const next = String(value || '');
          if (next === url) return;
          url = next;
          // app.js updates the URL while the tab is already visible (selecting
          // another mod): navigate the embedded panel instead of reloading by
          // tab switch. activate() also re-arms a panel that fell back to the
          // system browser after transient failures.
          if (
            EMBEDDED.has(placeholder.id) &&
            !placeholder.classList.contains('hidden')
          ) {
            if (url && url !== 'about:blank') activate(placeholder.id, url);
            else deactivate(placeholder.id);
          }
        },
      });

      new MutationObserver(() => {
        if (placeholder.classList.contains('hidden')) {
          deactivate(placeholder.id);
          return;
        }
        if (EMBEDDED.has(placeholder.id)) {
          if (url && url !== 'about:blank') activate(placeholder.id, url);
          else deactivate(placeholder.id);
        } else if (url && url !== lastOpened) {
          lastOpened = url;
          openInBrowser(url);
        }
      }).observe(placeholder, { attributes: true, attributeFilter: ['class'] });

      resizeObserver.observe(placeholder);
      view.replaceWith(placeholder);
    }

    // The embedded panel must follow the UI scale applied to the page. Apply
    // the scale only after the webview accepted it, otherwise the child bounds
    // would be enlarged for a zoom that never happened.
    const baseSetZoom = window.api.setZoomFactor;
    window.api.setZoomFactor = (factor) => {
      const result = baseSetZoom(factor);
      const apply = () => {
        const scale = Number(factor);
        if (Number.isFinite(scale) && scale > 0) uiScale = scale;
        scheduleSync();
      };
      if (result && typeof result.then === 'function') result.then(apply, apply);
      else apply();
      return result;
    };
  })();
})();