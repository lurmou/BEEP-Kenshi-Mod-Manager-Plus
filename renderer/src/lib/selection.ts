// Pure multi-select, filtering, dependency resolution, and context-menu helpers.
import type { CategoryItem, GlobalModSlot, ModFacet, ModFacetContext, ModItem, ModSearchScope, ModTagDef } from './types';

export const MOD_TAG_PRESETS: readonly ModTagDef[] = [
  { id: 'tag-rose', color: '#d65a6a' },
  { id: 'tag-amber', color: '#d99536' },
  { id: 'tag-emerald', color: '#47a872' },
  { id: 'tag-cyan', color: '#38a3b8' },
  { id: 'tag-cobalt', color: '#5284d6' },
  { id: 'tag-violet', color: '#9568d6' },
  { id: 'tag-magenta', color: '#c95fa3' },
  { id: 'tag-lime', color: '#8bb042' },
];

export interface ToggleCtrlResult {
  selected: Set<string>;
  primaryFilename: string | null;
}

export interface ColumnMenuVisibility {
  rename: boolean;
  color: boolean;
  enableAll: boolean;
  disableAll: boolean;
  selectAll: boolean;
  quickSort: boolean;
  moveEarlier: boolean;
  moveLater: boolean;
  deleteCat: boolean;
  showCatSeparators: boolean;
}

export interface ModMenuState {
  count: number;
  isBulk: boolean;
  showEnable: boolean;
  enableCount: number;
  showDisable: boolean;
  disableCount: number;
  showSingleActions: boolean;
  showClearSelection: boolean;
}

export interface SendToInsertionResult {
  ok: boolean;
  empty: boolean;
  targetCategory: string | null;
  insertBeforeFilename: string | null;
}

export function computeShiftRange(
  visibleFilenames: string[],
  anchorFilename: string | null | undefined,
  targetFilename: string,
  currentSelected: Iterable<string> | null | undefined,
  additive: boolean,
): Set<string> {
  const list = Array.isArray(visibleFilenames) ? visibleFilenames : [];
  const base = new Set(currentSelected || []);
  const targetIdx = list.indexOf(targetFilename);
  if (targetIdx < 0) return base;

  const next = additive ? new Set(base) : new Set<string>();
  const anchorIdx = anchorFilename ? list.indexOf(anchorFilename) : -1;
  if (anchorIdx < 0) {
    next.add(targetFilename);
    return next;
  }

  const lo = Math.min(anchorIdx, targetIdx);
  const hi = Math.max(anchorIdx, targetIdx);
  for (let i = lo; i <= hi; i++) {
    next.add(list[i]);
  }
  return next;
}

export function toggleCtrlSelection(
  currentSelected: Iterable<string> | null | undefined,
  targetFilename: string,
  currentPrimaryFilename: string | null | undefined,
): ToggleCtrlResult {
  const next = new Set(currentSelected || []);
  let primary = currentPrimaryFilename || null;

  if (next.has(targetFilename)) {
    next.delete(targetFilename);
    if (primary === targetFilename) {
      const remaining = [...next];
      primary = remaining.length > 0 ? remaining[remaining.length - 1] : null;
    }
  } else {
    next.add(targetFilename);
    primary = targetFilename;
  }

  return { selected: next, primaryFilename: primary };
}

export function dedupePrimaryMods<T extends ModItem>(modsList: T[] | null | undefined): T[] {
  const list = Array.isArray(modsList) ? modsList : [];
  const byFilename = new Map<string, T>();
  const order: string[] = [];

  for (const m of list) {
    if (!m || !m.filename) continue;
    const existing = byFilename.get(m.filename);
    if (!existing) {
      byFilename.set(m.filename, m);
      order.push(m.filename);
    } else if (existing.shadowed && !m.shadowed) {
      byFilename.set(m.filename, m);
    }
  }

  return order.map((fn) => byFilename.get(fn)!);
}

export function decideBulkToggleTarget(
  selectedPrimaryMods: ModItem[],
  ignoredMods?: ReadonlySet<string> | null,
): boolean | null {
  // Ignored mods are forced inactive and the bulk executor skips them, so
  // they must not count as "inactive, therefore toggle on": with an active
  // mod plus an ignored one selected, counting the ignored mod makes the
  // toggle decide "turn on", the executor then changes nothing, and the
  // selection can never be toggled off.
  const toggleable = dedupePrimaryMods(selectedPrimaryMods).filter(
    (m) => !m.shadowed && !(ignoredMods && ignoredMods.has(m.filename)),
  );
  if (toggleable.length === 0) return null;
  return toggleable.some((m) => !m.active);
}

