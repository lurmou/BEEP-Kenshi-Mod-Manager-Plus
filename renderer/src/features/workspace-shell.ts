// Workspace Shell: Setup Screen, Mod Discovery, Search/Filter Bar, Save/Launch/Close Guard,
// Steam Symlinks & ReKenshi Junctions, Default Categories, Language Switching & App Bootstrap
// Extracted from renderer/app.js (Batch 3G)

import { initI18n, normalizeLocale, setLocale, t } from '../lib/i18n';
import {
  arraysEqual,
  dedupePrimaryMods,
  modMatchesFacet,
  modMatchesQuery,
  normalizeSearchText,
  resolveAllModTagDefs,
} from '../lib/selection';
import type { AppConfig, CategoryItem, ModFacet, ModFacetContext, ModItem, ModSearchScope, ModTagDef } from '../lib/types';
import { withBusyButton, type ConfirmModalOptions } from './modals-ui';

export const DEFAULT_CATEGORIES: Array<{ name: string; color: string }> = [
  { name: 'UI, Graphics, Performance', color: '#4a9f4a' },
  { name: 'Animations',               color: '#4a6fa5' },
  { name: 'New Races & Race Edits',    color: '#a5894a' },
  { name: 'Animals',                  color: '#8a6b3e' },
  { name: 'Game Starts',              color: '#7a4aa5' },
  { name: 'Faction Edits & Additions', color: '#4aa5a5' },
  { name: 'Buildings',                color: '#6b8f3e' },
  { name: 'Armor & Weapons',          color: '#a54a4a' },
  { name: 'Overhauls & World Changes', color: '#cc7a33' },
  { name: 'Patches',                  color: '#a54a7a' },
  { name: 'Economy',                  color: '#5a8a5a' },
  { name: 'Translations',             color: '#7a7a8a' },
];

const SEARCH_SCOPE_OPTIONS: Array<{ id: ModSearchScope; key: string; placeholderKey: string }> = [
  { id: 'all', key: 'filter.scopeAll', placeholderKey: 'search.placeholder' },
  { id: 'name', key: 'filter.scopeName', placeholderKey: 'search.placeholderName' },
  { id: 'author', key: 'filter.scopeAuthor', placeholderKey: 'search.placeholderAuthor' },
  { id: 'note', key: 'filter.scopeNote', placeholderKey: 'search.placeholderNote' },
  { id: 'filename', key: 'filter.scopeFilename', placeholderKey: 'search.placeholderFilename' },
];

const BOARD_FACET_OPTIONS: Array<{ id: ModFacet; key: string }> = [
  { id: 'all', key: 'filter.all' },
  { id: 'has-note', key: 'filter.hasNote' },
  { id: 'inactive', key: 'filter.inactive' },
  { id: 'steam', key: 'filter.steam' },
  { id: 'local', key: 'filter.local' },
  { id: 'dep-issues', key: 'filter.depIssues' },
  { id: 'conflicts', key: 'filter.conflicts' },
  { id: 'updated', key: 'filter.updated' },
  { id: 'ignored', key: 'filter.ignored' },
];

export interface WorkspaceShellDeps {
  UNCATEGORIZED: string;
  getMods: () => ModItem[];
  setMods: (mods: ModItem[]) => void;
  getSelectedMod: () => ModItem | null;
  setSelectedMod: (mod: ModItem | null) => void;
  getSelectedMods: () => Set<string>;
  setSelectedMods: (set: Set<string>) => void;
  getConfig: () => AppConfig;
  setConfig: (cfg: AppConfig) => void;
  getCategories: () => CategoryItem[];
  setCategories: (cats: CategoryItem[]) => void;
  getModCategories: () => Record<string, string>;
  setModCategories: (map: Record<string, string>) => void;
  getModOrders: () => Record<string, string[]>;
  setModOrders: (map: Record<string, string[]>) => void;
  getModNotes: () => Record<string, string>;
  setModNotes: (map: Record<string, string>) => void;
  getModTagDefs: () => ModTagDef[];
  setModTagDefs: (defs: ModTagDef[]) => void;
  getModTags: () => Record<string, string[]>;
  setModTags: (map: Record<string, string[]>) => void;
  getActiveTagFilter: () => string | null;
  setActiveTagFilter: (tagId: string | null) => void;
  getIgnoredMods: () => Set<string>;
  setIgnoredMods: (set: Set<string>) => void;
  getAutoIgnoredTools: () => Set<string>;
  setAutoIgnoredTools: (set: Set<string>) => void;
  getLinkedMods: () => Set<string>;
  setLinkedMods: (set: Set<string>) => void;
  getReKenshiJunctionMods: () => Set<string>;
  setReKenshiJunctionMods: (set: Set<string>) => void;
  getDuplicatePrimary: () => Record<string, string>;
  setDuplicatePrimary: (map: Record<string, string>) => void;
  getDuplicateAcknowledged: () => Record<string, string>;
  setDuplicateAcknowledged: (map: Record<string, string>) => void;
  getLastSavedLoadOrder: () => string[] | null;
  setLastSavedLoadOrder: (order: string[] | null) => void;
  getClosePromptOpen: () => boolean;
  setClosePromptOpen: (val: boolean) => void;
  getConflictData: () => { modConflicts?: Record<string, unknown> } | null;
  getUncategorizedPinned: () => boolean;
  setUncategorizedPinned: (val: boolean) => void;
  getPinnedUncatSide: () => string;
  setPinnedUncatSide: (val: string) => void;
  getActiveOnlyFilter: () => boolean;
  setActiveOnlyFilter: (val: boolean) => void;
  getBoardFilter: () => ModFacet;
  setBoardFilter: (val: ModFacet) => void;
  getSearchScope: () => ModSearchScope;
  setSearchScope: (val: ModSearchScope) => void;
  getMinimizedCategories: () => Set<string>;
  setMinimizedCategories: (set: Set<string>) => void;
  setMapZoomSpeed: (val: number) => void;
  setColumnScrollSpeed: (val: number) => void;
  setUiScale: (val: number) => void;
  setColumnWidth: (val: number) => void;
  setTutorialDismissed: (val: boolean) => void;
  setHideUncatWarning: (val: boolean) => void;
  setVerticalLayout: (val: boolean) => void;
  setDetailPanelWidth: (val: number) => void;
  setPinnedPanelWidth: (val: number) => void;
  getAppVersionTag: () => string;
  setAppVersionTag: (val: string) => void;
  getSetupScreen: () => HTMLElement;
  getMainScreen: () => HTMLElement;
  getColumnsContainer: () => HTMLElement;
  getModCountEl: () => HTMLElement | null;
  getDetailPanel: () => HTMLElement;
  getPendingWorkshopUpdates: () => Array<{ id?: string }>;
  dependencyReport: () => { problems?: Array<{ mod?: ModItem; depMod?: ModItem }> };
  getWorkshopId: (mod: ModItem) => string | null;
  normalizeKey: (val: string) => string;
  generateId: () => string;
  computeLoadOrder: () => string[];
  persistConfig: () => Promise<void>;
  initProfiles: () => Promise<void>;
  applyActiveProfileAfterLoad: () => void;
  updateProfileLabel: () => void;
  renderColumns: () => void;
  updateDetailPanel: () => void;
  updateDepStatus: () => void;
  updateActiveOnlyBtn: () => void;
  updateUncatWarningBar: () => void;
  updateConflictsTabBadge: () => void;
  updateExtensionsButtonState: () => void;
  updateHealthBadge: () => void;
  renderHealthModal: () => void;
  closeDropdowns: () => void;
  closeUncatPopover: () => void;
  applyUiScale: () => void;
  applyColumnWidth: () => void;
  applyPinnedUncatSide: () => void;
  autoCheckForUpdate: () => Promise<void> | void;
  showConfirmModal: (msg: string, danger?: boolean, opts?: ConfirmModalOptions | null) => Promise<boolean | 'extra'>;
  setBusy: (msg: string) => void;
  setStatus: (msg: string, type?: string) => void;
  showToast: (msg: string, type?: string) => void;
}

