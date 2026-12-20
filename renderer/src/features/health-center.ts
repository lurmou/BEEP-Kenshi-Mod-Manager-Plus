// Health Center: Dependencies, Workshop Updates, Diagnostics, Parallel Fix All & Health Modal
// Extracted from renderer/app.js (Batch 3E)

import { t } from '../lib/i18n';
import { dependencyPool } from '../lib/selection';
import type { AppConfig, ModItem } from '../lib/types';
import {
  healthActionRow,
  healthButton,
  healthRow,
  healthSection,
  type ExtensionsController,
} from './extensions';

export interface DependencyRow {
  mod: ModItem;
  dep: string;
  depMod: ModItem | null;
  status: 'ok' | 'missing' | 'inactive' | 'order';
}

export interface DependencyReport {
  rows: DependencyRow[];
  problems: DependencyRow[];
  withDeps: ModItem[];
  missing: DependencyRow[];
  inactive: DependencyRow[];
  orderIssues: DependencyRow[];
}

export interface WorkshopUpdateItem {
  id: string;
  title?: string;
  timeUpdated: number;
  [key: string]: unknown;
}

export interface DuplicateGroup {
  key: string;
  filename: string;
  primary: ModItem | null;
  shadowed: ModItem[];
  acknowledged: boolean;
}

export interface HealthSnapshot {
  duplicates: DuplicateGroup[];
  dependency: DependencyReport;
  reKenshiJunctions: ModItem[];
  unlinked: ModItem[];
  parseErrors: ModItem[];
  updates: WorkshopUpdateItem[];
  patcher: {
    activePatchMods: ModItem[];
    unpatchedMods: ModItem[];
    updatedPatchMods: ModItem[];
    fixerMod: ModItem | null;
    fixerNeedsFix: boolean;
    issueCount: number;
  };
  conflicts: {
    total: number;
    mods: number;
    dead: number;
  } | null;
}

interface MissingDepCandidate {
  id?: string;
  title: string;
  source?: string;
  steamUrl?: string;
  url: string;
}

interface MissingDepRecord {
  depFilename: string;
  candidates?: MissingDepCandidate[];
}

interface ParallelTask {
  id: string;
  label: string;
  status: 'running' | 'done' | 'error';
  pct: number | null;
  detail: string;
}

export interface HealthCenterDeps {
  getMods: () => ModItem[];
  getConfig: () => AppConfig;
  getModOrders: () => Record<string, string[]>;
  getIgnoredMods: () => Set<string>;
  getLinkedMods: () => Set<string>;
  getReKenshiJunctionMods: () => Set<string>;
  getDuplicateAcknowledged: () => Record<string, string>;
  getConflictData: () => { totalConflicts?: number; modConflicts?: Record<string, unknown> } | null;
  getConflictsStale: () => boolean;
  setConflictsStale: (val: boolean) => void;
  getScanInProgress: () => boolean;
  getExtensions: () => ExtensionsController;
  findDepMod: (dep: string) => ModItem | null;
  isActiveSlot: (mod: ModItem) => boolean;
  setModActive: (filename: string, active: boolean) => void;
  setSelectionState: (target: ModItem) => void;
  computeLoadOrder: () => string[];
  getWorkshopId: (mod: ModItem) => string | null;
  loadMods: () => Promise<void>;
  persistConfig: () => Promise<void>;
  pushUndo: () => void;
  markConflictsStale: () => void;
  syncModCategories: () => void;
  renderColumns: () => void;
  setStatus: (msg: string, type?: string) => void;
  formatUgcError: (res: unknown) => string;
  useDuplicateCopy: (copy: ModItem) => Promise<void>;
  removeConflictingReKenshiJunctions: (mods: ModItem[]) => Promise<void>;
  linkAllSteamMods: () => Promise<void>;
  runConflictCheck: (opts?: { silent?: boolean }) => Promise<void>;
  modConflictSeverity: (file: string) => { dead: boolean; total: number };
  deadConflictMods: () => string[];
  renderConflictsTab: () => void;
  moveModRelativeTo: (mod: ModItem, targetFilename: string, after: boolean) => void;
  openDependencyModal: () => void;
  switchTab: (tab: HTMLElement | null) => void;
  getTabDetails: () => HTMLElement | null;
  getTabConflicts: () => HTMLElement | null;
  getHealthModal: () => HTMLElement | null;
  getHealthBody: () => HTMLElement | null;
  getHealthBtn: () => HTMLElement | null;
  getHealthBadge: () => HTMLElement | null;
}

export interface HealthCenterController {
  getPendingWorkshopUpdates: () => WorkshopUpdateItem[];
  getHealthActiveTab: () => string;
  setHealthActiveTab: (tab: string) => void;
  uniqueDeps: (mod: ModItem) => string[];
  dependencyReport: () => DependencyReport;
  enableAllDependencies: () => { enabled: number; missing: string[]; blocked: string[] };
  repairLoadOrder: () => { changed: boolean; cycles: number; remaining: DependencyRow[] };
  workshopUpdateFor: (mod: ModItem | null | undefined) => WorkshopUpdateItem | null;
  checkWorkshopUpdates: () => Promise<void>;
  acknowledgeWorkshopUpdates: (ids: string[]) => Promise<void>;
  computeHealth: () => HealthSnapshot;
  updateHealthBadge: () => void;
  enableDependenciesForDep: (dep: string) => void;
  renderHealthModal: () => void;
  locateFromHealth: (filename: string) => void;
  openHealthModal: () => void;
  closeHealthModal: () => void;
}

type AnyApi = Record<string, (...args: unknown[]) => unknown>;


export interface DependencyEnablePlan {
  planned: string[];
  missing: string[];
  blocked: string[];
}