export function applyBulkActiveState(
  allMods: ModItem[],
  targetFilenames: Iterable<string> | null | undefined,
  turnOn: boolean,
): { changedCount: number } {
  const list = Array.isArray(allMods) ? allMods : [];
  const targetSet = new Set(targetFilenames || []);
  const primaryTargets = dedupePrimaryMods(list.filter((m) => targetSet.has(m.filename)));

  let changedCount = 0;
  for (const m of primaryTargets) {
    if (!m.shadowed && Boolean(m.active) !== Boolean(turnOn)) {
      changedCount++;
    }
  }

  for (const m of list) {
    if (m && targetSet.has(m.filename)) {
      m.active = Boolean(turnOn);
    }
  }

  return { changedCount };
}

export function applyActiveModSet(
  allMods: ModItem[] | null | undefined,
  activeFilenames: Iterable<string> | null | undefined,
  ignoredMods?: ReadonlySet<string> | null,
): void {
  const activeSet = new Set(activeFilenames || []);
  for (const mod of Array.isArray(allMods) ? allMods : []) {
    if (!mod) continue;
    // Ignored mods stay inactive: ignoring forces active=false and
    // un-ignoring does not reactivate, so a saved active set (pack/profile)
    // must not resurrect an ignored mod behind that invariant.
    mod.active = activeSet.has(mod.filename) && !(ignoredMods && ignoredMods.has(mod.filename));
  }
}

export function getColumnMenuVisibility(catId: string, uncategorizedId?: string): ColumnMenuVisibility {
  const uncat = uncategorizedId || 'uncategorized';
  const isUncat = catId === uncat;
  return {
    rename: !isUncat,
    color: !isUncat,
    enableAll: true,
    disableAll: true,
    selectAll: true,
    quickSort: isUncat,
    moveEarlier: !isUncat,
    moveLater: !isUncat,
    deleteCat: !isUncat,
    showCatSeparators: !isUncat,
  };
}

export function getModMenuState(
  bulkMods: ModItem[],
  ignoredMods?: ReadonlySet<string> | null,
): ModMenuState {
  const list = dedupePrimaryMods(bulkMods);
  // Same eligibility as the bulk executor: ignored mods cannot be enabled,
  // so they neither offer Enable nor inflate its count.
  const toggleable = list.filter(
    (m) => !m.shadowed && !(ignoredMods && ignoredMods.has(m.filename)),
  );
  const inactiveCount = toggleable.filter((m) => !m.active).length;
  const activeCount = toggleable.filter((m) => m.active).length;
  const isBulk = list.length > 1;
  return {
    count: list.length,
    isBulk,
    showEnable: inactiveCount > 0,
    enableCount: inactiveCount,
    showDisable: activeCount > 0,
    disableCount: activeCount,
    showSingleActions: !isBulk,
    showClearSelection: isBulk,
  };
}

export function arraysEqual<T>(a: readonly T[] | null | undefined, b: readonly T[] | null | undefined): boolean {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function orderFilenamesByGlobalOrder(
  filenames: Iterable<string> | null | undefined,
  globalOrderList: readonly string[] | null | undefined,
): string[] {
  const raw = Array.isArray(filenames)
    ? filenames.filter(Boolean)
    : [...(filenames || [])].filter(Boolean);
  const order = Array.isArray(globalOrderList) ? globalOrderList : [];
  const indexMap = new Map<string, number>();
  for (let i = 0; i < order.length; i += 1) {
    if (!indexMap.has(order[i])) indexMap.set(order[i], i);
  }
  const seen = new Set<string>();
  const deduped: Array<{ fn: string; fallback: number }> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const fn = raw[i];
    if (!seen.has(fn)) {
      seen.add(fn);
      deduped.push({ fn, fallback: i });
    }
  }
  deduped.sort((x, y) => {
    const xi = indexMap.get(x.fn) ?? Number.MAX_SAFE_INTEGER;
    const yi = indexMap.get(y.fn) ?? Number.MAX_SAFE_INTEGER;
    if (xi !== yi) return xi - yi;
    return x.fallback - y.fallback;
  });
  return deduped.map((item) => item.fn);
}

