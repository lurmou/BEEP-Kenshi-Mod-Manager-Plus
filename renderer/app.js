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
let modTagDefs = []; // { id, color, label? } custom link color tags
let modTags = {}; // filename -> tagId[]
let activeTagFilter = null; // tagId | null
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

// ===== Shared Modals, Busy Guard, Toolbar UI & Workspace Shell (migrated to renderer/src/features/{modals-ui,workspace-shell}.ts) =====

const { withBusyButton, showInputModal, showConfirmModal } = window.BeepModalsUI;
const { DEFAULT_CATEGORIES } = window.BeepWorkspaceShell;

// Core DOM refs shared across feature controllers
const setupScreen = document.getElementById('setup-screen');
const mainScreen = document.getElementById('main-screen');
const columnsContainer = document.getElementById('category-columns');
const modCount = document.getElementById('mod-count');
const statusBar = document.getElementById('status-bar');
const saveBtn = document.getElementById('save-btn');
const detailPanel = document.getElementById('detail-panel');
const detailContent = document.getElementById('detail-content');
const addCategoryBtn = document.getElementById('add-category-btn');
const contextMenu = document.getElementById('context-menu');
const colorPicker = document.getElementById('color-picker');
const globalSearchInput = document.getElementById('global-search-input');
const tutorialModal = document.getElementById('tutorial-modal');
const boardFilterPopover = document.getElementById('board-filter-popover');
const uncatWarnPopover = document.getElementById('uncat-warning-popover');

let appVersionTag = '';

const modalsUiController = window.BeepModalsUI.installModalsUiFeature({
  REPO_URL,
  UNCATEGORIZED,
  getMods: () => mods,
  getCategories: () => categories,
  getVerticalLayout: () => verticalLayout,
  setVerticalLayout: (v) => { verticalLayout = v; },
  getUncategorizedPinned: () => uncategorizedPinned,
  setUncategorizedPinned: (v) => { uncategorizedPinned = v; },
  getPinnedUncatSide: () => pinnedUncatSide,
  getActiveOnlyFilter: () => activeOnlyFilter,
  setActiveOnlyFilter: (v) => { activeOnlyFilter = v; },
  getBoardFilter: () => boardFilter,
  setBoardFilter: (v) => { boardFilter = v; },
  setTutorialDismissed: (v) => { tutorialDismissed = v; },
  getHideUncatWarning: () => hideUncatWarning,
  setHideUncatWarning: (v) => { hideUncatWarning = v; },
  getUncatWarningDismissedSession: () => uncatWarningDismissedSession,
  setUncatWarningDismissedSession: (v) => { uncatWarningDismissedSession = v; },
  getColumnScrollSpeed: () => columnScrollSpeed,
  setDetailPanelWidth: (w) => { detailPanelWidth = w; },
  setPinnedPanelWidth: (w) => { pinnedPanelWidth = w; },
  getColumnsContainer: () => columnsContainer,
  getDetailPanel: () => detailPanel,
  getTabTutorial: () => tabTutorial,
  getAiExportBtn: () => aiExportBtn,
  isActiveSlot: (m) => isActiveSlot(m),
  activePrimaryMods: () => activePrimaryMods(),
  uniqueModCount: () => uniqueModCount(),
  persistConfig: () => persistConfig(),
  renderColumns: () => renderColumns(),
  applyGlobalSearchFilter: () => applyGlobalSearchFilter(),
  updateBoardFilterUI: () => updateBoardFilterUI(),
  renderProfileMenu: () => renderProfileMenu(),
  switchTab: (tab) => switchTab(tab),
  openQuickSortModal: () => openQuickSortModal(),
  setStatus: (msg, type) => setStatus(msg, type),
});

const {
  closeTutorialModal,
  closeDropdowns,
  updateActiveOnlyBtn,
  closeUncatPopover,
  updateUncatWarningBar,
} = modalsUiController;