/**
 * Plan which inactive dependencies "enable all" can actually switch on.
 * A dependency whose only copy is ignored or shadowed can never become an
 * active slot through setModActive (ignored mods are force-disabled, a
 * shadowed copy never loads), so planning it would report a phantom
 * enable and, worse, traverse through it to enable its own dependencies
 * even though it stays off. Such dependencies are reported as blocked
 * and are not traversed.
 */
export function planDependencyEnable(
  mods: ModItem[],
  isActiveSlot: (mod: ModItem) => boolean,
  isIgnored: (filename: string) => boolean,
  findDepMod: (dep: string) => ModItem | null,
  depsOf: (mod: ModItem) => string[],
): DependencyEnablePlan {
  const planned = new Set<string>();
  const missing = new Set<string>();
  const blocked = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const mod of mods) {
      if (mod.shadowed) continue;
      if (!isActiveSlot(mod) && !planned.has(mod.filename)) continue;
      for (const dep of depsOf(mod)) {
        const depMod = findDepMod(dep);
        if (!depMod) {
          missing.add(dep);
          continue;
        }
        if (isActiveSlot(depMod) || planned.has(depMod.filename)) continue;
        if (depMod.shadowed || isIgnored(depMod.filename)) {
          blocked.add(depMod.filename);
          continue;
        }
        planned.add(depMod.filename);
        changed = true;
      }
    }
  }
  return { planned: [...planned], missing: [...missing], blocked: [...blocked] };
}