export function computeSendToInsertion(
  globalList: readonly GlobalModSlot[] | null | undefined,
  movingFilename: string,
  targetPosition1Based: number | string,
): SendToInsertionResult {
  const list = Array.isArray(globalList) ? globalList : [];
  if (list.length === 0) {
    return { ok: false, empty: true, targetCategory: null, insertBeforeFilename: null };
  }
  const pos = Number(targetPosition1Based);
  if (!Number.isFinite(pos)) {
    return { ok: false, empty: false, targetCategory: null, insertBeforeFilename: null };
  }
  const withoutMod = list.filter((entry) => entry && entry.filename !== movingFilename);
  if (withoutMod.length === 0) {
    return {
      ok: true,
      empty: false,
      targetCategory: list[0].category,
      insertBeforeFilename: null,
    };
  }
  const clampedPos = Math.max(1, Math.min(Math.floor(pos), list.length));
  const targetIdx = Math.min(clampedPos - 1, withoutMod.length);
  if (targetIdx < withoutMod.length) {
    return {
      ok: true,
      empty: false,
      targetCategory: withoutMod[targetIdx].category,
      insertBeforeFilename: withoutMod[targetIdx].filename,
    };
  }
  return {
    ok: true,
    empty: false,
    targetCategory: withoutMod[withoutMod.length - 1].category,
    insertBeforeFilename: null,
  };
}

export function computeImportedDiffActiveRemovals(
  currentMods: ModItem[],
  importedFilenameSet: Iterable<string> | Set<string> | null | undefined,
  replaceActiveMode: boolean,
): string[] {
  if (!replaceActiveMode) return [];
  const keepSet =
    importedFilenameSet instanceof Set
      ? importedFilenameSet
      : new Set(importedFilenameSet || []);
  const primary = dedupePrimaryMods(currentMods);
  return primary
    .filter((m) => m.active && !m.shadowed && !keepSet.has(m.filename))
    .map((m) => m.filename);
}

/**
 * Canonical form for search comparison: NFKC + lowercase, applied to both
 * the query and the searched text. Canonically equivalent spellings
 * (composed vs decomposed accents, e.g. a Steam title stored as
 * "Cafe\u0301" vs a typed "Caf\u00e9") and compatibility forms
 * (full-width Latin, the ﬁ ligature) are the same text to the user, but
 * a raw `toLowerCase().includes()` treats them as different strings and
 * the mod silently disappears from search results. Whitespace runs are
 * part of the same canonical form: a query pasted with a double space or
 * a tab, and a note whose words are split by a newline, name the same
 * text as the single-spaced spelling, so every run collapses to one
 * space on both sides (NFKC already folds NBSP/ideographic space to a
 * plain space; tabs and line breaks it leaves alone).
 */
export function normalizeSearchText(value: string | null | undefined): string {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    // Case folding is not lowercasing (Unicode CaseFolding.txt): ß is
    // already lowercase yet folds to "ss", and word-final ς folds to σ.
    // Without this a German user typing "strasse" never finds "Straße"
    // (and the reverse), because toLowerCase leaves both spellings apart.
    // Capital ẞ lowercases to ß first, so one replacement covers it.
    .replace(/\u00df/g, 'ss')
    .replace(/\u03c2/g, '\u03c3')
    .replace(/\s+/g, ' ');
}

export function modMatchesQuery(
  mod: ModItem | null | undefined,
  rawQuery: string | null | undefined,
  modNotesMap?: Record<string, string> | null,
  scope: ModSearchScope = 'all',
): boolean {
  const query = normalizeSearchText(rawQuery).trim();
  if (!query) return true;
  if (!mod) return false;
  const note = modNotesMap && mod.filename ? modNotesMap[mod.filename] || '' : '';
  const mode = scope || 'all';
  if (mode === 'name') {
    return normalizeSearchText(mod.displayName).includes(query);
  }
  if (mode === 'filename') {
    return normalizeSearchText(mod.filename).includes(query);
  }
  if (mode === 'author') {
    return normalizeSearchText(mod.author).includes(query);
  }
  if (mode === 'note') {
    return normalizeSearchText(note).includes(query);
  }
  const haystack = normalizeSearchText(
    `${mod.displayName || ''} ${mod.filename || ''} ${mod.author || ''} ${note}`,
  );
  return haystack.includes(query);
}