export function installWorkspaceShellFeature(deps: WorkspaceShellDeps) {
  const gamePathInput = document.getElementById('game-path-input') as HTMLInputElement;
  const steamPathInput = document.getElementById('steam-path-input') as HTMLInputElement;
  const gamePathBtn = document.getElementById('game-path-btn') as HTMLButtonElement;
  const steamPathBtn = document.getElementById('steam-path-btn') as HTMLButtonElement;
  const continueBtn = document.getElementById('setup-continue-btn') as HTMLButtonElement;
  const autoDetectBtn = document.getElementById('auto-detect-btn') as HTMLButtonElement;
  const autoDetectStatus = document.getElementById('auto-detect-status') as HTMLElement;
  const gamePathWarning = document.getElementById('game-path-warning');
  const pinUncatBtn = document.getElementById('pin-uncat-btn');
  const refreshBtn = document.getElementById('refresh-btn') as HTMLButtonElement;
  const saveBtn = document.getElementById('save-btn') as HTMLButtonElement;
  const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
  const fcsBtn = document.getElementById('fcs-btn') as HTMLButtonElement;
  const modsFolderBtn = document.getElementById('mods-folder-btn') as HTMLButtonElement;
  const linkAllBtn = document.getElementById('link-all-btn') as HTMLButtonElement;
  const unlinkAllBtn = document.getElementById('unlink-all-btn') as HTMLButtonElement;
  const settingsBtn = document.getElementById('settings-btn');
  const themeToggleCb = document.getElementById('theme-toggle-cb') as HTMLInputElement | null;
  const layoutToggleBtn = document.getElementById('layout-toggle-btn');
  const tutorialModal = document.getElementById('tutorial-modal');
  const pinnedPanel = document.getElementById('pinned-uncat-panel');
  const updateBtn = document.getElementById('update-btn');

  // ===== Setup Screen =====
  async function autoDetect(): Promise<void> {
    autoDetectStatus.textContent = t('detect.searching');
    autoDetectStatus.className = 'auto-detect-status';
    autoDetectBtn.disabled = true;
    try {
      const result = (await window.api.detectSteam()) as {
        gamePath?: string;
        steamModsPath?: string;
      } | null;
      if (result && result.gamePath) {
        gamePathInput.value = result.gamePath;
        if (result.steamModsPath) steamPathInput.value = result.steamModsPath;
        const source = result.steamModsPath ? t('detect.sourceSteam') : t('detect.sourceGog');
        autoDetectStatus.textContent = t('detect.found', { source });
        autoDetectStatus.className = 'auto-detect-status success';
        updateContinueBtn();
      } else {
        autoDetectStatus.textContent = t('detect.notFound');
        autoDetectStatus.className = 'auto-detect-status error';
      }
    } catch {
      autoDetectStatus.textContent = t('detect.failed');
      autoDetectStatus.className = 'auto-detect-status error';
    }
    autoDetectBtn.disabled = false;
  }

  autoDetectBtn?.addEventListener('click', () => { void autoDetect(); });

  gamePathBtn?.addEventListener('click', async () => {
    const folder = await window.api.pickFolder();
    if (folder) {
      gamePathInput.value = folder;
      updateContinueBtn();
    }
  });

  steamPathBtn?.addEventListener('click', async () => {
    const folder = await window.api.pickFolder();
    if (folder) steamPathInput.value = folder;
  });

  document.getElementById('steam-path-clear-btn')?.addEventListener('click', () => {
    steamPathInput.value = '';
  });

  async function validateSetupGamePath(): Promise<void> {
    if (!gamePathWarning) return;
    const val = (gamePathInput?.value || '').trim();
    if (!val || !window.api?.validateGamePath) {
      gamePathWarning.classList.add('hidden');
      gamePathWarning.innerHTML = '';
      return;
    }
    try {
      const res = (await window.api.validateGamePath(val)) as {
        valid?: boolean;
        isModsSubfolder?: boolean;
        suggestedParent?: string;
      } | null;
      if (gamePathInput.value.trim() !== val) return;
      if (res && res.valid) {
        gamePathWarning.classList.add('hidden');
        gamePathWarning.innerHTML = '';
        return;
      }
      gamePathWarning.innerHTML = '';
      const msg = document.createElement('span');
      msg.textContent = res?.isModsSubfolder ? t('setup.modsSubfolderWarn') : t('setup.invalidGamePath');
      gamePathWarning.appendChild(msg);
      if (res?.isModsSubfolder && res?.suggestedParent) {
        const fixBtn = document.createElement('button');
        fixBtn.type = 'button';
        fixBtn.className = 'btn btn-small';
        fixBtn.textContent = t('setup.useParentFolder');
        fixBtn.addEventListener('click', () => {
          gamePathInput.value = res.suggestedParent!;
          updateContinueBtn();
        });
        gamePathWarning.appendChild(fixBtn);
      }
      gamePathWarning.classList.remove('hidden');
    } catch {
      gamePathWarning.classList.add('hidden');
    }
  }

  function updateContinueBtn(): void {
    if (continueBtn) continueBtn.disabled = !gamePathInput.value;
    void validateSetupGamePath();
  }

  continueBtn?.addEventListener('click', async () => {
    const cfg = deps.getConfig();
    cfg.gamePath = gamePathInput.value;
    cfg.steamModsPath = steamPathInput.value || '';
    if (!cfg.pinDefaultApplied) {
      deps.setUncategorizedPinned(true);
      cfg.pinDefaultApplied = true;
      pinUncatBtn?.classList.add('btn-pinned-active');
      if (pinUncatBtn) pinUncatBtn.textContent = t('toolbar.unpinUncat');
    }
    await deps.persistConfig();
    await deps.initProfiles();
    await showMainScreen();
  });

  settingsBtn?.addEventListener('click', () => {
    const cfg = deps.getConfig();
    gamePathInput.value = cfg.gamePath || '';
    steamPathInput.value = cfg.steamModsPath || '';
    autoDetectStatus.textContent = '';
    autoDetectStatus.className = 'auto-detect-status';
    updateContinueBtn();
    deps.getMainScreen().classList.add('hidden');
    deps.getSetupScreen().classList.remove('hidden');
  });

  // ===== Main Screen & Mod Discovery =====
  async function showMainScreen(): Promise<void> {
    deps.getSetupScreen().classList.add('hidden');
    deps.getMainScreen().classList.remove('hidden');
    await loadMods();
    await finishPendingDuplicateSwitch();
  }

  async function finishPendingDuplicateSwitch(): Promise<void> {
    const cfg = deps.getConfig();
    const pending = cfg.pendingDuplicateSwitch as {
      gamePath?: string;
      filename?: string;
      filePath?: string;
      duplicateGroup?: string;
      previousPrimary?: string;
    } | undefined;
    if (!pending || !pending.gamePath || !pending.filename || !pending.filePath) return;
    try {
      const result = (await window.api.setDuplicatePrimary({
        gamePath: pending.gamePath,
        filename: pending.filename,
        filePath: pending.filePath,
      })) as { ok?: boolean; needsAdmin?: boolean; localCopy?: boolean; error?: string };
      if (result.ok) {
        if (pending.duplicateGroup) {
          deps.getDuplicateAcknowledged()[pending.duplicateGroup] = pending.filePath;
        }
        delete cfg.pendingDuplicateSwitch;
        await deps.persistConfig();
        await loadMods();
        deps.setStatus(t('status.duplicateSwitched', {
          name: pending.filename.replace(/\.mod$/i, ''),
        }), 'success');
      } else if (result.needsAdmin) {
        // Still not elevated (UAC declined, or started normally later):
        // roll back instead of retrying and erroring on every startup.
        const key = pending.filename.toLowerCase();
        const dupPrimary = deps.getDuplicatePrimary();
        if (pending.previousPrimary === undefined) delete dupPrimary[key];
        else dupPrimary[key] = pending.previousPrimary;
        delete cfg.pendingDuplicateSwitch;
        await deps.persistConfig();
        deps.setStatus(t('status.duplicateNeedsAdmin'), 'error');
      } else {
        const key = pending.filename.toLowerCase();
        const dupPrimary = deps.getDuplicatePrimary();
        if (pending.previousPrimary === undefined) delete dupPrimary[key];
        else dupPrimary[key] = pending.previousPrimary;
        delete cfg.pendingDuplicateSwitch;
        await deps.persistConfig();
        deps.setStatus(result.localCopy
          ? t('status.duplicateLocalCopy')
          : t('status.duplicateSwitchError', { error: result.error || '' }), 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('status.duplicateSwitchError', { error: msg }), 'error');
    }
  }

  function applyCategoriesToMods(): void {
    const modCategories = deps.getModCategories();
    const categories = deps.getCategories();
    const uncat = deps.UNCATEGORIZED;
    for (const mod of deps.getMods()) {
      const catId = modCategories[mod.filename];
      if (catId && (catId === uncat || categories.find((c) => c.id === catId))) {
        mod.category = catId;
      } else {
        mod.category = uncat;
      }
    }
  }

  function sanitizeModOrders(): void {
    const modOrders = deps.getModOrders();
    for (const [catId, list] of Object.entries(modOrders)) {
      const unique = [...new Set(list)];
      if (unique.length !== list.length) modOrders[catId] = unique;
    }

    const categoryOf = new Map(deps.getMods().map((m) => [m.filename, m.category]));
    const owners = new Map<string, string[]>();
    for (const [catId, list] of Object.entries(modOrders)) {
      for (const filename of list) {
        if (!categoryOf.has(filename)) continue;
        if (!owners.has(filename)) owners.set(filename, []);
        owners.get(filename)!.push(catId);
      }
    }
    for (const [filename, catIds] of owners) {
      if (catIds.length < 2) continue;
      const preferred = categoryOf.get(filename);
      const keep = preferred && catIds.includes(preferred) ? preferred : catIds[0];
      for (const catId of catIds) {
        if (catId !== keep) {
          modOrders[catId] = modOrders[catId].filter((f) => f !== filename);
        }
      }
    }
  }

  function syncDuplicateCategories(): void {
    const modCategories = deps.getModCategories();
    const categories = deps.getCategories();
    const uncat = deps.UNCATEGORIZED;
    for (const mod of deps.getMods()) {
      if (!mod.duplicateGroup) continue;
      const catId = modCategories[mod.filename];
      mod.category = catId && (catId === uncat || categories.find((c) => c.id === catId))
        ? catId
        : uncat;
    }
  }

  function isModIgnored(modOrFilename: ModItem | string | null | undefined): boolean {
    const fn = typeof modOrFilename === 'string' ? modOrFilename : modOrFilename?.filename;
    return Boolean(fn && deps.getIgnoredMods().has(fn));
  }

  function isActiveSlot(mod: ModItem): boolean {
    return !!mod.active && !mod.shadowed && !deps.getIgnoredMods().has(mod.filename);
  }

  function activePrimaryMods(): ModItem[] {
    return deps.getMods().filter(isActiveSlot);
  }

  function uniqueModCount(): number {
    const ignored = deps.getIgnoredMods();
    return new Set(deps.getMods().filter((m) => !ignored.has(m.filename)).map((m) => m.filename)).size;
  }

  function setModActive(filename: string, active: boolean): void {
    const targetActive = Boolean(active) && !deps.getIgnoredMods().has(filename);
    for (const mod of deps.getMods()) {
      if (mod.filename === filename) mod.active = targetActive;
    }
  }

  async function loadMods(): Promise<void> {
    const prevSel = deps.getSelectedMod();
    const previousSelection = prevSel ? prevSel.filename : null;
    const previousMulti = [...deps.getSelectedMods()];
    deps.setBusy(t('status.loading'));
    const colsEl = deps.getColumnsContainer();
    colsEl.classList.add('is-loading');
    try {
      const cfg = deps.getConfig();
      const discovered = (await window.api.discoverMods(cfg)) as ModItem[];
      deps.setMods(discovered);
      deps.setLastSavedLoadOrder(
        discovered
          .filter((m) => !m.shadowed && (m.order ?? -1) >= 0)
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((m) => m.filename),
      );
      applyCategoriesToMods();
      sanitizeModOrders();
      deps.applyActiveProfileAfterLoad();

      const autoIgnored = deps.getAutoIgnoredTools();
      const ignored = deps.getIgnoredMods();
      let autoIgnoredAdded = false;
      let autoIgnoredActiveCount = 0;
      for (const mod of discovered) {
        if (!mod.isToolPlaceholder) continue;
        const lower = mod.filename.toLowerCase();
        if (autoIgnored.has(lower)) continue;
        autoIgnored.add(lower);
        autoIgnoredAdded = true;
        if (!ignored.has(mod.filename)) {
          if (mod.active && !mod.shadowed) autoIgnoredActiveCount += 1;
          ignored.add(mod.filename);
        }
      }
      for (const mod of discovered) {
        if (ignored.has(mod.filename)) mod.active = false;
      }
      if (autoIgnoredAdded) {
        deps.persistConfig().catch(() => {});
      }

      if (typeof window.api.invalidateConflictCache === 'function') {
        window.api.invalidateConflictCache().catch(() => {});
      }

      const steamMods = discovered.filter((m) => m.source === 'steam');
      if (steamMods.length > 0 && cfg.gamePath) {
        try {
          const linkResult = (await window.api.checkModLinks({
            gamePath: cfg.gamePath,
            steamMods: steamMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
          })) as { linkedMods?: string[]; reKenshiJunctions?: string[] };
          deps.setLinkedMods(new Set(linkResult.linkedMods || []));
          deps.setReKenshiJunctionMods(new Set(linkResult.reKenshiJunctions || []));
        } catch {
          deps.getLinkedMods().clear();
          deps.getReKenshiJunctionMods().clear();
        }
      } else {
        deps.getLinkedMods().clear();
        deps.getReKenshiJunctionMods().clear();
      }

      const uncat = deps.UNCATEGORIZED;
      const modOrders = deps.getModOrders();
      if (!modOrders[uncat] || modOrders[uncat].length === 0) {
        const uncatMods = discovered.filter((m) => m.category === uncat);
        uncatMods.sort((a, b) => {
          const ao = a.order ?? -1;
          const bo = b.order ?? -1;
          if (ao >= 0 && bo >= 0) return ao - bo;
          if (ao >= 0) return -1;
          if (bo >= 0) return 1;
          return (a.displayName || a.filename).localeCompare(b.displayName || b.filename);
        });
        modOrders[uncat] = uncatMods.map((m) => m.filename);
      }

      deps.setSelectedMod(
        previousSelection
          ? (discovered.find((m) => m.filename === previousSelection && !m.shadowed)
            || discovered.find((m) => m.filename === previousSelection)
            || null)
          : null,
      );
      deps.setSelectedMods(new Set(previousMulti.filter((fn) => discovered.some((m) => m.filename === fn))));
      deps.renderColumns();
      updateSaveStateUI();

      deps.updateDepStatus();
      if (autoIgnoredActiveCount > 0) {
        deps.setStatus(t('status.autoIgnoredToolActive', { count: autoIgnoredActiveCount }), 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('status.loadError', { error: msg }), 'error');
    } finally {
      colsEl.classList.remove('is-loading');
    }
  }

  refreshBtn?.addEventListener('click', () => { void withBusyButton(refreshBtn, loadMods); });

  // ===== Global Search & Multi-Facet Filter =====
  const globalSearchInput = document.getElementById('global-search-input') as HTMLInputElement;
  const globalSearchClearBtn = document.getElementById('global-search-clear');
  const searchHiddenHintBtn = document.getElementById('search-hidden-hint');
  const boardFilterWrap = document.getElementById('board-filter-wrap');
  const boardFilterBtn = document.getElementById('board-filter-btn');
  const boardFilterLabel = document.getElementById('board-filter-label');
  const boardFilterPopover = document.getElementById('board-filter-popover');
  const collapseAllBtn = document.getElementById('collapse-all-btn');

  function getBoardFilterContext(): ModFacetContext {
    const report = deps.dependencyReport();
    const depIssueFilenames = new Set(
      (report.problems || [])
        .flatMap((row) => [row.mod?.filename, row.depMod?.filename])
        .filter((fn): fn is string => Boolean(fn)),
    );
    const conflictFilenames = new Set(Object.keys(deps.getConflictData()?.modConflicts || {}));
    const updatedWorkshopIds = new Set(
      (deps.getPendingWorkshopUpdates() || [])
        .map((u) => u.id)
        .filter((id): id is string => Boolean(id)),
    );
    return {
      depIssueFilenames,
      conflictFilenames,
      updatedWorkshopIds,
      getWorkshopId: deps.getWorkshopId,
      modNotes: deps.getModNotes(),
      ignoredMods: deps.getIgnoredMods(),
    };
  }

  function updateCollapseAllBtn(): void {
    if (!collapseAllBtn) return;
    const minimized = deps.getMinimizedCategories();
    const anyExpanded = deps.getCategories().some((c) => !minimized.has(c.id))
      || (!deps.getUncategorizedPinned() && !minimized.has(deps.UNCATEGORIZED));
    collapseAllBtn.textContent = anyExpanded ? '\u25BE' : '\u25B8';
    const label = anyExpanded ? t('toolbar.collapseAll') : t('toolbar.expandAll');
    collapseAllBtn.title = label;
    collapseAllBtn.setAttribute('aria-label', label);
  }

  collapseAllBtn?.addEventListener('click', () => {
    const minimized = deps.getMinimizedCategories();
    const anyExpanded = deps.getCategories().some((c) => !minimized.has(c.id))
      || (!deps.getUncategorizedPinned() && !minimized.has(deps.UNCATEGORIZED));
    if (anyExpanded) {
      for (const c of deps.getCategories()) minimized.add(c.id);
      if (!deps.getUncategorizedPinned()) minimized.add(deps.UNCATEGORIZED);
    } else {
      minimized.clear();
    }
    updateCollapseAllBtn();
    void deps.persistConfig();
    deps.renderColumns();
  });

  function closeBoardFilterPopover(): void {
    boardFilterPopover?.classList.add('hidden');
    boardFilterBtn?.setAttribute('aria-expanded', 'false');
  }

  function updateBoardFilterUI(): void {
    const scope = deps.getSearchScope();
    const facet = deps.getBoardFilter();
    const scopeMeta = SEARCH_SCOPE_OPTIONS.find((s) => s.id === scope) || SEARCH_SCOPE_OPTIONS[0];
    const facetMeta = BOARD_FACET_OPTIONS.find((f) => f.id === facet) || BOARD_FACET_OPTIONS[0];

    if (globalSearchInput) {
      globalSearchInput.placeholder = t(scopeMeta.placeholderKey);
    }

    const activeParts: string[] = [];
    if (scope !== 'all') activeParts.push(t(scopeMeta.key));
    if (facet !== 'all') activeParts.push(t(facetMeta.key));
    const activeTagId = deps.getActiveTagFilter();
    if (activeTagId) {
      const def = resolveAllModTagDefs(deps.getModTagDefs()).find((d) => d.id === activeTagId);
      activeParts.push(def?.label || t('tag.filterShort'));
    }

    const isFiltered = activeParts.length > 0;
    boardFilterBtn?.classList.toggle('filter-active', isFiltered);
    if (boardFilterLabel) {
      boardFilterLabel.textContent = isFiltered
        ? `${t('filter.button')} · ${activeParts.join(' / ')}`
        : t('filter.button');
    }
  }

  function renderBoardFilterPopover(): void {
    if (!boardFilterPopover) return;
    boardFilterPopover.innerHTML = '';

    const scopeTitle = document.createElement('div');
    scopeTitle.className = 'filter-section-title';
    scopeTitle.textContent = t('filter.scopeTitle');
    boardFilterPopover.appendChild(scopeTitle);

    const chipsWrap = document.createElement('div');
    chipsWrap.className = 'filter-scope-chips';
    for (const opt of SEARCH_SCOPE_OPTIONS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip' + (deps.getSearchScope() === opt.id ? ' active' : '');
      chip.dataset.scope = opt.id;
      chip.textContent = t(opt.key);
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        deps.setSearchScope(opt.id);
        updateBoardFilterUI();
        renderBoardFilterPopover();
        applyGlobalSearchFilter();
      });
      chipsWrap.appendChild(chip);
    }
    boardFilterPopover.appendChild(chipsWrap);

    const div1 = document.createElement('div');
    div1.className = 'filter-divider';
    boardFilterPopover.appendChild(div1);

    const statusTitle = document.createElement('div');
    statusTitle.className = 'filter-section-title';
    statusTitle.textContent = t('filter.statusTitle');
    boardFilterPopover.appendChild(statusTitle);

    const ctx = getBoardFilterContext();
    const primaryMods = dedupePrimaryMods(deps.getMods());
    const facetList = document.createElement('div');
    facetList.className = 'filter-facet-list';

    const ignored = deps.getIgnoredMods();
    const ignoredCount = primaryMods.filter((m) => ignored.has(m.filename)).length;
    const managedPrimaryCount = primaryMods.length - ignoredCount;

    for (const opt of BOARD_FACET_OPTIONS) {
      if (opt.id === 'ignored' && ignoredCount === 0 && deps.getBoardFilter() !== 'ignored') continue;

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'filter-facet-item' + (deps.getBoardFilter() === opt.id ? ' active' : '');
      item.dataset.facet = opt.id;

      const lbl = document.createElement('span');
      lbl.textContent = t(opt.key);

      const cnt = document.createElement('span');
      cnt.className = 'filter-facet-count';
      const matches = opt.id === 'all'
        ? managedPrimaryCount
        : primaryMods.filter((m) => modMatchesFacet(m, opt.id, ctx)).length;
      cnt.textContent = String(matches);

      item.append(lbl, cnt);
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        deps.setBoardFilter(opt.id);
        if ((opt.id === 'inactive' || opt.id === 'ignored') && deps.getActiveOnlyFilter()) {
          deps.setActiveOnlyFilter(false);
          deps.updateActiveOnlyBtn();
        }
        updateBoardFilterUI();
        renderBoardFilterPopover();
        deps.renderColumns();
      });
      facetList.appendChild(item);
    }
    boardFilterPopover.appendChild(facetList);

    const modTagsMap = deps.getModTags();
    const usedTagCounts = new Map<string, number>();
    for (const m of primaryMods) {
      if (ignored.has(m.filename)) continue;
      const list = modTagsMap[m.filename];
      if (!Array.isArray(list)) continue;
      for (const id of list) {
        usedTagCounts.set(id, (usedTagCounts.get(id) || 0) + 1);
      }
    }
    if (usedTagCounts.size > 0) {
      const div2 = document.createElement('div');
      div2.className = 'filter-divider';
      boardFilterPopover.appendChild(div2);

      const tagTitle = document.createElement('div');
      tagTitle.className = 'filter-section-title';
      tagTitle.textContent = t('tag.filterSectionTitle');
      boardFilterPopover.appendChild(tagTitle);

      const tagChips = document.createElement('div');
      tagChips.className = 'filter-scope-chips';
      const activeTagId = deps.getActiveTagFilter();
      for (const def of resolveAllModTagDefs(deps.getModTagDefs())) {
        const cnt = usedTagCounts.get(def.id) || 0;
        if (cnt === 0 && activeTagId !== def.id) continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'filter-chip filter-tag-chip' + (activeTagId === def.id ? ' active' : '');
        chip.dataset.tagFilter = def.id;
        const dot = document.createElement('span');
        dot.className = 'mod-tag-dot';
        dot.style.backgroundColor = def.color;
        chip.appendChild(dot);
        chip.appendChild(document.createTextNode(`${def.label || t('tag.filterShort')} (${cnt})`));
        chip.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.setActiveTagFilter(deps.getActiveTagFilter() === def.id ? null : def.id);
          updateBoardFilterUI();
          renderBoardFilterPopover();
          deps.renderColumns();
        });
        tagChips.appendChild(chip);
      }
      boardFilterPopover.appendChild(tagChips);
    }

    if (
      deps.getSearchScope() !== 'all'
      || deps.getBoardFilter() !== 'all'
      || deps.getActiveOnlyFilter()
      || Boolean(deps.getActiveTagFilter())
    ) {
      const footer = document.createElement('div');
      footer.className = 'filter-popover-footer';
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'filter-reset-btn';
      resetBtn.textContent = t('filter.reset');
      resetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deps.setSearchScope('all');
        deps.setBoardFilter('all');
        deps.setActiveTagFilter(null);
        if (deps.getActiveOnlyFilter()) {
          deps.setActiveOnlyFilter(false);
          deps.updateActiveOnlyBtn();
        }
        updateBoardFilterUI();
        renderBoardFilterPopover();
        deps.renderColumns();
      });
      footer.appendChild(resetBtn);
      boardFilterPopover.appendChild(footer);
    }
  }

  boardFilterBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    deps.closeUncatPopover();
    deps.closeDropdowns();
    if (!boardFilterPopover) return;
    const opening = boardFilterPopover.classList.contains('hidden');
    if (opening) {
      renderBoardFilterPopover();
      boardFilterPopover.classList.remove('hidden');
      boardFilterBtn.setAttribute('aria-expanded', 'true');
    } else {
      closeBoardFilterPopover();
    }
  });

  document.addEventListener('click', (e) => {
    if (!boardFilterPopover || boardFilterPopover.classList.contains('hidden')) return;
    if (boardFilterWrap && e.target instanceof Node && !boardFilterWrap.contains(e.target)) {
      closeBoardFilterPopover();
    }
  });

  function applyGlobalSearchFilter(): void {
    const rawQuery = globalSearchInput?.value || '';
    const query = rawQuery.trim().toLowerCase();
    if (globalSearchClearBtn) {
      globalSearchClearBtn.classList.toggle('hidden', rawQuery.length === 0);
    }

    const modByFilename = new Map<string, ModItem>();
    for (const m of deps.getMods()) {
      if (!modByFilename.has(m.filename) || !m.shadowed) modByFilename.set(m.filename, m);
    }

    const pinnedEl = document.getElementById('pinned-uncat-panel');
    const pinnedQuery = ((pinnedEl?.querySelector('.pinned-search-input') as HTMLInputElement | null)?.value || '').trim();
    const notes = deps.getModNotes();
    const scope = deps.getSearchScope();

    document.querySelectorAll<HTMLElement>('.mod-card').forEach((card) => {
      const inPinned = pinnedEl && pinnedEl.contains(card);
      if (inPinned && pinnedQuery) return;
      const mod = card.dataset.filename ? modByFilename.get(card.dataset.filename) : undefined;
      const matched = mod
        ? modMatchesQuery(mod, query, notes, scope)
        : normalizeSearchText(card.querySelector('.card-name')?.textContent).includes(
            normalizeSearchText(query).trim(),
          );
      card.style.display = matched ? '' : 'none';
    });

    document.querySelectorAll<HTMLElement>('#category-columns .category-column').forEach((col) => {
      const visibleCards = col.querySelectorAll('.mod-card:not([style*="display: none"])');
      col.style.display = (query && visibleCards.length === 0) ? 'none' : '';
    });

    if (searchHiddenHintBtn) {
      if (deps.getActiveOnlyFilter() && query) {
        const hiddenMatches = deps.getMods().filter(
          (m) => !m.shadowed && !m.active && modMatchesQuery(m, query, notes, scope),
        ).length;
        if (hiddenMatches > 0) {
          searchHiddenHintBtn.textContent = t('search.hiddenInactive', { count: hiddenMatches });
          searchHiddenHintBtn.classList.remove('hidden');
        } else {
          searchHiddenHintBtn.classList.add('hidden');
        }
      } else {
        searchHiddenHintBtn.classList.add('hidden');
      }
    }
  }

  globalSearchInput?.addEventListener('input', applyGlobalSearchFilter);
  globalSearchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (globalSearchInput.value) {
        globalSearchInput.value = '';
        applyGlobalSearchFilter();
      } else {
        globalSearchInput.blur();
      }
    }
  });
  globalSearchClearBtn?.addEventListener('click', () => {
    globalSearchInput.value = '';
    applyGlobalSearchFilter();
    globalSearchInput.focus();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      if (deps.getMainScreen()?.classList.contains('hidden')) return;
      if (document.querySelector('.modal-overlay:not(.hidden)')) return;
      e.preventDefault();
      globalSearchInput?.focus();
      globalSearchInput?.select();
    }
  });

  searchHiddenHintBtn?.addEventListener('click', () => {
    deps.setActiveOnlyFilter(false);
    deps.updateActiveOnlyBtn();
    deps.renderColumns();
    applyGlobalSearchFilter();
  });

  // ===== Save / Launch / FCS / Close Guard / Mods Folder =====
  function isLoadOrderDirty(): boolean {
    const lastSaved = deps.getLastSavedLoadOrder();
    const mods = deps.getMods();
    if (lastSaved === null || !Array.isArray(mods) || mods.length === 0) return false;
    return !arraysEqual(deps.computeLoadOrder(), lastSaved);
  }

  function updateSaveStateUI(): void {
    const modCount = deps.getModCountEl();
    if (modCount) {
      const activeCount = activePrimaryMods().length;
      modCount.textContent = t('modCount', { total: uniqueModCount(), active: activeCount });
    }
    const dirty = isLoadOrderDirty();
    if (saveBtn) {
      saveBtn.classList.toggle('is-dirty', dirty);
      saveBtn.classList.toggle('btn-primary', dirty);
      saveBtn.title = dirty ? t('toolbar.unsavedTooltip') : t('toolbar.save');
    }
    const playLabel = document.querySelector('#play-btn [data-i18n]');
    if (playLabel) {
      playLabel.textContent = dirty ? t('toolbar.saveAndPlay') : t('toolbar.play');
    }
    if (window.api?.setUnsavedChanges) {
      window.api.setUnsavedChanges(dirty).catch(() => {});
    }
  }

  async function saveCurrentLoadOrder(): Promise<{ success?: boolean; backupError?: string; error?: string }> {
    const ordered = deps.computeLoadOrder();
    const result = (await window.api.saveLoadOrder({
      gamePath: deps.getConfig().gamePath || '',
      activeModFilenames: ordered,
    })) as { success?: boolean; backupError?: string; error?: string };
    if (result.success) {
      deps.setLastSavedLoadOrder([...ordered]);
      updateSaveStateUI();
    }
    return result;
  }

  saveBtn?.addEventListener('click', () => {
    void withBusyButton(saveBtn, async () => {
      deps.setStatus(t('status.saving'));
      const result = await saveCurrentLoadOrder();
      if (result.success) {
        if (result.backupError) {
          deps.setStatus(t('status.backupFailed', { error: result.backupError }), 'error');
        } else {
          deps.setStatus(t('status.saved'), 'success');
        }
      } else {
        deps.setStatus(t('status.saveError', { error: result.error || '' }), 'error');
      }
    });
  });

  playBtn?.addEventListener('click', () => {
    void withBusyButton(playBtn, async () => {
      deps.setStatus(t('status.launching'));
      const saveResult = await saveCurrentLoadOrder();
      if (!saveResult.success) {
        deps.setStatus(t('status.saveError', { error: saveResult.error || '' }), 'error');
        return;
      }
      if (saveResult.backupError) {
        deps.showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
      }

      const launchResult = (await window.api.launchGame(deps.getConfig().gamePath || '')) as {
        success?: boolean;
        error?: string;
      };
      if (launchResult.success) {
        deps.setStatus(t('status.launched'), 'success');
      } else {
        deps.setStatus(t('status.launchError', { error: launchResult.error || '' }), 'error');
      }
    });
  });

  fcsBtn?.addEventListener('click', () => {
    void withBusyButton(fcsBtn, async () => {
      if (isLoadOrderDirty()) {
        const choice = await deps.showConfirmModal(t('fcsGuard.title'), false, {
          confirmLabel: t('fcsGuard.saveAndLaunch'),
          extraLabel: t('fcsGuard.launchWithoutSaving'),
        });
        if (choice === false) return;
        if (choice === true) {
          const saveResult = await saveCurrentLoadOrder();
          if (!saveResult.success) {
            deps.setStatus(t('status.saveError', { error: saveResult.error || '' }), 'error');
            return;
          }
        }
      }
      deps.setStatus(t('status.launchingFcs'));
      const result = (await window.api.launchFcs(deps.getConfig().gamePath || '')) as {
        success?: boolean;
        error?: string;
      };
      if (result.success) {
        deps.setStatus(t('status.fcsLaunched'), 'success');
      } else {
        deps.setStatus(t('status.fcsError', { error: result.error || '' }), 'error');
      }
    });
  });

  window.addEventListener('beforeunload', (e) => {
    if (isLoadOrderDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  if (window.api?.onCloseRequested) {
    window.api.onCloseRequested(async () => {
      if (deps.getClosePromptOpen()) return;
      if (!isLoadOrderDirty()) {
        void window.api.confirmClose?.();
        return;
      }
      deps.setClosePromptOpen(true);
      try {
        const choice = await deps.showConfirmModal(t('closeGuard.title'), false, {
          confirmLabel: t('closeGuard.saveAndExit'),
          extraLabel: t('closeGuard.discardAndExit'),
          extraDanger: true,
        });
        if (choice === true) {
          const res = await saveCurrentLoadOrder();
          if (!res.success) {
            deps.setStatus(t('status.saveError', { error: res.error || '' }), 'error');
            return;
          }
          void window.api.confirmClose?.();
        } else if (choice === 'extra') {
          void window.api.confirmClose?.();
        }
      } finally {
        deps.setClosePromptOpen(false);
      }
    });
  }

  modsFolderBtn?.addEventListener('click', () => {
    void withBusyButton(modsFolderBtn, async () => {
      deps.setStatus(t('status.openingModsFolder'));
      const result = (await window.api.openModsFolder(deps.getConfig().gamePath || '')) as {
        success?: boolean;
        error?: string;
      };
      if (result.success) {
        deps.setStatus(t('status.modsFolderOpened'), 'success');
      } else {
        deps.setStatus(t('status.modsFolderError', { error: result.error || '' }), 'error');
      }
    });
  });

  // ===== Steam Symlinks & ReKenshi Junctions =====
  // Relaunching as administrator exits this process, bypassing the close
  // guard, so unsaved load-order edits need the same save/discard/cancel
  // choice first. Returns false when the relaunch must not proceed.
  async function ensureSavedBeforeRelaunch(): Promise<boolean> {
    if (!isLoadOrderDirty()) return true;
    const choice = await deps.showConfirmModal(t('closeGuard.title'), false, {
      confirmLabel: t('closeGuard.saveAndExit'),
      extraLabel: t('closeGuard.discardAndExit'),
      extraDanger: true,
    });
    if (choice === true) {
      const res = await saveCurrentLoadOrder();
      if (!res.success) {
        deps.setStatus(t('status.saveError', { error: res.error || '' }), 'error');
        return false;
      }
      return true;
    }
    return choice === 'extra';
  }

  // The UAC prompt was declined or the relaunch helper failed: this process
  // stays alive, so a pending duplicate switch must be rolled back instead of
  // being retried on every later start.
  if (window.api?.onAdminRelaunchFailed) {
    window.api.onAdminRelaunchFailed(async () => {
      const cfg = deps.getConfig() as Record<string, unknown>;
      const pending = cfg.pendingDuplicateSwitch as {
        filename?: string;
        previousPrimary?: string;
      } | undefined;
      if (pending) {
        const key = (pending.filename || '').toLowerCase();
        const dupPrimary = deps.getDuplicatePrimary();
        if (pending.previousPrimary === undefined) delete dupPrimary[key];
        else dupPrimary[key] = pending.previousPrimary;
        delete cfg.pendingDuplicateSwitch;
        await deps.persistConfig();
        deps.renderColumns();
      }
      deps.setStatus(t('status.adminRelaunchFailed'), 'error');
    });
  }

  async function applyCreateLinksResult(result: {
    needsAdmin?: boolean;
    created?: string[];
    skippedReKenshi?: string[];
    errors?: unknown[];
  }): Promise<void> {
    if (result.needsAdmin) {
      deps.setStatus(t('status.linksNeedAdmin'), 'error');
      const restart = await deps.showConfirmModal(t('confirm.adminRelaunch'), false);
      if (restart && await ensureSavedBeforeRelaunch()) void window.api.relaunchAsAdmin();
      return;
    }
    const created = result.created || [];
    const skippedReKenshi = result.skippedReKenshi || [];
    const errors = result.errors || [];
    const linked = deps.getLinkedMods();
    for (const fn of created) linked.add(fn);
    deps.renderColumns();
    if (errors.length > 0) {
      deps.setStatus(t('status.linksPartial', { count: created.length, errors: errors.length }), 'error');
    } else if (skippedReKenshi.length > 0 && created.length === 0) {
      deps.setStatus(t('status.linksAllSkippedReKenshi', { skipped: skippedReKenshi.length }), 'info');
    } else if (skippedReKenshi.length > 0) {
      deps.setStatus(t('status.linksCreatedSkippedReKenshi', { count: created.length, skipped: skippedReKenshi.length }), 'success');
    } else {
      deps.setStatus(t('status.linksCreated', { count: created.length }), 'success');
    }
  }

  async function removeConflictingReKenshiJunctions(targetMods: ModItem[]): Promise<void> {
    if (!targetMods || targetMods.length === 0) return;
    try {
      const result = (await window.api.removeModLinks({
        gamePath: deps.getConfig().gamePath || '',
        mods: targetMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
      })) as { removed?: string[]; errors?: unknown[] };
      const removed = result.removed || [];
      const linked = deps.getLinkedMods();
      const rk = deps.getReKenshiJunctionMods();
      for (const fn of removed) {
        linked.delete(fn);
        rk.delete(fn);
      }
      deps.renderColumns();
      deps.updateHealthBadge();
      deps.renderHealthModal();
      if ((result.errors || []).length > 0) {
        deps.setStatus(t('status.unlinksPartial', { count: removed.length, errors: result.errors!.length }), 'error');
      } else {
        deps.setStatus(t('status.reKenshiJunctionsRemoved', { count: removed.length }), 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('status.linkError', { error: msg }), 'error');
    }
  }

  async function linkAllSteamMods(): Promise<void> {
    await withBusyButton(linkAllBtn, async () => {
      const linked = deps.getLinkedMods();
      const steamMods = deps.getMods().filter((m) => m.source === 'steam' && !m.shadowed && !linked.has(m.filename));
      if (steamMods.length === 0) {
        deps.setStatus(t('status.allLinked'), 'success');
        return;
      }

      deps.setStatus(t('status.creatingLinks', { count: steamMods.length }));
      try {
        const result = (await window.api.createModLinks({
          gamePath: deps.getConfig().gamePath || '',
          mods: steamMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
        })) as { needsAdmin?: boolean; created?: string[]; skippedReKenshi?: string[]; errors?: unknown[] };
        await applyCreateLinksResult(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        deps.setStatus(t('status.linkError', { error: msg }), 'error');
      }
    });
  }

  linkAllBtn?.addEventListener('click', () => { void linkAllSteamMods(); });

  unlinkAllBtn?.addEventListener('click', () => {
    void withBusyButton(unlinkAllBtn, async () => {
      const linked = deps.getLinkedMods();
      const linkedSteamMods = deps.getMods().filter((m) => m.source === 'steam' && !m.shadowed && linked.has(m.filename));
      if (linkedSteamMods.length === 0) {
        deps.setStatus(t('status.noLinks'), 'success');
        return;
      }

      const confirmed = await deps.showConfirmModal(
        t('confirm.unlinkAll', { count: linkedSteamMods.length }),
        true,
      );
      if (!confirmed) return;

      deps.setStatus(t('status.removingLinks', { count: linkedSteamMods.length }));
      try {
        const result = (await window.api.removeModLinks({
          gamePath: deps.getConfig().gamePath || '',
          mods: linkedSteamMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
        })) as { removed: string[]; errors: unknown[] };
        const rk = deps.getReKenshiJunctionMods();
        for (const fn of result.removed) {
          linked.delete(fn);
          rk.delete(fn);
        }
        deps.renderColumns();
        deps.updateHealthBadge();
        if (result.errors.length > 0) {
          deps.setStatus(t('status.unlinksPartial', { count: result.removed.length, errors: result.errors.length }), 'error');
        } else {
          deps.setStatus(t('status.linksRemoved', { count: result.removed.length }), 'success');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        deps.setStatus(t('status.linkError', { error: msg }), 'error');
      }
    });
  });

  // ===== Default Categories =====
  function ensureTranslationsCategory(): boolean {
    const cats = deps.getCategories();
    if (cats.some((c) => deps.normalizeKey(c.name) === 'translations')) return false;
    const maxOrder = cats.reduce((m, c) => Math.max(m, c.order ?? 0), -1);
    cats.push({
      id: deps.generateId(),
      name: 'Translations',
      color: '#7a7a8a',
      order: maxOrder + 1,
    });
    return true;
  }

  function ensureDefaultCategories(): void {
    if (deps.getCategories().length === 0) {
      deps.setCategories(
        DEFAULT_CATEGORIES.map((def, i) => ({
          id: deps.generateId(),
          name: def.name,
          color: def.color,
          order: i,
        })),
      );
    }
  }

  // ===== Language Switching & Init =====
  const setupLangSelect = document.getElementById('setup-language-select') as HTMLSelectElement | null;
  const tutorialLangSelect = document.getElementById('tutorial-language-select') as HTMLSelectElement | null;
  const setLanguageSelect = document.getElementById('set-language') as HTMLSelectElement | null;

  function syncLangSelects(locale: string): void {
    if (setupLangSelect) setupLangSelect.value = locale;
    if (tutorialLangSelect) tutorialLangSelect.value = locale;
    if (setLanguageSelect) setLanguageSelect.value = locale;
  }

  async function syncUpdateBtnVersion(): Promise<void> {
    if (!updateBtn) return;
    let tag = deps.getAppVersionTag();
    if (!tag && window.api.getAppVersion) {
      try {
        tag = (await window.api.getAppVersion()) || '';
        deps.setAppVersionTag(tag);
      } catch {
        tag = '';
        deps.setAppVersionTag('');
      }
    }
    if (tag) {
      updateBtn.textContent = `${t('toolbar.update')} (v${tag})`;
      updateBtn.title = `v${tag}`;
    }
  }

  let languageChangeSeq = 0;

  async function changeLanguage(rawLocale: string): Promise<void> {
    const locale = normalizeLocale(rawLocale);
    const seq = ++languageChangeSeq;
    await setLocale(locale);
    // A newer switch started while this locale file loaded: it owns the
    // selects, the re-render, and the persisted language. Continuing here
    // would sync the selects back and save the superseded language.
    if (seq !== languageChangeSeq) return;
    syncLangSelects(locale);
    if (pinUncatBtn) {
      pinUncatBtn.textContent = deps.getUncategorizedPinned() ? t('toolbar.unpinUncat') : t('toolbar.pinUncat');
    }
    updateSaveStateUI();
    deps.updateActiveOnlyBtn();
    updateBoardFilterUI();
    deps.updateUncatWarningBar();
    updateCollapseAllBtn();
    deps.updateConflictsTabBadge();
    deps.updateExtensionsButtonState();
    void syncUpdateBtnVersion();
    deps.updateProfileLabel();
    deps.renderColumns();
    deps.updateDetailPanel();
    const cfg = deps.getConfig();
    if (cfg) {
      cfg.language = locale;
      void deps.persistConfig();
    }
  }

  setupLangSelect?.addEventListener('change', (e) => {
    void changeLanguage((e.target as HTMLSelectElement).value);
  });
  tutorialLangSelect?.addEventListener('change', (e) => {
    void changeLanguage((e.target as HTMLSelectElement).value);
  });

  async function init(): Promise<void> {
    const cfg = await window.api.getConfig();
    deps.setConfig(cfg);

    const savedLang = normalizeLocale(cfg && cfg.language);
    await initI18n(savedLang);
    syncLangSelects(savedLang);
    void syncUpdateBtnVersion();

    if (cfg && cfg.gamePath) {
      deps.setCategories((cfg.categories as CategoryItem[]) || []);
      deps.setModCategories((cfg.modCategories as Record<string, string>) || {});
      deps.setModOrders((cfg.modOrders as Record<string, string[]>) || {});
      deps.setModNotes(cfg.modNotes || {});
      deps.setModTagDefs(Array.isArray(cfg.modTagDefs) ? cfg.modTagDefs : []);
      deps.setModTags(cfg.modTags && typeof cfg.modTags === 'object' ? cfg.modTags : {});
      deps.setIgnoredMods(new Set(Array.isArray(cfg.ignoredMods) ? cfg.ignoredMods : []));
      deps.setAutoIgnoredTools(
        new Set(
          Array.isArray(cfg.autoIgnoredTools)
            ? (cfg.autoIgnoredTools as string[]).map((f) => String(f).toLowerCase())
            : [],
        ),
      );
      deps.setDuplicatePrimary((cfg.duplicatePrimary as Record<string, string>) || {});
      deps.setDuplicateAcknowledged(cfg.duplicateAcknowledged || {});
      if (typeof cfg.mapZoomSpeed === 'number') deps.setMapZoomSpeed(cfg.mapZoomSpeed);
      if (typeof cfg.uiScale === 'number') deps.setUiScale(cfg.uiScale);
      if (typeof cfg.columnWidth === 'number') deps.setColumnWidth(cfg.columnWidth);
      deps.applyUiScale();
      deps.applyColumnWidth();
      if (typeof cfg.columnScrollSpeed === 'number') deps.setColumnScrollSpeed(cfg.columnScrollSpeed);

      if (!cfg.pinDefaultApplied) {
        deps.setUncategorizedPinned(true);
        cfg.pinDefaultApplied = true;
      } else {
        deps.setUncategorizedPinned(cfg.uncategorizedPinned === true);
      }
      if (deps.getUncategorizedPinned() && pinUncatBtn) {
        pinUncatBtn.classList.add('btn-pinned-active');
        pinUncatBtn.textContent = t('toolbar.unpinUncat');
      }
      if (cfg.kenshiTheme !== false) {
        document.body.classList.add('kenshi-theme');
        if (themeToggleCb) themeToggleCb.checked = true;
      }
      deps.setTutorialDismissed(Boolean(cfg.tutorialDismissed));
      deps.setHideUncatWarning(Boolean(cfg.hideUncatWarning));
      const vLayout = Boolean(cfg.verticalLayout);
      deps.setVerticalLayout(vLayout);
      if (vLayout) {
        deps.getColumnsContainer().classList.add('vertical');
        if (layoutToggleBtn) layoutToggleBtn.title = t('layout.switchHorizontal');
      }
      if (Array.isArray(cfg.minimizedCategories)) {
        deps.setMinimizedCategories(new Set(cfg.minimizedCategories as string[]));
      }
      if (typeof cfg.detailPanelWidth === 'number' && cfg.detailPanelWidth >= 100) {
        deps.setDetailPanelWidth(cfg.detailPanelWidth);
        deps.getDetailPanel().style.width = `${cfg.detailPanelWidth}px`;
      }
      if (typeof cfg.pinnedPanelWidth === 'number' && cfg.pinnedPanelWidth >= 150) {
        deps.setPinnedPanelWidth(cfg.pinnedPanelWidth);
        if (pinnedPanel) pinnedPanel.style.width = `${cfg.pinnedPanelWidth}px`;
      }
      deps.setPinnedUncatSide(cfg.pinnedUncatSide === 'right' ? 'right' : 'left');
      deps.applyPinnedUncatSide();
      if (!cfg.tutorialDismissed) {
        tutorialModal?.classList.remove('hidden');
      }
      ensureDefaultCategories();
      if (ensureTranslationsCategory()) void deps.persistConfig();
      await deps.initProfiles();
      await showMainScreen();
      void deps.autoCheckForUpdate();
    } else {
      deps.setConfig(cfg || { categories: [], modCategories: {}, modOrders: {} });
      document.body.classList.add('kenshi-theme');
      if (themeToggleCb) themeToggleCb.checked = true;
      ensureDefaultCategories();
      deps.getSetupScreen().classList.remove('hidden');
      void autoDetect();
    }
  }

  return {
    autoDetect,
    validateSetupGamePath,
    updateContinueBtn,
    showMainScreen,
    finishPendingDuplicateSwitch,
    loadMods,
    applyCategoriesToMods,
    sanitizeModOrders,
    syncDuplicateCategories,
    isModIgnored,
    isActiveSlot,
    activePrimaryMods,
    uniqueModCount,
    setModActive,
    getBoardFilterContext,
    updateCollapseAllBtn,
    closeBoardFilterPopover,
    updateBoardFilterUI,
    renderBoardFilterPopover,
    applyGlobalSearchFilter,
    isLoadOrderDirty,
    updateSaveStateUI,
    saveCurrentLoadOrder,
    ensureSavedBeforeRelaunch,
    applyCreateLinksResult,
    removeConflictingReKenshiJunctions,
    linkAllSteamMods,
    ensureTranslationsCategory,
    ensureDefaultCategories,
    syncLangSelects,
    changeLanguage,
    syncUpdateBtnVersion,
    init,
  };
}
