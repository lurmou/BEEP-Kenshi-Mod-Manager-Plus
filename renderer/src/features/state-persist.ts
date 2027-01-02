// Status Bar, Toasts, Load Order, Category Helpers, Persist, Undo/Redo & Bulk Selection Ops
// Extracted from renderer/app.js (Batch 3F)

import { t } from '../lib/i18n';
import {
  applyBulkActiveState,
  buildVisualCategoryOrder,
  classifyBoardKeydown,
  computeKeyboardNavTarget,
  computeShiftRange,
  decideBulkToggleTarget,
  dedupePrimaryMods,
  modMatchesFacet,
  modMatchesQuery,
  modMatchesTag,
  type KeyboardNavDirection,
} from '../lib/selection';
import type { AppConfig, CategoryItem, ModFacet, ModFacetContext, ModItem, ModSearchScope, ModTagDef } from '../lib/types';

export const CATEGORY_LABEL_KEYS: Record<string, string> = {
  'ui, graphics, performance': 'category.ui',
  'animations': 'category.animations',
  'new races & race edits': 'category.races',
  'animals': 'category.animals',
  'game starts': 'category.gameStarts',
  'faction edits & additions': 'category.factions',
  'buildings': 'category.buildings',
  'armor & weapons': 'category.weapons',
  'overhauls & world changes': 'category.overhauls',
  'patches': 'category.patches',
  'economy': 'category.economy',
  'translations': 'category.translations',
  'uncategorized': 'category.uncategorized',
};

export function categoryLabel(cat: { name?: string } | null | undefined): string {
  if (!cat) return '';
  const key = CATEGORY_LABEL_KEYS[String(cat.name || '').toLowerCase().trim()];
  if (!key) return cat.name || '';
  const label = t(key);
  return label === key ? (cat.name || '') : label;
}

export function generateId(): string {
  return 'cat-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function randomColor(): string {
  const colors = ['#4a9f4a', '#4a6fa5', '#a54a4a', '#a5894a', '#7a4aa5', '#4aa5a5', '#a54a7a', '#6b8f3e'];
  return colors[Math.floor(Math.random() * colors.length)];
}

export interface UndoSnapshot {
  categories: CategoryItem[];
  modCategories: Record<string, string>;
  modOrders: Record<string, string[]>;
  modNotes: Record<string, string>;
  modTagDefs: ModTagDef[];
  modTags: Record<string, string[]>;
  ignoredMods: string[];
  modState: Record<string, { category: string | undefined; active: boolean | undefined }>;
}

export interface StatePersistDeps {
  getMods: () => ModItem[];
  getSelectedMod: () => ModItem | null;
  setSelectedMod: (mod: ModItem | null) => void;
  getSelectedMods: () => Set<string>;
  getLastClickedMod: () => ModItem | null;
  setLastClickedMod: (mod: ModItem | null) => void;
  getConfig: () => AppConfig;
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
  getIgnoredMods: () => Set<string>;
  setIgnoredMods: (set: Set<string>) => void;
  getAutoIgnoredTools: () => Set<string>;
  getDuplicatePrimary: () => Record<string, string>;
  getDuplicateAcknowledged: () => Record<string, string>;
  getUncategorizedPinned: () => boolean;
  getPinnedUncatSide: () => string;
  getTutorialDismissed: () => boolean;
  getHideUncatWarning: () => boolean;
  getVerticalLayout: () => boolean;
  getMinimizedCategories: () => Set<string>;
  getDetailPanelWidth: () => number;
  getPinnedPanelWidth: () => number;
  getConflictData: () => unknown;
  getConflictsStale: () => boolean;
  setConflictsStale: (val: boolean) => void;
  getActiveOnlyFilter: () => boolean;
  getBoardFilter: () => ModFacet;
  setBoardFilter: (val: ModFacet) => void;
  getSearchScope: () => ModSearchScope;
  getUncategorizedId: () => string;
  getMainScreen: () => HTMLElement | null;
  getStatusBar: () => HTMLElement | null;
  getContextMenu: () => HTMLElement | null;
  getModContextMenu: () => HTMLElement | null;
  getTabConflicts: () => HTMLElement | null;
  getGlobalSearchInput: () => HTMLInputElement | null;
  isActiveSlot: (mod: ModItem) => boolean;
  setModActive: (filename: string, active: boolean) => void;
  findDepMod: (dep: string) => ModItem | null;
  getBoardFilterContext: () => ModFacetContext;
  updateBoardFilterUI: () => void;
  renderConflictsTab: () => void;
  profileSnapshot: (name: string, existing: unknown) => unknown;
  moveMod: (mod: ModItem, catId: string, beforeFilename: string | null, isBulk: boolean) => void;
  hideContextMenu: () => void;
  clearDetailBackStack: () => void;
  renderColumns: (opts?: { skipScrollRestore?: boolean }) => void;
  syncSelectionVisuals?: (opts?: { deferModpage?: boolean }) => void;
  scrollSelectedCardIntoView?: (mod?: ModItem | null) => void;
}