export function modMatchesFacet(
  mod: ModItem | null | undefined,
  facet: ModFacet | string | null | undefined,
  ctx?: ModFacetContext | null,
): boolean {
  if (!mod) return false;
  const mode = facet || 'all';
  const isIgnored = Boolean(ctx?.ignoredMods && ctx.ignoredMods.has(mod.filename));
  if (mode === 'ignored') return isIgnored;
  if (isIgnored) return false;
  if (mode === 'all') return true;
  if (mode === 'has-note') {
    return Boolean(ctx?.modNotes && String(ctx.modNotes[mod.filename] || '').trim());
  }
  if (mode === 'inactive') return !mod.active;
  if (mode === 'steam') return mod.source === 'steam';
  if (mode === 'local') return mod.source !== 'steam';
  if (mode === 'dep-issues') {
    return Boolean(ctx?.depIssueFilenames && ctx.depIssueFilenames.has(mod.filename));
  }
  if (mode === 'conflicts') {
    return Boolean(ctx?.conflictFilenames && ctx.conflictFilenames.has(mod.filename));
  }
  if (mode === 'updated') {
    if (mod.source !== 'steam' || !ctx?.updatedWorkshopIds || !ctx?.getWorkshopId) return false;
    const wid = ctx.getWorkshopId(mod);
    return Boolean(wid && ctx.updatedWorkshopIds.has(wid));
  }
  return true;
}

export function dependencyPool<T extends ModItem>(modList: readonly T[] | null | undefined, dep: string): T[] {
  const depLower = String(dep || '').trim().toLowerCase();
  if (!depLower || !Array.isArray(modList)) return [];
  const exact = modList.filter((m) => String(m.filename || '').toLowerCase() === depLower);
  if (exact.length > 0) return exact;
  // Bare dependency name (no .mod suffix): the file named exactly
  // "<dep>.mod" is the dependency, not a substring-extended neighbour
  // such as "My<dep>.mod" or "<dep>Extra.mod" that happens to be active
  // or listed first. Substring matching is only a last-resort fallback.
  if (!depLower.endsWith('.mod')) {
    const stemExact = modList.filter(
      (m) => String(m.filename || '').toLowerCase() === `${depLower}.mod`,
    );
    if (stemExact.length > 0) return stemExact;
  }
  return modList.filter((m) => String(m.filename || '').toLowerCase().includes(depLower));
}

export function resolveDependencyMod<T extends ModItem>(
  modList: readonly T[] | null | undefined,
  dep: string,
  isActiveSlot?: (mod: T) => boolean,
): T | null {
  const pool = dependencyPool(modList, dep);
  if (pool.length === 0) return null;
  const active =
    typeof isActiveSlot === 'function'
      ? isActiveSlot
      : (m: T) => Boolean(m.active) && !m.shadowed;
  return pool.find((m) => active(m)) || pool.find((m) => !m.shadowed) || pool[0];
}

export function resolveAllModTagDefs(customDefs?: readonly ModTagDef[] | null): ModTagDef[] {
  const byId = new Map<string, ModTagDef>();
  for (const preset of MOD_TAG_PRESETS) {
    byId.set(preset.id, { ...preset });
  }
  if (Array.isArray(customDefs)) {
    for (const def of customDefs) {
      if (!def || !def.id || !def.color) continue;
      byId.set(def.id, {
        id: String(def.id),
        color: String(def.color),
        ...(def.label && String(def.label).trim() ? { label: String(def.label).trim() } : {}),
      });
    }
  }
  return [...byId.values()];
}

export function modMatchesTag(
  mod: ModItem | null | undefined,
  activeTagId: string | null | undefined,
  modTagsMap?: Record<string, string[]> | null,
): boolean {
  if (!activeTagId) return true;
  if (!mod || !mod.filename || !modTagsMap) return false;
  const tags = modTagsMap[mod.filename];
  return Array.isArray(tags) && tags.includes(activeTagId);
}

