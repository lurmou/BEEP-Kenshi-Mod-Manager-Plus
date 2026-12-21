// Strongly-typed Tauri 2 IPC bridge for BEEP Kenshi Mod Manager Plus.
// Architecture & helper conventions aligned with Plinth (`Plinth/ui/src/lib/bridge.ts`).
// Under Tauri, installs `window.api` and the native embedded-panel fallback.
// Under Electron or headless E2E mocks, leaves any existing `window.api` untouched.

import type {
  AppConfig,
  BeepBridgeApi,
  CheckModLinksInput,
  FeedbackSubmitPayload,
  FeedbackSubmitResponse,
  FileFilter,
  ModLinksMutationInput,
  RestoreLoadOrderBackupInput,
  SaveLoadOrderInput,
  SetDuplicatePrimaryInput,
  TranslateSyncOptions,
  UnsubscribeFn,
} from './types';
import { installEmbeddedPanelFallback, type TauriInvokeFn } from './embedded-panel';

interface TauriEvent<T = unknown> {
  payload: T;
}

interface TauriChannel<T = unknown> {
  onmessage: ((payload: T) => void) | null;
}

interface TauriGlobal {
  core?: {
    Channel: new <T = unknown>() => TauriChannel<T>;
  };
  event?: {
    listen: <T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void,
    ) => Promise<UnsubscribeFn> | UnsubscribeFn;
  };
  webview?: {
    getCurrentWebview?: () => { setZoom?: (factor: number) => Promise<void> | void } | undefined;
  };
}

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: {
    invoke: TauriInvokeFn;
  };
  __TAURI__?: TauriGlobal;
  __beepEmit?: (name: string, payload?: unknown) => void;
}

function getTauriWindow(): TauriWindow | null {
  return typeof window !== 'undefined' ? (window as unknown as TauriWindow) : null;
}

export function getTauriInvoke(): TauriInvokeFn | null {
  const w = getTauriWindow();
  return w?.__TAURI_INTERNALS__?.invoke ?? null;
}

export function isTauriRuntime(): boolean {
  return getTauriInvoke() !== null;
}

export function getBridgeApi(): BeepBridgeApi | null {
  const w = getTauriWindow();
  return w?.api ?? null;
}

let bridgeInstalled = false;

