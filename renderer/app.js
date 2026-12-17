// Project links — kept in one place so a rename never leaves stale URLs behind.
const REPO_URL = 'https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus';
const RELEASES_URL = `${REPO_URL}/releases/latest`;

// State
let mods = [];
let selectedMod = null;
let config = null;
let categories = []; // { id, name, color, order }
let modCategories = {}; // filename -> categoryId
let modOrders = {}; // categoryId -> [filename, ...]
let modNotes = {}; // filename -> free-text note ("load above X, below Y")
let ignoredMods = new Set(); // filenames excluded from management & mods.cfg
let autoIgnoredTools = new Set(); // lowercase filenames already auto-ignored once
let contextTarget = null; // category id for context menu
let verticalLayout = false;
let lastSavedLoadOrder = null; // last mods.cfg active mod list known on disk
let closePromptOpen = false;
let conflictData = null; // { modConflicts, totalConflicts, parseErrors }
let conflictsStale = false; // load order changed since the last conflict scan
let selectedMods = new Set(); // multi-select filenames
let lastClickedMod = null; // for shift-click range select
let uncategorizedPinned = false;
let pinnedUncatSide = 'left';
let activeOnlyFilter = false;
let boardFilter = 'all';
let searchScope = 'all';
let detailPanelWidth = null;
let pinnedPanelWidth = null;
let tutorialDismissed = false;
let hideUncatWarning = false;
let uncatWarningDismissedSession = false;
let minimizedCategories = new Set();
const DEFAULT_MAP_ZOOM_SPEED = 0.1;       // half of the original 0.2 per wheel notch
const DEFAULT_COLUMN_SCROLL_SPEED = 0.5;  // half of the original 1.0x deltaY
let mapZoomSpeed = DEFAULT_MAP_ZOOM_SPEED;
let columnScrollSpeed = DEFAULT_COLUMN_SCROLL_SPEED;
let uiScale = 1;
let columnWidth = 175;
let justMovedMods = new Set();
let linkedMods = new Set(); // steam mods with active symlinks in game folder
let reKenshiJunctionMods = new Set(); // steam mods with RE_Kenshi.json linked via NTFS junction
// filename (lowercase) -> filePath the user chose when several folders ship the
// same .mod filename. Sent to discovery so the chosen copy is the shadowing
// winner across restarts.
let duplicatePrimary = {};
// duplicateGroup -> primary filePath the user chose to keep as-is. Lets the
// health badge stop nagging once the duplicate situation is understood.
let duplicateAcknowledged = {};

const UNCATEGORIZED = 'uncategorized';

// Resolve a dependency name to an installed mod. Exact filename matches win
// over substring matches ("Lib.mod" must not resolve to "MyLib.mod"); the
// substring fallback keeps bare names working (dep "Hats" -> "Hats.mod").
// See dependencyPool in selection-helpers.js.
function findDepMod(dep) {
  return window.BeepSelection.resolveDependencyMod(mods, dep, isActiveSlot);
}

// Check if a dependency is satisfied. Only the resolved mod counts, and only
// while active: an unrelated substring match being active does not satisfy it.
function isDepInstalled(dep, activeOnly = true) {
  const depMod = findDepMod(dep);
  if (!depMod) return false;
  return !activeOnly || Boolean(depMod.active);
}

// ===== Shared Async Re-entry Guard =====

async function withBusyButton(btn, fn) {
  if (btn && btn.dataset.busyLock === '1') return;
  if (btn) {
    btn.dataset.busyLock = '1';
    btn.disabled = true;
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      delete btn.dataset.busyLock;
      btn.disabled = false;
    }
  }
}

// ===== Modal Prompt (replaces window.prompt) =====

function showInputModal(title, defaultValue) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('input-modal');
    const input = document.getElementById('input-modal-input');
    const okBtn = document.getElementById('input-modal-ok');
    const cancelBtn = document.getElementById('input-modal-cancel');
    const titleEl = document.getElementById('input-modal-title');
    const prevFocus = document.activeElement;

    titleEl.textContent = title;
    input.value = defaultValue || '';
    overlay.classList.remove('hidden');
    input.focus();
    input.select();

    function cleanup() {
      overlay.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      input.removeEventListener('keydown', onInputKey);
      overlay.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onDocKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    }

    function onOk() {
      cleanup();
      resolve(input.value);
    }

    function onCancel() {
      cleanup();
      resolve(null);
    }

    function onBackdrop(e) {
      if (e.target === overlay) onCancel();
    }

    function onInputKey(e) {
      if (e.key === 'Enter') onOk();
    }

    function onDocKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', onInputKey);
    overlay.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onDocKey);
  });
}

function showConfirmModal(title, danger = false, opts = null) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('input-modal');
    const input = document.getElementById('input-modal-input');
    const okBtn = document.getElementById('input-modal-ok');
    const cancelBtn = document.getElementById('input-modal-cancel');
    const extraBtn = document.getElementById('input-modal-extra');
    const titleEl = document.getElementById('input-modal-title');
    const prevFocus = document.activeElement;

    const prevOkText = okBtn.textContent;
    const prevCancelText = cancelBtn.textContent;

    titleEl.textContent = title;
    input.classList.add('hidden');
    if (opts?.confirmLabel) okBtn.textContent = opts.confirmLabel;
    if (opts?.cancelLabel) cancelBtn.textContent = opts.cancelLabel;

    const hasExtra = Boolean(opts?.extraLabel && extraBtn);
    if (extraBtn) {
      extraBtn.classList.toggle('hidden', !hasExtra);
      extraBtn.textContent = hasExtra ? opts.extraLabel : '';
      extraBtn.classList.toggle('btn-danger', Boolean(opts?.extraDanger));
    }

    overlay.classList.remove('hidden');
    // Destructive actions get a red confirm button: "Cancel" and "Delete" must not
    // look equally inviting.
    okBtn.classList.toggle('btn-danger', Boolean(danger));
    (danger ? cancelBtn : okBtn).focus();

    function cleanup() {
      overlay.classList.add('hidden');
      input.classList.remove('hidden');
      okBtn.classList.remove('btn-danger');
      okBtn.textContent = prevOkText;
      cancelBtn.textContent = prevCancelText;
      if (extraBtn) {
        extraBtn.classList.add('hidden');
        extraBtn.classList.remove('btn-danger');
        extraBtn.textContent = '';
        extraBtn.removeEventListener('click', onExtra);
      }
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    }

    function onOk() { cleanup(); resolve(true); }
    function onCancel() { cleanup(); resolve(false); }
    function onExtra() { cleanup(); resolve('extra'); }
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    if (hasExtra) extraBtn.addEventListener('click', onExtra);
    document.addEventListener('keydown', onKey);
  });
}

// DOM refs
const setupScreen = document.getElementById('setup-screen');
const mainScreen = document.getElementById('main-screen');
const gamePathInput = document.getElementById('game-path-input');
const steamPathInput = document.getElementById('steam-path-input');
const gamePathBtn = document.getElementById('game-path-btn');
const steamPathBtn = document.getElementById('steam-path-btn');
const continueBtn = document.getElementById('setup-continue-btn');
const columnsContainer = document.getElementById('category-columns');
const modCount = document.getElementById('mod-count');
const statusBar = document.getElementById('status-bar');
const refreshBtn = document.getElementById('refresh-btn');
const saveBtn = document.getElementById('save-btn');
const detailPanel = document.getElementById('detail-panel');
const detailContent = document.getElementById('detail-content');
const addCategoryBtn = document.getElementById('add-category-btn');
const contextMenu = document.getElementById('context-menu');
const colorPicker = document.getElementById('color-picker');

// ===== Setup Screen =====

const autoDetectBtn = document.getElementById('auto-detect-btn');
const autoDetectStatus = document.getElementById('auto-detect-status');

async function autoDetect() {
  autoDetectStatus.textContent = t('detect.searching');
  autoDetectStatus.className = 'auto-detect-status';
  autoDetectBtn.disabled = true;
  try {
    const result = await window.api.detectSteam();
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

autoDetectBtn.addEventListener('click', autoDetect);

gamePathBtn.addEventListener('click', async () => {
  const folder = await window.api.pickFolder();
  if (folder) { gamePathInput.value = folder; updateContinueBtn(); }
});

steamPathBtn.addEventListener('click', async () => {
  const folder = await window.api.pickFolder();
  if (folder) steamPathInput.value = folder;
});

document.getElementById('steam-path-clear-btn').addEventListener('click', () => {
  steamPathInput.value = '';
});

const gamePathWarning = document.getElementById('game-path-warning');

async function validateSetupGamePath() {
  if (!gamePathWarning) return;
  const val = (gamePathInput?.value || '').trim();
  if (!val || !window.api?.validateGamePath) {
    gamePathWarning.classList.add('hidden');
    gamePathWarning.innerHTML = '';
    return;
  }
  try {
    const res = await window.api.validateGamePath(val);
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
        gamePathInput.value = res.suggestedParent;
        updateContinueBtn();
      });
      gamePathWarning.appendChild(fixBtn);
    }
    gamePathWarning.classList.remove('hidden');
  } catch {
    gamePathWarning.classList.add('hidden');
  }
}

function updateContinueBtn() {
  continueBtn.disabled = !gamePathInput.value;
  validateSetupGamePath();
}

continueBtn.addEventListener('click', async () => {
  config.gamePath = gamePathInput.value;
  config.steamModsPath = steamPathInput.value || '';
  if (!config.pinDefaultApplied) {
    uncategorizedPinned = true;
    config.pinDefaultApplied = true;
    pinUncatBtn.classList.add('btn-pinned-active');
    pinUncatBtn.textContent = t('toolbar.unpinUncat');
  }
  await persistConfig();
  await initProfiles();
  showMainScreen();
});

// ===== Main Screen =====

async function showMainScreen() {
  setupScreen.classList.add('hidden');
  mainScreen.classList.remove('hidden');
  await loadMods();
  await finishPendingDuplicateSwitch();
}

// A duplicate switch that needed elevation is completed on the next start,
// when the relaunched process holds the symlink privilege.
async function finishPendingDuplicateSwitch() {
  const pending = config.pendingDuplicateSwitch;
  if (!pending || !pending.gamePath || !pending.filename || !pending.filePath) return;
  try {
    const result = await window.api.setDuplicatePrimary(pending);
    if (result.ok) {
      if (pending.duplicateGroup) {
        duplicateAcknowledged[pending.duplicateGroup] = pending.filePath;
      }
      delete config.pendingDuplicateSwitch;
      await persistConfig();
      await loadMods();
      setStatus(t('status.duplicateSwitched', {
        name: pending.filename.replace(/\.mod$/i, ''),
      }), 'success');
    } else if (result.needsAdmin) {
      // Still not elevated (UAC declined, or started normally later):
      // roll back instead of retrying and erroring on every startup.
      const key = pending.filename.toLowerCase();
      if (pending.previousPrimary === undefined) delete duplicatePrimary[key];
      else duplicatePrimary[key] = pending.previousPrimary;
      delete config.pendingDuplicateSwitch;
      await persistConfig();
      setStatus(t('status.duplicateNeedsAdmin'), 'error');
    } else {
      const key = pending.filename.toLowerCase();
      if (pending.previousPrimary === undefined) delete duplicatePrimary[key];
      else duplicatePrimary[key] = pending.previousPrimary;
      delete config.pendingDuplicateSwitch;
      await persistConfig();
      setStatus(result.localCopy
        ? t('status.duplicateLocalCopy')
        : t('status.duplicateSwitchError', { error: result.error || '' }), 'error');
    }
  } catch (err) {
    setStatus(t('status.duplicateSwitchError', { error: err.message }), 'error');
  }
}

async function loadMods() {
  const previousSelection = selectedMod ? selectedMod.filename : null;
  const previousMulti = [...selectedMods];
  setBusy(t('status.loading'));
  // Scanning a few hundred mods takes over a second on a cold cache. A bare spinner
  // reads as "frozen" — the column skeleton shows the shape that is coming.
  columnsContainer.classList.add('is-loading');
  try {
    mods = await window.api.discoverMods(config);
    lastSavedLoadOrder = mods
      .filter((m) => !m.shadowed && m.order >= 0)
      .sort((a, b) => a.order - b.order)
      .map((m) => m.filename);
    applyCategoriesToMods();
    sanitizeModOrders();
    applyActiveProfileAfterLoad();

    // Soft-ignore non-game Workshop tool placeholders (e.g. manager's own .mod stub)
    // once on first sight without silently rewriting mods.cfg. If the user later
    // restores one via Filter -> Ignored, autoIgnoredTools prevents re-ignoring it.
    let autoIgnoredAdded = false;
    let autoIgnoredActiveCount = 0;
    for (const mod of mods) {
      if (!mod.isToolPlaceholder) continue;
      const lower = mod.filename.toLowerCase();
      if (autoIgnoredTools.has(lower)) continue;
      autoIgnoredTools.add(lower);
      autoIgnoredAdded = true;
      if (!ignoredMods.has(mod.filename)) {
        if (mod.active && !mod.shadowed) autoIgnoredActiveCount += 1;
        ignoredMods.add(mod.filename);
      }
    }
    for (const mod of mods) {
      if (ignoredMods.has(mod.filename)) mod.active = false;
    }
    if (autoIgnoredAdded) {
      persistConfig().catch(() => {});
    }

    // The mod set may have changed on disk — drop cached conflict results so the
    // next scan reflects reality (asset files can change without the .mod changing).
    if (typeof window.api.invalidateConflictCache === 'function') {
      window.api.invalidateConflictCache().catch(() => {});
    }

    // Check symlink status for steam mods
    const steamMods = mods.filter(m => m.source === 'steam');
    if (steamMods.length > 0 && config.gamePath) {
      try {
        const linkResult = await window.api.checkModLinks({
          gamePath: config.gamePath,
          steamMods: steamMods.map(m => ({ filename: m.filename, filePath: m.filePath }))
        });
        linkedMods = new Set(linkResult.linkedMods);
        reKenshiJunctionMods = new Set(linkResult.reKenshiJunctions || []);
      } catch {
        linkedMods.clear();
        reKenshiJunctionMods.clear();
      }
    } else {
      linkedMods.clear();
      reKenshiJunctionMods.clear();
    }

    // Preserve mods.cfg load order for uncategorized mods on first load
    if (!modOrders[UNCATEGORIZED] || modOrders[UNCATEGORIZED].length === 0) {
      const uncatMods = mods.filter((m) => m.category === UNCATEGORIZED);
      // Sort by mods.cfg order (active mods first in load order, then inactive)
      uncatMods.sort((a, b) => {
        if (a.order >= 0 && b.order >= 0) return a.order - b.order;
        if (a.order >= 0) return -1;
        if (b.order >= 0) return 1;
        return a.displayName.localeCompare(b.displayName);
      });
      modOrders[UNCATEGORIZED] = uncatMods.map((m) => m.filename);
    }

    // Keep the current selection across a refresh when the mod still exists.
    // Prefer the loaded copy when the filename is duplicated.
    selectedMod = previousSelection
      ? (mods.find((m) => m.filename === previousSelection && !m.shadowed)
        || mods.find((m) => m.filename === previousSelection)
        || null)
      : null;
    selectedMods = new Set(previousMulti.filter((fn) => mods.some((m) => m.filename === fn)));
    renderColumns();
    updateSaveStateUI();

    updateDepStatus();
    if (autoIgnoredActiveCount > 0) {
      setStatus(t('status.autoIgnoredToolActive', { count: autoIgnoredActiveCount }), 'info');
    }
  } catch (err) {
    setStatus(t('status.loadError', { error: err.message }), 'error');
  } finally {
    columnsContainer.classList.remove('is-loading');
  }
}

function applyCategoriesToMods() {
  for (const mod of mods) {
    const catId = modCategories[mod.filename];
    if (catId && (catId === UNCATEGORIZED || categories.find((c) => c.id === catId))) {
      mod.category = catId;
    } else {
      mod.category = UNCATEGORIZED;
    }
  }
}

// A filename can only live in one column: it is the key used by mods.cfg, the
// per-mod category map and every order list. Older configs may still list the
// same file under several categories (for example after two Workshop items
// shipping the same .mod were discovered); keep the occurrence that matches the
// mod's current category and drop the rest.
function sanitizeModOrders() {
  // One entry per list, even when two copies of a mod are shown side by side.
  for (const [catId, list] of Object.entries(modOrders)) {
    const unique = [...new Set(list)];
    if (unique.length !== list.length) modOrders[catId] = unique;
  }

  const categoryOf = new Map(mods.map((m) => [m.filename, m.category]));
  const owners = new Map();
  for (const [catId, list] of Object.entries(modOrders)) {
    for (const filename of list) {
      if (!categoryOf.has(filename)) continue; // mod not installed right now
      if (!owners.has(filename)) owners.set(filename, []);
      owners.get(filename).push(catId);
    }
  }
  for (const [filename, catIds] of owners) {
    if (catIds.length < 2) continue;
    const preferred = categoryOf.get(filename);
    const keep = catIds.includes(preferred) ? preferred : catIds[0];
    for (const catId of catIds) {
      if (catId !== keep) {
        modOrders[catId] = modOrders[catId].filter((f) => f !== filename);
      }
    }
  }
}

// Duplicate copies share a filename, so they share one load-order slot and one
// category. Keep every copy in the same column as the persisted mapping.
function syncDuplicateCategories() {
  for (const mod of mods) {
    if (!mod.duplicateGroup) continue;
    const catId = modCategories[mod.filename];
    mod.category = catId && (catId === UNCATEGORIZED || categories.find((c) => c.id === catId))
      ? catId
      : UNCATEGORIZED;
  }
}

function isModIgnored(modOrFilename) {
  const fn = typeof modOrFilename === 'string' ? modOrFilename : modOrFilename?.filename;
  return Boolean(fn && ignoredMods.has(fn));
}

// Only the non-shadowed copy of a duplicated filename is actually loaded;
// shadowed copies are listed for transparency but never count as enabled.
function isActiveSlot(mod) {
  return !!mod.active && !mod.shadowed && !ignoredMods.has(mod.filename);
}

function activePrimaryMods() {
  return mods.filter(isActiveSlot);
}

// Duplicate copies are separate cards but one mod slot.
function uniqueModCount() {
  return new Set(mods.filter((m) => !ignoredMods.has(m.filename)).map((m) => m.filename)).size;
}

// Enabled state belongs to the filename (mods.cfg), so every copy of a
// duplicated mod flips together.
function setModActive(filename, active) {
  const targetActive = Boolean(active) && !ignoredMods.has(filename);
  for (const mod of mods) {
    if (mod.filename === filename) mod.active = targetActive;
  }
}

refreshBtn.addEventListener('click', () => withBusyButton(refreshBtn, loadMods));

// Global search & multi-facet filter across categories (with pinned fallback)
const globalSearchInput = document.getElementById('global-search-input');
const globalSearchClearBtn = document.getElementById('global-search-clear');
const searchHiddenHintBtn = document.getElementById('search-hidden-hint');
const boardFilterWrap = document.getElementById('board-filter-wrap');
const boardFilterBtn = document.getElementById('board-filter-btn');
const boardFilterLabel = document.getElementById('board-filter-label');
const boardFilterPopover = document.getElementById('board-filter-popover');
const collapseAllBtn = document.getElementById('collapse-all-btn');

const SEARCH_SCOPE_OPTIONS = [
  { id: 'all', key: 'filter.scopeAll', placeholderKey: 'search.placeholder' },
  { id: 'name', key: 'filter.scopeName', placeholderKey: 'search.placeholderName' },
  { id: 'author', key: 'filter.scopeAuthor', placeholderKey: 'search.placeholderAuthor' },
  { id: 'note', key: 'filter.scopeNote', placeholderKey: 'search.placeholderNote' },
  { id: 'filename', key: 'filter.scopeFilename', placeholderKey: 'search.placeholderFilename' },
];

const BOARD_FACET_OPTIONS = [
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

function getBoardFilterContext() {
  const report = dependencyReport();
  const depIssueFilenames = new Set(
    (report.problems || [])
      .flatMap((row) => [row.mod?.filename, row.depMod?.filename])
      .filter(Boolean),
  );
  const conflictFilenames = new Set(Object.keys(conflictData?.modConflicts || {}));
  const updatedWorkshopIds = new Set(
    (pendingWorkshopUpdates || []).map((u) => u.id).filter(Boolean),
  );
  return { depIssueFilenames, conflictFilenames, updatedWorkshopIds, getWorkshopId, modNotes, ignoredMods };
}

function updateCollapseAllBtn() {
  if (!collapseAllBtn) return;
  const anyExpanded = categories.some((c) => !minimizedCategories.has(c.id))
    || (!uncategorizedPinned && !minimizedCategories.has(UNCATEGORIZED));
  collapseAllBtn.textContent = anyExpanded ? '\u25BE' : '\u25B8';
  const label = anyExpanded ? t('toolbar.collapseAll') : t('toolbar.expandAll');
  collapseAllBtn.title = label;
  collapseAllBtn.setAttribute('aria-label', label);
}

collapseAllBtn?.addEventListener('click', () => {
  const anyExpanded = categories.some((c) => !minimizedCategories.has(c.id))
    || (!uncategorizedPinned && !minimizedCategories.has(UNCATEGORIZED));
  if (anyExpanded) {
    for (const c of categories) minimizedCategories.add(c.id);
    if (!uncategorizedPinned) minimizedCategories.add(UNCATEGORIZED);
  } else {
    minimizedCategories.clear();
  }
  updateCollapseAllBtn();
  persistConfig();
  renderColumns();
});

function closeBoardFilterPopover() {
  boardFilterPopover?.classList.add('hidden');
  boardFilterBtn?.setAttribute('aria-expanded', 'false');
}

function updateBoardFilterUI() {
  const scopeMeta = SEARCH_SCOPE_OPTIONS.find((s) => s.id === searchScope) || SEARCH_SCOPE_OPTIONS[0];
  const facetMeta = BOARD_FACET_OPTIONS.find((f) => f.id === boardFilter) || BOARD_FACET_OPTIONS[0];

  if (globalSearchInput) {
    globalSearchInput.placeholder = t(scopeMeta.placeholderKey);
  }

  const activeParts = [];
  if (searchScope !== 'all') activeParts.push(t(scopeMeta.key));
  if (boardFilter !== 'all') activeParts.push(t(facetMeta.key));

  const isFiltered = activeParts.length > 0;
  boardFilterBtn?.classList.toggle('filter-active', isFiltered);
  if (boardFilterLabel) {
    boardFilterLabel.textContent = isFiltered
      ? `${t('filter.button')} · ${activeParts.join(' / ')}`
      : t('filter.button');
  }
}

function renderBoardFilterPopover() {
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
    chip.className = 'filter-chip' + (searchScope === opt.id ? ' active' : '');
    chip.dataset.scope = opt.id;
    chip.textContent = t(opt.key);
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      searchScope = opt.id;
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
  const primaryMods = window.BeepSelection.dedupePrimaryMods(mods);
  const facetList = document.createElement('div');
  facetList.className = 'filter-facet-list';

  const ignoredCount = primaryMods.filter((m) => ignoredMods.has(m.filename)).length;
  const managedPrimaryCount = primaryMods.length - ignoredCount;

  for (const opt of BOARD_FACET_OPTIONS) {
    if (opt.id === 'ignored' && ignoredCount === 0 && boardFilter !== 'ignored') continue;

    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'filter-facet-item' + (boardFilter === opt.id ? ' active' : '');
    item.dataset.facet = opt.id;

    const lbl = document.createElement('span');
    lbl.textContent = t(opt.key);

    const cnt = document.createElement('span');
    cnt.className = 'filter-facet-count';
    const matches = opt.id === 'all'
      ? managedPrimaryCount
      : primaryMods.filter((m) => window.BeepSelection.modMatchesFacet(m, opt.id, ctx)).length;
    cnt.textContent = String(matches);

    item.append(lbl, cnt);
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      boardFilter = opt.id;
      if ((opt.id === 'inactive' || opt.id === 'ignored') && activeOnlyFilter) {
        activeOnlyFilter = false;
        updateActiveOnlyBtn();
      }
      updateBoardFilterUI();
      renderBoardFilterPopover();
      renderColumns();
    });
    facetList.appendChild(item);
  }
  boardFilterPopover.appendChild(facetList);

  if (searchScope !== 'all' || boardFilter !== 'all' || activeOnlyFilter) {
    const footer = document.createElement('div');
    footer.className = 'filter-popover-footer';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'filter-reset-btn';
    resetBtn.textContent = t('filter.reset');
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      searchScope = 'all';
      boardFilter = 'all';
      if (activeOnlyFilter) {
        activeOnlyFilter = false;
        updateActiveOnlyBtn();
      }
      updateBoardFilterUI();
      renderBoardFilterPopover();
      renderColumns();
    });
    footer.appendChild(resetBtn);
    boardFilterPopover.appendChild(footer);
  }
}

boardFilterBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  closeUncatPopover();
  closeDropdowns();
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
  if (boardFilterWrap && !boardFilterWrap.contains(e.target)) {
    closeBoardFilterPopover();
  }
});

function applyGlobalSearchFilter() {
  const rawQuery = globalSearchInput?.value || '';
  const query = rawQuery.trim().toLowerCase();
  if (globalSearchClearBtn) {
    globalSearchClearBtn.classList.toggle('hidden', rawQuery.length === 0);
  }

  const modByFilename = new Map();
  for (const m of mods) {
    if (!modByFilename.has(m.filename) || !m.shadowed) modByFilename.set(m.filename, m);
  }

  const pinnedEl = document.getElementById('pinned-uncat-panel');
  const pinnedQuery = (pinnedEl?.querySelector('.pinned-search-input')?.value || '').trim();

  // Filter mod cards across board (and pinned panel if its local search box is empty)
  document.querySelectorAll('.mod-card').forEach((card) => {
    const inPinned = pinnedEl && pinnedEl.contains(card);
    if (inPinned && pinnedQuery) return;
    const mod = modByFilename.get(card.dataset.filename);
    const matched = mod
      ? window.BeepSelection.modMatchesQuery(mod, query, modNotes, searchScope)
      : (card.querySelector('.card-name')?.textContent || '').toLowerCase().includes(query);
    card.style.display = matched ? '' : 'none';
  });

  // Hide categories with no visible mods while a search query is active
  document.querySelectorAll('#category-columns .category-column').forEach((col) => {
    const visibleCards = col.querySelectorAll('.mod-card:not([style*="display: none"])');
    col.style.display = (query && visibleCards.length === 0) ? 'none' : '';
  });

  // Surface hidden inactive matches when Active Only filter is enabled
  if (searchHiddenHintBtn) {
    if (activeOnlyFilter && query) {
      const hiddenMatches = mods.filter(
        (m) => !m.shadowed && !m.active && window.BeepSelection.modMatchesQuery(m, query, modNotes, searchScope),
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

globalSearchInput.addEventListener('input', applyGlobalSearchFilter);
globalSearchInput.addEventListener('keydown', (e) => {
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
    if (mainScreen?.classList.contains('hidden')) return;
    if (document.querySelector('.modal-overlay:not(.hidden)')) return;
    e.preventDefault();
    globalSearchInput?.focus();
    globalSearchInput?.select();
  }
});

searchHiddenHintBtn?.addEventListener('click', () => {
  activeOnlyFilter = false;
  updateActiveOnlyBtn();
  renderColumns();
  applyGlobalSearchFilter();
});

const settingsBtn = document.getElementById('settings-btn');
settingsBtn.addEventListener('click', () => {
  gamePathInput.value = config.gamePath || '';
  steamPathInput.value = config.steamModsPath || '';
  autoDetectStatus.textContent = '';
  autoDetectStatus.className = 'auto-detect-status';
  updateContinueBtn();
  mainScreen.classList.add('hidden');
  setupScreen.classList.remove('hidden');
});

// Layout toggle
const layoutToggleBtn = document.getElementById('layout-toggle-btn');
layoutToggleBtn.addEventListener('click', () => {
  verticalLayout = !verticalLayout;
  columnsContainer.classList.toggle('vertical', verticalLayout);
  layoutToggleBtn.title = verticalLayout ? t('layout.switchHorizontal') : t('layout.switchVertical');
  persistConfig();
  renderColumns();
});

// Theme toggle
const themeToggleCb = document.getElementById('theme-toggle-cb');
themeToggleCb.addEventListener('change', () => {
  document.body.classList.toggle('kenshi-theme', themeToggleCb.checked);
  persistConfig();
});

// Tutorial modal
const tutorialModal = document.getElementById('tutorial-modal');
const tutorialOkBtn = document.getElementById('tutorial-ok-btn');
const tutorialDismissCb = document.getElementById('tutorial-dismiss-cb');

function closeTutorialModal() {
  tutorialModal?.classList.add('hidden');
}

tutorialOkBtn.addEventListener('click', () => {
  closeTutorialModal();
  if (tutorialDismissCb.checked) {
    tutorialDismissed = true;
    persistConfig();
  }
});

const tutorialShowBtn = document.getElementById('tutorial-show-btn');
tutorialShowBtn.addEventListener('click', () => {
  closeTutorialModal();
  if (tutorialDismissCb.checked) {
    tutorialDismissed = true;
    persistConfig();
  }
  switchTab(tabTutorial);
});

document.getElementById('tutorial-folder-setup-btn').addEventListener('click', () => {
  closeTutorialModal();
  settingsBtn.click();
});

// ===== Toolbar dropdowns =====
// The toolbar had fifteen buttons of equal weight. Everything low-frequency now
// lives in two menus. The items are the original buttons moved into a container,
// so their existing handlers keep working — nothing is re-bound or duplicated.

function closeDropdowns() {
  document.querySelectorAll('.dropdown').forEach((m) => m.classList.add('hidden'));
  document.querySelectorAll('.dropdown-trigger[aria-expanded]').forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
  });
}

function positionDropdown(menu, trigger) {
  const toolbar = document.querySelector('.toolbar');
  if (!toolbar) return;
  const tRect = trigger.getBoundingClientRect();
  const tbRect = toolbar.getBoundingClientRect();
  const left = tRect.left - tbRect.left;
  const maxLeft = tbRect.width - menu.offsetWidth - 10;
  menu.style.left = `${Math.max(8, Math.min(left, maxLeft))}px`;
  menu.style.top = `${Math.round(tRect.bottom - tbRect.top + 4)}px`;
}

function setupDropdown(triggerId, menuId) {
  const trigger = document.getElementById(triggerId);
  const menu = document.getElementById(menuId);
  if (!trigger || !menu) return;

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = menu.classList.contains('hidden');
    closeDropdowns();
    if (!willOpen) return;
    menu.classList.remove('hidden');
    trigger.setAttribute('aria-expanded', 'true');
    positionDropdown(menu, trigger);
  });

  // An item runs its own handler first (bubbling from the button), then closes.
  menu.addEventListener('click', () => closeDropdowns());
}

setupDropdown('ai-sort-menu-btn', 'ai-sort-menu');
setupDropdown('more-menu-btn', 'more-menu');
setupDropdown('profile-menu-btn', 'profile-menu');
document.getElementById('profile-menu-btn').addEventListener('click', renderProfileMenu);

document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element) || !e.target.closest('.dropdown')) closeDropdowns();
});

window.addEventListener('blur', closeDropdowns);

// GitHub link
document.getElementById('github-btn').addEventListener('click', () => {
  window.api.openExternal(REPO_URL);
});

// Create Desktop Shortcut
const createShortcutBtn = document.getElementById('create-shortcut-btn');
if (createShortcutBtn) {
  createShortcutBtn.addEventListener('click', async () => {
    if (!window.api.createDesktopShortcut) return;
    createShortcutBtn.disabled = true;
    try {
      const res = await window.api.createDesktopShortcut();
      if (res && res.success) {
        const msg = t('status.shortcutCreated', { path: res.path || '' });
        setStatus(msg, 'success');
      } else {
        const msg = t('status.shortcutFailed', { error: (res && res.error) || 'Unknown error' });
        setStatus(msg, 'error');
      }
    } catch (err) {
      const msg = t('status.shortcutFailed', { error: err?.message || String(err) });
      setStatus(msg, 'error');
    } finally {
      createShortcutBtn.disabled = false;
    }
  });
}

// Pin Uncategorized toggle
const pinUncatBtn = document.getElementById('pin-uncat-btn');
pinUncatBtn.addEventListener('click', () => {
  uncategorizedPinned = !uncategorizedPinned;
  pinUncatBtn.classList.toggle('btn-pinned-active', uncategorizedPinned);
  pinUncatBtn.textContent = uncategorizedPinned ? t('toolbar.unpinUncat') : t('toolbar.pinUncat');
  persistConfig();
  renderColumns();
});

// Active Only view filter toggle
const activeOnlyBtn = document.getElementById('active-only-btn');
function updateActiveOnlyBtn() {
  if (!activeOnlyBtn) return;
  activeOnlyBtn.classList.toggle('btn-pinned-active', activeOnlyFilter);
  const activeCount = activePrimaryMods().length;
  const totalCount = uniqueModCount();
  activeOnlyBtn.textContent = activeOnlyFilter && totalCount > 0
    ? `${t('toolbar.activeOnly')} (${activeCount}/${totalCount})`
    : t('toolbar.activeOnly');
}
activeOnlyBtn?.addEventListener('click', () => {
  activeOnlyFilter = !activeOnlyFilter;
  if (activeOnlyFilter && (boardFilter === 'inactive' || boardFilter === 'ignored')) {
    boardFilter = 'all';
    updateBoardFilterUI();
  }
  updateActiveOnlyBtn();
  renderColumns();
  applyGlobalSearchFilter();
});

const uncatWarnWrap = document.getElementById('uncat-warning-wrap');
const uncatWarnPill = document.getElementById('uncat-warning-pill');
const uncatWarnPopover = document.getElementById('uncat-warning-popover');

function closeUncatPopover() {
  uncatWarnPopover?.classList.add('hidden');
}

uncatWarnPill?.addEventListener('click', (e) => {
  e.stopPropagation();
  uncatWarnPopover?.classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
  if (!uncatWarnPopover || uncatWarnPopover.classList.contains('hidden')) return;
  if (uncatWarnWrap && !uncatWarnWrap.contains(e.target)) {
    closeUncatPopover();
  }
});

function updateUncatWarningBar() {
  if (!uncatWarnWrap || !uncatWarnPill || !uncatWarnPopover) return;
  const uncatActive = mods.filter((m) => isActiveSlot(m) && m.category === UNCATEGORIZED).length;
  if (categories.length === 0 || uncatActive === 0 || hideUncatWarning || uncatWarningDismissedSession) {
    uncatWarnWrap.classList.add('hidden');
    uncatWarnPopover.classList.add('hidden');
    uncatWarnPopover.innerHTML = '';
    return;
  }

  uncatWarnPill.textContent = `\u26A0 ${t('uncatWarn.pill', { count: uncatActive })}`;
  uncatWarnPopover.innerHTML = '';

  const msg = document.createElement('div');
  msg.textContent = t('uncatWarn.message', { count: uncatActive });

  const actions = document.createElement('div');
  actions.className = 'uncat-popover-actions';

  const quickBtn = document.createElement('button');
  quickBtn.type = 'button';
  quickBtn.className = 'btn btn-small btn-primary';
  quickBtn.textContent = t('uncatWarn.quickSort');
  quickBtn.addEventListener('click', () => {
    closeUncatPopover();
    openQuickSortModal();
  });

  const aiBtn = document.createElement('button');
  aiBtn.type = 'button';
  aiBtn.className = 'btn btn-small btn-ai-sort';
  aiBtn.textContent = `\u2726 ${t('uncatWarn.aiSort')}`;
  aiBtn.addEventListener('click', () => {
    closeUncatPopover();
    aiExportBtn?.click();
  });

  actions.append(quickBtn, aiBtn);

  const dismissRow = document.createElement('div');
  dismissRow.className = 'uncat-popover-dismiss';

  const dismissSession = document.createElement('button');
  dismissSession.type = 'button';
  dismissSession.className = 'uncat-popover-link';
  dismissSession.textContent = t('uncatWarn.dismissNow');
  dismissSession.addEventListener('click', () => {
    uncatWarningDismissedSession = true;
    closeUncatPopover();
    updateUncatWarningBar();
  });

  const dontShow = document.createElement('button');
  dontShow.type = 'button';
  dontShow.className = 'uncat-popover-link';
  dontShow.textContent = t('uncatWarn.dontShowAgain');
  dontShow.addEventListener('click', () => {
    hideUncatWarning = true;
    closeUncatPopover();
    persistConfig();
    updateUncatWarningBar();
  });

  dismissRow.append(dismissSession, dontShow);
  uncatWarnPopover.append(msg, actions, dismissRow);
  uncatWarnWrap.classList.remove('hidden');
}

// ===== Panel Resize =====

const resizeHandle = document.getElementById('panel-resize-handle');
let isResizing = false;

resizeHandle.addEventListener('mousedown', (e) => {
  isResizing = true;
  resizeHandle.classList.add('dragging');
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  document.querySelectorAll('webview').forEach((wv) => wv.style.pointerEvents = 'none');
  e.preventDefault();
});

document.addEventListener('mousemove', (e) => {
  if (!isResizing) return;
  const contentRect = document.querySelector('.content').getBoundingClientRect();
  let newWidth = e.clientX - contentRect.left;
  if (newWidth < 100) newWidth = 100;
  if (newWidth > contentRect.width - 100) newWidth = contentRect.width - 100;
  detailPanel.style.width = newWidth + 'px';
});

document.addEventListener('mouseup', () => {
  if (isResizing) {
    isResizing = false;
    resizeHandle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.querySelectorAll('webview').forEach((wv) => wv.style.pointerEvents = '');
    const parsedW = parseInt(detailPanel.style.width, 10);
    if (Number.isFinite(parsedW) && parsedW >= 100) {
      detailPanelWidth = parsedW;
      persistConfig();
    }
  }
});

// ===== Pinned Panel Resize =====

const pinnedResizeHandle = document.getElementById('pinned-resize-handle');
const pinnedPanel = document.getElementById('pinned-uncat-panel');
let isPinnedResizing = false;

pinnedResizeHandle.addEventListener('mousedown', (e) => {
  isPinnedResizing = true;
  pinnedResizeHandle.classList.add('dragging');
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  document.querySelectorAll('webview').forEach((wv) => wv.style.pointerEvents = 'none');
  e.preventDefault();
});

document.addEventListener('mousemove', (e) => {
  if (!isPinnedResizing) return;
  const panelRect = pinnedPanel.getBoundingClientRect();
  let newWidth = pinnedUncatSide === 'right'
    ? panelRect.right - e.clientX
    : e.clientX - panelRect.left;
  if (newWidth < 150) newWidth = 150;
  if (newWidth > 500) newWidth = 500;
  pinnedPanel.style.width = newWidth + 'px';
});

document.addEventListener('mouseup', () => {
  if (isPinnedResizing) {
    isPinnedResizing = false;
    pinnedResizeHandle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.querySelectorAll('webview').forEach((wv) => wv.style.pointerEvents = '');
    const parsedW = parseInt(pinnedPanel.style.width, 10);
    if (Number.isFinite(parsedW) && parsedW >= 150) {
      pinnedPanelWidth = parsedW;
      persistConfig();
    }
  }
});

// Shift+wheel pans between columns. A plain wheel must reach the column under the
// cursor: hijacking every wheel event made the mod lists impossible to scroll, which
// read as "shift is always held down".
columnsContainer.addEventListener('wheel', (e) => {
  if (verticalLayout) return;
  if (!e.shiftKey) return;
  e.preventDefault();
  columnsContainer.scrollLeft += (e.deltaY || e.deltaX) * columnScrollSpeed;
}, { passive: false });

// ===== Drag Auto-Scroll =====

let dragMouseX = -1;
let dragMouseY = -1;
let dragScrollInterval = null;

function onDragMove(e) {
  dragMouseX = e.clientX;
  dragMouseY = e.clientY;
}

function scrollTick() {
  const edge = 50;
  const speed = 6;
  const x = dragMouseX;
  const y = dragMouseY;

  if (x < 0 || y < 0) return; // no mouse position yet

  // Scroll the columns container
  const rect = columnsContainer.getBoundingClientRect();
  if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
    if (verticalLayout) {
      if (y - rect.top < edge) columnsContainer.scrollTop -= speed;
      else if (rect.bottom - y < edge) columnsContainer.scrollTop += speed;
    } else {
      if (x - rect.left < edge) columnsContainer.scrollLeft -= speed;
      else if (rect.right - x < edge) columnsContainer.scrollLeft += speed;
    }
  }

  // Scroll individual column mod lists
  for (const col of document.querySelectorAll('.column-mods')) {
    const cr = col.getBoundingClientRect();
    if (x >= cr.left && x <= cr.right && y >= cr.top && y <= cr.bottom) {
      if (y - cr.top < edge) col.scrollTop -= speed;
      else if (cr.bottom - y < edge) col.scrollTop += speed;
    }
  }
}

document.addEventListener('dragstart', () => {
  document.addEventListener('dragover', onDragMove);
  dragScrollInterval = setInterval(scrollTick, 16);
});
document.addEventListener('dragend', () => {
  document.removeEventListener('dragover', onDragMove);
  if (dragScrollInterval) { clearInterval(dragScrollInterval); dragScrollInterval = null; }
  dragMouseX = -1;
  dragMouseY = -1;
});

function isLoadOrderDirty() {
  if (lastSavedLoadOrder === null || !Array.isArray(mods) || mods.length === 0) return false;
  return !window.BeepSelection.arraysEqual(computeLoadOrder(), lastSavedLoadOrder);
}

function updateSaveStateUI() {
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

async function saveCurrentLoadOrder() {
  const ordered = computeLoadOrder();
  const result = await window.api.saveLoadOrder({
    gamePath: config.gamePath,
    activeModFilenames: ordered,
  });
  if (result.success) {
    lastSavedLoadOrder = [...ordered];
    updateSaveStateUI();
  }
  return result;
}

saveBtn.addEventListener('click', () => withBusyButton(saveBtn, async () => {
  setStatus(t('status.saving'));
  const result = await saveCurrentLoadOrder();
  if (result.success) {
    if (result.backupError) {
      setStatus(t('status.backupFailed', { error: result.backupError }), 'error');
    } else {
      setStatus(t('status.saved'), 'success');
    }
  } else {
    setStatus(t('status.saveError', { error: result.error }), 'error');
  }
}));

// Play button — save load order then launch game
const playBtn = document.getElementById('play-btn');
playBtn.addEventListener('click', () => withBusyButton(playBtn, async () => {
  // Save first
  setStatus(t('status.launching'));
  const saveResult = await saveCurrentLoadOrder();
  if (!saveResult.success) {
    setStatus(t('status.saveError', { error: saveResult.error }), 'error');
    return;
  }
  if (saveResult.backupError) {
    showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
  }

  const launchResult = await window.api.launchGame(config.gamePath);
  if (launchResult.success) {
    setStatus(t('status.launched'), 'success');
  } else {
    setStatus(t('status.launchError', { error: launchResult.error }), 'error');
  }
}));

// FCS button — launch Forgotten Construction Set (warn if mods.cfg has unsaved edits)
const fcsBtn = document.getElementById('fcs-btn');
fcsBtn.addEventListener('click', () => withBusyButton(fcsBtn, async () => {
  if (isLoadOrderDirty()) {
    const choice = await showConfirmModal(t('fcsGuard.title'), false, {
      confirmLabel: t('fcsGuard.saveAndLaunch'),
      extraLabel: t('fcsGuard.launchWithoutSaving'),
    });
    if (choice === false) return;
    if (choice === true) {
      const saveResult = await saveCurrentLoadOrder();
      if (!saveResult.success) {
        setStatus(t('status.saveError', { error: saveResult.error }), 'error');
        return;
      }
    }
  }
  setStatus(t('status.launchingFcs'));
  const result = await window.api.launchFcs(config.gamePath);
  if (result.success) {
    setStatus(t('status.fcsLaunched'), 'success');
  } else {
    setStatus(t('status.fcsError', { error: result.error }), 'error');
  }
}));

// Unsaved mods.cfg close guard (native Tauri window close + standard beforeunload fallback)
window.addEventListener('beforeunload', (e) => {
  if (isLoadOrderDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

if (window.api?.onCloseRequested) {
  window.api.onCloseRequested(async () => {
    if (closePromptOpen) return;
    if (!isLoadOrderDirty()) {
      window.api.confirmClose?.();
      return;
    }
    closePromptOpen = true;
    try {
      const choice = await showConfirmModal(t('closeGuard.title'), false, {
        confirmLabel: t('closeGuard.saveAndExit'),
        extraLabel: t('closeGuard.discardAndExit'),
        extraDanger: true,
      });
      if (choice === true) {
        const res = await saveCurrentLoadOrder();
        if (!res.success) {
          setStatus(t('status.saveError', { error: res.error }), 'error');
          return;
        }
        window.api.confirmClose?.();
      } else if (choice === 'extra') {
        window.api.confirmClose?.();
      }
    } finally {
      closePromptOpen = false;
    }
  });
}

// Mods Folder button — open game Mods directory
const modsFolderBtn = document.getElementById('mods-folder-btn');
modsFolderBtn.addEventListener('click', () => withBusyButton(modsFolderBtn, async () => {
  setStatus(t('status.openingModsFolder'));
  const result = await window.api.openModsFolder(config.gamePath);
  if (result.success) {
    setStatus(t('status.modsFolderOpened'), 'success');
  } else {
    setStatus(t('status.modsFolderError', { error: result.error }), 'error');
  }
}));

// Relaunching as administrator exits this process, bypassing the close
// guard, so unsaved load-order edits need the same save/discard/cancel
// choice first. Returns false when the relaunch must not proceed.
async function ensureSavedBeforeRelaunch() {
  if (!isLoadOrderDirty()) return true;
  const choice = await showConfirmModal(t('closeGuard.title'), false, {
    confirmLabel: t('closeGuard.saveAndExit'),
    extraLabel: t('closeGuard.discardAndExit'),
    extraDanger: true,
  });
  if (choice === true) {
    const res = await saveCurrentLoadOrder();
    if (!res.success) {
      setStatus(t('status.saveError', { error: res.error }), 'error');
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
    const pending = config.pendingDuplicateSwitch;
    if (pending) {
      const key = (pending.filename || '').toLowerCase();
      if (pending.previousPrimary === undefined) delete duplicatePrimary[key];
      else duplicatePrimary[key] = pending.previousPrimary;
      delete config.pendingDuplicateSwitch;
      await persistConfig();
      renderColumns();
    }
    setStatus(t('status.adminRelaunchFailed'), 'error');
  });
}

async function applyCreateLinksResult(result) {
  if (result.needsAdmin) {
    setStatus(t('status.linksNeedAdmin'), 'error');
    const restart = await showConfirmModal(t('confirm.adminRelaunch'), false);
    if (restart && await ensureSavedBeforeRelaunch()) window.api.relaunchAsAdmin();
    return;
  }
  const created = result.created || [];
  const skippedReKenshi = result.skippedReKenshi || [];
  const errors = result.errors || [];
  for (const fn of created) linkedMods.add(fn);
  renderColumns();
  if (errors.length > 0) {
    setStatus(t('status.linksPartial', { count: created.length, errors: errors.length }), 'error');
  } else if (skippedReKenshi.length > 0 && created.length === 0) {
    setStatus(t('status.linksAllSkippedReKenshi', { skipped: skippedReKenshi.length }), 'info');
  } else if (skippedReKenshi.length > 0) {
    setStatus(t('status.linksCreatedSkippedReKenshi', { count: created.length, skipped: skippedReKenshi.length }), 'success');
  } else {
    setStatus(t('status.linksCreated', { count: created.length }), 'success');
  }
}

async function removeConflictingReKenshiJunctions(targetMods) {
  if (!targetMods || targetMods.length === 0) return;
  try {
    const result = await window.api.removeModLinks({
      gamePath: config.gamePath,
      mods: targetMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
    });
    const removed = result.removed || [];
    for (const fn of removed) {
      linkedMods.delete(fn);
      reKenshiJunctionMods.delete(fn);
    }
    renderColumns();
    updateHealthBadge();
    renderHealthModal();
    if ((result.errors || []).length > 0) {
      setStatus(t('status.unlinksPartial', { count: removed.length, errors: result.errors.length }), 'error');
    } else {
      setStatus(t('status.reKenshiJunctionsRemoved', { count: removed.length }), 'success');
    }
  } catch (err) {
    setStatus(t('status.linkError', { error: err.message }), 'error');
  }
}

const linkAllBtn = document.getElementById('link-all-btn');
const unlinkAllBtn = document.getElementById('unlink-all-btn');

// Link All — create symlinks for all Steam mods
async function linkAllSteamMods() {
  return withBusyButton(linkAllBtn, async () => {
    const steamMods = mods.filter(m => m.source === 'steam' && !m.shadowed && !linkedMods.has(m.filename));
    if (steamMods.length === 0) {
      setStatus(t('status.allLinked'), 'success');
      return;
    }

    setStatus(t('status.creatingLinks', { count: steamMods.length }));
    try {
      const result = await window.api.createModLinks({
        gamePath: config.gamePath,
        mods: steamMods.map(m => ({ filename: m.filename, filePath: m.filePath }))
      });
      await applyCreateLinksResult(result);
    } catch (err) {
      setStatus(t('status.linkError', { error: err.message }), 'error');
    }
  });
}
linkAllBtn.addEventListener('click', linkAllSteamMods);

// Unlink All — remove all symlinks from game Mods folder
unlinkAllBtn.addEventListener('click', () => withBusyButton(unlinkAllBtn, async () => {
  const linkedSteamMods = mods.filter(m => m.source === 'steam' && !m.shadowed && linkedMods.has(m.filename));
  if (linkedSteamMods.length === 0) {
    setStatus(t('status.noLinks'), 'success');
    return;
  }

  const confirmed = await showConfirmModal(
    t('confirm.unlinkAll', { count: linkedSteamMods.length }),
    true,
  );
  if (!confirmed) return;

  setStatus(t('status.removingLinks', { count: linkedSteamMods.length }));
  try {
    const result = await window.api.removeModLinks({
      gamePath: config.gamePath,
      mods: linkedSteamMods.map(m => ({ filename: m.filename, filePath: m.filePath }))
    });
    for (const fn of result.removed) {
      linkedMods.delete(fn);
      reKenshiJunctionMods.delete(fn);
    }
    renderColumns();
    updateHealthBadge();
    if (result.errors.length > 0) {
      setStatus(t('status.unlinksPartial', { count: result.removed.length, errors: result.errors.length }), 'error');
    } else {
      setStatus(t('status.linksRemoved', { count: result.removed.length }), 'success');
    }
  } catch (err) {
    setStatus(t('status.linkError', { error: err.message }), 'error');
  }
}));

// ===== Conflict Detection =====

const generateConflictsBtn = document.getElementById('generate-conflicts-btn');
const scanProgressEl = document.getElementById('scan-progress');
const scanProgressFill = document.getElementById('scan-progress-fill');
let scanInProgress = false;

function setScanProgress(percent) {
  if (!scanProgressEl || !scanProgressFill) return;
  scanProgressEl.classList.remove('hidden');
  scanProgressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function hideScanProgress() {
  if (!scanProgressEl || !scanProgressFill) return;
  scanProgressEl.classList.add('hidden');
  scanProgressFill.style.width = '0%';
}

// Rough overall weighting: parsing, asset walk, level data.
function scanPercent(msg) {
  if (!msg.total) return null;
  const ratio = Math.min(1, Math.max(0, msg.done / msg.total));
  if (msg.phase === 'mods') return ratio * 50;
  if (msg.phase === 'assets') return 50 + ratio * 25;
  if (msg.phase === 'levels') return 75 + ratio * 25;
  return null;
}

async function runConflictCheck(opts = {}) {
  const silent = Boolean(opts && opts.silent);
  if (scanInProgress) {
    if (silent) return;
    setStatus(t('status.cancelling'));
    try {
      await window.api.cancelConflicts();
    } catch { /* scan already finished */ }
    return;
  }

  const ordered = computeLoadOrder();
  // A duplicated filename has two folders: scan the copy that is actually loaded.
  const modByFilename = new Map();
  for (const mod of mods) {
    const existing = modByFilename.get(mod.filename);
    if (!existing || existing.shadowed) modByFilename.set(mod.filename, mod);
  }
  const activeMods = ordered.map((filename) => {
    const mod = modByFilename.get(filename);
    return mod ? { filename: mod.filename, filePath: mod.filePath } : null;
  }).filter(Boolean);

  if (activeMods.length === 0) {
    if (!silent) setStatus(t('status.noActiveMods'), 'error');
    return;
  }

  scanInProgress = true;
  if (!silent) {
    setBusy(t('status.scanning', { count: activeMods.length }));
    setScanProgress(0);
  }
  if (generateConflictsBtn) {
    generateConflictsBtn.dataset.scanning = '1';
    generateConflictsBtn.textContent = t('toolbar.cancelConflicts');
  }
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }

  // Live progress streamed over a Channel; the scan runs off the command thread
  // so the window stays interactive.
  const unsubscribe = typeof window.api.onWorkerProgress === 'function'
    ? window.api.onWorkerProgress((msg) => {
      if (silent) return;
      if (msg.phase === 'cache') {
        setStatus(t('status.conflictCache'));
        setScanProgress(100);
        return;
      }
      const percent = scanPercent(msg);
      if (percent !== null) setScanProgress(percent);
      // Every phase reports progress; keep the counter moving so a multi-second
      // asset or level scan never looks like a hang.
      if (msg.phase === 'mods' && msg.total) {
        setStatus(t('status.scanProgress', { done: msg.done, total: msg.total }));
      } else if (msg.phase === 'assets' && msg.total) {
        setStatus(t('status.scanAssets', { done: msg.done, total: msg.total }));
      } else if (msg.phase === 'levels' && msg.total) {
        setStatus(t('status.scanLevels', { done: msg.done, total: msg.total }));
      }
    })
    : () => {};

  try {
    conflictData = await window.api.generateConflicts(activeMods, config.gamePath);
    if (conflictData && conflictData.cancelled) {
      if (!silent) {
        setStatus(t('status.scanCancelled'));
        clearBusy();
      }
      return;
    }
    conflictsStale = false;
    const conflictModCount = Object.keys(conflictData.modConflicts).length;
    const fullyOverridden = deadConflictMods().length;
    renderColumns(); // re-render conflict highlights
    if (tabConflicts.classList.contains('active')) renderConflictsTab();
    updateConflictsTabBadge();
    // renderColumns() updates the status bar, so set the summary afterwards.
    if (!silent) {
      if (conflictData.totalConflicts > 0) {
        // Overlaps are informational: do not present them as errors.
        setStatus(t('status.conflictsFound', {
          conflicts: conflictData.totalConflicts,
          mods: conflictModCount,
          dead: fullyOverridden,
        }));
      } else {
        setStatus(t('status.noConflicts'), 'success');
      }
    }
  } catch (err) {
    if (!silent) setStatus(t('status.conflictError', { error: err.message }), 'error');
  } finally {
    scanInProgress = false;
    unsubscribe();
    if (generateConflictsBtn) {
      delete generateConflictsBtn.dataset.scanning;
      generateConflictsBtn.textContent = t('toolbar.checkConflicts');
    }
    if (!silent) {
      hideScanProgress();
      clearBusy();
    }
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  }
}

generateConflictsBtn?.addEventListener('click', () => runConflictCheck());

// ===== Export / Import Mod List =====

const exportListBtn = document.getElementById('export-list-btn');
const importListBtn = document.getElementById('import-list-btn');

exportListBtn.addEventListener('click', () => withBusyButton(exportListBtn, async () => {
  const filePath = await window.api.saveFileDialog('BEEP-mod-list.txt');
  if (!filePath) return;

  // Build full export: categories + order + active state
  const lines = ['# BEEP Kenshi Mod Manager - Mod List Export', '# Format: [Category] then filename|active/inactive', ''];

  const sorted = [...categories].sort((a, b) => a.order - b.order);
  sorted.push({ id: UNCATEGORIZED, name: 'Uncategorized', color: '#555' });

  for (const cat of sorted) {
    const catMods = getModsForCategory(cat.id);
    if (catMods.length === 0) continue;
    lines.push(`[${cat.name}]`);
    for (const mod of catMods) {
      lines.push(`${mod.filename}|${mod.active ? 'active' : 'inactive'}`);
    }
    lines.push('');
  }

  await window.api.writeFile(filePath, lines.join('\n'));
  setStatus(t('status.exported'), 'success');
}));

const importDiffModal = document.getElementById('import-diff-modal');
const importDiffBody = document.getElementById('import-diff-body');
let pendingImportList = null;

function parseImportedModList(content) {
  const lines = String(content || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const hasCategories = lines.some((l) => l.startsWith('['));
  const hasPipes = lines.some((l) => l.includes('|'));
  const isBeepFormat = hasCategories && hasPipes;

  if (isBeepFormat) {
    let currentCat = null;
    const catMap = {};
    const flat = [];
    for (const line of lines) {
      const catMatch = line.match(/^\[(.+)\]$/);
      if (catMatch) {
        currentCat = catMatch[1];
        if (!catMap[currentCat]) catMap[currentCat] = [];
        continue;
      }
      if (!currentCat) continue;
      const parts = line.split('|');
      const filename = parts[0].trim();
      const active = parts.length > 1 ? parts[1].trim() === 'active' : true;
      if (filename.endsWith('.mod')) {
        catMap[currentCat].push({ filename, active });
        flat.push({ filename, active, catName: currentCat });
      }
    }
    return { isBeepFormat: true, catMap, filenames: [], flat };
  }

  const filenames = lines.filter((l) => l.endsWith('.mod'));
  const flat = filenames.map((filename) => ({ filename, active: null, catName: 'Uncategorized' }));
  return { isBeepFormat: false, catMap: {}, filenames, flat };
}

function computeImportedListDiff(parsed) {
  const localByName = new Map(mods.map((m) => [m.filename, m]));
  const catNameById = new Map(categories.map((c) => [c.id, c.name]));
  catNameById.set(UNCATEGORIZED, 'Uncategorized');

  const currentOrderIndex = new Map();
  const sortedCats = [...categories].sort((a, b) => a.order - b.order);
  sortedCats.push({ id: UNCATEGORIZED, name: 'Uncategorized' });
  let pos = 0;
  for (const cat of sortedCats) {
    for (const m of getModsForCategory(cat.id)) {
      if (!currentOrderIndex.has(m.filename)) {
        currentOrderIndex.set(m.filename, pos++);
      }
    }
  }

  const addedActive = [];
  const removedActive = [];
  const moved = [];
  const missingLocal = [];
  const importedNames = new Set(parsed.flat.map((item) => item.filename));

  parsed.flat.forEach((item, newIdx) => {
    const local = localByName.get(item.filename);
    if (!local) {
      missingLocal.push(item.filename);
      return;
    }
    if ((item.active === true || !parsed.isBeepFormat) && !local.active) {
      addedActive.push(item.filename);
    } else if (item.active === false && local.active) {
      removedActive.push(item.filename);
    }
    const curCatName = catNameById.get(local.category) || 'Uncategorized';
    const curPos = currentOrderIndex.get(item.filename);
    if (curCatName !== item.catName || (curPos != null && curPos !== newIdx)) {
      moved.push({
        filename: item.filename,
        fromCat: curCatName,
        toCat: item.catName,
        fromPos: curPos != null ? curPos + 1 : null,
        toPos: newIdx + 1,
      });
    }
  });

  if (parsed.isBeepFormat) {
    for (const fn of window.BeepSelection.computeImportedDiffActiveRemovals(mods, importedNames, true)) {
      if (!removedActive.includes(fn)) removedActive.push(fn);
    }
  }

  return { addedActive, removedActive, moved, missingLocal };
}

async function applyParsedModList(parsed, asNewProfile, defaultProfileName) {
  if (asNewProfile) {
    // Persist the current active profile before switching to a clean slate.
    await persistConfig();
    const profileName = (defaultProfileName || 'Imported List').slice(0, 48).trim();
    const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

    for (const mod of mods) {
      mod.active = false;
      mod.category = UNCATEGORIZED;
    }
    modCategories = {};
    modOrders = {};
    modNotes = {};
    categories = parsed.isBeepFormat
      ? []
      : DEFAULT_CATEGORIES.map((def, i) => ({
          id: generateId(),
          name: def.name,
          color: def.color,
          order: i,
        }));

    config.profiles[id] = profileSnapshot(profileName, { id, activeMods: [] });
    config.activeProfileId = id;
    undoStack.length = 0;
    redoStack.length = 0;
  } else {
    pushUndo();
  }

  conflictData = null;
  conflictsStale = false;

  if (parsed.isBeepFormat) {
    for (const [catName, catMods] of Object.entries(parsed.catMap)) {
      let catId;
      if (catName === 'Uncategorized') {
        catId = UNCATEGORIZED;
      } else {
        let cat = categories.find((c) => c.name === catName);
        if (!cat) {
          cat = {
            id: generateId(),
            name: catName,
            color: '#' + Math.floor(Math.random() * 0xCCCCCC + 0x333333).toString(16),
            order: categories.length,
          };
          categories.push(cat);
        }
        catId = cat.id;
      }

      modOrders[catId] = [];
      for (const { filename, active } of catMods) {
        const mod = mods.find((m) => m.filename === filename);
        if (!mod) continue;
        for (const m of mods) {
          if (m.filename === filename) m.category = catId;
        }
        setModActive(mod.filename, active);
        if (catId !== UNCATEGORIZED) modCategories[mod.filename] = catId;
        else delete modCategories[mod.filename];
        modOrders[catId].push(mod.filename);
      }
    }
    sanitizeModOrders();
    syncModCategories();
    await persistConfig();
    updateProfileLabel();
    updateUndoRedoButtons();
    renderColumns();
    setStatus(
      asNewProfile
        ? t('importDiff.appliedNewProfile', { name: defaultProfileName })
        : t('status.importedBeep', { count: Object.keys(parsed.catMap).length }),
      'success',
    );
  } else {
    const newOrder = [];
    for (const fn of parsed.filenames) {
      const mod = mods.find((m) => m.filename === fn);
      if (mod) {
        for (const m of mods) {
          if (m.filename === fn) m.category = UNCATEGORIZED;
        }
        if (asNewProfile) setModActive(fn, true);
        delete modCategories[mod.filename];
        newOrder.push(fn);
      }
    }
    for (const mod of mods) {
      if (mod.category === UNCATEGORIZED && !newOrder.includes(mod.filename)) {
        newOrder.push(mod.filename);
      }
    }
    modOrders[UNCATEGORIZED] = newOrder;
    sanitizeModOrders();
    syncModCategories();
    await persistConfig();
    updateProfileLabel();
    updateUndoRedoButtons();
    renderColumns();
    setStatus(
      asNewProfile
        ? t('importDiff.appliedNewProfile', { name: defaultProfileName })
        : t('status.importedGeneric', { count: parsed.filenames.length }),
      'success',
    );
  }
}

function closeImportDiffModal() {
  pendingImportList = null;
  importDiffModal?.classList.add('hidden');
}

function openImportDiffModal(parsed, fileName) {
  if (!importDiffModal || !importDiffBody) {
    applyParsedModList(parsed, false, fileName);
    return;
  }
  const diff = computeImportedListDiff(parsed);
  const baseName = String(fileName || 'Imported List').replace(/\.txt$/i, '').trim() || 'Imported List';
  pendingImportList = { parsed, baseName };

  importDiffBody.innerHTML = '';
  const summary = document.createElement('div');
  summary.className = 'health-row';
  const summaryText = document.createElement('div');
  summaryText.className = 'health-row-text';
  const summaryLabel = document.createElement('div');
  summaryLabel.className = 'health-row-label';
  summaryLabel.textContent = baseName;
  const summaryDetail = document.createElement('div');
  summaryDetail.className = 'health-row-detail';
  summaryDetail.textContent = t('importDiff.summary', {
    added: diff.addedActive.length,
    removed: diff.removedActive.length,
    moved: diff.moved.length,
    missing: diff.missingLocal.length,
  });
  summaryText.append(summaryLabel, summaryDetail);
  summary.appendChild(summaryText);
  importDiffBody.appendChild(summary);

  const listWrap = document.createElement('div');
  listWrap.style.marginTop = '8px';

  const addGroup = (title, items, prefix, color) => {
    if (!items.length) return;
    const h = document.createElement('div');
    h.className = 'health-section-title';
    h.style.marginTop = '8px';
    h.textContent = `${title} (${items.length})`;
    listWrap.appendChild(h);
    for (const text of items.slice(0, 60)) {
      const r = document.createElement('div');
      r.className = 'health-row';
      const lbl = document.createElement('div');
      lbl.className = 'health-row-label';
      lbl.style.color = color;
      lbl.textContent = `${prefix} ${text}`;
      r.appendChild(lbl);
      listWrap.appendChild(r);
    }
    if (items.length > 60) {
      const more = document.createElement('div');
      more.className = 'health-row health-row-more';
      more.textContent = `… +${items.length - 60}`;
      listWrap.appendChild(more);
    }
  };

  addGroup(t('importDiff.groupAdded'), diff.addedActive, '+', '#4ade80');
  addGroup(t('importDiff.groupRemoved'), diff.removedActive, '-', '#f87171');
  addGroup(
    t('importDiff.groupMoved'),
    diff.moved.map((m) => (m.fromCat !== m.toCat
      ? `${m.filename} (${m.fromCat} → ${m.toCat})`
      : `${m.filename} (#${m.fromPos} → #${m.toPos})`)),
    '~',
    '#60a5fa',
  );
  addGroup(t('importDiff.groupMissing'), diff.missingLocal, '!', '#fbbf24');

  if (
    diff.addedActive.length === 0
    && diff.removedActive.length === 0
    && diff.moved.length === 0
    && diff.missingLocal.length === 0
  ) {
    const same = document.createElement('div');
    same.className = 'health-row health-row-more';
    same.textContent = t('importDiff.noChanges');
    listWrap.appendChild(same);
  }

  importDiffBody.appendChild(listWrap);
  importDiffModal.classList.remove('hidden');
}

document.getElementById('import-diff-new-profile-btn')?.addEventListener('click', () => {
  if (!pendingImportList) return;
  const { parsed, baseName } = pendingImportList;
  closeImportDiffModal();
  applyParsedModList(parsed, true, baseName);
});
document.getElementById('import-diff-overwrite-btn')?.addEventListener('click', () => {
  if (!pendingImportList) return;
  const { parsed, baseName } = pendingImportList;
  closeImportDiffModal();
  applyParsedModList(parsed, false, baseName);
});
document.getElementById('import-diff-cancel-btn')?.addEventListener('click', closeImportDiffModal);
importDiffModal?.addEventListener('click', (e) => {
  if (e.target === importDiffModal) closeImportDiffModal();
});

importListBtn.addEventListener('click', () => withBusyButton(importListBtn, async () => {
  const file = await window.api.openFileDialog([{ name: 'Text Files', extensions: ['txt'] }]);
  if (!file) return;

  const parsed = parseImportedModList(file.content);
  if (parsed.flat.length === 0) {
    setStatus(t('status.noModFilenames'), 'error');
    return;
  }
  const fileName = (file.path || file.name || 'Imported List').split(/[/\\]/).pop();
  openImportDiffModal(parsed, fileName);
}));

// Build database from current categories (dev tool — Ctrl+Shift+B)
document.addEventListener('keydown', async (e) => {
  if (e.ctrlKey && e.shiftKey && e.key === 'B') {
    const db = {};
    for (const mod of mods) {
      if (mod.category === UNCATEGORIZED) continue;
      const cat = categories.find((c) => c.id === mod.category);
      if (cat) db[mod.filename] = cat.name;
    }
    const count = Object.keys(db).length;
    const dbPath = await window.api.saveModDatabase(db);
    setStatus(t('status.dbBuilt', { count, path: dbPath }), 'success');
  }
});

// ===== Update Check =====

// Confirm, then download + install the update in place (the app relaunches on success).
// Windows-only; the main process refuses to auto-apply on other platforms.
async function doUpdate(info) {
  // No second confirmation: reaching here means the user already pressed
  // "Download & install" in the update dialog. Asking again was the double prompt.
  setBusy(t('status.downloading', { version: info.latestVersion }));

  // The asset is ~115MB. Without a counter the window looks hung for the whole time.
  const offProgress = window.api.onUpdateProgress(({ received, total }) => {
    const mb = (received / 1048576).toFixed(1);
    if (total) {
      const pct = Math.min(100, Math.floor((received / total) * 100));
      setBusy(t('status.downloadProgress', { pct, mb, totalMb: (total / 1048576).toFixed(1) }));
    } else {
      setBusy(t('status.downloadedSoFar', { mb }));
    }
  });

  let result;
  try {
    result = await window.api.downloadUpdate(info.downloadUrl);
  } finally {
    offProgress();
  }

  if (result.success) {
    setStatus(t('status.updateInstalled'), 'success');
    return true;
  }
  setStatus(t('status.updateFailed', { error: result.error }), 'error');
  // Downloads commonly fail when GitHub is throttled or blocked — offer the manual route.
  window.api.openExternal(info.releaseUrl || RELEASES_URL);
  return false;
}

const updateBtn = document.getElementById('update-btn');
updateBtn.addEventListener('click', async () => {
  setStatus(t('status.checkingUpdate'));
  updateBtn.disabled = true;

  const info = await window.api.checkForUpdate();
  if (!info) {
    // GitHub is the only source until a self-hosted manifest exists, so a failed
    // check usually means api.github.com is unreachable. Dead-ending on an error
    // leaves the player stuck — open the release page instead.
    setStatus(t('status.updateCheckFailedManual'), 'error');
    window.api.openExternal(RELEASES_URL);
    updateBtn.disabled = false;
    return;
  }

  if (info.managedBySteam) {
    if (!info.hasUpdate) {
      const msg = t('status.updateManagedBySteam', { version: info.currentVersion || appVersionTag });
      setStatus(msg, 'success');
      updateBtn.disabled = false;
      return;
    }
    const latestVer = info.latestVersion || appVersionTag;
    const workshopUrl = info.workshopUrl || 'https://steamcommunity.com/sharedfiles/filedetails/?id=3851327721';
    if (typeof window.api.triggerSteamWorkshopUpdate === 'function') {
      setStatus(t('status.updateSteamTriggering', { version: latestVer }));
      try {
        const res = await window.api.triggerSteamWorkshopUpdate();
        if (res && res.ok) {
          const okMsg = t('status.updateSteamTriggered', { version: latestVer });
          setStatus(okMsg, 'success');
          showToast(okMsg, 'success');
          updateBtn.disabled = false;
          return;
        }
      } catch {
        // fall through to manual Steam Workshop page
      }
    }
    const failMsg = t('status.updateSteamTriggerFailed', { version: latestVer });
    setStatus(failMsg, 'error');
    showToast(failMsg, 'error');
    window.api.openExternal(workshopUrl);
    updateBtn.disabled = false;
    return;
  }

  if (!info.hasUpdate) {
    setStatus(t('status.upToDate', { version: info.currentVersion }), 'success');
    updateBtn.disabled = false;
    return;
  }

  // No installable build for this OS (e.g. Linux/macOS) — point at the releases page instead.
  if (!info.downloadUrl || window.api.platform !== 'win32') {
    setStatus(t('status.updateAvailable', { version: info.latestVersion }), 'success');
    window.api.openExternal(info.releaseUrl || RELEASES_URL);
    updateBtn.disabled = false;
    return;
  }

  const done = await doUpdate(info);
  if (!done) updateBtn.disabled = false;
});

// ===== Update Modal =====

const updateModal = document.getElementById('update-modal');
const updateDismissBtn = document.getElementById('update-dismiss-btn');
function closeUpdateModal() {
  updateModal?.classList.add('hidden');
}
updateDismissBtn.addEventListener('click', closeUpdateModal);
updateModal?.addEventListener('click', (e) => {
  if (e.target === updateModal) closeUpdateModal();
});

// Strip simple inline markdown so release notes render safely as plain text.
function stripInlineMd(s) {
  return s
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

// Render GitHub release notes (markdown) as a tidy list. Uses textContent only — no HTML injection.
function renderUpdateNotes(body, container) {
  if (!container) return;
  container.innerHTML = '';
  if (!body || !body.trim()) { container.classList.add('hidden'); return; }
  const title = document.createElement('div');
  title.className = 'update-changes-title';
  title.textContent = t('update.whatsNew');
  container.appendChild(title);
  let ul = null;
  for (const raw of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { ul = null; continue; }
    const bullet = line.match(/^[-*]\s+(.*)$/);
    const head = line.match(/^#{1,6}\s+(.*)$/);
    if (bullet) {
      if (!ul) { ul = document.createElement('ul'); ul.className = 'update-changes-list'; container.appendChild(ul); }
      const li = document.createElement('li');
      li.textContent = stripInlineMd(bullet[1]);
      ul.appendChild(li);
    } else if (head) {
      ul = null;
      const h = document.createElement('div');
      h.className = 'update-changes-subhead';
      h.textContent = stripInlineMd(head[1]);
      container.appendChild(h);
    } else {
      ul = null;
      const p = document.createElement('div');
      p.className = 'update-changes-line';
      p.textContent = stripInlineMd(line);
      container.appendChild(p);
    }
  }
  container.classList.remove('hidden');
}

async function autoCheckForUpdate() {
  let info;
  try {
    info = await window.api.checkForUpdate();
  } catch {
    return; // offline is normal, never surface it on startup
  }
  if (!info || !info.hasUpdate) return;

  // A modal on every launch is noise — the user opened the app to sort mods, not to
  // update. Mark the toolbar entry and raise a toast; the full dialog is one click away.
  updateBtn.classList.add('has-update');
  showToast(t('status.updateAvailable', { version: info.latestVersion }), 'success');
}

// ===== Settings Modal =====

const appSettingsBtn = document.getElementById('app-settings-btn');
const appSettingsModal = document.getElementById('app-settings-modal');
const settingsCloseBtn = document.getElementById('settings-close-btn');
const settingsResetBtn = document.getElementById('settings-reset-btn');
const setLanguageSelect = document.getElementById('set-language');
const setMapZoom = document.getElementById('set-map-zoom');
const setMapZoomVal = document.getElementById('set-map-zoom-val');
const setColScroll = document.getElementById('set-col-scroll');
const setColScrollVal = document.getElementById('set-col-scroll-val');
const setUiScale = document.getElementById('set-ui-scale');
const setColWidth = document.getElementById('set-col-width');
const setPinnedUncatSide = document.getElementById('set-pinned-uncat-side');
const setProxyInput = document.getElementById('set-proxy');
const setProxyTest = document.getElementById('set-proxy-test');
const setProxyStatus = document.getElementById('set-proxy-status');
const setShowUncatWarning = document.getElementById('set-show-uncat-warning');

function applyUiScale() {
  if (window.api && typeof window.api.setZoomFactor === 'function') {
    window.api.setZoomFactor(uiScale);
  }
}

function applyColumnWidth() {
  document.documentElement.style.setProperty('--col-width', `${columnWidth}px`);
}

function applyPinnedUncatSide() {
  document.body.classList.toggle('pinned-uncat-right', pinnedUncatSide === 'right');
}

function closeSettingsModal() {
  appSettingsModal?.classList.add('hidden');
}

function setProxyStatusUI(text, variant = '') {
  if (!setProxyStatus) return;
  if (!text) {
    setProxyStatus.textContent = '';
    setProxyStatus.className = 'setting-inline-status hidden';
    return;
  }
  setProxyStatus.textContent = text;
  setProxyStatus.className = `setting-inline-status${variant ? ` ${variant}` : ''}`;
}

function syncSettingsUI() {
  if (setLanguageSelect) setLanguageSelect.value = currentLocale;
  setMapZoom.value = mapZoomSpeed;
  setColScroll.value = columnScrollSpeed;
  setMapZoomVal.textContent = Number(mapZoomSpeed).toFixed(2);
  setColScrollVal.textContent = Number(columnScrollSpeed).toFixed(2) + '×';
  setUiScale.value = String(uiScale);
  setColWidth.value = String(columnWidth);
  if (setPinnedUncatSide) setPinnedUncatSide.value = pinnedUncatSide;
  setProxyInput.value = config.proxyUrl || '';
  if (setShowUncatWarning) setShowUncatWarning.checked = !hideUncatWarning;
  setProxyStatusUI('');
}

appSettingsBtn.addEventListener('click', () => {
  syncSettingsUI();
  appSettingsModal.classList.remove('hidden');
});
settingsCloseBtn.addEventListener('click', closeSettingsModal);
appSettingsModal.addEventListener('click', (e) => {
  if (e.target === appSettingsModal) closeSettingsModal();
});
setLanguageSelect?.addEventListener('change', (e) => changeLanguage(e.target.value));

// Live feedback on drag; persist only when the drag ends (avoids hammering the config file).
setMapZoom.addEventListener('input', () => {
  mapZoomSpeed = parseFloat(setMapZoom.value);
  setMapZoomVal.textContent = mapZoomSpeed.toFixed(2);
});
setMapZoom.addEventListener('change', () => {
  config.mapZoomSpeed = mapZoomSpeed;
  persistConfig();
});
setColScroll.addEventListener('input', () => {
  columnScrollSpeed = parseFloat(setColScroll.value);
  setColScrollVal.textContent = columnScrollSpeed.toFixed(2) + '×';
});
setColScroll.addEventListener('change', () => {
  config.columnScrollSpeed = columnScrollSpeed;
  persistConfig();
});

setUiScale.addEventListener('change', () => {
  uiScale = parseFloat(setUiScale.value) || 1;
  applyUiScale();
  config.uiScale = uiScale;
  persistConfig();
});

setColWidth.addEventListener('change', () => {
  columnWidth = parseInt(setColWidth.value, 10) || 175;
  applyColumnWidth();
  renderColumns();
  config.columnWidth = columnWidth;
  persistConfig();
});

setPinnedUncatSide?.addEventListener('change', () => {
  pinnedUncatSide = setPinnedUncatSide.value === 'right' ? 'right' : 'left';
  applyPinnedUncatSide();
  config.pinnedUncatSide = pinnedUncatSide;
  persistConfig();
});

// Only HTTPS through an HTTP proxy (CONNECT) is supported — that covers the Clash
// 7890 and v2rayN 10809 ports people actually use.
setProxyInput.addEventListener('change', () => {
  config.proxyUrl = setProxyInput.value.trim();
  persistConfig();
});

setProxyTest.addEventListener('click', async () => {
  const url = setProxyInput.value.trim();
  setProxyTest.disabled = true;
  const testingMsg = t('settings.proxyTesting');
  setStatus(testingMsg);
  setProxyStatusUI(testingMsg);
  try {
    const result = await window.api.testProxy(url);
    if (result.ok) {
      const okMsg = t('settings.proxyOk');
      setStatus(okMsg, 'success');
      setProxyStatusUI(okMsg, 'ok');
    } else {
      const proxyErr = result.errorCode === 'no_proxy'
        ? t('settings.proxyEmpty')
        : (result.error || t('common.unknownError'));
      const failMsg = t('settings.proxyFail', { error: proxyErr });
      setStatus(failMsg, 'error');
      setProxyStatusUI(failMsg, 'error');
    }
  } catch (err) {
    const failMsg = t('settings.proxyFail', { error: err.message });
    setStatus(failMsg, 'error');
    setProxyStatusUI(failMsg, 'error');
  } finally {
    setProxyTest.disabled = false;
  }
});

settingsResetBtn.addEventListener('click', async () => {
  const confirmed = await showConfirmModal(t('confirm.resetSettings'), true);
  if (!confirmed) return;
  mapZoomSpeed = DEFAULT_MAP_ZOOM_SPEED;
  columnScrollSpeed = DEFAULT_COLUMN_SCROLL_SPEED;
  uiScale = 1;
  columnWidth = 175;
  pinnedUncatSide = 'left';
  hideUncatWarning = false;
  uncatWarningDismissedSession = false;
  config.mapZoomSpeed = mapZoomSpeed;
  config.columnScrollSpeed = columnScrollSpeed;
  config.uiScale = uiScale;
  config.columnWidth = columnWidth;
  config.pinnedUncatSide = pinnedUncatSide;
  config.hideUncatWarning = false;
  applyUiScale();
  applyColumnWidth();
  applyPinnedUncatSide();
  syncSettingsUI();
  updateUncatWarningBar();
  persistConfig();
  renderColumns();
  setStatus(t('status.settingsReset'), 'success');
});

setShowUncatWarning?.addEventListener('change', () => {
  hideUncatWarning = !setShowUncatWarning.checked;
  if (!hideUncatWarning) uncatWarningDismissedSession = false;
  persistConfig();
  updateUncatWarningBar();
});

// ===== Zone Map Modal =====

const zoneMapModal = document.getElementById('zone-map-modal');
const zoneMapTitle = document.getElementById('zone-map-title');
const zoneMapClose = document.getElementById('zone-map-close');
const zoneMapContainer = document.getElementById('zone-map-container');
const zoneMapWrapper = document.getElementById('zone-map-wrapper');
const zoneMapImg = document.getElementById('zone-map-img');
const zoneMapOverlays = document.getElementById('zone-map-overlays');
const zoneSidebarList = document.getElementById('zone-sidebar-list');
const zoneShowAllBtn = document.getElementById('zone-show-all-btn');
const zoneLayerBtn = document.getElementById('zone-layer-btn');
const zoneModeBtn = document.getElementById('zone-mode-btn');
const mapBtn = document.getElementById('map-btn');

let mapScale = 1;
let mapPanX = 0, mapPanY = 0;
let mapDragging = false;
let mapDragStartX = 0, mapDragStartY = 0;
let mapPanStartX = 0, mapPanStartY = 0;
let showAllZones = true;
let selectedZoneKey = null;
let zoneLayer = 'exterior'; // 'exterior' or 'interior'
let zoneConflicts = []; // [{ key, zx, zy, mods: [{ filename, winner }] }]
let allZoneConflicts = { exterior: [], interior: [] };
let mapMode = 'conflicts'; // 'conflicts' | 'edits'
let selectedEditMod = null; // .mod filename selected in "All Edits" mode
let selectedEditZoneKey = null; // "zx,zy" of the clicked edit zone
let editZoneDiff = null; // lazy object-level diff result for the selected exterior sector
let conflictZoneDiff = null; // lazy per-mod object overlap for the selected conflict sector
let allModEdits = {}; // conflictData.perModEdits: { modFile: { exterior:[], interior:[], extZoneCount, intZoneCount } }

function closeZoneMapModal() {
  zoneMapModal?.classList.add('hidden');
}

zoneMapClose.addEventListener('click', closeZoneMapModal);
zoneMapModal.addEventListener('click', (e) => {
  if (e.target === zoneMapModal) closeZoneMapModal();
});

// Map button handler
mapBtn.addEventListener('click', async () => {
  if (!conflictData) {
    await runConflictCheck();
  }
  if (conflictData) openZoneMap();
});

function openZoneMap(focusZone) {
  // Extract zone-mappable conflicts, separated by layer
  const layers = { exterior: {}, interior: {} };

  const detailSeen = {}; // layer:zoneKey -> Set of detailKeys

  for (const [modFile, conflicts] of Object.entries(conflictData.modConflicts)) {
    for (const c of conflicts) {
      if (!c.type.startsWith('LEVEL:') || !c.zones) continue;

      const layer = c.type === 'LEVEL:INTERIORS' ? 'interior' : 'exterior';
      const zoneMap = layers[layer];

      for (const z of c.zones) {
        const key = `${z.zx},${z.zy}`;
        if (!zoneMap[key]) {
          zoneMap[key] = { key: `zone.${z.zx}.${z.zy}`, zx: z.zx, zy: z.zy, mods: {}, winner: c.winner, details: [] };
        }
        for (const m of c.allMods) {
          zoneMap[key].mods[m.filename] = { filename: m.filename, loadOrder: m.loadOrder };
        }
        zoneMap[key].winner = c.winner;
        if (c.zonePaths) zoneMap[key].zonePaths = c.zonePaths;

        const seenKey = `${layer}:${key}`;
        if (!detailSeen[seenKey]) detailSeen[seenKey] = new Set();
        const detailKey = `${c.type}|${c.name}|${c.key}`;
        if (!detailSeen[seenKey].has(detailKey)) {
          detailSeen[seenKey].add(detailKey);
          // Cap details to prevent massive lists
          if (zoneMap[key].details.length < 50) {
            zoneMap[key].details.push({ key: detailKey, type: c.type, name: c.name, prop: c.key, values: c.values, winner: c.winner });
          }
        }
      }
    }
  }

  const sortZones = (map) => Object.values(map).sort((a, b) => a.zy !== b.zy ? a.zy - b.zy : a.zx - b.zx);
  allZoneConflicts.exterior = sortZones(layers.exterior);
  allZoneConflicts.interior = sortZones(layers.interior);
  zoneConflicts = allZoneConflicts[zoneLayer];
  allModEdits = conflictData.perModEdits || {};

  // Reset view
  mapScale = 1;
  mapPanX = 0;
  mapPanY = 0;
  // Convert zone filename to key format
  let focusKey = null;
  if (focusZone) {
    const m = focusZone.match(/zone\.(\d+)\.(\d+)/i);
    if (m) focusKey = `${parseInt(m[1])},${parseInt(m[2])}`;
  }
  selectedZoneKey = focusKey;
  showAllZones = true;
  zoneLayer = 'exterior';
  zoneShowAllBtn.textContent = t('zoneMap.hideAll');
  zoneLayerBtn.textContent = t('zoneMap.exterior');

  // Always open in Conflicts mode (keeps the conflict-tab "show on map" focus path unchanged)
  mapMode = 'conflicts';
  selectedEditMod = null;
  selectedEditZoneKey = null;
  zoneModeBtn.textContent = t('zoneMap.modeEdits');
  if (zoneMapTitle) zoneMapTitle.textContent = t('zoneMap.title');
  const sidebarTitleEl = document.querySelector('#zone-map-sidebar .zone-sidebar-title');
  if (sidebarTitleEl) sidebarTitleEl.textContent = t('zoneMap.sidebarTitle');

  zoneMapModal.classList.remove('hidden');

  const init = () => {
    updateMapTransform();
    renderZoneOverlays();
    renderZoneSidebar();
    if (focusKey) selectZone(focusKey);
  };

  if (zoneMapImg.complete) {
    requestAnimationFrame(init);
  } else {
    zoneMapImg.onload = init;
  }
}

function updateMapTransform() {
  const containerW = zoneMapContainer.clientWidth;
  const containerH = zoneMapContainer.clientHeight;
  // Set image size based on scale
  const baseSize = Math.min(containerW, containerH);
  const imgSize = baseSize * mapScale;
  zoneMapImg.style.width = imgSize + 'px';
  zoneMapImg.style.height = imgSize + 'px';
  // Apply pan via scroll
  zoneMapWrapper.style.width = imgSize + 'px';
  zoneMapWrapper.style.height = imgSize + 'px';
}

function renderZoneOverlays() {
  zoneMapOverlays.innerHTML = '';
  const imgW = zoneMapImg.clientWidth;
  const imgH = zoneMapImg.clientHeight;
  if (!imgW || !imgH) return;

  const zoneW = imgW / 64;
  const zoneH = imgH / 64;

  if (mapMode === 'edits') { renderEditOverlays(zoneW, zoneH); return; }

  for (const zc of zoneConflicts) {
    const zcKey = `${zc.zx},${zc.zy}`;
    if (!showAllZones && zcKey !== selectedZoneKey) continue;

    const el = document.createElement('div');
    el.className = 'zone-map-highlight';
    if (zcKey === selectedZoneKey) el.classList.add('selected');
    el.style.left = (zc.zx * zoneW) + 'px';
    el.style.top = (zc.zy * zoneH) + 'px';
    el.style.width = zoneW + 'px';
    el.style.height = zoneH + 'px';

    const label = document.createElement('div');
    label.className = 'zone-map-label';
    const modCount = Object.keys(zc.mods).length;
    label.textContent = `${zc.zx},${zc.zy} (${modCount})`;
    el.appendChild(label);

    el.addEventListener('click', () => selectZone(zcKey));
    zoneMapOverlays.appendChild(el);
  }
}

function renderZoneSidebar() {
  zoneSidebarList.innerHTML = '';

  if (mapMode === 'edits') { renderEditModSidebar(); return; }

  if (zoneConflicts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'zone-no-conflicts';
    empty.textContent = t('zoneMap.noConflicts', { layer: t('zoneMap.' + zoneLayer) });
    zoneSidebarList.appendChild(empty);
    return;
  }

  // Group zones by winning mod
  const byWinner = {};
  for (const zc of zoneConflicts) {
    const winnerName = zc.winner.replace(/\.mod$/i, '');
    if (!byWinner[winnerName]) byWinner[winnerName] = { filename: zc.winner, zones: [] };
    byWinner[winnerName].zones.push(zc);
  }

  for (const [modName, group] of Object.entries(byWinner)) {
    const modGroup = document.createElement('div');
    modGroup.className = 'zone-mod-group';

    // Mod header (expandable)
    const modHeader = document.createElement('div');
    modHeader.className = 'zone-mod-header';

    const arrow = document.createElement('span');
    arrow.className = 'zone-mod-arrow';
    arrow.textContent = '\u25BC';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = modName;

    const countSpan = document.createElement('span');
    countSpan.className = 'zone-mod-count';
    countSpan.textContent = t('zoneMap.zones', { count: group.zones.length });

    modHeader.append(arrow, nameSpan, countSpan);

    // Zone sub-list
    const zonesDiv = document.createElement('div');
    zonesDiv.className = 'zone-mod-zones';

    for (const zc of group.zones) {
      const zcKey = `${zc.zx},${zc.zy}`;
      const item = document.createElement('div');
      item.className = 'zone-conflict-item';
      if (zcKey === selectedZoneKey) item.classList.add('active');

      const name = document.createElement('span');
      name.className = 'zone-conflict-name';
      name.textContent = t('zoneMap.zone', { x: zc.zx, y: zc.zy });

      const count = document.createElement('span');
      count.className = 'zone-conflict-count';
      count.textContent = t('zoneMap.mods', { count: Object.keys(zc.mods).length });

      item.append(name, count);
      item.addEventListener('click', () => selectZone(zcKey));
      zonesDiv.appendChild(item);

      // Detail panel (shown when selected)
      if (zcKey === selectedZoneKey) {
        const detail = document.createElement('div');
        detail.className = 'zone-conflict-detail';

        // Other mods involved
        const modsArr = Object.values(zc.mods).sort((a, b) => a.loadOrder - b.loadOrder);
        for (const m of modsArr) {
          const row = document.createElement('div');
          row.className = 'zone-detail-mod';
          if (m.filename === zc.winner) row.classList.add('winner');
          const mName = m.filename.replace(/\.mod$/i, '');
          row.textContent = `#${m.loadOrder} ${mName}${m.filename === zc.winner ? t('zoneMap.winnerTag') : ''}`;
          detail.appendChild(row);
        }

        // Exterior sectors: show the object-level overlap (what each mod changed, where they collide).
        // Interiors keep the property-level list.
        if (zoneLayer === 'exterior' && zc.zonePaths) {
          renderConflictOverlap(detail, zc);
        } else if (zc.details && zc.details.length > 0) {
          const detailHeader = document.createElement('div');
          detailHeader.style.cssText = 'margin-top:6px;padding-top:4px;border-top:1px solid #333;font-size:11px;color:#9a9aa8;';
          detailHeader.textContent = t('zoneMap.properties', { count: zc.details.length });
          detail.appendChild(detailHeader);

          for (const d of zc.details.slice(0, 10)) {
            const dRow = document.createElement('div');
            dRow.style.cssText = 'font-size:11px;color:#b8b8c4;padding:1px 0 1px 6px;';
            dRow.textContent = `${d.name} → ${d.prop}`;
            detail.appendChild(dRow);
          }
          if (zc.details.length > 10) {
            const more = document.createElement('div');
            more.style.cssText = 'font-size:11px;color:#9a9aa8;padding:1px 0 1px 6px;';
            more.textContent = t('zoneMap.andMore', { count: zc.details.length - 10 });
            detail.appendChild(more);
          }
        }

        zonesDiv.appendChild(detail);
      }
    }

    modHeader.addEventListener('click', () => {
      const isOpen = !zonesDiv.classList.contains('hidden');
      zonesDiv.classList.toggle('hidden');
      arrow.textContent = isOpen ? '\u25B6' : '\u25BC';
    });

    modGroup.append(modHeader, zonesDiv);
    zoneSidebarList.appendChild(modGroup);
  }
}

function selectZone(key) {
  selectedZoneKey = key;
  conflictZoneDiff = null; // reset; loaded lazily below
  renderZoneOverlays();
  renderZoneSidebar();

  // Pan map to center the selected zone
  const zc = zoneConflicts.find((z) => `${z.zx},${z.zy}` === key);
  if (zc) panToZone(zc.zx, zc.zy);

  // Object-level overlap for contested exterior sectors (lazy — each mod carries its .zone path)
  if (zc && zoneLayer === 'exterior' && zc.zonePaths && config && config.gamePath) {
    const reqKey = key;
    window.api.diffSectorConflict(zc.zonePaths, config.gamePath, zc.zx, zc.zy).then((res) => {
      if (selectedZoneKey !== reqKey) return; // a different sector was clicked since
      conflictZoneDiff = res || { baseline: false };
      renderZoneSidebar();
    }).catch(() => {});
  }

  // Expand the parent mod group and scroll sidebar to the active item
  const activeItem = zoneSidebarList.querySelector('.zone-conflict-item.active');
  if (activeItem) {
    const parentZones = activeItem.closest('.zone-mod-zones');
    if (parentZones && parentZones.classList.contains('hidden')) {
      parentZones.classList.remove('hidden');
      const arrow = parentZones.previousElementSibling?.querySelector('.zone-mod-arrow');
      if (arrow) arrow.textContent = '\u25BC';
    }
    activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// Center the map viewport on a zone (shared by conflicts + edits modes)
function panToZone(zx, zy) {
  const imgW = zoneMapImg.clientWidth;
  const imgH = zoneMapImg.clientHeight;
  const containerW = zoneMapContainer.clientWidth;
  const containerH = zoneMapContainer.clientHeight;
  const zoneW = imgW / 64;
  const zoneH = imgH / 64;
  const centerX = (zx + 0.5) * zoneW - containerW / 2;
  const centerY = (zy + 0.5) * zoneH - containerH / 2;
  zoneMapContainer.scrollLeft = Math.max(0, centerX);
  zoneMapContainer.scrollTop = Math.max(0, centerY);
}

// ===== "All Edits" mode (per-mod level edits) =====

function renderEditModSidebar() {
  const modFiles = Object.keys(allModEdits)
    .filter((mf) => (allModEdits[mf][zoneLayer] || []).length > 0)
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

  if (modFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'zone-no-conflicts';
    empty.textContent = t('zoneMap.noEdits', { layer: t('zoneMap.' + zoneLayer) });
    zoneSidebarList.appendChild(empty);
    return;
  }

  if (!selectedEditMod) {
    const hint = document.createElement('div');
    hint.className = 'zone-edit-hint';
    hint.textContent = t('zoneMap.selectModHint');
    zoneSidebarList.appendChild(hint);
  }

  for (const mf of modFiles) {
    const zones = allModEdits[mf][zoneLayer] || [];

    const item = document.createElement('div');
    item.className = 'zone-conflict-item';
    if (mf === selectedEditMod) item.classList.add('active');

    const name = document.createElement('span');
    name.className = 'zone-conflict-name';
    name.textContent = mf.replace(/\.mod$/i, '');

    const count = document.createElement('span');
    count.className = 'zone-conflict-count';
    count.textContent = t('zoneMap.zones', { count: zones.length });

    item.append(name, count);
    item.addEventListener('click', () => selectEditMod(mf));
    zoneSidebarList.appendChild(item);

    // Detail panel for the clicked zone, shown under its selected mod
    if (mf === selectedEditMod && selectedEditZoneKey) {
      const zone = zones.find((z) => `${z.zx},${z.zy}` === selectedEditZoneKey);
      if (zone) {
        const detail = document.createElement('div');
        detail.className = 'zone-conflict-detail';

        if (zone.items.length === 0) {
          // Exterior sector: object-level diff vs the base game (loaded lazily on click)
          renderSectorDiff(detail, zone);
        } else {
          const head = document.createElement('div');
          head.style.cssText = 'font-size:11px;color:#9a9aa8;padding-bottom:2px;';
          head.textContent = t('zoneMap.editsInZone', { x: zone.zx, y: zone.zy, count: zone.itemCount });
          detail.appendChild(head);
          for (const it of zone.items) {
            const row = document.createElement('div');
            row.style.cssText = 'font-size:11px;color:#b8b8c4;padding:1px 0 1px 6px;';
            row.textContent = `${it.name} → ${it.prop}`;
            detail.appendChild(row);
          }
          if (zone.itemCount > zone.items.length) {
            const more = document.createElement('div');
            more.style.cssText = 'font-size:11px;color:#9a9aa8;padding:1px 0 1px 6px;';
            more.textContent = t('zoneMap.andMore', { count: zone.itemCount - zone.items.length });
            detail.appendChild(more);
          }
        }
        zoneSidebarList.appendChild(detail);
      }
    }
  }
}

function renderEditOverlays(zoneW, zoneH) {
  if (!selectedEditMod) return;
  const zones = (allModEdits[selectedEditMod] || {})[zoneLayer] || [];
  for (const z of zones) {
    const zKey = `${z.zx},${z.zy}`;
    const el = document.createElement('div');
    el.className = 'zone-map-edit';
    if (zKey === selectedEditZoneKey) el.classList.add('selected');
    el.style.left = (z.zx * zoneW) + 'px';
    el.style.top = (z.zy * zoneH) + 'px';
    el.style.width = zoneW + 'px';
    el.style.height = zoneH + 'px';

    const label = document.createElement('div');
    label.className = 'zone-map-label';
    label.textContent = z.itemCount ? `${z.zx},${z.zy} (${z.itemCount})` : `${z.zx},${z.zy}`;
    el.appendChild(label);

    el.addEventListener('click', () => selectEditZone(z.zx, z.zy));
    zoneMapOverlays.appendChild(el);
  }
}

function selectEditMod(mf) {
  selectedEditMod = mf;
  selectedEditZoneKey = null;
  renderZoneOverlays();
  renderZoneSidebar();
  const zones = (allModEdits[mf] || {})[zoneLayer] || [];
  if (zones.length) panToZone(zones[0].zx, zones[0].zy);
}

function selectEditZone(zx, zy) {
  selectedEditZoneKey = `${zx},${zy}`;
  editZoneDiff = null; // reset; loaded lazily below
  renderZoneOverlays();
  renderZoneSidebar();
  const activeItem = zoneSidebarList.querySelector('.zone-conflict-item.active');
  if (activeItem) activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });

  // Object-level diff vs the base game (exterior sectors carry their .zone path)
  const zones = (allModEdits[selectedEditMod] || {})[zoneLayer] || [];
  const zone = zones.find((z) => `${z.zx},${z.zy}` === selectedEditZoneKey);
  if (zone && zone.zonePath && config && config.gamePath) {
    const reqKey = selectedEditZoneKey;
    window.api.diffSector(zone.zonePath, config.gamePath, zx, zy).then((res) => {
      if (selectedEditZoneKey !== reqKey) return; // a different sector was clicked since
      editZoneDiff = res || { baseline: false };
      renderZoneSidebar();
    }).catch(() => {});
  }
}

// Render the object-level diff (mod's sector vs the base game) as collapsible sections
function renderSectorDiff(detail, zone) {
  if (editZoneDiff === null) {
    const h = document.createElement('div'); h.style.cssText = 'font-size:9px;color:#888;';
    h.textContent = t('zoneMap.analyzing', { x: zone.zx, y: zone.zy }); detail.appendChild(h); return;
  }
  if (!editZoneDiff.baseline) {
    const h = document.createElement('div'); h.style.cssText = 'font-size:9px;color:#888;';
    h.textContent = t('zoneMap.sectorOverride', { x: zone.zx, y: zone.zy }); detail.appendChild(h); return;
  }
  const head = document.createElement('div');
  head.style.cssText = 'font-size:9px;color:#888;padding-bottom:3px;';
  head.textContent = t('zoneMap.sectorDiff', { x: zone.zx, y: zone.zy });
  detail.appendChild(head);

  const d = editZoneDiff;
  makeDiffSection(detail, t('zoneMap.diffMoved', { count: d.summary.moved }),
    d.moved.map((m) => `${m.name} — ${m.dist.toFixed(1)}u`), { open: true });
  makeDiffSection(detail, t('zoneMap.diffAdded', { count: d.summary.added }),
    d.added.map((a) => (a.count > 1 ? `${a.name} ×${a.count}` : a.name)), { caveat: true });
  makeDiffSection(detail, t('zoneMap.diffRemoved', { count: d.summary.removed }),
    d.removed.map((r) => (r.count > 1 ? `${r.name} ×${r.count}` : r.name)), { caveat: true });
}

// Render the per-mod object overlap for a contested exterior sector (what each mod changed + collisions).
function renderConflictOverlap(detail, zc) {
  const head = document.createElement('div');
  head.style.cssText = 'margin-top:6px;padding-top:4px;border-top:1px solid #333;font-size:9px;color:#888;';
  if (conflictZoneDiff === null) {
    head.textContent = t('zoneMap.analyzing', { x: zc.zx, y: zc.zy });
    detail.appendChild(head); return;
  }
  if (!conflictZoneDiff.baseline) {
    head.textContent = t('zoneMap.newSector', { x: zc.zx, y: zc.zy });
    detail.appendChild(head); return;
  }
  head.textContent = t('zoneMap.overlapTitle', { x: zc.zx, y: zc.zy });
  detail.appendChild(head);

  const d = conflictZoneDiff;
  const short = (f) => f.replace(/\.mod$/i, '');

  // Where the mods touch the SAME object — the real collisions load order can't reconcile.
  if (d.overlap.length) {
    makeDiffSection(detail, t('zoneMap.collisions', { count: d.overlap.length }),
      d.overlap.map((o) => `${o.name} — ${o.mods.map((m) => short(m.mod) + (m.kind === 'moved' ? ` ${m.dist.toFixed(1)}u` : ' ✕')).join(' vs ')}`),
      { open: true, caveat: true });
  } else {
    const none = document.createElement('div');
    none.className = 'sector-diff-item';
    none.style.paddingLeft = '0';
    none.textContent = t('zoneMap.noOverlap');
    detail.appendChild(none);
  }

  // What each mod changed in this sector (collapsed). → moved, + added, − removed.
  for (const m of d.mods) {
    const items = [
      ...m.moved.map((x) => `→ ${x.name} ${x.dist.toFixed(1)}u`),
      ...m.added.map((x) => `+ ${x.name}${x.count > 1 ? ` ×${x.count}` : ''}`),
      ...m.removed.map((x) => `− ${x.name}${x.count > 1 ? ` ×${x.count}` : ''}`),
    ];
    const total = m.summary.moved + m.summary.added + m.summary.removed;
    makeDiffSection(detail, `${short(m.mod)} · ${total}`, items, { caveat: true });
  }
}

// A collapsible "Moved / Added / Removed" group in the sector-diff panel
function makeDiffSection(parent, title, items, opts) {
  opts = opts || {};
  const section = document.createElement('div');
  section.className = 'sector-diff-section';
  const head = document.createElement('div');
  head.className = 'sector-diff-head';
  if (opts.caveat) head.title = t('zoneMap.diffCaveat');
  const arrow = document.createElement('span');
  arrow.className = 'sector-diff-arrow';
  const label = document.createElement('span');
  label.textContent = title + (opts.caveat ? ' ⓘ' : '');
  head.append(arrow, label);
  const list = document.createElement('div');
  list.className = 'sector-diff-list';
  for (const it of items.slice(0, 40)) {
    const row = document.createElement('div');
    row.className = 'sector-diff-item';
    row.textContent = it;
    list.appendChild(row);
  }
  if (items.length > 40) {
    const more = document.createElement('div');
    more.className = 'sector-diff-item';
    more.style.color = '#666';
    more.textContent = t('zoneMap.andMore', { count: items.length - 40 });
    list.appendChild(more);
  }
  const expanded = !!opts.open && items.length > 0;
  if (!expanded) list.classList.add('hidden');
  arrow.textContent = items.length === 0 ? '·' : (expanded ? '▾' : '▸');
  head.addEventListener('click', () => {
    if (!items.length) return;
    const collapsed = list.classList.toggle('hidden');
    arrow.textContent = collapsed ? '▸' : '▾';
  });
  section.append(head, list);
  parent.appendChild(section);
}

// Show All toggle
zoneShowAllBtn.addEventListener('click', () => {
  showAllZones = !showAllZones;
  zoneShowAllBtn.textContent = showAllZones ? t('zoneMap.hideAll') : t('zoneMap.showAll');
  renderZoneOverlays();
});

// Layer toggle (exterior / interior)
zoneLayerBtn.addEventListener('click', () => {
  zoneLayer = zoneLayer === 'exterior' ? 'interior' : 'exterior';
  zoneLayerBtn.textContent = zoneLayer === 'exterior' ? t('zoneMap.exterior') : t('zoneMap.interior');
  if (mapMode === 'edits') {
    selectedEditZoneKey = null; // keep the selected mod; redraw its zones for the new layer
  } else {
    zoneConflicts = allZoneConflicts[zoneLayer];
    selectedZoneKey = null;
  }
  renderZoneOverlays();
  renderZoneSidebar();
});

// Mode toggle (Conflicts / All Edits)
zoneModeBtn.addEventListener('click', () => {
  mapMode = mapMode === 'conflicts' ? 'edits' : 'conflicts';
  zoneModeBtn.textContent = mapMode === 'conflicts' ? t('zoneMap.modeEdits') : t('zoneMap.modeConflicts');
  if (zoneMapTitle) zoneMapTitle.textContent = mapMode === 'conflicts' ? t('zoneMap.title') : t('zoneMap.titleEdits');
  const titleEl = document.querySelector('#zone-map-sidebar .zone-sidebar-title');
  if (titleEl) titleEl.textContent = mapMode === 'conflicts' ? t('zoneMap.sidebarTitle') : t('zoneMap.sidebarEditsTitle');
  selectedZoneKey = null;
  selectedEditMod = null;
  selectedEditZoneKey = null;
  renderZoneOverlays();
  renderZoneSidebar();
});

// Zoom via mouse wheel
zoneMapContainer.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = e.deltaY > 0 ? -mapZoomSpeed : mapZoomSpeed;
  const oldScale = mapScale;
  mapScale = Math.max(0.5, Math.min(6, mapScale + delta));

  // Zoom toward cursor position
  const rect = zoneMapContainer.getBoundingClientRect();
  const mx = e.clientX - rect.left + zoneMapContainer.scrollLeft;
  const my = e.clientY - rect.top + zoneMapContainer.scrollTop;
  const ratio = mapScale / oldScale;

  updateMapTransform();
  renderZoneOverlays();

  // Adjust scroll to keep cursor point stable
  zoneMapContainer.scrollLeft = mx * ratio - (e.clientX - rect.left);
  zoneMapContainer.scrollTop = my * ratio - (e.clientY - rect.top);
}, { passive: false });

// Pan via mouse drag
zoneMapContainer.addEventListener('mousedown', (e) => {
  if (e.target.classList.contains('zone-map-highlight') || e.target.classList.contains('zone-map-edit') || e.target.classList.contains('zone-map-label')) return;
  mapDragging = true;
  mapDragStartX = e.clientX;
  mapDragStartY = e.clientY;
  mapPanStartX = zoneMapContainer.scrollLeft;
  mapPanStartY = zoneMapContainer.scrollTop;
  zoneMapContainer.classList.add('dragging');
  e.preventDefault();
});

document.addEventListener('mousemove', (e) => {
  if (!mapDragging) return;
  zoneMapContainer.scrollLeft = mapPanStartX - (e.clientX - mapDragStartX);
  zoneMapContainer.scrollTop = mapPanStartY - (e.clientY - mapDragStartY);
});

document.addEventListener('mouseup', () => {
  if (mapDragging) {
    mapDragging = false;
    zoneMapContainer.classList.remove('dragging');
  }
});

// Keep showZoneOnMap for clicking from conflict view
function showZoneOnMap(zoneFile) {
  if (!conflictData) return;
  openZoneMap(zoneFile);
}

// Make container scrollable for pan
zoneMapContainer.style.overflow = 'auto';

// ===== Status Bar =====

const toastContainer = document.getElementById('toast-container');

// Transient feedback anchored to the top-right, where every action button lives.
// The status bar still holds the persistent "what is happening" line.
function showToast(message, type) {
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
  let dismissTimer = null;
  let removeTimer = null;
  const dismiss = () => {
    clearTimeout(dismissTimer);
    if (el.classList.contains('toast-out')) return;
    el.classList.add('toast-out');
    removeTimer = setTimeout(() => el.remove(), 300);
  };
  const schedule = (ms) => {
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

function setStatus(msg, type) {
  if (type === 'error') {
    // Errors stay put: a toast can be missed if the user looked away.
    statusBar.textContent = msg;
    statusBar.className = 'status-bar error';
    showToast(msg, 'error');
    return;
  }
  if (type === 'success') {
    // Success is transient. Echoing it in the status bar duplicated the toast and
    // left a stale sentence sitting there for the rest of the session.
    showToast(msg, 'success');
    statusBar.textContent = t('status.ready');
    statusBar.className = 'status-bar';
    return;
  }
  const busy = statusBar.classList.contains('busy');
  statusBar.textContent = msg;
  // Progress updates arrive while a long operation runs; they must not drop the
  // "busy" class or the spinner disappears after the first event.
  statusBar.className = busy ? 'status-bar busy' : 'status-bar';
}

// Long operations: spinner in the status bar so "nothing happened" never happens.
function setBusy(msg) {
  setStatus(msg);
  statusBar.classList.add('busy');
}

function clearBusy() {
  statusBar.classList.remove('busy');
}

function updateDepStatus() {
  let depProblems = 0;
  const problemMods = new Set();
  for (const mod of mods) {
    if (!isActiveSlot(mod)) continue;
    const deps = (mod.dependencies || []).concat(mod.references || []);
    for (const dep of deps) {
      const depMod = findDepMod(dep);
      if (!depMod || !depMod.active) {
        depProblems++;
        problemMods.add(mod.displayName);
      }
    }
  }
  if (depProblems > 0) {
    setStatus(t('status.depWarning', { count: depProblems, mods: problemMods.size }), 'error');
  } else {
    setStatus(t('status.ready'));
  }
}

// ===== Load Order Computation =====

function computeLoadOrder() {
  const result = [];
  const seen = new Set();
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  // Add uncategorized at end
  sorted.push({ id: UNCATEGORIZED });

  for (const cat of sorted) {
    const catMods = getModsForCategory(cat.id);
    for (const mod of catMods) {
      // mods.cfg stores filenames, so a duplicated name is written once.
      if (isActiveSlot(mod) && !seen.has(mod.filename)) {
        seen.add(mod.filename);
        result.push(mod.filename);
      }
    }
  }
  return result;
}

// ===== Category Helpers =====

// categories[].name stays English on purpose: it is the stable key used by the
// export format, the AI prompt and the auto-sort rules. Only what the user sees is
// translated. Renaming a category renames the stored value, in which case there is
// no mapping and the user's own text is shown as-is.
const CATEGORY_LABEL_KEYS = {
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

function categoryLabel(cat) {
  if (!cat) return '';
  const key = CATEGORY_LABEL_KEYS[String(cat.name || '').toLowerCase().trim()];
  if (!key) return cat.name;
  const label = t(key);
  return label === key ? cat.name : label;
}

function getModsForCategory(catId, includeIgnored = false) {
  const catMods = mods.filter((m) => m.category === catId && (includeIgnored || !ignoredMods.has(m.filename)));
  const orderList = modOrders[catId] || [];

  catMods.sort((a, b) => {
    const ai = orderList.indexOf(a.filename);
    const bi = orderList.indexOf(b.filename);
    // Mods in the order list come first, in that order
    if (ai >= 0 && bi >= 0) {
      if (ai !== bi) return ai - bi;
      // Two copies of one filename share a slot: show the loaded one first.
      if (!!a.shadowed !== !!b.shadowed) return a.shadowed ? 1 : -1;
      return 0;
    }
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return a.displayName.localeCompare(b.displayName);
  });

  return catMods;
}

function generateId() {
  return 'cat-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function randomColor() {
  const colors = ['#4a9f4a', '#4a6fa5', '#a54a4a', '#a5894a', '#7a4aa5', '#4aa5a5', '#a54a7a', '#6b8f3e'];
  return colors[Math.floor(Math.random() * colors.length)];
}

// ===== Persist =====

let lastConfigSaveErrorToastAt = 0;

async function persistConfig() {
  config.categories = categories;
  config.modCategories = modCategories;
  config.modOrders = modOrders;
  config.modNotes = modNotes;
  config.ignoredMods = [...ignoredMods];
  config.autoIgnoredTools = [...autoIgnoredTools];
  config.duplicatePrimary = duplicatePrimary;
  config.duplicateAcknowledged = duplicateAcknowledged;
  config.uncategorizedPinned = uncategorizedPinned;
  config.pinnedUncatSide = pinnedUncatSide;
  config.kenshiTheme = document.body.classList.contains('kenshi-theme');
  config.tutorialDismissed = tutorialDismissed;
  config.hideUncatWarning = hideUncatWarning;
  config.verticalLayout = verticalLayout;
  config.minimizedCategories = [...minimizedCategories];
  config.detailPanelWidth = detailPanelWidth;
  config.pinnedPanelWidth = pinnedPanelWidth;
  // Keep the active profile in sync with the working copy.
  if (config.profiles && config.activeProfileId && config.profiles[config.activeProfileId]) {
    const existing = config.profiles[config.activeProfileId];
    config.profiles[config.activeProfileId] = profileSnapshot(existing.name, existing);
  }
  try {
    await window.api.saveConfig(config);
  } catch (e) {
    // A failed save (e.g. the config backup could not be written, so the
    // backend refused to overwrite the last recoverable copy) must not be
    // silent: most callers fire and forget. Toast at most once per 10s so
    // repeated edits do not spam, and keep rejecting for awaiting callers.
    const now = Date.now();
    if (now - lastConfigSaveErrorToastAt > 10000) {
      lastConfigSaveErrorToastAt = now;
      showToast(t('status.configSaveFailed', { error: String(e) }), 'error');
    }
    throw e;
  }
}

// ===== Undo & Redo =====
// Snapshot-based: every mutation below records the previous categories,
// assignments, orders, notes and per-mod state; Ctrl+Z undoes, Ctrl+Y / Ctrl+Shift+Z redoes.

const undoStack = [];
const redoStack = [];
const UNDO_LIMIT = 20;
const undoBtn = document.getElementById('undo-btn');
const redoBtn = document.getElementById('redo-btn');

function captureUndoSnapshot() {
  return {
    categories: categories.map((c) => ({ ...c })),
    modCategories: { ...modCategories },
    modOrders: Object.fromEntries(
      Object.entries(modOrders).map(([key, list]) => [key, [...list]]),
    ),
    modNotes: { ...modNotes },
    ignoredMods: [...ignoredMods],
    modState: Object.fromEntries(
      mods.map((m) => [m.filename, { category: m.category, active: m.active }]),
    ),
  };
}

function restoreUndoSnapshot(snapshot) {
  categories = snapshot.categories;
  modCategories = snapshot.modCategories;
  modOrders = snapshot.modOrders;
  modNotes = snapshot.modNotes;
  ignoredMods = new Set(Array.isArray(snapshot.ignoredMods) ? snapshot.ignoredMods : []);
  for (const mod of mods) {
    const state = snapshot.modState[mod.filename];
    if (state) {
      mod.category = state.category;
      mod.active = ignoredMods.has(mod.filename) ? false : state.active;
    }
  }
}

function updateUndoRedoButtons() {
  if (undoBtn) undoBtn.disabled = undoStack.length === 0;
  if (redoBtn) redoBtn.disabled = redoStack.length === 0;
}

function markConflictsStale() {
  if (!conflictData || conflictsStale) return;
  conflictsStale = true;
  requestAnimationFrame(() => {
    if (conflictsStale && tabConflicts?.classList.contains('active')) {
      renderConflictsTab();
    }
  });
}

function pushUndo() {
  undoStack.push(captureUndoSnapshot());
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  updateUndoRedoButtons();
}

async function undoLast() {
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
  persistConfig();
  renderColumns();
  updateUndoRedoButtons();
  setStatus(t('status.undone'), 'success');
}

async function redoLast() {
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
  persistConfig();
  renderColumns();
  updateUndoRedoButtons();
  setStatus(t('status.redone'), 'success');
}

undoBtn?.addEventListener('click', () => undoLast());
redoBtn?.addEventListener('click', () => redoLast());

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  const isUndo = key === 'z' && !e.shiftKey;
  const isRedo = (key === 'y' && !e.shiftKey) || (key === 'z' && e.shiftKey);
  if (!isUndo && !isRedo) return;
  const target = e.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) {
    return;
  }
  e.preventDefault();
  if (isUndo) undoLast();
  else redoLast();
});

function getAllModsVisualOrder() {
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  sorted.push({ id: UNCATEGORIZED });
  const ordered = [];
  for (const cat of sorted) {
    for (const m of getModsForCategory(cat.id)) {
      ordered.push(m.filename);
    }
  }
  return ordered;
}

function getVisibleModsInCategory(catId) {
  const showIgnored = boardFilter === 'ignored';
  let list = getModsForCategory(catId, showIgnored);
  if (activeOnlyFilter && !showIgnored) {
    list = list.filter((m) => m.active);
  }
  if (boardFilter !== 'all') {
    const ctx = getBoardFilterContext();
    list = list.filter((m) => window.BeepSelection.modMatchesFacet(m, boardFilter, ctx));
  }
  const pinnedQuery = (uncategorizedPinned && catId === UNCATEGORIZED)
    ? (document.querySelector('#pinned-uncat-panel .pinned-search-input')?.value || '').trim().toLowerCase()
    : '';
  const query = pinnedQuery || (globalSearchInput?.value || '').trim().toLowerCase();
  if (query) {
    list = list.filter((m) => window.BeepSelection.modMatchesQuery(m, query, modNotes, pinnedQuery ? 'all' : searchScope));
  }
  return list;
}

function getSelectedPrimaryMods() {
  return window.BeepSelection.dedupePrimaryMods(mods.filter((m) => selectedMods.has(m.filename)));
}

function setModsActiveBulk(targetMods, turnOn) {
  const uniqueTargets = window.BeepSelection.dedupePrimaryMods(targetMods)
    .filter((m) => !m.shadowed && !ignoredMods.has(m.filename));
  if (uniqueTargets.length === 0) return 0;
  const filenames = uniqueTargets.map((m) => m.filename);
  const wouldChange = uniqueTargets.some((m) => Boolean(m.active) !== Boolean(turnOn));
  if (!wouldChange) return 0;

  pushUndo();
  const { changedCount } = window.BeepSelection.applyBulkActiveState(mods, filenames, turnOn);
  syncModCategories();
  persistConfig();
  renderColumns();
  setStatus(t(turnOn ? 'status.enabledMods' : 'status.disabledMods', { count: changedCount }), 'success');
  return changedCount;
}

function setModsIgnoredBulk(targetMods, shouldIgnore) {
  const uniqueTargets = window.BeepSelection.dedupePrimaryMods(targetMods);
  const changed = uniqueTargets.filter((m) => ignoredMods.has(m.filename) !== Boolean(shouldIgnore));
  if (changed.length === 0) return 0;

  pushUndo();
  for (const mod of changed) {
    if (shouldIgnore) {
      ignoredMods.add(mod.filename);
      setModActive(mod.filename, false);
      selectedMods.delete(mod.filename);
      if (selectedMod?.filename === mod.filename) selectedMod = null;
    } else {
      ignoredMods.delete(mod.filename);
    }
  }
  if (!shouldIgnore && ignoredMods.size === 0 && boardFilter === 'ignored') {
    boardFilter = 'all';
    updateBoardFilterUI();
  }
  markConflictsStale();
  syncModCategories();
  persistConfig();
  renderColumns();
  setStatus(
    t(shouldIgnore ? 'status.ignoredMods' : 'status.restoredMods', { count: changed.length }),
    'success',
  );
  return changed.length;
}

function toggleSelectedModsActive() {
  const selected = getSelectedPrimaryMods();
  const target = window.BeepSelection.decideBulkToggleTarget(selected);
  if (target === null) return 0;
  return setModsActiveBulk(selected, target);
}

function moveModsBulkToCategory(targetMods, catId) {
  const uniqueTargets = window.BeepSelection.dedupePrimaryMods(targetMods);
  if (uniqueTargets.length === 0) return;

  pushUndo();
  for (const m of uniqueTargets) {
    moveMod(m, catId, null, true);
  }
  syncModCategories();
  persistConfig();
  selectedMods.clear();
  selectedMod = null;
  lastClickedMod = null;
  renderColumns();

  const catObj = catId === UNCATEGORIZED
    ? { id: UNCATEGORIZED, name: 'Uncategorized' }
    : categories.find((c) => c.id === catId);
  const label = catObj ? categoryLabel(catObj) : catId;
  setStatus(t('status.movedMods', { count: uniqueTargets.length, category: label }), 'success');
}

function clearMultiSelection() {
  selectedMods.clear();
  selectedMod = null;
  lastClickedMod = null;
  renderColumns();
}

function selectAllVisibleInCategory(catId) {
  const visible = catId
    ? getVisibleModsInCategory(catId)
    : [...categories.sort((a, b) => a.order - b.order).map((c) => c.id), UNCATEGORIZED]
      .flatMap((cid) => getVisibleModsInCategory(cid));
  const unique = window.BeepSelection.dedupePrimaryMods(visible);
  selectedMods.clear();
  for (const m of unique) {
    selectedMods.add(m.filename);
  }
  selectedMod = unique[0] || null;
  lastClickedMod = unique[unique.length - 1] || null;
  detailBackStack.length = 0;
  renderColumns();
  if (unique.length > 0) {
    setStatus(t('status.selectedMods', { count: unique.length }), 'success');
  }
}

document.addEventListener('keydown', (e) => {
  if (mainScreen?.classList.contains('hidden')) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  const target = e.target;
  if (
    target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target?.isContentEditable
  ) {
    return;
  }

  if (e.key === 'Escape') {
    const menuOpen = !contextMenu.classList.contains('hidden') || !modContextMenu.classList.contains('hidden');
    if (menuOpen) {
      e.preventDefault();
      hideContextMenu();
      return;
    }
    if (selectedMods.size > 1) {
      e.preventDefault();
      clearMultiSelection();
    }
    return;
  }

  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    const targetCat = lastClickedMod?.category || selectedMod?.category || null;
    selectAllVisibleInCategory(targetCat);
    return;
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key === ' ' && selectedMods.size > 0) {
    if (target instanceof HTMLButtonElement) return;
    e.preventDefault();
    toggleSelectedModsActive();
  }
});

function syncModCategories() {
  markConflictsStale();
  // Rebuild modCategories and modOrders from current mod state
  modCategories = {};
  for (const mod of mods) {
    if (mod.category !== UNCATEGORIZED) {
      modCategories[mod.filename] = mod.category;
    }
  }
  // Rebuild modOrders per category
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  sorted.push({ id: UNCATEGORIZED });
  for (const cat of sorted) {
    const catMods = getModsForCategory(cat.id);
    // Duplicate copies share a filename; the order list holds one slot.
    modOrders[cat.id] = [...new Set(catMods.map((m) => m.filename))];
  }
}

// ===== Rendering =====

function renderColumns(opts = {}) {
  // Two copies of one filename must never land in different columns.
  syncDuplicateCategories();
  // Preserve scroll position across re-renders
  const savedScrollTop = columnsContainer.scrollTop;
  const savedScrollLeft = columnsContainer.scrollLeft;
  // Also save pinned panel mod list scroll
  const pinnedModsList = document.querySelector('#pinned-uncat-panel .column-mods');
  const savedPinnedScroll = pinnedModsList ? pinnedModsList.scrollTop : 0;
  // Save per-column scroll positions
  const savedColScrolls = {};
  for (const col of document.querySelectorAll('.column-mods')) {
    const catId = col.closest('.category-column')?.dataset.category;
    if (catId) savedColScrolls[catId] = col.scrollTop;
  }
  columnsContainer.innerHTML = '';

  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const allCats = [...sorted, { id: UNCATEGORIZED, name: 'Uncategorized', color: '#555' }];

  // Pre-compute global load order numbers for active mods
  const globalOrder = {};
  let orderNum = 1;
  for (const cat of allCats) {
    const catMods = getModsForCategory(cat.id);
    for (const mod of catMods) {
      if (isActiveSlot(mod)) {
        globalOrder[mod.filename] = orderNum++;
      }
    }
  }

  // Render columns
  const pinnedPanel = document.getElementById('pinned-uncat-panel');
  const pinnedHandle = document.getElementById('pinned-resize-handle');
  // Preserve search value across re-renders
  const prevSearch = pinnedPanel.querySelector('.pinned-search-input');
  const searchVal = prevSearch ? prevSearch.value : '';
  pinnedPanel.innerHTML = '';

  for (const cat of allCats) {
    const column = createColumn(cat.id, categoryLabel(cat), cat.color || '#555', globalOrder);
    if (uncategorizedPinned && cat.id === UNCATEGORIZED) {
      // Add search filter input
      const searchBox = document.createElement('div');
      searchBox.className = 'pinned-search';
      const searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'pinned-search-input';
      searchInput.placeholder = t('search.placeholder');
      searchInput.value = searchVal;
      searchBox.appendChild(searchInput);

      searchInput.addEventListener('input', () => {
        const query = searchInput.value.trim().toLowerCase();
        if (!query && globalSearchInput?.value) {
          applyGlobalSearchFilter();
          return;
        }
        const cards = pinnedPanel.querySelectorAll('.mod-card');
        cards.forEach((card) => {
          const mod = mods.find((m) => m.filename === card.dataset.filename && !m.shadowed)
            || mods.find((m) => m.filename === card.dataset.filename);
          const matched = mod
            ? window.BeepSelection.modMatchesQuery(mod, query, modNotes, 'all')
            : (card.querySelector('.card-name')?.textContent || '').toLowerCase().includes(query);
          card.style.display = matched ? '' : 'none';
        });
      });

      pinnedPanel.appendChild(searchBox);
      pinnedPanel.appendChild(column);
      pinnedPanel.classList.remove('hidden');
      pinnedHandle.classList.remove('hidden');

      // Apply existing filter
      if (searchVal) {
        requestAnimationFrame(() => searchInput.dispatchEvent(new Event('input')));
      }
    } else {
      columnsContainer.appendChild(column);
    }
  }

  if (!uncategorizedPinned) {
    pinnedPanel.classList.add('hidden');
    pinnedHandle.classList.add('hidden');
  }

  // Clear just-moved tracking after cards are created
  justMovedMods.clear();

  // Restore scroll positions after layout (skipped when locateAndSelectMod is scrolling to a target)
  if (!opts.skipScrollRestore) {
    requestAnimationFrame(() => {
      columnsContainer.scrollTop = savedScrollTop;
      columnsContainer.scrollLeft = savedScrollLeft;
      // Restore pinned panel scroll
      const newPinnedMods = document.querySelector('#pinned-uncat-panel .column-mods');
      if (newPinnedMods) newPinnedMods.scrollTop = savedPinnedScroll;
      // Restore per-column scroll positions
      for (const col of document.querySelectorAll('.column-mods')) {
        const catId = col.closest('.category-column')?.dataset.category;
        if (catId && savedColScrolls[catId]) col.scrollTop = savedColScrolls[catId];
      }
    });
  }

  updateDetailPanel();
  updateDepStatus();
  updateHealthBadge();
  updateActiveOnlyBtn();
  updateUncatWarningBar();
  updateSaveStateUI();
  updateUndoRedoButtons();
  updateCollapseAllBtn();
  updateBoardFilterUI();
  updateConflictsTabBadge();
  updateExtensionsButtonState();
  if (globalSearchInput?.value) applyGlobalSearchFilter();
}

// ===== Category drag-reorder =====
// Dragging a column header reorders the categories. Order values are rewritten to
// 0..n-1 afterwards, the same normalisation the delete path uses, so nothing has to
// know about gaps.
let draggingCatId = null;

function reorderCategory(sourceId, targetId, before) {
  if (!sourceId || !targetId || sourceId === targetId) return;
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const srcIdx = sorted.findIndex((c) => c.id === sourceId);
  if (srcIdx < 0) return;

  const [moved] = sorted.splice(srcIdx, 1);
  const dstIdx = sorted.findIndex((c) => c.id === targetId);
  if (dstIdx < 0) return;

  pushUndo();
  sorted.splice(before ? dstIdx : dstIdx + 1, 0, moved);
  sorted.forEach((c, i) => { c.order = i; });

  syncModCategories();
  persistConfig();
  renderColumns();
}

function createColumn(catId, name, color, globalOrder) {
  const col = document.createElement('div');
  col.className = 'category-column';
  col.dataset.category = catId;

  // Header
  const header = document.createElement('div');
  header.className = 'column-header';
  header.style.borderTopColor = color;

  const showIgnored = boardFilter === 'ignored';
  const catMods = getModsForCategory(catId, showIgnored);
  const activeInCat = catMods.filter(isActiveSlot);
  const facetCtx = boardFilter !== 'all' ? getBoardFilterContext() : null;
  let visibleCatMods = (activeOnlyFilter && !showIgnored) ? catMods.filter((m) => m.active) : catMods;
  if (facetCtx) {
    visibleCatMods = visibleCatMods.filter((m) => window.BeepSelection.modMatchesFacet(m, boardFilter, facetCtx));
  }

  const headerName = document.createElement('span');
  headerName.className = 'column-header-name';
  headerName.textContent = name;
  // Make name clickable to rename (not for uncategorized)
  if (catId !== UNCATEGORIZED) {
    headerName.classList.add('column-header-name-editable');
    headerName.title = t('category.clickRename');
    headerName.addEventListener('click', async (e) => {
      e.stopPropagation();
      const cat = categories.find((c) => c.id === catId);
      if (!cat) return;
      const newName = await showInputModal(t('category.namePrompt'), cat.name);
      if (newName && newName.trim()) {
        pushUndo();
        cat.name = newName.trim();
        syncModCategories();
        persistConfig();
        renderColumns();
      }
    });
  }

  const headerCount = document.createElement('span');
  headerCount.className = 'column-header-count';
  // Duplicate copies share a filename, so count mod slots, not cards.
  const modCountText = `${new Set(visibleCatMods.map((m) => m.filename)).size}`;
  if (activeInCat.length > 0) {
    const first = globalOrder[activeInCat[0].filename];
    const last = globalOrder[activeInCat[activeInCat.length - 1].filename];
    headerCount.textContent = `(${modCountText}) #${first}-${last}`;
  } else {
    headerCount.textContent = `(${modCountText})`;
  }

  // Collapse/expand button
  const minimizeBtn = document.createElement('span');
  minimizeBtn.className = 'column-move-btn';
  const isMinimized = minimizedCategories.has(catId);
  minimizeBtn.textContent = isMinimized ? '+' : '\u2212';
  minimizeBtn.title = isMinimized ? t('category.expand') : t('category.collapse');
  minimizeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (minimizedCategories.has(catId)) {
      minimizedCategories.delete(catId);
    } else {
      minimizedCategories.add(catId);
    }
    updateCollapseAllBtn();
    persistConfig();
    renderColumns();
  });

  // Right-click context menu (both regular categories and Uncategorized)
  header.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, catId);
  });

  if (catId !== UNCATEGORIZED) {

    // ---- Drag the header to reorder categories ----
    header.draggable = true;

    header.addEventListener('dragstart', (e) => {
      draggingCatId = catId;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', catId);

      // Same trap as the mod cards: the header sits inside a scrolling area, so the
      // browser's default drag image becomes the whole column. Build a small one.
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.style.width = `${Math.max(120, Math.min(220, header.offsetWidth))}px`;
      const item = document.createElement('div');
      item.className = 'drag-ghost-item';
      item.textContent = name;
      ghost.appendChild(item);
      document.body.appendChild(ghost);
      void ghost.offsetWidth;
      e.dataTransfer.setDragImage(ghost, 12, 12);
      setTimeout(() => ghost.remove(), 0);

      requestAnimationFrame(() => col.classList.add('column-dragging'));
    });

    header.addEventListener('dragover', (e) => {
      if (!draggingCatId || draggingCatId === catId) return;
      // Stop the column's own drop handler from treating this as "move mods here".
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const rect = header.getBoundingClientRect();
      const before = verticalLayout
        ? e.clientY < rect.top + rect.height / 2
        : e.clientX < rect.left + rect.width / 2;
      col.classList.toggle('drop-before', before);
      col.classList.toggle('drop-after', !before);
    });

    header.addEventListener('dragleave', () => {
      col.classList.remove('drop-before', 'drop-after');
    });

    header.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const before = col.classList.contains('drop-before');
      col.classList.remove('drop-before', 'drop-after');
      const source = draggingCatId;
      draggingCatId = null;
      reorderCategory(source, catId, before);
    });

    header.addEventListener('dragend', () => {
      draggingCatId = null;
      col.classList.remove('column-dragging');
      document.querySelectorAll('.drop-before, .drop-after').forEach((el) => {
        el.classList.remove('drop-before', 'drop-after');
      });
    });

    const headerRow1 = document.createElement('div');
    headerRow1.className = 'column-header-row';
    headerRow1.append(headerName, headerCount);

    // Color button
    const colorBtn = document.createElement('span');
    colorBtn.className = 'column-move-btn';
    colorBtn.style.backgroundColor = color;
    colorBtn.style.width = '16px';
    colorBtn.style.height = '16px';
    colorBtn.style.borderRadius = '3px';
    colorBtn.style.display = 'inline-block';
    colorBtn.textContent = '';
    colorBtn.title = t('category.changeColorTooltip');
    colorBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      colorPicker.value = color;
      colorPicker.dataset.catId = catId;
      colorPicker.click();
    });

    // Only colour and collapse stay on the header. Enabling, reordering and
    // deleting a category all live in the right-click menu: the header used to
    // carry six controls and was louder than the mods it described.
    const headerRow2 = document.createElement('div');
    headerRow2.className = 'column-header-row';
    headerRow2.append(colorBtn, minimizeBtn);

    header.append(headerRow1, headerRow2);
  } else {
    const headerRow1 = document.createElement('div');
    headerRow1.className = 'column-header-row';
    headerRow1.append(headerName, headerCount);

    const headerRow2 = document.createElement('div');
    headerRow2.className = 'column-header-row';
    headerRow2.append(minimizeBtn);

    header.append(headerRow1, headerRow2);
  }

  col.appendChild(header);

  // Mod list
  const modsList = document.createElement('div');
  modsList.className = 'column-mods';
  if (minimizedCategories.has(catId)) modsList.classList.add('hidden');
  modsList.dataset.category = catId;
  modsList.addEventListener('click', (e) => {
    if ((e.target === modsList || e.target.classList.contains('column-empty')) && selectedMods.size > 0) {
      clearMultiSelection();
    }
  });

  for (const mod of visibleCatMods) {
    modsList.appendChild(createModCard(mod, color, globalOrder));
  }

  // An empty column used to be a blank rectangle. Say what goes there instead.
  if (visibleCatMods.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'column-empty';
    empty.textContent = t(catId === UNCATEGORIZED ? 'category.emptyUncat' : 'category.emptyColumn');
    modsList.appendChild(empty);
  }

  // Drop zone for the column (empty area)
  modsList.addEventListener('dragover', (e) => {
    if (draggingCatId) return; // reordering a column header, not moving mods
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // Highlight column when over list whitespace or empty-state hint
    if (e.target === modsList || e.target.classList.contains('column-empty')) {
      col.classList.add('drag-over-column');
    }
  });

  modsList.addEventListener('dragleave', (e) => {
    if (e.target === modsList || e.target.classList.contains('column-empty')) {
      col.classList.remove('drag-over-column');
    }
  });

  modsList.addEventListener('drop', (e) => {
    if (draggingCatId) return;
    e.preventDefault();
    col.classList.remove('drag-over-column');
    const data = e.dataTransfer.getData('text/plain');
    if (!data) return;
    const filenames = data.split('\n').filter(Boolean);

    // If dropping on empty area of column (including .column-empty hint), append to end
    if (e.target === modsList || e.target === col || e.target.classList.contains('column-empty')) {
      const isBulk = filenames.length > 1;
      if (isBulk) pushUndo();
      for (const fn of filenames) {
        const mod = mods.find((m) => m.filename === fn);
        if (mod) moveMod(mod, catId, null, isBulk);
      }
      if (isBulk) { syncModCategories(); persistConfig(); renderColumns(); }
    }
  });

  col.appendChild(modsList);
  return col;
}

function createModCard(mod, catColor, globalOrder) {
  const card = document.createElement('div');
  card.className = 'mod-card';
  const modIgnored = ignoredMods.has(mod.filename);
  card.style.borderLeftColor = catColor;
  if (!mod.active) card.classList.add('inactive');
  if (modIgnored) card.classList.add('mod-ignored');
  const isSelected = selectedMods.has(mod.filename)
    && (selectedMods.size > 1 || !selectedMod || selectedMod.filename !== mod.filename || selectedMod.filePath === mod.filePath);
  if (isSelected) card.classList.add('selected');

  // Flash animation for just-moved mods
  if (justMovedMods.has(mod.filename)) {
    card.classList.add('mod-placed');
    card.addEventListener('animationend', () => card.classList.remove('mod-placed'), { once: true });
  }
  card.dataset.filename = mod.filename;
  if (mod.shadowed) card.classList.add('mod-shadowed');

  // Load order number (replaces drag handle)
  const handle = document.createElement('span');
  handle.className = 'card-handle';
  const num = globalOrder[mod.filename];
  handle.textContent = mod.shadowed ? '\u2014' : (num != null ? num : '');
  if (mod.shadowed) handle.title = t('duplicate.shadowedHandle');

  // Checkbox
  const cbWrap = document.createElement('span');
  cbWrap.className = 'card-checkbox';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = mod.active;
  cb.disabled = !!mod.shadowed || modIgnored;
  if (mod.shadowed) cb.title = t('duplicate.shadowedCheckbox');
  cb.addEventListener('change', (e) => {
    e.stopPropagation();
    if (selectedMods.size > 1 && selectedMods.has(mod.filename)) {
      setModsActiveBulk(getSelectedPrimaryMods(), cb.checked);
    } else {
      toggleModActive(mod);
    }
  });
  cb.addEventListener('click', (e) => e.stopPropagation());
  cbWrap.appendChild(cb);

  // Name
  const name = document.createElement('span');
  name.className = 'card-name';
  name.textContent = mod.displayName;

  // Source badge
  const src = document.createElement('span');
  src.className = 'card-source';
  const badge = document.createElement('span');
  badge.className = 'source-badge ' + mod.source;
  badge.textContent = mod.source;
  src.appendChild(badge);

  // Link badge for symlinked Steam mods
  let linkBadge = null;
  if (mod.source === 'steam' && !mod.shadowed && linkedMods.has(mod.filename)) {
    linkBadge = document.createElement('span');
    linkBadge.className = 'link-badge';
    linkBadge.textContent = '\uD83D\uDD17';
    linkBadge.title = t('symlinks.linked');
  }

  // Duplicate-copy marker: one copy is loaded, the other can be promoted.
  let duplicateBadge = null;
  if (mod.duplicateGroup) {
    duplicateBadge = document.createElement('span');
    duplicateBadge.className = 'duplicate-badge' + (mod.shadowed ? ' shadowed' : '');
    if (mod.shadowed) {
      duplicateBadge.textContent = t('duplicate.shadowed');
      duplicateBadge.title = t('duplicate.shadowedTooltip', { path: mod.primaryPath || '' });
      duplicateBadge.setAttribute('role', 'button');
      duplicateBadge.setAttribute('aria-label', duplicateBadge.title);
      duplicateBadge.tabIndex = 0;
      duplicateBadge.addEventListener('click', (e) => {
        e.stopPropagation();
        useDuplicateCopy(mod);
      });
      duplicateBadge.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          useDuplicateCopy(mod);
        }
      });
    } else {
      duplicateBadge.textContent = t('duplicate.primary', { count: mod.duplicateCount || 2 });
      duplicateBadge.title = t('duplicate.primaryTooltip', {
        paths: (mod.duplicates || []).join('\n'),
      });
    }
  }

  // Workshop update marker: the Workshop copy on disk changed since the last check.
  let updateBadge = null;
  const updateInfo = workshopUpdateFor(mod);
  if (updateInfo) {
    updateBadge = document.createElement('span');
    updateBadge.className = 'workshop-update-badge';
    updateBadge.textContent = t('health.updateBadge');
    updateBadge.title = t('health.updateTooltip', {
      time: new Date(updateInfo.timeUpdated * 1000).toLocaleString(),
    });
    updateBadge.addEventListener('click', (e) => {
      e.stopPropagation();
      if (mod.url) window.api.openExternal(mod.url).catch(() => {});
    });
  }

  // Rule-based KenshiPatcher (.patch) badge.
  let patchRuleBadge = null;
  if (mod.hasPatchRule) {
    patchRuleBadge = document.createElement('span');
    patchRuleBadge.className = 'patch-rule-badge';
    patchRuleBadge.textContent = '.patch';
    patchRuleBadge.title = t('patcher.badgeTooltip');
  }

  // Conflict indicator + highlight
  const cardItems = [handle, cbWrap, name];
  if (duplicateBadge) cardItems.push(duplicateBadge);
  if (updateBadge) cardItems.push(updateBadge);
  if (patchRuleBadge) cardItems.push(patchRuleBadge);
  // Conflict markers stay out of the main list on purpose: an overlap is not an
  // error, and a number on every card reads as one. The Conflicts tab is the
  // place to review and resolve them.
  if (linkBadge) cardItems.push(linkBadge);

  // Note marker — hovering shows the note itself
  const noteText = (modNotes[mod.filename] || '').trim();
  if (noteText) {
    const noteBadge = document.createElement('span');
    noteBadge.className = 'mod-note-badge';
    noteBadge.textContent = '\u270E'; // pencil
    noteBadge.title = noteText;
    cardItems.push(noteBadge);
  }

  if (modIgnored) {
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'btn-restore-inline';
    restoreBtn.textContent = t('filter.restoreShort');
    restoreBtn.title = t('context.unignoreMod');
    restoreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setModsIgnoredBulk([mod], false);
    });
    cardItems.push(restoreBtn);
  }

  cardItems.push(src);
  card.append(...cardItems);

  // Highlight mods this selection conflicts with
  if (selectedMod && conflictData && selectedMod.filePath !== mod.filePath) {
    const selConflicts = conflictData.modConflicts[selectedMod.filename];
    if (selConflicts) {
      const relationship = getConflictRelationship(selectedMod.filename, mod.filename, selConflicts);
      if (relationship === 'overwriting') {
        card.classList.add('conflict-highlight-green');
        card.title = t('conflicts.relationshipSelectedWins');
      } else if (relationship === 'overwritten') {
        card.classList.add('conflict-highlight-red');
        card.title = t('conflicts.relationshipThisWins');
      } else if (relationship === 'dead') {
        card.classList.add('conflict-highlight-yellow');
        card.title = t('conflicts.relationshipDead');
      }
    }
  }

  // Dependency warnings — all problems highlighted in red
  if (isActiveSlot(mod)) {
    const modDeps = (mod.dependencies || []).concat(mod.references || []);
    if (modDeps.length > 0) {
      const problems = [];

      for (const dep of modDeps) {
        const depMod = findDepMod(dep);
        if (!depMod) {
          // Missing: dependency not installed at all
          problems.push(`${dep} — ${t('deps.notInstalled')}`);
        } else if (!depMod.active) {
          // Inactive: dependency exists but is disabled
          problems.push(`${dep} — ${t('deps.notActive')}`);
        } else if (globalOrder[mod.filename] && globalOrder[depMod.filename]
            && globalOrder[mod.filename] < globalOrder[depMod.filename]) {
          // Wrong order: this mod loads before its dependency
          problems.push(`${dep} — ${t('deps.loadsAfter')}`);
        }
      }

      if (problems.length > 0) {
        card.classList.add('dep-highlight-red');
        card.title = [card.title, problems.join('\n')].filter(Boolean).join('\n');
      }
    }
  }

  // Click to select (with multi-select support)
  card.addEventListener('click', (e) => {
    if (e.shiftKey && lastClickedMod) {
      // Shift+click: range select visible mods within the same category
      const visibleFilenames = [...new Set(getVisibleModsInCategory(mod.category).map((m) => m.filename))];
      const additive = Boolean(e.ctrlKey || e.metaKey);
      selectedMods = window.BeepSelection.computeShiftRange(
        visibleFilenames,
        lastClickedMod.filename,
        mod.filename,
        selectedMods,
        additive,
      );
      selectedMod = mod;
      if (!visibleFilenames.includes(lastClickedMod.filename)) {
        lastClickedMod = mod;
      }
    } else if (e.ctrlKey || e.metaKey) {
      // Ctrl+click: toggle individual selection
      const res = window.BeepSelection.toggleCtrlSelection(
        selectedMods,
        mod.filename,
        selectedMod ? selectedMod.filename : null,
      );
      selectedMods = res.selected;
      selectedMod = res.primaryFilename
        ? (mods.find((m) => m.filename === res.primaryFilename && !m.shadowed)
          || mods.find((m) => m.filename === res.primaryFilename)
          || null)
        : null;
      if (selectedMods.has(mod.filename)) {
        lastClickedMod = mod;
      } else if (selectedMod) {
        lastClickedMod = selectedMod;
      } else {
        lastClickedMod = null;
      }
    } else {
      // Normal click: single select
      selectedMods.clear();
      selectedMods.add(mod.filename);
      selectedMod = mod;
      lastClickedMod = mod;
    }
    detailBackStack.length = 0;
    renderColumns();
    if (tabConflicts.classList.contains('active')) renderConflictsTab();
    updateConflictsTabBadge();
  });

  // Right-click to assign category / enable / disable (bulk if multi-selected)
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    // If right-clicking a non-selected mod, switch selection to it
    if (!selectedMods.has(mod.filename)) {
      selectedMods.clear();
      selectedMods.add(mod.filename);
      selectedMod = mod;
      lastClickedMod = mod;
      renderColumns();
    }
    showModContextMenu(e.clientX, e.clientY, mod);
  });

  // Drag
  card.draggable = true;

  card.addEventListener('dragstart', (e) => {
    e.dataTransfer.effectAllowed = 'move';

    const isMulti = selectedMods.has(mod.filename) && selectedMods.size > 1;
    const orderedSelection = isMulti
      ? window.BeepSelection.orderFilenamesByGlobalOrder([...selectedMods], getAllModsVisualOrder())
      : [mod.filename];
    e.dataTransfer.setData('text/plain', orderedSelection.join('\n'));

    // Always build our own drag image. Falling back to the browser default made the
    // ghost an image of the whole scrolling column: the card sits inside .column-mods
    // (overflow-y: auto), and Chromium snapshots that scroll container, not the card.
    const names = orderedSelection.slice(0, 5).map((fn) => {
      const m = mods.find((x) => x.filename === fn);
      return m ? m.displayName : fn;
    });

    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.style.width = `${Math.max(140, card.offsetWidth)}px`;
    if (isMulti) {
      const badge = document.createElement('div');
      badge.className = 'drag-ghost-badge';
      badge.textContent = t('drag.movingCount', { count: orderedSelection.length });
      ghost.appendChild(badge);
    }
    for (const n of names) {
      const item = document.createElement('div');
      item.className = 'drag-ghost-item';
      item.textContent = n;
      ghost.appendChild(item);
    }
    if (isMulti && orderedSelection.length > 5) {
      const more = document.createElement('div');
      more.className = 'drag-ghost-more';
      more.textContent = t('drag.more', { count: orderedSelection.length - 5 });
      ghost.appendChild(more);
    }

    document.body.appendChild(ghost);
    void ghost.offsetWidth; // force layout so the browser can snapshot it
    e.dataTransfer.setDragImage(ghost, 12, 12);

    // Remove only after the drag image has been taken. Removing inside the same
    // frame (rAF) lets Chromium fall back to a full-page snapshot.
    setTimeout(() => ghost.remove(), 0);

    requestAnimationFrame(() => {
      if (isMulti) {
        const selectedSet = new Set(orderedSelection);
        document.querySelectorAll('.mod-card').forEach((el) => {
          if (selectedSet.has(el.dataset.filename)) el.classList.add('dragging');
        });
      } else {
        card.classList.add('dragging');
      }
    });
  });

  card.addEventListener('dragend', () => {
    document.querySelectorAll('.mod-card.dragging, .drag-over-card, .drag-over-column, .drop-above, .drop-below').forEach((el) => {
      el.classList.remove('dragging', 'drag-over-card', 'drag-over-column', 'drop-above', 'drop-below');
    });
  });

  card.addEventListener('dragover', (e) => {
    if (draggingCatId) return; // reordering a column header
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    // Show insertion indicator based on cursor position (top/bottom half)
    const rect = card.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    card.classList.remove('drop-above', 'drop-below');
    if (e.clientY < midY) {
      card.classList.add('drop-above');
    } else {
      card.classList.add('drop-below');
    }
  });

  card.addEventListener('dragleave', () => {
    card.classList.remove('drop-above', 'drop-below');
  });

  card.addEventListener('drop', (e) => {
    if (draggingCatId) return;
    e.preventDefault();
    e.stopPropagation();
    const droppedAbove = card.classList.contains('drop-above');
    card.classList.remove('drop-above', 'drop-below');
    const data = e.dataTransfer.getData('text/plain');
    if (!data) return;
    const filenames = data.split('\n').filter(Boolean);
    if (filenames.length === 0 || (filenames.length === 1 && filenames[0] === mod.filename)) return;

    // Compute insertion anchor once BEFORE moving any dragged mod so multi-drag
    // dropped below a target card preserves the dragged items' relative order.
    const movingSet = new Set(filenames);
    let insertBefore = null;
    if (droppedAbove) {
      insertBefore = mod.filename;
    } else {
      const catMods = getModsForCategory(mod.category);
      const targetIdx = catMods.findIndex((m) => m.filename === mod.filename);
      for (let i = targetIdx + 1; i < catMods.length; i += 1) {
        if (!movingSet.has(catMods[i].filename)) {
          insertBefore = catMods[i].filename;
          break;
        }
      }
    }

    const isBulk = filenames.length > 1;
    if (isBulk) pushUndo();
    for (const fn of filenames) {
      const draggedMod = mods.find((m) => m.filename === fn);
      if (draggedMod && draggedMod.filename !== mod.filename) {
        moveMod(draggedMod, mod.category, insertBefore, isBulk);
      }
    }
    if (isBulk) { syncModCategories(); persistConfig(); renderColumns(); }
  });

  return card;
}

// Promote another copy of a duplicated .mod filename: remember the choice, then
// repoint (or create) Mods/<name> at that folder so the game loads it. A local
// folder with that name cannot be overridden — the command reports localCopy.
async function useDuplicateCopy(mod) {
  if (!mod.shadowed) return;
  const key = mod.filename.toLowerCase();
  const previousChoice = duplicatePrimary[key];
  const restoreChoice = () => {
    if (previousChoice === undefined) delete duplicatePrimary[key];
    else duplicatePrimary[key] = previousChoice;
  };

  // Optimistic until the link exists; reverted on failure so the UI never
  // claims a copy is loaded when the link still points elsewhere.
  duplicatePrimary[key] = mod.filePath;
  try {
    const result = await window.api.setDuplicatePrimary({
      gamePath: config.gamePath,
      filename: mod.filename,
      filePath: mod.filePath,
    });
    if (result.needsAdmin) {
      const restart = await showConfirmModal(
        t('status.duplicateNeedsAdmin') + '\n\n' + t('confirm.adminRelaunch'),
        false,
      );
      if (restart && await ensureSavedBeforeRelaunch()) {
        // Finish the switch automatically after the elevated restart.
        config.pendingDuplicateSwitch = {
          gamePath: config.gamePath,
          filename: mod.filename,
          filePath: mod.filePath,
          duplicateGroup: mod.duplicateGroup || '',
          previousPrimary: previousChoice,
        };
        await persistConfig();
        window.api.relaunchAsAdmin();
      } else {
        restoreChoice();
        await persistConfig();
        setStatus(t('status.duplicateSwitchCancelled'), 'error');
      }
      return;
    }
    if (!result.ok) {
      restoreChoice();
      await persistConfig();
      setStatus(result.localCopy
        ? t('status.duplicateLocalCopy')
        : t('status.duplicateSwitchError', { error: result.error || '' }), 'error');
      return;
    }
    if (mod.duplicateGroup) {
      // The user made a choice; stop flagging this group until it changes again.
      duplicateAcknowledged[mod.duplicateGroup] = mod.filePath;
    }
    await persistConfig();
    await loadMods();
    setStatus(t('status.duplicateSwitched', { name: mod.displayName }), 'success');
  } catch (err) {
    restoreChoice();
    await persistConfig();
    setStatus(t('status.duplicateSwitchError', { error: err.message }), 'error');
  }
}

// ===== Health check =====

const healthModal = document.getElementById('health-modal');
const healthBody = document.getElementById('health-body');
const healthBtn = document.getElementById('health-btn');
const healthBadge = document.getElementById('health-badge');
const extensionsModal = document.getElementById('extensions-modal');
const extensionsBody = document.getElementById('extensions-body');
const extensionsBtn = document.getElementById('extensions-btn');

let pendingWorkshopUpdates = [];
let checkingWorkshopUpdates = false;

function uniqueDeps(mod) {
  const seen = new Set();
  const deps = [];
  for (const raw of (mod.dependencies || []).concat(mod.references || [])) {
    const dep = String(raw || '').trim();
    if (!dep || seen.has(dep.toLowerCase())) continue;
    seen.add(dep.toLowerCase());
    deps.push(dep);
  }
  return deps;
}

/// Resolve every active mod's dependencies against the current list and the
/// current load order. `rows` keeps satisfied edges too, for the graph view.
function dependencyReport() {
  const order = computeLoadOrder();
  const orderIndex = new Map(order.map((filename, index) => [filename, index]));
  const rows = [];
  const withDeps = [];
  for (const mod of mods) {
    if (!isActiveSlot(mod)) continue;
    const deps = uniqueDeps(mod);
    if (deps.length === 0) continue;
    withDeps.push(mod);
    for (const dep of deps) {
      const depMod = findDepMod(dep);
      let status = 'ok';
      if (!depMod) status = 'missing';
      else if (depMod.filename === mod.filename) status = 'ok';
      else if (!isActiveSlot(depMod)) status = 'inactive';
      else if ((orderIndex.get(depMod.filename) ?? -1) > (orderIndex.get(mod.filename) ?? -1)) {
        status = 'order';
      }
      rows.push({ mod, dep, depMod, status });
    }
  }
  const problems = rows.filter((row) => row.status !== 'ok');
  return {
    rows,
    problems,
    withDeps,
    missing: problems.filter((row) => row.status === 'missing'),
    inactive: problems.filter((row) => row.status === 'inactive'),
    orderIssues: problems.filter((row) => row.status === 'order'),
  };
}

/// Enable installed-but-disabled dependencies, following the chain until no
/// more mods are pulled in. Returns the number enabled and the names that have
/// no installed match at all.
function enableAllDependencies() {
  const planned = new Set();
  const missing = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const mod of mods) {
      if (mod.shadowed) continue;
      if (!isActiveSlot(mod) && !planned.has(mod.filename)) continue;
      for (const dep of uniqueDeps(mod)) {
        const depMod = findDepMod(dep);
        if (!depMod) {
          missing.add(dep);
          continue;
        }
        if (!isActiveSlot(depMod) && !planned.has(depMod.filename)) {
          planned.add(depMod.filename);
          changed = true;
        }
      }
    }
  }

  if (planned.size > 0) {
    pushUndo();
    for (const filename of planned) setModActive(filename, true);
    syncModCategories();
    persistConfig();
    renderColumns();
    setStatus(t('status.depsEnabled', {
      count: planned.size,
      missing: missing.size,
    }), missing.size > 0 ? 'error' : 'success');
  } else {
    setStatus(missing.size > 0
      ? t('status.depsNothingEnableMissing', { missing: missing.size })
      : t('status.depsNone'), missing.size > 0 ? 'error' : 'success');
  }
  return { enabled: planned.size, missing: [...missing] };
}

/// Stable topological sort inside each category. Categories define the global
/// order, so an edge that crosses categories cannot be fixed without moving
/// mods; those are reported afterwards instead of being silently ignored.
function repairLoadOrder() {
  const before = dependencyReport();
  const order = computeLoadOrder();
  const orderIndex = new Map(order.map((filename, index) => [filename, index]));
  let changed = false;
  let cycles = 0;
  const pendingOrders = {};

  for (const [catId, list] of Object.entries(modOrders)) {
    const active = list.filter((filename) => {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      return mod && isActiveSlot(mod);
    });
    if (active.length < 2) continue;

    const nodes = new Set(active);
    const edges = new Map();
    const indegree = new Map(active.map((filename) => [filename, 0]));
    for (const filename of active) {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      for (const dep of uniqueDeps(mod)) {
        const depMod = findDepMod(dep);
        if (!depMod || depMod.filename === filename || !nodes.has(depMod.filename)) continue;
        if (!edges.has(depMod.filename)) edges.set(depMod.filename, new Set());
        if (edges.get(depMod.filename).has(filename)) continue;
        edges.get(depMod.filename).add(filename);
        indegree.set(filename, (indegree.get(filename) || 0) + 1);
      }
    }

    const ready = active
      .filter((filename) => (indegree.get(filename) || 0) === 0)
      .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const sorted = [];
    while (ready.length > 0) {
      const filename = ready.shift();
      sorted.push(filename);
      for (const next of edges.get(filename) || []) {
        indegree.set(next, indegree.get(next) - 1);
        if (indegree.get(next) === 0) {
          ready.push(next);
          ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
        }
      }
    }
    const cyclic = active.filter((filename) => !sorted.includes(filename));
    cycles += cyclic.length;
    // Fill the sorted nodes into the original active slots and leave cycle
    // members where they were, so a cycle does not reshuffle the category.
    const sortedSet = new Set(sorted);
    const finalActive = new Array(active.length);
    let sortedCursor = 0;
    for (let i = 0; i < active.length; i += 1) {
      if (sortedSet.has(active[i])) finalActive[i] = sorted[sortedCursor++];
    }
    let cycleCursor = 0;
    for (let i = 0; i < active.length; i += 1) {
      if (!finalActive[i]) finalActive[i] = cyclic[cycleCursor++];
    }

    let cursor = 0;
    const rebuilt = list.map((filename) => {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      return mod && isActiveSlot(mod) ? finalActive[cursor++] : filename;
    });
    if (rebuilt.some((filename, index) => filename !== list[index])) {
      pendingOrders[catId] = rebuilt;
      changed = true;
    }
  }

  if (changed) {
    pushUndo();
    Object.assign(modOrders, pendingOrders);
    markConflictsStale();
    persistConfig();
    renderColumns();
  }
  const after = dependencyReport();
  if (after.orderIssues.length > 0) {
    setStatus(t('status.depsCrossCategory', { count: after.orderIssues.length }), 'error');
  } else if (cycles > 0) {
    setStatus(t('status.depsCycles', { count: cycles }), 'error');
  } else if (changed) {
    setStatus(t('status.depsRepaired'), 'success');
  } else {
    setStatus(t('status.depsRepairClean'), 'success');
  }
  return { changed, cycles, remaining: after.orderIssues };
}

function workshopUpdateFor(mod) {
  if (!mod || mod.source !== 'steam') return null;
  const id = getWorkshopId(mod);
  if (!id) return null;
  return pendingWorkshopUpdates.find((update) => update.id === id) || null;
}

async function checkWorkshopUpdates() {
  if (checkingWorkshopUpdates) return;
  const ids = [...new Set(
    mods.filter((m) => m.source === 'steam' && !m.shadowed)
      .map(getWorkshopId)
      .filter(Boolean),
  )];
  if (ids.length === 0) {
    setStatus(t('status.workshopNoMods'), 'error');
    return;
  }

  checkingWorkshopUpdates = true;
  updateHealthBadge();
  renderHealthModal();
  let message = '';
  let messageType = 'success';
  try {
    const details = await window.api.fetchWorkshopDetails(ids);
    const entries = Object.entries(details || {});
    if (entries.length === 0) {
      message = t('status.workshopCheckFailed');
      messageType = 'error';
    } else {
      const seen = (config.workshopSeen && typeof config.workshopSeen === 'object')
        ? config.workshopSeen
        : {};
      const baseline = Object.keys(seen).length === 0;
      let seeded = false;
      const updates = [];
      for (const [id, info] of entries) {
        const updated = Number(info.timeUpdated) || 0;
        if (!updated) continue;
        if (!seen[id]) {
          seen[id] = updated;
          seeded = true;
        } else if (updated > Number(seen[id])) {
          updates.push({ id, ...info, timeUpdated: updated });
        }
      }
      config.workshopSeen = seen;
      if (seeded) await persistConfig();
      pendingWorkshopUpdates = updates;
      if (baseline) {
        message = t('status.workshopBaseline', { count: entries.length });
      } else if (updates.length > 0) {
        message = t('status.workshopUpdates', { count: updates.length });
        messageType = 'error';
      } else {
        message = t('status.workshopUpToDate');
      }
    }
  } catch (err) {
    message = t('status.workshopCheckError', { error: err.message });
    messageType = 'error';
  } finally {
    checkingWorkshopUpdates = false;
    // renderColumns() updates the status bar, so set the message after it.
    updateHealthBadge();
    renderHealthModal();
    renderColumns();
    if (message) setStatus(message, messageType);
  }
}

async function acknowledgeWorkshopUpdates(ids) {
  if (!ids || ids.length === 0) return;
  const seen = (config.workshopSeen && typeof config.workshopSeen === 'object')
    ? config.workshopSeen
    : {};
  for (const id of ids) {
    const update = pendingWorkshopUpdates.find((item) => item.id === id);
    if (update) seen[id] = update.timeUpdated;
  }
  config.workshopSeen = seen;
  pendingWorkshopUpdates = pendingWorkshopUpdates.filter((item) => !ids.includes(item.id));
  await persistConfig();
  updateHealthBadge();
  renderHealthModal();
  renderColumns();
  setStatus(t('status.workshopAcknowledged', { count: ids.length }), 'success');
}

function computeHealth() {
  const groups = new Map();
  for (const mod of mods) {
    if (!mod.duplicateGroup || ignoredMods.has(mod.filename)) continue;
    if (!groups.has(mod.duplicateGroup)) {
      groups.set(mod.duplicateGroup, {
        key: mod.duplicateGroup,
        filename: mod.filename,
        primary: null,
        shadowed: [],
      });
    }
    const group = groups.get(mod.duplicateGroup);
    if (mod.shadowed) group.shadowed.push(mod);
    else group.primary = mod;
  }
  const activePatchMods = mods.filter(
    (m) => m.active && !m.shadowed && m.hasPatchRule && !ignoredMods.has(m.filename),
  );
  const unpatchedMods = activePatchMods.filter((m) => !m.hasUnpatchedBackup);
  const updatedPatchIds = new Set(pendingWorkshopUpdates.map((u) => String(u.id)));
  const updatedPatchMods = activePatchMods.filter(
    (m) => m.workshopId && updatedPatchIds.has(String(m.workshopId)),
  );
  const fixerMod = mods.find(
    (m) => m.isFixerPatch && !m.shadowed && !ignoredMods.has(m.filename),
  ) || null;
  let fixerNeedsFix = false;
  if (fixerMod) {
    if (!fixerMod.active) {
      fixerNeedsFix = true;
    } else {
      const activeOrder = computeLoadOrder();
      const nonTranslationOrder = activeOrder.filter(
        (f) => !/^unilang_[a-z]+_patch\.mod$/i.test(f),
      );
      const lastNonTrans = nonTranslationOrder[nonTranslationOrder.length - 1];
      if (lastNonTrans && lastNonTrans.toLowerCase() !== fixerMod.filename.toLowerCase()) {
        fixerNeedsFix = true;
      }
    }
  }
  const patcherIssueCount = (unpatchedMods.length > 0 || updatedPatchMods.length > 0 ? 1 : 0)
    + (fixerNeedsFix ? 1 : 0);

  return {
    duplicates: [...groups.values()].map((group) => ({
      ...group,
      acknowledged: (config?.duplicateAcknowledged?.[group.key] || '') === (group.primary?.filePath || ''),
    })),
    dependency: dependencyReport(),
    reKenshiJunctions: mods.filter((m) => m.source === 'steam' && !m.shadowed && !ignoredMods.has(m.filename) && reKenshiJunctionMods.has(m.filename)),
    unlinked: mods.filter((m) => m.source === 'steam' && !m.shadowed && !ignoredMods.has(m.filename) && !linkedMods.has(m.filename)),
    parseErrors: mods.filter((m) => m.parseError && !ignoredMods.has(m.filename)),
    updates: pendingWorkshopUpdates,
    patcher: {
      activePatchMods,
      unpatchedMods,
      updatedPatchMods,
      fixerMod,
      fixerNeedsFix,
      issueCount: patcherIssueCount,
    },
    conflicts: conflictData
      ? {
        total: conflictData.totalConflicts || 0,
        mods: Object.keys(conflictData.modConflicts || {}).length,
        dead: deadConflictMods().length,
      }
      : null,
  };
}

function updateHealthBadge() {
  if (!healthBtn || !healthBadge) return;
  const health = computeHealth();
  const duplicateCopies = health.duplicates
    .filter((group) => !group.acknowledged)
    .reduce((sum, group) => sum + group.shadowed.length, 0);
  const dependencyIssues = health.dependency.missing.length
    + health.dependency.inactive.length
    + health.dependency.orderIssues.length;
  const count = duplicateCopies + dependencyIssues
    + (health.reKenshiJunctions.length > 0 ? 1 : 0)
    + (health.updates.length > 0 ? 1 : 0)
    + health.parseErrors.length
    + (health.patcher?.issueCount || 0)
    + (autofixReport && autofixReport.totalDanglingRefs > 0 ? 1 : 0);
  healthBadge.textContent = count > 99 ? '99+' : String(count);
  healthBadge.classList.toggle('hidden', count === 0);
  healthBtn.classList.toggle('has-issues', count > 0);
  healthBtn.classList.toggle('has-errors', health.parseErrors.length > 0 || health.reKenshiJunctions.length > 0);
  const title = count > 0 ? t('health.tooltipCount', { count }) : t('health.tooltip');
  healthBtn.title = title;
  healthBtn.setAttribute('aria-label', title);
}

function healthSection(title, items, buildRow, totalCount, container = healthBody) {
  if (items.length === 0 || !container) return;
  const section = document.createElement('div');
  section.className = 'health-section';
  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = `${title} (${totalCount != null ? totalCount : items.length})`;
  section.appendChild(heading);
  for (const item of items) section.appendChild(buildRow(item));
  container.appendChild(section);
}

function healthRow({ label, detail, actionLabel, onAction, onLocate }) {
  const row = document.createElement('div');
  row.className = 'health-row';
  if (onLocate) {
    row.classList.add('health-row-clickable');
    row.tabIndex = 0;
    row.addEventListener('click', (e) => {
      if (e.target.closest('details, summary, pre, button, a, input, label')) return;
      onLocate();
    });
    row.addEventListener('keydown', (e) => {
      if (e.target.closest('details, summary, pre, button, a, input, label')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onLocate();
      }
    });
  }
  const main = document.createElement('div');
  main.className = 'health-row-main';
  const labelEl = document.createElement('div');
  labelEl.className = 'health-row-label';
  labelEl.textContent = label;
  main.appendChild(labelEl);
  if (detail) {
    const detailEl = document.createElement('div');
    detailEl.className = 'health-row-sub';
    detailEl.textContent = detail;
    main.appendChild(detailEl);
  }
  row.appendChild(main);
  if (actionLabel && onAction) {
    const button = document.createElement('button');
    button.className = 'btn btn-small health-action';
    button.textContent = actionLabel;
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      onAction();
    });
    row.appendChild(button);
  }
  return row;
}

function healthButton(label, onClick) {
  const button = document.createElement('button');
  button.className = 'btn btn-small health-action';
  button.textContent = label;
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return button;
}

function enableDependenciesForDep(dep) {
  // Exact filename pool when one exists, so enabling "Lib.mod" does not also
  // enable an unrelated "MyLib.mod".
  const targets = window.BeepSelection.dependencyPool(mods, dep);
  if (targets.length === 0) return;
  pushUndo();
  for (const mod of targets) setModActive(mod.filename, true);
  syncModCategories();
  persistConfig();
  renderColumns();
}

let missingDepResults = {};
let findingMissingDeps = false;

function extractWorkshopId(mod) {
  if (!mod || mod.source !== 'steam' || !mod.url) return null;
  const match = String(mod.url).match(/[?&]id=(\d+)/);
  return match ? match[1] : null;
}

async function findMissingDependenciesFor(entries) {
  if (findingMissingDeps || !entries || entries.length === 0) return;
  if (!window.api?.findMissingDependencies) {
    setStatus(t('health.findMissingDepsUnavailable'), 'error');
    return;
  }

  const byDep = new Map();
  for (const entry of entries) {
    const dep = entry.dep;
    if (!dep) continue;
    const key = dep.toLowerCase();
    if (!byDep.has(key)) {
      byDep.set(key, { depFilename: dep, parentWorkshopIds: new Set() });
    }
    const pid = extractWorkshopId(entry.mod);
    if (pid) byDep.get(key).parentWorkshopIds.add(pid);
  }
  const requests = Array.from(byDep.values()).map((item) => ({
    depFilename: item.depFilename,
    parentWorkshopIds: Array.from(item.parentWorkshopIds),
  }));
  if (requests.length === 0) return;

  findingMissingDeps = true;
  renderHealthModal();
  try {
    const response = await window.api.findMissingDependencies(requests);
    const results = response?.results || {};
    let foundDeps = 0;
    for (const req of requests) {
      const record = results[req.depFilename] || { depFilename: req.depFilename, candidates: [] };
      missingDepResults[req.depFilename.toLowerCase()] = record;
      if ((record.candidates || []).length > 0) foundDeps += 1;
    }
    if (response?.error && foundDeps === 0) {
      setStatus(t('health.findMissingDepsFailed'), 'error');
    } else if (foundDeps > 0) {
      setStatus(
        t('health.findMissingDepsDone', { found: foundDeps, total: requests.length }),
        'success',
      );
    } else {
      setStatus(t('health.findMissingDepsNone'), 'info');
    }
  } catch {
    setStatus(t('health.findMissingDepsFailed'), 'error');
  } finally {
    findingMissingDeps = false;
    renderHealthModal();
  }
}

function buildMissingDepCandidatesEl(depFilename) {
  const record = missingDepResults[depFilename.toLowerCase()];
  if (!record) return null;

  const box = document.createElement('div');
  box.className = 'health-dep-candidates';
  const candidates = record.candidates || [];
  if (candidates.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'health-dep-candidate-empty';
    empty.textContent = t('health.findMissingDepsEmpty');
    box.appendChild(empty);
    return box;
  }

  for (const item of candidates) {
    const row = document.createElement('div');
    row.className = 'health-dep-candidate';

    const info = document.createElement('div');
    info.className = 'health-dep-candidate-info';

    const badge = document.createElement('span');
    badge.className = item.source === 'requiredItem'
      ? 'health-dep-badge health-dep-badge-required'
      : 'health-dep-badge';
    badge.textContent = item.source === 'requiredItem'
      ? t('health.depSourceRequired')
      : t('health.depSourceSearch');
    info.appendChild(badge);

    const title = document.createElement('span');
    title.className = 'health-dep-candidate-title';
    title.textContent = item.title;
    title.title = item.title;
    info.appendChild(title);
    row.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'health-inline-actions';
    if (item.id && typeof window.api?.subscribeWorkshopItems === 'function') {
      const subBtn = healthButton(t('collection.subscribeOne'), async () => {
        subBtn.disabled = true;
        subBtn.textContent = t('collection.subscribing');
        try {
          const res = await window.api.subscribeWorkshopItems(config.gamePath, [String(item.id)]);
          if (res && res.ok) {
            subBtn.textContent = t('collection.subscribedOne');
            setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
          } else {
            const err = formatUgcError(res);
            setStatus(t('collection.ugcFailed', { error: err }), 'error');
            subBtn.disabled = false;
            subBtn.textContent = t('collection.subscribeOne');
          }
        } catch (err) {
          setStatus(t('collection.ugcFailed', { error: err.message || String(err) }), 'error');
          subBtn.disabled = false;
          subBtn.textContent = t('collection.subscribeOne');
        }
      });
      subBtn.classList.add('btn-primary');
      subBtn.title = t('collection.ugcHint');
      actions.appendChild(subBtn);
    }
    actions.appendChild(healthButton(t('health.openInSteam'), () => {
      window.api.openExternal(item.steamUrl).catch(() => {
        window.api.openExternal(item.url).catch(() => {});
      });
    }));
    actions.appendChild(healthButton(t('health.openWorkshop'), () => {
      window.api.openExternal(item.url).catch(() => {});
    }));
    row.appendChild(actions);

    box.appendChild(row);
  }
  return box;
}

function appendDependencySection(health, container = healthBody) {
  const report = health.dependency;
  if (!report || report.withDeps.length === 0 || !container) return;

  const section = document.createElement('div');
  section.className = 'health-section';
  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = `${t('health.dependencies')} (${report.problems.length})`;
  section.appendChild(heading);

  const summary = document.createElement('div');
  summary.className = 'health-row health-row-more';
  summary.textContent = t('health.depSummary', {
    missing: report.missing.length,
    inactive: report.inactive.length,
    order: report.orderIssues.length,
  });
  section.appendChild(summary);

  const actions = document.createElement('div');
  actions.className = 'health-row health-row-actions';
  if (report.missing.length > 0 && window.api?.findMissingDependencies) {
    const findAllBtn = healthButton(
      findingMissingDeps ? t('health.findingMissingDeps') : t('health.findMissingDeps'),
      () => findMissingDependenciesFor(report.missing),
    );
    findAllBtn.disabled = findingMissingDeps;
    actions.appendChild(findAllBtn);
  }
  if (report.inactive.length > 0) {
    actions.appendChild(healthButton(t('deps.enableAll'), () => {
      enableAllDependencies();
      updateHealthBadge();
      renderHealthModal();
    }));
  }
  if (report.orderIssues.length > 0) {
    actions.appendChild(healthButton(t('deps.repair'), () => {
      repairLoadOrder();
      updateHealthBadge();
      renderHealthModal();
    }));
  }
  actions.appendChild(healthButton(t('deps.openGraph'), () => {
    closeHealthModal();
    openDependencyModal();
  }));
  section.appendChild(actions);

  for (const entry of report.problems.slice(0, 12)) {
    let actionLabel = null;
    let onAction = null;
    if (entry.status === 'inactive') {
      actionLabel = t('health.enableDep');
      onAction = () => {
        enableDependenciesForDep(entry.dep);
        updateHealthBadge();
        renderHealthModal();
      };
    } else if (entry.status === 'order' && entry.depMod) {
      actionLabel = t('health.moveAfterDep');
      onAction = () => {
        moveModRelativeTo(entry.mod, entry.depMod.filename, true);
        updateHealthBadge();
        renderHealthModal();
      };
    }
    section.appendChild(healthRow({
      label: `${entry.mod.displayName} → ${entry.dep}`,
      detail: t(`deps.status.${entry.status}`),
      actionLabel,
      onAction,
      onLocate: () => locateFromHealth((entry.depMod || entry.mod).filename),
    }));
  }
  if (report.problems.length > 12) {
    const more = document.createElement('div');
    more.className = 'health-row health-row-more';
    more.textContent = t('health.more', { count: report.problems.length - 12 });
    section.appendChild(more);
  }
  container.appendChild(section);
}

let translateProviders = [];
let translatePreview = null;
let translateJob = null;
let translateBusy = false;
let translateUnlisten = null;

function updateExtensionsButtonState() {
  if (!extensionsBtn) return;
  const active = translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state);
  extensionsBtn.classList.toggle('is-busy', Boolean(active));
  if (active) {
    const pct = translateJob.total > 0
      ? Math.min(100, Math.round((translateJob.done / translateJob.total) * 100))
      : 0;
    extensionsBtn.textContent = pct > 0
      ? `${t('toolbar.extensions')} ${pct}%`
      : `${t('toolbar.extensions')}…`;
  } else {
    extensionsBtn.textContent = t('toolbar.extensions');
  }
}

function updateConflictsTabBadge() {
  const badge = document.getElementById('conflicts-tab-badge');
  if (!badge) return;
  const count = conflictData ? Object.keys(conflictData.modConflicts || {}).length : 0;
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.classList.toggle('hidden', count === 0);
}

function renderTranslatePanels() {
  updateExtensionsButtonState();
  if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
    renderExtensionsModal();
  }
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
}

async function refreshTranslatePreviewAfterJob() {
  const provider = translateProviders[0];
  if (!provider || !window.api?.ecoTranslatePreview) return;
  try {
    const ordered = buildOrderedTranslateMods();
    const targetLang = currentTranslateTargetLang();
    const previewRes = await window.api.ecoTranslatePreview(
      provider.id,
      config.gamePath || '',
      ordered,
      targetLang,
    );
    if (previewRes?.ok && previewRes.data) {
      translatePreview = previewRes.data;
    }
  } catch { /* non-fatal */ }
}

function ensureTranslateListener() {
  if (translateUnlisten || !window.api?.onTranslateProgress) return;
  translateUnlisten = window.api.onTranslateProgress(async (payload) => {
    if (!payload) return;
    translateJob = payload;
    renderTranslatePanels();
    const patchName = payload.patchFilename || payload.details?.patch || 'Unilang_ZH_Patch.mod';
    if (payload.state === 'succeeded') {
      translateBusy = false;
      await autoEnqueueTranslationPatch(patchName);
      await refreshTranslatePreviewAfterJob();
      setStatus(payload.message || t('health.translateDone'), 'success');
      renderTranslatePanels();
    } else if (payload.state === 'failed') {
      translateBusy = false;
      if (payload.patchPath || payload.outputPath) {
        await autoEnqueueTranslationPatch(patchName);
      }
      await refreshTranslatePreviewAfterJob();
      setStatus(payload.error || payload.message || t('health.translateFailed'), 'error');
      renderTranslatePanels();
    } else if (payload.state === 'cancelled') {
      translateBusy = false;
      if (payload.phase === 'cancelled_saved' || payload.patchPath || payload.outputPath) {
        await autoEnqueueTranslationPatch(patchName);
      }
      await refreshTranslatePreviewAfterJob();
      setStatus(payload.message || t('health.translateCancelled'), 'info');
      renderTranslatePanels();
    }
  });
}

let unilangUpdateInfo = null;
let unilangUpdateChecking = false;

async function checkUnilangUpdateStatus(force = false) {
  if (!window.api?.checkUnilangUpdate || unilangUpdateChecking) return;
  if (!force && unilangUpdateInfo && unilangUpdateInfo.ok) return;
  unilangUpdateChecking = true;
  try {
    const res = await window.api.checkUnilangUpdate();
    if (res && typeof res === 'object') {
      unilangUpdateInfo = res;
      renderTranslatePanels();
    }
  } catch { /* ignore */ } finally {
    unilangUpdateChecking = false;
  }
}

async function refreshTranslateProviders(forceUpdateCheck = false) {
  if (!window.api?.discoverTranslateProviders) return;
  try {
    const res = await window.api.discoverTranslateProviders();
    translateProviders = res?.providers || [];
    renderTranslatePanels();
    if (translateProviders.length > 0) {
      checkUnilangUpdateStatus(forceUpdateCheck);
    }
  } catch { /* ignore */ }
}

function buildOrderedTranslateMods() {
  const orderedNames = computeLoadOrder();
  const byLower = new Map();
  for (const m of mods) {
    if (!m.shadowed) byLower.set(m.filename.toLowerCase(), m);
  }
  const list = [];
  for (const fname of orderedNames) {
    const m = byLower.get(fname.toLowerCase());
    if (!m) continue;
    list.push({
      id: m.filename,
      name: m.displayName || m.filename,
      path: m.filePath,
      enabled: true,
    });
  }
  return list;
}

async function autoEnqueueTranslationPatch(patchFilename) {
  await loadMods();
  const lower = patchFilename.toLowerCase();
  const patchMod = mods.find((m) => m.filename.toLowerCase() === lower && !m.shadowed);
  if (patchMod) {
    setModActive(patchMod.filename, true);
    const sortedCats = [...categories].sort((a, b) => a.order - b.order);
    const lastCat = sortedCats[sortedCats.length - 1];
    // computeLoadOrder() always appends UNCATEGORIZED after every named category, so
    // placing the patch into Translations while other active mods sit in UNCATEGORIZED
    // would load the patch BEFORE them and let them overwrite the translation.
    const hasActiveUncat = mods.some(
      (m) => isActiveSlot(m) && (!m.category || m.category === UNCATEGORIZED) && m.filename.toLowerCase() !== lower,
    );
    const targetCatId = (!hasActiveUncat && lastCat) ? lastCat.id : UNCATEGORIZED;
    for (const m of mods) {
      if (m.filename.toLowerCase() === lower) m.category = targetCatId;
    }
    if (targetCatId === UNCATEGORIZED) delete modCategories[patchMod.filename];
    else modCategories[patchMod.filename] = targetCatId;
    for (const key of Object.keys(modOrders)) {
      modOrders[key] = (modOrders[key] || []).filter((f) => f.toLowerCase() !== lower);
    }
    const list = modOrders[targetCatId] || [];
    list.push(patchMod.filename);
    modOrders[targetCatId] = list;
    await persistConfig();
  }
  const ordered = computeLoadOrder().filter((f) => f.toLowerCase() !== lower);
  if (patchMod) ordered.push(patchMod.filename);
  const saveResult = await window.api.saveLoadOrder({
    gamePath: config.gamePath,
    activeModFilenames: ordered,
  });
  await loadMods();
  renderColumns();
  updateHealthBadge();
  if (!saveResult.success) {
    setStatus(t('status.saveError', { error: saveResult.error }), 'error');
  } else if (saveResult.backupError) {
    showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
  }
}

function patchFilenameForTargetLang(lang) {
  const norm = String(lang || 'zh-CN').trim().toLowerCase().replace('_', '-');
  const map = {
    'zh-cn': 'Unilang_ZH_Patch.mod',
    'zh': 'Unilang_ZH_Patch.mod',
    'zh-tw': 'Unilang_ZHTW_Patch.mod',
    'ja': 'Unilang_JA_Patch.mod',
    'ko': 'Unilang_KO_Patch.mod',
    'es': 'Unilang_ES_Patch.mod',
    'fr': 'Unilang_FR_Patch.mod',
    'de': 'Unilang_DE_Patch.mod',
    'pt-br': 'Unilang_PTBR_Patch.mod',
    'ru': 'Unilang_RU_Patch.mod',
    'pl': 'Unilang_PL_Patch.mod',
    'tr': 'Unilang_TR_Patch.mod',
  };
  return map[norm] || 'Unilang_ZH_Patch.mod';
}

const TRANSLATE_TARGET_LANGS = [
  { code: 'zh-CN', label: '简体中文 (zh-CN)' },
  { code: 'zh-TW', label: '繁體中文 (zh-TW)' },
  { code: 'ja', label: '日本語 (ja)' },
  { code: 'ko', label: '한국어 (ko)' },
  { code: 'es', label: 'Español (es)' },
  { code: 'fr', label: 'Français (fr)' },
  { code: 'de', label: 'Deutsch (de)' },
  { code: 'pt-BR', label: 'Português (pt-BR)' },
  { code: 'ru', label: 'Русский (ru)' },
  { code: 'pl', label: 'Polski (pl)' },
  { code: 'tr', label: 'Türkçe (tr)' },
];

function getDefaultTranslateTargetLang() {
  try {
    const saved = localStorage.getItem('beep.translate.targetLang');
    if (saved && TRANSLATE_TARGET_LANGS.some((l) => l.code === saved)) return saved;
  } catch (_) {}
  const ui = String(config?.language || navigator.language || 'zh').toLowerCase();
  if (ui.startsWith('zh-tw') || ui.startsWith('zh-hant')) return 'zh-TW';
  if (ui.startsWith('zh')) return 'zh-CN';
  if (ui.startsWith('ja')) return 'ja';
  if (ui.startsWith('ko')) return 'ko';
  if (ui.startsWith('es')) return 'es';
  if (ui.startsWith('fr')) return 'fr';
  if (ui.startsWith('de')) return 'de';
  if (ui.startsWith('pt')) return 'pt-BR';
  if (ui.startsWith('ru')) return 'ru';
  if (ui.startsWith('pl')) return 'pl';
  if (ui.startsWith('tr')) return 'tr';
  return 'zh-CN';
}

let translateTargetLang = null;

function currentTranslateTargetLang() {
  if (!translateTargetLang) {
    translateTargetLang = getDefaultTranslateTargetLang();
  }
  return translateTargetLang;
}

function setTranslateTargetLang(code) {
  translateTargetLang = code;
  translatePreview = null;
  try {
    localStorage.setItem('beep.translate.targetLang', code);
  } catch (_) {}
  renderTranslatePanels();
}

async function runTranslatePreview(provider) {
  if (translateBusy || !provider) return;
  translateBusy = true;
  translatePreview = null;
  renderTranslatePanels();
  try {
    const mods = buildOrderedTranslateMods();
    const targetLang = currentTranslateTargetLang();
    const res = await window.api.ecoTranslatePreview(provider.id, config.gamePath || '', mods, targetLang);
    if (res?.ok && res.data) {
      translatePreview = res.data;
      await refreshTranslateProviders();
    } else {
      setStatus(res?.error || t('health.translateFailed'), 'error');
    }
  } catch (e) {
    setStatus(String(e?.message || e || t('health.translateFailed')), 'error');
  } finally {
    translateBusy = false;
    renderTranslatePanels();
  }
}

async function runTranslateSync(provider) {
  if (translateBusy || !provider) return;
  ensureTranslateListener();
  translateBusy = true;
  translateJob = { state: 'queued', done: 0, total: 0, message: t('health.translateStarting') };
  renderTranslatePanels();
  try {
    const mods = buildOrderedTranslateMods();
    const targetLang = currentTranslateTargetLang();
    const res = await window.api.ecoTranslateSync(
      provider.id,
      config.gamePath || '',
      mods,
      { useMt: true, excludeMods: [], targetLang },
    );
    if (!res?.ok) {
      translateBusy = false;
      translateJob = null;
      setStatus(res?.error || t('health.translateFailed'), 'error');
      renderTranslatePanels();
    } else if (res.jobId) {
      translateJob = { ...translateJob, jobId: res.jobId };
      renderTranslatePanels();
    }
  } catch (e) {
    translateBusy = false;
    translateJob = null;
    setStatus(String(e?.message || e || t('health.translateFailed')), 'error');
    renderTranslatePanels();
  }
}

let unilangInstalling = false;
let unilangInstallStatus = '';

async function startOneClickInstallUnilang() {
  if (unilangInstalling || !window.api.installUnilangExtension) return;
  unilangInstalling = true;
  unilangInstallStatus = t('extensions.unilangChecking');
  renderTranslatePanels();

  let unsub = null;
  if (window.api.onUnilangInstallProgress) {
    unsub = window.api.onUnilangInstallProgress((p) => {
      if (!p) return;
      if (p.phase === 'downloading') {
        const mbRec = ((p.received || 0) / (1024 * 1024)).toFixed(1);
        if (p.total && p.total > 0) {
          const mbTot = (p.total / (1024 * 1024)).toFixed(1);
          const pct = Math.min(100, Math.round((p.received / p.total) * 100));
          unilangInstallStatus = t('extensions.unilangDownloadingPct', { rec: mbRec, tot: mbTot, pct });
        } else {
          unilangInstallStatus = t('extensions.unilangDownloading', { rec: mbRec });
        }
      } else if (p.message) {
        unilangInstallStatus = p.message;
      }
      renderTranslatePanels();
    });
  }

  try {
    const res = await window.api.installUnilangExtension();
    if (res && res.ok) {
      unilangInstallStatus = '';
      unilangUpdateInfo = null;
      setStatus(
        t('extensions.unilangInstalled', { version: res.version || '' }).trim(),
        'success',
      );
      await refreshTranslateProviders(true);
    } else {
      const errMsg = res?.error || t('extensions.installFailed');
      unilangInstallStatus = errMsg;
      setStatus(errMsg, 'error');
    }
  } catch (err) {
    const errMsg = String(err?.message || err);
    unilangInstallStatus = errMsg;
    setStatus(errMsg, 'error');
  } finally {
    if (typeof unsub === 'function') unsub();
    unilangInstalling = false;
    renderTranslatePanels();
  }
}

async function startImportLocalUnilang() {
  if (unilangInstalling || !window.api.importLocalUnilangExe) return;
  unilangInstalling = true;
  renderTranslatePanels();

  try {
    const res = await window.api.importLocalUnilangExe();
    if (res && (res.cancelled || res.canceled)) {
      return;
    }
    if (res && res.ok) {
      unilangInstallStatus = '';
      unilangUpdateInfo = null;
      setStatus(
        t('extensions.unilangImported', { version: res.version || '' }).trim(),
        'success',
      );
      await refreshTranslateProviders(true);
    } else {
      const errMsg = res?.error || t('extensions.installFailed');
      unilangInstallStatus = errMsg;
      setStatus(errMsg, 'error');
    }
  } catch (err) {
    const errMsg = String(err?.message || err);
    unilangInstallStatus = errMsg;
    setStatus(errMsg, 'error');
  } finally {
    unilangInstalling = false;
    renderTranslatePanels();
  }
}

function appendTranslateSection(container = healthBody) {
  if (!window.api?.discoverTranslateProviders || !container) return;
  const section = document.createElement('div');
  section.className = 'health-section';
  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = t('health.translateSection');
  section.appendChild(heading);

  const provider = translateProviders[0];
  if (!provider) {
    const card = document.createElement('div');
    card.className = 'ext-card';

    const head = document.createElement('div');
    head.className = 'ext-card-head';
    const infoWrap = document.createElement('div');
    infoWrap.className = 'ext-card-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'ext-card-title';
    titleEl.textContent = t('extensions.notInstalled');
    const detailEl = document.createElement('div');
    detailEl.className = 'ext-card-detail';
    detailEl.textContent = unilangInstallStatus || t('health.translateNoProviderHint');
    infoWrap.append(titleEl, detailEl);
    head.appendChild(infoWrap);
    card.appendChild(head);

    const footer = document.createElement('div');
    footer.className = 'ext-card-footer';
    const actions = document.createElement('div');
    actions.className = 'ext-card-actions';

    const installBtn = healthButton(
      unilangInstalling ? t('extensions.installing') : t('extensions.installBtn'),
      () => startOneClickInstallUnilang(),
    );
    installBtn.classList.add('btn-primary');
    installBtn.disabled = unilangInstalling;
    actions.appendChild(installBtn);

    const importLocalBtn = healthButton(
      t('extensions.importLocalBtn'),
      () => startImportLocalUnilang(),
    );
    importLocalBtn.disabled = unilangInstalling;
    actions.appendChild(importLocalBtn);

    const releasesUrl = currentLocale === 'zh'
      ? 'https://gitee.com/lurmoumu/Unilang/releases'
      : 'https://github.com/lurmou/Unilang/releases';
    const manualBtn = healthButton(
      t('extensions.releasesBtn'),
      () => window.api.openExternal(releasesUrl),
    );
    actions.appendChild(manualBtn);

    const redetectBtn = healthButton(
      t('health.translateRedetect'),
      () => refreshTranslateProviders(),
    );
    redetectBtn.disabled = unilangInstalling;
    actions.appendChild(redetectBtn);

    footer.appendChild(actions);
    card.appendChild(footer);
    section.appendChild(card);
    container.appendChild(section);
    return;
  }

  const rawVer = (provider.version || unilangUpdateInfo?.currentVersion || '').trim();
  const verLabel = rawVer ? (rawVer.startsWith('v') ? rawVer : `v${rawVer}`) : '';
  const statusText = provider.online
    ? t('health.translateOnline', { version: rawVer })
    : (verLabel ? `${verLabel} · ${t('health.translateOffline')}` : t('health.translateOffline'));
  const previewDetail = (() => {
    if (unilangInstalling && unilangInstallStatus) return unilangInstallStatus;
    if (!translatePreview) {
      if (unilangUpdateInfo?.hasUpdate && unilangUpdateInfo.latestVersion) {
        return t('extensions.updateAvailHint', {
          latest: unilangUpdateInfo.latestVersion,
          current: unilangUpdateInfo.currentVersion || provider.version || '?',
        });
      }
      return t('health.translateReadyHint');
    }
    const covered = Number(translatePreview.patchCoveredUnits || 0);
    const keptOriginal = Number(translatePreview.patchKeptOriginalUnits || 0);
    const repairable = Number(translatePreview.repairableUnits || 0);
    const translatedZh = Math.max(0, covered - keptOriginal);
    const repairPart = repairable > 0
      ? t('extensions.previewRepairable', { count: repairable })
      : '';
    if (translatePreview.totalMissingUnits === 0 && covered > 0) {
      const coveredText = keptOriginal > 0
        ? t('health.translateAllCoveredWithKept', { translated: translatedZh, kept: keptOriginal })
        : t('health.translateAllCovered', { covered });
      return repairPart ? `${repairPart} · ${coveredText}` : coveredText;
    }
    const base = t('health.translatePreviewSummary', {
      units: translatePreview.totalMissingUnits,
      chars: translatePreview.missingChars,
    });
    const parts = [base];
    if (repairPart) parts.push(repairPart);
    if (covered > 0) {
      parts.push(keptOriginal > 0
        ? t('health.translatePatchCoveredWithKept', { translated: translatedZh, kept: keptOriginal })
        : t('health.translatePatchCovered', { covered }));
    }
    return parts.join(' · ');
  })();
  const card = document.createElement('div');
  card.className = 'ext-card';

  const head = document.createElement('div');
  head.className = 'ext-card-head';
  const infoWrap = document.createElement('div');
  infoWrap.className = 'ext-card-info';
  const titleEl = document.createElement('div');
  titleEl.className = 'ext-card-title';
  titleEl.textContent = `${provider.name} · ${statusText}`;
  const detailEl = document.createElement('div');
  detailEl.className = 'ext-card-detail';
  detailEl.textContent = previewDetail;
  infoWrap.append(titleEl, detailEl);
  head.appendChild(infoWrap);

  if (unilangUpdateInfo?.hasUpdate && unilangUpdateInfo.latestVersion) {
    const updBtn = healthButton(
      unilangInstalling
        ? t('extensions.updating')
        : t('extensions.updateBtn', { latest: unilangUpdateInfo.latestVersion }),
      () => startOneClickInstallUnilang(),
    );
    updBtn.classList.add('btn-primary');
    updBtn.disabled = unilangInstalling || translateBusy;
    head.appendChild(updBtn);
  }
  if (provider.hasUi) {
    head.appendChild(healthButton(t('health.translateOpenUi'), () => {
      const route = translatePreview && !translatePreview.hasEngine ? '#/engines' : '#/?game=kenshi';
      window.api.openTranslateProviderUi(provider.id, route).catch(() => {});
    }));
  }
  card.appendChild(head);

  const footer = document.createElement('div');
  footer.className = 'ext-card-footer';

  const langWrap = document.createElement('label');
  langWrap.className = 'ext-lang-wrap';
  const langLabel = document.createElement('span');
  langLabel.className = 'ext-lang-label';
  langLabel.textContent = `${t('health.translateTargetLang')}:`;
  const langSelect = document.createElement('select');
  langSelect.className = 'ext-lang-select';
  langSelect.title = t('health.translateTargetLang');
  langSelect.disabled = translateBusy;
  const activeLang = currentTranslateTargetLang();
  for (const item of TRANSLATE_TARGET_LANGS) {
    const opt = document.createElement('option');
    opt.value = item.code;
    opt.textContent = item.label;
    if (item.code === activeLang) opt.selected = true;
    langSelect.appendChild(opt);
  }
  langSelect.addEventListener('change', () => setTranslateTargetLang(langSelect.value));
  langWrap.append(langLabel, langSelect);
  footer.appendChild(langWrap);

  const actions = document.createElement('div');
  actions.className = 'ext-card-actions';

  const previewBtn = healthButton(
    translateBusy && !translateJob ? t('health.findingMissingDeps') : t('health.translatePreview'),
    () => runTranslatePreview(provider),
  );
  previewBtn.disabled = translateBusy;
  actions.appendChild(previewBtn);

  const coveredUnits = Number(translatePreview?.patchCoveredUnits || 0);
  const missingUnits = Number(translatePreview?.totalMissingUnits || 0);
  const repairableUnits = Number(translatePreview?.repairableUnits || 0);
  const patchName = translatePreview?.patchFilename || patchFilenameForTargetLang(activeLang);
  const existingPatchMod = mods.find(
    (m) => m.filename.toLowerCase() === patchName.toLowerCase() && !m.shadowed,
  );
  const patchExistsDisabled = !!(existingPatchMod && !existingPatchMod.active);
  const langBadge = activeLang.toUpperCase();
  const baseSyncLabel = repairableUnits > 0
    ? (missingUnits > 0 ? t('extensions.syncUpdateAndRepair') : t('extensions.syncRepairOnly'))
    : (!translatePreview || coveredUnits === 0
      ? t('health.translateSync')
      : (missingUnits === 0 ? t('health.translateSyncRefresh') : t('health.translateSyncIncremental')));
  const syncBtn = healthButton(`${baseSyncLabel} (${langBadge})`, () => runTranslateSync(provider));
  syncBtn.title = coveredUnits > 0
    ? t('health.translateSyncIncrementalHint', { patch: patchName })
    : t('health.translateSyncCreateHint', { patch: patchName });
  syncBtn.disabled = translateBusy || (translatePreview && translatePreview.runningGame);
  actions.appendChild(syncBtn);

  footer.appendChild(actions);
  card.appendChild(footer);
  section.appendChild(card);

  if (patchExistsDisabled) {
    const notice = document.createElement('div');
    notice.className = 'health-row';
    notice.style.background = 'rgba(212, 168, 98, 0.12)';
    notice.style.border = '1px solid rgba(212, 168, 98, 0.35)';
    notice.style.borderRadius = '6px';
    notice.style.padding = '8px 10px';
    notice.style.marginTop = '8px';
    const textWrap = document.createElement('div');
    textWrap.className = 'health-row-main';
    const lbl = document.createElement('div');
    lbl.className = 'health-row-label';
    lbl.textContent = t('extensions.existingPatchTitle', { name: existingPatchMod.filename });
    const sub = document.createElement('div');
    sub.className = 'health-row-sub';
    sub.textContent = t('extensions.existingPatchSub');
    textWrap.append(lbl, sub);
    const enableBtn = healthButton(
      t('extensions.enablePatchBtn'),
      async () => {
        enableBtn.disabled = true;
        try {
          await autoEnqueueTranslationPatch(existingPatchMod.filename);
          await refreshTranslatePreviewAfterJob();
          setStatus(
            t('extensions.patchEnabled', { name: existingPatchMod.filename }),
            'success',
          );
          renderTranslatePanels();
        } finally {
          enableBtn.disabled = false;
        }
      },
    );
    enableBtn.classList.add('btn-primary');
    enableBtn.disabled = translateBusy;
    notice.append(textWrap, enableBtn);
    section.appendChild(notice);
  }

  if (translatePreview && translatePreview.runningGame) {
    const warn = document.createElement('div');
    warn.className = 'health-row health-row-more';
    warn.textContent = t('health.translateGameRunning');
    section.appendChild(warn);
  } else if (translatePreview && !translatePreview.hasEngine) {
    const warn = document.createElement('div');
    warn.className = 'health-row health-row-more';
    warn.textContent = t('health.translateNoEngine');
    section.appendChild(warn);
  }

function formatTranslatePhaseMessage(job, pct) {
  if (!job) return `${pct}%`;
  const d = job.phaseData || {};
  switch (job.phase) {
    case 'rescanning':
      return t('health.translatePhaseRescanning');
    case 'retranslating_doubt':
      return t('health.translatePhaseRetranslatingDoubt', {
        units: d.doubtUnits ?? 0,
        done: d.doneMods ?? job.done ?? 0,
        total: d.totalMods ?? job.total ?? 0,
      });
    case 'parsing':
      return t('health.translatePhaseParsing');
    case 'translating':
      return t('health.translatePhaseTranslating', {
        done: d.done ?? job.done ?? 0,
        total: d.total ?? job.total ?? 0,
        pct: d.pct ?? pct,
      });
    case 'succeeded':
      return t('health.translatePhaseSucceeded', {
        patch: d.patch || job.patchFilename || 'Unilang_ZH_Patch.mod',
        records: d.records ?? 0,
        entries: d.entries ?? 0,
      });
    case 'succeeded_covered':
      return t('health.translatePhaseCovered', {
        patch: d.patch || job.patchFilename || 'Unilang_ZH_Patch.mod',
        covered: d.covered ?? 0,
      });
    case 'succeeded_none':
      return t('health.translatePhaseNone');
    case 'cancelled_saved':
      return t('health.translatePhaseCancelledSaved', {
        done: d.done ?? job.done ?? 0,
        total: d.total ?? job.total ?? 0,
        saved: d.saved ?? 0,
        patch: d.patch || job.patchFilename || 'Unilang_ZH_Patch.mod',
      });
    case 'cancelled':
      return t('health.translatePhaseCancelled', {
        done: d.done ?? job.done ?? 0,
        total: d.total ?? job.total ?? 0,
      });
    default:
      return job.message || `${pct}%`;
  }
}

    if (translateJob && ['succeeded', 'failed', 'cancelled'].includes(translateJob.state)) {
      const banner = document.createElement('div');
      const isOk = translateJob.state === 'succeeded';
      const isErr = translateJob.state === 'failed';
      banner.style.cssText = [
        'margin-top: 10px',
        'padding: 8px 12px',
        'border-radius: 6px',
        'font-size: 12.5px',
        'line-height: 1.5',
        isOk
          ? 'background: rgba(74, 222, 128, 0.12); border: 1px solid rgba(74, 222, 128, 0.35); color: #86efac;'
          : isErr
            ? 'background: rgba(248, 113, 113, 0.12); border: 1px solid rgba(248, 113, 113, 0.35); color: #fca5a5;'
            : 'background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.35); color: #fde68a;',
      ].join(';');
      const mainMsg = isErr
        ? (translateJob.error || translateJob.message || t('health.translateFailed'))
        : formatTranslatePhaseMessage(translateJob, 100);
      const prefix = isOk ? '✓ ' : isErr ? '✕ ' : '• ';
      let text = `${prefix}${mainMsg}`;
      if (isOk && translatePreview && translatePreview.totalMissingUnits > 0) {
        text += t('extensions.untranslatedNote', { count: translatePreview.totalMissingUnits });
      }
      const retranslatedDoubts = Number(translateJob.phaseData?.retranslatedDoubts || 0);
      if (isOk && retranslatedDoubts > 0) {
        text += t('extensions.retranslatedDoubtNote', { count: retranslatedDoubts });
      }
      const doubtCount = Number(translateJob.phaseData?.doubtCount || 0);
      if (isOk && doubtCount > 0) {
        text += t('extensions.qaDoubtNote', { count: doubtCount });
      }
      const msgSpan = document.createElement('span');
      msgSpan.textContent = text;
      banner.appendChild(msgSpan);
      if (isOk && doubtCount > 0 && provider.hasUi) {
        const reviewRoute = translateJob.phaseData?.reviewUrl || '#/?game=kenshi';
        const reviewBtn = healthButton(t('extensions.qaReviewBtn', { count: doubtCount }), () => {
          window.api.openTranslateProviderUi(provider.id, reviewRoute).catch(() => {});
        });
        reviewBtn.style.marginLeft = '10px';
        banner.appendChild(reviewBtn);
      }
      card.appendChild(banner);
    }

  if (translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state)) {
    const progRow = document.createElement('div');
    progRow.className = 'health-translate-progress';
    const pct = translateJob.total > 0
      ? Math.min(100, Math.round((translateJob.done / translateJob.total) * 100))
      : 0;

    const headParts = [formatTranslatePhaseMessage(translateJob, pct)];
    if (translateJob.phase === 'translating') {
      if (translateJob.concurrencyLimit > 1) {
        headParts.push(t('health.translateConcurrency', {
          cur: translateJob.concurrency || 1,
          max: translateJob.concurrencyLimit,
        }));
      } else if (translateJob.concurrency > 1) {
        headParts.push(t('health.translateConcurrency', {
          cur: translateJob.concurrency,
          max: translateJob.concurrency,
        }));
      }
    }
    if (translateJob.speed > 0) headParts.push(t('health.translateSpeed', { speed: translateJob.speed }));
    if (translateJob.etaSecs != null) {
      const m = Math.floor(translateJob.etaSecs / 60);
      const s = translateJob.etaSecs % 60;
      headParts.push(m > 0
        ? t('health.translateEtaMinSec', { min: m, sec: s })
        : t('health.translateEtaSec', { sec: s }));
    }

    const info = document.createElement('div');
    info.className = 'health-translate-progress-text';
    info.textContent = headParts.join(' · ');
    progRow.appendChild(info);

    const bar = document.createElement('div');
    bar.className = 'health-translate-bar';
    const fill = document.createElement('div');
    fill.className = 'health-translate-bar-fill';
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    progRow.appendChild(bar);

    const metaLines = [];
    if (Array.isArray(translateJob.activeMods) && translateJob.activeMods.length > 0) {
      metaLines.push(t('health.translateActiveMods', { mods: translateJob.activeMods.join(', ') }));
    }
    if (translateJob.stats) {
      const { reused = 0, mtNew = 0 } = translateJob.stats;
      const parts = [];
      if (reused > 0 || mtNew > 0) {
        parts.push(t('health.translateStatsReusedMt', { reused, mt: mtNew }));
      }
      if (translateJob.dedupSaved > 0) {
        parts.push(t('health.translateStatsDedup', { saved: translateJob.dedupSaved }));
      }
      if (parts.length > 0) metaLines.push(parts.join(' · '));
    }
    if (translateJob.sample?.source && translateJob.sample?.target) {
      metaLines.push(t('health.translateSample', {
        source: translateJob.sample.source,
        target: translateJob.sample.target,
      }));
    }
    for (const line of metaLines) {
      const sub = document.createElement('div');
      sub.className = 'health-translate-meta';
      sub.textContent = line;
      progRow.appendChild(sub);
    }

    const bgHint = document.createElement('div');
    bgHint.className = 'health-translate-meta';
    bgHint.textContent = t('extensions.bgTranslateHint');
    progRow.appendChild(bgHint);

    if (translateJob.jobId) {
      const isCancelling = translateJob.state === 'cancelling';
      const cancelBtn = healthButton(
        isCancelling ? t('health.translateCancelling') : t('health.translateCancel'),
        () => {
          translateJob = { ...translateJob, state: 'cancelling', message: t('health.translateCancelling') };
          renderTranslatePanels();
          window.api.ecoTranslateCancel(provider.id, translateJob.jobId).catch(() => {});
        },
      );
      cancelBtn.disabled = isCancelling;
      progRow.appendChild(cancelBtn);
    }
    section.appendChild(progRow);
  }

  container.appendChild(section);
}

function appendTranslateHealthShortcut() {
  if (!window.api?.discoverTranslateProviders) return;
  const provider = translateProviders[0];
  if (!provider) return;
  const section = document.createElement('div');
  section.className = 'health-section';
  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = t('extensions.title');
  section.appendChild(heading);

  const rawVer = (provider.version || unilangUpdateInfo?.currentVersion || '').trim();
  const verLabel = rawVer ? (rawVer.startsWith('v') ? rawVer : `v${rawVer}`) : '';
  const statusText = provider.online
    ? t('health.translateOnline', { version: rawVer })
    : (verLabel ? `${verLabel} · ${t('health.translateOffline')}` : t('health.translateOffline'));
  const detail = translatePreview
    ? (translatePreview.totalMissingUnits === 0 && Number(translatePreview.patchCoveredUnits || 0) > 0
      ? t('health.translateAllCovered', { covered: Number(translatePreview.patchCoveredUnits || 0) })
      : t('health.translatePreviewSummary', {
        units: translatePreview.totalMissingUnits,
        chars: translatePreview.missingChars,
      }))
    : t('health.translateReadyHint');
  section.appendChild(healthRow({
    label: `${provider.name} · ${statusText}`,
    detail,
    actionLabel: t('extensions.openPanel'),
    onAction: () => {
      closeHealthModal();
      openExtensionsModal();
    },
  }));
  healthBody.appendChild(section);
}

let crashReport = null;
let scanningCrashes = false;
let autofixReport = null;
let scanningAutofix = false;
let generatingAutofix = false;
let externalTools = null;
let runningPatcher = false;
let installingDotnet9 = false;
let dotnetInstallProgress = null;
let patcherLastOutput = null;

function activeModFilesForFixer() {
  const ordered = computeLoadOrder();
  const byLower = new Map();
  for (const m of mods) {
    if (!m.shadowed && m.filePath) {
      byLower.set(m.filename.toLowerCase(), m);
    }
  }
  const out = [];
  for (const filename of ordered) {
    const m = byLower.get(filename.toLowerCase());
    if (m) {
      out.push({ filename: m.filename, filePath: m.filePath });
    }
  }
  return out;
}

async function runAutofixScan({ silent = false } = {}) {
  if (!window.api?.scanDanglingReferences || !config?.gamePath || scanningAutofix) return null;
  scanningAutofix = true;
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
  if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
    renderExtensionsModal();
  }
  try {
    autofixReport = await window.api.scanDanglingReferences(
      config.gamePath,
      activeModFilesForFixer(),
    );
    updateHealthBadge();
    if (!silent && autofixReport) {
      if (!autofixReport.ok) {
        setStatus(t('autofix.scanFailed', { error: autofixReport.error || 'Unknown error' }), 'error');
      } else if (autofixReport.totalDanglingRefs > 0) {
        setStatus(
          t('autofix.statusFound', {
            refs: autofixReport.totalDanglingRefs,
            mods: (autofixReport.affectedMods || []).length,
            ms: autofixReport.elapsedMs ?? 0,
          }),
          'error',
        );
      } else {
        setStatus(
          t('autofix.statusClean', {
            mods: autofixReport.scannedModFiles ?? 0,
            ms: autofixReport.elapsedMs ?? 0,
          }),
          'success',
        );
      }
    }
    return autofixReport;
  } catch (err) {
    if (!silent) setStatus(t('autofix.scanFailed', { error: err?.message || String(err) }), 'error');
    return null;
  } finally {
    scanningAutofix = false;
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
  }
}

async function runAutofixGenerate() {
  if (!window.api?.generateAutofixPatch || !config?.gamePath || generatingAutofix) return;
  generatingAutofix = true;
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
  if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
    renderExtensionsModal();
  }
  setStatus(t('autofix.generating'), 'info');
  try {
    const res = await window.api.generateAutofixPatch(
      config.gamePath,
      activeModFilesForFixer(),
    );
    if (res && res.ok) {
      await loadMods();
      await placeFixerPatchAtAnchor(res.modFilename || 'BEEP_AutoFix_Patch.mod');
      await runAutofixScan({ silent: true });
      setStatus(
        t('autofix.generateSuccess', {
          name: res.modFilename || 'BEEP_AutoFix_Patch.mod',
          refs: res.fixedRefs ?? 0,
          records: res.fixedRecords ?? 0,
          ms: res.elapsedMs ?? 0,
        }),
        'success',
      );
    } else {
      setStatus(t('autofix.generateFailed', { error: res?.error || 'Unknown error' }), 'error');
    }
  } catch (err) {
    setStatus(t('autofix.generateFailed', { error: err?.message || String(err) }), 'error');
  } finally {
    generatingAutofix = false;
    updateHealthBadge();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
  }
}

function appendAutofixSection(container) {
  if (!window.api?.scanDanglingReferences) return;
  const section = document.createElement('div');
  section.className = 'health-section';

  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  const danglingCount = autofixReport?.totalDanglingRefs || 0;
  heading.textContent = autofixReport && autofixReport.ok
    ? (danglingCount > 0
      ? `${t('autofix.title')} (${t('autofix.countBadge', { count: danglingCount })})`
      : `${t('autofix.title')} · ${t('autofix.cleanBadge')}`)
    : t('autofix.title');
  section.appendChild(heading);

  if (scanningAutofix) {
    section.appendChild(healthRow({
      label: t('autofix.scanning'),
      detail: t('autofix.scanningDetail'),
    }));
    container.appendChild(section);
    return;
  }

  if (!autofixReport) {
    section.appendChild(healthRow({
      label: t('autofix.notScanned'),
      detail: t('autofix.hint'),
      actionLabel: t('autofix.scanBtn'),
      onAction: () => runAutofixScan(),
    }));
    container.appendChild(section);
    return;
  }

  if (!autofixReport.ok) {
    section.appendChild(healthRow({
      label: t('autofix.scanFailed', { error: autofixReport.error || '' }),
      detail: t('autofix.hint'),
      actionLabel: t('autofix.rescanBtn'),
      onAction: () => runAutofixScan(),
    }));
    container.appendChild(section);
    return;
  }

  if (danglingCount === 0) {
    const row = healthActionRow({
      label: autofixReport.autofixPatchActive
        ? t('autofix.cleanWithPatch')
        : t('autofix.cleanNoIssues'),
      detail: t('autofix.scanStats', {
        base: autofixReport.scannedBaseFiles ?? 0,
        mods: autofixReport.scannedModFiles ?? 0,
        records: (autofixReport.totalRecords ?? 0).toLocaleString(),
        ms: autofixReport.elapsedMs ?? 0,
      }),
    });
    const actions = row.querySelector('.health-inline-actions');
    if (autofixReport.autofixPatchActive) {
      const regenBtn = healthButton(
        generatingAutofix ? t('autofix.generatingShort') : t('autofix.regenerateBtn'),
        () => runAutofixGenerate(),
      );
      regenBtn.disabled = generatingAutofix;
      actions.appendChild(regenBtn);
    }
    actions.appendChild(healthButton(t('autofix.rescanBtn'), () => runAutofixScan()));
    section.appendChild(row);
    container.appendChild(section);
    return;
  }

  const affectedMods = autofixReport.affectedMods || [];
  const summaryRow = healthActionRow({
    label: t('autofix.foundSummary', {
      refs: danglingCount,
      mods: affectedMods.length,
      records: autofixReport.affectedRecords ?? 0,
    }),
    detail: t('autofix.foundDetail'),
  });
  const summaryActions = summaryRow.querySelector('.health-inline-actions');
  const fixBtn = healthButton(
    generatingAutofix ? t('autofix.generatingShort') : t('autofix.generateBtn'),
    () => runAutofixGenerate(),
  );
  fixBtn.classList.add('btn-primary');
  fixBtn.disabled = generatingAutofix;
  summaryActions.appendChild(fixBtn);
  summaryActions.appendChild(healthButton(t('autofix.rescanBtn'), () => runAutofixScan()));
  section.appendChild(summaryRow);

  const samplesByMod = new Map();
  for (const s of autofixReport.samples || []) {
    if (!samplesByMod.has(s.sourceMod)) samplesByMod.set(s.sourceMod, s);
  }

  for (const item of affectedMods.slice(0, 8)) {
    const sample = samplesByMod.get(item.modName);
    const secText = (item.topSections || []).join(', ');
    const detail = sample
      ? t('autofix.modDetailWithSample', {
        sections: secText,
        record: sample.recordName,
        target: sample.targetId,
      })
      : t('autofix.modDetail', { sections: secText });
    const row = healthActionRow({
      label: t('autofix.modRowLabel', {
        name: item.modName,
        refs: item.danglingCount,
        records: item.recordCount,
      }),
      detail,
      onLocate: () => locateFromHealth(item.modName),
    });
    section.appendChild(row);
  }

  container.appendChild(section);
}

async function runCrashDiagnosis({ silent = false } = {}) {
  if (!window.api?.diagnoseCrashes || !config?.gamePath || scanningCrashes) return;
  scanningCrashes = true;
  renderHealthModal();
  try {
    const modInputs = mods.map((m) => ({
      filename: m.filename,
      displayName: m.displayName || '',
      filePath: m.filePath || '',
      url: m.url || '',
    }));
    crashReport = await window.api.diagnoseCrashes(config.gamePath, modInputs);
    if (!silent && crashReport) {
      const fatalCount = (crashReport.findings || []).filter((f) => f.severity === 'fatal').length;
      setStatus(
        fatalCount > 0
          ? t('crashDoctor.statusFatal', { count: fatalCount })
          : t('crashDoctor.statusDone'),
        fatalCount > 0 ? 'error' : 'success',
      );
    }
  } catch (err) {
    if (!silent) setStatus(`${t('crashDoctor.scanFailed')}: ${err?.message || err}`, 'error');
  } finally {
    scanningCrashes = false;
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  }
}

async function disableModFromCrashDoctor(filename) {
  if (!filename) return;
  const target = mods.find((m) => m.filename.toLowerCase() === filename.toLowerCase() && !m.shadowed);
  if (!target) return;
  setModActive(target.filename, false);
  await persistConfig();
  const ordered = computeLoadOrder();
  const saveResult = await window.api.saveLoadOrder({
    gamePath: config.gamePath,
    activeModFilenames: ordered,
  });
  if (saveResult.success) {
    lastSavedLoadOrder = [...ordered];
    updateSaveStateUI();
  }
  renderColumns();
  updateHealthBadge();
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
  if (!saveResult.success) {
    setStatus(t('status.saveError', { error: saveResult.error }), 'error');
  } else if (saveResult.backupError) {
    showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
    setStatus(t('crashDoctor.disabledMod', { name: target.displayName || target.filename }), 'success');
  } else {
    setStatus(t('crashDoctor.disabledMod', { name: target.displayName || target.filename }), 'success');
  }
}

const healthExpandedDetails = new Set();

function crashReportSignature(report) {
  if (!report || !report.hasCrashData) return '';
  if (report.dumpFile) return `${report.dumpFile}|${report.dumpModifiedMs || 0}`;
  const keys = (report.findings || [])
    .filter((f) => f.severity !== 'info')
    .map((f) => `${f.category}:${f.title}`)
    .sort()
    .join('|');
  return keys ? `logs|${keys}` : '';
}

function isCrashReportDismissed(report) {
  const sig = crashReportSignature(report);
  return Boolean(sig && config?.dismissedCrashSignature === sig);
}

function getActiveCrashFindings(report) {
  if (!report || !report.hasCrashData || isCrashReportDismissed(report)) return [];
  return (report.findings || []).filter((f) => {
    if (f.severity === 'info') return false;
    if (!f.matchedModFilename) return true;
    const m = mods.find((x) => x.filename.toLowerCase() === f.matchedModFilename.toLowerCase() && !x.shadowed);
    return !m || m.active;
  });
}

function toggleDismissCrashReport() {
  const sig = crashReportSignature(crashReport);
  if (!sig) return;
  if (config.dismissedCrashSignature === sig) {
    delete config.dismissedCrashSignature;
  } else {
    config.dismissedCrashSignature = sig;
  }
  persistConfig();
  updateHealthBadge();
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
}

function crashDoctorFixAdvice(category) {
  switch (category) {
    case 'crash_stack': return t('crashDoctor.adviceCrashStack');
    case 'shader_interaction': return t('crashDoctor.adviceShader');
    case 'duplicate_dll': return t('crashDoctor.adviceDuplicateDll');
    case 'plugin_conflict': return t('crashDoctor.advicePluginConflict');
    case 'ogre_exception': return t('crashDoctor.adviceOgre');
    case 'non_fatal_noise': return t('crashDoctor.adviceNoise');
    default: return '';
  }
}

function appendCrashDoctorSection(container) {
  if (!window.api?.diagnoseCrashes) return;
  const section = document.createElement('div');
  section.className = 'health-section';

  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  const findings = crashReport?.findings || [];
  const fatalCount = findings.filter((f) => f.severity === 'fatal').length;
  heading.textContent = crashReport
    ? `${t('crashDoctor.title')} (${fatalCount > 0 ? t('crashDoctor.fatalCount', { count: fatalCount }) : findings.length})`
    : t('crashDoctor.title');
  section.appendChild(heading);

  if (scanningCrashes) {
    section.appendChild(healthRow({
      label: t('crashDoctor.scanning'),
      detail: t('crashDoctor.scanningDetail'),
    }));
    container.appendChild(section);
    return;
  }

  if (!crashReport || !crashReport.hasCrashData) {
    section.appendChild(healthRow({
      label: crashReport ? t('crashDoctor.none') : t('crashDoctor.notScanned'),
      detail: t('crashDoctor.hint'),
      actionLabel: t('crashDoctor.scan'),
      onAction: () => runCrashDiagnosis(),
    }));
    container.appendChild(section);
    return;
  }

  const metaParts = [];
  if (crashReport.dumpFile) metaParts.push(crashReport.dumpFile);
  if (crashReport.dumpModifiedMs) {
    metaParts.push(new Date(crashReport.dumpModifiedMs).toLocaleString());
  }
  if (crashReport.exceptionCode) metaParts.push(crashReport.exceptionCode);
  const crashDismissed = isCrashReportDismissed(crashReport);
  const crashSig = crashReportSignature(crashReport);
  if (metaParts.length > 0 || crashReport.ogreException || crashSig) {
    const metaRow = healthActionRow({
      label: metaParts.join(' · ') || t('crashDoctor.logSummary'),
      detail: crashDismissed
        ? t('crashDoctor.dismissedSummary')
        : (crashReport.ogreException || ''),
    });
    const metaActions = metaRow.querySelector('.health-inline-actions');
    if (metaActions) {
      if (crashSig) {
        const dismissBtn = healthButton(
          crashDismissed ? t('crashDoctor.restoreHistory') : t('crashDoctor.dismissHistory'),
          () => toggleDismissCrashReport(),
        );
        dismissBtn.dataset.crashDismissBtn = 'true';
        metaActions.appendChild(dismissBtn);
      }
      metaActions.appendChild(healthButton(t('crashDoctor.rescan'), () => runCrashDiagnosis()));
    }
    section.appendChild(metaRow);
  }

  for (const finding of findings) {
    const sevClass = finding.severity === 'fatal'
      ? 'fatal'
      : finding.severity === 'warning'
        ? 'warning'
        : 'info';
    const sevText = finding.severity === 'fatal'
      ? t('crashDoctor.sevFatal')
      : finding.severity === 'warning'
        ? t('crashDoctor.sevWarning')
        : t('crashDoctor.sevInfo');

    const row = healthActionRow({
      label: `[${sevText}] ${finding.title}`,
      detail: '',
      onLocate: finding.matchedModFilename
        ? () => locateFromHealth(finding.matchedModFilename)
        : null,
    });
    const labelEl = row.querySelector('.health-row-label');
    if (labelEl) {
      labelEl.textContent = '';
      const pill = document.createElement('span');
      pill.className = `crash-severity-pill ${sevClass}`;
      pill.textContent = sevText;
      labelEl.appendChild(pill);
      labelEl.appendChild(document.createTextNode(` ${finding.title}`));
    }
    const advice = crashDoctorFixAdvice(finding.category);
    const mainEl = row.querySelector('.health-row-main');
    if (advice && mainEl) {
      const adviceEl = document.createElement('div');
      adviceEl.className = 'crash-fix-advice';
      adviceEl.textContent = advice;
      mainEl.appendChild(adviceEl);
    }
    if (mainEl && finding.detail) {
      const tech = document.createElement('details');
      tech.className = 'hc-tech-details';
      const detailKey = `crash:${finding.category || ''}:${finding.title || ''}:${finding.sourceLog || ''}`;
      if (healthExpandedDetails.has(detailKey)) {
        tech.open = true;
      }
      tech.addEventListener('toggle', () => {
        if (tech.open) healthExpandedDetails.add(detailKey);
        else healthExpandedDetails.delete(detailKey);
      });
      const sum = document.createElement('summary');
      sum.textContent = t('health.viewTechDetail');
      const pre = document.createElement('pre');
      pre.className = 'hc-tech-pre';
      pre.textContent = `${finding.detail}${finding.sourceLog ? ` (${finding.sourceLog})` : ''}`;
      tech.append(sum, pre);
      mainEl.appendChild(tech);
    }

    const actions = row.querySelector('.health-inline-actions');
    if (actions) {
      if (finding.matchedModFilename) {
        const matchedMod = mods.find(
          (m) => m.filename.toLowerCase() === finding.matchedModFilename.toLowerCase() && !m.shadowed,
        );
        if (matchedMod) {
          if (matchedMod.active) {
            const disableBtn = healthButton(t('crashDoctor.disableMod'), async () => {
              disableBtn.disabled = true;
              await disableModFromCrashDoctor(matchedMod.filename);
            });
            disableBtn.classList.add('btn-primary');
            actions.appendChild(disableBtn);
          } else {
            const doneBtn = healthButton(t('crashDoctor.alreadyDisabled'), () => {});
            doneBtn.disabled = true;
            actions.appendChild(doneBtn);
          }
        }
      }
      if (
        finding.category === 'ogre_exception'
        && window.api?.generateAutofixPatch
        && autofixReport?.totalDanglingRefs > 0
      ) {
        const autoFixBtn = healthButton(
          generatingAutofix ? t('autofix.generatingShort') : t('autofix.generateBtn'),
          () => runAutofixGenerate(),
        );
        autoFixBtn.disabled = generatingAutofix;
        actions.appendChild(autoFixBtn);
      }
    }

    section.appendChild(row);
  }

  container.appendChild(section);
}

async function refreshExternalTools() {
  if (!window.api?.detectExternalTools || !config?.gamePath) return null;
  try {
    externalTools = await window.api.detectExternalTools(
      config.gamePath,
      config.steamModsPath || null,
      config.kenshiPatcherPath || null,
    );
  } catch {
    externalTools = null;
  }
  if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
    renderExtensionsModal();
  }
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
  return externalTools;
}

async function placeFixerPatchAtAnchor(fixerFilename) {
  const lower = fixerFilename.toLowerCase();
  const fixerMod = mods.find((m) => m.filename.toLowerCase() === lower && !m.shadowed);
  if (!fixerMod) return;
  setModActive(fixerMod.filename, true);
  const sortedCats = [...categories].sort((a, b) => a.order - b.order);
  const lastCat = sortedCats[sortedCats.length - 1];
  const hasActiveUncat = mods.some(
    (m) => isActiveSlot(m) && (!m.category || m.category === UNCATEGORIZED) && m.filename.toLowerCase() !== lower,
  );
  const targetCatId = (!hasActiveUncat && lastCat) ? lastCat.id : UNCATEGORIZED;
  for (const m of mods) {
    if (m.filename.toLowerCase() === lower) m.category = targetCatId;
  }
  if (targetCatId === UNCATEGORIZED) delete modCategories[fixerMod.filename];
  else modCategories[fixerMod.filename] = targetCatId;
  for (const key of Object.keys(modOrders)) {
    modOrders[key] = (modOrders[key] || []).filter((f) => f.toLowerCase() !== lower);
  }
  const list = modOrders[targetCatId] || [];
  const firstUnilangIdx = list.findIndex((f) => /^unilang_[a-z]+_patch\.mod$/i.test(f));
  if (firstUnilangIdx >= 0) list.splice(firstUnilangIdx, 0, fixerMod.filename);
  else list.push(fixerMod.filename);
  modOrders[targetCatId] = list;
  await persistConfig();

  const ordered = computeLoadOrder().filter((f) => f.toLowerCase() !== lower);
  const unilangIdx = ordered.findIndex((f) => /^unilang_[a-z]+_patch\.mod$/i.test(f));
  if (unilangIdx >= 0) ordered.splice(unilangIdx, 0, fixerMod.filename);
  else ordered.push(fixerMod.filename);
  const saveResult = await window.api.saveLoadOrder({
    gamePath: config.gamePath,
    activeModFilenames: ordered,
  });
  await loadMods();
  renderColumns();
  updateHealthBadge();
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
  if (!saveResult.success) {
    setStatus(t('status.saveError', { error: saveResult.error }), 'error');
  } else if (saveResult.backupError) {
    showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
    setStatus(t('patcher.healthFixerFixed', { name: fixerMod.filename }), 'success');
  } else {
    setStatus(t('patcher.healthFixerFixed', { name: fixerMod.filename }), 'success');
  }
}

async function installDotnet9Runtime() {
  if (!window.api?.installDotnet9Desktop || installingDotnet9) return;
  installingDotnet9 = true;
  dotnetInstallProgress = { elapsedSec: 0, message: '' };
  const rerender = () => {
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  };
  rerender();
  setStatus(t('patcher.installingDotnet'), 'info');
  const unlisten = typeof window.api?.onDotnetInstallProgress === 'function'
    ? window.api.onDotnetInstallProgress((payload) => {
      if (!payload) return;
      dotnetInstallProgress = {
        elapsedSec: payload.elapsedSec ?? dotnetInstallProgress?.elapsedSec ?? 0,
        message: payload.message || dotnetInstallProgress?.message || '',
      };
      rerender();
    })
    : () => {};
  try {
    const res = await window.api.installDotnet9Desktop();
    await refreshExternalTools();
    if (res?.installed || externalTools?.dotnet9DesktopInstalled) {
      setStatus(t('patcher.dotnetInstalled'), 'success');
    } else {
      setStatus(t('patcher.dotnetInstallFailed'), 'error');
      if (res?.fallbackUrl) {
        window.api.openExternal(res.fallbackUrl).catch(() => {});
      }
    }
  } catch (err) {
    setStatus(`${t('patcher.dotnetInstallFailed')}: ${err?.message || err}`, 'error');
  } finally {
    unlisten();
    installingDotnet9 = false;
    dotnetInstallProgress = null;
    rerender();
  }
}

async function launchKenshiFixerTool() {
  const exePath = externalTools?.kenshiFixerPath;
  if (!exePath || !window.api?.launchKenshiFixer) return;
  try {
    await window.api.launchKenshiFixer(exePath, config?.gamePath || null, config?.steamModsPath || null);
    setStatus(t('patcher.fixerLaunched'), 'success');
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('DOTNET9_MISSING')) {
      setStatus(t('patcher.dotnetMissingDetail'), 'error');
    } else {
      setStatus(`${t('patcher.runFailed')}: ${msg}`, 'error');
    }
  }
}

async function invokeKenshiPatcher(action, modFilenames = []) {
  const exePath = externalTools?.kenshiPatcherPath;
  if (!exePath || !window.api?.runKenshiPatcher || runningPatcher) return;
  runningPatcher = true;
  patcherLastOutput = null;
  renderExtensionsModal();
  try {
    const res = await window.api.runKenshiPatcher(
      exePath,
      action,
      modFilenames,
      config?.gamePath || null,
      config?.steamModsPath || null,
    );
    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    const isNoPatchMods = /no mod available for patching/i.test(combined);
    const summary = isNoPatchMods
      ? t('patcher.noPatchModsResult')
      : (res.ok ? t('patcher.runSuccess') : `${t('patcher.runFailed')} (Exit ${res.exitCode})`);
    patcherLastOutput = {
      ok: Boolean(res.ok),
      summary,
      raw: combined,
    };
    setStatus(summary, res.ok ? 'success' : 'error');
    if (res.ok) {
      await loadMods();
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('DOTNET9_MISSING')) {
      patcherLastOutput = { ok: false, summary: t('patcher.dotnetMissingDetail'), raw: msg };
      setStatus(t('patcher.dotnetMissingDetail'), 'error');
    } else {
      patcherLastOutput = { ok: false, summary: t('patcher.runFailed'), raw: msg };
      setStatus(`${t('patcher.runFailed')}: ${msg}`, 'error');
    }
  } finally {
    runningPatcher = false;
    updateHealthBadge();
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  }
}

function appendPatcherInteropSection(container) {
  if (!window.api?.detectExternalTools) return;
  const section = document.createElement('div');
  section.className = 'health-section';

  const patchMods = mods.filter((m) => m.hasPatchRule && !m.shadowed);
  const activePatchMods = patchMods.filter((m) => m.active);
  const fixerMod = mods.find(
    (m) => m.filename.toLowerCase() === 'kenshifixer_generated.mod' && !m.shadowed,
  );

  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = t('patcher.sectionTitle');
  section.appendChild(heading);

  const makeSubscribeButton = (workshopId, toolKey) => {
    if (typeof window.api?.subscribeWorkshopItems !== 'function' || !config?.gamePath) {
      return null;
    }
    const subBtn = healthButton(t('collection.subscribeOne'), async () => {
      subBtn.disabled = true;
      subBtn.textContent = t('collection.subscribing');
      try {
        const res = await window.api.subscribeWorkshopItems(config.gamePath, [String(workshopId)]);
        if (res && res.ok) {
          subBtn.textContent = t('patcher.waitingSteamDownload');
          setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
          // Poll every 2s (up to 30s) until Steam finishes downloading the tool .exe.
          let attempts = 0;
          const poll = async () => {
            attempts += 1;
            const tools = await refreshExternalTools();
            if (tools?.[toolKey]) {
              setStatus(`${t('patcher.detected')}: ${tools[toolKey]}`, 'success');
              return;
            }
            if (attempts < 15) {
              setTimeout(poll, 2000);
            }
          };
          setTimeout(poll, 2000);
        } else {
          const err = formatUgcError(res);
          setStatus(t('collection.ugcFailed', { error: err }), 'error');
          subBtn.disabled = false;
          subBtn.textContent = t('collection.subscribeOne');
        }
      } catch (err) {
        setStatus(t('collection.ugcFailed', { error: err.message || String(err) }), 'error');
        subBtn.disabled = false;
        subBtn.textContent = t('collection.subscribeOne');
      }
    });
    subBtn.classList.add('btn-primary');
    subBtn.title = t('collection.ugcHint');
    return subBtn;
  };

  const patcherPath = externalTools?.kenshiPatcherPath;
  const fixerPath = externalTools?.kenshiFixerPath;
  const dotnetReady = externalTools?.dotnet9DesktopInstalled !== false;

  if ((patcherPath || fixerPath) && externalTools && !dotnetReady) {
    const elapsedSuffix = installingDotnet9 && dotnetInstallProgress
      ? ` (${dotnetInstallProgress.elapsedSec || 0}s)`
      : '';
    const detailText = installingDotnet9 && dotnetInstallProgress?.message
      ? `${t('patcher.installingDotnet')}${elapsedSuffix} · ${dotnetInstallProgress.message}`
      : t('patcher.dotnetMissingDetail');
    const dotnetRow = healthActionRow({
      label: `.NET 9.0 Desktop Runtime · ${t('patcher.dotnetMissing')}`,
      detail: detailText,
    });
    const dotnetActions = dotnetRow.querySelector('.health-inline-actions');
    const installBtn = healthButton(
      installingDotnet9 ? `${t('patcher.installingDotnet')}${elapsedSuffix}` : t('patcher.installDotnet'),
      () => installDotnet9Runtime(),
    );
    installBtn.classList.add('btn-primary');
    installBtn.disabled = installingDotnet9;
    dotnetActions.appendChild(installBtn);
    section.appendChild(dotnetRow);
  }

  const patcherRow = healthActionRow({
    label: patcherPath
      ? `KenshiPatcher · ${t('patcher.detected')}`
      : `KenshiPatcher · ${t('patcher.notDetected')}`,
    detail: patcherPath
      ? (patchMods.length === 0
        ? t('patcher.noPatchModsHint')
        : t('patcher.summary', { active: activePatchMods.length, total: patchMods.length, path: patcherPath }))
      : t('patcher.installHint'),
  });
  const patcherActions = patcherRow.querySelector('.health-inline-actions');
  if (patcherPath) {
    const runBtn = healthButton(
      runningPatcher ? t('patcher.running') : t('patcher.updateAll'),
      () => invokeKenshiPatcher('updateall', []),
    );
    if (patchMods.length > 0) runBtn.classList.add('btn-primary');
    runBtn.disabled = runningPatcher || !dotnetReady || patchMods.length === 0;
    if (patchMods.length === 0) runBtn.title = t('patcher.noPatchModsHint');
    patcherActions.appendChild(runBtn);
  } else {
    const subBtn = makeSubscribeButton('3585091348', 'kenshiPatcherPath');
    if (subBtn) patcherActions.appendChild(subBtn);
    patcherActions.appendChild(healthButton(
      t('patcher.openWorkshop'),
      () => window.api.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3585091348').catch(() => {}),
    ));
  }
  section.appendChild(patcherRow);

  if (runningPatcher) {
    const barWrap = document.createElement('div');
    barWrap.className = 'patcher-progress-wrap';
    const bar = document.createElement('div');
    bar.className = 'patcher-progress-bar';
    barWrap.appendChild(bar);
    section.appendChild(barWrap);
  } else if (patcherLastOutput) {
    const statusCard = document.createElement('div');
    statusCard.className = `patcher-result-card${patcherLastOutput.ok ? '' : ' is-error'}`;
    const summaryEl = document.createElement('div');
    summaryEl.className = 'patcher-result-summary';
    summaryEl.textContent = patcherLastOutput.summary || '';
    statusCard.appendChild(summaryEl);
    if (patcherLastOutput.raw) {
      const details = document.createElement('details');
      details.className = 'patcher-log-details';
      const sum = document.createElement('summary');
      sum.textContent = t('patcher.viewRawLog');
      const pre = document.createElement('pre');
      pre.className = `patcher-log-output${patcherLastOutput.ok ? '' : ' is-error'}`;
      pre.textContent = patcherLastOutput.raw.slice(0, 2000);
      details.append(sum, pre);
      statusCard.appendChild(details);
    }
    section.appendChild(statusCard);
  }

  const fixerRow = healthActionRow({
    label: fixerPath
      ? `KenshiFixer · ${t('patcher.detected')}`
      : fixerMod
        ? `KenshiFixer · ${t('patcher.fixerModFound')}`
        : `KenshiFixer · ${t('patcher.notDetected')}`,
    detail: fixerMod
      ? t('patcher.fixerAnchorHint', { name: fixerMod.filename })
      : t('patcher.fixerOptionalHint'),
  });
  const fixerActions = fixerRow.querySelector('.health-inline-actions');
  if (fixerPath) {
    const launchBtn = healthButton(t('patcher.launchFixer'), () => launchKenshiFixerTool());
    launchBtn.disabled = !dotnetReady;
    launchBtn.title = fixerPath;
    fixerActions.appendChild(launchBtn);
  }
  if (fixerMod) {
    fixerActions.appendChild(healthButton(t('deps.locate'), () => {
      closeExtensionsModal();
      locateFromHealth(fixerMod.filename);
    }));
  }
  if (!fixerPath) {
    const subFixerBtn = makeSubscribeButton('3618459884', 'kenshiFixerPath');
    if (subFixerBtn) {
      subFixerBtn.classList.remove('btn-primary');
      fixerActions.appendChild(subFixerBtn);
    }
    fixerActions.appendChild(healthButton(
      t('patcher.openWorkshop'),
      () => window.api.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3618459884').catch(() => {}),
    ));
  }
  section.appendChild(fixerRow);

  container.appendChild(section);
}

function renderExtensionsModal() {
  if (!extensionsBody) return;
  extensionsBody.innerHTML = '';
  appendTranslateSection(extensionsBody);
  appendPatcherInteropSection(extensionsBody);
}

function openExtensionsModal() {
  renderExtensionsModal();
  refreshTranslateProviders();
  refreshExternalTools().catch(() => {});
  extensionsModal?.classList.remove('hidden');
  document.getElementById('extensions-close-btn')?.focus();
}

function closeExtensionsModal() {
  extensionsModal?.classList.add('hidden');
}

function appendUpdateSection(health, container = healthBody) {
  if (!container) return;
  const updates = health.updates || [];
  const section = document.createElement('div');
  section.className = 'health-section';
  const heading = document.createElement('div');
  heading.className = 'health-section-title';
  heading.textContent = `${t('health.updates')} (${updates.length})`;
  section.appendChild(heading);

  if (updates.length === 0) {
    const row = document.createElement('div');
    row.className = 'health-row';
    const main = document.createElement('div');
    main.className = 'health-row-main';
    const label = document.createElement('div');
    label.className = 'health-row-label';
    label.textContent = checkingWorkshopUpdates ? t('health.checking') : t('health.updatesNone');
    main.appendChild(label);
    row.appendChild(main);
    const button = healthButton(
      checkingWorkshopUpdates ? t('health.checking') : t('health.checkUpdates'),
      () => checkWorkshopUpdates(),
    );
    button.disabled = checkingWorkshopUpdates;
    row.appendChild(button);
    section.appendChild(row);
    container.appendChild(section);
    return;
  }

  for (const update of updates.slice(0, 10)) {
    section.appendChild(healthRow({
      label: update.title || update.id,
      detail: t('health.updateTime', { time: new Date(update.timeUpdated * 1000).toLocaleString() }),
      actionLabel: t('health.ackUpdate'),
      onAction: () => acknowledgeWorkshopUpdates([update.id]),
    }));
  }
  const actions = document.createElement('div');
  actions.className = 'health-row health-row-actions';
  actions.appendChild(healthButton(t('health.checkUpdates'), () => checkWorkshopUpdates()));
  actions.appendChild(healthButton(t('health.ackAll'), () => {
    acknowledgeWorkshopUpdates(updates.map((update) => update.id));
  }));
  section.appendChild(actions);
  container.appendChild(section);
}

function healthActionRow({ label, detail, onLocate }) {
  const row = healthRow({ label, detail, onLocate });
  const actions = document.createElement('div');
  actions.className = 'health-inline-actions';
  row.appendChild(actions);
  return row;
}

function autoFixHealth() {
  const before = dependencyReport();
  let enabled = 0;
  if (before.inactive.length > 0) {
    enabled = enableAllDependencies().enabled;
  }
  repairLoadOrder();
  const after = dependencyReport();
  const remaining = after.missing.length + after.inactive.length + after.orderIssues.length;
  updateHealthBadge();
  renderHealthModal();
  renderColumns();
  if (remaining === 0) {
    setStatus(t('status.healthAutoFixed', { enabled }), 'success');
  } else {
    setStatus(t('status.healthAutoFixedPartial', { enabled, remaining }), 'error');
  }
}

let healthActiveTab = 'overview';
let healthParallelTasks = [];
let healthFixAllRunning = false;
let healthIncludeTranslate = true;

function updateParallelTask(id, patch) {
  const idx = healthParallelTasks.findIndex((item) => item.id === id);
  if (idx === -1) return;
  healthParallelTasks[idx] = { ...healthParallelTasks[idx], ...patch };
  if (healthModal && !healthModal.classList.contains('hidden')) {
    renderHealthModal();
  }
}

function syncTranslateTaskFromJob() {
  const idx = healthParallelTasks.findIndex((item) => item.id === 'translate');
  if (idx === -1 || !translateJob) return;
  const pct = translateJob.total > 0
    ? Math.min(100, Math.round((translateJob.done / translateJob.total) * 100))
    : null;
  if (translateJob.state === 'succeeded') {
    healthParallelTasks[idx] = {
      ...healthParallelTasks[idx],
      status: 'done',
      pct: 100,
      detail: translateJob.message || t('health.translateDone'),
    };
  } else if (translateJob.state === 'failed') {
    healthParallelTasks[idx] = {
      ...healthParallelTasks[idx],
      status: 'error',
      pct: 100,
      detail: translateJob.error || translateJob.message || t('health.translateFailed'),
    };
  } else if (translateJob.state === 'cancelled') {
    healthParallelTasks[idx] = {
      ...healthParallelTasks[idx],
      status: 'done',
      pct: 100,
      detail: translateJob.message || t('health.translateCancelled'),
    };
  } else {
    healthParallelTasks[idx] = {
      ...healthParallelTasks[idx],
      status: 'running',
      pct,
      detail: pct != null
        ? `${pct}% (${translateJob.done}/${translateJob.total})`
        : (translateJob.message || t('health.translateStarting')),
    };
  }
}

async function runHealthFixAllParallel() {
  if (healthFixAllRunning) return;
  const health = computeHealth();
  const autoDepsCount = health.dependency.inactive.length + health.dependency.orderIssues.length;
  const hasJunctions = health.reKenshiJunctions.length > 0;
  const hasDangling = Boolean(autofixReport?.totalDanglingRefs > 0 && window.api?.generateAutofixPatch);
  const hasFixerOrder = Boolean(health.patcher?.fixerNeedsFix && health.patcher?.fixerMod);
  const needPatchSet = new Map();
  if (health.patcher) {
    for (const m of [...(health.patcher.unpatchedMods || []), ...(health.patcher.updatedPatchMods || [])]) {
      needPatchSet.set(m.filename, m);
    }
  }
  const canRunPatcher = needPatchSet.size > 0
    && Boolean(externalTools?.kenshiPatcherPath)
    && externalTools?.dotnet9DesktopInstalled !== false;
  const provider = translateProviders[0];
  const canTranslate = Boolean(
    healthIncludeTranslate
    && provider
    && !translateBusy
    && !(translatePreview && translatePreview.runningGame),
  );

  const tasks = [];
  const runners = [];

  if (hasDangling || hasFixerOrder) {
    tasks.push({
      id: 'autofix',
      label: t('health.taskAutofix'),
      status: 'running',
      pct: null,
      detail: t('health.taskRunning'),
    });
    runners.push(async () => {
      try {
        if (hasDangling) {
          await runAutofixGenerate();
        } else if (hasFixerOrder) {
          await placeFixerPatchAtAnchor(health.patcher.fixerMod.filename);
        }
        updateParallelTask('autofix', { status: 'done', pct: 100, detail: t('health.taskDone') });
      } catch (err) {
        updateParallelTask('autofix', {
          status: 'error',
          pct: 100,
          detail: err?.message || String(err),
        });
      }
    });
  }

  if (autoDepsCount > 0 || hasJunctions) {
    tasks.push({
      id: 'deps',
      label: t('health.taskDeps'),
      status: 'running',
      pct: null,
      detail: t('health.taskRunning'),
    });
    runners.push(async () => {
      try {
        if (hasJunctions) {
          await removeConflictingReKenshiJunctions(health.reKenshiJunctions);
        }
        if (autoDepsCount > 0) {
          autoFixHealth();
        }
        updateParallelTask('deps', { status: 'done', pct: 100, detail: t('health.taskDone') });
      } catch (err) {
        updateParallelTask('deps', {
          status: 'error',
          pct: 100,
          detail: err?.message || String(err),
        });
      }
    });
  }

  if (canRunPatcher) {
    tasks.push({
      id: 'patcher',
      label: t('health.taskPatcher'),
      status: 'running',
      pct: null,
      detail: t('health.taskRunning'),
    });
    runners.push(async () => {
      try {
        await invokeKenshiPatcher('updateall', []);
        updateParallelTask('patcher', { status: 'done', pct: 100, detail: t('health.taskDone') });
      } catch (err) {
        updateParallelTask('patcher', {
          status: 'error',
          pct: 100,
          detail: err?.message || String(err),
        });
      }
    });
  }

  if (canTranslate) {
    const langCode = currentTranslateTargetLang();
    tasks.push({
      id: 'translate',
      label: `${t('health.taskTranslate')} (${langCode})`,
      status: 'running',
      pct: null,
      detail: t('health.translateStarting'),
    });
    runners.push(async () => {
      try {
        await runTranslateSync(provider);
      } catch (err) {
        updateParallelTask('translate', {
          status: 'error',
          pct: 100,
          detail: err?.message || String(err),
        });
      }
    });
  }

  if (tasks.length === 0) return;

  healthFixAllRunning = true;
  healthParallelTasks = tasks;
  renderHealthModal();

  try {
    await Promise.allSettled(runners.map((run) => run()));
  } finally {
    healthFixAllRunning = false;
    updateHealthBadge();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  }
}

function renderHealthDepsContent(container, health) {
  const pendingDuplicates = health.duplicates.filter((group) => !group.acknowledged);
  const autoCount = health.dependency.inactive.length + health.dependency.orderIssues.length;

  const summary = document.createElement('div');
  summary.className = 'health-summary';
  container.appendChild(summary);

  if (health.reKenshiJunctions.length > 0) {
    const row = healthActionRow({
      label: t('health.reKenshiJunctions'),
      detail: t('health.reKenshiJunctionsHint'),
    });
    const actions = row.querySelector('.health-inline-actions');
    const fixBtn = healthButton(
      t('health.fixReKenshiJunctions', { count: health.reKenshiJunctions.length }),
      async () => {
        fixBtn.disabled = true;
        await removeConflictingReKenshiJunctions(health.reKenshiJunctions);
      },
    );
    actions.appendChild(fixBtn);
    summary.appendChild(row);
  }

  for (const group of pendingDuplicates) {
    for (const copy of group.shadowed) {
      const row = healthActionRow({
        label: t('health.duplicateDecision', { name: group.filename }),
        detail: t('health.duplicateDecisionDetail', { other: copy.filePath }),
      });
      const actions = row.querySelector('.health-inline-actions');
      actions.appendChild(healthButton(t('health.switchTo'), async () => {
        await useDuplicateCopy(copy);
        updateHealthBadge();
        renderHealthModal();
      }));
      actions.appendChild(healthButton(t('health.keepCurrent'), async () => {
        duplicateAcknowledged[group.key] = group.primary ? group.primary.filePath : '';
        await persistConfig();
        updateHealthBadge();
        renderHealthModal();
      }));
      summary.appendChild(row);
    }
  }

  if (health.dependency.missing.length > 1 && window.api?.findMissingDependencies) {
    const batchRow = document.createElement('div');
    batchRow.className = 'health-row health-row-actions';
    const batchBtn = healthButton(
      findingMissingDeps ? t('health.findingMissingDeps') : t('health.findMissingDeps'),
      () => findMissingDependenciesFor(health.dependency.missing),
    );
    batchBtn.disabled = findingMissingDeps;
    batchRow.appendChild(batchBtn);
    summary.appendChild(batchRow);
  }

  for (const entry of health.dependency.missing) {
    const row = healthActionRow({
      label: t('health.missingDecision', { mod: entry.mod.displayName, dep: entry.dep }),
      detail: t('deps.status.missing'),
      onLocate: () => locateFromHealth(entry.mod.filename),
    });
    const inlineActions = row.querySelector('.health-inline-actions');
    if (window.api?.findMissingDependencies) {
      const findBtn = healthButton(
        findingMissingDeps ? t('health.findingMissingDeps') : t('health.findDep'),
        () => findMissingDependenciesFor([entry]),
      );
      findBtn.disabled = findingMissingDeps;
      inlineActions.appendChild(findBtn);
    }
    inlineActions.appendChild(healthButton(
      t('health.searchWorkshop'),
      () => {
        const url = `https://steamcommunity.com/workshop/browse/?appid=233860&searchtext=${encodeURIComponent(entry.dep)}`;
        window.api.openExternal(url).catch(() => {});
      },
    ));
    summary.appendChild(row);
    const candidatesEl = buildMissingDepCandidatesEl(entry.dep);
    if (candidatesEl) summary.appendChild(candidatesEl);
  }

  for (const update of health.updates.slice(0, 5)) {
    const row = healthActionRow({
      label: t('health.updateDecision', { name: update.title || update.id }),
      detail: t('health.updateTime', { time: new Date(update.timeUpdated * 1000).toLocaleString() }),
    });
    const actions = row.querySelector('.health-inline-actions');
    actions.appendChild(healthButton(t('health.openWorkshop'), () => {
      window.api.openExternal(`https://steamcommunity.com/sharedfiles/filedetails/?id=${update.id}`).catch(() => {});
    }));
    actions.appendChild(healthButton(t('health.ackUpdate'), () => acknowledgeWorkshopUpdates([update.id])));
    summary.appendChild(row);
  }

  for (const mod of health.parseErrors) {
    const row = healthActionRow({
      label: t('health.parseDecision', { name: mod.filename }),
      detail: mod.filePath,
      onLocate: () => locateFromHealth(mod.filename),
    });
    row.querySelector('.health-inline-actions').appendChild(healthButton(
      t('health.openFolder'),
      () => window.api.showInFolder(mod.filePath).catch(() => {}),
    ));
    summary.appendChild(row);
  }

  if (autoCount > 0) {
    const row = healthActionRow({
      label: t('health.autoFixDecision', {
        deps: health.dependency.inactive.length,
        order: health.dependency.orderIssues.length,
      }),
      detail: t('health.autoFixDetail'),
    });
    const btn = healthButton(t('health.autoFix'), () => autoFixHealth());
    btn.classList.add('btn-primary');
    row.querySelector('.health-inline-actions').appendChild(btn);
    summary.appendChild(row);
  }

  const patcherHealth = health.patcher;
  if (patcherHealth) {
    const needPatchSet = new Map();
    for (const m of [...patcherHealth.unpatchedMods, ...patcherHealth.updatedPatchMods]) {
      needPatchSet.set(m.filename, m);
    }
    const needPatchList = [...needPatchSet.values()];
    if (needPatchList.length > 0) {
      const preview = needPatchList.slice(0, 3).map((m) => m.displayName || m.filename).join(', ');
      const suffix = needPatchList.length > 3 ? ` +${needPatchList.length - 3}` : '';
      const row = healthActionRow({
        label: t('patcher.healthUnpatched', { count: needPatchList.length }),
        detail: t('patcher.healthUnpatchedDetail', { mods: `${preview}${suffix}` }),
      });
      const actions = row.querySelector('.health-inline-actions');
      const patcherPath = externalTools?.kenshiPatcherPath;
      const dotnetReady = externalTools?.dotnet9DesktopInstalled !== false;
      if (!patcherPath) {
        if (typeof window.api?.subscribeWorkshopItems === 'function' && config?.gamePath) {
          const subBtn = healthButton(t('collection.subscribeOne'), async () => {
            subBtn.disabled = true;
            subBtn.textContent = t('collection.subscribing');
            try {
              const res = await window.api.subscribeWorkshopItems(config.gamePath, ['3585091348']);
              if (res && res.ok) {
                subBtn.textContent = t('patcher.waitingSteamDownload');
                setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
                let attempts = 0;
                const poll = async () => {
                  attempts += 1;
                  const tools = await refreshExternalTools();
                  if (tools?.kenshiPatcherPath || attempts >= 15) return;
                  setTimeout(poll, 2000);
                };
                setTimeout(poll, 2000);
              } else {
                setStatus(t('collection.ugcFailed', { error: formatUgcError(res) }), 'error');
                subBtn.disabled = false;
                subBtn.textContent = t('collection.subscribeOne');
              }
            } catch (err) {
              setStatus(t('collection.ugcFailed', { error: err.message || String(err) }), 'error');
              subBtn.disabled = false;
              subBtn.textContent = t('collection.subscribeOne');
            }
          });
          subBtn.classList.add('btn-primary');
          actions.appendChild(subBtn);
        } else {
          actions.appendChild(healthButton(t('patcher.openWorkshop'), () => {
            window.api.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3585091348').catch(() => {});
          }));
        }
      } else if (!dotnetReady) {
        const dnBtn = healthButton(
          installingDotnet9 ? t('patcher.installingDotnet') : t('patcher.installDotnet'),
          () => installDotnet9Runtime(),
        );
        dnBtn.classList.add('btn-primary');
        dnBtn.disabled = installingDotnet9;
        actions.appendChild(dnBtn);
      } else {
        const runBtn = healthButton(
          runningPatcher ? t('patcher.running') : t('patcher.updateAll'),
          () => invokeKenshiPatcher('updateall', []),
        );
        runBtn.classList.add('btn-primary');
        runBtn.disabled = runningPatcher;
        actions.appendChild(runBtn);
      }
      summary.appendChild(row);
    }

    if (patcherHealth.fixerNeedsFix && patcherHealth.fixerMod) {
      const fixerMod = patcherHealth.fixerMod;
      const row = healthActionRow({
        label: t('patcher.healthFixerOrder', { name: fixerMod.filename }),
        detail: t('patcher.healthFixerOrderDetail'),
        onLocate: () => locateFromHealth(fixerMod.filename),
      });
      const actions = row.querySelector('.health-inline-actions');
      const fixBtn = healthButton(t('patcher.healthFixerFixBtn'), async () => {
        fixBtn.disabled = true;
        await placeFixerPatchAtAnchor(fixerMod.filename);
      });
      fixBtn.classList.add('btn-primary');
      actions.appendChild(fixBtn);
      summary.appendChild(row);
    }
  }

  if (summary.childElementCount === 0) {
    summary.appendChild(healthRow({
      label: t('health.allGoodShort'),
      detail: t('health.depsCleanDetail'),
    }));
  }

  const toggle = document.createElement('button');
  toggle.className = 'btn btn-small health-more-toggle';
  toggle.textContent = t('health.moreInfo');
  container.appendChild(toggle);

  const details = document.createElement('div');
  details.className = 'health-details hidden';
  container.appendChild(details);

  const shadowedCopies = [];
  for (const group of health.duplicates) {
    for (const copy of group.shadowed) shadowedCopies.push({ group, copy });
  }
  healthSection(t('health.duplicates'), shadowedCopies, ({ group, copy }) => {
    const row = document.createElement('div');
    row.className = 'health-row';
    const main = document.createElement('div');
    main.className = 'health-row-main';
    const label = document.createElement('div');
    label.className = 'health-row-label';
    label.textContent = group.filename + (group.acknowledged ? ` · ${t('health.acknowledged')}` : '');
    const current = document.createElement('div');
    current.className = 'health-row-sub';
    current.textContent = t('health.currentCopy', {
      path: group.primary ? group.primary.filePath : '',
    });
    const shadowed = document.createElement('div');
    shadowed.className = 'health-row-sub';
    shadowed.textContent = t('health.shadowedCopy', { path: copy.filePath });
    main.append(label, current, shadowed);
    row.appendChild(main);

    const button = document.createElement('button');
    button.className = 'btn btn-small health-action';
    button.textContent = t('health.switchTo');
    button.addEventListener('click', async (e) => {
      e.stopPropagation();
      button.disabled = true;
      await useDuplicateCopy(copy);
      updateHealthBadge();
      renderHealthModal();
    });
    row.appendChild(button);
    return row;
  }, undefined, details);

  appendDependencySection(health, details);
  appendUpdateSection(health, details);

  healthSection(t('health.reKenshiJunctions'), health.reKenshiJunctions, (mod) => healthRow({
    label: mod.displayName,
    detail: mod.filePath,
    onLocate: () => locateFromHealth(mod.filename),
  }), undefined, details);

  if (linkedMods.size > 0) {
    const unlinkedShown = health.unlinked.slice(0, 20);
    healthSection(t('health.unlinked'), unlinkedShown, (mod) => healthRow({
      label: mod.displayName,
      detail: mod.filePath,
      onLocate: () => locateFromHealth(mod.filename),
    }), health.unlinked.length, details);
    if (health.unlinked.length > 0) {
      const lastSection = details.lastElementChild;
      if (lastSection) {
        const hint = document.createElement('div');
        hint.className = 'health-row health-row-more';
        hint.textContent = t('health.unlinkedHint');
        lastSection.insertBefore(hint, lastSection.children[1] || null);
      }
      if (health.unlinked.length > unlinkedShown.length && lastSection) {
        const more = document.createElement('div');
        more.className = 'health-row health-row-more';
        more.textContent = t('health.more', { count: health.unlinked.length - unlinkedShown.length });
        lastSection.appendChild(more);
      }
      const row = document.createElement('div');
      row.className = 'health-row';
      const button = document.createElement('button');
      button.className = 'btn btn-small health-action';
      button.textContent = t('health.linkAll');
      button.addEventListener('click', async () => {
        button.disabled = true;
        await linkAllSteamMods();
        updateHealthBadge();
        renderHealthModal();
      });
      row.appendChild(button);
      if (lastSection && lastSection.classList.contains('health-section')) {
        lastSection.appendChild(row);
      }
    }
  }

  healthSection(t('health.parseErrors'), health.parseErrors, (mod) => healthRow({
    label: mod.filename,
    detail: mod.filePath,
    onLocate: () => locateFromHealth(mod.filename),
  }), undefined, details);

  toggle.addEventListener('click', () => {
    details.classList.toggle('hidden');
    toggle.textContent = details.classList.contains('hidden')
      ? t('health.moreInfo')
      : t('health.lessInfo');
  });
  if (details.childElementCount === 0) {
    toggle.remove();
    details.remove();
  }
}

function renderHealthModal() {
  if (!healthBody) return;
  const prevScrollTop = healthBody.querySelector('.hc-content')?.scrollTop || 0;
  syncTranslateTaskFromJob();
  healthBody.innerHTML = '';

  const health = computeHealth();
  const pendingDuplicates = health.duplicates.filter((group) => !group.acknowledged);
  const duplicateCopies = pendingDuplicates.reduce((sum, group) => sum + group.shadowed.length, 0);
  const dependencyIssues = health.dependency.missing.length
    + health.dependency.inactive.length
    + health.dependency.orderIssues.length;
  const autoDepsCount = health.dependency.inactive.length + health.dependency.orderIssues.length;
  const depsTotalCount = duplicateCopies + dependencyIssues
    + (health.reKenshiJunctions.length > 0 ? 1 : 0)
    + (health.updates.length > 0 ? 1 : 0)
    + health.parseErrors.length
    + (health.patcher?.issueCount || 0);

  const danglingCount = autofixReport?.totalDanglingRefs || 0;
  const activeCrashFindings = getActiveCrashFindings(crashReport);
  const crashCount = activeCrashFindings.length;
  const crashDismissed = isCrashReportDismissed(crashReport);
  const totalIssues = depsTotalCount + (danglingCount > 0 ? 1 : 0) + crashCount;

  const autoFixableItems = (danglingCount > 0 || (health.patcher?.fixerNeedsFix && health.patcher?.fixerMod) ? 1 : 0)
    + (autoDepsCount > 0 || health.reKenshiJunctions.length > 0 ? 1 : 0)
    + (health.patcher && ((health.patcher.unpatchedMods?.length || 0) + (health.patcher.updatedPatchMods?.length || 0) > 0) && externalTools?.kenshiPatcherPath && externalTools?.dotnet9DesktopInstalled !== false ? 1 : 0);

  const provider = translateProviders[0];
  const targetLang = currentTranslateTargetLang();
  const translateRunning = Boolean(translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state));
  const translatePct = translateRunning && translateJob.total > 0
    ? Math.min(100, Math.round((translateJob.done / translateJob.total) * 100))
    : null;

  const shell = document.createElement('div');
  shell.className = 'hc-shell';

  // Left sidebar
  const sidebar = document.createElement('div');
  sidebar.className = 'hc-sidebar';

  const navItems = [
    {
      id: 'overview',
      label: t('health.tabOverview'),
      badge: totalIssues > 0 ? String(totalIssues) : 'OK',
      tone: crashCount > 0 ? 'danger' : totalIssues > 0 ? 'warning' : 'success',
    },
    {
      id: 'autofix',
      label: t('health.tabIntegrity'),
      badge: scanningAutofix ? '…' : danglingCount > 0 ? String(danglingCount) : '0',
      tone: danglingCount > 0 ? 'warning' : 'success',
    },
    {
      id: 'crashes',
      label: t('health.tabCrashes'),
      badge: scanningCrashes ? '…' : String(crashCount),
      tone: crashCount > 0 ? 'danger' : 'success',
    },
    {
      id: 'deps',
      label: t('health.tabDeps'),
      badge: String(depsTotalCount),
      tone: depsTotalCount > 0 ? 'warning' : 'success',
    },
    {
      id: 'translate',
      label: t('health.tabTranslate'),
      badge: translateRunning
        ? (translatePct != null ? `${translatePct}%` : '…')
        : targetLang.toUpperCase(),
      tone: translateRunning ? 'warning' : 'neutral',
    },
    {
      id: 'conflicts',
      label: t('health.tabConflicts'),
      badge: scanInProgress ? '…' : health.conflicts ? String(health.conflicts.total) : t('health.unscannedShort'),
      tone: scanInProgress ? 'neutral' : health.conflicts ? (health.conflicts.total > 0 ? 'warning' : 'success') : 'neutral',
    },
  ];

  for (const item of navItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hc-nav-item${healthActiveTab === item.id ? ' active' : ''}`;
    btn.dataset.tab = item.id;
    const lbl = document.createElement('span');
    lbl.className = 'hc-nav-label';
    lbl.textContent = item.label;
    const pill = document.createElement('span');
    pill.className = `hc-pill ${item.tone}`;
    pill.textContent = item.badge;
    btn.append(lbl, pill);
    btn.addEventListener('click', () => {
      healthActiveTab = item.id;
      renderHealthModal();
    });
    sidebar.appendChild(btn);
  }

  const divider = document.createElement('div');
  divider.className = 'hc-sidebar-divider';
  sidebar.appendChild(divider);

  const activeCount = mods.filter((m) => m.active && !m.shadowed).length;
  const autofixPatchMod = mods.find((m) => m.filename.toLowerCase() === 'beep_autofix_patch.mod' && !m.shadowed);
  const stats = document.createElement('div');
  stats.className = 'hc-sidebar-stats';
  const statLines = [
    `${t('health.statActiveMods')}: ${activeCount}`,
    `${t('health.statAutofix')}: ${autofixPatchMod?.active ? t('health.statusEnabled') : t('health.statusNotCreated')}`,
    `${t('health.statTranslateLang')}: ${targetLang}`,
  ];
  for (const line of statLines) {
    const div = document.createElement('div');
    div.textContent = line;
    stats.appendChild(div);
  }
  sidebar.appendChild(stats);
  shell.appendChild(sidebar);

  // Right content pane
  const content = document.createElement('div');
  content.className = 'hc-content';

  if (healthActiveTab === 'overview') {
    // 1. Hero card + One-Click Fix All
    const hero = document.createElement('div');
    hero.className = `hc-overview-hero${totalIssues === 0 ? ' is-clean' : ''}`;

    const heroLeft = document.createElement('div');
    heroLeft.className = 'hc-hero-left';
    const score = document.createElement('div');
    score.className = `hc-hero-score ${crashCount > 0 ? 'danger' : totalIssues > 0 ? 'warning' : 'success'}`;
    score.textContent = totalIssues > 0 ? String(totalIssues) : '✓';
    const heroText = document.createElement('div');
    const heroTitle = document.createElement('div');
    heroTitle.className = 'hc-hero-title';
    heroTitle.textContent = totalIssues > 0
      ? t('health.needsAttention', { count: totalIssues })
      : t('health.allGoodShort');
    const heroDesc = document.createElement('div');
    heroDesc.className = 'hc-hero-desc';
    const descParts = [];
    if (autoFixableItems > 0) descParts.push(t('health.overviewAutoHint', { count: autoFixableItems }));
    if (crashCount > 0) descParts.push(t('health.overviewManualHint', { count: crashCount }));
    if (descParts.length === 0) descParts.push(t('health.overviewCleanHint'));
    heroDesc.textContent = descParts.join(' · ');
    heroText.append(heroTitle, heroDesc);
    heroLeft.append(score, heroText);

    const heroCta = document.createElement('div');
    heroCta.className = 'hc-hero-cta';
    const canFixAnything = autoFixableItems > 0 || (healthIncludeTranslate && Boolean(provider) && !translateRunning);
    const fixAllBtn = healthButton(
      (healthFixAllRunning || translateRunning) ? t('health.fixingAll') : t('health.fixAllBtn'),
      () => runHealthFixAllParallel(),
    );
    fixAllBtn.classList.add('btn-primary');
    fixAllBtn.disabled = healthFixAllRunning || translateRunning || !canFixAnything;
    heroCta.appendChild(fixAllBtn);

    if (provider) {
      const optLabel = document.createElement('label');
      optLabel.className = 'hc-hero-opt';
      const optCheck = document.createElement('input');
      optCheck.type = 'checkbox';
      optCheck.checked = healthIncludeTranslate;
      optCheck.disabled = healthFixAllRunning || translateRunning;
      optCheck.addEventListener('change', () => {
        healthIncludeTranslate = optCheck.checked;
        renderHealthModal();
      });
      const optText = document.createElement('span');
      optText.textContent = t('health.includeTranslateOpt', { lang: targetLang });
      optLabel.append(optCheck, optText);
      heroCta.appendChild(optLabel);
    }

    hero.append(heroLeft, heroCta);
    content.appendChild(hero);

    // 2. Parallel Live Task Panel (shown when Fix All ran or translation is running)
    const displayTasks = [...healthParallelTasks];
    if (translateRunning && !displayTasks.some((item) => item.id === 'translate')) {
      displayTasks.push({
        id: 'translate',
        label: `${t('health.taskTranslate')} (${targetLang})`,
        status: 'running',
        pct: translatePct,
        detail: translatePct != null
          ? `${translatePct}% (${translateJob.done}/${translateJob.total})`
          : (translateJob.message || t('health.translateStarting')),
      });
    }
    if (displayTasks.length > 0) {
      const panel = document.createElement('div');
      panel.className = 'hc-parallel-panel';
      const anyRunning = displayTasks.some((item) => item.status === 'running');
      const pHead = document.createElement('div');
      pHead.className = 'hc-parallel-head';
      const pTitle = document.createElement('span');
      pTitle.textContent = anyRunning ? t('health.parallelRunningTitle') : t('health.parallelDoneTitle');
      const pCount = document.createElement('span');
      const doneCount = displayTasks.filter((item) => item.status === 'done').length;
      pCount.textContent = `${doneCount}/${displayTasks.length}`;
      pHead.append(pTitle, pCount);
      panel.appendChild(pHead);

      for (const task of displayTasks) {
        const item = document.createElement('div');
        item.className = 'hc-parallel-task';
        const row = document.createElement('div');
        row.className = `hc-parallel-row${task.status === 'done' ? ' done' : task.status === 'error' ? ' error' : ''}`;
        const nameEl = document.createElement('span');
        nameEl.textContent = task.label;
        const detEl = document.createElement('span');
        detEl.textContent = task.detail || '';
        row.append(nameEl, detEl);

        const track = document.createElement('div');
        track.className = 'hc-parallel-bar-track';
        const fill = document.createElement('div');
        fill.className = `hc-parallel-bar-fill${
          task.status === 'done'
            ? ' done'
            : task.status === 'error'
              ? ' error'
              : task.pct == null
                ? ' indeterminate'
                : ''
        }`;
        if (task.pct != null) fill.style.width = `${task.pct}%`;
        track.appendChild(fill);

        item.append(row, track);
        panel.appendChild(item);
      }
      content.appendChild(panel);
    }

    // 3. Compact 5-row Summary List (click to drill into detail tab)
    const list = document.createElement('div');
    list.className = 'hc-summary-list';

    const summaryRows = [
      {
        tab: 'autofix',
        dot: danglingCount > 0 ? 'warn' : 'ok',
        icon: danglingCount > 0 ? '!' : '✓',
        name: t('health.tabIntegrity'),
        sub: scanningAutofix
          ? t('autofix.scanning')
          : danglingCount > 0
            ? t('autofix.foundSummary', { refs: danglingCount, mods: (autofixReport?.affectedMods || []).length, records: autofixReport?.affectedRecords || 0 })
            : t('autofix.cleanNoIssues'),
        badge: danglingCount > 0 ? t('health.badgeAutoFixable') : 'OK',
        badgeTone: danglingCount > 0 ? 'warning' : 'success',
      },
      {
        tab: 'crashes',
        dot: crashCount > 0 ? 'err' : 'ok',
        icon: crashCount > 0 ? '✕' : '✓',
        name: t('health.tabCrashes'),
        sub: scanningCrashes
          ? t('crashDoctor.scanning')
          : crashCount > 0
            ? activeCrashFindings.map((f) => f.title).slice(0, 2).join(' · ')
            : crashDismissed
              ? t('crashDoctor.dismissedSummary')
              : t('crashDoctor.none'),
        badge: crashCount > 0 ? String(crashCount) : 'OK',
        badgeTone: crashCount > 0 ? 'danger' : 'success',
      },
      {
        tab: 'deps',
        dot: depsTotalCount > 0 ? 'warn' : 'ok',
        icon: depsTotalCount > 0 ? '!' : '✓',
        name: t('health.tabDeps'),
        sub: depsTotalCount > 0
          ? t('health.needsAttention', { count: depsTotalCount })
          : t('health.depsCleanDetail'),
        badge: depsTotalCount > 0 ? String(depsTotalCount) : 'OK',
        badgeTone: depsTotalCount > 0 ? 'warning' : 'success',
      },
      {
        tab: 'translate',
        dot: translateRunning ? 'warn' : provider ? 'ok' : 'idle',
        icon: translateRunning ? '…' : provider ? '译' : '—',
        name: t('health.tabTranslate'),
        sub: provider
          ? (translateRunning
            ? (translateJob?.message || t('health.translateStarting'))
            : t('health.translateOverviewSub', { provider: provider.name, lang: targetLang }))
          : t('health.translateNotInstalledSub'),
        badge: translateRunning
          ? (translatePct != null ? `${translatePct}%` : '…')
          : targetLang.toUpperCase(),
        badgeTone: translateRunning ? 'warning' : 'neutral',
      },
      {
        tab: 'conflicts',
        dot: scanInProgress ? 'idle' : health.conflicts ? (health.conflicts.total > 0 ? 'warn' : 'ok') : 'idle',
        icon: scanInProgress ? '…' : health.conflicts ? (health.conflicts.total > 0 ? '!' : '✓') : '?',
        name: t('health.tabConflicts'),
        sub: scanInProgress
          ? t('status.scanning', { count: activeCount })
          : health.conflicts
            ? t('health.conflictSummary', { conflicts: health.conflicts.total, mods: health.conflicts.mods })
            : t('health.notScanned'),
        badge: scanInProgress ? '…' : health.conflicts ? String(health.conflicts.total) : t('health.unscannedShort'),
        badgeTone: scanInProgress ? 'neutral' : health.conflicts ? (health.conflicts.total > 0 ? 'warning' : 'success') : 'neutral',
      },
    ];

    for (const r of summaryRows) {
      const row = document.createElement('div');
      row.className = 'hc-summary-row';
      row.dataset.tab = r.tab;
      row.tabIndex = 0;

      const left = document.createElement('div');
      left.className = 'hc-summary-left';
      const dot = document.createElement('span');
      dot.className = `hc-dot ${r.dot}`;
      dot.textContent = r.icon;
      const textWrap = document.createElement('div');
      textWrap.className = 'hc-summary-text';
      const nameEl = document.createElement('div');
      nameEl.className = 'hc-summary-name';
      nameEl.textContent = r.name;
      const subEl = document.createElement('div');
      subEl.className = 'hc-summary-sub';
      subEl.textContent = r.sub;
      textWrap.append(nameEl, subEl);
      left.append(dot, textWrap);

      const right = document.createElement('div');
      right.className = 'hc-summary-right';
      const pill = document.createElement('span');
      pill.className = `hc-pill ${r.badgeTone}`;
      pill.textContent = r.badge;
      const chev = document.createElement('span');
      chev.className = 'hc-chevron';
      chev.textContent = '›';
      right.append(pill, chev);

      row.append(left, right);
      const go = () => {
        healthActiveTab = r.tab;
        renderHealthModal();
      };
      row.addEventListener('click', go);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go();
        }
      });
      list.appendChild(row);
    }
    content.appendChild(list);
  } else {
    const activeMeta = navItems.find((item) => item.id === healthActiveTab);
    const paneHead = document.createElement('div');
    paneHead.className = 'hc-pane-head';
    const paneTitle = document.createElement('div');
    paneTitle.className = 'hc-pane-title';
    paneTitle.textContent = activeMeta ? activeMeta.label : '';
    const backBtn = healthButton(t('health.backToOverview'), () => {
      healthActiveTab = 'overview';
      renderHealthModal();
    });
    paneHead.append(paneTitle, backBtn);
    content.appendChild(paneHead);

    if (healthActiveTab === 'autofix') {
      appendAutofixSection(content);
    } else if (healthActiveTab === 'crashes') {
      appendCrashDoctorSection(content);
    } else if (healthActiveTab === 'deps') {
      renderHealthDepsContent(content, health);
    } else if (healthActiveTab === 'translate') {
      appendTranslateSection(content);
    } else if (healthActiveTab === 'conflicts') {
      const conflictSection = document.createElement('div');
      conflictSection.className = 'health-section';
      const summaryRow = healthActionRow({
        label: scanInProgress
          ? t('status.scanning', { count: activeCount })
          : health.conflicts
            ? t('health.conflictSummary', { conflicts: health.conflicts.total, mods: health.conflicts.mods })
            : t('health.notScanned'),
        detail: health.conflicts ? t('conflicts.overviewHint') : '',
      });
      const summaryActions = summaryRow.querySelector('.health-inline-actions');
      if (summaryActions) {
        if (health.conflicts) {
          summaryActions.appendChild(healthButton(t('conflicts.rescan'), () => runConflictCheck({ silent: true })));
          summaryActions.appendChild(healthButton(t('health.viewConflicts'), () => {
            closeHealthModal();
            switchTab(tabConflicts);
            renderConflictsTab();
          }));
        } else {
          const scanBtn = healthButton(t('health.scanConflicts'), () => runConflictCheck({ silent: true }));
          scanBtn.disabled = scanInProgress;
          summaryActions.appendChild(scanBtn);
        }
      }
      conflictSection.appendChild(summaryRow);
      content.appendChild(conflictSection);

      if (conflictData && conflictData.modConflicts) {
        const perMod = conflictData.modConflicts;
        const rows = Object.keys(perMod)
          .filter((file) => {
            const mod = mods.find((m) => m.filename === file && !m.shadowed);
            return mod && isActiveSlot(mod);
          })
          .map((file) => ({ file, ...modConflictSeverity(file) }))
          .sort((a, b) => (Number(b.dead) - Number(a.dead)) || (b.total - a.total));

        const openModConflicts = (file) => {
          locateFromHealth(file);
          switchTab(tabConflicts);
          renderConflictsTab();
        };

        const addConflictGroup = (headingText, groupRows, dead) => {
          const sec = document.createElement('div');
          sec.className = 'health-section';
          const heading = document.createElement('div');
          heading.className = 'health-section-title';
          heading.textContent = headingText;
          sec.appendChild(heading);

          for (const item of groupRows) {
            const el = document.createElement('div');
            el.className = 'conflict-overview-row' + (dead ? ' conflict-overview-dead' : '');
            const name = document.createElement('span');
            name.className = 'conflict-dropdown-name';
            name.textContent = item.file.replace(/\.mod$/i, '');
            el.appendChild(name);
            if (dead) {
              const chip = document.createElement('span');
              chip.className = 'conflict-dead-chip';
              chip.textContent = t('conflicts.deadChip');
              el.appendChild(chip);
            }
            const count = document.createElement('span');
            count.className = 'conflict-count-badge' + (dead ? ' conflict-dead' : ' conflict-partial');
            count.textContent = item.total;
            el.appendChild(count);
            el.addEventListener('click', () => openModConflicts(item.file));
            if (dead) {
              const disable = document.createElement('button');
              disable.className = 'btn btn-small';
              disable.textContent = t('conflicts.disableMod');
              disable.addEventListener('click', (e) => {
                e.stopPropagation();
                pushUndo();
                setModActive(item.file, false);
                conflictsStale = true;
                syncModCategories();
                persistConfig();
                renderColumns();
                updateHealthBadge();
                renderHealthModal();
                setStatus(t('status.conflictModDisabled', {
                  name: item.file.replace(/\.mod$/i, ''),
                }), 'success');
              });
              el.appendChild(disable);
            }
            sec.appendChild(el);
          }
          content.appendChild(sec);
        };

        const deadRows = rows.filter((r) => r.dead);
        const partialRows = rows.filter((r) => !r.dead);
        if (deadRows.length > 0) {
          addConflictGroup(t('conflicts.needsAction', { count: deadRows.length }), deadRows, true);
        }
        if (partialRows.length > 0) {
          addConflictGroup(t('conflicts.partialOnly', { count: partialRows.length }), partialRows, false);
        }
      }
    }
  }

  shell.appendChild(content);
  healthBody.appendChild(shell);
  if (prevScrollTop > 0) {
    content.scrollTop = prevScrollTop;
  }
}

function locateFromHealth(filename) {
  closeHealthModal();
  const target = mods.find((m) => m.filename === filename && !m.shadowed)
    || mods.find((m) => m.filename === filename);
  if (!target) return;
  selectedMod = target;
  selectedMods = new Set([target.filename]);
  lastClickedMod = target;
  renderColumns();
  switchTab(tabDetails);
  requestAnimationFrame(() => {
    const cards = [...document.querySelectorAll('.mod-card')]
      .filter((card) => card.dataset.filename === filename);
    const card = cards.find((c) => !c.classList.contains('mod-shadowed')) || cards[0];
    if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}

function openHealthModal() {
  if (!healthActiveTab) healthActiveTab = 'overview';
  if (!healthFixAllRunning && !(translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state))) {
    healthParallelTasks = [];
  }
  updateHealthBadge();
  renderHealthModal();
  refreshTranslateProviders();
  refreshExternalTools().catch(() => {});
  if (!autofixReport && !scanningAutofix) runAutofixScan({ silent: true }).catch(() => {});
  if (!crashReport && !scanningCrashes) runCrashDiagnosis({ silent: true }).catch(() => {});
  if ((!conflictData || conflictsStale) && !scanInProgress) runConflictCheck({ silent: true }).catch(() => {});
  healthModal.classList.remove('hidden');
  document.getElementById('health-close-btn')?.focus();
}

function closeHealthModal() {
  healthModal.classList.add('hidden');
}

healthBtn.addEventListener('click', openHealthModal);
document.getElementById('health-close-btn').addEventListener('click', closeHealthModal);
document.getElementById('health-refresh-btn').addEventListener('click', async () => {
  const btn = document.getElementById('health-refresh-btn');
  btn.disabled = true;
  try {
    await loadMods();
    await Promise.allSettled([
      typeof refreshTranslateProviders === 'function' ? refreshTranslateProviders() : Promise.resolve(),
      refreshExternalTools(),
      runAutofixScan({ silent: true }),
      runCrashDiagnosis({ silent: true }),
      runConflictCheck({ silent: true }),
    ]);
    updateHealthBadge();
    renderHealthModal();
  } finally {
    btn.disabled = false;
  }
});
healthModal.addEventListener('click', (e) => {
  if (e.target === healthModal) closeHealthModal();
});
extensionsBtn?.addEventListener('click', openExtensionsModal);
document.getElementById('extensions-close-btn')?.addEventListener('click', closeExtensionsModal);
document.getElementById('extensions-refresh-btn')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (btn.disabled) return;
  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = `${origText}…`;
  try {
    const [, tools] = await Promise.all([
      refreshTranslateProviders(),
      refreshExternalTools(),
    ]);
    renderExtensionsModal();
    const detected = [
      tools?.kenshiPatcherPath ? 'KenshiPatcher' : null,
      tools?.kenshiFixerPath ? 'KenshiFixer' : null,
    ].filter(Boolean);
    setStatus(
      detected.length > 0
        ? `${t('patcher.detected')}: ${detected.join(', ')}`
        : t('extensions.refresh'),
      'success',
    );
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
});
extensionsModal?.addEventListener('click', (e) => {
  if (e.target === extensionsModal) closeExtensionsModal();
});

// ===== Dependency graph =====

const dependencyModal = document.getElementById('dependency-modal');
const dependencyBody = document.getElementById('dependency-body');
const dependencySummary = document.getElementById('dependency-summary');

function openDependencyModal() {
  renderDependencyModal();
  dependencyModal.classList.remove('hidden');
}

function closeDependencyModal() {
  dependencyModal.classList.add('hidden');
}

function renderDependencyModal() {
  if (!dependencyBody || !dependencySummary) return;
  const report = dependencyReport();
  dependencySummary.textContent = t('deps.summary', {
    mods: report.withDeps.length,
    missing: report.missing.length,
    inactive: report.inactive.length,
    order: report.orderIssues.length,
  });
  dependencyBody.innerHTML = '';

  const order = computeLoadOrder();
  const pos = new Map(order.map((filename, index) => [filename, index]));
  const activeWithDeps = mods
    .filter(isActiveSlot)
    .filter((mod) => uniqueDeps(mod).length > 0)
    .sort((a, b) => (pos.get(a.filename) ?? 0) - (pos.get(b.filename) ?? 0));

  if (activeWithDeps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'health-empty';
    empty.textContent = t('deps.empty');
    dependencyBody.appendChild(empty);
    return;
  }

  for (const mod of activeWithDeps) {
    const group = document.createElement('div');
    group.className = 'dep-group';
    const header = document.createElement('button');
    header.className = 'dep-mod';
    header.textContent = `${(pos.get(mod.filename) ?? 0) + 1}. ${mod.displayName}`;
    header.title = t('deps.locateMod');
    header.addEventListener('click', () => {
      closeDependencyModal();
      locateFromHealth(mod.filename);
    });
    group.appendChild(header);

    for (const dep of uniqueDeps(mod)) {
      const depMod = findDepMod(dep);
      let status = 'ok';
      if (!depMod) status = 'missing';
      else if (depMod.filename === mod.filename) status = 'ok';
      else if (!isActiveSlot(depMod)) status = 'inactive';
      else if ((pos.get(depMod.filename) ?? -1) > (pos.get(mod.filename) ?? -1)) status = 'order';

      const row = document.createElement('div');
      row.className = `dep-row dep-${status}`;
      const icon = document.createElement('span');
      icon.className = 'dep-icon';
      icon.textContent = status === 'ok' ? '\u2713'
        : status === 'missing' ? '\u2715'
          : status === 'inactive' ? '\u25CB' : '\u2191';
      const name = document.createElement('span');
      name.className = 'dep-name';
      name.textContent = dep;
      const state = document.createElement('span');
      state.className = 'dep-state';
      state.textContent = t(`deps.status.${status}`);
      row.append(icon, name, state);

      if (status === 'inactive') {
        row.appendChild(healthButton(t('health.enableDep'), () => {
          enableDependenciesForDep(dep);
          updateHealthBadge();
          renderDependencyModal();
        }));
      } else if (depMod) {
        const locate = document.createElement('button');
        locate.className = 'btn btn-small health-action';
        locate.textContent = t('deps.locate');
        locate.addEventListener('click', () => {
          closeDependencyModal();
          locateFromHealth(depMod.filename);
        });
        row.appendChild(locate);
      }
      group.appendChild(row);
    }
    dependencyBody.appendChild(group);
  }
}

document.getElementById('deps-enable-btn').addEventListener('click', () => {
  enableAllDependencies();
  updateHealthBadge();
  renderDependencyModal();
});
document.getElementById('deps-repair-btn').addEventListener('click', () => {
  repairLoadOrder();
  updateHealthBadge();
  renderDependencyModal();
});
document.getElementById('dependency-close-btn').addEventListener('click', closeDependencyModal);
document.getElementById('dependency-graph-btn').addEventListener('click', () => {
  closeDropdowns();
  openDependencyModal();
});
dependencyModal.addEventListener('click', (e) => {
  if (e.target === dependencyModal) closeDependencyModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const inputOverlay = document.getElementById('input-modal');
  if (inputOverlay && !inputOverlay.classList.contains('hidden')) return;
  if (document.querySelector('.dynamic-modal-overlay')) return;
  if (aiExportModal && !aiExportModal.classList.contains('hidden')) return;

  const modalOrder = [
    [quickSortModal, closeQuickSortModal],
    [importDiffModal, closeImportDiffModal],
    [collectionModal, closeCollectionModal],
    [extensionsModal, closeExtensionsModal],
    [healthModal, closeHealthModal],
    [dependencyModal, closeDependencyModal],
    [restoreModal, closeRestoreModal],
    [appSettingsModal, closeSettingsModal],
    [zoneMapModal, closeZoneMapModal],
    [updateModal, closeUpdateModal],
    [tutorialModal, closeTutorialModal],
    [aiImportModal, () => activeAiImportClose?.()],
  ];

  for (const [el, closeFn] of modalOrder) {
    if (el && !el.classList.contains('hidden')) {
      e.preventDefault();
      closeFn();
      return;
    }
  }

  const openDropdown = document.querySelector('.dropdown:not(.hidden)');
  const filterOpen = boardFilterPopover && !boardFilterPopover.classList.contains('hidden');
  const uncatOpen = uncatWarnPopover && !uncatWarnPopover.classList.contains('hidden');
  if (openDropdown || filterOpen || uncatOpen) {
    e.preventDefault();
    closeDropdowns();
    closeBoardFilterPopover();
    closeUncatPopover();
  }
});

// ===== Restore load order =====

const restoreModal = document.getElementById('restore-modal');
const restoreList = document.getElementById('restore-list');

function formatBackupTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString();
}

async function openRestoreModal() {
  restoreModal.classList.remove('hidden');
  restoreList.textContent = '';
  const loading = document.createElement('div');
  loading.className = 'health-empty';
  loading.textContent = t('restore.loading');
  restoreList.appendChild(loading);
  try {
    const result = await window.api.listLoadOrderBackups(config.gamePath);
    renderRestoreList(result.backups || []);
  } catch (err) {
    restoreList.textContent = '';
    const error = document.createElement('div');
    error.className = 'health-empty';
    error.textContent = t('status.restoreError', { error: err.message });
    restoreList.appendChild(error);
  }
}

function renderRestoreList(backups) {
  restoreList.textContent = '';
  if (backups.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'health-empty';
    empty.textContent = t('restore.empty');
    restoreList.appendChild(empty);
    return;
  }
  for (const backup of backups) {
    const row = document.createElement('div');
    row.className = 'health-row';
    const main = document.createElement('div');
    main.className = 'health-row-main';
    const label = document.createElement('div');
    label.className = 'health-row-label';
    label.textContent = backup.name === 'mods.cfg.backup'
      ? t('restore.legacy')
      : formatBackupTime(backup.modifiedMs);
    const sub = document.createElement('div');
    sub.className = 'health-row-sub';
    sub.textContent = `${backup.name} · ${Math.max(1, Math.round(backup.size / 1024))} KB`;
    main.append(label, sub);
    row.appendChild(main);

    const button = document.createElement('button');
    button.className = 'btn btn-small health-action';
    button.textContent = t('restore.restore');
    button.addEventListener('click', async () => {
      const confirmed = await showConfirmModal(t('restore.confirm'), true);
      if (!confirmed) return;
      button.disabled = true;
      try {
        pushUndo();
        const result = await window.api.restoreLoadOrderBackup({
          gamePath: config.gamePath,
          name: backup.name,
        });
        if (!result.success) {
          undoStack.pop();
          updateUndoRedoButtons();
          setStatus(t('status.restoreError', { error: result.error || '' }), 'error');
          button.disabled = false;
          return;
        }
        closeRestoreModal();
        const activeProfile = currentProfile();
        if (activeProfile) activeProfile.activeMods = null;
        await loadMods();
        // Reorder each category so active mods reflect the restored mods.cfg order.
        const allCatIds = new Set([...categories.map((c) => c.id), UNCATEGORIZED]);
        for (const catId of allCatIds) {
          const catMods = mods.filter((m) => (m.category || UNCATEGORIZED) === catId && !m.shadowed);
          const existingList = modOrders[catId] || [];
          const existingIdx = new Map(existingList.map((fn, idx) => [fn, idx]));
          const activeModsSorted = catMods
            .filter((m) => m.order >= 0)
            .sort((a, b) => a.order - b.order)
            .map((m) => m.filename);
          const activeSet = new Set(activeModsSorted);
          const inactiveSorted = catMods
            .filter((m) => !activeSet.has(m.filename))
            .sort((a, b) => {
              const ai = existingIdx.has(a.filename) ? existingIdx.get(a.filename) : Number.MAX_SAFE_INTEGER;
              const bi = existingIdx.has(b.filename) ? existingIdx.get(b.filename) : Number.MAX_SAFE_INTEGER;
              if (ai !== bi) return ai - bi;
              return (a.displayName || a.filename).localeCompare(b.displayName || b.filename);
            })
            .map((m) => m.filename);
          modOrders[catId] = [...activeModsSorted, ...inactiveSorted];
        }
        sanitizeModOrders();
        syncModCategories();
        await persistConfig();
        renderColumns();
        if (result.backupError) {
          showToast(t('status.backupFailed', { error: result.backupError }), 'error');
        }
        setStatus(t('status.loadOrderRestored'), 'success');
      } catch (err) {
        setStatus(t('status.restoreError', { error: err.message }), 'error');
        button.disabled = false;
      }
    });
    row.appendChild(button);
    restoreList.appendChild(row);
  }
}

function closeRestoreModal() {
  restoreModal.classList.add('hidden');
}

document.getElementById('restore-backup-btn').addEventListener('click', openRestoreModal);
document.getElementById('restore-cancel-btn').addEventListener('click', closeRestoreModal);
restoreModal.addEventListener('click', (e) => {
  if (e.target === restoreModal) closeRestoreModal();
});

// ===== Load profiles =====
// A profile is a complete loadout: categories, assignments, per-category order,
// notes and the enabled mod filenames. The top-level config fields remain the
// working copy so the rest of the renderer (and older builds) keep working; the
// active profile is snapshotted into config.profiles on every persistConfig().

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function currentProfile() {
  return config && config.profiles ? config.profiles[config.activeProfileId] : null;
}

function profileSnapshot(name, base = {}) {
  return {
    id: base.id,
    name,
    categories: cloneJson(categories),
    modCategories: { ...modCategories },
    modOrders: cloneJson(modOrders),
    modNotes: { ...modNotes },
    // Before the first discovery there is nothing to snapshot: keep null so the
    // first load can adopt whatever mods.cfg currently enables.
    activeMods: mods.length > 0
      ? activePrimaryMods().map((m) => m.filename)
      : (Array.isArray(base.activeMods) ? base.activeMods : null),
    createdAt: base.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

function loadProfileIntoWorking(profile) {
  categories = cloneJson(profile.categories || []);
  modCategories = { ...(profile.modCategories || {}) };
  modOrders = cloneJson(profile.modOrders || {});
  modNotes = { ...(profile.modNotes || {}) };
}

function applyProfileActiveMods(profile) {
  if (!profile || !Array.isArray(profile.activeMods) || mods.length === 0) return false;
  const activeSet = new Set(profile.activeMods);
  for (const mod of mods) {
    mod.active = activeSet.has(mod.filename) && !ignoredMods.has(mod.filename);
  }
  return true;
}

function applyActiveProfileAfterLoad() {
  const profile = currentProfile();
  if (!profile) return;
  if (Array.isArray(profile.activeMods)) {
    applyProfileActiveMods(profile);
  } else if (mods.length > 0) {
    // Migration: the existing mods.cfg state becomes this profile's loadout.
    // It is persisted with the next regular save rather than during load.
    profile.activeMods = mods.filter((m) => m.active && !m.shadowed).map((m) => m.filename);
  }
}

function updateProfileLabel() {
  const profile = currentProfile();
  const label = document.getElementById('profile-name');
  if (label) label.textContent = profile ? profile.name : '';
  const button = document.getElementById('profile-menu-btn');
  if (button) {
    const title = profile
      ? t('profiles.tooltipName', { name: profile.name })
      : t('profiles.tooltip');
    button.title = title;
    button.setAttribute('aria-label', title);
  }
}

let openProfileActionId = null;
let editingProfileId = null;

async function commitInlineProfileRename(targetId, rawName) {
  const profile = config.profiles?.[targetId];
  editingProfileId = null;
  openProfileActionId = null;
  if (!profile) {
    renderProfileMenu();
    return;
  }
  const trimmed = String(rawName || '').trim();
  if (!trimmed || trimmed === profile.name) {
    renderProfileMenu();
    return;
  }
  profile.name = trimmed;
  await persistConfig();
  updateProfileLabel();
  renderProfileMenu();
  setStatus(t('status.profileRenamed', { name: trimmed }), 'success');
}

function renderProfileMenu() {
  const list = document.getElementById('profile-list');
  if (!list || !config.profiles) return;
  list.innerHTML = '';
  const entries = Object.values(config.profiles)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const canDelete = entries.length > 1;
  const renameLabel = t('profiles.rename').replace(/[…\.]+$/g, '');
  const deleteLabel = t('profiles.delete');
  for (const profile of entries) {
    const wrap = document.createElement('div');
    wrap.className = 'profile-row-wrap';

    const row = document.createElement('div');
    row.className = 'profile-row';
    const active = profile.id === config.activeProfileId;

    if (editingProfileId === profile.id) {
      const editBox = document.createElement('div');
      editBox.className = 'profile-inline-edit';
      editBox.addEventListener('click', (e) => e.stopPropagation());

      const check = document.createElement('span');
      check.className = 'profile-check';
      check.textContent = active ? '\u2713' : '';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'profile-rename-input';
      input.value = profile.name;
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commitInlineProfileRename(profile.id, input.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          editingProfileId = null;
          renderProfileMenu();
        }
      });

      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'profile-inline-btn ok';
      okBtn.textContent = '\u2713';
      okBtn.title = renameLabel;
      okBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        commitInlineProfileRename(profile.id, input.value);
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'profile-inline-btn';
      cancelBtn.textContent = '\u2715';
      cancelBtn.title = t('modal.cancel');
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingProfileId = null;
        renderProfileMenu();
      });

      editBox.append(check, input, okBtn, cancelBtn);
      row.appendChild(editBox);
      wrap.appendChild(row);
      list.appendChild(wrap);

      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
      continue;
    }

    const item = document.createElement('button');
    item.className = 'dropdown-item profile-item' + (active ? ' active' : '');
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', active ? 'true' : 'false');
    const check = document.createElement('span');
    check.className = 'profile-check';
    check.textContent = active ? '\u2713' : '';
    const name = document.createElement('span');
    name.className = 'profile-item-name';
    name.textContent = profile.name;
    item.append(check, name);
    item.addEventListener('click', () => {
      openProfileActionId = null;
      editingProfileId = null;
      switchProfile(profile.id);
    });

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'profile-more-btn' + (openProfileActionId === profile.id ? ' open' : '');
    moreBtn.textContent = '⋯';
    moreBtn.title = `${renameLabel} / ${deleteLabel}`;
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      editingProfileId = null;
      openProfileActionId = openProfileActionId === profile.id ? null : profile.id;
      renderProfileMenu();
    });

    row.append(item, moreBtn);
    wrap.appendChild(row);

    if (openProfileActionId === profile.id) {
      const actionsBar = document.createElement('div');
      actionsBar.className = 'profile-row-actions';
      const ren = document.createElement('button');
      ren.type = 'button';
      ren.className = 'profile-row-action';
      ren.textContent = renameLabel;
      ren.addEventListener('click', (e) => {
        e.stopPropagation();
        openProfileActionId = null;
        editingProfileId = profile.id;
        renderProfileMenu();
      });
      actionsBar.appendChild(ren);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'profile-row-action danger';
      del.textContent = deleteLabel;
      if (!canDelete) {
        del.disabled = true;
        del.title = (typeof currentLocale !== 'undefined' ? currentLocale : '').startsWith('zh')
          ? '至少保留一个档案'
          : 'At least one profile must remain';
      } else {
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          openProfileActionId = null;
          editingProfileId = null;
          deleteProfileById(profile.id);
        });
      }
      actionsBar.appendChild(del);
      wrap.appendChild(actionsBar);
    }

    list.appendChild(wrap);
  }
}

let profileBusy = false;

async function switchProfile(id) {
  closeDropdowns();
  if (profileBusy) return;
  if (!config.profiles || !config.profiles[id] || id === config.activeProfileId) return;
  profileBusy = true;
  try {
    await persistConfig();
    config.activeProfileId = id;
    const profile = config.profiles[id];
    loadProfileIntoWorking(profile);
    applyCategoriesToMods();
    applyProfileActiveMods(profile);
    sanitizeModOrders();
    // Undo snapshots belong to the previous profile.
    undoStack.length = 0;
    // Conflict results belong to the previous active set.
    conflictData = null;
    await persistConfig();
    updateProfileLabel();
    renderColumns();
    setStatus(t('status.profileSwitched', { name: profile.name }), 'success');
  } finally {
    profileBusy = false;
  }
}

async function createProfile() {
  closeDropdowns();
  const suggested = t('profiles.defaultName', {
    count: Object.keys(config.profiles || {}).length + 1,
  });
  const name = await showInputModal(t('profiles.namePrompt'), suggested);
  const trimmed = (name || '').trim();
  if (!trimmed) return;
  await persistConfig();
  const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  config.profiles[id] = profileSnapshot(trimmed, { id });
  config.activeProfileId = id;
  undoStack.length = 0;
  await persistConfig();
  updateProfileLabel();
  renderColumns();
  setStatus(t('status.profileCreated', { name: trimmed }), 'success');
}

async function renameProfileById(targetId) {
  closeDropdowns();
  const profile = config.profiles?.[targetId];
  if (!profile) return;
  const name = await showInputModal(t('profiles.renamePrompt'), profile.name);
  const trimmed = (name || '').trim();
  if (!trimmed || trimmed === profile.name) return;
  profile.name = trimmed;
  await persistConfig();
  updateProfileLabel();
  setStatus(t('status.profileRenamed', { name: trimmed }), 'success');
}

async function deleteProfileById(targetId) {
  closeDropdowns();
  const profile = config.profiles?.[targetId];
  if (!profile) return;
  if (Object.keys(config.profiles).length <= 1) {
    setStatus(t('status.profileLast'), 'error');
    return;
  }
  const confirmed = await showConfirmModal(t('profiles.deleteConfirm', { name: profile.name }), true);
  if (!confirmed) return;
  const deletingActive = targetId === config.activeProfileId;
  delete config.profiles[targetId];
  if (deletingActive) {
    config.activeProfileId = Object.keys(config.profiles)[0];
    loadProfileIntoWorking(currentProfile());
    applyCategoriesToMods();
    applyProfileActiveMods(currentProfile());
    sanitizeModOrders();
    undoStack.length = 0;
    conflictData = null;
  }
  await persistConfig();
  updateProfileLabel();
  renderColumns();
  setStatus(t('status.profileDeleted', { name: profile.name }), 'success');
}

async function initProfiles() {
  const hasProfiles = config.profiles
    && typeof config.profiles === 'object'
    && !Array.isArray(config.profiles)
    && Object.keys(config.profiles).length > 0;

  if (!hasProfiles) {
    const id = 'p-default';
    config.profiles = { [id]: profileSnapshot('Default', { id }) };
    config.activeProfileId = id;
    await persistConfig();
    updateProfileLabel();
    return;
  }

  if (!config.activeProfileId || !config.profiles[config.activeProfileId]) {
    config.activeProfileId = Object.keys(config.profiles)[0];
  }
  loadProfileIntoWorking(config.profiles[config.activeProfileId]);
  updateProfileLabel();
}

document.getElementById('profile-new-btn').addEventListener('click', createProfile);
document.getElementById('profile-import-collection-btn')?.addEventListener('click', openCollectionModal);

// ===== Steam Workshop Collection Import =====
const collectionModal = document.getElementById('collection-modal');
const collectionUrlInput = document.getElementById('collection-url-input');
const collectionFetchBtn = document.getElementById('collection-fetch-btn');
const collectionResultEl = document.getElementById('collection-result');
let fetchedCollection = null;
let fetchingCollection = false;

function openCollectionModal() {
  closeDropdowns();
  if (collectionResultEl && !fetchedCollection) {
    collectionResultEl.innerHTML = `<div class="health-row health-row-more">${t('collection.hint')}</div>`;
  }
  collectionModal?.classList.remove('hidden');
  collectionUrlInput?.focus();
}

function closeCollectionModal() {
  collectionModal?.classList.add('hidden');
}

function buildLocalWorkshopMap() {
  const map = new Map();
  for (const m of mods) {
    if (m.shadowed) continue;
    const wid = getWorkshopId(m);
    if (wid && !map.has(wid)) {
      map.set(wid, m);
    }
  }
  return map;
}

let collectionFilter = 'all';
let collectionSearchQuery = '';

function formatBytesHuman(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUnixDate(ts) {
  const n = Number(ts) || 0;
  if (n <= 0) return '';
  const d = new Date(n * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatSubsCount(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '';
  if (v >= 10000 && t('collection.subsWan') !== '{val}0k') {
    return t('collection.subsWan', { val: (v / 10000).toFixed(1) });
  }
  if (v >= 1000) return t('collection.subsK', { val: (v / 1000).toFixed(1) });
  return String(v);
}

function formatCollectionError(res) {
  if (!res) return t('collection.fetchFailed');
  switch (res.errorCode) {
    case 'invalid_url':
      return t('collection.errInvalidUrl');
    case 'not_found_or_private':
      return t('collection.errNotFoundOrPrivate');
    case 'empty_collection':
      return t('collection.errEmpty');
    case 'request_failed':
      return t('collection.errRequestFailed', { detail: res.errorDetail || res.error || t('common.unknownError') });
    case 'invalid_response':
      return t('collection.errInvalidResponse', { detail: res.errorDetail || res.error || t('common.unknownError') });
    default:
      return res.error || t('collection.fetchFailed');
  }
}

function formatUgcError(res) {
  if (!res) return t('common.unknownError');
  switch (res.errorCode) {
    case 'steam_api_not_found':
      return t('collection.ugcErrApiNotFound');
    case 'steam_api_load_failed':
      return t('collection.ugcErrApiLoadFailed', { detail: res.message || res.error || t('common.unknownError') });
    case 'steam_init_failed':
      return t('collection.ugcErrInitFailed');
    case 'ugc_interface_failed':
      return t('collection.ugcErrInterfaceFailed');
    default:
      return res.error || res.message || t('common.unknownError');
  }
}

function renderCollectionResult() {
  if (!collectionResultEl) return;
  collectionResultEl.innerHTML = '';

  if (fetchingCollection) {
    collectionResultEl.innerHTML = `<div class="collection-empty">${t('collection.fetching')}</div>`;
    return;
  }
  if (!fetchedCollection) {
    collectionResultEl.innerHTML = `<div class="collection-empty">${t('collection.hint')}</div>`;
    return;
  }
  if (!fetchedCollection.ok) {
    const err = document.createElement('div');
    err.className = 'collection-empty';
    err.textContent = formatCollectionError(fetchedCollection);
    collectionResultEl.appendChild(err);
    return;
  }

  const localMap = buildLocalWorkshopMap();
  const items = fetchedCollection.items || [];
  const installed = [];
  const missing = [];
  let totalBytes = 0;
  let missingBytes = 0;

  const enriched = items.map((it, idx) => {
    const localMod = localMap.get(String(it.workshopId)) || null;
    const sz = Number(it.fileSize) || 0;
    totalBytes += sz;
    if (localMod) {
      installed.push({ item: it, mod: localMod });
    } else {
      missing.push(it);
      missingBytes += sz;
    }
    return { item: it, localMod, index: idx + 1 };
  });

  const pct = items.length > 0 ? Math.round((installed.length / items.length) * 100) : 0;

  // 1. Overview card
  const overview = document.createElement('div');
  overview.className = 'collection-overview';

  const headerRow = document.createElement('div');
  headerRow.className = 'collection-header-row';
  const titleEl = document.createElement('div');
  titleEl.className = 'collection-title-text';
  titleEl.textContent = fetchedCollection.title || t('collection.defaultTitle', { id: fetchedCollection.collectionId });
  const metaSub = document.createElement('div');
  metaSub.className = 'collection-meta-sub';
  const updatedStr = formatUnixDate(fetchedCollection.timeUpdated);
  metaSub.textContent = `#${fetchedCollection.collectionId}` + (updatedStr ? ` · ${t('collection.updated', { date: updatedStr })}` : '');
  headerRow.appendChild(titleEl);
  headerRow.appendChild(metaSub);
  overview.appendChild(headerRow);

  // 4 stat cards
  const statsGrid = document.createElement('div');
  statsGrid.className = 'collection-stats-grid';
  const makeStat = (label, val, extraClass = '') => {
    const card = document.createElement('div');
    card.className = 'collection-stat-card';
    card.innerHTML = `<span class="collection-stat-label">${label}</span><span class="collection-stat-val ${extraClass}">${val}</span>`;
    return card;
  };
  statsGrid.appendChild(makeStat(t('collection.statTotal'), `${items.length}`));
  statsGrid.appendChild(makeStat(t('collection.statInstalled'), `${installed.length} (${pct}%)`, 'is-installed'));
  statsGrid.appendChild(makeStat(t('collection.statMissing'), `${missing.length}`, missing.length > 0 ? 'is-missing' : 'is-installed'));
  const sizeVal = missingBytes > 0
    ? `${formatBytesHuman(missingBytes)} / ${formatBytesHuman(totalBytes)}`
    : formatBytesHuman(totalBytes);
  statsGrid.appendChild(makeStat(t('collection.statSize'), sizeVal));
  overview.appendChild(statsGrid);

  // Progress bar
  const track = document.createElement('div');
  track.className = 'collection-progress-track';
  const fill = document.createElement('div');
  fill.className = 'collection-progress-fill';
  fill.style.width = `${pct}%`;
  track.appendChild(fill);
  overview.appendChild(track);

  // Dual-mode selector for "Apply as New Profile"
  if (installed.length > 0) {
    const modeBar = document.createElement('div');
    modeBar.className = 'collection-mode-bar';
    const modeLabel = document.createElement('span');
    modeLabel.className = 'collection-mode-label';
    modeLabel.textContent = t('collection.layoutLabel');
    const modeGroup = document.createElement('div');
    modeGroup.className = 'collection-mode-group';
    const modeDefs = [
      { id: 'standard', label: t('collection.layoutStandard') },
      { id: 'linear', label: t('collection.layoutLinear') },
    ];
    for (const def of modeDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'collection-mode-btn' + (collectionApplyMode === def.id ? ' active' : '');
      btn.textContent = def.label;
      btn.addEventListener('click', () => {
        collectionApplyMode = def.id;
        modeGroup.querySelectorAll('.collection-mode-btn').forEach((el) => el.classList.remove('active'));
        btn.classList.add('active');
      });
      modeGroup.appendChild(btn);
    }
    modeBar.append(modeLabel, modeGroup);
    overview.appendChild(modeBar);
  }

  // Action buttons bar
  const actionsBar = document.createElement('div');
  actionsBar.className = 'collection-actions-bar';
  const ugcBanner = document.createElement('div');
  ugcBanner.className = 'collection-ugc-banner hidden';
  const showUgcBanner = (msg, isError = false) => {
    ugcBanner.textContent = msg;
    ugcBanner.classList.toggle('is-error', isError);
    ugcBanner.classList.remove('hidden');
  };

  if (missing.length > 0 && typeof window.api?.subscribeWorkshopItems === 'function') {
    const subAllBtn = document.createElement('button');
    subAllBtn.className = 'btn btn-primary';
    subAllBtn.title = t('collection.ugcHint');
    subAllBtn.textContent = t('collection.subscribeAllMissing', { count: missing.length });
    subAllBtn.addEventListener('click', async () => {
      const ids = missing.map((x) => x.item.workshopId).filter(Boolean);
      if (ids.length === 0) return;
      subAllBtn.disabled = true;
      subAllBtn.textContent = t('collection.subscribing');
      try {
        const res = await window.api.subscribeWorkshopItems(config.gamePath, ids);
        if (res && res.ok) {
          const count = Array.isArray(res.submittedIds) ? res.submittedIds.length : ids.length;
          showUgcBanner(t('collection.subscribeSuccess', { count, ms: res.elapsedMs ?? 0 }), false);
          setStatus(t('collection.subscribeSuccess', { count, ms: res.elapsedMs ?? 0 }));
        } else {
          const err = formatUgcError(res);
          showUgcBanner(t('collection.ugcFailed', { error: err }), true);
          setStatus(t('collection.ugcFailed', { error: err }), 'error');
        }
      } catch (err) {
        showUgcBanner(t('collection.ugcFailed', { error: err.message || String(err) }), true);
        setStatus(t('collection.ugcFailed', { error: err.message || String(err) }), 'error');
      } finally {
        subAllBtn.disabled = false;
        subAllBtn.textContent = t('collection.subscribeAllMissing', { count: missing.length });
      }
    });
    actionsBar.appendChild(subAllBtn);
  }

  if (installed.length > 0) {
    const newProfBtn = document.createElement('button');
    newProfBtn.className = missing.length > 0 ? 'btn' : 'btn btn-primary';
    newProfBtn.textContent = `${t('collection.applyNewProfile')} (${installed.length})`;
    newProfBtn.addEventListener('click', () => applyCollectionAsNewProfile(installed));
    actionsBar.appendChild(newProfBtn);

    const curProfBtn = document.createElement('button');
    curProfBtn.className = 'btn';
    curProfBtn.textContent = `${t('collection.enableCurrent')} (${installed.length})`;
    curProfBtn.addEventListener('click', () => enableCollectionInCurrentProfile(installed));
    actionsBar.appendChild(curProfBtn);
  }
  if (fetchedCollection.url) {
    const steamClientBtn = document.createElement('button');
    steamClientBtn.className = 'btn';
    steamClientBtn.textContent = t('collection.openInSteam');
    steamClientBtn.addEventListener('click', () => {
      window.api.openExternal(`steam://openurl/${fetchedCollection.url}`).catch(() => {
        window.api.openExternal(fetchedCollection.url).catch(() => {});
      });
    });
    actionsBar.appendChild(steamClientBtn);

    const openColBtn = document.createElement('button');
    openColBtn.className = 'btn';
    openColBtn.textContent = t('collection.openPage');
    openColBtn.addEventListener('click', () => window.api.openExternal(fetchedCollection.url));
    actionsBar.appendChild(openColBtn);
  }
  const refreshLocalBtn = document.createElement('button');
  refreshLocalBtn.className = 'btn';
  refreshLocalBtn.textContent = t('collection.refreshLocal');
  refreshLocalBtn.addEventListener('click', async () => {
    refreshLocalBtn.disabled = true;
    refreshLocalBtn.textContent = t('collection.refreshing');
    try {
      await loadMods();
    } finally {
      renderCollectionResult();
    }
  });
  actionsBar.appendChild(refreshLocalBtn);
  overview.appendChild(actionsBar);
  overview.appendChild(ugcBanner);
  collectionResultEl.appendChild(overview);

  // 2. Filter tabs & search bar
  const filterBar = document.createElement('div');
  filterBar.className = 'collection-filter-bar';

  const tabsWrap = document.createElement('div');
  tabsWrap.className = 'collection-tabs';
  const tabDefs = [
    { id: 'all', label: t('collection.tabAll', { count: items.length }) },
    { id: 'missing', label: t('collection.tabMissing', { count: missing.length }) },
    { id: 'installed', label: t('collection.tabInstalled', { count: installed.length }) },
  ];

  const listWrap = document.createElement('div');
  listWrap.className = 'collection-list';

  function renderFilteredRows() {
    listWrap.innerHTML = '';
    const q = collectionSearchQuery.trim().toLowerCase();
    const filtered = enriched.filter(({ item, localMod }) => {
      if (collectionFilter === 'missing' && localMod) return false;
      if (collectionFilter === 'installed' && !localMod) return false;
      if (!q) return true;
      const hay = [
        item.title,
        item.workshopId,
        localMod?.filename || '',
        ...(item.tags || []),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'collection-empty';
      empty.textContent = t('collection.noMatches');
      listWrap.appendChild(empty);
      return;
    }

    for (const { item, localMod, index } of filtered) {
      const row = document.createElement('div');
      row.className = 'collection-row';

      const idxEl = document.createElement('span');
      idxEl.className = 'collection-row-idx';
      idxEl.textContent = `${index}`;
      row.appendChild(idxEl);

      const badge = document.createElement('span');
      badge.className = `collection-badge ${localMod ? 'installed' : 'missing'}`;
      badge.textContent = localMod ? t('collection.installed') : t('collection.missing');
      row.appendChild(badge);

      const main = document.createElement('div');
      main.className = 'collection-row-main';

      const titleLine = document.createElement('div');
      titleLine.className = 'collection-row-title-line';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'collection-row-title';
      nameSpan.textContent = item.title;
      titleLine.appendChild(nameSpan);
      for (const tag of (item.tags || []).slice(0, 2)) {
        const chip = document.createElement('span');
        chip.className = 'collection-tag-chip';
        chip.textContent = tag;
        titleLine.appendChild(chip);
      }
      main.appendChild(titleLine);

      const metaLine = document.createElement('div');
      metaLine.className = 'collection-row-meta';
      const metaParts = [];
      if (localMod) metaParts.push(localMod.filename);
      metaParts.push(`#${item.workshopId}`);
      if (item.fileSize > 0) metaParts.push(formatBytesHuman(item.fileSize));
      const upd = formatUnixDate(item.timeUpdated);
      if (upd) metaParts.push(t('collection.metaUpdated', { date: upd }));
      const subs = formatSubsCount(item.subscriptions);
      if (subs) metaParts.push(t('collection.metaSubs', { count: subs }));
      for (const p of metaParts) {
        const sp = document.createElement('span');
        sp.textContent = p;
        metaLine.appendChild(sp);
      }
      main.appendChild(metaLine);
      row.appendChild(main);

      const rowActions = document.createElement('div');
      rowActions.className = 'collection-row-actions';
      if (!localMod && item.workshopId && typeof window.api?.subscribeWorkshopItems === 'function') {
        const subBtn = document.createElement('button');
        subBtn.className = 'btn btn-primary';
        subBtn.style.padding = '4px 10px';
        subBtn.style.fontSize = '12px';
        subBtn.title = t('collection.ugcHint');
        subBtn.textContent = t('collection.subscribeOne');
        subBtn.addEventListener('click', async () => {
          subBtn.disabled = true;
          subBtn.textContent = t('collection.subscribing');
          try {
            const res = await window.api.subscribeWorkshopItems(config.gamePath, [item.workshopId]);
            if (res && res.ok) {
              subBtn.textContent = t('collection.subscribedOne');
              showUgcBanner(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), false);
            } else {
              const err = formatUgcError(res);
              showUgcBanner(t('collection.ugcFailed', { error: err }), true);
              subBtn.disabled = false;
              subBtn.textContent = t('collection.subscribeOne');
            }
          } catch (err) {
            showUgcBanner(t('collection.ugcFailed', { error: err.message || String(err) }), true);
            subBtn.disabled = false;
            subBtn.textContent = t('collection.subscribeOne');
          }
        });
        rowActions.appendChild(subBtn);
      }
      if (localMod && item.workshopId && typeof window.api?.unsubscribeWorkshopItems === 'function') {
        const unsubBtn = document.createElement('button');
        unsubBtn.className = 'btn';
        unsubBtn.style.padding = '4px 10px';
        unsubBtn.style.fontSize = '12px';
        unsubBtn.textContent = t('collection.unsubscribeOne');
        unsubBtn.addEventListener('click', async () => {
          if (!confirm(t('collection.unsubscribeConfirm', { name: item.title || item.workshopId }))) return;
          unsubBtn.disabled = true;
          unsubBtn.textContent = t('collection.unsubscribing');
          try {
            const res = await window.api.unsubscribeWorkshopItems(config.gamePath, [item.workshopId]);
            if (res && res.ok) {
              unsubBtn.textContent = t('collection.unsubscribedOne');
              showUgcBanner(t('collection.unsubscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), false);
            } else {
              const err = formatUgcError(res);
              showUgcBanner(t('collection.ugcFailed', { error: err }), true);
              unsubBtn.disabled = false;
              unsubBtn.textContent = t('collection.unsubscribeOne');
            }
          } catch (err) {
            showUgcBanner(t('collection.ugcFailed', { error: err.message || String(err) }), true);
            unsubBtn.disabled = false;
            unsubBtn.textContent = t('collection.unsubscribeOne');
          }
        });
        rowActions.appendChild(unsubBtn);
      }
      if (item.url) {
        const btn = document.createElement('button');
        btn.className = 'btn';
        btn.style.padding = '4px 10px';
        btn.style.fontSize = '12px';
        btn.textContent = t('collection.workshopBtn');
        btn.addEventListener('click', () => window.api.openExternal(item.url));
        rowActions.appendChild(btn);
      }
      row.appendChild(rowActions);
      listWrap.appendChild(row);
    }
  }

  for (const td of tabDefs) {
    const tabBtn = document.createElement('button');
    tabBtn.className = `collection-tab${collectionFilter === td.id ? ' active' : ''}`;
    tabBtn.textContent = td.label;
    tabBtn.addEventListener('click', () => {
      collectionFilter = td.id;
      tabsWrap.querySelectorAll('.collection-tab').forEach((b) => b.classList.remove('active'));
      tabBtn.classList.add('active');
      renderFilteredRows();
    });
    tabsWrap.appendChild(tabBtn);
  }
  filterBar.appendChild(tabsWrap);

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'collection-search-input';
  searchInput.placeholder = t('collection.searchPlaceholder');
  searchInput.value = collectionSearchQuery;
  searchInput.addEventListener('input', () => {
    collectionSearchQuery = searchInput.value;
    renderFilteredRows();
  });
  filterBar.appendChild(searchInput);

  collectionResultEl.appendChild(filterBar);
  collectionResultEl.appendChild(listWrap);
  renderFilteredRows();
}

async function fetchCollection() {
  const raw = (collectionUrlInput?.value || '').trim();
  if (!raw || fetchingCollection || !window.api?.fetchSteamCollection) return;
  fetchingCollection = true;
  if (collectionFetchBtn) collectionFetchBtn.disabled = true;
  renderCollectionResult();
  try {
    fetchedCollection = await window.api.fetchSteamCollection(raw);
  } catch (e) {
    fetchedCollection = { ok: false, error: String(e?.message || e) };
  } finally {
    fetchingCollection = false;
    if (collectionFetchBtn) collectionFetchBtn.disabled = false;
    renderCollectionResult();
  }
}

let collectionApplyMode = 'standard';

async function applyCollectionAsNewProfile(installedList) {
  if (!installedList.length) return;
  const baseName = (fetchedCollection?.title || 'Steam Collection').slice(0, 48).trim();
  await persistConfig();
  const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const activeSet = new Set(installedList.map((x) => x.mod.filename));
  const orderedFilenames = [];
  const seen = new Set();
  for (const x of installedList) {
    const fn = x.mod.filename;
    if (seen.has(fn)) continue;
    seen.add(fn);
    orderedFilenames.push(fn);
  }
  const now = Date.now();

  let newCategories = [];
  const newModCategories = {};
  const newModOrders = {};

  if (collectionApplyMode === 'linear') {
    const catId = `cat-col-${Date.now().toString(36)}`;
    newCategories = [{ id: catId, name: baseName, color: '#4ea8de', order: 0, collapsed: false }];
    for (const fn of orderedFilenames) newModCategories[fn] = catId;
    newModOrders[catId] = orderedFilenames;
  } else {
    // Standard 12 Kenshi categories: reuse prior standard-category assignments
    // and place newly-installed uncategorized collection mods at the top of Uncategorized.
    newCategories = DEFAULT_CATEGORIES.map((def, i) => ({
      id: generateId(),
      name: def.name,
      color: def.color,
      order: i,
    }));
    const stdIdByKey = new Map(newCategories.map((c) => [normalizeKey(c.name), c.id]));
    const curCatNameById = new Map(categories.map((c) => [c.id, normalizeKey(c.name)]));
    const uncatColOrder = [];

    for (const fn of orderedFilenames) {
      const oldCatId = modCategories[fn];
      const oldCatKey = oldCatId ? curCatNameById.get(oldCatId) : null;
      const mappedStdId = oldCatKey ? stdIdByKey.get(oldCatKey) : null;
      if (mappedStdId) {
        newModCategories[fn] = mappedStdId;
        if (!newModOrders[mappedStdId]) newModOrders[mappedStdId] = [];
        newModOrders[mappedStdId].push(fn);
      } else {
        uncatColOrder.push(fn);
      }
    }
    if (uncatColOrder.length > 0) {
      newModOrders[UNCATEGORIZED] = uncatColOrder;
    }
  }

  config.profiles[id] = {
    id,
    name: baseName,
    categories: newCategories,
    modCategories: newModCategories,
    modOrders: newModOrders,
    modNotes: {},
    activeMods: Array.from(activeSet),
    createdAt: now,
    updatedAt: now,
  };
  config.activeProfileId = id;
  loadProfileIntoWorking(config.profiles[id]);
  applyCategoriesToMods();
  applyProfileActiveMods(config.profiles[id]);
  sanitizeModOrders();
  undoStack.length = 0;
  conflictData = null;
  activeOnlyFilter = true;
  await persistConfig();
  updateProfileLabel();
  renderColumns();
  closeCollectionModal();
  setStatus(t('collection.appliedNewProfile', { name: baseName, count: installedList.length }), 'success');
}

async function enableCollectionInCurrentProfile(installedList) {
  if (!installedList.length) return;
  pushUndo();
  for (const x of installedList) {
    setModActive(x.mod.filename, true);
  }
  await persistConfig();
  renderColumns();
  closeCollectionModal();
  setStatus(t('collection.enabledCurrent', { count: installedList.length }), 'success');
}

collectionFetchBtn?.addEventListener('click', fetchCollection);
collectionUrlInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') fetchCollection();
});
document.getElementById('collection-close-btn')?.addEventListener('click', closeCollectionModal);
collectionModal?.addEventListener('click', (e) => {
  if (e.target === collectionModal) closeCollectionModal();
});

// ===== Drag Move =====

function moveMod(mod, targetCatId, beforeFilename, skipRender) {
  if (!skipRender) pushUndo();
  // Duplicate copies share a filename and therefore a column.
  for (const m of mods) {
    if (m.filename === mod.filename) m.category = targetCatId;
  }
  modCategories[mod.filename] = targetCatId === UNCATEGORIZED ? undefined : targetCatId;
  if (targetCatId === UNCATEGORIZED) delete modCategories[mod.filename];

  // Remove from all order lists
  for (const key of Object.keys(modOrders)) {
    modOrders[key] = (modOrders[key] || []).filter((f) => f !== mod.filename);
  }

  // Insert into target
  if (!modOrders[targetCatId]) modOrders[targetCatId] = [];
  const targetList = modOrders[targetCatId];

  if (beforeFilename) {
    const idx = targetList.indexOf(beforeFilename);
    if (idx >= 0) {
      targetList.splice(idx, 0, mod.filename);
    } else {
      targetList.push(mod.filename);
    }
  } else {
    targetList.push(mod.filename);
  }

  justMovedMods.add(mod.filename);
  if (!skipRender) {
    syncModCategories();
    persistConfig();
    renderColumns();
  }
}

// ===== Active/Inactive Toggle =====

// Put `mod` directly before/after another mod for conflict resolution. Moving
// across categories is allowed; the status message names the target.
function moveModRelativeTo(mod, otherFilename, after) {
  const other = mods.find((m) => m.filename === otherFilename && !m.shadowed)
    || mods.find((m) => m.filename === otherFilename);
  if (!other || other.filename === mod.filename) return;

  pushUndo();
  for (const m of mods) {
    if (m.filename === mod.filename) m.category = other.category;
  }
  if (other.category === UNCATEGORIZED) delete modCategories[mod.filename];
  else modCategories[mod.filename] = other.category;

  for (const key of Object.keys(modOrders)) {
    modOrders[key] = (modOrders[key] || []).filter((f) => f !== mod.filename);
  }
  const list = modOrders[other.category] || (modOrders[other.category] = []);
  const idx = list.indexOf(other.filename);
  const insert = idx >= 0 ? idx + (after ? 1 : 0) : list.length;
  list.splice(insert, 0, mod.filename);

  conflictsStale = true;
  syncModCategories();
  persistConfig();
  renderColumns();
  renderConflictsTab();
  setStatus(t('status.conflictOrderAdjusted', {
    name: mod.displayName,
    other: other.displayName,
  }), 'success');
}

function toggleModActive(mod) {
  pushUndo();
  setModActive(mod.filename, !mod.active);
  syncModCategories();
  persistConfig();
  renderColumns();
}

// ===== Context Menu =====

function clampMenuPosition(menu, x, y) {
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;
  if (x + w > window.innerWidth) x = window.innerWidth - w - 4;
  if (y + h > window.innerHeight) y = window.innerHeight - h - 4;
  if (x < 0) x = 4;
  if (y < 0) y = 4;
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
}

function showContextMenu(x, y, catId) {
  hideContextMenu();
  contextTarget = catId;
  const vis = window.BeepSelection.getColumnMenuVisibility(catId, UNCATEGORIZED);
  const toggleAction = (action, show) => {
    const el = contextMenu.querySelector(`[data-action="${action}"]`);
    if (el) el.classList.toggle('hidden', !show);
  };
  toggleAction('rename', vis.rename);
  toggleAction('color', vis.color);
  toggleAction('enable-all', vis.enableAll);
  toggleAction('disable-all', vis.disableAll);
  toggleAction('select-all', vis.selectAll);
  toggleAction('quick-sort', vis.quickSort);
  toggleAction('move-earlier', vis.moveEarlier);
  toggleAction('move-later', vis.moveLater);
  toggleAction('delete', vis.deleteCat);
  contextMenu.querySelectorAll('[data-cat-only="1"]').forEach((el) => {
    el.classList.toggle('hidden', !vis.showCatSeparators);
  });
  clampMenuPosition(contextMenu, x, y);
}

const modContextMenu = document.getElementById('mod-context-menu');
const modContextCategories = document.getElementById('mod-context-categories');
let modContextTarget = null;

function hideContextMenu() {
  contextMenu.classList.add('hidden');
  modContextMenu.classList.add('hidden');
  contextTarget = null;
  modContextTarget = null;
}

document.getElementById('mod-context-enable').addEventListener('click', () => {
  const targets = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  hideContextMenu();
  setModsActiveBulk(targets, true);
});

document.getElementById('mod-context-disable').addEventListener('click', () => {
  const targets = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  hideContextMenu();
  setModsActiveBulk(targets, false);
});

document.getElementById('mod-context-ignore')?.addEventListener('click', () => {
  const targets = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  hideContextMenu();
  setModsIgnoredBulk(targets, true);
});

document.getElementById('mod-context-unignore')?.addEventListener('click', () => {
  const targets = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  hideContextMenu();
  setModsIgnoredBulk(targets, false);
});

document.getElementById('mod-context-clear-selection').addEventListener('click', () => {
  hideContextMenu();
  clearMultiSelection();
});

document.getElementById('mod-context-open-folder').addEventListener('click', () => {
  if (modContextTarget && modContextTarget.filePath) {
    window.api.showInFolder(modContextTarget.filePath);
  }
  hideContextMenu();
});

document.getElementById('mod-context-unsubscribe-workshop')?.addEventListener('click', async () => {
  const bulkMods = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  const targets = bulkMods.filter((m) => m.source === 'steam' && m.workshopId);
  hideContextMenu();
  if (targets.length === 0 || typeof window.api?.unsubscribeWorkshopItems !== 'function') return;
  const label = targets.length === 1
    ? (targets[0].displayName || targets[0].filename)
    : `${targets.length} 个 Steam 工坊模组`;
  if (!confirm(t('collection.unsubscribeConfirm', { name: label }))) return;
  const ids = targets.map((m) => String(m.workshopId));
  setStatus(t('collection.unsubscribing'));
  try {
    const res = await window.api.unsubscribeWorkshopItems(config.gamePath, ids);
    if (res && res.ok) {
      const count = Array.isArray(res.submittedIds) ? res.submittedIds.length : ids.length;
      setStatus(t('collection.unsubscribeSuccess', { count, ms: res.elapsedMs ?? 0 }));
    } else {
      setStatus(t('collection.ugcFailed', { error: formatUgcError(res) }), 'error');
    }
  } catch (err) {
    setStatus(t('collection.ugcFailed', { error: err.message || String(err) }), 'error');
  }
});

document.getElementById('mod-context-create-links').addEventListener('click', async () => {
  const bulkMods = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  const targetIsIgnored = bulkMods.length > 0 && bulkMods.every((m) => ignoredMods.has(m.filename));
  hideContextMenu();
  if (targetIsIgnored) return;
  if (bulkMods.length === 0) return;

  setStatus(t('status.creatingLinks', { count: steamMods.length }));
  try {
    const result = await window.api.createModLinks({
      gamePath: config.gamePath,
      mods: steamMods.map(m => ({ filename: m.filename, filePath: m.filePath }))
    });
    await applyCreateLinksResult(result);
  } catch (err) {
    setStatus(t('status.linkError', { error: err.message }), 'error');
  }
});

document.getElementById('mod-context-remove-links').addEventListener('click', async () => {
  const bulkMods = (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename))
    ? getSelectedPrimaryMods()
    : (modContextTarget ? [modContextTarget] : []);
  const steamMods = bulkMods.filter(m => m.source === 'steam' && !m.shadowed && linkedMods.has(m.filename));
  hideContextMenu();
  if (steamMods.length === 0) return;

  setStatus(t('status.removingLinks', { count: steamMods.length }));
  try {
    const result = await window.api.removeModLinks({
      gamePath: config.gamePath,
      mods: steamMods.map(m => ({ filename: m.filename, filePath: m.filePath }))
    });
    for (const fn of result.removed) {
      linkedMods.delete(fn);
      reKenshiJunctionMods.delete(fn);
    }
    renderColumns();
    updateHealthBadge();
    if (result.errors.length > 0) {
      setStatus(t('status.unlinksPartial', { count: result.removed.length, errors: result.errors.length }), 'error');
    } else {
      setStatus(t('status.linksRemoved', { count: result.removed.length }), 'success');
    }
  } catch (err) {
    setStatus(t('status.linkError', { error: err.message }), 'error');
  }
});

// Send to # — reposition mod to a global load order position
const sendToEl = document.getElementById('mod-context-send-to');
sendToEl.addEventListener('click', (e) => e.stopPropagation());
sendToEl.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const input = e.target;
  const pos = parseInt(input.value, 10);
  if (!modContextTarget || Number.isNaN(pos)) return;

  const mod = modContextTarget;

  // Build global ordered list of active primary mods (same order as renderColumns)
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const allCats = [...sorted, { id: UNCATEGORIZED, name: 'Uncategorized', color: '#555' }];
  const globalList = []; // { filename, category }
  for (const cat of allCats) {
    for (const m of getModsForCategory(cat.id)) {
      if (isActiveSlot(m)) globalList.push({ filename: m.filename, category: cat.id });
    }
  }

  const placement = window.BeepSelection.computeSendToInsertion(globalList, mod.filename, pos);
  if (placement.empty) {
    setStatus(t('status.noActiveForSendTo'), 'info');
    hideContextMenu();
    return;
  }
  if (!placement.ok) return;

  pushUndo();
  moveMod(mod, placement.targetCategory, placement.insertBeforeFilename, true);
  syncModCategories();
  persistConfig();
  renderColumns();
  hideContextMenu();
});

function showModContextMenu(x, y, mod) {
  hideContextMenu();
  modContextTarget = mod;

  // Get all selected mods for bulk actions
  const bulkMods = (selectedMods.size > 1 && selectedMods.has(mod.filename))
    ? getSelectedPrimaryMods()
    : [mod];

  // Enable / Disable / Ignore / Clear Selection / Single-mod items
  const menuState = window.BeepSelection.getModMenuState(bulkMods);
  const allIgnored = bulkMods.length > 0 && bulkMods.every((m) => ignoredMods.has(m.filename));
  const enableItem = document.getElementById('mod-context-enable');
  const disableItem = document.getElementById('mod-context-disable');
  const toggleSep = document.getElementById('mod-context-toggle-separator');
  const openFolderItem = document.getElementById('mod-context-open-folder');
  const sendSep = document.getElementById('mod-context-send-sep');
  const sendRow = document.getElementById('mod-context-send-row');
  const moveLabel = modContextMenu.querySelector('[data-i18n="category.moveTo"]');
  const ignoreSep = document.getElementById('mod-context-ignore-sep');
  const ignoreItem = document.getElementById('mod-context-ignore');
  const unignoreItem = document.getElementById('mod-context-unignore');
  const clearSep = document.getElementById('mod-context-clear-sep');
  const clearItem = document.getElementById('mod-context-clear-selection');

  const showEnable = !allIgnored && menuState.showEnable;
  const showDisable = !allIgnored && menuState.showDisable;
  enableItem.classList.toggle('hidden', !showEnable);
  if (showEnable) {
    enableItem.textContent = menuState.isBulk
      ? t('context.enableSelectedCount', { count: menuState.enableCount })
      : t('context.enableMod');
  }
  disableItem.classList.toggle('hidden', !showDisable);
  if (showDisable) {
    disableItem.textContent = menuState.isBulk
      ? t('context.disableSelectedCount', { count: menuState.disableCount })
      : t('context.disableMod');
  }
  toggleSep.classList.toggle('hidden', !showEnable && !showDisable);
  openFolderItem.classList.toggle('hidden', !menuState.showSingleActions);
  sendSep.classList.toggle('hidden', allIgnored || !menuState.showSingleActions);
  sendRow.classList.toggle('hidden', allIgnored || !menuState.showSingleActions);
  if (moveLabel) {
    moveLabel.previousElementSibling?.classList.toggle('hidden', allIgnored);
    moveLabel.classList.toggle('hidden', allIgnored);
  }
  modContextCategories.classList.toggle('hidden', allIgnored);

  if (ignoreSep) ignoreSep.classList.toggle('hidden', false);
  if (ignoreItem) {
    ignoreItem.classList.toggle('hidden', allIgnored);
    ignoreItem.textContent = bulkMods.length > 1
      ? t('context.ignoreSelectedCount', { count: bulkMods.length })
      : t('context.ignoreMod');
  }
  if (unignoreItem) {
    unignoreItem.classList.toggle('hidden', !allIgnored);
    unignoreItem.textContent = bulkMods.length > 1
      ? t('context.unignoreSelectedCount', { count: bulkMods.length })
      : t('context.unignoreMod');
  }

  clearSep.classList.toggle('hidden', !menuState.showClearSelection);
  clearItem.classList.toggle('hidden', !menuState.showClearSelection);

  // Show/hide symlink & Steam Workshop unsubscribe options based on selection
  const linkSep = document.getElementById('mod-context-link-separator');
  const createLinksItem = document.getElementById('mod-context-create-links');
  const removeLinksItem = document.getElementById('mod-context-remove-links');
  const unsubWorkshopItem = document.getElementById('mod-context-unsubscribe-workshop');
  const steamInSelection = allIgnored ? [] : bulkMods.filter(m => m.source === 'steam' && !m.shadowed);
  const unlinkedSteam = steamInSelection.filter(m => !linkedMods.has(m.filename));
  const linkedSteam = steamInSelection.filter(m => linkedMods.has(m.filename));
  const unsubbableSteam = bulkMods.filter(m => m.source === 'steam' && m.workshopId);
  const canUnsubWorkshop = unsubbableSteam.length > 0 && typeof window.api?.unsubscribeWorkshopItems === 'function';

  if (steamInSelection.length > 0 || canUnsubWorkshop) {
    linkSep.classList.remove('hidden');
    if (unlinkedSteam.length > 0) {
      createLinksItem.classList.remove('hidden');
      createLinksItem.textContent = unlinkedSteam.length > 1
        ? t('context.createLinksCount', { count: unlinkedSteam.length })
        : t('context.createLinks');
    } else {
      createLinksItem.classList.add('hidden');
    }
    if (linkedSteam.length > 0) {
      removeLinksItem.classList.remove('hidden');
      removeLinksItem.textContent = linkedSteam.length > 1
        ? t('context.removeLinksCount', { count: linkedSteam.length })
        : t('context.removeLinks');
    } else {
      removeLinksItem.classList.add('hidden');
    }
    if (unsubWorkshopItem) {
      if (canUnsubWorkshop) {
        unsubWorkshopItem.classList.remove('hidden');
        unsubWorkshopItem.textContent = unsubbableSteam.length > 1
          ? t('context.unsubscribeWorkshopCount', { count: unsubbableSteam.length })
          : t('context.unsubscribeWorkshop');
      } else {
        unsubWorkshopItem.classList.add('hidden');
      }
    }
  } else {
    linkSep.classList.add('hidden');
    createLinksItem.classList.add('hidden');
    removeLinksItem.classList.add('hidden');
    if (unsubWorkshopItem) unsubWorkshopItem.classList.add('hidden');
  }

  // Send to # — show global load order position range
  const sendToInput = document.getElementById('mod-context-send-to');
  const sendToRange = document.getElementById('mod-context-send-range');
  const totalActive = activePrimaryMods().length;
  sendToInput.value = '';
  sendToInput.disabled = totalActive === 0;
  sendToInput.max = Math.max(1, totalActive);
  sendToInput.placeholder = totalActive > 0 ? '1' : '0';
  sendToRange.textContent = totalActive > 0 ? `(1–${totalActive})` : '(0)';

  // Build category list
  modContextCategories.innerHTML = '';

  // Show count header if bulk
  if (bulkMods.length > 1) {
    const header = document.createElement('div');
    header.className = 'context-item';
    header.style.cssText = 'color:#8ab4f8;font-weight:600;cursor:default;font-size:10px;';
    header.textContent = t('moveMods', { count: bulkMods.length });
    modContextCategories.appendChild(header);
  }

  const allCats = [...categories].sort((a, b) => a.order - b.order);
  allCats.push({ id: UNCATEGORIZED, name: 'Uncategorized', color: '#555' });

  for (const cat of allCats) {
    // For single mod, skip current category
    if (bulkMods.length === 1 && cat.id === mod.category) continue;
    const item = document.createElement('div');
    item.className = 'context-item';
    const dot = document.createElement('span');
    dot.className = 'context-cat-dot';
    dot.style.backgroundColor = cat.color;
    item.appendChild(dot);
    item.appendChild(document.createTextNode(categoryLabel(cat)));
    item.addEventListener('click', () => {
      moveModsBulkToCategory(bulkMods, cat.id);
      hideContextMenu();
    });
    modContextCategories.appendChild(item);
  }

  clampMenuPosition(modContextMenu, x, y);
}

document.addEventListener('click', hideContextMenu);
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('.column-header') && !e.target.closest('.mod-card')) {
    hideContextMenu();
  }
});

contextMenu.addEventListener('click', async (e) => {
  const action = e.target.dataset.action;
  if (!action || !contextTarget) return;

  if (action === 'enable-all' || action === 'disable-all') {
    const turnOn = action === 'enable-all';
    const colMods = mods.filter((m) => m.category === contextTarget);
    hideContextMenu();
    setModsActiveBulk(colMods, turnOn);
    return;
  } else if (action === 'select-all') {
    const targetCat = contextTarget;
    hideContextMenu();
    selectAllVisibleInCategory(targetCat);
    return;
  } else if (action === 'quick-sort') {
    hideContextMenu();
    openQuickSortModal();
    return;
  }

  const cat = categories.find((c) => c.id === contextTarget);
  if (!cat) return;

  if (action === 'rename') {
    hideContextMenu();
    const newName = await showInputModal(t('category.namePrompt'), cat.name);
    if (newName && newName.trim() && newName.trim() !== cat.name) {
      pushUndo();
      cat.name = newName.trim();
      syncModCategories();
      persistConfig();
      renderColumns();
    }
    return;
  } else if (action === 'color') {
    colorPicker.value = cat.color;
    colorPicker.dataset.catId = cat.id;
    colorPicker.click();
  } else if (action === 'move-earlier' || action === 'move-later') {
    const sorted = [...categories].sort((a, b) => a.order - b.order);
    const idx = sorted.findIndex((c) => c.id === cat.id);
    const swapIdx = idx + (action === 'move-earlier' ? -1 : 1);
    hideContextMenu();
    if (swapIdx < 0 || swapIdx >= sorted.length) return;
    pushUndo();
    const tmp = sorted[idx].order;
    sorted[idx].order = sorted[swapIdx].order;
    sorted[swapIdx].order = tmp;
    syncModCategories();
    persistConfig();
    renderColumns();
    return;
  } else if (action === 'delete') {
    // The confirmation lived on the column-header button that was removed in v1.3.5;
    // without it this menu entry deleted a category outright, moving every mod in it
    // back to Uncategorized.
    const confirmed = await showConfirmModal(
      t('confirm.deleteCategory', { name: categoryLabel(cat) }),
      true
    );
    if (!confirmed) { hideContextMenu(); return; }
    pushUndo();
    // Move all mods in this category to uncategorized
    for (const mod of mods) {
      if (mod.category === cat.id) {
        mod.category = UNCATEGORIZED;
        delete modCategories[mod.filename];
      }
    }
    categories = categories.filter((c) => c.id !== cat.id);
    delete modOrders[cat.id];
    // Reindex order
    categories.sort((a, b) => a.order - b.order).forEach((c, i) => c.order = i);
    syncModCategories();
    persistConfig();
    renderColumns();
  }

  hideContextMenu();
});

let colorUndoPending = false;
colorPicker.addEventListener('change', () => { colorUndoPending = false; });

colorPicker.addEventListener('input', () => {
  const catId = colorPicker.dataset.catId;
  const cat = categories.find((c) => c.id === catId);
  if (cat) {
    if (!colorUndoPending) {
      pushUndo();
      colorUndoPending = true;
    }
    cat.color = colorPicker.value;
    syncModCategories();
    persistConfig();
    renderColumns();
  }
});

// ===== Add Category =====

addCategoryBtn.addEventListener('click', () => {
  // Build position options for the select
  const sorted = [...categories].sort((a, b) => a.order - b.order);

  // Create a custom modal with name input + position select
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay dynamic-modal-overlay';

  const box = document.createElement('div');
  box.className = 'modal-box';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.style.minWidth = '320px';

  const title = document.createElement('div');
  title.className = 'modal-title';
  title.textContent = t('category.newTitle');

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'modal-input';
  nameInput.placeholder = t('category.namePlaceholder');
  nameInput.autocomplete = 'off';
  nameInput.style.marginBottom = '10px';

  const errorEl = document.createElement('div');
  errorEl.className = 'modal-error hidden';
  errorEl.style.marginBottom = '8px';

  const posLabel = document.createElement('div');
  posLabel.style.cssText = 'font-size:11px;color:#9a9aa8;margin-bottom:4px;';
  posLabel.textContent = t('category.loadBefore');

  const posSelect = document.createElement('select');
  posSelect.className = 'modal-input';
  posSelect.style.marginBottom = '10px';

  for (const cat of sorted) {
    const opt = document.createElement('option');
    opt.value = cat.id;
    opt.textContent = categoryLabel(cat);
    posSelect.appendChild(opt);
  }
  const endOpt = document.createElement('option');
  endOpt.value = '__end__';
  endOpt.textContent = t('category.atEnd');
  endOpt.selected = true;
  posSelect.appendChild(endOpt);

  const buttons = document.createElement('div');
  buttons.className = 'modal-buttons';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn';
  cancelBtn.textContent = t('modal.cancel');
  const okBtn = document.createElement('button');
  okBtn.className = 'btn btn-primary';
  okBtn.textContent = t('modal.ok');

  buttons.append(cancelBtn, okBtn);
  box.append(title, nameInput, errorEl, posLabel, posSelect, buttons);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  nameInput.focus();

  function onDocKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }

  function close() {
    document.removeEventListener('keydown', onDocKey);
    if (overlay.parentNode) document.body.removeChild(overlay);
    addCategoryBtn?.focus();
  }

  document.addEventListener('keydown', onDocKey);
  cancelBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  nameInput.addEventListener('input', () => {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  });

  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') okBtn.click();
  });

  okBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) {
      errorEl.textContent = t('category.emptyName');
      errorEl.classList.remove('hidden');
      nameInput.focus();
      return;
    }

    const posId = posSelect.value;
    const insertOrder = posId === '__end__' ? categories.length : categories.find((c) => c.id === posId)?.order ?? categories.length;

    pushUndo();
    for (const c of categories) {
      if (c.order >= insertOrder) c.order++;
    }

    const newCat = {
      id: generateId(),
      name,
      color: randomColor(),
      order: insertOrder,
    };
    categories.push(newCat);
    modOrders[newCat.id] = [];
    syncModCategories();
    persistConfig();
    renderColumns();
    close();
  });
});

// ===== Reset Categories =====

const resetCategoriesBtn = document.getElementById('reset-categories-btn');
resetCategoriesBtn.addEventListener('click', async () => {
  const confirmed = await showConfirmModal(t('confirm.resetCategories'), true);
  if (!confirmed) return;

  pushUndo();
  // Move all mods to uncategorized
  for (const mod of mods) {
    mod.category = UNCATEGORIZED;
  }
  modCategories = {};
  modOrders = {};

  // Rebuild defaults
  categories = DEFAULT_CATEGORIES.map((def, i) => ({
    id: generateId(),
    name: def.name,
    color: def.color,
    order: i,
  }));

  syncModCategories();
  persistConfig();
  renderColumns();
  setStatus(t('status.categoriesReset'), 'success');
});

// ===== Detail Panel Tabs =====

const tabDetails = document.getElementById('tab-details');
const tabModpage = document.getElementById('tab-modpage');
const tabTutorial = document.getElementById('tab-tutorial');
const tabConflicts = document.getElementById('tab-conflicts');
const tabGuide = document.getElementById('tab-guide');
const tabPacks = document.getElementById('tab-packs');
const tabWorkshop = document.getElementById('tab-workshop');
const detailView = document.getElementById('detail-view');
const modpageView = document.getElementById('modpage-view');
const modpageEmpty = document.getElementById('modpage-empty');
const tutorialView = document.getElementById('tutorial-view');
const conflictsView = document.getElementById('conflicts-view');
const guideView = document.getElementById('guide-view');
const packsView = document.getElementById('packs-view');
const workshopView = document.getElementById('workshop-view');

function syncModpageState() {
  const modpageActive = tabModpage.classList.contains('active');
  if (selectedMod && selectedMod.url) {
    if (modpageActive) modpageView.src = selectedMod.url;
    modpageView.classList.toggle('hidden', !modpageActive);
    modpageEmpty?.classList.add('hidden');
  } else {
    modpageView.src = 'about:blank';
    modpageView.classList.add('hidden');
    if (modpageEmpty) {
      modpageEmpty.textContent = t('detail.noModPage');
      modpageEmpty.classList.toggle('hidden', !modpageActive);
    }
  }
}

function switchTab(activeTab) {
  const tabs = [tabDetails, tabModpage, tabTutorial, tabConflicts, tabGuide, tabPacks, tabWorkshop];
  const views = [detailView, modpageView, tutorialView, conflictsView, guideView, packsView, workshopView];
  tabs.forEach((tabEl, i) => {
    const selected = tabEl === activeTab;
    tabEl.classList.toggle('active', selected);
    tabEl.setAttribute('aria-selected', String(selected));
    views[i].classList.toggle('hidden', !selected);
  });
  if (activeTab === tabModpage) {
    syncModpageState();
  } else {
    modpageEmpty?.classList.add('hidden');
  }
}

tabDetails.addEventListener('click', () => switchTab(tabDetails));
tabTutorial.addEventListener('click', () => switchTab(tabTutorial));
tabGuide.addEventListener('click', () => switchTab(tabGuide));
tabModpage.addEventListener('click', () => {
  switchTab(tabModpage);
});
tabConflicts.addEventListener('click', () => {
  switchTab(tabConflicts);
  renderConflictsTab();
});

// Conflict focus toggle — dims non-conflicting mods
const conflictFocusCb = document.getElementById('conflict-focus-cb');
conflictFocusCb.addEventListener('change', () => {
  document.getElementById('category-columns').classList.toggle('conflict-focus-active', conflictFocusCb.checked);
  const pinnedPanel = document.getElementById('pinned-uncat-panel');
  pinnedPanel.classList.toggle('conflict-focus-active', conflictFocusCb.checked);
});
tabPacks.addEventListener('click', () => {
  switchTab(tabPacks);
  refreshPacksList();
});
tabWorkshop.addEventListener('click', () => switchTab(tabWorkshop));

// ===== Mod Packs =====

const savePackBtn = document.getElementById('save-pack-btn');
const packsList = document.getElementById('packs-list');

savePackBtn.addEventListener('click', async () => {
  const name = await showInputModal(t('packs.savePrompt'), '');
  if (!name || !name.trim()) return;

  const pack = {
    name: name.trim(),
    savedAt: new Date().toISOString(),
    categories: JSON.parse(JSON.stringify(categories)),
    modCategories: { ...modCategories },
    modOrders: JSON.parse(JSON.stringify(modOrders)),
    modNotes: { ...modNotes },
    activeMods: activePrimaryMods().map((m) => m.filename),
  };

  await window.api.savePack(pack);
  setStatus(t('status.packSaved', { name: pack.name }), 'success');
  refreshPacksList();
});

async function refreshPacksList() {
  const packs = await window.api.getPacks();
  packsList.innerHTML = '';

  if (packs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'detail-placeholder';
    empty.textContent = t('packs.noPacks');
    empty.style.marginTop = '20px';
    packsList.appendChild(empty);
    return;
  }

  for (const pack of packs) {
    const item = document.createElement('div');
    item.className = 'pack-item';

    const info = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.className = 'pack-name';
    nameEl.textContent = pack.name;
    const meta = document.createElement('div');
    meta.className = 'pack-meta';
    const date = new Date(pack.savedAt);
    meta.textContent = t('packs.meta', {
      count: pack.activeMods?.length || 0,
      date: date.toLocaleDateString(),
    });
    info.append(nameEl, meta);

    const actions = document.createElement('div');
    actions.className = 'pack-actions';

    const loadBtn = document.createElement('button');
    loadBtn.className = 'btn';
    loadBtn.textContent = t('packs.load');
    loadBtn.addEventListener('click', async () => {
      const confirmed = await showConfirmModal(t('confirm.loadPack', { name: pack.name }), true);
      if (!confirmed) return;
      applyPack(pack);
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-danger-subtle';
    delBtn.textContent = t('packs.del');
    delBtn.addEventListener('click', async () => {
      const confirmed = await showConfirmModal(t('confirm.deletePack', { name: pack.name }), true);
      if (!confirmed) return;
      await window.api.deletePack(pack.name);
      refreshPacksList();
      setStatus(t('status.packDeleted', { name: pack.name }), 'success');
    });

    actions.append(loadBtn, delBtn);
    item.append(info, actions);
    packsList.appendChild(item);
  }
}

async function applyPack(pack) {
  pushUndo();
  // Restore categories, orders, and notes
  categories = cloneJson(pack.categories || []);
  modCategories = { ...(pack.modCategories || {}) };
  modOrders = cloneJson(pack.modOrders || {});
  if (pack.modNotes && typeof pack.modNotes === 'object') {
    modNotes = { ...pack.modNotes };
  }

  // Restore active/inactive state
  const activeSet = new Set(pack.activeMods || []);
  for (const mod of mods) {
    mod.active = activeSet.has(mod.filename);
  }

  conflictData = null;
  conflictsStale = false;
  applyCategoriesToMods();
  sanitizeModOrders();
  syncModCategories();
  await persistConfig();
  renderColumns();

  setStatus(t('status.packLoaded', { name: pack.name }), 'success');
}

// ===== AI Sort =====

const aiExportModal = document.getElementById('ai-export-modal');
const aiImportModal = document.getElementById('ai-import-modal');
let activeAiImportClose = null;
const aiExportBtn = document.getElementById('ai-export-btn');
const aiImportBtn = document.getElementById('ai-import-btn');

function getWorkshopId(mod) {
  const parts = mod.filePath.replace(/\\/g, '/').split('/');
  const contentIdx = parts.indexOf('content');
  if (contentIdx >= 0 && contentIdx + 2 < parts.length) {
    return parts[contentIdx + 2];
  }
  return null;
}

const BATCH_SIZE = 50;
const SPLIT_MAX_BYTES = 50 * 1024;

function showExportChoiceModal() {
  return new Promise((resolve) => {
    const overlay = document.getElementById('ai-export-modal');
    const uncatBtn = document.getElementById('ai-export-uncat');
    const uncatCompactBtn = document.getElementById('ai-export-uncat-compact');
    const compactBtn = document.getElementById('ai-export-compact');
    const allBtn = document.getElementById('ai-export-all');
    const splitBtn = document.getElementById('ai-export-split');
    const cancelBtn = document.getElementById('ai-export-cancel');
    const warning = document.getElementById('ai-export-warning');

    const activeMods = activePrimaryMods();
    const uncatCount = activeMods.filter((m) => m.category === UNCATEGORIZED).length;
    const sortedCount = activeMods.length - uncatCount;
    const modsToSort = uncatCount > 0 ? uncatCount : activeMods.length;
    const batchCount = Math.max(1, Math.ceil(activeMods.length / BATCH_SIZE));

    const uncatCountEl = document.getElementById('ai-export-uncat-count');
    const noUncat = uncatCount === 0;
    if (noUncat) {
      uncatCountEl.textContent = t('aiExport.countUncatEmpty', { sorted: sortedCount });
      uncatBtn.classList.remove('export-not-recommended');
      uncatBtn.classList.add('is-disabled');
      uncatCompactBtn.classList.add('is-disabled');
      document.getElementById('ai-export-uncat-compact-count').textContent =
        t('aiExport.countUncatEmpty', { sorted: sortedCount });
    } else {
      uncatBtn.classList.remove('is-disabled');
      uncatCompactBtn.classList.remove('is-disabled');
      if (uncatCount > 50) {
        uncatCountEl.textContent = t('aiExport.countUncatNotRec', { count: uncatCount });
        uncatBtn.classList.add('export-not-recommended');
      } else {
        uncatCountEl.textContent = t('aiExport.countUncat', { count: uncatCount, sorted: sortedCount });
        uncatBtn.classList.remove('export-not-recommended');
      }
      document.getElementById('ai-export-uncat-compact-count').textContent =
        t('aiExport.countUncatCompact', { count: uncatCount });
    }
    document.getElementById('ai-export-compact-count').textContent =
      t('aiExport.countCompact', { count: activeMods.length });
    document.getElementById('ai-export-all-count').textContent =
      t('aiExport.countAll', { count: activeMods.length });
    document.getElementById('ai-export-split-count').textContent =
      t('aiExport.countSplit', { count: activeMods.length });

    if (modsToSort > 100) {
      warning.classList.remove('hidden');
    } else {
      warning.classList.add('hidden');
    }

    overlay.classList.remove('hidden');

    function cleanup() {
      overlay.classList.add('hidden');
      uncatBtn.removeEventListener('click', onUncat);
      uncatCompactBtn.removeEventListener('click', onUncatCompact);
      compactBtn.removeEventListener('click', onCompact);
      allBtn.removeEventListener('click', onAll);
      splitBtn.removeEventListener('click', onSplit);
      uncatBtn.removeEventListener('keydown', onCardKey);
      uncatCompactBtn.removeEventListener('keydown', onCardKey);
      compactBtn.removeEventListener('keydown', onCardKey);
      allBtn.removeEventListener('keydown', onCardKey);
      splitBtn.removeEventListener('keydown', onCardKey);
      cancelBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
    }

    function onUncat() { if (!noUncat) { cleanup(); resolve('uncategorized'); } }
    function onUncatCompact() { if (!noUncat) { cleanup(); resolve('uncategorized-compact'); } }
    function onCompact() { cleanup(); resolve('compact'); }
    function onAll() { cleanup(); resolve('all'); }
    function onSplit() { cleanup(); resolve('split'); }
    function onCancel() { cleanup(); resolve(null); }
    function onBackdrop(e) { if (e.target === overlay) onCancel(); }
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }
    function onCardKey(e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.currentTarget.click();
      }
    }

    uncatBtn.addEventListener('click', onUncat);
    uncatCompactBtn.addEventListener('click', onUncatCompact);
    compactBtn.addEventListener('click', onCompact);
    allBtn.addEventListener('click', onAll);
    splitBtn.addEventListener('click', onSplit);
    uncatBtn.addEventListener('keydown', onCardKey);
    uncatCompactBtn.addEventListener('keydown', onCardKey);
    compactBtn.addEventListener('keydown', onCardKey);
    allBtn.addEventListener('keydown', onCardKey);
    splitBtn.addEventListener('keydown', onCardKey);
    cancelBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}

// ===== Quick Sort (Tags, Keywords & Dependency Rules) =====

const quickSortModal = document.getElementById('quick-sort-modal');
const quickSortSummary = document.getElementById('quick-sort-summary');
const quickSortBody = document.getElementById('quick-sort-body');
const quickSortCancelBtn = document.getElementById('quick-sort-cancel-btn');
const quickSortApplyBtn = document.getElementById('quick-sort-apply-btn');
const quickSortMenuBtn = document.getElementById('quick-sort-btn');

let quickSortPending = null;

function closeQuickSortModal() {
  quickSortPending = null;
  quickSortModal?.classList.add('hidden');
}

quickSortCancelBtn?.addEventListener('click', closeQuickSortModal);
quickSortModal?.addEventListener('click', (e) => {
  if (e.target === quickSortModal) closeQuickSortModal();
});

quickSortMenuBtn?.addEventListener('click', () => {
  closeDropdowns();
  openQuickSortModal();
});

async function openQuickSortModal() {
  if (!quickSortModal || !window.BeepQuickSort) return;
  const allUncat = window.BeepSelection.dedupePrimaryMods(
    mods.filter((m) => (m.category || UNCATEGORIZED) === UNCATEGORIZED && !m.shadowed && !ignoredMods.has(m.filename)),
  );
  const activeUncat = allUncat.filter((m) => m.active);
  const targetMods = activeUncat.length > 0 ? activeUncat : allUncat;

  if (targetMods.length === 0) {
    setStatus(t('status.allSorted'), 'success');
    return;
  }

  quickSortPending = null;
  quickSortSummary.textContent = t('quickSort.fetching');
  quickSortBody.innerHTML = '';
  quickSortApplyBtn.disabled = true;
  quickSortModal.classList.remove('hidden');

  const workshopIds = [...new Set(
    targetMods.filter((m) => m.source === 'steam').map(getWorkshopId).filter(Boolean),
  )];
  let workshopDetails = {};
  if (workshopIds.length > 0 && window.api?.fetchWorkshopDetails) {
    try {
      workshopDetails = await window.api.fetchWorkshopDetails(workshopIds);
    } catch {
      workshopDetails = {};
    }
  }

  ensureDefaultCategories();
  const plan = window.BeepQuickSort.classifyModsForQuickSort(
    targetMods,
    categories,
    workshopDetails || {},
    mods,
  );
  quickSortPending = plan;
  quickSortBody.innerHTML = '';

  quickSortSummary.textContent = t('quickSort.summary', {
    matched: plan.matched.length,
    total: targetMods.length,
    unmatched: plan.unmatched.length,
  });

  if (plan.matched.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'health-empty';
    empty.textContent = t('quickSort.noneMatched');
    quickSortBody.appendChild(empty);
  } else {
    quickSortApplyBtn.disabled = false;
    for (const item of plan.matched) {
      const row = document.createElement('label');
      row.className = 'quick-sort-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.dataset.filename = item.filename;

      const name = document.createElement('span');
      name.className = 'quick-sort-name';
      name.textContent = item.displayName;
      name.title = item.filename;

      const arrow = document.createElement('span');
      arrow.className = 'quick-sort-arrow';
      arrow.textContent = '\u2192';

      const catBadge = document.createElement('span');
      catBadge.className = 'quick-sort-cat';
      const catObj = categories.find((c) => c.id === item.targetCatId);
      catBadge.textContent = catObj ? categoryLabel(catObj) : item.targetCatName;

      const reason = document.createElement('span');
      reason.className = 'quick-sort-reason';
      const reasonKey = item.reasonType === 'tag'
        ? 'quickSort.reasonTag'
        : item.reasonType === 'dependency'
          ? 'quickSort.reasonDependency'
          : 'quickSort.reasonKeyword';
      reason.textContent = t(reasonKey, { value: item.reasonDetail });

      row.append(cb, name, arrow, catBadge, reason);
      quickSortBody.appendChild(row);
    }
  }

  if (plan.unmatched.length > 0) {
    const unTitle = document.createElement('div');
    unTitle.className = 'quick-sort-unmatched-title';
    unTitle.textContent = t('quickSort.unmatchedTitle', { count: plan.unmatched.length });
    quickSortBody.appendChild(unTitle);
    for (const u of plan.unmatched) {
      const row = document.createElement('div');
      row.className = 'quick-sort-row';
      const name = document.createElement('span');
      name.className = 'quick-sort-name';
      name.textContent = u.displayName;
      name.title = u.filename;
      row.appendChild(name);
      quickSortBody.appendChild(row);
    }
  }
}

quickSortApplyBtn?.addEventListener('click', () => {
  if (!quickSortPending) return;
  const checked = new Set(
    [...quickSortBody.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.dataset.filename),
  );
  const items = quickSortPending.matched.filter((item) => checked.has(item.filename));
  closeQuickSortModal();
  if (items.length === 0) {
    setStatus(t('status.quickSortNone'), 'info');
    return;
  }

  pushUndo();
  let moved = 0;
  for (const item of items) {
    const mod = mods.find((m) => m.filename === item.filename && !m.shadowed)
      || mods.find((m) => m.filename === item.filename);
    if (mod) {
      moveMod(mod, item.targetCatId, null, true);
      moved += 1;
    }
  }
  syncModCategories();
  persistConfig();
  renderColumns();
  setStatus(t('status.quickSorted', { count: moved }), 'success');
});

function buildPromptHeader(catNames, expectedCount, endMarker) {
  let h = '';
  h += '=== MANDATORY COMPLETENESS CHECK (READ THIS FIRST!) ===\n';
  h += `This prompt contains EXACTLY ${expectedCount} mods to sort and MUST end with this exact marker line:\n`;
  h += `${endMarker}\n\n`;
  h += 'BEFORE doing ANY sorting, you MUST verify BOTH:\n';
  h += `1. You can see the exact end marker line "${endMarker}" at the bottom of this input.\n`;
  h += `2. The last mod index reaches ${expectedCount} (of ${expectedCount}) and you actually received all ${expectedCount} mods.\n\n`;
  h += `IF the end marker is missing OR you received fewer than ${expectedCount} mods:\n`;
  h += '- DO NOT output a partial sorted list.\n';
  h += `- STOP immediately and tell the user directly (in the user's language) that the input was truncated / read incompletely (state how many mods you actually received out of ${expectedCount}), and advise them to use "Split into Batches" / "Compact" mode or upload the file as an attachment.\n`;
  h += '========================================================\n\n';
  h += 'I need you to sort my Kenshi mods into the correct load order categories.\n\n';
  h += 'Use this load order guide as reference:\n';
  h += 'https://steamcommunity.com/sharedfiles/filedetails/?id=1850250979\n\n';
  h += 'When the input is COMPLETE, reply with ONLY the sorted list using this exact format — nothing else:\n\n';
  h += '[Category Name]\n';
  h += 'filename.mod\n\n';
  h += '[Next Category]\n';
  h += 'anothermod.mod\n\n';
  h += 'Important (when input is complete):\n';
  h += '- Start your reply with [ — no intro text, nothing before it\n';
  h += '- End your reply with the last .mod filename — no notes after it\n';
  h += '- No markdown, no code blocks, no commentary, no reasoning\n';
  h += '- Use the exact filenames I provide (case-sensitive, with .mod)\n';
  h += '- Use the exact category names in square brackets\n';
  h += `- Every one of the ${expectedCount} mods to sort must appear exactly once\n`;
  h += '- Include empty categories too (just the [Header])\n';
  h += '- Put anything you are unsure about in [Uncategorized]\n\n';
  h += 'My categories in load order:\n';
  h += catNames.map((n) => `  ${n}`).join('\n');
  h += '\n\n';
  return h;
}

function toonCell(val) {
  return String(val ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

function buildToonTable(name, columns, rows) {
  if (!rows || rows.length === 0) return '';
  let out = `${name}[${rows.length}\t]{${columns.join('\t')}}:\n`;
  for (const row of rows) {
    out += '  ' + row.map(toonCell).join('\t') + '\n';
  }
  return out;
}

function stripBbcodeLossless(raw) {
  if (!raw) return '';
  let text = String(raw);
  // Drop [img]...[/img] blocks completely
  text = text.replace(/\[img\][\s\S]*?\[\/img\]/gi, '');
  // Keep readable link text from [url=...]text[/url]
  text = text.replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, '$1');
  // Strip remaining BBCode tags without dropping text content
  text = text.replace(/\[\/?[a-z*][^\]]*\]/gi, '');
  // Normalize whitespace only (no truncation, no section removal)
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const LOAD_ORDER_HINT_RE = /\b(?:load\s*order|load\s*(?:after|before|below|above)|put\s*(?:below|above|under|after|before)|at\s+the\s+(?:bottom|top)|incompatib\w*|compatib\w*|conflict\w*|patch(?:es)?|require[sd]?|depend(?:s|enc\w*)?|overhaul)\b|(?:加载顺序|排序|置于.*(?:下|上|后|前)|放在.*(?:下|上|后|前)|兼容|冲突|前置|依赖|补丁)/i;

function compactDescriptionWithHints(raw, maxLen = 240) {
  const clean = stripBbcodeLossless(raw);
  if (!clean) return '';
  const flat = clean.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (flat.length <= maxLen) return flat;

  // Preserve load-order / compatibility / dependency sentences before truncating
  const lines = clean.split(/\n+/).map((l) => l.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(Boolean);
  const hints = [];
  let hintLen = 0;
  for (const line of lines) {
    if (LOAD_ORDER_HINT_RE.test(line)) {
      const clipped = line.length > 120 ? line.slice(0, 120).trimEnd() + '...' : line;
      if (hintLen + clipped.length + 3 <= Math.floor(maxLen * 0.6)) {
        hints.push(clipped);
        hintLen += clipped.length + 3;
      }
    }
  }

  if (hints.length === 0) {
    return flat.slice(0, maxLen).trimEnd() + '...';
  }
  const hintBlock = `[Order/Compat: ${hints.join('; ')}]`;
  const remain = maxLen - hintBlock.length - 1;
  if (remain <= 30) {
    return hintBlock.slice(0, maxLen);
  }
  return `${flat.slice(0, remain).trimEnd()}... ${hintBlock}`;
}

function buildModEntry(mod, workshopDetails, index = null, total = null) {
  const numTag = (index != null && total != null) ? ` [${index}/${total}]` : '';
  let e = `=== MOD${numTag}: ${mod.displayName} ===\n`;
  e += `Filename: ${mod.filename}\n`;
  e += `Source: ${mod.source}\n`;
  if (mod.author) e += `Author: ${mod.author}\n`;
  let rawDesc = mod.description || '';
  const wid = getWorkshopId(mod);
  if (wid && workshopDetails[wid]) rawDesc = workshopDetails[wid].description || rawDesc;
  const desc = stripBbcodeLossless(rawDesc);
  if (desc) e += `\nDescription:\n${desc}\n`;
  e += '\n---\n\n';
  return e;
}

function buildCompactModTable(modList, workshopDetails, tableName = 'mods') {
  const rows = modList.map((mod, idx) => {
    const wid = getWorkshopId(mod);
    const detail = wid ? workshopDetails[wid] : null;
    const tags = detail?.tags?.length ? detail.tags.join('|') : '';
    const desc = compactDescriptionWithHints(detail?.description || mod.description || '', 240);
    return [idx + 1, mod.filename, tags, desc];
  });
  return buildToonTable(tableName, ['idx', 'file', 'tags', 'desc'], rows);
}

function buildPromptFooter(count, endMarker) {
  let f = '---\n\n';
  f += `That is all ${count} mods. Sort them into the categories above.\n\n`;
  f += 'IMPORTANT: I am pasting your response directly into a machine parser.\n';
  f += 'The parser reads ONLY lines matching [Category Name] and filename.mod — everything else is discarded.\n';
  f += 'So please just give me the clean sorted list with no other text.\n\n';
  f += `${endMarker}\n`;
  return f;
}

function buildCurrentSortSection(sortedCats) {
  let s = '=== MY CURRENT SORTED MODS (keep these in place) ===\n\n';
  for (const cat of sortedCats) {
    const catMods = getModsForCategory(cat.id).filter((m) => m.active);
    s += `[${cat.name}]\n`;
    for (const mod of catMods) s += `${mod.filename}\n`;
    s += '\n';
  }
  return s;
}

function buildConflictSummarySection(focusFilenames = null) {
  if (!conflictData || !conflictData.modConflicts) return '';
  const allConflicts = uniqueConflictList();
  if (allConflicts.length === 0) return '';

  const focusSet = focusFilenames ? new Set(focusFilenames) : null;

  // 1. Fully overridden ("dead") active mods
  const deadList = deadConflictMods().filter((fn) => !focusSet || focusSet.has(fn));

  // 2. Pairwise conflict aggregation: "a|b" -> { a, b, count, winsA, winsB, types }
  const pairMap = new Map();
  for (const c of allConflicts) {
    const involved = (c.allMods || []).map((m) => m.filename).filter(Boolean);
    if (involved.length < 2) continue;
    const winner = c.winner || involved[involved.length - 1];
    for (let i = 0; i < involved.length; i++) {
      for (let j = i + 1; j < involved.length; j++) {
        const x = involved[i];
        const y = involved[j];
        if (focusSet && !focusSet.has(x) && !focusSet.has(y)) continue;
        const [a, b] = x < y ? [x, y] : [y, x];
        const key = `${a}|${b}`;
        let entry = pairMap.get(key);
        if (!entry) {
          entry = { a, b, count: 0, winsA: 0, winsB: 0, types: new Set() };
          pairMap.set(key, entry);
        }
        entry.count += 1;
        if (winner === a) entry.winsA += 1;
        else if (winner === b) entry.winsB += 1;
        if (c.type) entry.types.add(c.type);
      }
    }
  }

  const pairs = [...pairMap.values()]
    .sort((p1, p2) => p2.count - p1.count)
    .slice(0, 60);

  if (deadList.length === 0 && pairs.length === 0) return '';

  let s = '=== DETECTED BINARY CONFLICTS (TOON tabular format, tab-delimited) ===\n';
  s += 'In Kenshi, mods loaded LATER overwrite earlier mods on overlapping records.\n';
  s += 'Rules: compatibility patches, fixes, and translations MUST load AFTER targets; move unintentionally dead mods AFTER their overriders.\n\n';

  if (deadList.length > 0) {
    const deadRows = deadList.slice(0, 25).map((fn) => {
      const winners = new Set();
      for (const c of conflictData.modConflicts[fn] || []) {
        if (c.winner && c.winner !== fn) winners.add(c.winner);
      }
      const total = (conflictData.modConflicts[fn] || []).length;
      return [fn, total, [...winners].slice(0, 4).join('|')];
    });
    s += buildToonTable('dead_mods', ['file', 'overridden', 'overwritten_by'], deadRows) + '\n';
  }

  if (pairs.length > 0) {
    const pairRows = pairs.map((p) => {
      const curWinner = p.winsA >= p.winsB ? p.a : p.b;
      const typeList = [...p.types].slice(0, 4).join('|');
      return [p.a, p.b, p.count, typeList, curWinner];
    });
    s += `# Top ${pairs.length} of ${pairMap.size} overlapping mod pairs:\n`;
    s += buildToonTable('conflicts', ['a', 'b', 'records', 'types', 'winner'], pairRows) + '\n';
  }

  return s;
}

let aiExportCancelId = 0;

function setAiExportProgress(stepText, detailText = '', onCancel = null) {
  let overlay = document.getElementById('ai-export-progress-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'ai-export-progress-overlay';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = 'var(--z-progress, 4000)';
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true" style="max-width:420px;text-align:center;padding:24px 28px;">
        <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:10px;">
          <span class="ai-export-spinner" style="width:18px;height:18px;border:2.5px solid rgba(255,255,255,0.2);border-top-color:var(--accent,#d4a03a);border-radius:50%;display:inline-block;animation:spin 0.8s linear infinite;"></span>
          <strong id="ai-export-progress-title" style="font-size:15px;"></strong>
        </div>
        <div id="ai-export-progress-detail" style="font-size:12.5px;color:var(--text-muted,#a0a4b0);line-height:1.5;margin-bottom:14px;"></div>
        <div class="modal-buttons" style="justify-content:center;margin-top:0;">
          <button type="button" id="ai-export-progress-cancel" class="btn"></button>
        </div>
      </div>`;
    if (!document.getElementById('ai-export-spinner-style')) {
      const st = document.createElement('style');
      st.id = 'ai-export-spinner-style';
      st.textContent = '@keyframes spin { to { transform: rotate(360deg); } }';
      document.head.appendChild(st);
    }
    document.body.appendChild(overlay);
  }
  const titleEl = document.getElementById('ai-export-progress-title');
  const detailEl = document.getElementById('ai-export-progress-detail');
  const cancelBtn = document.getElementById('ai-export-progress-cancel');
  if (titleEl) titleEl.textContent = stepText;
  if (detailEl) detailEl.textContent = detailText;
  if (cancelBtn) {
    cancelBtn.textContent = t('aiExport.skipOrCancel');
    cancelBtn.classList.toggle('hidden', typeof onCancel !== 'function');
    cancelBtn.onclick = typeof onCancel === 'function' ? onCancel : null;
  }
  overlay.classList.remove('hidden');
}

function hideAiExportProgress() {
  const overlay = document.getElementById('ai-export-progress-overlay');
  if (overlay) overlay.classList.add('hidden');
}

aiExportBtn.addEventListener('click', async () => {
  const activeMods = activePrimaryMods();
  if (activeMods.length === 0) {
    setStatus(t('status.noModsExport'), 'error');
    return;
  }

  const choice = await showExportChoiceModal();
  if (!choice) return;

  const uncatMods = activeMods.filter((m) => m.category === UNCATEGORIZED);
  const sortedCats = [...categories].sort((a, b) => a.order - b.order);
  // Decouple AI Sort from single-column linear collection profiles: fall back to
  // the built-in 12 standard Kenshi categories so AI always has real targets.
  const catNames = sortedCats.length <= 1
    ? DEFAULT_CATEGORIES.map((c) => c.name)
    : sortedCats.map((c) => c.name);
  catNames.push('Uncategorized');

  const isUncatMode = choice === 'uncategorized' || choice === 'uncategorized-compact';
  if (isUncatMode && uncatMods.length === 0) {
    setStatus(t('status.allSorted'), 'success');
    return;
  }

  const modsToDescribe = (choice === 'all' || choice === 'compact' || choice === 'split') ? activeMods : uncatMods;
  const origBtnText = aiExportBtn.textContent;
  const runId = ++aiExportCancelId;
  const isCancelled = () => aiExportCancelId !== runId;
  const cancelExport = () => {
    aiExportCancelId++;
    hideAiExportProgress();
    setStatus(t('status.exportCancelled'));
  };

  aiExportBtn.disabled = true;
  aiExportBtn.dataset.busy = '1';
  aiExportBtn.textContent = t('aiExport.exporting');

  try {
    // Step 1: Ensure fresh binary conflict data so AI can make informed conflict-resolution decisions.
    if (!conflictData || conflictsStale) {
      const scanMsg = t('aiExport.step1Title');
      setBusy(scanMsg);
      setAiExportProgress(
        scanMsg,
        t('aiExport.step1Detail', { count: activeMods.length }),
        cancelExport,
      );
      try {
        await runConflictCheck();
      } catch {
        // Non-fatal: still allow AI prompt export if conflict scan fails or is cancelled.
      }
      if (isCancelled()) return;
    }

    const workshopIds = modsToDescribe
      .filter((m) => m.source === 'steam')
      .map(getWorkshopId)
      .filter(Boolean);

    // Step 2: Fetch Steam Workshop descriptions (runConflictCheck clears busy on finish, so re-assert it here).
    let workshopDetails = {};
    if (workshopIds.length > 0) {
      const fetchMsg = t('aiExport.step2Title', { count: workshopIds.length });
      setBusy(fetchMsg);
      setAiExportProgress(
        fetchMsg,
        t('aiExport.step2Detail'),
        cancelExport,
      );
      workshopDetails = await window.api.fetchWorkshopDetails(workshopIds);
      if (isCancelled()) return;
    }

    // Step 3: Build content
    const buildMsg = t('aiExport.step3Title');
    setBusy(buildMsg);
    setAiExportProgress(buildMsg, t('aiExport.step3Detail'), cancelExport);

  if (choice === 'split') {
    // === SPLIT MODE — dedicated folder containing <=50 KB batch files ===
    const encoder = new TextEncoder();
    const byteLen = (str) => encoder.encode(str).length;
    // Reserve ~6 KB for prompt header, conflict table, and footer so each final file stays <= ~50 KB
    const maxBodyBytes = Math.max(12 * 1024, SPLIT_MAX_BYTES - 6 * 1024);

    const batches = [];
    let currentBatch = [];
    let currentBytes = 0;
    for (const mod of modsToDescribe) {
      const sampleEntry = buildModEntry(mod, workshopDetails, currentBatch.length + 1, modsToDescribe.length);
      const entryBytes = byteLen(sampleEntry);
      if (currentBatch.length > 0 && currentBytes + entryBytes > maxBodyBytes) {
        batches.push(currentBatch);
        currentBatch = [];
        currentBytes = 0;
      }
      currentBatch.push(mod);
      currentBytes += entryBytes;
    }
    if (currentBatch.length > 0) batches.push(currentBatch);

    // Hide overlay while OS folder picker is open
    hideAiExportProgress();
    const parentDir = await window.api.pickFolder();
    if (!parentDir) {
      setStatus(t('status.exportCancelled'));
      return;
    }

    const saveMsg = t('aiExport.stepSaveTitle', { count: batches.length });
    setBusy(saveMsg);
    setAiExportProgress(saveMsg, t('aiExport.stepSaveDetail'));

    const sep = parentDir.includes('\\') ? '\\' : '/';
    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    const cleanParent = parentDir.replace(/[/\\]+$/, '');
    const batchDir = `${cleanParent}${sep}kenshi_ai_sort_batches_${stamp}`;

    let firstBatchPath = null;
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const endMarker = `=== END OF BATCH ${i + 1}/${batches.length} (${batch.length}/${batch.length} mods) ===`;
      let output = buildPromptHeader(catNames, batch.length, endMarker);

      output += `This is Batch ${i + 1} of ${batches.length} (${batch.length} mods in this batch, ${modsToDescribe.length} active mods total).\n`;
      output += 'Upload/send ONE batch file per message so the AI does not truncate across multiple attachments.\n';
      output += 'Sort ONLY the mods listed in this batch into the categories above.\n\n';
      output += buildConflictSummarySection(batch.map((m) => m.filename));

      output += `=== MODS TO SORT — BATCH ${i + 1} of ${batches.length} (${batch.length} mods) ===\n\n`;

      for (let mIdx = 0; mIdx < batch.length; mIdx++) {
        output += buildModEntry(batch[mIdx], workshopDetails, mIdx + 1, batch.length);
      }

      output += buildPromptFooter(batch.length, endMarker);

      const batchPath = `${batchDir}${sep}batch_${i + 1}_of_${batches.length}.txt`;
      if (!firstBatchPath) firstBatchPath = batchPath;
      await window.api.writeFile(batchPath, output);
    }

    if (firstBatchPath && typeof window.api.showInFolder === 'function') {
      try { await window.api.showInFolder(firstBatchPath); } catch { /* ignore */ }
    }
    setStatus(t('status.exportedBatch', { mods: modsToDescribe.length, batches: batches.length }), 'success');
  } else {
    // === SINGLE FILE MODE ===
    const expectedCount = (choice === 'uncategorized-compact' || choice === 'uncategorized')
      ? uncatMods.length
      : activeMods.length;
    const endMarker = `=== END OF MOD LIST (${expectedCount}/${expectedCount}) ===`;
    let output = buildPromptHeader(catNames, expectedCount, endMarker);

    if (choice === 'uncategorized-compact') {
      output += 'I already have some mods sorted. Keep them in their current categories and positions.\n';
      output += 'I need you to place ONLY the unsorted mods into the right categories.\n';
      output += 'Unsorted mods below are encoded in TOON tab-delimited tabular format: unsorted_mods[N]{idx, file, tags, desc}.\n\n';
      output += buildCurrentSortSection(sortedCats);
      output += buildConflictSummarySection(uncatMods.map((m) => m.filename));
      output += buildCompactModTable(uncatMods, workshopDetails, 'unsorted_mods');
      output += '\n';
      output += `That is all. Place the ${uncatMods.length} unsorted mods while keeping sorted mods in place.\n\n`;
      output += 'IMPORTANT: I am pasting your response directly into a machine parser.\n';
      output += 'The parser reads ONLY lines matching [Category Name] and filename.mod — everything else is discarded.\n';
      output += 'So please just give me the clean sorted list with no other text.\n\n';
      output += `${endMarker}\n`;
    } else if (choice === 'compact') {
      output += 'Sort ALL of these mods from scratch.\n';
      output += 'Mods below are encoded in TOON tab-delimited tabular format: mods[N]{idx, file, tags, desc}.\n\n';
      output += buildConflictSummarySection();
      output += buildCompactModTable(activeMods, workshopDetails, 'mods');
      output += '\n';
      output += buildPromptFooter(activeMods.length, endMarker);
    } else if (choice === 'all') {
      output += 'Sort ALL of these mods from scratch:\n\n';
      output += buildConflictSummarySection();
      for (let mIdx = 0; mIdx < activeMods.length; mIdx++) {
        output += buildModEntry(activeMods[mIdx], workshopDetails, mIdx + 1, activeMods.length);
      }
      output += buildPromptFooter(activeMods.length, endMarker);
    } else {
      output += 'I already have some mods sorted. Keep them in their current categories and positions.\n';
      output += 'I need you to place ONLY the unsorted mods into the right categories.\n\n';
      output += buildCurrentSortSection(sortedCats);
      output += buildConflictSummarySection(uncatMods.map((m) => m.filename));
      output += `=== UNSORTED MODS (${uncatMods.length} mods — place these into the right categories) ===\n\n`;
      for (let mIdx = 0; mIdx < uncatMods.length; mIdx++) {
        output += buildModEntry(uncatMods[mIdx], workshopDetails, mIdx + 1, uncatMods.length);
      }
      output += '---\n\n';
      output += `That is all. Place the ${uncatMods.length} unsorted mods into the right categories while keeping the already-sorted mods in place.\n\n`;
      output += 'IMPORTANT: I am pasting your response directly into a machine parser.\n';
      output += 'The parser reads ONLY lines matching [Category Name] and filename.mod — everything else is discarded.\n';
      output += 'So please just give me the clean sorted list with no other text.\n\n';
      output += `${endMarker}\n`;
    }

    hideAiExportProgress();
    const filePath = await window.api.saveFileDialog('kenshi_ai_sort_prompt.txt');
    if (!filePath) {
      setStatus(t('status.exportCancelled'));
      return;
    }
    await window.api.writeFile(filePath, output);
    setStatus(t('status.exportedPrompt', { count: modsToDescribe.length }), 'success');
  }

  } finally {
    hideAiExportProgress();
    delete aiExportBtn.dataset.busy;
    aiExportBtn.disabled = false;
    aiExportBtn.textContent = origBtnText;
    clearBusy();
  }
});

// Import AI response
aiImportBtn.addEventListener('click', () => {
  const overlay = document.getElementById('ai-import-modal');
  const textarea = document.getElementById('ai-import-textarea');
  const okBtn = document.getElementById('ai-import-ok');
  const cancelBtn = document.getElementById('ai-import-cancel');
  const errorEl = document.getElementById('ai-import-error');

  textarea.value = '';
  errorEl.textContent = '';
  errorEl.classList.add('hidden');
  overlay.classList.remove('hidden');
  textarea.focus();

  function cleanup() {
    overlay.classList.add('hidden');
    if (activeAiImportClose === onCancel) activeAiImportClose = null;
    okBtn.removeEventListener('click', onOk);
    cancelBtn.removeEventListener('click', onCancel);
    overlay.removeEventListener('click', onBackdrop);
  }

  function fail(message) {
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
  }

  function onCancel() { cleanup(); }
  function onBackdrop(e) { if (e.target === overlay) onCancel(); }
  activeAiImportClose = onCancel;

  async function onOk() {
    let parsed;
    try {
      parsed = parseAiResponse(textarea.value);
    } catch (err) {
      fail(t('aiImport.parseError', { error: err.message }));
      return;
    }

    // Nothing recognisable in the paste: keep the dialog open with the text intact,
    // otherwise the click looks like it did nothing at all.
    if (parsed.parsed === 0) {
      fail(t('aiImport.noLines'));
      return;
    }

    cleanup();
    const result = applyAiAssignments(parsed);

    const activeCount = activePrimaryMods().length;
    modCount.textContent = t('modCount', { total: uniqueModCount(), active: activeCount });

    const problems = result.missing.length + result.unknownCategories.length;
    if (problems === 0) {
      setStatus(t('status.aiApplied', { matched: result.matched }), 'success');
    } else {
      setStatus(t('status.aiAppliedPartial', {
        matched: result.matched,
        unmatched: problems,
        missing: result.missing.length,
        categories: result.unknownCategories.length,
      }), 'error');
      const lines = [];
      if (result.unknownCategories.length) {
        lines.push(t('aiImport.unknownCategoriesLine', {
          list: result.unknownCategories.slice(0, 10).join(', '),
        }));
      }
      if (result.missing.length) {
        lines.push(t('aiImport.missingFilesLine', {
          list: result.missing.slice(0, 10).join(', '),
        }));
      }
      if (lines.length > 0) {
        await showConfirmModal(
          t('aiImport.partialReportTitle', { matched: result.matched, details: lines.join('\n') }),
          false,
          { confirmLabel: t('modal.ok'), cancelLabel: t('health.close') },
        );
      }
    }
  }

  okBtn.addEventListener('click', onOk);
  cancelBtn.addEventListener('click', onCancel);
  overlay.addEventListener('click', onBackdrop);
});

// --- AI response parsing ------------------------------------------------
// The previous version required the AI to echo category names and filenames
// byte-for-byte, silently discarded lines ending in ".MOD", and reported
// nothing when it matched zero mods — so a pasted reply looked like a no-op.
// Matching is now case-insensitive, tolerant of list markers / trailing notes,
// and prefix-based for category names ("UI" finds "UI, Graphics, Performance").
// Parsing and applying are separate so the caller can keep the dialog open
// when nothing was recognised.

const AI_MOD_LINE = /\.mod/i;

function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—:;,.]+$/, '')
    .trim();
}

function stripListMarker(line) {
  return line
    .replace(/^[-*•+]\s+/, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/^[`"']+/, '')
    .replace(/^\*\*/, '')
    .replace(/[`"']+$/, '')
    .replace(/\*\*$/, '')
    .trim();
}

const AI_DEFAULT_CAT_PREFIX = '__default_cat__:';

function buildCategoryLookup() {
  const lookup = new Map();
  for (const cat of categories) lookup.set(normalizeKey(cat.name), cat.id);
  for (const def of DEFAULT_CATEGORIES) {
    const key = normalizeKey(def.name);
    if (!lookup.has(key)) lookup.set(key, `${AI_DEFAULT_CAT_PREFIX}${def.name}`);
  }
  lookup.set('uncategorized', UNCATEGORIZED);
  lookup.set('unsorted', UNCATEGORIZED);
  return lookup;
}

function resolveCategoryId(rawName, lookup) {
  const key = normalizeKey(rawName);
  if (!key) return null;
  if (lookup.has(key)) return lookup.get(key);
  if (key.length < 2) return null;

  let bestId = null;
  let bestLen = 0;
  for (const [catKey, id] of lookup) {
    if (catKey === key) continue;
    if (!catKey.startsWith(key) && !key.startsWith(catKey)) continue;
    const len = Math.min(catKey.length, key.length);
    if (len > bestLen) {
      bestLen = len;
      bestId = id;
    }
  }
  return bestId;
}

function parseAiResponse(text) {
  const lookup = buildCategoryLookup();
  const modByName = new Map();
  for (const mod of mods) {
    modByName.set(mod.filename, mod);
    modByName.set(mod.filename.toLowerCase(), mod);
  }

  const groups = new Map(); // categoryId -> [filename, ...]
  const unknownCategories = [];
  const missing = [];

  let currentCatId = null;
  let currentCatRaw = null;
  let parsed = 0;

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('```')) continue; // markdown fence

    const catMatch = line.match(/^(?:#{1,6}\s+)?(?:\*\*)?\[([^\]]+)\](?:\*\*)?\s*$/);
    if (catMatch) {
      currentCatRaw = catMatch[1].trim();
      currentCatId = resolveCategoryId(currentCatRaw, lookup);
      if (!currentCatId && !unknownCategories.includes(currentCatRaw)) {
        unknownCategories.push(currentCatRaw);
      }
      continue;
    }

    if (!AI_MOD_LINE.test(line)) continue;

    // Cut at the first .mod so trailing commentary ("Foo.mod — reason") is ignored.
    const nameMatch = line.match(/^(.*?\.mod)/i);
    if (!nameMatch) continue;
    const candidate = stripListMarker(nameMatch[1]).trim();
    if (!candidate) continue;

    parsed += 1;
    if (!currentCatRaw) continue; // filename appeared before any [Category] header

    const mod = modByName.get(candidate) || modByName.get(candidate.toLowerCase());
    if (!mod) {
      if (!missing.includes(candidate)) missing.push(candidate);
      continue;
    }
    if (!currentCatId) continue; // category header was not recognised

    if (!groups.has(currentCatId)) groups.set(currentCatId, []);
    const list = groups.get(currentCatId);
    if (!list.includes(mod.filename)) list.push(mod.filename);
  }

  return { parsed, groups, unknownCategories, missing };
}

function applyAiAssignments(parsed) {
  pushUndo();
  const knownFilenames = new Set(mods.map((m) => m.filename));
  let matched = 0;

  for (const [rawCatId, filenames] of parsed.groups) {
    let catId = rawCatId;
    if (typeof catId === 'string' && catId.startsWith(AI_DEFAULT_CAT_PREFIX)) {
      const defName = catId.slice(AI_DEFAULT_CAT_PREFIX.length);
      const defIdx = DEFAULT_CATEGORIES.findIndex((d) => d.name === defName);
      const def = DEFAULT_CATEGORIES[defIdx];
      let existing = categories.find((c) => normalizeKey(c.name) === normalizeKey(defName));
      if (!existing && def) {
        existing = {
          id: generateId(),
          name: def.name,
          color: def.color,
          order: defIdx >= 0 ? defIdx : categories.length,
        };
        categories.push(existing);
      }
      catId = existing ? existing.id : UNCATEGORIZED;
    }
    const valid = [];
    for (const filename of filenames) {
      if (!knownFilenames.has(filename) || ignoredMods.has(filename)) continue;
      valid.push(filename);
      for (const m of mods) {
        if (m.filename === filename) m.category = catId;
      }
      if (catId !== UNCATEGORIZED) modCategories[filename] = catId;
      else delete modCategories[filename];
      for (const key of Object.keys(modOrders)) {
        if (key !== catId) {
          modOrders[key] = (modOrders[key] || []).filter((f) => f !== filename);
        }
      }
      matched += 1;
    }

    // AI order first, then whatever the reply did not mention. Overwriting the
    // whole list is what used to drop mods out of a category silently.
    const leftovers = (modOrders[catId] || []).filter((f) => !valid.includes(f));
    modOrders[catId] = [...valid, ...leftovers];
  }

  syncModCategories();
  persistConfig();
  renderColumns();

  return {
    matched,
    missing: parsed.missing,
    unknownCategories: parsed.unknownCategories,
  };
}

// ===== Detail Panel =====

// --- Mod notes ----------------------------------------------------------
// A note is the user's own reminder for a mod ("load above X, below Y").
// It is written to memory on every keystroke and persisted on a short delay,
// so switching mods mid-edit cannot lose text.

const detailNoteInput = document.getElementById('detail-note');
const detailNoteStatus = document.getElementById('detail-note-status');
let notePersistTimer = null;
let noteSavedFadeTimer = null;

async function persistNotesNow() {
  if (notePersistTimer) {
    clearTimeout(notePersistTimer);
    notePersistTimer = null;
  }
  await persistConfig();
  if (detailNoteStatus) {
    detailNoteStatus.textContent = t('detail.noteSaved');
    if (noteSavedFadeTimer) clearTimeout(noteSavedFadeTimer);
    noteSavedFadeTimer = setTimeout(() => {
      if (detailNoteStatus) detailNoteStatus.textContent = '';
    }, 1800);
  }
}

function schedulePersistNotes() {
  if (detailNoteStatus) detailNoteStatus.textContent = t('detail.noteSaving');
  if (notePersistTimer) clearTimeout(notePersistTimer);
  notePersistTimer = setTimeout(() => {
    persistNotesNow();
  }, 400);
}

if (detailNoteInput) {
  detailNoteInput.addEventListener('input', () => {
    if (!selectedMod) return;
    const value = detailNoteInput.value;
    if (value.trim()) modNotes[selectedMod.filename] = value;
    else delete modNotes[selectedMod.filename];
    schedulePersistNotes();
  });

  // Flush pending note edits immediately on blur, and re-render only if note badge state flipped.
  detailNoteInput.addEventListener('blur', () => {
    if (!selectedMod) return;
    if (notePersistTimer) {
      persistNotesNow();
    }
    const hasNote = Boolean((modNotes[selectedMod.filename] || '').trim());
    if (hasNote !== Boolean(selectedMod.__noteShown)) {
      selectedMod.__noteShown = hasNote;
      renderColumns();
    }
  });
}

const detailBackStack = [];

function resolveInstalledModByDep(depName) {
  // Same exact-first resolution as the health/dependency views.
  return findDepMod(depName);
}

function renderDetailBackBar() {
  const bar = document.getElementById('detail-back-bar');
  if (!bar) return;
  while (
    detailBackStack.length > 0 &&
    selectedMod &&
    detailBackStack[detailBackStack.length - 1].filename === selectedMod.filename
  ) {
    detailBackStack.pop();
  }
  if (detailBackStack.length === 0) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  const prev = detailBackStack[detailBackStack.length - 1];
  bar.classList.remove('hidden');
  bar.innerHTML = '';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'detail-back-btn';
  btn.textContent = `← ${prev.displayName || prev.filename}`;
  btn.addEventListener('click', () => {
    const target = detailBackStack.pop();
    if (target) locateAndSelectMod(target, false);
  });
  bar.appendChild(btn);
}

function locateAndSelectMod(targetMod, pushHistory = true) {
  if (!targetMod) return;
  if (pushHistory && selectedMod && selectedMod.filename !== targetMod.filename) {
    detailBackStack.push(selectedMod);
    if (detailBackStack.length > 20) detailBackStack.shift();
  }

  // Auto-expand minimized target category so the card is visible in DOM.
  const catId = targetMod.category || UNCATEGORIZED;
  if (minimizedCategories.has(catId)) {
    minimizedCategories.delete(catId);
  }

  // Clear blocking visibility filters if they would hide the target mod.
  if (activeOnlyFilter && !targetMod.active) {
    activeOnlyFilter = false;
    updateActiveOnlyBtn();
  }
  if (boardFilter !== 'ignored' && ignoredMods.has(targetMod.filename)) {
    boardFilter = 'ignored';
    updateBoardFilterUI();
  } else if (boardFilter !== 'all' && !window.BeepSelection.modMatchesFacet(targetMod, boardFilter, getBoardFilterContext())) {
    boardFilter = 'all';
    updateBoardFilterUI();
  }

  // Clear blocking search filters (global search bar + pinned uncategorized search)
  // if they would hide the target mod or its category column.
  const globalInputEl = document.getElementById('global-search-input');
  if (globalInputEl && globalInputEl.value.trim() && !window.BeepSelection.modMatchesQuery(targetMod, globalInputEl.value, modNotes, searchScope)) {
    searchScope = 'all';
    updateBoardFilterUI();
    globalInputEl.value = '';
    globalInputEl.dispatchEvent(new Event('input'));
  }
  const pinnedInputEl = document.querySelector('#pinned-uncat-panel .pinned-search-input');
  if (pinnedInputEl && pinnedInputEl.value.trim() && !window.BeepSelection.modMatchesQuery(targetMod, pinnedInputEl.value, modNotes, 'all')) {
    pinnedInputEl.value = '';
    pinnedInputEl.dispatchEvent(new Event('input'));
  }

  selectedMod = targetMod;
  selectedMods = new Set([targetMod.filename]);
  lastClickedMod = targetMod;
  renderColumns({ skipScrollRestore: true });
  switchTab(tabDetails);
  renderDetailBackBar();

  const scrollAndHighlight = (playPulse) => {
    const matches = Array.from(document.querySelectorAll('.mod-card')).filter(
      (el) => el.dataset.filename === targetMod.filename,
    );
    const card =
      matches.find((el) => !el.classList.contains('mod-shadowed')) || matches[0];
    if (!card) return;

    const col = card.closest('.category-column');
    const modsList = card.closest('.column-mods');

    // 1. Scroll the target category column into center of #category-columns directly
    // (direct scrollLeft/scrollTop assignment cannot be cancelled by WebView2 smooth-scroll quirks).
    if (col && columnsContainer && columnsContainer.contains(col)) {
      const cRect = columnsContainer.getBoundingClientRect();
      const colRect = col.getBoundingClientRect();
      if (verticalLayout) {
        const deltaTop = colRect.top - cRect.top - (cRect.height - colRect.height) / 2;
        const maxTop = Math.max(0, columnsContainer.scrollHeight - columnsContainer.clientHeight);
        columnsContainer.scrollTop = Math.min(maxTop, Math.max(0, columnsContainer.scrollTop + deltaTop));
      } else {
        const deltaLeft = colRect.left - cRect.left - (cRect.width - colRect.width) / 2;
        const maxLeft = Math.max(0, columnsContainer.scrollWidth - columnsContainer.clientWidth);
        columnsContainer.scrollLeft = Math.min(maxLeft, Math.max(0, columnsContainer.scrollLeft + deltaLeft));
      }
    }

    // 2. Scroll the target card vertically into center of its column mod list.
    if (modsList) {
      const listRect = modsList.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const deltaTop = cardRect.top - listRect.top - (listRect.height - cardRect.height) / 2;
      const maxTop = Math.max(0, modsList.scrollHeight - modsList.clientHeight);
      modsList.scrollTop = Math.min(maxTop, Math.max(0, modsList.scrollTop + deltaTop));
    } else {
      card.scrollIntoView({ block: 'center', inline: 'center' });
    }

    if (playPulse) {
      card.classList.remove('jump-highlight');
      void card.offsetWidth;
      card.classList.add('jump-highlight');
      card.addEventListener('animationend', () => card.classList.remove('jump-highlight'), {
        once: true,
      });

      if (col) {
        col.classList.remove('jump-col-highlight');
        void col.offsetWidth;
        col.classList.add('jump-col-highlight');
        setTimeout(() => col.classList.remove('jump-col-highlight'), 2000);
      }

      const colTitle = col?.querySelector('.column-header-name')?.textContent?.trim() || '';
      const label = targetMod.displayName || targetMod.filename;
      setStatus(
        colTitle
          ? t('status.locatedInCol', { name: label, col: colTitle })
          : t('status.located', { name: label }),
        'info',
      );
    }
  };

  requestAnimationFrame(() => scrollAndHighlight(true));
  setTimeout(() => scrollAndHighlight(false), 80);
}

function renderCollapsibleDepList(container, items, renderItem, limit = 6) {
  container.innerHTML = '';
  let expanded = false;
  const draw = () => {
    container.innerHTML = '';
    const visible = expanded ? items : items.slice(0, limit);
    for (const item of visible) {
      if (container.childNodes.length > 0) {
        container.appendChild(document.createTextNode(', '));
      }
      container.appendChild(renderItem(item));
    }
    if (items.length > limit) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'dep-toggle-btn';
      toggle.textContent = expanded
        ? t('detail.depCollapse')
        : t('detail.depExpandAll', { count: items.length });
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        expanded = !expanded;
        draw();
      });
      container.appendChild(document.createTextNode(' '));
      container.appendChild(toggle);
    }
  };
  draw();
}

function updateDetailPanel() {
  const placeholder = detailPanel.querySelector('.detail-placeholder');

  if (!selectedMod) {
    placeholder.classList.remove('hidden');
    detailContent.classList.add('hidden');
    if (detailNoteInput) detailNoteInput.value = '';
    syncModpageState();
    return;
  }

  placeholder.classList.add('hidden');
  detailContent.classList.remove('hidden');

  const detailImage = document.getElementById('detail-image');
  if (selectedMod.imagePath) {
    // Tauri serves the page over http://tauri.localhost, where file:/// images
    // are blocked. convertFileSrc routes them through the asset protocol, whose
    // scope starts empty, so the exact path is granted first.
    const imagePath = selectedMod.imagePath;
    const toSrc = window.__TAURI__?.core?.convertFileSrc;
    const applyImage = () => {
      if (selectedMod.imagePath !== imagePath) return;
      detailImage.src = toSrc(imagePath);
    };
    if (toSrc && window.api.allowAssetFile) {
      window.api.allowAssetFile(imagePath).then(applyImage, applyImage);
    } else if (toSrc) {
      applyImage();
    } else {
      detailImage.src = 'file:///' + imagePath.replace(/\\/g, '/');
    }
    detailImage.classList.remove('hidden');
  } else {
    detailImage.classList.add('hidden');
    detailImage.src = '';
  }

  // Update mod page webview (or show local-mod placeholder)
  syncModpageState();

  document.getElementById('detail-name').textContent = selectedMod.displayName;
  document.getElementById('detail-author').textContent = selectedMod.author || t('detail.unknown');
  document.getElementById('detail-version').textContent = selectedMod.version || t('detail.na');
  document.getElementById('detail-source').textContent = selectedMod.source === 'steam' ? t('detail.sourceStream') : t('detail.sourceLocal');
  document.getElementById('detail-path').textContent = selectedMod.filePath;
  document.getElementById('detail-desc').textContent = selectedMod.description || t('detail.noDescription');

  if (detailNoteInput) {
    const savedNote = modNotes[selectedMod.filename] || '';
    detailNoteInput.value = savedNote;
    selectedMod.__noteShown = Boolean(savedNote.trim());
  }

  renderDetailBackBar();

  const renderDepSpan = (depName) => {
    const targetMod = resolveInstalledModByDep(depName);
    const span = document.createElement('span');
    span.textContent = depName;
    if (!targetMod) {
      span.className = 'dep-missing';
      span.title = t('deps.notInstalledTooltip');
    } else {
      span.className = 'dep-link' + (targetMod.active ? '' : ' dep-inactive');
      span.title = targetMod.displayName || targetMod.filename;
      span.addEventListener('click', () => locateAndSelectMod(targetMod, true));
    }
    return span;
  };

  const sortDepsProblemFirst = (list) =>
    [...list].sort((a, b) => {
      const ma = resolveInstalledModByDep(a);
      const mb = resolveInstalledModByDep(b);
      const sa = !ma ? 0 : !ma.active ? 1 : 2;
      const sb = !mb ? 0 : !mb.active ? 1 : 2;
      return sa - sb;
    });

  const depsRow = document.getElementById('detail-deps-row');
  const depsEl = document.getElementById('detail-deps');
  if (selectedMod.dependencies && selectedMod.dependencies.length > 0) {
    depsRow.classList.remove('hidden');
    renderCollapsibleDepList(depsEl, sortDepsProblemFirst(selectedMod.dependencies), renderDepSpan);
  } else {
    depsRow.classList.add('hidden');
  }

  const refsRow = document.getElementById('detail-refs-row');
  const refsEl = document.getElementById('detail-refs');
  if (selectedMod.references && selectedMod.references.length > 0) {
    refsRow.classList.remove('hidden');
    renderCollapsibleDepList(refsEl, sortDepsProblemFirst(selectedMod.references), renderDepSpan);
  } else {
    refsRow.classList.add('hidden');
  }

  // Missing dependencies warning (clickable if installed but currently disabled!)
  const allDeps = (selectedMod.dependencies || []).concat(selectedMod.references || []);
  const missingDeps = allDeps.filter((dep) => !isDepInstalled(dep));
  const missingRow = document.getElementById('detail-missing-row');
  const missingEl = document.getElementById('detail-missing');
  if (missingDeps.length > 0) {
    missingRow.classList.remove('hidden');
    renderCollapsibleDepList(missingEl, missingDeps, (dep) => {
      const targetMod = resolveInstalledModByDep(dep);
      const span = document.createElement('span');
      span.textContent = dep;
      if (targetMod) {
        span.className = 'dep-link dep-missing-clickable';
        span.title = targetMod.displayName || targetMod.filename;
        span.addEventListener('click', () => locateAndSelectMod(targetMod, true));
      } else {
        span.className = 'dep-missing';
        span.title = t('deps.notInstalledTooltip');
      }
      return span;
    });
  } else {
    missingRow.classList.add('hidden');
  }

  // "Needed by" — mods that depend on the selected mod (clickable jump!)
  const neededByRow = document.getElementById('detail-needed-by-row');
  const neededByEl = document.getElementById('detail-needed-by');
  const dependents = mods.filter((m) => {
    const allDeps = (m.dependencies || []).concat(m.references || []);
    // Resolve each dep exact-first: a mod depending on "Lib.mod" is not a
    // dependent of the unrelated "MyLib.mod".
    return allDeps.some((d) => findDepMod(d)?.filename === selectedMod.filename);
  });
  if (dependents.length > 0) {
    neededByRow.classList.remove('hidden');
    const sortedDependents = [...dependents].sort((a, b) => Number(b.active) - Number(a.active));
    renderCollapsibleDepList(neededByEl, sortedDependents, (depMod) => {
      const span = document.createElement('span');
      span.textContent = depMod.displayName || depMod.filename;
      span.className = 'dep-link' + (depMod.active ? '' : ' dep-inactive');
      span.title = depMod.filename;
      span.addEventListener('click', () => locateAndSelectMod(depMod, true));
      return span;
    });
  } else {
    neededByRow.classList.add('hidden');
  }

  // Update conflicts tab if it's active
  if (tabConflicts.classList.contains('active')) {
    renderConflictsTab();
  }
}

// ===== Conflicts Tab =====

function getConflictRelationship(selfFilename, otherFilename, selfConflicts) {
  // Check if these two mods share any conflict
  let hasConflict = false;
  let selfWinsAny = false;
  let otherWinsAny = false;

  for (const c of selfConflicts) {
    const otherEntry = c.allMods.find((m) => m.filename === otherFilename);
    if (!otherEntry) continue;
    hasConflict = true;
    if (c.winner === selfFilename) selfWinsAny = true;
    if (c.winner === otherFilename) otherWinsAny = true;
  }

  if (!hasConflict) return null;
  // If self is the overall winner for any shared conflict
  if (selfWinsAny) return 'overwriting';
  // If other is the overall winner for any shared conflict
  if (otherWinsAny) return 'overwritten';
  // Neither wins — a third mod overrides both
  return 'dead';
}

// A mod is "dead" when it never wins any of its conflict entries: another mod
// later in the load order overrides all of them, so it has no effect.
function modConflictSeverity(filename) {
  const conflicts = conflictData?.modConflicts?.[filename] || [];
  if (conflicts.length === 0) return { total: 0, wins: 0, dead: false };
  let wins = 0;
  for (const conflict of conflicts) {
    if (conflict.winner === filename) wins += 1;
  }
  return { total: conflicts.length, wins, dead: wins === 0 };
}

function deadConflictMods() {
  if (!conflictData) return [];
  return Object.keys(conflictData.modConflicts || {})
    .filter((filename) => {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      return mod && isActiveSlot(mod) && modConflictSeverity(filename).dead;
    });
}

// ---- Conflict-aware load order heuristic -------------------------------
// Overlaps cannot be removed by reordering; only the winner changes. The
// heuristic loads mods with more contested entries later inside each category,
// which gives them more wins and usually reduces the number of fully
// overridden mods. Categories and enabled mods stay untouched.

function uniqueConflictList() {
  const seen = new Set();
  const conflicts = [];
  for (const list of Object.values(conflictData?.modConflicts || {})) {
    for (const conflict of list) {
      const key = `${conflict.type}|${conflict.name}|${conflict.key}|${(conflict.allMods || [])
        .map((m) => m.filename)
        .sort()
        .join('|')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      conflicts.push(conflict);
    }
  }
  return conflicts;
}

function evaluateOrders(orders, conflicts = uniqueConflictList()) {
  if (!conflictData) return { dead: 0, wins: 0, deadMods: [] };
  const modMap = new Map();
  for (const mod of mods) {
    if (!mod.shadowed) modMap.set(mod.filename, mod);
  }

  const sortedCats = [...categories].sort((a, b) => a.order - b.order);
  sortedCats.push({ id: UNCATEGORIZED });
  const pos = new Map();
  let index = 0;
  for (const cat of sortedCats) {
    for (const filename of orders[cat.id] || []) {
      const mod = modMap.get(filename);
      if (!mod || !isActiveSlot(mod) || pos.has(filename)) continue;
      pos.set(filename, index++);
    }
  }

  const wins = new Map();
  for (const conflict of conflicts) {
    let winner = null;
    let best = -1;
    for (const entry of conflict.allMods || []) {
      const position = pos.get(entry.filename);
      if (position != null && position > best) {
        best = position;
        winner = entry.filename;
      }
    }
    if (winner) wins.set(winner, (wins.get(winner) || 0) + 1);
  }

  const deadMods = [];
  for (const filename of Object.keys(conflictData.modConflicts || {})) {
    const mod = modMap.get(filename);
    if (!mod || !isActiveSlot(mod)) continue;
    if ((wins.get(filename) || 0) === 0) deadMods.push(filename);
  }
  let totalWins = 0;
  for (const count of wins.values()) totalWins += count;
  return { dead: deadMods.length, wins: totalWins, deadMods };
}

function cloneOrders(orders) {
  const copy = {};
  for (const [catId, list] of Object.entries(orders)) copy[catId] = [...list];
  return copy;
}

function moveWithinCategory(orders, catId, filename, anchor) {
  const list = orders[catId];
  if (!list || !list.includes(filename)) return null;
  if (anchor && !list.includes(anchor)) return null;
  const next = cloneOrders(orders);
  const target = next[catId];
  const index = target.indexOf(filename);
  if (index >= 0) target.splice(index, 1);
  let insert = target.length;
  if (anchor) {
    const anchorIndex = target.indexOf(anchor);
    if (anchorIndex >= 0) insert = anchorIndex + 1;
  }
  target.splice(insert, 0, filename);
  return next;
}

// Greedy local search: for each fully overridden mod, try to place it right
// after a same-category winner of one of its conflicts (or at the category end)
// and keep any move that reduces the number of fully overridden mods.
function optimizedConflictOrders() {
  const conflicts = uniqueConflictList();
  const before = evaluateOrders(modOrders, conflicts);
  if (before.dead === 0) {
    return { orders: cloneOrders(modOrders), before, after: before };
  }

  let best = cloneOrders(modOrders);
  let bestEval = before;
  const maxMoves = 40;
  for (let move = 0; move < maxMoves; move += 1) {
    let improved = false;
    for (const filename of bestEval.deadMods) {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      if (!mod) continue;
      const catId = mod.category;
      const anchors = new Set([null]);
      for (const conflict of conflictData.modConflicts[filename] || []) {
        if (!conflict.winner || conflict.winner === filename) continue;
        const winnerMod = mods.find((m) => m.filename === conflict.winner && !m.shadowed);
        if (winnerMod && winnerMod.category === catId) anchors.add(conflict.winner);
      }
      for (const anchor of anchors) {
        const candidate = moveWithinCategory(best, catId, filename, anchor);
        if (!candidate) continue;
        const score = evaluateOrders(candidate, conflicts);
        if (score.dead < bestEval.dead) {
          best = candidate;
          bestEval = score;
          improved = true;
          break;
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return { orders: best, before, after: bestEval };
}

function countOrderChanges(current, proposed) {
  let moved = 0;
  for (const [catId, list] of Object.entries(proposed)) {
    const before = current[catId] || [];
    list.forEach((filename, index) => {
      if (before[index] !== filename) moved += 1;
    });
  }
  return moved;
}

async function optimizeConflicts() {
  if (!conflictData) return;
  const { orders, before, after } = optimizedConflictOrders();
  if (after.dead >= before.dead) {
    setStatus(t('conflicts.optimizeNoGain'), 'error');
    return;
  }
  const moved = countOrderChanges(modOrders, orders);
  const confirmed = await showConfirmModal(t('conflicts.optimizeConfirm', {
    moved,
    before: before.dead,
    after: after.dead,
  }), false);
  if (!confirmed) return;

  pushUndo();
  modOrders = orders;
  conflictsStale = true;
  persistConfig();
  renderColumns();
  renderConflictsTab();
  setStatus(t('status.conflictsOptimized', {
    before: before.dead,
    after: after.dead,
  }), 'success');
}

function openModPage(mod) {
  if (!mod || !mod.url) return;
  modpageView.src = mod.url;
  switchTab(tabModpage);
}

// Compact in-place mod summary so a conflict decision does not require
// switching tabs and losing the conflict context.
function buildConflictModInfo(mod, options = {}) {
  const box = document.createElement('div');
  box.className = 'conflict-mod-info' + (options.compact ? ' compact' : '');
  if (!mod) return box;

  const head = document.createElement('div');
  head.className = 'conflict-mod-info-head';
  head.textContent = mod.displayName;

  const meta = document.createElement('div');
  meta.className = 'conflict-mod-info-meta';
  const author = mod.author || t('detail.unknown');
  const source = mod.source === 'steam' ? t('detail.sourceStream') : t('detail.sourceLocal');
  const category = categories.find((c) => c.id === mod.category);
  const categoryName = category ? categoryLabel(category) : t('category.uncategorized');
  const parts = [author, source, categoryName];
  if (options.position) parts.push(t('conflicts.loadOrder', { n: options.position }));
  meta.textContent = parts.join(' · ');

  const desc = document.createElement('div');
  desc.className = 'conflict-mod-info-desc';
  desc.textContent = (mod.description || '').trim() || t('conflicts.noDescription');

  const actions = document.createElement('div');
  actions.className = 'conflict-mod-info-actions';
  if (mod.url) {
    const page = document.createElement('button');
    page.className = 'btn btn-small';
    page.textContent = t('conflicts.viewModPage');
    page.addEventListener('click', () => openModPage(mod));
    actions.appendChild(page);
  }
  if (!options.compact) {
    const details = document.createElement('button');
    details.className = 'btn btn-small';
    details.textContent = t('conflicts.viewDetails');
    details.addEventListener('click', () => switchTab(tabDetails));
    actions.appendChild(details);
  }

  box.append(head, meta, desc);
  if (actions.childElementCount > 0) box.appendChild(actions);
  return box;
}

function renderConflictsTab() {
  const placeholder = document.getElementById('conflicts-placeholder');
  const content = document.getElementById('conflicts-content');
  const title = document.getElementById('conflicts-title');

  content.innerHTML = '';

  if (!conflictData) {
    placeholder.textContent = t('conflicts.clickCheck');
    placeholder.classList.remove('hidden');
    return;
  }

  if (conflictsStale) {
    const banner = document.createElement('div');
    banner.className = 'conflict-stale-banner';
    const text = document.createElement('span');
    text.textContent = t('conflicts.staleBanner');
    const button = document.createElement('button');
    button.className = 'btn btn-small';
    button.textContent = t('conflicts.rescan');
    button.addEventListener('click', () => runConflictCheck());
    banner.append(text, button);
    content.appendChild(banner);
  }

  if (!selectedMod) {
    // No mod selected yet: separate mods that are fully overridden (no effect)
    // from harmless overlaps, so the tab answers "what needs action?".
    const perMod = conflictData.modConflicts || {};
    const rows = Object.keys(perMod)
      .filter((file) => {
        const mod = mods.find((m) => m.filename === file && !m.shadowed);
        return mod && isActiveSlot(mod);
      })
      .map((file) => ({ file, ...modConflictSeverity(file) }))
      .sort((a, b) => (Number(b.dead) - Number(a.dead)) || (b.total - a.total));
    if (rows.length === 0) {
      placeholder.textContent = t('conflicts.selectMod');
      placeholder.classList.remove('hidden');
      return;
    }
    placeholder.classList.add('hidden');
    title.textContent = t('conflicts.overviewTitle', { mods: rows.length });

    const hint = document.createElement('div');
    hint.className = 'conflict-solution-hint';
    hint.textContent = t('conflicts.overviewHint');
    content.appendChild(hint);

    const optimize = document.createElement('button');
    optimize.className = 'btn btn-small conflict-optimize-btn';
    optimize.textContent = t('conflicts.optimize');
    optimize.title = t('conflicts.optimizeTip');
    optimize.addEventListener('click', optimizeConflicts);
    content.appendChild(optimize);

    const selectRow = (file) => {
      const mod = mods.find((m) => m.filename === file && !m.shadowed)
        || mods.find((m) => m.filename === file);
      if (!mod) return;
      selectedMods.clear();
      selectedMods.add(mod.filename);
      selectedMod = mod;
      lastClickedMod = mod;
      renderColumns();
      renderConflictsTab();
    };

    const addGroup = (headingText, groupRows, dead) => {
      const heading = document.createElement('div');
      heading.className = 'conflict-group-title' + (dead ? ' conflict-group-dead' : '');
      heading.textContent = headingText;
      content.appendChild(heading);
      for (const row of groupRows) {
        const el = document.createElement('div');
        el.className = 'conflict-overview-row' + (dead ? ' conflict-overview-dead' : '');
        const name = document.createElement('span');
        name.className = 'conflict-dropdown-name';
        name.textContent = row.file.replace(/\.mod$/i, '');
        el.appendChild(name);
        if (dead) {
          const chip = document.createElement('span');
          chip.className = 'conflict-dead-chip';
          chip.textContent = t('conflicts.deadChip');
          el.appendChild(chip);
        }
        const count = document.createElement('span');
        count.className = 'conflict-count-badge' + (dead ? ' conflict-dead' : ' conflict-partial');
        count.textContent = row.total;
        el.appendChild(count);
        el.addEventListener('click', () => selectRow(row.file));
        if (dead) {
          const disable = document.createElement('button');
          disable.className = 'btn btn-small';
          disable.textContent = t('conflicts.disableMod');
          disable.addEventListener('click', (e) => {
            e.stopPropagation();
            pushUndo();
            setModActive(row.file, false);
            conflictsStale = true;
            syncModCategories();
            persistConfig();
            renderColumns();
            renderConflictsTab();
            setStatus(t('status.conflictModDisabled', {
              name: row.file.replace(/\.mod$/i, ''),
            }), 'success');
          });
          el.appendChild(disable);
        }
        content.appendChild(el);
      }
    };

    const deadRows = rows.filter((row) => row.dead);
    const partialRows = rows.filter((row) => !row.dead);
    if (deadRows.length > 0) {
      addGroup(t('conflicts.needsAction', { count: deadRows.length }), deadRows, true);
    }
    if (partialRows.length > 0) {
      addGroup(t('conflicts.partialOnly', { count: partialRows.length }), partialRows, false);
    }
    return;
  }

  placeholder.classList.add('hidden');

  const loadOrder = computeLoadOrder();
  const loadPos = new Map(loadOrder.map((filename, index) => [filename, index + 1]));

  const backRow = document.createElement('div');
  backRow.className = 'conflict-back-row';
  const backButton = document.createElement('button');
  backButton.className = 'btn btn-small';
  backButton.textContent = t('conflicts.backToOverview');
  backButton.addEventListener('click', () => {
    selectedMod = null;
    selectedMods.clear();
    renderColumns();
    renderConflictsTab();
  });
  backRow.appendChild(backButton);
  content.appendChild(backRow);
  content.appendChild(buildConflictModInfo(selectedMod, {
    position: loadPos.get(selectedMod.filename),
  }));

  const legend = document.createElement('div');
  legend.className = 'conflict-legend';
  legend.textContent = t('conflicts.detailLegend');
  content.appendChild(legend);

  const modConflicts = conflictData.modConflicts[selectedMod.filename];

  if (!modConflicts || modConflicts.length === 0) {
    title.textContent = t('conflicts.modConflicts', { mod: selectedMod.displayName });
    const noConf = document.createElement('div');
    noConf.className = 'no-conflicts';
    noConf.textContent = t('conflicts.noConflicts');
    content.appendChild(noConf);
    return;
  }

  // Group conflicts by other mod
  const byMod = {}; // otherModFilename -> { conflicts: [], loadOrder }

  for (const c of modConflicts) {
    for (const m of c.allMods) {
      if (m.filename === selectedMod.filename) continue;
      if (!byMod[m.filename]) {
        byMod[m.filename] = { conflicts: [], loadOrder: m.loadOrder };
      }
      byMod[m.filename].conflicts.push(c);
    }
  }

  const modNames = Object.keys(byMod);
  title.textContent = t('conflicts.modConflictsWith', {
    mod: selectedMod.displayName,
    count: modNames.length,
  });

  // Sort by load order
  modNames.sort((a, b) => byMod[a].loadOrder - byMod[b].loadOrder);

  const hint = document.createElement('div');
  hint.className = 'conflict-solution-hint';
  hint.textContent = t('conflicts.solutionHint');
  content.appendChild(hint);

  const optimize = document.createElement('button');
  optimize.className = 'btn btn-small conflict-optimize-btn';
  optimize.textContent = t('conflicts.optimize');
  optimize.title = t('conflicts.optimizeTip');
  optimize.addEventListener('click', optimizeConflicts);
  content.appendChild(optimize);

  const selectedSeverity = modConflictSeverity(selectedMod.filename);
  if (selectedSeverity.dead) {
    const banner = document.createElement('div');
    banner.className = 'conflict-dead-banner';
    const text = document.createElement('span');
    text.textContent = t('conflicts.selectedDeadBanner', { count: selectedSeverity.total });
    const disable = document.createElement('button');
    disable.className = 'btn btn-small';
    disable.textContent = t('conflicts.disableMod');
    disable.addEventListener('click', () => {
      pushUndo();
      setModActive(selectedMod.filename, false);
      conflictsStale = true;
      syncModCategories();
      persistConfig();
      renderColumns();
      renderConflictsTab();
      setStatus(t('status.conflictModDisabled', { name: selectedMod.displayName }), 'success');
    });
    banner.append(text, disable);
    content.appendChild(banner);
  }

  for (const otherMod of modNames) {
    const info = byMod[otherMod];
    const displayName = otherMod.replace(/\.mod$/i, '');

    // Categorize conflicts by winner
    const greenConflicts = info.conflicts.filter((c) => c.winner === selectedMod.filename);
    const redConflicts = info.conflicts.filter((c) => c.winner === otherMod);
    const deadConflicts = info.conflicts.filter((c) => c.winner !== selectedMod.filename && c.winner !== otherMod);

    // Dropdown container
    const dropdown = document.createElement('div');
    dropdown.className = 'conflict-dropdown';

    // Header (clickable)
    const header = document.createElement('div');
    header.className = 'conflict-dropdown-header';

    const arrow = document.createElement('span');
    arrow.className = 'conflict-dropdown-arrow';
    arrow.textContent = '\u25B6';

    const nameEl = document.createElement('span');
    nameEl.className = 'conflict-dropdown-name';
    nameEl.textContent = `#${info.loadOrder} ${displayName}`;

    const countEl = document.createElement('span');
    countEl.className = 'conflict-count-badge';
    countEl.textContent = info.conflicts.length;

    // Build header status labels based on winner categories
    const statusWrap = document.createElement('span');
    statusWrap.style.marginLeft = '6px';
    statusWrap.style.fontSize = '10px';

    if (greenConflicts.length > 0) {
      const s = document.createElement('span');
      s.className = 'conflict-mod-winner';
      s.textContent = t('conflicts.overrides', { count: greenConflicts.length });
      statusWrap.appendChild(s);
    }
    if (redConflicts.length > 0) {
      if (statusWrap.childNodes.length > 0) statusWrap.append(' · ');
      const s = document.createElement('span');
      s.className = 'conflict-mod-loser';
      s.textContent = t('conflicts.overridden', { count: redConflicts.length });
      statusWrap.appendChild(s);
    }
    if (deadConflicts.length > 0) {
      if (statusWrap.childNodes.length > 0) statusWrap.append(' · ');
      const s = document.createElement('span');
      s.className = 'conflict-mod-dead';
      s.textContent = t('conflicts.bothOverridden', { count: deadConflicts.length });
      statusWrap.appendChild(s);
    }

    const actions = document.createElement('span');
    actions.className = 'conflict-row-actions';
    if (redConflicts.length > 0) {
      const win = document.createElement('button');
      win.className = 'btn btn-small';
      win.textContent = t('conflicts.makeSelectedWin');
      win.title = t('conflicts.makeSelectedWinTip', { other: displayName });
      win.addEventListener('click', (e) => {
        e.stopPropagation();
        moveModRelativeTo(selectedMod, otherMod, true);
      });
      actions.appendChild(win);
    }
    if (greenConflicts.length > 0) {
      const win = document.createElement('button');
      win.className = 'btn btn-small';
      win.textContent = t('conflicts.makeOtherWin', { other: displayName });
      win.title = t('conflicts.makeOtherWinTip', { other: displayName });
      win.addEventListener('click', (e) => {
        e.stopPropagation();
        moveModRelativeTo(selectedMod, otherMod, false);
      });
      actions.appendChild(win);
    }

    header.append(arrow, nameEl, countEl, statusWrap, actions);

    // Body (hidden by default)
    const body = document.createElement('div');
    body.className = 'conflict-dropdown-body hidden';

    const otherModData = mods.find((m) => m.filename === otherMod && !m.shadowed)
      || mods.find((m) => m.filename === otherMod);
    if (otherModData) {
      body.appendChild(buildConflictModInfo(otherModData, {
        compact: true,
        position: loadPos.get(otherModData.filename),
      }));
    }

    // Green section — this mod wins
    if (greenConflicts.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'conflict-sub-section';
      const secTitle = document.createElement('div');
      secTitle.className = 'conflict-mod-winner';
      secTitle.textContent = t('conflicts.modOverrides', {
        mod1: selectedMod.displayName,
        mod2: displayName,
        count: greenConflicts.length,
      });
      sec.appendChild(secTitle);
      renderPropertyList(sec, greenConflicts);
      body.appendChild(sec);
    }

    // Red section — other mod wins
    if (redConflicts.length > 0) {
      const sec = document.createElement('div');
      sec.className = 'conflict-sub-section';
      const secTitle = document.createElement('div');
      secTitle.className = 'conflict-mod-loser';
      secTitle.textContent = t('conflicts.modOverridden', {
        mod1: selectedMod.displayName,
        mod2: displayName,
        count: redConflicts.length,
      });
      sec.appendChild(secTitle);
      renderPropertyList(sec, redConflicts);
      body.appendChild(sec);
    }

    // Yellow section — both overridden by a third mod
    if (deadConflicts.length > 0) {
      // Group dead conflicts by actual winner for clarity
      const byWinner = {};
      for (const c of deadConflicts) {
        if (!byWinner[c.winner]) byWinner[c.winner] = [];
        byWinner[c.winner].push(c);
      }
      for (const [winnerFile, conflicts] of Object.entries(byWinner)) {
        const winnerName = winnerFile.replace(/\.mod$/i, '');
        const sec = document.createElement('div');
        sec.className = 'conflict-sub-section';
        const secTitle = document.createElement('div');
        secTitle.className = 'conflict-mod-dead';
        secTitle.textContent = t('conflicts.bothOverriddenBy', {
          winner: winnerName,
          count: conflicts.length,
        });
        sec.appendChild(secTitle);
        renderPropertyList(sec, conflicts);
        body.appendChild(sec);
      }
    }

    header.addEventListener('click', () => {
      const isOpen = !body.classList.contains('hidden');
      body.classList.toggle('hidden');
      arrow.textContent = isOpen ? '\u25B6' : '\u25BC';
    });

    dropdown.append(header, body);
    content.appendChild(dropdown);
  }
}

const CONFLICT_TYPE_KEYS = {
  ASSET: 'conflicts.typeAsset',
  DIALOGUE_LINE: 'conflicts.typeDialogueLine',
  SQUAD_TEMPLATE: 'conflicts.typeSquadTemplate',
  FACTION_CAMPAIGN: 'conflicts.typeFactionCampaign',
  DIALOG_ACTION: 'conflicts.typeDialogueAction',
  'LEVEL:EXTERIORS': 'conflicts.typeLevelExterior',
  RESEARCH: 'conflicts.typeResearch',
  CHARACTER: 'conflicts.typeCharacter',
};

function conflictTypeLabel(type) {
  const key = CONFLICT_TYPE_KEYS[type];
  return key ? t(key) : type;
}

function renderPropertyList(container, conflicts) {
  // Group by item type+name
  const grouped = new Map();
  for (const c of conflicts) {
    const key = `${c.type}|${c.name}`;
    if (!grouped.has(key)) grouped.set(key, { type: c.type, name: c.name, entries: [] });
    grouped.get(key).entries.push(c);
  }

  const allGroups = [...grouped.values()];
  const PAGE_SIZE = 40;
  let renderedCount = 0;

  const renderGroupItem = (group) => {
    const entries = group.entries;
    const item = document.createElement('div');
    item.className = 'conflict-prop-group';

    const itemTitle = document.createElement('div');
    itemTitle.className = 'conflict-key';
    itemTitle.textContent = t('conflicts.dataTypeFormat', {
      type: conflictTypeLabel(group.type),
      name: group.name,
      count: entries.length,
    });
    itemTitle.title = `${group.type}: ${group.name}`;
    item.appendChild(itemTitle);

    for (const c of entries) {
      const prop = document.createElement('div');
      prop.className = 'conflict-prop';

      const hasValues = c.values && Object.keys(c.values).length > 0;

      // Check if this is a clickable zone file
      const isZone = /^zone\.\d+\.\d+\.zone$/i.test(c.key);

      if (hasValues) {
        // Expandable property with value details
        const propHeader = document.createElement('div');
        propHeader.className = 'conflict-prop-header';

        const arrow = document.createElement('span');
        arrow.className = 'conflict-prop-arrow';
        arrow.textContent = '\u25B6';

        const keySpan = document.createElement('span');
        keySpan.textContent = c.key;
        if (c.keyDesc) {
          keySpan.title = c.keyDesc;
          const desc = document.createElement('span');
          desc.className = 'conflict-prop-desc';
          desc.textContent = ` — ${c.keyDesc}`;
          keySpan.appendChild(desc);
        }
        if (isZone) {
          keySpan.className = 'conflict-prop-zone';
          keySpan.title = t('zoneMap.clickToView');
          keySpan.addEventListener('click', (e) => { e.stopPropagation(); showZoneOnMap(c.key); });
        }

        propHeader.append(arrow, keySpan);

        const valuesDiv = document.createElement('div');
        valuesDiv.className = 'conflict-values-list hidden';

        // Winner row first (green, larger)
        const winnerVal = c.values[c.winner];
        if (winnerVal !== undefined) {
          const winnerName = c.winner.replace(/\.mod$/i, '');
          const winRow = document.createElement('div');
          winRow.className = 'conflict-value-row conflict-value-winner';

          const winMod = document.createElement('span');
          winMod.className = 'conflict-value-mod';
          winMod.textContent = winnerName + ':';

          const winVal = document.createElement('span');
          winVal.className = 'conflict-value-val';
          winVal.textContent = winnerVal;

          winRow.append(winMod, winVal);
          valuesDiv.appendChild(winRow);

          // Divider
          const divider = document.createElement('div');
          divider.className = 'conflict-value-divider';
          valuesDiv.appendChild(divider);
        }

        // Other mod values
        for (const [modFile, val] of Object.entries(c.values)) {
          if (modFile === c.winner) continue;
          const modName = modFile.replace(/\.mod$/i, '');
          const row = document.createElement('div');
          row.className = 'conflict-value-row';

          const modSpan = document.createElement('span');
          modSpan.className = 'conflict-value-mod';
          modSpan.textContent = modName + ':';

          const valSpan = document.createElement('span');
          valSpan.className = 'conflict-value-val';
          valSpan.textContent = val;

          row.append(modSpan, valSpan);
          valuesDiv.appendChild(row);
        }

        propHeader.addEventListener('click', () => {
          const open = !valuesDiv.classList.contains('hidden');
          valuesDiv.classList.toggle('hidden');
          arrow.textContent = open ? '\u25B6' : '\u25BC';
        });

        prop.append(propHeader, valuesDiv);
      } else if (isZone) {
        const keySpan = document.createElement('span');
        keySpan.className = 'conflict-prop-zone';
        keySpan.textContent = c.key;
        keySpan.title = t('zoneMap.clickToView');
        keySpan.addEventListener('click', () => showZoneOnMap(c.key));
        prop.appendChild(keySpan);
      } else {
        prop.textContent = c.key;
      }

      item.appendChild(prop);
    }

    container.appendChild(item);
  };

  const appendMoreSlice = () => {
    const nextEnd = Math.min(allGroups.length, renderedCount + PAGE_SIZE);
    for (let i = renderedCount; i < nextEnd; i++) {
      renderGroupItem(allGroups[i]);
    }
    renderedCount = nextEnd;
    if (renderedCount < allGroups.length) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn btn-small conflict-show-more-btn';
      moreBtn.textContent = t('conflicts.showMoreProps', { count: allGroups.length - renderedCount });
      moreBtn.addEventListener('click', () => {
        moreBtn.remove();
        appendMoreSlice();
      });
      container.appendChild(moreBtn);
    }
  };

  appendMoreSlice();
}

// ===== Default Categories =====

const DEFAULT_CATEGORIES = [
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
  // Localisation patches rewrite text that every other mod may also touch, so they
  // belong after Economy — the only category the guide insists goes last otherwise.
  { name: 'Translations',             color: '#7a7a8a' },
];

// Installs created before the Translations category existed get it appended once, at
// the very end, so nobody's hand-tuned column order shifts around.
function ensureTranslationsCategory() {
  if (categories.some((c) => normalizeKey(c.name) === 'translations')) return false;
  const maxOrder = categories.reduce((m, c) => Math.max(m, c.order), -1);
  categories.push({
    id: generateId(),
    name: 'Translations',
    color: '#7a7a8a',
    order: maxOrder + 1,
  });
  return true;
}

function ensureDefaultCategories() {
  if (categories.length === 0) {
    categories = DEFAULT_CATEGORIES.map((def, i) => ({
      id: generateId(),
      name: def.name,
      color: def.color,
      order: i,
    }));
  }
}

// ===== Language Switching =====

const setupLangSelect = document.getElementById('setup-language-select');
const tutorialLangSelect = document.getElementById('tutorial-language-select');

function syncLangSelects(locale) {
  if (setupLangSelect) setupLangSelect.value = locale;
  if (tutorialLangSelect) tutorialLangSelect.value = locale;
  if (setLanguageSelect) setLanguageSelect.value = locale;
}

async function changeLanguage(locale) {
  await setLocale(locale);
  syncLangSelects(locale);
  if (pinUncatBtn) {
    pinUncatBtn.textContent = uncategorizedPinned ? t('toolbar.unpinUncat') : t('toolbar.pinUncat');
  }
  updateSaveStateUI();
  updateActiveOnlyBtn();
  updateBoardFilterUI();
  updateUncatWarningBar();
  updateCollapseAllBtn();
  updateConflictsTabBadge();
  updateExtensionsButtonState();
  void syncUpdateBtnVersion();
  if (typeof updateProfileLabel === 'function') updateProfileLabel();
  renderColumns();
  updateDetailPanel();
  if (config) {
    config.language = locale;
    void persistConfig();
  }
}

if (setupLangSelect) {
  setupLangSelect.addEventListener('change', (e) => changeLanguage(e.target.value));
}
if (tutorialLangSelect) {
  tutorialLangSelect.addEventListener('change', (e) => changeLanguage(e.target.value));
}

// ===== Init =====

let appVersionTag = '';
async function syncUpdateBtnVersion() {
  if (!updateBtn) return;
  if (!appVersionTag && window.api.getAppVersion) {
    try {
      appVersionTag = (await window.api.getAppVersion()) || '';
    } catch {
      appVersionTag = '';
    }
  }
  if (appVersionTag) {
    updateBtn.textContent = `${t('toolbar.update')} (v${appVersionTag})`;
    updateBtn.title = `v${appVersionTag}`;
  }
}

async function init() {
  config = await window.api.getConfig();

  // Init i18n with saved language or default to English
  const savedLang = (config && config.language) || 'en';
  await initI18n(savedLang);
  syncLangSelects(savedLang);
  void syncUpdateBtnVersion();

  if (config && config.gamePath) {
    categories = config.categories || [];
    modCategories = config.modCategories || {};
    modOrders = config.modOrders || {};
    modNotes = config.modNotes || {};
    ignoredMods = new Set(Array.isArray(config.ignoredMods) ? config.ignoredMods : []);
    autoIgnoredTools = new Set(
      Array.isArray(config.autoIgnoredTools)
        ? config.autoIgnoredTools.map((f) => String(f).toLowerCase())
        : [],
    );
    duplicatePrimary = config.duplicatePrimary || {};
    duplicateAcknowledged = config.duplicateAcknowledged || {};
    if (typeof config.mapZoomSpeed === 'number') mapZoomSpeed = config.mapZoomSpeed;
    if (typeof config.uiScale === 'number') uiScale = config.uiScale;
    if (typeof config.columnWidth === 'number') columnWidth = config.columnWidth;
    applyUiScale();
    applyColumnWidth();
    if (typeof config.columnScrollSpeed === 'number') columnScrollSpeed = config.columnScrollSpeed;
    // The uncategorized column used to sit collapsed at the far right, so every
    // sorting session began with a horizontal scroll to reach the mods that need
    // sorting. Dock it once by default; afterwards the button wins.
    if (!config.pinDefaultApplied) {
      uncategorizedPinned = true;
      config.pinDefaultApplied = true;
    } else {
      uncategorizedPinned = config.uncategorizedPinned === true;
    }
    if (uncategorizedPinned) {
      pinUncatBtn.classList.add('btn-pinned-active');
      pinUncatBtn.textContent = t('toolbar.unpinUncat');
    }
    // Default to Kenshi theme unless explicitly set to false
    if (config.kenshiTheme !== false) {
      document.body.classList.add('kenshi-theme');
      themeToggleCb.checked = true;
    }
    tutorialDismissed = config.tutorialDismissed || false;
    hideUncatWarning = Boolean(config.hideUncatWarning);
    verticalLayout = Boolean(config.verticalLayout);
    if (verticalLayout) {
      columnsContainer.classList.add('vertical');
      layoutToggleBtn.title = t('layout.switchHorizontal');
    }
    if (Array.isArray(config.minimizedCategories)) {
      minimizedCategories = new Set(config.minimizedCategories);
    }
    if (typeof config.detailPanelWidth === 'number' && config.detailPanelWidth >= 100) {
      detailPanelWidth = config.detailPanelWidth;
      detailPanel.style.width = `${detailPanelWidth}px`;
    }
    if (typeof config.pinnedPanelWidth === 'number' && config.pinnedPanelWidth >= 150) {
      pinnedPanelWidth = config.pinnedPanelWidth;
      pinnedPanel.style.width = `${pinnedPanelWidth}px`;
    }
    pinnedUncatSide = config.pinnedUncatSide === 'right' ? 'right' : 'left';
    applyPinnedUncatSide();
    if (!tutorialDismissed) {
      tutorialModal.classList.remove('hidden');
    }
    ensureDefaultCategories();
    if (ensureTranslationsCategory()) persistConfig();
    await initProfiles();
    showMainScreen();
    autoCheckForUpdate();
  } else {
    config = config || { categories: [], modCategories: {}, modOrders: {} };
    // Default to Kenshi theme on first launch
    document.body.classList.add('kenshi-theme');
    themeToggleCb.checked = true;
    ensureDefaultCategories();
    setupScreen.classList.remove('hidden');
    autoDetect();
  }
}

// ==================== In-App Feedback Modal ====================
const FEEDBACK_HISTORY_KEY = 'beep_feedback_history_v1';
const FEEDBACK_RELAY_URL = 'https://feedback.944695239.xyz';
const FEEDBACK_APP_ID = 'beep';
const FEEDBACK_MAX_SHOTS = 4;
const recentFeedbackErrors = [];

window.addEventListener('error', (ev) => {
  const msg = String(ev?.message || 'Runtime error').slice(0, 200);
  recentFeedbackErrors.push(`${new Date().toISOString().slice(11, 19)} [error] ${msg}`);
  if (recentFeedbackErrors.length > 12) recentFeedbackErrors.shift();
});

window.addEventListener('unhandledrejection', (ev) => {
  const reason = ev?.reason?.message || String(ev?.reason || 'Unhandled rejection');
  recentFeedbackErrors.push(`${new Date().toISOString().slice(11, 19)} [rejection] ${String(reason).slice(0, 200)}`);
  if (recentFeedbackErrors.length > 12) recentFeedbackErrors.shift();
});

const feedbackModal = document.getElementById('feedback-modal');
const feedbackBtn = document.getElementById('feedback-btn');
const moreFeedbackBtn = document.getElementById('more-feedback-btn');
const feedbackXBtn = document.getElementById('feedback-x-btn');
const feedbackCancelBtn = document.getElementById('feedback-cancel-btn');
const feedbackSubmitBtn = document.getElementById('feedback-submit-btn');
const feedbackChips = document.getElementById('feedback-chips');
const feedbackTitleInput = document.getElementById('feedback-title-input');
const feedbackDescInput = document.getElementById('feedback-desc-input');
const feedbackDropzone = document.getElementById('feedback-dropzone');
const feedbackFileInput = document.getElementById('feedback-file-input');
const feedbackThumbs = document.getElementById('feedback-thumbs');
const feedbackShotCount = document.getElementById('feedback-shot-count');
const feedbackIncludeDiag = document.getElementById('feedback-include-diag');
const feedbackDiagPreview = document.getElementById('feedback-diag-preview');
const feedbackResult = document.getElementById('feedback-result');
const feedbackHistoryWrap = document.getElementById('feedback-history-wrap');
const feedbackHistoryList = document.getElementById('feedback-history-list');
const feedbackLightbox = document.getElementById('feedback-lightbox');
const feedbackLightboxImg = document.getElementById('feedback-lightbox-img');

let feedbackCategory = 'bug';
let feedbackScreenshots = [];
let feedbackSubmitting = false;

function scrubFeedbackText(text) {
  return String(text || '')
    .replace(/([A-Za-z]:\\Users\\)[^\\/\r\n"']+/gi, '$1%USER%')
    .replace(/(\/Users\/|\/home\/)[^/\r\n"']+/g, '$1~')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED_TOKEN]');
}

function collectFeedbackDiagnostics() {
  const totalMods = Array.isArray(mods) ? mods.length : 0;
  const activeCount = Array.isArray(mods) ? mods.filter((m) => isActiveSlot(m)).length : 0;
  const steamCount = Array.isArray(mods) ? mods.filter((m) => m.source === 'steam').length : 0;
  const locale = (config && config.language) || document.documentElement.lang || 'en';
  const lines = [
    `BEEP Version: ${appVersionTag || 'unknown'}`,
    `Platform: ${window.api?.platform || navigator.platform || 'unknown'}`,
    `Locale: ${locale}`,
    `Theme: ${document.body.classList.contains('kenshi-theme') ? 'kenshi' : 'dark'}`,
    `Game Folder Configured: ${Boolean(config && config.gamePath)}`,
    `Steam Workshop Configured: ${Boolean(config && config.steamPath)}`,
    `Proxy Configured: ${Boolean(config && config.proxyUrl)}`,
    `Mods: ${totalMods} total / ${activeCount} active / ${steamCount} steam`,
  ];

  if (Array.isArray(translateProviders) && translateProviders.length > 0) {
    const p = translateProviders[0];
    lines.push(`Unilang: ${p.status || 'unknown'}${p.version ? ` (${p.version})` : ''}`);
  }
  if (externalTools) {
    const kp = externalTools.kenshiPatcher?.found ? 'found' : 'missing';
    const kf = externalTools.kenshiFixer?.found ? 'found' : 'missing';
    lines.push(`External Tools: KenshiPatcher=${kp}, KenshiFixer=${kf}`);
  }
  if (recentFeedbackErrors.length > 0) {
    lines.push('', 'Recent Errors:', ...recentFeedbackErrors);
  }
  return scrubFeedbackText(lines.join('\n'));
}

function loadFeedbackHistory() {
  try {
    const raw = localStorage.getItem(FEEDBACK_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function saveFeedbackHistoryItem(item) {
  const list = loadFeedbackHistory().filter((x) => x.id !== item.id);
  list.unshift(item);
  try {
    localStorage.setItem(FEEDBACK_HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    // ignore storage quota errors
  }
  renderFeedbackHistory();
}

function renderFeedbackHistory() {
  if (!feedbackHistoryWrap || !feedbackHistoryList) return;
  const items = loadFeedbackHistory();
  if (items.length === 0) {
    feedbackHistoryWrap.classList.add('hidden');
    feedbackHistoryList.innerHTML = '';
    return;
  }
  feedbackHistoryWrap.classList.remove('hidden');
  feedbackHistoryList.innerHTML = '';
  for (const item of items.slice(0, 5)) {
    const row = document.createElement('div');
    row.className = 'feedback-history-row';

    const main = document.createElement('div');
    main.className = 'feedback-history-main';
    const titleEl = document.createElement('div');
    titleEl.className = 'feedback-history-title';
    titleEl.textContent = item.title || item.id;
    const metaEl = document.createElement('div');
    metaEl.className = 'feedback-history-meta';
    const tag = item.github_issue_number > 0
      ? `#${item.github_issue_number}`
      : item.id;
    metaEl.textContent = `${tag} · ${item.status || 'submitted'}`;
    main.appendChild(titleEl);
    main.appendChild(metaEl);
    row.appendChild(main);

    if (item.github_issue_url) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn';
      openBtn.textContent = t('feedback.openIssue');
      openBtn.addEventListener('click', () => {
        window.api?.openExternal?.(item.github_issue_url);
      });
      row.appendChild(openBtn);
    }
    feedbackHistoryList.appendChild(row);
  }
}

function renderFeedbackThumbs() {
  if (!feedbackThumbs || !feedbackShotCount) return;
  feedbackShotCount.textContent = `${feedbackScreenshots.length} / ${FEEDBACK_MAX_SHOTS}`;
  if (feedbackScreenshots.length === 0) {
    feedbackThumbs.classList.add('hidden');
    feedbackThumbs.innerHTML = '';
    return;
  }
  feedbackThumbs.classList.remove('hidden');
  feedbackThumbs.innerHTML = '';
  feedbackScreenshots.forEach((dataUrl, idx) => {
    const item = document.createElement('div');
    item.className = 'feedback-thumb-item';

    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = `Screenshot ${idx + 1}`;
    img.addEventListener('click', () => {
      if (feedbackLightbox && feedbackLightboxImg) {
        feedbackLightboxImg.src = dataUrl;
        feedbackLightbox.classList.remove('hidden');
      }
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'feedback-thumb-remove';
    del.textContent = '×';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      feedbackScreenshots.splice(idx, 1);
      renderFeedbackThumbs();
    });

    item.appendChild(img);
    item.appendChild(del);
    feedbackThumbs.appendChild(item);
  });
}

function compressFeedbackImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const maxSide = 1920;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const scale = Math.min(maxSide / width, maxSide / height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        let out = canvas.toDataURL('image/webp', 0.85);
        if (!out.startsWith('data:image/webp')) {
          out = canvas.toDataURL('image/jpeg', 0.85);
        }
        resolve(out);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

async function addFeedbackImageFiles(files) {
  const list = Array.from(files || []).filter((f) => f && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(f.type));
  if (list.length === 0) return;

  for (const file of list) {
    if (feedbackScreenshots.length >= FEEDBACK_MAX_SHOTS) {
      showToast(t('feedback.maxScreenshots', { max: FEEDBACK_MAX_SHOTS }), 'warn');
      break;
    }
    try {
      const compressed = await compressFeedbackImage(file);
      feedbackScreenshots.push(compressed);
    } catch {
      showToast(t('feedback.imageReadError'), 'error');
    }
  }
  renderFeedbackThumbs();
}

function buildFeedbackMarkdownFallback() {
  const title = (feedbackTitleInput?.value || '').trim();
  const desc = (feedbackDescInput?.value || '').trim();
  const diag = feedbackIncludeDiag?.checked ? collectFeedbackDiagnostics() : '';
  const parts = [
    `### [${feedbackCategory}] ${title}`,
    '',
    desc || '(No description)',
  ];
  if (diag) {
    parts.push('', '```text', diag, '```');
  }
  return parts.join('\n');
}

function showFeedbackResult(kind, renderFn) {
  if (!feedbackResult) return;
  feedbackResult.className = `feedback-result ${kind}`;
  feedbackResult.innerHTML = '';
  renderFn(feedbackResult);
  feedbackResult.classList.remove('hidden');
}

function openFeedbackModal(initialCategory) {
  if (!feedbackModal) return;
  closeDropdowns();
  if (initialCategory) {
    feedbackCategory = initialCategory;
    feedbackChips?.querySelectorAll('.feedback-chip').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.category === feedbackCategory);
    });
  }
  if (feedbackDiagPreview) {
    feedbackDiagPreview.textContent = collectFeedbackDiagnostics();
  }
  if (feedbackResult) {
    feedbackResult.classList.add('hidden');
    feedbackResult.innerHTML = '';
  }
  renderFeedbackThumbs();
  renderFeedbackHistory();
  feedbackModal.classList.remove('hidden');
  setTimeout(() => feedbackTitleInput?.focus(), 30);
}

function closeFeedbackModal() {
  feedbackModal?.classList.add('hidden');
  feedbackLightbox?.classList.add('hidden');
}

function showFeedbackSubmitError(errText) {
  showFeedbackResult('err', (box) => {
    const msg = document.createElement('div');
    msg.textContent = `${t('feedback.submitFailed')}: ${errText}`;
    const actions = document.createElement('div');
    actions.className = 'feedback-result-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.textContent = t('feedback.copyFallback');
    copyBtn.addEventListener('click', () => {
      void navigator.clipboard?.writeText(buildFeedbackMarkdownFallback());
      showToast(t('feedback.fallbackCopied'), 'success');
      window.api?.openExternal?.(`${REPO_URL}/issues/new`);
    });
    actions.appendChild(copyBtn);
    box.appendChild(msg);
    box.appendChild(actions);
  });
}

async function submitFeedbackForm(options = {}) {
  if (feedbackSubmitting) return;
  const title = (feedbackTitleInput?.value || '').trim();
  if (title.length < 2) {
    showToast(t('feedback.titleRequired'), 'warn');
    feedbackTitleInput?.focus();
    return;
  }

  feedbackSubmitting = true;
  if (feedbackSubmitBtn) {
    feedbackSubmitBtn.disabled = true;
    feedbackSubmitBtn.textContent = t('feedback.submitting');
  }

  const locale = (config && config.language) || document.documentElement.lang || 'en';
  const payload = {
    category: feedbackCategory,
    title,
    description: (feedbackDescInput?.value || '').trim(),
    locale,
    diagnostics: feedbackIncludeDiag?.checked ? collectFeedbackDiagnostics() : '',
    screenshotsB64: feedbackScreenshots.slice(0, FEEDBACK_MAX_SHOTS),
    forceCreate: Boolean(options.forceCreate),
  };

  try {
    let res;
    if (window.api && typeof window.api.submitFeedback === 'function') {
      res = await window.api.submitFeedback(payload);
    } else {
      const resp = await fetch(`${FEEDBACK_RELAY_URL}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Feedback-App': FEEDBACK_APP_ID },
        body: JSON.stringify({
          app: FEEDBACK_APP_ID,
          category: payload.category,
          title: payload.title,
          description: payload.description,
          app_version: appVersionTag || 'web',
          channel: 'web',
          os: navigator.platform || 'unknown',
          locale: payload.locale,
          diagnostics: payload.diagnostics,
          screenshots_b64: payload.screenshotsB64,
          force_create: payload.forceCreate,
        }),
      });
      res = await resp.json();
    }

    if (res && res.ok) {
      if (res.status === 'faq' && res.faq_reply) {
        showFeedbackResult('info', (box) => {
          const heading = document.createElement('div');
          heading.textContent = t('feedback.faqTitle');
          const pre = document.createElement('div');
          pre.className = 'feedback-faq-text';
          pre.textContent = res.faq_reply;
          const actions = document.createElement('div');
          actions.className = 'feedback-result-actions';
          const forceBtn = document.createElement('button');
          forceBtn.type = 'button';
          forceBtn.className = 'btn';
          forceBtn.textContent = t('feedback.forceSubmit');
          forceBtn.addEventListener('click', () => {
            void submitFeedbackForm({ forceCreate: true });
          });
          actions.appendChild(forceBtn);
          box.appendChild(heading);
          box.appendChild(pre);
          box.appendChild(actions);
        });
      } else {
        const issueNo = Number(res.github_issue_number || 0);
        const issueUrl = String(res.github_issue_url || '');
        saveFeedbackHistoryItem({
          id: res.id || `FB-${Date.now()}`,
          title,
          status: res.status || 'synced',
          github_issue_number: issueNo,
          github_issue_url: issueUrl,
          createdAt: Date.now(),
        });

        showFeedbackResult('ok', (box) => {
          const msg = document.createElement('div');
          if (res.status === 'duplicate' && issueNo > 0) {
            msg.textContent = t('feedback.duplicateMatched', { num: issueNo });
          } else if (issueNo > 0) {
            msg.textContent = t('feedback.submittedIssue', { num: issueNo });
          } else {
            msg.textContent = t('feedback.submittedQueued', { id: res.id || '' });
          }
          box.appendChild(msg);
          if (issueUrl) {
            const actions = document.createElement('div');
            actions.className = 'feedback-result-actions';
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'btn btn-primary';
            openBtn.textContent = t('feedback.openIssue');
            openBtn.addEventListener('click', () => window.api?.openExternal?.(issueUrl));
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'btn';
            copyBtn.textContent = t('feedback.copyLink');
            copyBtn.addEventListener('click', () => {
              void navigator.clipboard?.writeText(issueUrl);
              showToast(t('feedback.linkCopied'), 'success');
            });
            actions.appendChild(openBtn);
            actions.appendChild(copyBtn);
            box.appendChild(actions);
          }
        });

        if (feedbackTitleInput) feedbackTitleInput.value = '';
        if (feedbackDescInput) feedbackDescInput.value = '';
        feedbackScreenshots = [];
        renderFeedbackThumbs();
      }
    } else {
      showFeedbackSubmitError((res && res.error) || t('feedback.submitFailed'));
    }
  } catch (err) {
    showFeedbackSubmitError(err?.message || err);
  } finally {
    feedbackSubmitting = false;
    if (feedbackSubmitBtn) {
      feedbackSubmitBtn.disabled = false;
      feedbackSubmitBtn.textContent = t('feedback.submit');
    }
  }
}

feedbackBtn?.addEventListener('click', () => openFeedbackModal());
moreFeedbackBtn?.addEventListener('click', () => openFeedbackModal());
feedbackXBtn?.addEventListener('click', closeFeedbackModal);
feedbackCancelBtn?.addEventListener('click', closeFeedbackModal);
feedbackSubmitBtn?.addEventListener('click', () => void submitFeedbackForm());
feedbackLightbox?.addEventListener('click', () => feedbackLightbox.classList.add('hidden'));

feedbackModal?.addEventListener('click', (e) => {
  if (e.target === feedbackModal) closeFeedbackModal();
});

feedbackChips?.addEventListener('click', (e) => {
  const btn = e.target.closest('.feedback-chip');
  if (!btn || !btn.dataset.category) return;
  feedbackCategory = btn.dataset.category;
  feedbackChips.querySelectorAll('.feedback-chip').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
});

feedbackDropzone?.addEventListener('click', () => feedbackFileInput?.click());
feedbackDropzone?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    feedbackFileInput?.click();
  }
});
feedbackFileInput?.addEventListener('change', (e) => {
  void addFeedbackImageFiles(e.target.files);
  e.target.value = '';
});
feedbackDropzone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  feedbackDropzone.classList.add('dragover');
});
feedbackDropzone?.addEventListener('dragleave', () => {
  feedbackDropzone.classList.remove('dragover');
});
feedbackDropzone?.addEventListener('drop', (e) => {
  e.preventDefault();
  feedbackDropzone.classList.remove('dragover');
  void addFeedbackImageFiles(e.dataTransfer?.files);
});

document.addEventListener('paste', (e) => {
  if (!feedbackModal || feedbackModal.classList.contains('hidden')) return;
  const items = Array.from(e.clipboardData?.items || []);
  const imageFiles = items
    .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (imageFiles.length > 0) {
    e.preventDefault();
    void addFeedbackImageFiles(imageFiles);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (feedbackLightbox && !feedbackLightbox.classList.contains('hidden')) {
      feedbackLightbox.classList.add('hidden');
      return;
    }
    if (feedbackModal && !feedbackModal.classList.contains('hidden')) {
      closeFeedbackModal();
      return;
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
    if (mainScreen && !mainScreen.classList.contains('hidden')) {
      e.preventDefault();
      openFeedbackModal();
    }
  }
});

init();