export function toggleModTagBulk(
  modTagsMap: Record<string, string[]> | null | undefined,
  targetFilenames: Iterable<string> | null | undefined,
  tagId: string,
): { next: Record<string, string[]>; mode: 'added' | 'removed'; changedCount: number } {
  const next: Record<string, string[]> = {};
  if (modTagsMap && typeof modTagsMap === 'object') {
    for (const [fn, list] of Object.entries(modTagsMap)) {
      if (Array.isArray(list) && list.length > 0) {
        next[fn] = [...new Set(list.filter(Boolean))];
      }
    }
  }
  const targets = [...new Set([...(targetFilenames || [])].filter(Boolean))];
  if (targets.length === 0 || !tagId) {
    return { next, mode: 'added', changedCount: 0 };
  }
  const allHave = targets.every((fn) => Array.isArray(next[fn]) && next[fn].includes(tagId));
  let changedCount = 0;
  if (allHave) {
    for (const fn of targets) {
      const cur = next[fn] || [];
      const filtered = cur.filter((id) => id !== tagId);
      if (filtered.length !== cur.length) changedCount += 1;
      if (filtered.length > 0) next[fn] = filtered;
      else delete next[fn];
    }
    return { next, mode: 'removed', changedCount };
  }
  for (const fn of targets) {
    const cur = next[fn] || [];
    if (!cur.includes(tagId)) {
      next[fn] = [...cur, tagId];
      changedCount += 1;
    }
  }
  return { next, mode: 'added', changedCount };
}

export function clearModTagsBulk(
  modTagsMap: Record<string, string[]> | null | undefined,
  targetFilenames: Iterable<string> | null | undefined,
): { next: Record<string, string[]>; changedCount: number } {
  const next: Record<string, string[]> = {};
  if (modTagsMap && typeof modTagsMap === 'object') {
    for (const [fn, list] of Object.entries(modTagsMap)) {
      if (Array.isArray(list) && list.length > 0) {
        next[fn] = [...new Set(list.filter(Boolean))];
      }
    }
  }
  let changedCount = 0;
  for (const fn of new Set([...(targetFilenames || [])].filter(Boolean))) {
    if (next[fn] && next[fn].length > 0) {
      delete next[fn];
      changedCount += 1;
    }
  }
  return { next, changedCount };
}

export type KeyboardNavDirection = 'up' | 'down' | 'left' | 'right' | 'home' | 'end';

export interface BoardNavColumn<T extends ModItem = ModItem> {
  catId: string;
  mods: T[];
}

export interface KeyboardNavResult<T extends ModItem = ModItem> {
  catId: string;
  mod: T;
  colIndex: number;
  rowIndex: number;
}

