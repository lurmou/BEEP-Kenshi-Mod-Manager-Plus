// Conflict Detection, Conflicts Tab & Conflict-Aware Load Order Heuristic
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { t } from '../lib/i18n';
import type { AppConfig, CategoryItem, ModItem } from '../lib/types';

export interface ConflictModEntry {
  filename: string;
  loadOrder: number;
}

export interface ConflictEntry {
  type: string;
  name: string;
  key: string;
  keyDesc?: string;
  winner: string;
  allMods: ConflictModEntry[];
  values?: Record<string, string>;
}

export interface ConflictData {
  cancelled?: boolean;
  totalConflicts: number;
  modConflicts: Record<string, ConflictEntry[]>;
  [key: string]: unknown;
}

export interface ConflictSeverity {
  total: number;
  wins: number;
  dead: boolean;
}

export interface ConflictOrdersEval {
  dead: number;
  wins: number;
  deadMods: string[];
}

export interface ConflictsTabDeps {
  UNCATEGORIZED: string;
  getConfig: () => AppConfig;
  getMods: () => ModItem[];
  getCategories: () => CategoryItem[];
  getModOrders: () => Record<string, string[]>;
  setModOrders: (next: Record<string, string[]>) => void;
  getConflictData: () => ConflictData | null;
  setConflictData: (next: ConflictData | null) => void;
  getConflictsStale: () => boolean;
  setConflictsStale: (val: boolean) => void;
  getSelectedMod: () => ModItem | null;
  setSelectedMod: (mod: ModItem | null) => void;
  getSelectedMods: () => Set<string>;
  setLastClickedMod: (mod: ModItem | null) => void;
  computeLoadOrder: () => string[];
  isActiveSlot: (mod: ModItem) => boolean;
  categoryLabel: (cat: CategoryItem) => string;
  setModActive: (filename: string, active: boolean) => void;
  moveModRelativeTo: (selected: ModItem, otherFilename: string, afterOther: boolean) => void;
  pushUndo: () => void;
  syncModCategories: () => void;
  persistConfig: () => Promise<void> | void;
  renderColumns: () => void;
  updateConflictsTabBadge: () => void;
  isHealthModalOpen: () => boolean;
  renderHealthModal: () => void;
  switchToTab: (tabName: 'details' | 'modpage') => void;
  isConflictsTabActive: () => boolean;
  showZoneOnMap: (zoneFile: string) => void;
  showConfirmModal: (msg: string, isDanger?: boolean) => Promise<boolean>;
  setStatus: (msg: string, type?: string) => void;
  setBusy: (msg: string) => void;
  clearBusy: () => void;
  onScanInProgressChange?: (val: boolean) => void;
}

export interface ConflictsTabController {
  isScanInProgress: () => boolean;
  runConflictCheck: (opts?: { silent?: boolean }) => Promise<void>;
  getConflictRelationship: (
    selfFilename: string,
    otherFilename: string,
    selfConflicts: ConflictEntry[],
  ) => 'overwriting' | 'overwritten' | 'dead' | null;
  modConflictSeverity: (filename: string) => ConflictSeverity;
  deadConflictMods: () => string[];
  uniqueConflictList: () => ConflictEntry[];
  optimizeConflicts: () => Promise<void>;
  openModPage: (mod: ModItem | null | undefined) => void;
  renderConflictsTab: () => void;
}

const CONFLICT_TYPE_KEYS: Record<string, string> = {
  ASSET: 'conflicts.typeAsset',
  DIALOGUE_LINE: 'conflicts.typeDialogueLine',
  SQUAD_TEMPLATE: 'conflicts.typeSquadTemplate',
  FACTION_CAMPAIGN: 'conflicts.typeFactionCampaign',
  DIALOG_ACTION: 'conflicts.typeDialogueAction',
  'LEVEL:EXTERIORS': 'conflicts.typeLevelExterior',
  RESEARCH: 'conflicts.typeResearch',
  CHARACTER: 'conflicts.typeCharacter',
};

function conflictTypeLabel(type: string): string {
  const key = CONFLICT_TYPE_KEYS[type];
  return key ? t(key) : type;
}

