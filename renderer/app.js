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
    (healthCenterController.getPendingWorkshopUpdates() || []).map((u) => u.id).filter(Boolean),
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

async function applyCreateLinksResult(result) {
  if (result.needsAdmin) {
    setStatus(t('status.linksNeedAdmin'), 'error');
    const restart = await showConfirmModal(t('confirm.adminRelaunch'), false);
    if (restart) window.api.relaunchAsAdmin();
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

// ===== Conflict Detection & Conflicts Tab (migrated to renderer/src/features/conflicts-tab.ts) =====

let scanInProgress = false;
const conflictsTabController = window.BeepConflictsTab.installConflictsTabFeature({
  UNCATEGORIZED,
  getConfig: () => config,
  getMods: () => mods,
  getCategories: () => categories,
  getModOrders: () => modOrders,
  setModOrders: (next) => { modOrders = next; },
  getConflictData: () => conflictData,
  setConflictData: (next) => { conflictData = next; },
  getConflictsStale: () => conflictsStale,
  setConflictsStale: (val) => { conflictsStale = val; },
  getSelectedMod: () => selectedMod,
  setSelectedMod: (mod) => { selectedMod = mod; },
  getSelectedMods: () => selectedMods,
  setLastClickedMod: (mod) => { lastClickedMod = mod; },
  computeLoadOrder: () => computeLoadOrder(),
  isActiveSlot: (mod) => isActiveSlot(mod),
  categoryLabel: (cat) => categoryLabel(cat),
  setModActive: (filename, active) => setModActive(filename, active),
  moveModRelativeTo: (selected, otherFilename, afterOther) => moveModRelativeTo(selected, otherFilename, afterOther),
  pushUndo: () => pushUndo(),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  updateConflictsTabBadge: () => updateConflictsTabBadge(),
  isHealthModalOpen: () => Boolean(healthModal && !healthModal.classList.contains('hidden')),
  renderHealthModal: () => renderHealthModal(),
  switchToTab: (tabName) => detailPanelController.switchToTabName(tabName),
  isConflictsTabActive: () => detailPanelController.isConflictsTabActive(),
  showZoneOnMap: (zoneFile) => showZoneOnMap(zoneFile),
  showConfirmModal: (msg, isDanger) => showConfirmModal(msg, isDanger),
  setStatus: (msg, type) => setStatus(msg, type),
  setBusy: (msg) => setBusy(msg),
  clearBusy: () => clearBusy(),
  onScanInProgressChange: (val) => { scanInProgress = val; },
});

function runConflictCheck(opts) {
  return conflictsTabController.runConflictCheck(opts);
}
function getConflictRelationship(selfFilename, otherFilename, selfConflicts) {
  return conflictsTabController.getConflictRelationship(selfFilename, otherFilename, selfConflicts);
}
function modConflictSeverity(filename) {
  return conflictsTabController.modConflictSeverity(filename);
}
function deadConflictMods() {
  return conflictsTabController.deadConflictMods();
}
function uniqueConflictList() {
  return conflictsTabController.uniqueConflictList();
}
function optimizeConflicts() {
  return conflictsTabController.optimizeConflicts();
}
function openModPage(mod) {
  conflictsTabController.openModPage(mod);
}
function renderConflictsTab() {
  conflictsTabController.renderConflictsTab();
}

// ===== Export / Import Mod List (migrated to renderer/src/features/mod-list-io.ts) =====

const importDiffModal = document.getElementById('import-diff-modal');
const modListIOController = window.BeepModListIO.installModListIOFeature({
  UNCATEGORIZED,
  getDefaultCategories: () => DEFAULT_CATEGORIES,
  getConfig: () => config,
  getMods: () => mods,
  getCategories: () => categories,
  setCategories: (next) => { categories = next; },
  getModCategories: () => modCategories,
  setModCategories: (next) => { modCategories = next; },
  getModOrders: () => modOrders,
  setModOrders: (next) => { modOrders = next; },
  setModNotes: (next) => { modNotes = next; },
  getUndoStack: () => undoStack,
  getRedoStack: () => redoStack,
  clearConflictsState: () => {
    conflictData = null;
    conflictsStale = false;
  },
  getModsForCategory: (catId) => getModsForCategory(catId),
  generateId: () => generateId(),
  profileSnapshot: (name, overrides) => profileSnapshot(name, overrides),
  pushUndo: () => pushUndo(),
  setModActive: (filename, active) => setModActive(filename, active),
  sanitizeModOrders: () => sanitizeModOrders(),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  updateProfileLabel: () => updateProfileLabel(),
  updateUndoRedoButtons: () => updateUndoRedoButtons(),
  renderColumns: () => renderColumns(),
  setStatus: (msg, type) => setStatus(msg, type),
  withBusyButton: (btn, fn) => withBusyButton(btn, fn),
});

function parseImportedModList(content) {
  return modListIOController.parseImportedModList(content);
}
function computeImportedListDiff(parsed) {
  return modListIOController.computeImportedListDiff(parsed);
}
function applyParsedModList(parsed, asNewProfile, defaultProfileName) {
  return modListIOController.applyParsedModList(parsed, asNewProfile, defaultProfileName);
}
function closeImportDiffModal() {
  modListIOController.closeImportDiffModal();
}
function openImportDiffModal(parsed, fileName) {
  modListIOController.openImportDiffModal(parsed, fileName);
}

// ===== Update Check, Update Modal & Settings Modal (migrated to renderer/src/features/settings-update.ts) =====

const updateBtn = document.getElementById('update-btn');
const updateModal = document.getElementById('update-modal');
const appSettingsModal = document.getElementById('app-settings-modal');

const settingsUpdateController = window.BeepSettingsUpdate.installSettingsUpdateFeature({
  RELEASES_URL,
  DEFAULT_MAP_ZOOM_SPEED,
  DEFAULT_COLUMN_SCROLL_SPEED,
  getAppVersionTag: () => appVersionTag,
  getConfig: () => config,
  getMapZoomSpeed: () => mapZoomSpeed,
  setMapZoomSpeed: (val) => { mapZoomSpeed = val; },
  getColumnScrollSpeed: () => columnScrollSpeed,
  setColumnScrollSpeed: (val) => { columnScrollSpeed = val; },
  getUiScale: () => uiScale,
  setUiScale: (val) => { uiScale = val; },
  getColumnWidth: () => columnWidth,
  setColumnWidth: (val) => { columnWidth = val; },
  getPinnedUncatSide: () => pinnedUncatSide,
  setPinnedUncatSide: (val) => { pinnedUncatSide = val; },
  getHideUncatWarning: () => hideUncatWarning,
  setHideUncatWarning: (val) => { hideUncatWarning = val; },
  setUncatWarningDismissedSession: (val) => { uncatWarningDismissedSession = val; },
  changeLanguage: (locale) => changeLanguage(locale),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  updateUncatWarningBar: () => updateUncatWarningBar(),
  showConfirmModal: (msg, isDanger) => showConfirmModal(msg, isDanger),
  setStatus: (msg, type) => setStatus(msg, type),
  setBusy: (msg) => setBusy(msg),
  showToast: (msg, type) => showToast(msg, type),
});

function doUpdate(info) {
  return settingsUpdateController.doUpdate(info);
}
function closeUpdateModal() {
  settingsUpdateController.closeUpdateModal();
}
function stripInlineMd(s) {
  return settingsUpdateController.stripInlineMd(s);
}
function renderUpdateNotes(body, container) {
  settingsUpdateController.renderUpdateNotes(body, container);
}
function autoCheckForUpdate() {
  return settingsUpdateController.autoCheckForUpdate();
}
function applyUiScale() {
  settingsUpdateController.applyUiScale();
}
function applyColumnWidth() {
  settingsUpdateController.applyColumnWidth();
}
function applyPinnedUncatSide() {
  settingsUpdateController.applyPinnedUncatSide();
}
function closeSettingsModal() {
  settingsUpdateController.closeSettingsModal();
}
function syncSettingsUI() {
  settingsUpdateController.syncSettingsUI();
}

// ===== Zone Map Modal (migrated to renderer/src/features/zone-map.ts) =====

const zoneMapModal = document.getElementById('zone-map-modal');
const zoneMapController = window.BeepZoneMap.installZoneMapModal({
  getConflictData: () => conflictData,
  runConflictCheck: () => runConflictCheck(),
  getConfig: () => config,
  getMapZoomSpeed: () => mapZoomSpeed,
});

function closeZoneMapModal() {
  zoneMapController.close();
}

function showZoneOnMap(zoneFile) {
  zoneMapController.showZoneOnMap(zoneFile);
}

// ===== Status Bar, Load Order, Category Helpers, Persist, Undo/Redo & Board Rendering (migrated to renderer/src/features/{state-persist,board}.ts) =====

const statePersistController = window.BeepStatePersist.installStatePersistFeature({
  getMods: () => mods,
  getSelectedMod: () => selectedMod,
  setSelectedMod: (m) => { selectedMod = m; },
  getSelectedMods: () => selectedMods,
  getLastClickedMod: () => lastClickedMod,
  setLastClickedMod: (m) => { lastClickedMod = m; },
  getConfig: () => config,
  getCategories: () => categories,
  setCategories: (c) => { categories = c; },
  getModCategories: () => modCategories,
  setModCategories: (m) => { modCategories = m; },
  getModOrders: () => modOrders,
  setModOrders: (m) => { modOrders = m; },
  getModNotes: () => modNotes,
  setModNotes: (m) => { modNotes = m; },
  getIgnoredMods: () => ignoredMods,
  setIgnoredMods: (s) => { ignoredMods = s; },
  getAutoIgnoredTools: () => autoIgnoredTools,
  getDuplicatePrimary: () => duplicatePrimary,
  getDuplicateAcknowledged: () => duplicateAcknowledged,
  getUncategorizedPinned: () => uncategorizedPinned,
  getPinnedUncatSide: () => pinnedUncatSide,
  getTutorialDismissed: () => tutorialDismissed,
  getHideUncatWarning: () => hideUncatWarning,
  getVerticalLayout: () => verticalLayout,
  getMinimizedCategories: () => minimizedCategories,
  getDetailPanelWidth: () => detailPanelWidth,
  getPinnedPanelWidth: () => pinnedPanelWidth,
  getConflictData: () => conflictData,
  getConflictsStale: () => conflictsStale,
  setConflictsStale: (v) => { conflictsStale = v; },
  getActiveOnlyFilter: () => activeOnlyFilter,
  getBoardFilter: () => boardFilter,
  setBoardFilter: (v) => { boardFilter = v; },
  getSearchScope: () => searchScope,
  getUncategorizedId: () => UNCATEGORIZED,
  getMainScreen: () => mainScreen,
  getStatusBar: () => statusBar,
  getContextMenu: () => contextMenu,
  getModContextMenu: () => modContextMenu,
  getTabConflicts: () => tabConflicts,
  getGlobalSearchInput: () => globalSearchInput,
  isActiveSlot: (m) => isActiveSlot(m),
  setModActive: (fn, active) => setModActive(fn, active),
  findDepMod: (dep) => findDepMod(dep),
  getBoardFilterContext: () => getBoardFilterContext(),
  updateBoardFilterUI: () => updateBoardFilterUI(),
  renderConflictsTab: () => renderConflictsTab(),
  profileSnapshot: (name, existing) => profileSnapshot(name, existing),
  moveMod: (mod, catId, beforeFn, isBulk) => moveMod(mod, catId, beforeFn, isBulk),
  hideContextMenu: () => hideContextMenu(),
  clearDetailBackStack: () => detailPanelController.clearBackStack(),
  renderColumns: (opts) => renderColumns(opts),
});

const {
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
  syncModCategories,
} = statePersistController;

const boardController = window.BeepBoard.installBoardFeature({
  getMods: () => mods,
  getSelectedMod: () => selectedMod,
  setSelectedMod: (m) => { selectedMod = m; },
  getSelectedMods: () => selectedMods,
  setSelectedMods: (s) => { selectedMods = s; },
  getLastClickedMod: () => lastClickedMod,
  setLastClickedMod: (m) => { lastClickedMod = m; },
  getConfig: () => config,
  getCategories: () => categories,
  getModNotes: () => modNotes,
  getIgnoredMods: () => ignoredMods,
  getLinkedMods: () => linkedMods,
  getJustMovedMods: () => justMovedMods,
  getMinimizedCategories: () => minimizedCategories,
  getDuplicatePrimary: () => duplicatePrimary,
  getDuplicateAcknowledged: () => duplicateAcknowledged,
  getConflictData: () => conflictData,
  getVerticalLayout: () => verticalLayout,
  getUncategorizedPinned: () => uncategorizedPinned,
  getActiveOnlyFilter: () => activeOnlyFilter,
  getBoardFilter: () => boardFilter,
  getUncategorizedId: () => UNCATEGORIZED,
  getColumnsContainer: () => columnsContainer,
  getColorPicker: () => colorPicker,
  getGlobalSearchInput: () => globalSearchInput,
  getTabConflicts: () => tabConflicts,
  syncDuplicateCategories: () => syncDuplicateCategories(),
  isActiveSlot: (m) => isActiveSlot(m),
  findDepMod: (dep) => findDepMod(dep),
  getBoardFilterContext: () => getBoardFilterContext(),
  getModsForCategory: (catId, includeIgnored) => getModsForCategory(catId, includeIgnored),
  getVisibleModsInCategory: (catId) => statePersistController.getVisibleModsInCategory(catId),
  getAllModsVisualOrder: () => statePersistController.getAllModsVisualOrder(),
  getSelectedPrimaryMods: () => getSelectedPrimaryMods(),
  categoryLabel: (cat) => categoryLabel(cat),
  workshopUpdateFor: (mod) => workshopUpdateFor(mod),
  getConflictRelationship: (sel, other, c) => getConflictRelationship(sel, other, c),
  showInputModal: (p, d) => showInputModal(p, d),
  showConfirmModal: (m, d) => showConfirmModal(m, d),
  pushUndo: () => pushUndo(),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  loadMods: () => loadMods(),
  setStatus: (msg, type) => setStatus(msg, type),
  moveMod: (mod, catId, beforeFn, isBulk) => moveMod(mod, catId, beforeFn, isBulk),
  toggleModActive: (mod) => toggleModActive(mod),
  setModsActiveBulk: (list, on) => setModsActiveBulk(list, on),
  setModsIgnoredBulk: (list, ign) => setModsIgnoredBulk(list, ign),
  clearMultiSelection: () => clearMultiSelection(),
  showContextMenu: (x, y, catId) => showContextMenu(x, y, catId),
  showModContextMenu: (x, y, mod) => showModContextMenu(x, y, mod),
  clearDetailBackStack: () => detailPanelController.clearBackStack(),
  updateDetailPanel: () => updateDetailPanel(),
  updateDepStatus: () => updateDepStatus(),
  updateHealthBadge: () => updateHealthBadge(),
  updateActiveOnlyBtn: () => updateActiveOnlyBtn(),
  updateUncatWarningBar: () => updateUncatWarningBar(),
  updateSaveStateUI: () => updateSaveStateUI(),
  updateUndoRedoButtons: () => updateUndoRedoButtons(),
  updateCollapseAllBtn: () => updateCollapseAllBtn(),
  updateBoardFilterUI: () => updateBoardFilterUI(),
  updateConflictsTabBadge: () => updateConflictsTabBadge(),
  updateExtensionsButtonState: () => updateExtensionsButtonState(),
  applyGlobalSearchFilter: () => applyGlobalSearchFilter(),
  renderConflictsTab: () => renderConflictsTab(),
});

const {
  renderColumns,
  reorderCategory,
  useDuplicateCopy,
} = boardController;

// ===== Health Center, Extensions, AutoFix, Crash Doctor & Unilang (migrated to renderer/src/features/{extensions,health-center}.ts) =====

const healthModal = document.getElementById('health-modal');
const healthBody = document.getElementById('health-body');
const healthBtn = document.getElementById('health-btn');
const healthBadge = document.getElementById('health-badge');
const extensionsModal = document.getElementById('extensions-modal');
const extensionsBody = document.getElementById('extensions-body');
const extensionsBtn = document.getElementById('extensions-btn');

const { healthButton } = window.BeepExtensions;

const extensionsController = window.BeepExtensions.installExtensionsFeature({
  getMods: () => mods,
  getConfig: () => config,
  getCategories: () => categories,
  getModCategories: () => modCategories,
  getModOrders: () => modOrders,
  getConflictData: () => conflictData,
  getUncategorizedId: () => UNCATEGORIZED,
  isActiveSlot: (m) => isActiveSlot(m),
  setModActive: (fn, active) => setModActive(fn, active),
  setLastSavedLoadOrder: (order) => { lastSavedLoadOrder = order; },
  updateSaveStateUI: () => updateSaveStateUI(),
  computeLoadOrder: () => computeLoadOrder(),
  loadMods: () => loadMods(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  setStatus: (msg, type) => setStatus(msg, type),
  showToast: (msg, type) => showToast(msg, type),
  formatUgcError: (res) => formatUgcError(res),
  getHealthModal: () => healthModal,
  getHealthBody: () => healthBody,
  getExtensionsModal: () => extensionsModal,
  getExtensionsBody: () => extensionsBody,
  getExtensionsBtn: () => extensionsBtn,
  updateHealthBadge: () => updateHealthBadge(),
  renderHealthModal: () => renderHealthModal(),
  closeHealthModal: () => closeHealthModal(),
  locateFromHealth: (fn) => locateFromHealth(fn),
});

const healthCenterController = window.BeepHealthCenter.installHealthCenterFeature({
  getMods: () => mods,
  getConfig: () => config,
  getModOrders: () => modOrders,
  getIgnoredMods: () => ignoredMods,
  getLinkedMods: () => linkedMods,
  getReKenshiJunctionMods: () => reKenshiJunctionMods,
  getDuplicateAcknowledged: () => duplicateAcknowledged,
  getConflictData: () => conflictData,
  getConflictsStale: () => conflictsStale,
  setConflictsStale: (val) => { conflictsStale = val; },
  getScanInProgress: () => scanInProgress,
  getExtensions: () => extensionsController,
  findDepMod: (dep) => findDepMod(dep),
  isActiveSlot: (m) => isActiveSlot(m),
  setModActive: (fn, active) => setModActive(fn, active),
  setSelectionState: (target) => {
    selectedMod = target;
    selectedMods = new Set([target.filename]);
    lastClickedMod = target;
  },
  computeLoadOrder: () => computeLoadOrder(),
  getWorkshopId: (m) => getWorkshopId(m),
  loadMods: () => loadMods(),
  persistConfig: () => persistConfig(),
  pushUndo: () => pushUndo(),
  markConflictsStale: () => markConflictsStale(),
  syncModCategories: () => syncModCategories(),
  renderColumns: () => renderColumns(),
  setStatus: (msg, type) => setStatus(msg, type),
  formatUgcError: (res) => formatUgcError(res),
  useDuplicateCopy: (copy) => useDuplicateCopy(copy),
  removeConflictingReKenshiJunctions: (list) => removeConflictingReKenshiJunctions(list),
  linkAllSteamMods: () => linkAllSteamMods(),
  runConflictCheck: (opts) => runConflictCheck(opts),
  modConflictSeverity: (file) => modConflictSeverity(file),
  deadConflictMods: () => deadConflictMods(),
  renderConflictsTab: () => renderConflictsTab(),
  moveModRelativeTo: (mod, targetFn, after) => moveModRelativeTo(mod, targetFn, after),
  openDependencyModal: () => openDependencyModal(),
  switchTab: (tab) => switchTab(tab),
  getTabDetails: () => tabDetails,
  getTabConflicts: () => tabConflicts,
  getHealthModal: () => healthModal,
  getHealthBody: () => healthBody,
  getHealthBtn: () => healthBtn,
  getHealthBadge: () => healthBadge,
});

const {
  updateExtensionsButtonState,
  updateConflictsTabBadge,
  ensureTranslateListener,
  closeExtensionsModal,
} = extensionsController;

const {
  uniqueDeps,
  dependencyReport,
  enableAllDependencies,
  repairLoadOrder,
  workshopUpdateFor,
  updateHealthBadge,
  enableDependenciesForDep,
  renderHealthModal,
  locateFromHealth,
  closeHealthModal,
} = healthCenterController;

Object.defineProperties(window, {
  healthActiveTab: {
    get: () => healthCenterController.getHealthActiveTab(),
    set: (v) => healthCenterController.setHealthActiveTab(v),
    configurable: true,
  },
  autofixReport: {
    get: () => extensionsController.getAutofixReport(),
    set: (v) => extensionsController.setAutofixReport(v),
    configurable: true,
  },
  crashReport: {
    get: () => extensionsController.getCrashReport(),
    set: (v) => extensionsController.setCrashReport(v),
    configurable: true,
  },
});

// ===== Dependency graph (migrated to renderer/src/features/dependency-graph.ts) =====

const dependencyModal = document.getElementById('dependency-modal');
const dependencyGraphController = window.BeepDependencyGraph.installDependencyGraphFeature({
  getMods: () => mods,
  dependencyReport: () => dependencyReport(),
  computeLoadOrder: () => computeLoadOrder(),
  isActiveSlot: (mod) => isActiveSlot(mod),
  uniqueDeps: (mod) => uniqueDeps(mod),
  findDepMod: (dep) => findDepMod(dep),
  locateFromHealth: (filename) => locateFromHealth(filename),
  healthButton: (label, onClick) => healthButton(label, onClick),
  enableDependenciesForDep: (dep) => enableDependenciesForDep(dep),
  enableAllDependencies: () => enableAllDependencies(),
  repairLoadOrder: () => repairLoadOrder(),
  updateHealthBadge: () => updateHealthBadge(),
  closeDropdowns: () => closeDropdowns(),
});

function openDependencyModal() {
  dependencyGraphController.open();
}
function closeDependencyModal() {
  dependencyGraphController.close();
}
function renderDependencyModal() {
  dependencyGraphController.render();
}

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

// ===== Restore load order, Profiles & Workshop Collection Import =====
// Migrated to renderer/src/features/profiles.ts and renderer/src/features/workshop-import.ts

const restoreModal = document.getElementById('restore-modal');
const collectionModal = document.getElementById('collection-modal');

const profilesController = window.BeepProfiles.installProfilesFeature({
  getConfig: () => config,
  getMods: () => mods,
  getCategories: () => categories,
  setCategories: (next) => { categories = next; },
  getModCategories: () => modCategories,
  setModCategories: (next) => { modCategories = next; },
  getModOrders: () => modOrders,
  setModOrders: (next) => { modOrders = next; },
  getModNotes: () => modNotes,
  setModNotes: (next) => { modNotes = next; },
  getIgnoredMods: () => ignoredMods,
  getUncategorizedId: () => UNCATEGORIZED,
  activePrimaryMods: () => activePrimaryMods(),
  pushUndo: () => pushUndo(),
  popUndo: () => { undoStack.pop(); },
  clearUndo: () => { undoStack.length = 0; },
  updateUndoRedoButtons: () => updateUndoRedoButtons(),
  clearConflictData: () => { conflictData = null; },
  loadMods: () => loadMods(),
  applyCategoriesToMods: () => applyCategoriesToMods(),
  sanitizeModOrders: () => sanitizeModOrders(),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  closeDropdowns: () => closeDropdowns(),
  showConfirmModal: (msg, danger) => showConfirmModal(msg, danger),
  showInputModal: (msg, defVal) => showInputModal(msg, defVal),
  showToast: (msg, kind) => showToast(msg, kind),
  setStatus: (msg, kind) => setStatus(msg, kind),
  openCollectionModal: () => workshopImportController.open(),
});

const workshopImportController = window.BeepWorkshopImport.installWorkshopImportFeature({
  getConfig: () => config,
  getMods: () => mods,
  getCategories: () => categories,
  getModCategories: () => modCategories,
  getDefaultCategories: () => DEFAULT_CATEGORIES,
  getUncategorizedId: () => UNCATEGORIZED,
  getWorkshopId: (m) => getWorkshopId(m),
  generateId: () => generateId(),
  normalizeKey: (v) => normalizeKey(v),
  loadMods: () => loadMods(),
  persistConfig: () => persistConfig(),
  loadProfileIntoWorking: (p) => profilesController.loadProfileIntoWorking(p),
  applyCategoriesToMods: () => applyCategoriesToMods(),
  applyProfileActiveMods: (p) => profilesController.applyProfileActiveMods(p),
  sanitizeModOrders: () => sanitizeModOrders(),
  clearUndo: () => { undoStack.length = 0; },
  clearConflictData: () => { conflictData = null; },
  setActiveOnlyFilter: (v) => { activeOnlyFilter = v; },
  updateProfileLabel: () => profilesController.updateProfileLabel(),
  renderColumns: () => renderColumns(),
  pushUndo: () => pushUndo(),
  setModActive: (fn, active) => setModActive(fn, active),
  closeDropdowns: () => closeDropdowns(),
  setStatus: (msg, kind) => setStatus(msg, kind),
});

function openRestoreModal() { return profilesController.openRestoreModal(); }
function closeRestoreModal() { profilesController.closeRestoreModal(); }
function currentProfile() { return profilesController.currentProfile(); }
function profileSnapshot(name, base = {}) { return profilesController.profileSnapshot(name, base); }
function loadProfileIntoWorking(profile) { profilesController.loadProfileIntoWorking(profile); }
function applyProfileActiveMods(profile) { return profilesController.applyProfileActiveMods(profile); }
function applyActiveProfileAfterLoad() { profilesController.applyActiveProfileAfterLoad(); }
function updateProfileLabel() { profilesController.updateProfileLabel(); }
function renderProfileMenu() { profilesController.renderProfileMenu(); }
function switchProfile(id) { return profilesController.switchProfile(id); }
function createProfile() { return profilesController.createProfile(); }
function renameProfileById(targetId) { return profilesController.renameProfileById(targetId); }
function deleteProfileById(targetId) { return profilesController.deleteProfileById(targetId); }
function initProfiles() { return profilesController.initProfiles(); }
function openCollectionModal() { workshopImportController.open(); }
function closeCollectionModal() { workshopImportController.close(); }
function formatUgcError(res) { return workshopImportController.formatUgcError(res); }

// ===== Drag Move, Active/Inactive Toggle, Context Menu, Add & Reset Categories =====
// Migrated to renderer/src/features/mod-actions.ts

const modContextMenu = document.getElementById('mod-context-menu');

const modActionsController = window.BeepModActions.installModActionsFeature({
  UNCATEGORIZED,
  getDefaultCategories: () => DEFAULT_CATEGORIES,
  getConfig: () => config,
  getMods: () => mods,
  getCategories: () => categories,
  setCategories: (next) => { categories = next; },
  getModCategories: () => modCategories,
  setModCategories: (next) => { modCategories = next; },
  getModOrders: () => modOrders,
  setModOrders: (next) => { modOrders = next; },
  getSelectedMods: () => selectedMods,
  getIgnoredMods: () => ignoredMods,
  getLinkedMods: () => linkedMods,
  getReKenshiJunctionMods: () => reKenshiJunctionMods,
  getJustMovedMods: () => justMovedMods,
  getContextTarget: () => contextTarget,
  setContextTarget: (catId) => { contextTarget = catId; },
  setConflictsStale: (val) => { conflictsStale = val; },
  getModsForCategory: (catId) => getModsForCategory(catId),
  isActiveSlot: (mod) => isActiveSlot(mod),
  activePrimaryMods: () => activePrimaryMods(),
  getSelectedPrimaryMods: () => getSelectedPrimaryMods(),
  categoryLabel: (cat) => categoryLabel(cat),
  generateId: () => generateId(),
  randomColor: () => randomColor(),
  pushUndo: () => pushUndo(),
  setModActive: (filename, active) => setModActive(filename, active),
  setModsActiveBulk: (targets, active) => setModsActiveBulk(targets, active),
  setModsIgnoredBulk: (targets, ignored) => setModsIgnoredBulk(targets, ignored),
  moveModsBulkToCategory: (targets, catId) => moveModsBulkToCategory(targets, catId),
  selectAllVisibleInCategory: (catId) => selectAllVisibleInCategory(catId),
  clearMultiSelection: () => clearMultiSelection(),
  openQuickSortModal: () => openQuickSortModal(),
  applyCreateLinksResult: (result) => applyCreateLinksResult(result),
  formatUgcError: (res) => formatUgcError(res),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  renderConflictsTab: () => renderConflictsTab(),
  updateHealthBadge: () => updateHealthBadge(),
  showInputModal: (promptText, defaultValue) => showInputModal(promptText, defaultValue),
  showConfirmModal: (msg, isDanger) => showConfirmModal(msg, isDanger),
  setStatus: (msg, type) => setStatus(msg, type),
});

function moveMod(mod, targetCatId, beforeFilename, skipRender) {
  modActionsController.moveMod(mod, targetCatId, beforeFilename, skipRender);
}
function moveModRelativeTo(mod, otherFilename, after) {
  modActionsController.moveModRelativeTo(mod, otherFilename, after);
}
function toggleModActive(mod) {
  modActionsController.toggleModActive(mod);
}
function clampMenuPosition(menu, x, y) {
  modActionsController.clampMenuPosition(menu, x, y);
}
function showContextMenu(x, y, catId) {
  modActionsController.showContextMenu(x, y, catId);
}
function showModContextMenu(x, y, mod) {
  modActionsController.showModContextMenu(x, y, mod);
}
function hideContextMenu() {
  modActionsController.hideContextMenu();
}

// ===== Detail Panel Tabs, Mod Packs & Detail Panel (migrated to renderer/src/features/detail-panel.ts) =====

const tabDetails = document.getElementById('tab-details');
const tabTutorial = document.getElementById('tab-tutorial');
const tabConflicts = document.getElementById('tab-conflicts');

const detailPanelController = window.BeepDetailPanel.installDetailPanelFeature({
  UNCATEGORIZED,
  getMods: () => mods,
  getCategories: () => categories,
  setCategories: (next) => { categories = next; },
  getModCategories: () => modCategories,
  setModCategories: (next) => { modCategories = next; },
  getModOrders: () => modOrders,
  setModOrders: (next) => { modOrders = next; },
  getModNotes: () => modNotes,
  setModNotes: (next) => { modNotes = next; },
  getSelectedMod: () => selectedMod,
  setSelectedMod: (mod) => { selectedMod = mod; },
  setSelectedMods: (next) => { selectedMods = next; },
  setLastClickedMod: (mod) => { lastClickedMod = mod; },
  getMinimizedCategories: () => minimizedCategories,
  getActiveOnlyFilter: () => activeOnlyFilter,
  setActiveOnlyFilter: (val) => { activeOnlyFilter = val; },
  getBoardFilter: () => boardFilter,
  setBoardFilter: (val) => { boardFilter = val; },
  getSearchScope: () => searchScope,
  setSearchScope: (val) => { searchScope = val; },
  getIgnoredMods: () => ignoredMods,
  getBoardFilterContext: () => getBoardFilterContext(),
  getVerticalLayout: () => verticalLayout,
  getColumnsContainer: () => columnsContainer,
  getDetailPanel: () => detailPanel,
  getDetailContent: () => detailContent,
  activePrimaryMods: () => activePrimaryMods(),
  clearConflictsState: () => {
    conflictData = null;
    conflictsStale = false;
  },
  applyCategoriesToMods: () => applyCategoriesToMods(),
  sanitizeModOrders: () => sanitizeModOrders(),
  syncModCategories: () => syncModCategories(),
  pushUndo: () => pushUndo(),
  persistConfig: () => persistConfig(),
  renderColumns: (opts) => renderColumns(opts),
  renderConflictsTab: () => renderConflictsTab(),
  updateActiveOnlyBtn: () => updateActiveOnlyBtn(),
  updateBoardFilterUI: () => updateBoardFilterUI(),
  findDepMod: (depName) => findDepMod(depName),
  isDepInstalled: (depName) => isDepInstalled(depName),
  showInputModal: (promptText, defaultValue) => showInputModal(promptText, defaultValue),
  showConfirmModal: (msg, isDanger) => showConfirmModal(msg, isDanger),
  setStatus: (msg, type) => setStatus(msg, type),
  cloneJson: (val) => cloneJson(val),
});

function syncModpageState() {
  detailPanelController.syncModpageState();
}
function switchTab(activeTab) {
  detailPanelController.switchTab(activeTab);
}
function refreshPacksList() {
  return detailPanelController.refreshPacksList();
}
function applyPack(pack) {
  return detailPanelController.applyPack(pack);
}
function persistNotesNow() {
  return detailPanelController.persistNotesNow();
}
function locateAndSelectMod(targetMod, pushHistory = true) {
  detailPanelController.locateAndSelectMod(targetMod, pushHistory);
}
function updateDetailPanel() {
  detailPanelController.updateDetailPanel();
}

// ===== AI Sort & Quick Sort (migrated to renderer/src/features/ai-sort.ts) =====

const aiExportModal = document.getElementById('ai-export-modal');
const aiImportModal = document.getElementById('ai-import-modal');
const quickSortModal = document.getElementById('quick-sort-modal');
const aiExportBtn = document.getElementById('ai-export-btn');
const aiImportBtn = document.getElementById('ai-import-btn');

const aiSortController = window.BeepAiSort.installAiSortFeature({
  getMods: () => mods,
  getCategories: () => categories,
  getModCategories: () => modCategories,
  getModOrders: () => modOrders,
  getIgnoredMods: () => ignoredMods,
  getDefaultCategories: () => DEFAULT_CATEGORIES,
  getUncategorizedId: () => UNCATEGORIZED,
  getConflictData: () => conflictData,
  getConflictsStale: () => conflictsStale,
  uniqueConflictList: () => uniqueConflictList(),
  deadConflictMods: () => deadConflictMods(),
  activePrimaryMods: () => activePrimaryMods(),
  uniqueModCount: () => uniqueModCount(),
  getModsForCategory: (catId) => getModsForCategory(catId),
  categoryLabel: (cat) => categoryLabel(cat),
  ensureDefaultCategories: () => ensureDefaultCategories(),
  generateId: () => generateId(),
  moveMod: (mod, targetCatId, insertBefore, silent) => moveMod(mod, targetCatId, insertBefore, silent),
  pushUndo: () => pushUndo(),
  syncModCategories: () => syncModCategories(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  closeDropdowns: () => closeDropdowns(),
  runConflictCheck: () => runConflictCheck(),
  setBusy: (msg) => setBusy(msg),
  clearBusy: () => clearBusy(),
  setStatus: (msg, kind) => setStatus(msg, kind),
  showConfirmModal: (msg, danger, opts) => showConfirmModal(msg, danger, opts),
  getModCountEl: () => modCount,
});

const activeAiImportClose = () => aiSortController.closeActiveAiImport();
function getWorkshopId(mod) { return window.BeepAiSort.getWorkshopId(mod); }
function normalizeKey(value) { return window.BeepAiSort.normalizeKey(value); }
function openQuickSortModal() { return aiSortController.openQuickSortModal(); }
function closeQuickSortModal() { aiSortController.closeQuickSortModal(); }
function parseAiResponse(text) { return aiSortController.parseAiResponse(text); }
function applyAiAssignments(parsed) { return aiSortController.applyAiAssignments(parsed); }

// Detail Panel & Conflicts Tab migrated above (renderer/src/features/detail-panel.ts & conflicts-tab.ts)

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
const setLanguageSelect = document.getElementById('set-language');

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

// ==================== In-App Feedback Modal (migrated to renderer/src/features/feedback.ts) ====================
window.BeepFeedback.installFeedbackModal({
  getMods: () => mods,
  isActiveSlot: (m) => isActiveSlot(m),
  getConfig: () => config,
  getAppVersionTag: () => appVersionTag,
  getTranslateProviders: () => extensionsController.getTranslateProviders(),
  getExternalTools: () => extensionsController.getExternalTools(),
  getRepoUrl: () => REPO_URL,
  closeDropdowns: () => closeDropdowns(),
  showToast: (msg, kind) => showToast(msg, kind),
  getMainScreen: () => mainScreen,
});

init();