export interface KeyboardGuardContext {
  mainHidden: boolean;
  modalOpen: boolean;
  overlayMenuOpen: boolean;
  tagName: string;
  inputType?: string;
  isCardCheckbox?: boolean;
  isContentEditable?: boolean;
  role?: string | null;
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type BoardKeyAction = 'none' | 'escape' | 'select-all' | 'toggle-active' | 'nav';

export function modSelectionKey(mod: Pick<ModItem, 'filename' | 'filePath'> | null | undefined): string {
  if (!mod || !mod.filename) return '';
  return `${mod.filename}\0${mod.filePath || ''}`;
}

export function buildVisualCategoryOrder(
  categories: readonly CategoryItem[] | null | undefined,
  uncategorizedId: string,
  uncategorizedPinned: boolean,
  pinnedUncatSide: string,
): string[] {
  const sorted = [...(Array.isArray(categories) ? categories : [])]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((c) => c.id);
  if (uncategorizedPinned && pinnedUncatSide === 'left') {
    return [uncategorizedId, ...sorted];
  }
  return [...sorted, uncategorizedId];
}

export function computeKeyboardNavTarget<T extends ModItem>(
  columns: readonly BoardNavColumn<T>[] | null | undefined,
  currentMod: Pick<ModItem, 'filename' | 'filePath'> | null | undefined,
  direction: KeyboardNavDirection,
): KeyboardNavResult<T> | null {
  const rawColumns: readonly BoardNavColumn<T>[] = Array.isArray(columns) ? columns : [];
  const nonEmpty = rawColumns.filter(
    (col) => col && Array.isArray(col.mods) && col.mods.length > 0,
  );
  if (nonEmpty.length === 0) return null;

  let curCol = -1;
  let curRow = -1;
  if (currentMod && currentMod.filename) {
    const targetKey = modSelectionKey(currentMod);
    for (let c = 0; c < nonEmpty.length && curCol < 0; c += 1) {
      const idx = nonEmpty[c].mods.findIndex((m) => modSelectionKey(m) === targetKey);
      if (idx >= 0) {
        curCol = c;
        curRow = idx;
      }
    }
    if (curCol < 0) {
      for (let c = 0; c < nonEmpty.length && curCol < 0; c += 1) {
        const modsInCol = nonEmpty[c].mods;
        const primaryIdx = modsInCol.findIndex((m) => m.filename === currentMod.filename && !m.shadowed);
        const anyIdx = primaryIdx >= 0
          ? primaryIdx
          : modsInCol.findIndex((m) => m.filename === currentMod.filename);
        if (anyIdx >= 0) {
          curCol = c;
          curRow = anyIdx;
        }
      }
    }
  }

  if (curCol < 0 || curRow < 0) {
    return {
      catId: nonEmpty[0].catId,
      mod: nonEmpty[0].mods[0],
      colIndex: 0,
      rowIndex: 0,
    };
  }

  let nextCol = curCol;
  let nextRow = curRow;

  if (direction === 'up') {
    nextRow = Math.max(0, curRow - 1);
  } else if (direction === 'down') {
    nextRow = Math.min(nonEmpty[curCol].mods.length - 1, curRow + 1);
  } else if (direction === 'home') {
    nextRow = 0;
  } else if (direction === 'end') {
    nextRow = nonEmpty[curCol].mods.length - 1;
  } else if (direction === 'left') {
    nextCol = Math.max(0, curCol - 1);
    nextRow = Math.min(curRow, nonEmpty[nextCol].mods.length - 1);
  } else if (direction === 'right') {
    nextCol = Math.min(nonEmpty.length - 1, curCol + 1);
    nextRow = Math.min(curRow, nonEmpty[nextCol].mods.length - 1);
  }

  const targetCol = nonEmpty[nextCol];
  return {
    catId: targetCol.catId,
    mod: targetCol.mods[nextRow],
    colIndex: nextCol,
    rowIndex: nextRow,
  };
}

export function classifyBoardKeydown(ctx: KeyboardGuardContext): BoardKeyAction {
  if (ctx.mainHidden || ctx.modalOpen) return 'none';

  const tag = String(ctx.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT' || ctx.isContentEditable) {
    return 'none';
  }

  const ctrl = Boolean(ctx.ctrlKey);
  const meta = Boolean(ctx.metaKey);
  const alt = Boolean(ctx.altKey);
  const shift = Boolean(ctx.shiftKey);
  const key = ctx.key;
  const isNavKey =
    key === 'ArrowUp'
    || key === 'ArrowDown'
    || key === 'ArrowLeft'
    || key === 'ArrowRight'
    || key === 'Home'
    || key === 'End';
  const isHorizontalNav = key === 'ArrowLeft' || key === 'ArrowRight';

  if (tag === 'INPUT') {
    if (!ctx.isCardCheckbox) return 'none';
    if (key === 'Escape') return 'escape';
    if (ctx.overlayMenuOpen) return 'none';
    if (!ctrl && !meta && !alt && isNavKey) {
      return shift && isHorizontalNav ? 'none' : 'nav';
    }
    if (!ctrl && !meta && !alt && !shift && key === 'Enter') {
      return 'toggle-active';
    }
    // Space on a focused card checkbox is handled natively by the browser's
    // checkbox change listener; handling it again here would double-toggle.
    return 'none';
  }

  if (key === 'Escape') return 'escape';
  if (ctx.overlayMenuOpen) return 'none';

  if ((ctrl || meta) && !shift && !alt && key.toLowerCase() === 'a') {
    return 'select-all';
  }

  if (!ctrl && !meta && !alt) {
    if (isNavKey) {
      return shift && isHorizontalNav ? 'none' : 'nav';
    }
    if (!shift && (key === ' ' || key === 'Enter')) {
      const role = String(ctx.role || '').toLowerCase();
      if (tag === 'BUTTON' || tag === 'A' || role === 'button' || role === 'tab' || role === 'menuitem') {
        return 'none';
      }
      return 'toggle-active';
    }
  }

  return 'none';
}