const workspaceShellController = window.BeepWorkspaceShell.installWorkspaceShellFeature({
  UNCATEGORIZED,
  getMods: () => mods,
  setMods: (next) => { mods = next; },
  getSelectedMod: () => selectedMod,
  setSelectedMod: (m) => { selectedMod = m; },
  getSelectedMods: () => selectedMods,
  setSelectedMods: (s) => { selectedMods = s; },
  getConfig: () => config,
  setConfig: (c) => { config = c; },
  getCategories: () => categories,
  setCategories: (c) => { categories = c; },
  getModCategories: () => modCategories,
  setModCategories: (m) => { modCategories = m; },
  getModOrders: () => modOrders,
  setModOrders: (m) => { modOrders = m; },
  getModNotes: () => modNotes,
  setModNotes: (m) => { modNotes = m; },
  getModTagDefs: () => modTagDefs,
  setModTagDefs: (d) => { modTagDefs = d; },
  getModTags: () => modTags,
  setModTags: (m) => { modTags = m; },
  getActiveTagFilter: () => activeTagFilter,
  setActiveTagFilter: (id) => { activeTagFilter = id; },
  getIgnoredMods: () => ignoredMods,
  setIgnoredMods: (s) => { ignoredMods = s; },
  getAutoIgnoredTools: () => autoIgnoredTools,
  setAutoIgnoredTools: (s) => { autoIgnoredTools = s; },
  getLinkedMods: () => linkedMods,
  setLinkedMods: (s) => { linkedMods = s; },
  getReKenshiJunctionMods: () => reKenshiJunctionMods,
  setReKenshiJunctionMods: (s) => { reKenshiJunctionMods = s; },
  getDuplicatePrimary: () => duplicatePrimary,
  setDuplicatePrimary: (m) => { duplicatePrimary = m; },
  getDuplicateAcknowledged: () => duplicateAcknowledged,
  setDuplicateAcknowledged: (m) => { duplicateAcknowledged = m; },
  getLastSavedLoadOrder: () => lastSavedLoadOrder,
  setLastSavedLoadOrder: (o) => { lastSavedLoadOrder = o; },
  getClosePromptOpen: () => closePromptOpen,
  setClosePromptOpen: (v) => { closePromptOpen = v; },
  getConflictData: () => conflictData,
  getUncategorizedPinned: () => uncategorizedPinned,
  setUncategorizedPinned: (v) => { uncategorizedPinned = v; },
  getPinnedUncatSide: () => pinnedUncatSide,
  setPinnedUncatSide: (v) => { pinnedUncatSide = v; },
  getActiveOnlyFilter: () => activeOnlyFilter,
  setActiveOnlyFilter: (v) => { activeOnlyFilter = v; },
  getBoardFilter: () => boardFilter,
  setBoardFilter: (v) => { boardFilter = v; },
  getSearchScope: () => searchScope,
  setSearchScope: (v) => { searchScope = v; },
  getMinimizedCategories: () => minimizedCategories,
  setMinimizedCategories: (s) => { minimizedCategories = s; },
  setMapZoomSpeed: (v) => { mapZoomSpeed = v; },
  setColumnScrollSpeed: (v) => { columnScrollSpeed = v; },
  setUiScale: (v) => { uiScale = v; },
  setColumnWidth: (v) => { columnWidth = v; },
  setTutorialDismissed: (v) => { tutorialDismissed = v; },
  setHideUncatWarning: (v) => { hideUncatWarning = v; },
  setVerticalLayout: (v) => { verticalLayout = v; },
  setDetailPanelWidth: (v) => { detailPanelWidth = v; },
  setPinnedPanelWidth: (v) => { pinnedPanelWidth = v; },
  getAppVersionTag: () => appVersionTag,
  setAppVersionTag: (v) => { appVersionTag = v; },
  getSetupScreen: () => setupScreen,
  getMainScreen: () => mainScreen,
  getColumnsContainer: () => columnsContainer,
  getModCountEl: () => modCount,
  getDetailPanel: () => detailPanel,
  getPendingWorkshopUpdates: () => healthCenterController.getPendingWorkshopUpdates(),
  dependencyReport: () => dependencyReport(),
  getWorkshopId: (m) => getWorkshopId(m),
  normalizeKey: (v) => normalizeKey(v),
  generateId: () => generateId(),
  computeLoadOrder: () => computeLoadOrder(),
  persistConfig: () => persistConfig(),
  initProfiles: () => initProfiles(),
  applyActiveProfileAfterLoad: () => applyActiveProfileAfterLoad(),
  updateProfileLabel: () => { if (typeof updateProfileLabel === 'function') updateProfileLabel(); },
  renderColumns: () => renderColumns(),
  updateDetailPanel: () => updateDetailPanel(),
  updateDepStatus: () => updateDepStatus(),
  updateActiveOnlyBtn: () => updateActiveOnlyBtn(),
  updateUncatWarningBar: () => updateUncatWarningBar(),
  updateConflictsTabBadge: () => updateConflictsTabBadge(),
  updateExtensionsButtonState: () => updateExtensionsButtonState(),
  updateHealthBadge: () => updateHealthBadge(),
  renderHealthModal: () => renderHealthModal(),
  closeDropdowns: () => closeDropdowns(),
  closeUncatPopover: () => closeUncatPopover(),
  applyUiScale: () => applyUiScale(),
  applyColumnWidth: () => applyColumnWidth(),
  applyPinnedUncatSide: () => applyPinnedUncatSide(),
  autoCheckForUpdate: () => autoCheckForUpdate(),
  showConfirmModal: (msg, danger, opts) => showConfirmModal(msg, danger, opts),
  setBusy: (msg) => setBusy(msg),
  setStatus: (msg, type) => setStatus(msg, type),
  showToast: (msg, type) => showToast(msg, type),
});

const {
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
} = workspaceShellController;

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
  getModTagDefs: () => modTagDefs,
  setModTagDefs: (d) => { modTagDefs = d; },
  getModTags: () => modTags,
  setModTags: (m) => { modTags = m; },
  getActiveTagFilter: () => activeTagFilter,
  setActiveTagFilter: (id) => { activeTagFilter = id; },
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
  syncSelectionVisuals: (opts) => boardController.syncSelectionVisuals(opts),
  scrollSelectedCardIntoView: (mod) => boardController.scrollSelectedCardIntoView(mod),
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
  getModTagDefs: () => modTagDefs,
  getModTags: () => modTags,
  getActiveTagFilter: () => activeTagFilter,
  setActiveTagFilter: (id) => { activeTagFilter = id; },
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
  ensureSavedBeforeRelaunch: () => ensureSavedBeforeRelaunch(),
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
  updateDetailPanel: (opts) => updateDetailPanel(opts),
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
  getModTagDefs: () => modTagDefs,
  setModTagDefs: (d) => { modTagDefs = d; },
  getModTags: () => modTags,
  setModTags: (m) => { modTags = m; },
  getActiveTagFilter: () => activeTagFilter,
  setActiveTagFilter: (id) => { activeTagFilter = id; },
  updateBoardFilterUI: () => updateBoardFilterUI(),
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
  getModTags: () => modTags,
  getActiveTagFilter: () => activeTagFilter,
  setActiveTagFilter: (id) => { activeTagFilter = id; },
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
function updateDetailPanel(opts) {
  detailPanelController.updateDetailPanel(opts);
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

// Default Categories, Language Switching & Init migrated above (renderer/src/features/workspace-shell.ts)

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