export interface StatePersistController {
  showToast: (message: string, type?: string) => void;
  setStatus: (msg: string, type?: string) => void;
  setBusy: (msg: string) => void;
  clearBusy: () => void;
  updateDepStatus: () => void;
  computeLoadOrder: () => string[];
  categoryLabel: (cat: { name?: string } | null | undefined) => string;
  getModsForCategory: (catId: string, includeIgnored?: boolean) => ModItem[];
  generateId: () => string;
  randomColor: () => string;
  persistConfig: () => Promise<void>;
  undoStack: UndoSnapshot[];
  redoStack: UndoSnapshot[];
  updateUndoRedoButtons: () => void;
  markConflictsStale: () => void;
  pushUndo: () => void;
  undoLast: () => Promise<void>;
  redoLast: () => Promise<void>;
  getAllModsVisualOrder: () => string[];
  getVisibleModsInCategory: (catId: string) => ModItem[];
  getSelectedPrimaryMods: () => ModItem[];
  setModsActiveBulk: (targetMods: ModItem[], turnOn: boolean) => number;
  setModsIgnoredBulk: (targetMods: ModItem[], shouldIgnore: boolean) => number;
  toggleSelectedModsActive: () => number;
  moveModsBulkToCategory: (targetMods: ModItem[], catId: string) => void;
  clearMultiSelection: () => void;
  selectAllVisibleInCategory: (catId: string | null) => void;
  navigateSelectionByKey: (direction: KeyboardNavDirection, extendRange?: boolean) => boolean;
  syncModCategories: () => void;
}

type AnyApi = Record<string, (...args: unknown[]) => unknown>;