export function installHealthCenterFeature(deps: HealthCenterDeps): HealthCenterController {
  const api = () => (window as unknown as { api?: AnyApi }).api;

  let pendingWorkshopUpdates: WorkshopUpdateItem[] = [];
  let checkingWorkshopUpdates = false;
  const missingDepResults: Record<string, MissingDepRecord> = {};
  let findingMissingDeps = false;

  let healthActiveTab = 'overview';
  let healthParallelTasks: ParallelTask[] = [];
  let healthFixAllRunning = false;
  let healthIncludeTranslate = true;

  function uniqueDeps(mod: ModItem): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of (mod.dependencies || []).concat(mod.references || [])) {
      const dep = String(raw || '').trim();
      if (!dep || seen.has(dep.toLowerCase())) continue;
      seen.add(dep.toLowerCase());
      out.push(dep);
    }
    return out;
  }

  function dependencyReport(): DependencyReport {
    const order = deps.computeLoadOrder();
    const orderIndex = new Map(order.map((filename, index) => [filename, index]));
    const rows: DependencyRow[] = [];
    const withDeps: ModItem[] = [];
    for (const mod of deps.getMods()) {
      if (!deps.isActiveSlot(mod)) continue;
      const modDeps = uniqueDeps(mod);
      if (modDeps.length === 0) continue;
      withDeps.push(mod);
      for (const dep of modDeps) {
        const depMod = deps.findDepMod(dep);
        let status: DependencyRow['status'] = 'ok';
        if (!depMod) status = 'missing';
        else if (depMod.filename === mod.filename) status = 'ok';
        else if (!deps.isActiveSlot(depMod)) status = 'inactive';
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

  function enableAllDependencies(): { enabled: number; missing: string[]; blocked: string[] } {
    const plan = planDependencyEnable(
      deps.getMods(),
      deps.isActiveSlot,
      (filename) => deps.getIgnoredMods().has(filename),
      deps.findDepMod,
      uniqueDeps,
    );
    const planned = plan.planned;
    const missing = new Set(plan.missing);
    const blocked = new Set(plan.blocked);

    if (planned.length > 0) {
      deps.pushUndo();
      for (const filename of planned) deps.setModActive(filename, true);
      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
      const enabledMsg = t('status.depsEnabled', {
        count: planned.length,
        missing: missing.size,
      });
      deps.setStatus(
        blocked.size > 0
          ? `${enabledMsg} ${t('status.depsBlocked', { count: blocked.size })}`
          : enabledMsg,
        missing.size > 0 || blocked.size > 0 ? 'error' : 'success',
      );
    } else if (blocked.size > 0) {
      deps.setStatus(t('status.depsBlocked', { count: blocked.size }), 'error');
    } else {
      deps.setStatus(missing.size > 0
        ? t('status.depsNothingEnableMissing', { missing: missing.size })
        : t('status.depsNone'), missing.size > 0 ? 'error' : 'success');
    }
    return { enabled: planned.length, missing: [...missing], blocked: [...blocked] };
  }

  function repairLoadOrder(): { changed: boolean; cycles: number; remaining: DependencyRow[] } {
    const order = deps.computeLoadOrder();
    const orderIndex = new Map(order.map((filename, index) => [filename, index]));
    const mods = deps.getMods();
    const modOrders = deps.getModOrders();
    let changed = false;
    let cycles = 0;
    const pendingOrders: Record<string, string[]> = {};

    for (const [catId, list] of Object.entries(modOrders)) {
      const active = list.filter((filename) => {
        const mod = mods.find((m) => m.filename === filename && !m.shadowed);
        return Boolean(mod && deps.isActiveSlot(mod));
      });
      if (active.length < 2) continue;

      const nodes = new Set(active);
      const edges = new Map<string, Set<string>>();
      const indegree = new Map<string, number>(active.map((filename) => [filename, 0]));
      for (const filename of active) {
        const mod = mods.find((m) => m.filename === filename && !m.shadowed);
        if (!mod) continue;
        for (const dep of uniqueDeps(mod)) {
          const depMod = deps.findDepMod(dep);
          if (!depMod || depMod.filename === filename || !nodes.has(depMod.filename)) continue;
          if (!edges.has(depMod.filename)) edges.set(depMod.filename, new Set());
          if (edges.get(depMod.filename)!.has(filename)) continue;
          edges.get(depMod.filename)!.add(filename);
          indegree.set(filename, (indegree.get(filename) || 0) + 1);
        }
      }

      const ready = active
        .filter((filename) => (indegree.get(filename) || 0) === 0)
        .sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
      const sorted: string[] = [];
      while (ready.length > 0) {
        const filename = ready.shift()!;
        sorted.push(filename);
        for (const next of edges.get(filename) || []) {
          const nextDeg = (indegree.get(next) ?? 0) - 1;
          indegree.set(next, nextDeg);
          if (nextDeg === 0) {
            ready.push(next);
            ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
          }
        }
      }
      const cyclic = active.filter((filename) => !sorted.includes(filename));
      cycles += cyclic.length;
      const sortedSet = new Set(sorted);
      const finalActive: string[] = new Array(active.length);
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
        return mod && deps.isActiveSlot(mod) ? finalActive[cursor++] : filename;
      });
      if (rebuilt.some((filename, index) => filename !== list[index])) {
        pendingOrders[catId] = rebuilt;
        changed = true;
      }
    }

    if (changed) {
      deps.pushUndo();
      Object.assign(modOrders, pendingOrders);
      deps.markConflictsStale();
      void deps.persistConfig();
      deps.renderColumns();
    }
    const after = dependencyReport();
    if (after.orderIssues.length > 0) {
      deps.setStatus(t('status.depsCrossCategory', { count: after.orderIssues.length }), 'error');
    } else if (cycles > 0) {
      deps.setStatus(t('status.depsCycles', { count: cycles }), 'error');
    } else if (changed) {
      deps.setStatus(t('status.depsRepaired'), 'success');
    } else {
      deps.setStatus(t('status.depsRepairClean'), 'success');
    }
    return { changed, cycles, remaining: after.orderIssues };
  }

  function workshopUpdateFor(mod: ModItem | null | undefined): WorkshopUpdateItem | null {
    if (!mod || mod.source !== 'steam') return null;
    const id = deps.getWorkshopId(mod);
    if (!id) return null;
    return pendingWorkshopUpdates.find((update) => update.id === id) || null;
  }

  async function checkWorkshopUpdates(): Promise<void> {
    if (checkingWorkshopUpdates) return;
    const ids = [...new Set(
      deps.getMods()
        .filter((m) => m.source === 'steam' && !m.shadowed)
        .map((m) => deps.getWorkshopId(m))
        .filter((id): id is string => Boolean(id)),
    )];
    if (ids.length === 0) {
      deps.setStatus(t('status.workshopNoMods'), 'error');
      return;
    }

    checkingWorkshopUpdates = true;
    updateHealthBadge();
    renderHealthModal();
    let message = '';
    let messageType = 'success';
    try {
      const details = (await api()!.fetchWorkshopDetails(ids)) as Record<string, { title?: string; timeUpdated?: number }> | undefined;
      const entries = Object.entries(details || {});
      if (entries.length === 0) {
        message = t('status.workshopCheckFailed');
        messageType = 'error';
      } else {
        const config = deps.getConfig();
        const seen: Record<string, number> = (config.workshopSeen && typeof config.workshopSeen === 'object')
          ? config.workshopSeen
          : {};
        const baseline = Object.keys(seen).length === 0;
        let seeded = false;
        const updates: WorkshopUpdateItem[] = [];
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
        if (seeded) await deps.persistConfig();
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
    } catch (err: unknown) {
      message = t('status.workshopCheckError', { error: (err as { message?: string })?.message || String(err) });
      messageType = 'error';
    } finally {
      checkingWorkshopUpdates = false;
      updateHealthBadge();
      renderHealthModal();
      deps.renderColumns();
      if (message) deps.setStatus(message, messageType);
    }
  }

  async function acknowledgeWorkshopUpdates(ids: string[]): Promise<void> {
    if (!ids || ids.length === 0) return;
    const config = deps.getConfig();
    const seen: Record<string, number> = (config.workshopSeen && typeof config.workshopSeen === 'object')
      ? config.workshopSeen
      : {};
    for (const id of ids) {
      const update = pendingWorkshopUpdates.find((item) => item.id === id);
      if (update) seen[id] = update.timeUpdated;
    }
    config.workshopSeen = seen;
    pendingWorkshopUpdates = pendingWorkshopUpdates.filter((item) => !ids.includes(item.id));
    await deps.persistConfig();
    updateHealthBadge();
    renderHealthModal();
    deps.renderColumns();
    deps.setStatus(t('status.workshopAcknowledged', { count: ids.length }), 'success');
  }

  function computeHealth(): HealthSnapshot {
    const mods = deps.getMods();
    const ignoredMods = deps.getIgnoredMods();
    const linkedMods = deps.getLinkedMods();
    const reKenshiJunctionMods = deps.getReKenshiJunctionMods();
    const config = deps.getConfig();
    const groups = new Map<string, Omit<DuplicateGroup, 'acknowledged'>>();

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
      const group = groups.get(mod.duplicateGroup)!;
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
        const activeOrder = deps.computeLoadOrder();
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

    const conflictData = deps.getConflictData();
    return {
      duplicates: [...groups.values()].map((group) => ({
        ...group,
        acknowledged: (config?.duplicateAcknowledged?.[group.key] || '') === (group.primary?.filePath || ''),
      })),
      dependency: dependencyReport(),
      reKenshiJunctions: mods.filter((m) => m.source === 'steam' && !m.shadowed && !ignoredMods.has(m.filename) && reKenshiJunctionMods.has(m.filename)),
      unlinked: mods.filter((m) => m.source === 'steam' && !m.shadowed && !ignoredMods.has(m.filename) && !linkedMods.has(m.filename)),
      parseErrors: mods.filter((m) => Boolean(m.parseError) && !ignoredMods.has(m.filename)),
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
          dead: deps.deadConflictMods().length,
        }
        : null,
    };
  }

  function updateHealthBadge(): void {
    const healthBtn = deps.getHealthBtn();
    const healthBadge = deps.getHealthBadge();
    if (!healthBtn || !healthBadge) return;
    const health = computeHealth();
    const duplicateCopies = health.duplicates
      .filter((group) => !group.acknowledged)
      .reduce((sum, group) => sum + group.shadowed.length, 0);
    const dependencyIssues = health.dependency.missing.length
      + health.dependency.inactive.length
      + health.dependency.orderIssues.length;
    const autofixReport = deps.getExtensions().getAutofixReport();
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

  function enableDependenciesForDep(dep: string): void {
    const targets = dependencyPool(deps.getMods(), dep);
    if (targets.length === 0) return;
    // Ignored mods are force-disabled and a shadowed-only copy never
    // loads: enabling either silently does nothing, so say so instead
    // of pushing an undo step and persisting an unchanged config.
    const enableable = targets.filter(
      (mod) => !mod.shadowed && !deps.getIgnoredMods().has(mod.filename),
    );
    if (enableable.length === 0) {
      deps.setStatus(t('status.depsBlocked', { count: 1 }), 'error');
      return;
    }
    deps.pushUndo();
    for (const mod of enableable) deps.setModActive(mod.filename, true);
    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
  }

  function extractWorkshopId(mod: ModItem | null | undefined): string | null {
    if (!mod || mod.source !== 'steam' || !mod.url) return null;
    const match = String(mod.url).match(/[?&]id=(\d+)/);
    return match ? match[1] : null;
  }

  async function findMissingDependenciesFor(entries: DependencyRow[]): Promise<void> {
    if (findingMissingDeps || !entries || entries.length === 0) return;
    const a = api();
    if (!a?.findMissingDependencies) {
      deps.setStatus(t('health.findMissingDepsUnavailable'), 'error');
      return;
    }

    const byDep = new Map<string, { depFilename: string; parentWorkshopIds: Set<string> }>();
    for (const entry of entries) {
      const dep = entry.dep;
      if (!dep) continue;
      const key = dep.toLowerCase();
      if (!byDep.has(key)) {
        byDep.set(key, { depFilename: dep, parentWorkshopIds: new Set() });
      }
      const pid = extractWorkshopId(entry.mod);
      if (pid) byDep.get(key)!.parentWorkshopIds.add(pid);
    }
    const requests = Array.from(byDep.values()).map((item) => ({
      depFilename: item.depFilename,
      parentWorkshopIds: Array.from(item.parentWorkshopIds),
    }));
    if (requests.length === 0) return;

    findingMissingDeps = true;
    renderHealthModal();
    try {
      const response = (await a.findMissingDependencies(requests)) as {
        results?: Record<string, MissingDepRecord>;
        error?: string;
      } | undefined;
      const results = response?.results || {};
      let foundDeps = 0;
      for (const req of requests) {
        const record = results[req.depFilename] || { depFilename: req.depFilename, candidates: [] };
        missingDepResults[req.depFilename.toLowerCase()] = record;
        if ((record.candidates || []).length > 0) foundDeps += 1;
      }
      if (response?.error && foundDeps === 0) {
        deps.setStatus(t('health.findMissingDepsFailed'), 'error');
      } else if (foundDeps > 0) {
        deps.setStatus(
          t('health.findMissingDepsDone', { found: foundDeps, total: requests.length }),
          'success',
        );
      } else {
        deps.setStatus(t('health.findMissingDepsNone'), 'info');
      }
    } catch {
      deps.setStatus(t('health.findMissingDepsFailed'), 'error');
    } finally {
      findingMissingDeps = false;
      renderHealthModal();
    }
  }

  function buildMissingDepCandidatesEl(depFilename: string): HTMLDivElement | null {
    const record = missingDepResults[depFilename.toLowerCase()];
    if (!record) return null;

    const a = api();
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
      if (item.id && typeof a?.subscribeWorkshopItems === 'function') {
        const subBtn = healthButton(t('collection.subscribeOne'), () => {
          void (async () => {
            subBtn.disabled = true;
            subBtn.textContent = t('collection.subscribing');
            try {
              const res = (await a.subscribeWorkshopItems(deps.getConfig().gamePath, [String(item.id)])) as {
                ok?: boolean;
                elapsedMs?: number;
              } | undefined;
              if (res && res.ok) {
                subBtn.textContent = t('collection.subscribedOne');
                deps.setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
              } else {
                const err = deps.formatUgcError(res);
                deps.setStatus(t('collection.ugcFailed', { error: err }), 'error');
                subBtn.disabled = false;
                subBtn.textContent = t('collection.subscribeOne');
              }
            } catch (err: unknown) {
              deps.setStatus(t('collection.ugcFailed', { error: (err as { message?: string })?.message || String(err) }), 'error');
              subBtn.disabled = false;
              subBtn.textContent = t('collection.subscribeOne');
            }
          })();
        });
        subBtn.classList.add('btn-primary');
        subBtn.title = t('collection.ugcHint');
        actions.appendChild(subBtn);
      }
      actions.appendChild(healthButton(t('health.openInSteam'), () => {
        void Promise.resolve(a?.openExternal(item.steamUrl || item.url)).catch(() => {
          void Promise.resolve(a?.openExternal(item.url)).catch(() => {});
        });
      }));
      actions.appendChild(healthButton(t('health.openWorkshop'), () => {
        void Promise.resolve(a?.openExternal(item.url)).catch(() => {});
      }));
      row.appendChild(actions);

      box.appendChild(row);
    }
    return box;
  }

  function appendDependencySection(health: HealthSnapshot, container: HTMLElement | null = deps.getHealthBody()): void {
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
    if (report.missing.length > 0 && api()?.findMissingDependencies) {
      const findAllBtn = healthButton(
        findingMissingDeps ? t('health.findingMissingDeps') : t('health.findMissingDeps'),
        () => { void findMissingDependenciesFor(report.missing); },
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
      deps.openDependencyModal();
    }));
    section.appendChild(actions);

    for (const entry of report.problems.slice(0, 12)) {
      let actionLabel: string | null = null;
      let onAction: (() => void) | null = null;
      if (entry.status === 'inactive') {
        actionLabel = t('health.enableDep');
        onAction = () => {
          enableDependenciesForDep(entry.dep);
          updateHealthBadge();
          renderHealthModal();
        };
      } else if (entry.status === 'order' && entry.depMod) {
        const depFilename = entry.depMod.filename;
        actionLabel = t('health.moveAfterDep');
        onAction = () => {
          deps.moveModRelativeTo(entry.mod, depFilename, true);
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

  function appendUpdateSection(health: HealthSnapshot, container: HTMLElement | null = deps.getHealthBody()): void {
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
        () => { void checkWorkshopUpdates(); },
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
        onAction: () => { void acknowledgeWorkshopUpdates([update.id]); },
      }));
    }
    const actions = document.createElement('div');
    actions.className = 'health-row health-row-actions';
    actions.appendChild(healthButton(t('health.checkUpdates'), () => { void checkWorkshopUpdates(); }));
    actions.appendChild(healthButton(t('health.ackAll'), () => {
      void acknowledgeWorkshopUpdates(updates.map((update) => update.id));
    }));
    section.appendChild(actions);
    container.appendChild(section);
  }

  function autoFixHealth(): void {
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
    deps.renderColumns();
    if (remaining === 0) {
      deps.setStatus(t('status.healthAutoFixed', { enabled }), 'success');
    } else {
      deps.setStatus(t('status.healthAutoFixedPartial', { enabled, remaining }), 'error');
    }
  }

  function updateParallelTask(id: string, patch: Partial<ParallelTask>): void {
    const idx = healthParallelTasks.findIndex((item) => item.id === id);
    if (idx === -1) return;
    healthParallelTasks[idx] = { ...healthParallelTasks[idx], ...patch };
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      renderHealthModal();
    }
  }

  function syncTranslateTaskFromJob(): void {
    const idx = healthParallelTasks.findIndex((item) => item.id === 'translate');
    const translateJob = deps.getExtensions().getTranslateJob();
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

  async function runHealthFixAllParallel(): Promise<void> {
    if (healthFixAllRunning) return;
    const ext = deps.getExtensions();
    const health = computeHealth();
    const autoDepsCount = health.dependency.inactive.length + health.dependency.orderIssues.length;
    const hasJunctions = health.reKenshiJunctions.length > 0;
    const autofixReport = ext.getAutofixReport();
    const hasDangling = Boolean((autofixReport?.totalDanglingRefs ?? 0) > 0 && api()?.generateAutofixPatch);
    const hasFixerOrder = Boolean(health.patcher?.fixerNeedsFix && health.patcher?.fixerMod);
    const needPatchSet = new Map<string, ModItem>();
    if (health.patcher) {
      for (const m of [...(health.patcher.unpatchedMods || []), ...(health.patcher.updatedPatchMods || [])]) {
        needPatchSet.set(m.filename, m);
      }
    }
    const externalTools = ext.getExternalTools();
    const canRunPatcher = needPatchSet.size > 0
      && Boolean(externalTools?.kenshiPatcherPath)
      && externalTools?.dotnet9DesktopInstalled !== false;
    const provider = ext.getTranslateProviders()[0];
    const translatePreview = ext.getTranslatePreview();
    const canTranslate = Boolean(
      healthIncludeTranslate
      && provider
      && !ext.getTranslateBusy()
      && !(translatePreview && translatePreview.runningGame),
    );

    const tasks: ParallelTask[] = [];
    const runners: Array<() => Promise<void>> = [];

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
            await ext.runAutofixGenerate();
          } else if (hasFixerOrder && health.patcher.fixerMod) {
            await ext.placeFixerPatchAtAnchor(health.patcher.fixerMod.filename);
          }
          updateParallelTask('autofix', { status: 'done', pct: 100, detail: t('health.taskDone') });
        } catch (err: unknown) {
          updateParallelTask('autofix', {
            status: 'error',
            pct: 100,
            detail: (err as { message?: string })?.message || String(err),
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
            await deps.removeConflictingReKenshiJunctions(health.reKenshiJunctions);
          }
          if (autoDepsCount > 0) {
            autoFixHealth();
          }
          updateParallelTask('deps', { status: 'done', pct: 100, detail: t('health.taskDone') });
        } catch (err: unknown) {
          updateParallelTask('deps', {
            status: 'error',
            pct: 100,
            detail: (err as { message?: string })?.message || String(err),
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
          await ext.invokeKenshiPatcher('updateall', []);
          updateParallelTask('patcher', { status: 'done', pct: 100, detail: t('health.taskDone') });
        } catch (err: unknown) {
          updateParallelTask('patcher', {
            status: 'error',
            pct: 100,
            detail: (err as { message?: string })?.message || String(err),
          });
        }
      });
    }

    if (canTranslate && provider) {
      const langCode = ext.currentTranslateTargetLang();
      tasks.push({
        id: 'translate',
        label: `${t('health.taskTranslate')} (${langCode})`,
        status: 'running',
        pct: null,
        detail: t('health.translateStarting'),
      });
      runners.push(async () => {
        try {
          await ext.runTranslateSync(provider);
        } catch (err: unknown) {
          updateParallelTask('translate', {
            status: 'error',
            pct: 100,
            detail: (err as { message?: string })?.message || String(err),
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
      const healthModal = deps.getHealthModal();
      if (healthModal && !healthModal.classList.contains('hidden')) {
        renderHealthModal();
      }
    }
  }

  function renderHealthDepsContent(container: HTMLElement, health: HealthSnapshot): void {
    const a = api();
    const ext = deps.getExtensions();
    const config = deps.getConfig();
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
      const actions = row.querySelector('.health-inline-actions')!;
      const fixBtn = healthButton(
        t('health.fixReKenshiJunctions', { count: health.reKenshiJunctions.length }),
        () => {
          fixBtn.disabled = true;
          void deps.removeConflictingReKenshiJunctions(health.reKenshiJunctions);
        },
      );
      actions.appendChild(fixBtn);
      summary.appendChild(row);
    }

    for (const group of pendingDuplicates) {
      for (const copy of group.shadowed) {
        const row = healthActionRow({
          label: t('health.duplicateDecision', { name: group.filename }),
          detail: t('health.duplicateDecisionDetail', { other: copy.filePath || '' }),
        });
        const actions = row.querySelector('.health-inline-actions')!;
        actions.appendChild(healthButton(t('health.switchTo'), () => {
          void (async () => {
            await deps.useDuplicateCopy(copy);
            updateHealthBadge();
            renderHealthModal();
          })();
        }));
        actions.appendChild(healthButton(t('health.keepCurrent'), () => {
          void (async () => {
            const duplicateAcknowledged = deps.getDuplicateAcknowledged();
            duplicateAcknowledged[group.key] = group.primary ? (group.primary.filePath || '') : '';
            await deps.persistConfig();
            updateHealthBadge();
            renderHealthModal();
          })();
        }));
        summary.appendChild(row);
      }
    }

    if (health.dependency.missing.length > 1 && a?.findMissingDependencies) {
      const batchRow = document.createElement('div');
      batchRow.className = 'health-row health-row-actions';
      const batchBtn = healthButton(
        findingMissingDeps ? t('health.findingMissingDeps') : t('health.findMissingDeps'),
        () => { void findMissingDependenciesFor(health.dependency.missing); },
      );
      batchBtn.disabled = findingMissingDeps;
      batchRow.appendChild(batchBtn);
      summary.appendChild(batchRow);
    }

    for (const entry of health.dependency.missing) {
      const row = healthActionRow({
        label: t('health.missingDecision', { mod: entry.mod.displayName || entry.mod.filename, dep: entry.dep }),
        detail: t('deps.status.missing'),
        onLocate: () => locateFromHealth(entry.mod.filename),
      });
      const inlineActions = row.querySelector('.health-inline-actions')!;
      if (a?.findMissingDependencies) {
        const findBtn = healthButton(
          findingMissingDeps ? t('health.findingMissingDeps') : t('health.findDep'),
          () => { void findMissingDependenciesFor([entry]); },
        );
        findBtn.disabled = findingMissingDeps;
        inlineActions.appendChild(findBtn);
      }
      inlineActions.appendChild(healthButton(
        t('health.searchWorkshop'),
        () => {
          const url = `https://steamcommunity.com/workshop/browse/?appid=233860&searchtext=${encodeURIComponent(entry.dep)}`;
          void Promise.resolve(a?.openExternal(url)).catch(() => {});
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
      const actions = row.querySelector('.health-inline-actions')!;
      actions.appendChild(healthButton(t('health.openWorkshop'), () => {
        void Promise.resolve(a?.openExternal(`https://steamcommunity.com/sharedfiles/filedetails/?id=${update.id}`)).catch(() => {});
      }));
      actions.appendChild(healthButton(t('health.ackUpdate'), () => { void acknowledgeWorkshopUpdates([update.id]); }));
      summary.appendChild(row);
    }

    for (const mod of health.parseErrors) {
      const row = healthActionRow({
        label: t('health.parseDecision', { name: mod.filename }),
        detail: mod.filePath || '',
        onLocate: () => locateFromHealth(mod.filename),
      });
      row.querySelector('.health-inline-actions')!.appendChild(healthButton(
        t('health.openFolder'),
        () => { void Promise.resolve(a?.showInFolder(mod.filePath)).catch(() => {}); },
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
      row.querySelector('.health-inline-actions')!.appendChild(btn);
      summary.appendChild(row);
    }

    const patcherHealth = health.patcher;
    if (patcherHealth) {
      const needPatchSet = new Map<string, ModItem>();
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
        const actions = row.querySelector('.health-inline-actions')!;
        const externalTools = ext.getExternalTools();
        const patcherPath = externalTools?.kenshiPatcherPath;
        const dotnetReady = externalTools?.dotnet9DesktopInstalled !== false;
        if (!patcherPath) {
          if (typeof a?.subscribeWorkshopItems === 'function' && config?.gamePath) {
            const subBtn = healthButton(t('collection.subscribeOne'), () => {
              void (async () => {
                subBtn.disabled = true;
                subBtn.textContent = t('collection.subscribing');
                try {
                  const res = (await a.subscribeWorkshopItems(config.gamePath, ['3585091348'])) as {
                    ok?: boolean;
                    elapsedMs?: number;
                  } | undefined;
                  if (res && res.ok) {
                    subBtn.textContent = t('patcher.waitingSteamDownload');
                    deps.setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
                    let attempts = 0;
                    const poll = async () => {
                      attempts += 1;
                      const tools = await ext.refreshExternalTools();
                      if (tools?.kenshiPatcherPath || attempts >= 15) return;
                      setTimeout(() => { void poll(); }, 2000);
                    };
                    setTimeout(() => { void poll(); }, 2000);
                  } else {
                    deps.setStatus(t('collection.ugcFailed', { error: deps.formatUgcError(res) }), 'error');
                    subBtn.disabled = false;
                    subBtn.textContent = t('collection.subscribeOne');
                  }
                } catch (err: unknown) {
                  deps.setStatus(t('collection.ugcFailed', { error: (err as { message?: string })?.message || String(err) }), 'error');
                  subBtn.disabled = false;
                  subBtn.textContent = t('collection.subscribeOne');
                }
              })();
            });
            subBtn.classList.add('btn-primary');
            actions.appendChild(subBtn);
          } else {
            actions.appendChild(healthButton(t('patcher.openWorkshop'), () => {
              void Promise.resolve(a?.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3585091348')).catch(() => {});
            }));
          }
        } else if (!dotnetReady) {
          const installingDotnet9 = ext.getInstallingDotnet9();
          const dnBtn = healthButton(
            installingDotnet9 ? t('patcher.installingDotnet') : t('patcher.installDotnet'),
            () => { void ext.installDotnet9Runtime(); },
          );
          dnBtn.classList.add('btn-primary');
          dnBtn.disabled = installingDotnet9;
          actions.appendChild(dnBtn);
        } else {
          const runningPatcher = ext.getRunningPatcher();
          const runBtn = healthButton(
            runningPatcher ? t('patcher.running') : t('patcher.updateAll'),
            () => { void ext.invokeKenshiPatcher('updateall', []); },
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
        const actions = row.querySelector('.health-inline-actions')!;
        const fixBtn = healthButton(t('patcher.healthFixerFixBtn'), () => {
          fixBtn.disabled = true;
          void ext.placeFixerPatchAtAnchor(fixerMod.filename);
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

    const shadowedCopies: Array<{ group: DuplicateGroup; copy: ModItem }> = [];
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
        path: group.primary ? (group.primary.filePath || '') : '',
      });
      const shadowed = document.createElement('div');
      shadowed.className = 'health-row-sub';
      shadowed.textContent = t('health.shadowedCopy', { path: copy.filePath || '' });
      main.append(label, current, shadowed);
      row.appendChild(main);

      const button = document.createElement('button');
      button.className = 'btn btn-small health-action';
      button.textContent = t('health.switchTo');
      button.addEventListener('click', async (e) => {
        e.stopPropagation();
        button.disabled = true;
        await deps.useDuplicateCopy(copy);
        updateHealthBadge();
        renderHealthModal();
      });
      row.appendChild(button);
      return row;
    }, undefined, details);

    appendDependencySection(health, details);
    appendUpdateSection(health, details);

    healthSection(t('health.reKenshiJunctions'), health.reKenshiJunctions, (mod) => healthRow({
      label: mod.displayName || mod.filename,
      detail: mod.filePath || '',
      onLocate: () => locateFromHealth(mod.filename),
    }), undefined, details);

    if (deps.getLinkedMods().size > 0) {
      const unlinkedShown = health.unlinked.slice(0, 20);
      healthSection(t('health.unlinked'), unlinkedShown, (mod) => healthRow({
        label: mod.displayName || mod.filename,
        detail: mod.filePath || '',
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
          await deps.linkAllSteamMods();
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
      detail: mod.filePath || '',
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

  function renderHealthModal(): void {
    const healthBody = deps.getHealthBody();
    if (!healthBody) return;
    const prevScrollTop = healthBody.querySelector('.hc-content')?.scrollTop || 0;
    syncTranslateTaskFromJob();
    healthBody.innerHTML = '';

    const ext = deps.getExtensions();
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

    const autofixReport = ext.getAutofixReport();
    const scanningAutofix = ext.getScanningAutofix();
    const crashReport = ext.getCrashReport();
    const scanningCrashes = ext.getScanningCrashes();
    const externalTools = ext.getExternalTools();
    const danglingCount = autofixReport?.totalDanglingRefs || 0;
    const activeCrashFindings = ext.getActiveCrashFindings(crashReport);
    const crashCount = activeCrashFindings.length;
    const crashDismissed = ext.isCrashReportDismissed(crashReport);
    const totalIssues = depsTotalCount + (danglingCount > 0 ? 1 : 0) + crashCount;

    const autoFixableItems = (danglingCount > 0 || (health.patcher?.fixerNeedsFix && health.patcher?.fixerMod) ? 1 : 0)
      + (autoDepsCount > 0 || health.reKenshiJunctions.length > 0 ? 1 : 0)
      + (health.patcher && ((health.patcher.unpatchedMods?.length || 0) + (health.patcher.updatedPatchMods?.length || 0) > 0) && externalTools?.kenshiPatcherPath && externalTools?.dotnet9DesktopInstalled !== false ? 1 : 0);

    const provider = ext.getTranslateProviders()[0];
    const targetLang = ext.currentTranslateTargetLang();
    const translateJob = ext.getTranslateJob();
    const translateRunning = Boolean(translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state));
    const translatePct = translateRunning && translateJob && translateJob.total > 0
      ? Math.min(100, Math.round((translateJob.done / translateJob.total) * 100))
      : null;
    const scanInProgress = deps.getScanInProgress();

    const shell = document.createElement('div');
    shell.className = 'hc-shell';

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

    const mods = deps.getMods();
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

    const content = document.createElement('div');
    content.className = 'hc-content';

    if (healthActiveTab === 'overview') {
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
      const descParts: string[] = [];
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
        () => { void runHealthFixAllParallel(); },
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

      const displayTasks: ParallelTask[] = [...healthParallelTasks];
      if (translateRunning && translateJob && !displayTasks.some((item) => item.id === 'translate')) {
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
          icon: translateRunning ? '…' : provider ? 'Aa' : '—',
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
        ext.appendAutofixSection(content);
      } else if (healthActiveTab === 'crashes') {
        ext.appendCrashDoctorSection(content);
      } else if (healthActiveTab === 'deps') {
        renderHealthDepsContent(content, health);
      } else if (healthActiveTab === 'translate') {
        ext.appendTranslateSection(content);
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
            summaryActions.appendChild(healthButton(t('conflicts.rescan'), () => { void deps.runConflictCheck({ silent: true }); }));
            summaryActions.appendChild(healthButton(t('health.viewConflicts'), () => {
              closeHealthModal();
              deps.switchTab(deps.getTabConflicts());
              deps.renderConflictsTab();
            }));
          } else {
            const scanBtn = healthButton(t('health.scanConflicts'), () => { void deps.runConflictCheck({ silent: true }); });
            scanBtn.disabled = scanInProgress;
            summaryActions.appendChild(scanBtn);
          }
        }
        conflictSection.appendChild(summaryRow);
        content.appendChild(conflictSection);

        const conflictData = deps.getConflictData();
        if (conflictData && conflictData.modConflicts) {
          const perMod = conflictData.modConflicts;
          const rows = Object.keys(perMod)
            .filter((file) => {
              const mod = mods.find((m) => m.filename === file && !m.shadowed);
              return Boolean(mod && deps.isActiveSlot(mod));
            })
            .map((file) => ({ file, ...deps.modConflictSeverity(file) }))
            .sort((a, b) => (Number(b.dead) - Number(a.dead)) || (b.total - a.total));

          const openModConflicts = (file: string) => {
            locateFromHealth(file);
            deps.switchTab(deps.getTabConflicts());
            deps.renderConflictsTab();
          };

          const addConflictGroup = (headingText: string, groupRows: Array<{ file: string; dead: boolean; total: number }>, dead: boolean) => {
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
              count.textContent = String(item.total);
              el.appendChild(count);
              el.addEventListener('click', () => openModConflicts(item.file));
              if (dead) {
                const disable = document.createElement('button');
                disable.className = 'btn btn-small';
                disable.textContent = t('conflicts.disableMod');
                disable.addEventListener('click', (e) => {
                  e.stopPropagation();
                  deps.pushUndo();
                  deps.setModActive(item.file, false);
                  deps.setConflictsStale(true);
                  deps.syncModCategories();
                  void deps.persistConfig();
                  deps.renderColumns();
                  updateHealthBadge();
                  renderHealthModal();
                  deps.setStatus(t('status.conflictModDisabled', {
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

  function locateFromHealth(filename: string): void {
    closeHealthModal();
    const mods = deps.getMods();
    const target = mods.find((m) => m.filename === filename && !m.shadowed)
      || mods.find((m) => m.filename === filename);
    if (!target) return;
    deps.setSelectionState(target);
    deps.renderColumns();
    deps.switchTab(deps.getTabDetails());
    requestAnimationFrame(() => {
      const cards = [...document.querySelectorAll<HTMLElement>('.mod-card')]
        .filter((card) => card.dataset.filename === filename);
      const card = cards.find((c) => !c.classList.contains('mod-shadowed')) || cards[0];
      if (card) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function openHealthModal(): void {
    const ext = deps.getExtensions();
    if (!healthActiveTab) healthActiveTab = 'overview';
    const translateJob = ext.getTranslateJob();
    if (!healthFixAllRunning && !(translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state))) {
      healthParallelTasks = [];
    }
    updateHealthBadge();
    renderHealthModal();
    void ext.refreshTranslateProviders();
    ext.refreshExternalTools().catch(() => {});
    if (!ext.getAutofixReport() && !ext.getScanningAutofix()) ext.runAutofixScan({ silent: true }).catch(() => {});
    if (!ext.getCrashReport() && !ext.getScanningCrashes()) ext.runCrashDiagnosis({ silent: true }).catch(() => {});
    if ((!deps.getConflictData() || deps.getConflictsStale()) && !deps.getScanInProgress()) {
      deps.runConflictCheck({ silent: true }).catch(() => {});
    }
    deps.getHealthModal()?.classList.remove('hidden');
    document.getElementById('health-close-btn')?.focus();
  }

  function closeHealthModal(): void {
    deps.getHealthModal()?.classList.add('hidden');
  }

  // Bind Health Modal DOM listeners
  deps.getHealthBtn()?.addEventListener('click', openHealthModal);
  document.getElementById('health-close-btn')?.addEventListener('click', closeHealthModal);
  document.getElementById('health-refresh-btn')?.addEventListener('click', async () => {
    const btn = document.getElementById('health-refresh-btn') as HTMLButtonElement | null;
    if (!btn) return;
    btn.disabled = true;
    const ext = deps.getExtensions();
    try {
      await deps.loadMods();
      await Promise.allSettled([
        ext.refreshTranslateProviders(),
        ext.refreshExternalTools(),
        ext.runAutofixScan({ silent: true }),
        ext.runCrashDiagnosis({ silent: true }),
        deps.runConflictCheck({ silent: true }),
      ]);
      updateHealthBadge();
      renderHealthModal();
    } finally {
      btn.disabled = false;
    }
  });
  const healthModalEl = deps.getHealthModal();
  healthModalEl?.addEventListener('click', (e) => {
    if (e.target === healthModalEl) closeHealthModal();
  });

  return {
    getPendingWorkshopUpdates: () => pendingWorkshopUpdates,
    getHealthActiveTab: () => healthActiveTab,
    setHealthActiveTab: (tab) => { healthActiveTab = tab; },
    uniqueDeps,
    dependencyReport,
    enableAllDependencies,
    repairLoadOrder,
    workshopUpdateFor,
    checkWorkshopUpdates,
    acknowledgeWorkshopUpdates,
    computeHealth,
    updateHealthBadge,
    enableDependenciesForDep,
    renderHealthModal,
    locateFromHealth,
    openHealthModal,
    closeHealthModal,
  };
}