export function installTauriBridge(): BeepBridgeApi | null {
  const w = getTauriWindow();
  const invoke = getTauriInvoke();
  if (!w || !invoke) return w?.api ?? null;
  if (bridgeInstalled && w.api) return w.api;
  bridgeInstalled = true;

  const win: TauriWindow = w;
  const pending = new Map<string, Set<(payload?: unknown) => void>>();
  const workerProgressListeners = new Set<(payload: unknown) => void>();
  let uiScale = 1;

  function subscribable(name: string): (callback: (payload?: unknown) => void) => UnsubscribeFn {
    const key = `api:${name}`;
    return (callback) => {
      let set = pending.get(key);
      if (!set) {
        set = new Set();
        pending.set(key, set);
      }
      set.add(callback);
      return () => {
        pending.get(key)?.delete(callback);
      };
    };
  }

  function listenTauriEvent(
    eventName: string,
    fallbackKey: string | null,
    callback: (payload: unknown) => void,
  ): UnsubscribeFn {
    const globalTauri = win.__TAURI__;
    if (globalTauri?.event?.listen) {
      const unlisten = globalTauri.event.listen(eventName, (event) => {
        callback(event.payload);
      });
      if (unlisten && typeof (unlisten as Promise<UnsubscribeFn>).then === 'function') {
        return () => {
          (unlisten as Promise<UnsubscribeFn>).then((fn) => fn());
        };
      }
      return unlisten as UnsubscribeFn;
    }
    return fallbackKey ? subscribable(fallbackKey)(callback) : () => {};
  }

  const api: BeepBridgeApi = {
    platform: navigator.userAgent.includes('Windows') ? 'win32' : 'linux',

    getConfig: () => invoke<AppConfig>('get_config'),
    saveConfig: (config: AppConfig) => invoke('save_config', { config }),
    validateGamePath: (gamePath: string) => invoke('validate_game_path', { gamePath }),
    setUnsavedChanges: (dirty: boolean) => invoke('set_unsaved_changes', { dirty: Boolean(dirty) }),
    confirmClose: () => invoke('confirm_close'),
    onCloseRequested: (callback: () => void) =>
      listenTauriEvent('app-close-requested', 'closeRequested', () => callback()),

    discoverMods: (config: AppConfig) => invoke('discover_mods', { config }),
    saveLoadOrder: (data: SaveLoadOrderInput) =>
      invoke('save_load_order', {
        gamePath: data.gamePath,
        activeModFilenames: data.activeModFilenames,
      }),
    listLoadOrderBackups: (gamePath: string) => invoke('list_load_order_backups', { gamePath }),
    restoreLoadOrderBackup: (data: RestoreLoadOrderBackupInput) =>
      invoke('restore_load_order_backup', {
        gamePath: data.gamePath,
        name: data.name,
      }),

    getPacks: () => invoke('get_packs'),
    savePack: (pack: unknown) => invoke('save_pack', { pack }),
    deletePack: (packName: string) => invoke('delete_pack', { packName }),
    loadModDatabase: () => invoke('load_mod_database'),
    saveModDatabase: (data: unknown) => invoke('save_mod_database', { data }),

    pickFolder: () => invoke<string | null>('pick_folder'),
    openFileDialog: (filters?: FileFilter[]) => invoke('open_file_dialog', { filters }),
    saveFileDialog: (defaultName?: string) => invoke<string | null>('save_file_dialog', { defaultName }),
    writeFile: (path: string, content: string) => invoke('write_file', { filePath: path, content }),
    allowAssetFile: (path: string) => invoke('allow_asset_file', { path }),

    launchGame: (gamePath: string) => invoke('launch_game', { gamePath }),
    launchFcs: (gamePath: string) => invoke('launch_fcs', { gamePath }),
    relaunchAsAdmin: () => invoke('relaunch_as_admin'),
    onAdminRelaunchFailed: (callback: () => void) =>
      listenTauriEvent('admin-relaunch-failed', 'adminRelaunchFailed', () => callback()),
    openModsFolder: (gamePath: string) => invoke('open_mods_folder', { gamePath }),
    openExternal: (url: string) => invoke('open_external', { url }),
    showInFolder: (filePath: string) => invoke('show_in_folder', { filePath }),

    checkModLinks: (data: CheckModLinksInput) =>
      invoke('check_mod_links', {
        gamePath: data.gamePath,
        steamMods: data.steamMods,
      }),
    createModLinks: (data: ModLinksMutationInput) =>
      invoke('create_mod_links', {
        gamePath: data.gamePath,
        mods: data.mods,
      }),
    removeModLinks: (data: ModLinksMutationInput) =>
      invoke('remove_mod_links', {
        gamePath: data.gamePath,
        mods: data.mods,
      }),
    setDuplicatePrimary: (data: SetDuplicatePrimaryInput) =>
      invoke('set_duplicate_primary', {
        gamePath: data.gamePath,
        filename: data.filename,
        filePath: data.filePath,
      }),

    detectSteam: () => invoke('detect_steam'),
    checkSteamUgcReady: (gamePath: string) => invoke('check_steam_ugc_ready', { gamePath }),
    subscribeWorkshopItems: (gamePath: string, workshopIds: string[]) =>
      invoke('subscribe_workshop_items', { gamePath, workshopIds }),
    unsubscribeWorkshopItems: (gamePath: string, workshopIds: string[]) =>
      invoke('unsubscribe_workshop_items', { gamePath, workshopIds }),
    fetchWorkshopDetails: (workshopIds: string[]) => invoke('fetch_workshop_details', { workshopIds }),
    fetchSteamCollection: (input: string) => invoke('fetch_steam_collection', { input }),
    findMissingDependencies: (requests: unknown[]) => invoke('find_missing_dependencies', { requests }),

    submitFeedback: (payload: FeedbackSubmitPayload) =>
      invoke<FeedbackSubmitResponse>('submit_feedback', { payload }),
    getFeedbackStatus: (id: string) => invoke<FeedbackSubmitResponse>('get_feedback_status', { id }),

    discoverTranslateProviders: () => invoke('discover_translate_providers'),
    ensureTranslateProvider: (providerId: string) => invoke('ensure_translate_provider', { providerId }),
    openTranslateProviderUi: (providerId: string, route?: string) =>
      invoke('open_translate_provider_ui', { providerId, route }),
    ecoTranslatePreview: (providerId: string, gamePath: string, mods: unknown[], targetLang?: string) =>
      invoke('eco_translate_preview', { providerId, gamePath, mods, targetLang }),
    ecoTranslateSync: (
      providerId: string,
      gamePath: string,
      mods: unknown[],
      options?: TranslateSyncOptions,
    ) =>
      invoke('eco_translate_sync', {
        providerId,
        gamePath,
        mods,
        useMt: options?.useMt,
        excludeMods: options?.excludeMods,
        targetLang: options?.targetLang,
      }),
    ecoTranslateCancel: (providerId: string, jobId: string) =>
      invoke('eco_translate_cancel', { providerId, jobId }),
    checkUnilangUpdate: () => invoke('check_unilang_update'),
    installUnilangExtension: () => invoke('install_unilang_extension'),
    importLocalUnilangExe: () => invoke('import_local_unilang_exe'),
    onUnilangInstallProgress: (callback: (payload: unknown) => void) =>
      listenTauriEvent('unilang-install-progress', 'unilangInstallProgress', callback),
    onTranslateProgress: (callback: (payload: unknown) => void) =>
      listenTauriEvent('translate-progress', 'translateProgress', callback),

    getAppVersion: () => invoke<string>('get_app_version'),
    createDesktopShortcut: () => invoke('create_desktop_shortcut'),
    checkForUpdate: () => invoke('check_for_update'),
    downloadUpdate: (downloadUrl: string) => invoke('download_update', { downloadUrl }),
    triggerSteamWorkshopUpdate: () => invoke('trigger_steam_workshop_update'),
    testProxy: (proxy: string) => invoke('test_proxy', { proxy }),
    setZoomFactor: (factor: number) => {
      const view = w.__TAURI__?.webview?.getCurrentWebview?.();
      return view?.setZoom ? view.setZoom(factor) : undefined;
    },
    getZoomFactor: () => uiScale,

    generateConflicts: (activeMods: unknown[], gamePath: string) => {
      const ChannelCtor = w.__TAURI__?.core?.Channel;
      if (!ChannelCtor) {
        return invoke('generate_conflicts', { activeMods, gamePath });
      }
      const channel = new ChannelCtor();
      channel.onmessage = (payload: unknown) => {
        for (const listener of workerProgressListeners) {
          try {
            listener(payload);
          } catch {
            // Keep scan running if one renderer listener fails
          }
        }
      };
      return invoke('generate_conflicts', { activeMods, gamePath, onProgress: channel });
    },
    cancelConflicts: () => invoke('cancel_conflicts'),
    invalidateConflictCache: () => invoke('invalidate_conflict_cache'),
    diffSector: (zonePath: string, gamePath: string, zx: number, zy: number) =>
      invoke('diff_sector', { zonePath, gamePath, zx, zy }),
    diffSectorConflict: (zonePathsByMod: unknown, gamePath: string, zx: number, zy: number) =>
      invoke('diff_sector_conflict', { zonePathsByMod, gamePath, zx, zy }),
    diagnoseCrashes: (gamePath: string, mods: unknown[]) => invoke('diagnose_crashes', { gamePath, mods }),
    scanDanglingReferences: (gamePath: string, activeMods: unknown[]) =>
      invoke('scan_dangling_references', { gamePath, activeMods }),
    generateAutofixPatch: (gamePath: string, activeMods: unknown[]) =>
      invoke('generate_autofix_patch', { gamePath, activeMods }),

    detectExternalTools: (gamePath: string, steamPath?: string | null, customPatcherPath?: string | null) =>
      invoke('detect_external_tools', {
        gamePath,
        steamPath: steamPath || null,
        customPatcherPath: customPatcherPath || null,
      }),
    runKenshiPatcher: (
      exePath: string,
      action: string,
      modFilenames?: string[],
      gamePath?: string | null,
      steamPath?: string | null,
    ) =>
      invoke('run_kenshi_patcher', {
        exePath,
        action,
        modFilenames: modFilenames || [],
        gamePath: gamePath || null,
        steamPath: steamPath || null,
      }),
    launchKenshiFixer: (exePath: string, gamePath?: string | null, steamPath?: string | null) =>
      invoke('launch_kenshi_fixer', {
        exePath,
        gamePath: gamePath || null,
        steamPath: steamPath || null,
      }),
    installDotnet9Desktop: () => invoke('install_dotnet9_desktop'),
    onDotnetInstallProgress: (callback: (payload: unknown) => void) =>
      listenTauriEvent('dotnet-install-progress', null, callback),
    onWorkerProgress: (callback: (payload: unknown) => void) => {
      workerProgressListeners.add(callback);
      return () => {
        workerProgressListeners.delete(callback);
      };
    },
    onUpdateProgress: (callback: (payload: unknown) => void) =>
      listenTauriEvent('update-progress', 'updateProgress', callback),
  };

  w.api = api;
  w.__beepEmit = (name: string, payload?: unknown) => {
    pending.get(`api:${name}`)?.forEach((cb) => cb(payload));
  };

  installEmbeddedPanelFallback({
    invoke,
    api,
    getUiScale: () => uiScale,
    setUiScale: (next: number) => {
      uiScale = next;
    },
  });

  return api;
}