export function installStatePersistFeature(deps: StatePersistDeps): StatePersistController {
  const api = () => (window as unknown as { api?: AnyApi }).api;
  const toastContainer = document.getElementById('toast-container');

  function showToast(message: string, type?: string): void {
    if (!toastContainer || !message) return;
    while (toastContainer.children.length >= 3) {
      toastContainer.firstElementChild?.remove();
    }
    const el = document.createElement('div');
    el.className = `toast${type ? ` ${type}` : ''}`;
    if (type === 'error') el.setAttribute('role', 'alert');
    el.textContent = message;
    el.style.cursor = 'pointer';
    toastContainer.appendChild(el);

    const baseDuration = type === 'error' ? 5200 : 3200;
    let dismissTimer: ReturnType<typeof setTimeout> | undefined;
    let removeTimer: ReturnType<typeof setTimeout> | undefined;
    const dismiss = () => {
      clearTimeout(dismissTimer);
      if (el.classList.contains('toast-out')) return;
      el.classList.add('toast-out');
      removeTimer = setTimeout(() => el.remove(), 300);
    };
    const schedule = (ms: number) => {
      clearTimeout(dismissTimer);
      dismissTimer = setTimeout(dismiss, ms);
    };

    el.addEventListener('click', () => {
      clearTimeout(dismissTimer);
      clearTimeout(removeTimer);
      el.remove();
    });
    el.addEventListener('mouseenter', () => {
      clearTimeout(dismissTimer);
    });
    el.addEventListener('mouseleave', () => {
      schedule(1600);
    });
    schedule(baseDuration);
  }

  function setStatus(msg: string, type?: string): void {
    const statusBar = deps.getStatusBar();
    if (!statusBar) return;
    if (type === 'error') {
      statusBar.textContent = msg;
      statusBar.className = 'status-bar error';
      showToast(msg, 'error');
      return;
    }
    if (type === 'success') {
      showToast(msg, 'success');
      statusBar.textContent = t('status.ready');
      statusBar.className = 'status-bar';
      return;
    }
    const busy = statusBar.classList.contains('busy');
    statusBar.textContent = msg;
    statusBar.className = busy ? 'status-bar busy' : 'status-bar';
  }

  function setBusy(msg: string): void {
    setStatus(msg);
    deps.getStatusBar()?.classList.add('busy');
  }

  function clearBusy(): void {
    deps.getStatusBar()?.classList.remove('busy');
  }

  function updateDepStatus(): void {
    let depProblems = 0;
    const problemMods = new Set<string>();
    for (const mod of deps.getMods()) {
      if (!deps.isActiveSlot(mod)) continue;
      const modDeps = (mod.dependencies || []).concat(mod.references || []);
      for (const dep of modDeps) {
        const depMod = deps.findDepMod(dep);
        if (!depMod || !depMod.active) {
          depProblems++;
          problemMods.add(mod.displayName || mod.filename);
        }
      }
    }
    if (depProblems > 0) {
      setStatus(t('status.depWarning', { count: depProblems, mods: problemMods.size }), 'error');
    } else {
      setStatus(t('status.ready'));
    }
  }

  function getModsForCategory(catId: string, includeIgnored = false): ModItem[] {
    const ignoredMods = deps.getIgnoredMods();
    const modOrders = deps.getModOrders();
    const catMods = deps.getMods().filter((m) => m.category === catId && (includeIgnored || !ignoredMods.has(m.filename)));
    const orderList = modOrders[catId] || [];

    catMods.sort((a, b) => {
      const ai = orderList.indexOf(a.filename);
      const bi = orderList.indexOf(b.filename);
      if (ai >= 0 && bi >= 0) {
        if (ai !== bi) return ai - bi;
        if (Boolean(a.shadowed) !== Boolean(b.shadowed)) return a.shadowed ? 1 : -1;
        return 0;
      }
      if (ai >= 0) return -1;
      if (bi >= 0) return 1;
      return (a.displayName || a.filename).localeCompare(b.displayName || b.filename);
    });

    return catMods;
  }

  function computeLoadOrder(): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const sorted: Array<{ id: string }> = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    sorted.push({ id: deps.getUncategorizedId() });

    for (const cat of sorted) {
      const catMods = getModsForCategory(cat.id);
      for (const mod of catMods) {
        if (deps.isActiveSlot(mod) && !seen.has(mod.filename)) {
          seen.add(mod.filename);
          result.push(mod.filename);
        }
      }
    }
    return result;
  }

  let lastConfigSaveErrorToastAt = 0;

  async function persistConfig(): Promise<void> {
    const config = deps.getConfig();
    config.categories = deps.getCategories();
    config.modCategories = deps.getModCategories();
    config.modOrders = deps.getModOrders();
    config.modNotes = deps.getModNotes();
    config.modTagDefs = deps.getModTagDefs();
    config.modTags = deps.getModTags();
    config.ignoredMods = [...deps.getIgnoredMods()];
    config.autoIgnoredTools = [...deps.getAutoIgnoredTools()];
    config.duplicatePrimary = deps.getDuplicatePrimary();
    config.duplicateAcknowledged = deps.getDuplicateAcknowledged();
    config.uncategorizedPinned = deps.getUncategorizedPinned();
    config.pinnedUncatSide = deps.getPinnedUncatSide();
    config.kenshiTheme = document.body.classList.contains('kenshi-theme');
    config.tutorialDismissed = deps.getTutorialDismissed();
    config.hideUncatWarning = deps.getHideUncatWarning();
    config.verticalLayout = deps.getVerticalLayout();
    config.minimizedCategories = [...deps.getMinimizedCategories()];
    config.detailPanelWidth = deps.getDetailPanelWidth();
    config.pinnedPanelWidth = deps.getPinnedPanelWidth();
    const profiles = config.profiles as Record<string, { name: string }> | undefined;
    const activeProfileId = config.activeProfileId as string | undefined;
    if (profiles && activeProfileId && profiles[activeProfileId]) {
      const existing = profiles[activeProfileId];
      profiles[activeProfileId] = deps.profileSnapshot(existing.name, existing) as { name: string };
    }
    try {
      await api()!.saveConfig(config);
    } catch (e: unknown) {
      const now = Date.now();
      if (now - lastConfigSaveErrorToastAt > 10000) {
        lastConfigSaveErrorToastAt = now;
        showToast(t('status.configSaveFailed', { error: String(e) }), 'error');
      }
      throw e;
    }
  }

  const undoStack: UndoSnapshot[] = [];
  const redoStack: UndoSnapshot[] = [];
  const UNDO_LIMIT = 20;
  const undoBtn = document.getElementById('undo-btn') as HTMLButtonElement | null;
  const redoBtn = document.getElementById('redo-btn') as HTMLButtonElement | null;

  function captureUndoSnapshot(): UndoSnapshot {
    return {
      categories: deps.getCategories().map((c) => ({ ...c })),
      modCategories: { ...deps.getModCategories() },
      modOrders: Object.fromEntries(
        Object.entries(deps.getModOrders()).map(([key, list]) => [key, [...list]]),
      ),
      modNotes: { ...deps.getModNotes() },
      modTagDefs: deps.getModTagDefs().map((d) => ({ ...d })),
      modTags: Object.fromEntries(
        Object.entries(deps.getModTags()).map(([fn, list]) => [fn, [...list]]),
      ),
      ignoredMods: [...deps.getIgnoredMods()],
      modState: Object.fromEntries(
        deps.getMods().map((m) => [m.filename, { category: m.category, active: m.active }]),
      ),
    };
  }

  function restoreUndoSnapshot(snapshot: UndoSnapshot): void {
    deps.setCategories(snapshot.categories);
    deps.setModCategories(snapshot.modCategories);
    deps.setModOrders(snapshot.modOrders);
    deps.setModNotes(snapshot.modNotes);
    deps.setModTagDefs(Array.isArray(snapshot.modTagDefs) ? snapshot.modTagDefs.map((d) => ({ ...d })) : []);
    deps.setModTags(
      snapshot.modTags && typeof snapshot.modTags === 'object'
        ? Object.fromEntries(Object.entries(snapshot.modTags).map(([fn, list]) => [fn, [...list]]))
        : {},
    );
    const nextIgnored = new Set(Array.isArray(snapshot.ignoredMods) ? snapshot.ignoredMods : []);
    deps.setIgnoredMods(nextIgnored);
    for (const mod of deps.getMods()) {
      const state = snapshot.modState[mod.filename];
      if (state) {
        mod.category = state.category;
        mod.active = nextIgnored.has(mod.filename) ? false : state.active;
      }
    }
  }

  function updateUndoRedoButtons(): void {
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
  }

  function markConflictsStale(): void {
    if (!deps.getConflictData() || deps.getConflictsStale()) return;
    deps.setConflictsStale(true);
    requestAnimationFrame(() => {
      if (deps.getConflictsStale() && deps.getTabConflicts()?.classList.contains('active')) {
        deps.renderConflictsTab();
      }
    });
  }

  function pushUndo(): void {
    undoStack.push(captureUndoSnapshot());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    updateUndoRedoButtons();
  }

  async function undoLast(): Promise<void> {
    const snapshot = undoStack.pop();
    if (!snapshot) {
      setStatus(t('status.nothingToUndo'));
      updateUndoRedoButtons();
      return;
    }
    redoStack.push(captureUndoSnapshot());
    if (redoStack.length > UNDO_LIMIT) redoStack.shift();
    restoreUndoSnapshot(snapshot);
    markConflictsStale();
    void persistConfig();
    deps.renderColumns();
    updateUndoRedoButtons();
    setStatus(t('status.undone'), 'success');
  }

  async function redoLast(): Promise<void> {
    const snapshot = redoStack.pop();
    if (!snapshot) {
      setStatus(t('status.nothingToRedo'));
      updateUndoRedoButtons();
      return;
    }
    undoStack.push(captureUndoSnapshot());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    restoreUndoSnapshot(snapshot);
    markConflictsStale();
    void persistConfig();
    deps.renderColumns();
    updateUndoRedoButtons();
    setStatus(t('status.redone'), 'success');
  }

  undoBtn?.addEventListener('click', () => { void undoLast(); });
  redoBtn?.addEventListener('click', () => { void redoLast(); });

  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    const isUndo = key === 'z' && !e.shiftKey;
    const isRedo = (key === 'y' && !e.shiftKey) || (key === 'z' && e.shiftKey);
    if (!isUndo && !isRedo) return;
    const target = e.target as HTMLElement | null;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) {
      return;
    }
    e.preventDefault();
    if (isUndo) void undoLast();
    else void redoLast();
  });

  function getAllModsVisualOrder(): string[] {
    const sorted: Array<{ id: string }> = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    sorted.push({ id: deps.getUncategorizedId() });
    const ordered: string[] = [];
    for (const cat of sorted) {
      for (const m of getModsForCategory(cat.id)) {
        ordered.push(m.filename);
      }
    }
    return ordered;
  }

  function getVisibleModsInCategory(catId: string): ModItem[] {
    const boardFilter = deps.getBoardFilter();
    const showIgnored = boardFilter === 'ignored';
    let list = getModsForCategory(catId, showIgnored);
    if (deps.getActiveOnlyFilter() && !showIgnored) {
      list = list.filter((m) => m.active);
    }
    if (boardFilter !== 'all') {
      const ctx = deps.getBoardFilterContext();
      list = list.filter((m) => modMatchesFacet(m, boardFilter, ctx));
    }
    // Mirror the board column rendering (board.ts createColumn): the tag
    // filter hides cards, so range/Ctrl+A selection must not include them.
    const activeTagFilter = deps.getActiveTagFilter();
    if (activeTagFilter) {
      const modTagsMap = deps.getModTags();
      list = list.filter((m) => modMatchesTag(m, activeTagFilter, modTagsMap));
    }
    const pinnedInput = document.querySelector('#pinned-uncat-panel .pinned-search-input') as HTMLInputElement | null;
    const pinnedQuery = (deps.getUncategorizedPinned() && catId === deps.getUncategorizedId())
      ? (pinnedInput?.value || '').trim().toLowerCase()
      : '';
    const query = pinnedQuery || (deps.getGlobalSearchInput()?.value || '').trim().toLowerCase();
    if (query) {
      const modNotes = deps.getModNotes();
      list = list.filter((m) => modMatchesQuery(m, query, modNotes, pinnedQuery ? 'all' : deps.getSearchScope()));
    }
    return list;
  }

  function getSelectedPrimaryMods(): ModItem[] {
    const selectedMods = deps.getSelectedMods();
    return dedupePrimaryMods(deps.getMods().filter((m) => selectedMods.has(m.filename)));
  }

  function syncModCategories(): void {
    markConflictsStale();
    const UNCATEGORIZED = deps.getUncategorizedId();
    const nextModCategories: Record<string, string> = {};
    for (const mod of deps.getMods()) {
      if (mod.category && mod.category !== UNCATEGORIZED) {
        nextModCategories[mod.filename] = mod.category;
      }
    }
    deps.setModCategories(nextModCategories);
    const modOrders = deps.getModOrders();
    const sorted: Array<{ id: string }> = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    sorted.push({ id: UNCATEGORIZED });
    for (const cat of sorted) {
      const catMods = getModsForCategory(cat.id);
      modOrders[cat.id] = [...new Set(catMods.map((m) => m.filename))];
    }
  }

  function setModsActiveBulk(targetMods: ModItem[], turnOn: boolean): number {
    const ignoredMods = deps.getIgnoredMods();
    const uniqueTargets = dedupePrimaryMods(targetMods)
      .filter((m) => !m.shadowed && !ignoredMods.has(m.filename));
    if (uniqueTargets.length === 0) return 0;
    const filenames = uniqueTargets.map((m) => m.filename);
    const wouldChange = uniqueTargets.some((m) => Boolean(m.active) !== Boolean(turnOn));
    if (!wouldChange) return 0;

    pushUndo();
    const { changedCount } = applyBulkActiveState(deps.getMods(), filenames, turnOn);
    syncModCategories();
    void persistConfig();
    deps.renderColumns();
    setStatus(t(turnOn ? 'status.enabledMods' : 'status.disabledMods', { count: changedCount }), 'success');
    return changedCount;
  }

  function setModsIgnoredBulk(targetMods: ModItem[], shouldIgnore: boolean): number {
    const ignoredMods = deps.getIgnoredMods();
    const selectedMods = deps.getSelectedMods();
    const uniqueTargets = dedupePrimaryMods(targetMods);
    const changed = uniqueTargets.filter((m) => ignoredMods.has(m.filename) !== Boolean(shouldIgnore));
    if (changed.length === 0) return 0;

    pushUndo();
    for (const mod of changed) {
      if (shouldIgnore) {
        ignoredMods.add(mod.filename);
        deps.setModActive(mod.filename, false);
        selectedMods.delete(mod.filename);
        if (deps.getSelectedMod()?.filename === mod.filename) deps.setSelectedMod(null);
      } else {
        ignoredMods.delete(mod.filename);
      }
    }
    if (!shouldIgnore && ignoredMods.size === 0 && deps.getBoardFilter() === 'ignored') {
      deps.setBoardFilter('all');
      deps.updateBoardFilterUI();
    }
    markConflictsStale();
    syncModCategories();
    void persistConfig();
    deps.renderColumns();
    setStatus(
      t(shouldIgnore ? 'status.ignoredMods' : 'status.restoredMods', { count: changed.length }),
      'success',
    );
    return changed.length;
  }

  function toggleSelectedModsActive(): number {
    if (deps.getSelectedMods().size === 1 && deps.getSelectedMod()?.shadowed) {
      return 0;
    }
    const selected = getSelectedPrimaryMods();
    const target = decideBulkToggleTarget(selected, deps.getIgnoredMods());
    if (target === null) return 0;
    return setModsActiveBulk(selected, target);
  }

  function moveModsBulkToCategory(targetMods: ModItem[], catId: string): void {
    const uniqueTargets = dedupePrimaryMods(targetMods);
    if (uniqueTargets.length === 0) return;

    pushUndo();
    for (const m of uniqueTargets) {
      deps.moveMod(m, catId, null, true);
    }
    syncModCategories();
    void persistConfig();
    deps.getSelectedMods().clear();
    deps.setSelectedMod(null);
    deps.setLastClickedMod(null);
    deps.renderColumns();

    const UNCATEGORIZED = deps.getUncategorizedId();
    const catObj = catId === UNCATEGORIZED
      ? { id: UNCATEGORIZED, name: 'Uncategorized' }
      : deps.getCategories().find((c) => c.id === catId);
    const label = catObj ? categoryLabel(catObj) : catId;
    setStatus(t('status.movedMods', { count: uniqueTargets.length, category: label }), 'success');
  }

  function clearMultiSelection(): void {
    deps.getSelectedMods().clear();
    deps.setSelectedMod(null);
    deps.setLastClickedMod(null);
    deps.renderColumns();
  }

  function selectAllVisibleInCategory(catId: string | null): void {
    const UNCATEGORIZED = deps.getUncategorizedId();
    const visible = catId
      ? getVisibleModsInCategory(catId)
      : [...deps.getCategories().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((c) => c.id), UNCATEGORIZED]
        .flatMap((cid) => getVisibleModsInCategory(cid));
    const unique = dedupePrimaryMods(visible);
    const selectedMods = deps.getSelectedMods();
    selectedMods.clear();
    for (const m of unique) {
      selectedMods.add(m.filename);
    }
    deps.setSelectedMod(unique[0] || null);
    deps.setLastClickedMod(unique[unique.length - 1] || null);
    deps.clearDetailBackStack();
    deps.renderColumns();
    if (unique.length > 0) {
      setStatus(t('status.selectedMods', { count: unique.length }), 'success');
    }
  }

  function navigateSelectionByKey(direction: KeyboardNavDirection, extendRange = false): boolean {
    const minimized = deps.getMinimizedCategories();
    const visualCatIds = buildVisualCategoryOrder(
      deps.getCategories(),
      deps.getUncategorizedId(),
      deps.getUncategorizedPinned(),
      deps.getPinnedUncatSide(),
    ).filter((catId) => !minimized.has(catId));

    const columns = visualCatIds.map((catId) => ({
      catId,
      mods: getVisibleModsInCategory(catId),
    }));

    const target = computeKeyboardNavTarget(columns, deps.getSelectedMod(), direction);
    if (!target) return false;

    const selectedMods = deps.getSelectedMods();
    if (extendRange) {
      const anchor = deps.getLastClickedMod();
      const visibleFilenames = [...new Set(getVisibleModsInCategory(target.catId).map((m) => m.filename))];
      if (anchor && visibleFilenames.includes(anchor.filename)) {
        const range = computeShiftRange(
          visibleFilenames,
          anchor.filename,
          target.mod.filename,
          selectedMods,
          false,
        );
        selectedMods.clear();
        for (const fn of range) selectedMods.add(fn);
        deps.setSelectedMod(target.mod);
      } else {
        selectedMods.clear();
        selectedMods.add(target.mod.filename);
        deps.setSelectedMod(target.mod);
        deps.setLastClickedMod(target.mod);
      }
    } else {
      selectedMods.clear();
      selectedMods.add(target.mod.filename);
      deps.setSelectedMod(target.mod);
      deps.setLastClickedMod(target.mod);
    }

    if (deps.syncSelectionVisuals) {
      deps.syncSelectionVisuals({ deferModpage: true });
    } else {
      deps.clearDetailBackStack();
      deps.renderColumns();
    }
    deps.scrollSelectedCardIntoView?.(target.mod);
    return true;
  }

  const KEY_TO_NAV_DIRECTION: Record<string, KeyboardNavDirection> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    Home: 'home',
    End: 'end',
  };

  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const contextMenu = deps.getContextMenu();
    const modContextMenu = deps.getModContextMenu();
    const menuOpen = Boolean(
      (contextMenu && !contextMenu.classList.contains('hidden'))
      || (modContextMenu && !modContextMenu.classList.contains('hidden')),
    );
    const overlayMenuOpen = menuOpen
      || Boolean(document.querySelector(
        '.dropdown:not(.hidden), #board-filter-popover:not(.hidden), #uncat-warning-popover:not(.hidden)',
      ));
    const isCardCheckbox = Boolean(
      target instanceof HTMLInputElement
      && target.type === 'checkbox'
      && target.closest('.card-checkbox'),
    );

    const action = classifyBoardKeydown({
      mainHidden: Boolean(deps.getMainScreen()?.classList.contains('hidden')),
      modalOpen: Boolean(document.querySelector('.modal-overlay:not(.hidden), .dynamic-modal-overlay')),
      overlayMenuOpen,
      tagName: target?.tagName || '',
      inputType: target instanceof HTMLInputElement ? target.type : undefined,
      isCardCheckbox,
      isContentEditable: Boolean(target?.isContentEditable),
      role: target?.getAttribute('role') || null,
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
    });

    if (action === 'none') return;

    if (action === 'escape') {
      if (menuOpen) {
        e.preventDefault();
        deps.hideContextMenu();
        return;
      }
      if (deps.getSelectedMods().size > 1) {
        e.preventDefault();
        clearMultiSelection();
      }
      return;
    }

    if (action === 'select-all') {
      e.preventDefault();
      const targetCat = deps.getLastClickedMod()?.category || deps.getSelectedMod()?.category || null;
      selectAllVisibleInCategory(targetCat);
      return;
    }

    if (action === 'nav') {
      const dir = KEY_TO_NAV_DIRECTION[e.key];
      if (!dir) return;
      if (isCardCheckbox && target instanceof HTMLInputElement) {
        target.blur();
      }
      e.preventDefault();
      navigateSelectionByKey(dir, Boolean(e.shiftKey));
      return;
    }

    if (action === 'toggle-active' && deps.getSelectedMods().size > 0) {
      e.preventDefault();
      toggleSelectedModsActive();
      requestAnimationFrame(() => {
        deps.scrollSelectedCardIntoView?.(deps.getSelectedMod());
      });
    }
  });

  return {
    showToast,
    setStatus,
    setBusy,
    clearBusy,
    updateDepStatus,
    computeLoadOrder,
    categoryLabel,
    getModsForCategory,
    generateId,
    randomColor,
    persistConfig,
    undoStack,
    redoStack,
    updateUndoRedoButtons,
    markConflictsStale,
    pushUndo,
    undoLast,
    redoLast,
    getAllModsVisualOrder,
    getVisibleModsInCategory,
    getSelectedPrimaryMods,
    setModsActiveBulk,
    setModsIgnoredBulk,
    toggleSelectedModsActive,
    moveModsBulkToCategory,
    clearMultiSelection,
    selectAllVisibleInCategory,
    navigateSelectionByKey,
    syncModCategories,
  };
}