export function getConflictRelationship(
  selfFilename: string,
  otherFilename: string,
  selfConflicts: ConflictEntry[],
): 'overwriting' | 'overwritten' | 'dead' | null {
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
  if (selfWinsAny) return 'overwriting';
  if (otherWinsAny) return 'overwritten';
  return 'dead';
}

/**
 * Evaluate candidate category orders against the conflict list.
 *
 * Positions must mirror computeLoadOrder()/getModsForCategory(): a mod's
 * place comes from its own category, ordered entries first (in list order)
 * and mods missing from that category's order list after them, alphabetically.
 * Reading positions straight off the order lists instead drops active mods
 * that are not listed yet (e.g. a newly installed mod while the uncategorized
 * list is already non-empty) and honours stale entries filed under another
 * category, so winners and the dead-mod count diverge from the real load
 * order the conflict scan used.
 */
export function evaluateConflictOrders(
  orders: Record<string, string[]>,
  conflicts: ConflictEntry[],
  conflictFilenames: string[],
  mods: ModItem[],
  categories: CategoryItem[],
  uncategorizedId: string,
  isActiveSlot: (mod: ModItem) => boolean,
): ConflictOrdersEval {
  const modMap = new Map<string, ModItem>();
  for (const mod of mods) {
    if (!mod.shadowed && !modMap.has(mod.filename)) modMap.set(mod.filename, mod);
  }

  const sortedCats: Array<{ id: string }> = [...categories].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  sortedCats.push({ id: uncategorizedId });
  const pos = new Map<string, number>();
  let index = 0;
  for (const cat of sortedCats) {
    const orderList = orders[cat.id] || [];
    const catMods = [...modMap.values()]
      .filter((mod) => mod.category === cat.id && isActiveSlot(mod))
      .sort((a, b) => {
        const ai = orderList.indexOf(a.filename);
        const bi = orderList.indexOf(b.filename);
        if (ai >= 0 && bi >= 0) return ai - bi;
        if (ai >= 0) return -1;
        if (bi >= 0) return 1;
        return (a.displayName || a.filename).localeCompare(b.displayName || b.filename);
      });
    for (const mod of catMods) {
      if (pos.has(mod.filename)) continue;
      pos.set(mod.filename, index++);
    }
  }

  const wins = new Map<string, number>();
  for (const conflict of conflicts) {
    let winner: string | null = null;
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

  const deadMods: string[] = [];
  for (const filename of conflictFilenames) {
    const mod = modMap.get(filename);
    if (!mod || !isActiveSlot(mod)) continue;
    if ((wins.get(filename) || 0) === 0) deadMods.push(filename);
  }
  let totalWins = 0;
  for (const count of wins.values()) totalWins += count;
  return { dead: deadMods.length, wins: totalWins, deadMods };
}

export function installConflictsTabFeature(deps: ConflictsTabDeps): ConflictsTabController {
  const generateConflictsBtn = document.getElementById('generate-conflicts-btn');
  const scanProgressEl = document.getElementById('scan-progress');
  const scanProgressFill = document.getElementById('scan-progress-fill');
  let scanInProgress = false;

  const getApi = (): Record<string, unknown> =>
    ((window as unknown as { api?: Record<string, unknown> }).api) || {};

  function setScanProgress(percent: number): void {
    if (!scanProgressEl || !scanProgressFill) return;
    scanProgressEl.classList.remove('hidden');
    scanProgressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }

  function hideScanProgress(): void {
    if (!scanProgressEl || !scanProgressFill) return;
    scanProgressEl.classList.add('hidden');
    scanProgressFill.style.width = '0%';
  }

  function scanPercent(msg: { phase?: string; done?: number; total?: number }): number | null {
    if (!msg.total) return null;
    const ratio = Math.min(1, Math.max(0, (msg.done || 0) / msg.total));
    if (msg.phase === 'mods') return ratio * 50;
    if (msg.phase === 'assets') return 50 + ratio * 25;
    if (msg.phase === 'levels') return 75 + ratio * 25;
    return null;
  }

  function modConflictSeverity(filename: string): ConflictSeverity {
    const conflicts = deps.getConflictData()?.modConflicts?.[filename] || [];
    if (conflicts.length === 0) return { total: 0, wins: 0, dead: false };
    let wins = 0;
    for (const conflict of conflicts) {
      if (conflict.winner === filename) wins += 1;
    }
    return { total: conflicts.length, wins, dead: wins === 0 };
  }

  function deadConflictMods(): string[] {
    const conflictData = deps.getConflictData();
    if (!conflictData) return [];
    const mods = deps.getMods();
    return Object.keys(conflictData.modConflicts || {}).filter((filename) => {
      const mod = mods.find((m) => m.filename === filename && !m.shadowed);
      return Boolean(mod && deps.isActiveSlot(mod) && modConflictSeverity(filename).dead);
    });
  }

  async function runConflictCheck(opts: { silent?: boolean } = {}): Promise<void> {
    const silent = Boolean(opts && opts.silent);
    const api = getApi();
    if (scanInProgress) {
      if (silent) return;
      deps.setStatus(t('status.cancelling'));
      try {
        const cancelConflicts = api.cancelConflicts as (() => Promise<void>) | undefined;
        await cancelConflicts?.();
      } catch {
        /* scan already finished */
      }
      return;
    }

    const ordered = deps.computeLoadOrder();
    const modByFilename = new Map<string, ModItem>();
    for (const mod of deps.getMods()) {
      const existing = modByFilename.get(mod.filename);
      if (!existing || existing.shadowed) modByFilename.set(mod.filename, mod);
    }
    const activeMods = ordered
      .map((filename) => {
        const mod = modByFilename.get(filename);
        return mod ? { filename: mod.filename, filePath: mod.filePath } : null;
      })
      .filter((x): x is { filename: string; filePath: string | undefined } => Boolean(x));

    if (activeMods.length === 0) {
      if (!silent) deps.setStatus(t('status.noActiveMods'), 'error');
      return;
    }

    scanInProgress = true;
    deps.onScanInProgressChange?.(true);
    if (!silent) {
      deps.setBusy(t('status.scanning', { count: activeMods.length }));
      setScanProgress(0);
    }
    if (generateConflictsBtn) {
      generateConflictsBtn.dataset.scanning = '1';
      generateConflictsBtn.textContent = t('toolbar.cancelConflicts');
    }
    if (deps.isHealthModalOpen()) {
      deps.renderHealthModal();
    }

    const onWorkerProgress = api.onWorkerProgress as
      | ((cb: (msg: { phase?: string; done?: number; total?: number }) => void) => () => void)
      | undefined;
    const unsubscribe =
      typeof onWorkerProgress === 'function'
        ? onWorkerProgress((msg) => {
            if (silent) return;
            if (msg.phase === 'cache') {
              deps.setStatus(t('status.conflictCache'));
              setScanProgress(100);
              return;
            }
            const percent = scanPercent(msg);
            if (percent !== null) setScanProgress(percent);
            if (msg.phase === 'mods' && msg.total) {
              deps.setStatus(t('status.scanProgress', { done: msg.done || 0, total: msg.total }));
            } else if (msg.phase === 'assets' && msg.total) {
              deps.setStatus(t('status.scanAssets', { done: msg.done || 0, total: msg.total }));
            } else if (msg.phase === 'levels' && msg.total) {
              deps.setStatus(t('status.scanLevels', { done: msg.done || 0, total: msg.total }));
            }
          })
        : () => {};

    try {
      const generateConflicts = api.generateConflicts as
        | ((modsArg: unknown[], gamePath: unknown) => Promise<ConflictData>)
        | undefined;
      const result = generateConflicts
        ? await generateConflicts(activeMods, deps.getConfig().gamePath)
        : null;
      deps.setConflictData(result);
      if (result && result.cancelled) {
        if (!silent) {
          deps.setStatus(t('status.scanCancelled'));
          deps.clearBusy();
        }
        return;
      }
      deps.setConflictsStale(false);
      const conflictModCount = Object.keys(result?.modConflicts || {}).length;
      const fullyOverridden = deadConflictMods().length;
      deps.renderColumns();
      if (deps.isConflictsTabActive()) renderConflictsTab();
      deps.updateConflictsTabBadge();
      if (!silent) {
        if ((result?.totalConflicts || 0) > 0) {
          deps.setStatus(
            t('status.conflictsFound', {
              conflicts: result?.totalConflicts || 0,
              mods: conflictModCount,
              dead: fullyOverridden,
            }),
          );
        } else {
          deps.setStatus(t('status.noConflicts'), 'success');
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!silent) deps.setStatus(t('status.conflictError', { error: msg }), 'error');
    } finally {
      scanInProgress = false;
      deps.onScanInProgressChange?.(false);
      unsubscribe();
      if (generateConflictsBtn) {
        delete generateConflictsBtn.dataset.scanning;
        generateConflictsBtn.textContent = t('toolbar.checkConflicts');
      }
      if (!silent) {
        hideScanProgress();
        deps.clearBusy();
      }
      if (deps.isHealthModalOpen()) {
        deps.renderHealthModal();
      }
    }
  }

  generateConflictsBtn?.addEventListener('click', () => {
    void runConflictCheck();
  });

  // ---- Conflict-aware load order heuristic -------------------------------

  function uniqueConflictList(): ConflictEntry[] {
    const seen = new Set<string>();
    const conflicts: ConflictEntry[] = [];
    for (const list of Object.values(deps.getConflictData()?.modConflicts || {})) {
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

  function evaluateOrders(
    orders: Record<string, string[]>,
    conflicts: ConflictEntry[] = uniqueConflictList(),
  ): ConflictOrdersEval {
    const conflictData = deps.getConflictData();
    if (!conflictData) return { dead: 0, wins: 0, deadMods: [] };
    return evaluateConflictOrders(
      orders,
      conflicts,
      Object.keys(conflictData.modConflicts || {}),
      deps.getMods(),
      deps.getCategories(),
      deps.UNCATEGORIZED,
      deps.isActiveSlot,
    );
  }

  function cloneOrders(orders: Record<string, string[]>): Record<string, string[]> {
    const copy: Record<string, string[]> = {};
    for (const [catId, list] of Object.entries(orders)) copy[catId] = [...list];
    return copy;
  }

  function moveWithinCategory(
    orders: Record<string, string[]>,
    catId: string,
    filename: string,
    anchor: string | null,
  ): Record<string, string[]> | null {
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

  function optimizedConflictOrders(): {
    orders: Record<string, string[]>;
    before: ConflictOrdersEval;
    after: ConflictOrdersEval;
  } {
    const modOrders = deps.getModOrders();
    const conflictData = deps.getConflictData();
    const mods = deps.getMods();
    const conflicts = uniqueConflictList();
    const before = evaluateOrders(modOrders, conflicts);
    if (before.dead === 0 || !conflictData) {
      return { orders: cloneOrders(modOrders), before, after: before };
    }

    let best = cloneOrders(modOrders);
    let bestEval = before;
    const maxMoves = 40;
    for (let move = 0; move < maxMoves; move += 1) {
      let improved = false;
      for (const filename of bestEval.deadMods) {
        const mod = mods.find((m) => m.filename === filename && !m.shadowed);
        if (!mod || !mod.category) continue;
        const catId = mod.category;
        const anchors = new Set<string | null>([null]);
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

  function countOrderChanges(
    current: Record<string, string[]>,
    proposed: Record<string, string[]>,
  ): number {
    let moved = 0;
    for (const [catId, list] of Object.entries(proposed)) {
      const before = current[catId] || [];
      list.forEach((filename, index) => {
        if (before[index] !== filename) moved += 1;
      });
    }
    return moved;
  }

  async function optimizeConflicts(): Promise<void> {
    if (!deps.getConflictData()) return;
    const { orders, before, after } = optimizedConflictOrders();
    if (after.dead >= before.dead) {
      deps.setStatus(t('conflicts.optimizeNoGain'), 'error');
      return;
    }
    const moved = countOrderChanges(deps.getModOrders(), orders);
    const confirmed = await deps.showConfirmModal(
      t('conflicts.optimizeConfirm', {
        moved,
        before: before.dead,
        after: after.dead,
      }),
      false,
    );
    if (!confirmed) return;

    deps.pushUndo();
    deps.setModOrders(orders);
    deps.setConflictsStale(true);
    void deps.persistConfig();
    deps.renderColumns();
    renderConflictsTab();
    deps.setStatus(
      t('status.conflictsOptimized', {
        before: before.dead,
        after: after.dead,
      }),
      'success',
    );
  }

  function openModPage(mod: ModItem | null | undefined): void {
    if (!mod || !mod.url) return;
    const modpageView = document.getElementById('modpage-view') as HTMLIFrameElement | null;
    if (modpageView) modpageView.src = mod.url;
    deps.switchToTab('modpage');
  }

  function buildConflictModInfo(
    mod: ModItem | null | undefined,
    options: { compact?: boolean; position?: number } = {},
  ): HTMLDivElement {
    const box = document.createElement('div');
    box.className = 'conflict-mod-info' + (options.compact ? ' compact' : '');
    if (!mod) return box;

    const head = document.createElement('div');
    head.className = 'conflict-mod-info-head';
    head.textContent = mod.displayName || mod.filename;

    const meta = document.createElement('div');
    meta.className = 'conflict-mod-info-meta';
    const author = mod.author || t('detail.unknown');
    const source = mod.source === 'steam' ? t('detail.sourceStream') : t('detail.sourceLocal');
    const category = deps.getCategories().find((c) => c.id === mod.category);
    const categoryName = category ? deps.categoryLabel(category) : t('category.uncategorized');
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
      details.addEventListener('click', () => deps.switchToTab('details'));
      actions.appendChild(details);
    }

    box.append(head, meta, desc);
    if (actions.childElementCount > 0) box.appendChild(actions);
    return box;
  }

  function renderPropertyList(container: HTMLElement, conflicts: ConflictEntry[]): void {
    const grouped = new Map<string, { type: string; name: string; entries: ConflictEntry[] }>();
    for (const c of conflicts) {
      const key = `${c.type}|${c.name}`;
      if (!grouped.has(key)) grouped.set(key, { type: c.type, name: c.name, entries: [] });
      grouped.get(key)!.entries.push(c);
    }

    const allGroups = [...grouped.values()];
    const PAGE_SIZE = 40;
    let renderedCount = 0;

    const renderGroupItem = (group: { type: string; name: string; entries: ConflictEntry[] }): void => {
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

        const hasValues = Boolean(c.values && Object.keys(c.values).length > 0);
        const isZone = /^zone\.\d+\.\d+\.zone$/i.test(c.key);

        if (hasValues && c.values) {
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
            keySpan.addEventListener('click', (e) => {
              e.stopPropagation();
              deps.showZoneOnMap(c.key);
            });
          }

          propHeader.append(arrow, keySpan);

          const valuesDiv = document.createElement('div');
          valuesDiv.className = 'conflict-values-list hidden';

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

            const divider = document.createElement('div');
            divider.className = 'conflict-value-divider';
            valuesDiv.appendChild(divider);
          }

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
          keySpan.addEventListener('click', () => deps.showZoneOnMap(c.key));
          prop.appendChild(keySpan);
        } else {
          prop.textContent = c.key;
        }

        item.appendChild(prop);
      }

      container.appendChild(item);
    };

    const appendMoreSlice = (): void => {
      const nextEnd = Math.min(allGroups.length, renderedCount + PAGE_SIZE);
      for (let i = renderedCount; i < nextEnd; i++) {
        renderGroupItem(allGroups[i]);
      }
      renderedCount = nextEnd;
      if (renderedCount < allGroups.length) {
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'btn btn-small conflict-show-more-btn';
        moreBtn.textContent = t('conflicts.showMoreProps', {
          count: allGroups.length - renderedCount,
        });
        moreBtn.addEventListener('click', () => {
          moreBtn.remove();
          appendMoreSlice();
        });
        container.appendChild(moreBtn);
      }
    };

    appendMoreSlice();
  }

  function renderConflictsTab(): void {
    const placeholder = document.getElementById('conflicts-placeholder');
    const content = document.getElementById('conflicts-content');
    const title = document.getElementById('conflicts-title');
    if (!placeholder || !content || !title) return;

    content.innerHTML = '';

    const conflictData = deps.getConflictData();
    if (!conflictData) {
      placeholder.textContent = t('conflicts.clickCheck');
      placeholder.classList.remove('hidden');
      return;
    }

    if (deps.getConflictsStale()) {
      const banner = document.createElement('div');
      banner.className = 'conflict-stale-banner';
      const text = document.createElement('span');
      text.textContent = t('conflicts.staleBanner');
      const button = document.createElement('button');
      button.className = 'btn btn-small';
      button.textContent = t('conflicts.rescan');
      button.addEventListener('click', () => {
        void runConflictCheck();
      });
      banner.append(text, button);
      content.appendChild(banner);
    }

    const mods = deps.getMods();
    const selectedMod = deps.getSelectedMod();

    if (!selectedMod) {
      const perMod = conflictData.modConflicts || {};
      const rows = Object.keys(perMod)
        .filter((file) => {
          const mod = mods.find((m) => m.filename === file && !m.shadowed);
          return Boolean(mod && deps.isActiveSlot(mod));
        })
        .map((file) => ({ file, ...modConflictSeverity(file) }))
        .sort((a, b) => Number(b.dead) - Number(a.dead) || b.total - a.total);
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
      optimize.addEventListener('click', () => {
        void optimizeConflicts();
      });
      content.appendChild(optimize);

      const selectRow = (file: string): void => {
        const mod =
          mods.find((m) => m.filename === file && !m.shadowed)
          || mods.find((m) => m.filename === file);
        if (!mod) return;
        const selectedMods = deps.getSelectedMods();
        selectedMods.clear();
        selectedMods.add(mod.filename);
        deps.setSelectedMod(mod);
        deps.setLastClickedMod(mod);
        deps.renderColumns();
        renderConflictsTab();
      };

      const addGroup = (
        headingText: string,
        groupRows: Array<{ file: string; total: number; wins: number; dead: boolean }>,
        dead: boolean,
      ): void => {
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
          count.textContent = String(row.total);
          el.appendChild(count);
          el.addEventListener('click', () => selectRow(row.file));
          if (dead) {
            const disable = document.createElement('button');
            disable.className = 'btn btn-small';
            disable.textContent = t('conflicts.disableMod');
            disable.addEventListener('click', (e) => {
              e.stopPropagation();
              deps.pushUndo();
              deps.setModActive(row.file, false);
              deps.setConflictsStale(true);
              deps.syncModCategories();
              void deps.persistConfig();
              deps.renderColumns();
              renderConflictsTab();
              deps.setStatus(
                t('status.conflictModDisabled', {
                  name: row.file.replace(/\.mod$/i, ''),
                }),
                'success',
              );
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

    const loadOrder = deps.computeLoadOrder();
    const loadPos = new Map(loadOrder.map((filename, index) => [filename, index + 1]));

    const backRow = document.createElement('div');
    backRow.className = 'conflict-back-row';
    const backButton = document.createElement('button');
    backButton.className = 'btn btn-small';
    backButton.textContent = t('conflicts.backToOverview');
    backButton.addEventListener('click', () => {
      deps.setSelectedMod(null);
      deps.getSelectedMods().clear();
      deps.renderColumns();
      renderConflictsTab();
    });
    backRow.appendChild(backButton);
    content.appendChild(backRow);
    content.appendChild(
      buildConflictModInfo(selectedMod, {
        position: loadPos.get(selectedMod.filename),
      }),
    );

    const legend = document.createElement('div');
    legend.className = 'conflict-legend';
    legend.textContent = t('conflicts.detailLegend');
    content.appendChild(legend);

    const modConflicts = conflictData.modConflicts[selectedMod.filename];

    if (!modConflicts || modConflicts.length === 0) {
      title.textContent = t('conflicts.modConflicts', { mod: selectedMod.displayName || selectedMod.filename });
      const noConf = document.createElement('div');
      noConf.className = 'no-conflicts';
      noConf.textContent = t('conflicts.noConflicts');
      content.appendChild(noConf);
      return;
    }

    const byMod: Record<string, { conflicts: ConflictEntry[]; loadOrder: number }> = {};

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
      mod: selectedMod.displayName || selectedMod.filename,
      count: modNames.length,
    });

    modNames.sort((a, b) => byMod[a].loadOrder - byMod[b].loadOrder);

    const hint = document.createElement('div');
    hint.className = 'conflict-solution-hint';
    hint.textContent = t('conflicts.solutionHint');
    content.appendChild(hint);

    const optimize = document.createElement('button');
    optimize.className = 'btn btn-small conflict-optimize-btn';
    optimize.textContent = t('conflicts.optimize');
    optimize.title = t('conflicts.optimizeTip');
    optimize.addEventListener('click', () => {
      void optimizeConflicts();
    });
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
        deps.pushUndo();
        deps.setModActive(selectedMod.filename, false);
        deps.setConflictsStale(true);
        deps.syncModCategories();
        void deps.persistConfig();
        deps.renderColumns();
        renderConflictsTab();
        deps.setStatus(
          t('status.conflictModDisabled', { name: selectedMod.displayName || selectedMod.filename }),
          'success',
        );
      });
      banner.append(text, disable);
      content.appendChild(banner);
    }

    for (const otherMod of modNames) {
      const info = byMod[otherMod];
      const displayName = otherMod.replace(/\.mod$/i, '');

      const greenConflicts = info.conflicts.filter((c) => c.winner === selectedMod.filename);
      const redConflicts = info.conflicts.filter((c) => c.winner === otherMod);
      const deadConflicts = info.conflicts.filter(
        (c) => c.winner !== selectedMod.filename && c.winner !== otherMod,
      );

      const dropdown = document.createElement('div');
      dropdown.className = 'conflict-dropdown';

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
      countEl.textContent = String(info.conflicts.length);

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
          deps.moveModRelativeTo(selectedMod, otherMod, true);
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
          deps.moveModRelativeTo(selectedMod, otherMod, false);
        });
        actions.appendChild(win);
      }

      header.append(arrow, nameEl, countEl, statusWrap, actions);

      const body = document.createElement('div');
      body.className = 'conflict-dropdown-body hidden';

      const otherModData =
        mods.find((m) => m.filename === otherMod && !m.shadowed)
        || mods.find((m) => m.filename === otherMod);
      if (otherModData) {
        body.appendChild(
          buildConflictModInfo(otherModData, {
            compact: true,
            position: loadPos.get(otherModData.filename),
          }),
        );
      }

      if (greenConflicts.length > 0) {
        const sec = document.createElement('div');
        sec.className = 'conflict-sub-section';
        const secTitle = document.createElement('div');
        secTitle.className = 'conflict-mod-winner';
        secTitle.textContent = t('conflicts.modOverrides', {
          mod1: selectedMod.displayName || selectedMod.filename,
          mod2: displayName,
          count: greenConflicts.length,
        });
        sec.appendChild(secTitle);
        renderPropertyList(sec, greenConflicts);
        body.appendChild(sec);
      }

      if (redConflicts.length > 0) {
        const sec = document.createElement('div');
        sec.className = 'conflict-sub-section';
        const secTitle = document.createElement('div');
        secTitle.className = 'conflict-mod-loser';
        secTitle.textContent = t('conflicts.modOverridden', {
          mod1: selectedMod.displayName || selectedMod.filename,
          mod2: displayName,
          count: redConflicts.length,
        });
        sec.appendChild(secTitle);
        renderPropertyList(sec, redConflicts);
        body.appendChild(sec);
      }

      if (deadConflicts.length > 0) {
        const byWinner: Record<string, ConflictEntry[]> = {};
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

  return {
    isScanInProgress: () => scanInProgress,
    runConflictCheck,
    getConflictRelationship,
    modConflictSeverity,
    deadConflictMods,
    uniqueConflictList,
    optimizeConflicts,
    openModPage,
    renderConflictsTab,
  };
}
