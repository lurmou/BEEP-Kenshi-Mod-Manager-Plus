// Extensions, Unilang Auto-Translation, AutoFix, Crash Doctor & External Tools Interop
// Extracted from renderer/app.js (Batch 3E)

import { t, getCurrentLocale } from '../lib/i18n';
import { scrubFeedbackText } from './feedback';
import type { AppConfig, CategoryItem, ModItem } from '../lib/types';

export interface TranslateProvider {
  id: string;
  name: string;
  version?: string;
  online?: boolean;
  hasUi?: boolean;
  [key: string]: unknown;
}

export interface TranslatePreviewData {
  totalMissingUnits: number;
  missingChars: number;
  patchCoveredUnits?: number;
  patchKeptOriginalUnits?: number;
  repairableUnits?: number;
  patchFilename?: string;
  runningGame?: boolean;
  hasEngine?: boolean;
  [key: string]: unknown;
}

export interface TranslateJobPayload {
  jobId?: string;
  state: 'queued' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled' | string;
  phase?: string;
  phaseData?: Record<string, unknown>;
  done: number;
  total: number;
  message?: string;
  error?: string;
  patchFilename?: string;
  patchPath?: string;
  outputPath?: string;
  details?: { patch?: string };
  concurrency?: number;
  concurrencyLimit?: number;
  speed?: number;
  etaSecs?: number | null;
  activeMods?: string[];
  stats?: { reused?: number; mtNew?: number };
  dedupSaved?: number;
  sample?: { source?: string; target?: string };
  [key: string]: unknown;
}

export interface UnilangUpdateInfo {
  ok?: boolean;
  hasUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  [key: string]: unknown;
}

export interface AutofixSample {
  sourceMod: string;
  recordName: string;
  targetId: string;
}

export interface AutofixAffectedMod {
  modName: string;
  danglingCount: number;
  recordCount: number;
  topSections?: string[];
}

export interface AutofixReport {
  ok?: boolean;
  error?: string;
  totalDanglingRefs: number;
  affectedMods?: AutofixAffectedMod[];
  affectedRecords?: number;
  scannedBaseFiles?: number;
  scannedModFiles?: number;
  totalRecords?: number;
  elapsedMs?: number;
  autofixPatchActive?: boolean;
  samples?: AutofixSample[];
}

export interface CrashFinding {
  severity: 'fatal' | 'warning' | 'info' | string;
  category: string;
  title: string;
  detail?: string;
  sourceLog?: string;
  matchedModFilename?: string;
  matchedModName?: string;
  dllName?: string;
  dllPath?: string;
  stackFrames?: string[];
}

export interface CrashReport {
  hasCrashData?: boolean;
  dumpFile?: string;
  dumpModifiedMs?: number;
  exceptionCode?: string;
  exceptionModule?: string;
  ogreException?: string;
  findings?: CrashFinding[];
  kenshiLogTail?: string[];
  reKenshiLogTail?: string[];
}

export interface ExternalToolsInfo {
  kenshiPatcherPath?: string | null;
  kenshiFixerPath?: string | null;
  dotnet9DesktopInstalled?: boolean;
  [key: string]: unknown;
}

export interface HealthRowOptions {
  label: string;
  detail?: string;
  actionLabel?: string | null;
  onAction?: (() => void) | null;
  onLocate?: (() => void) | null;
}

export function healthSection<T>(
  title: string,
  items: T[],
  buildRow: (item: T) => HTMLElement,
  totalCount?: number,
  container?: HTMLElement | null,
): void {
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

export function healthRow({ label, detail, actionLabel, onAction, onLocate }: HealthRowOptions): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'health-row';
  if (onLocate) {
    row.classList.add('health-row-clickable');
    row.tabIndex = 0;
    row.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('details, summary, pre, button, a, input, label')) return;
      onLocate();
    });
    row.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('details, summary, pre, button, a, input, label')) return;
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

export function healthButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'btn btn-small health-action';
  button.textContent = label;
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return button;
}

export function healthActionRow({
  label,
  detail,
  onLocate,
}: {
  label: string;
  detail?: string;
  onLocate?: (() => void) | null;
}): HTMLDivElement {
  const row = healthRow({ label, detail, onLocate });
  const actions = document.createElement('div');
  actions.className = 'health-inline-actions';
  row.appendChild(actions);
  return row;
}

export const TRANSLATE_TARGET_LANGS = [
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
] as const;

export function patchFilenameForTargetLang(lang: string): string {
  const norm = String(lang || 'zh-CN').trim().toLowerCase().replace('_', '-');
  const map: Record<string, string> = {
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

/**
 * Default Unilang translate target from the UI language + system language.
 * The UI language is stored as a bare code ('zh' for both scripts — the
 * shipped locale is a single zh.json), so a bare 'zh' carries no script
 * information: the system tag must decide Simplified vs Traditional, the
 * same rule resolveCrashReplyLanguage already applies. Reading only the
 * config value made every zh-TW/HK/MO user default to Simplified, and a
 * zh-HK/zh-MO system tag alone also fell through to Simplified (CLDR
 * likely subtags expand zh-HK/zh-MO to zh_Hant_HK/zh_Hant_MO). An
 * explicit script subtag wins over region (zh-Hans-HK stays Simplified).
 */
export function defaultTranslateTargetLang(
  configLang: string | null | undefined,
  systemLang: string | null | undefined,
): string {
  const norm = (raw: string | null | undefined): string =>
    String(raw || '').trim().toLowerCase().replace(/_/g, '-').split('.')[0];
  const isTraditional = (tag: string): boolean =>
    /^zh-(hant|tw|hk|mo)(-|$)/.test(tag) && !/(^|-)hans(-|$)/.test(tag);
  const fromTag = (tag: string, fallbackTag: string): string | null => {
    if (tag.startsWith('zh')) {
      return isTraditional(tag) || (tag === 'zh' && isTraditional(fallbackTag))
        ? 'zh-TW'
        : 'zh-CN';
    }
    const primary = tag.split('-')[0];
    const map: Record<string, string> = {
      ja: 'ja', ko: 'ko', es: 'es', fr: 'fr', de: 'de',
      pt: 'pt-BR', ru: 'ru', pl: 'pl', tr: 'tr',
    };
    return map[primary] || null;
  };
  const cfg = norm(configLang);
  const sys = norm(systemLang);
  if (cfg && cfg !== 'auto') return fromTag(cfg, sys) || 'zh-CN';
  return fromTag(sys, '') || 'zh-CN';
}

export function formatTranslatePhaseMessage(job: TranslateJobPayload | null, pct: number): string {
  if (!job) return `${pct}%`;
  const d = (job.phaseData || {}) as Record<string, unknown>;
  switch (job.phase) {
    case 'rescanning':
      return t('health.translatePhaseRescanning');
    case 'retranslating_doubt':
      return t('health.translatePhaseRetranslatingDoubt', {
        units: (d.doubtUnits as number) ?? 0,
        done: (d.doneMods as number) ?? job.done ?? 0,
        total: (d.totalMods as number) ?? job.total ?? 0,
      });
    case 'parsing':
      return t('health.translatePhaseParsing');
    case 'translating':
      return t('health.translatePhaseTranslating', {
        done: (d.done as number) ?? job.done ?? 0,
        total: (d.total as number) ?? job.total ?? 0,
        pct: (d.pct as number) ?? pct,
      });
    case 'succeeded':
      return t('health.translatePhaseSucceeded', {
        patch: (d.patch as string) || job.patchFilename || 'Unilang_ZH_Patch.mod',
        records: (d.records as number) ?? 0,
        entries: (d.entries as number) ?? 0,
      });
    case 'succeeded_covered':
      return t('health.translatePhaseCovered', {
        patch: (d.patch as string) || job.patchFilename || 'Unilang_ZH_Patch.mod',
        covered: (d.covered as number) ?? 0,
      });
    case 'succeeded_none':
      return t('health.translatePhaseNone');
    case 'cancelled_saved':
      return t('health.translatePhaseCancelledSaved', {
        done: (d.done as number) ?? job.done ?? 0,
        total: (d.total as number) ?? job.total ?? 0,
        saved: (d.saved as number) ?? 0,
        patch: (d.patch as string) || job.patchFilename || 'Unilang_ZH_Patch.mod',
      });
    case 'cancelled':
      return t('health.translatePhaseCancelled', {
        done: (d.done as number) ?? job.done ?? 0,
        total: (d.total as number) ?? job.total ?? 0,
      });
    default:
      return job.message || `${pct}%`;
  }
}

export interface ExtensionsFeatureDeps {
  getMods: () => ModItem[];
  getConfig: () => AppConfig;
  getCategories: () => CategoryItem[];
  getModCategories: () => Record<string, string>;
  getModOrders: () => Record<string, string[]>;
  getConflictData: () => { modConflicts?: Record<string, unknown> } | null;
  getUncategorizedId: () => string;
  isActiveSlot: (mod: ModItem) => boolean;
  setModActive: (filename: string, active: boolean) => void;
  setLastSavedLoadOrder: (order: string[]) => void;
  updateSaveStateUI: () => void;
  computeLoadOrder: () => string[];
  loadMods: () => Promise<void>;
  persistConfig: () => Promise<void>;
  renderColumns: () => void;
  setStatus: (msg: string, type?: string) => void;
  showToast: (msg: string, type?: string) => void;
  formatUgcError: (res: unknown) => string;
  getHealthModal: () => HTMLElement | null;
  getHealthBody: () => HTMLElement | null;
  getExtensionsModal: () => HTMLElement | null;
  getExtensionsBody: () => HTMLElement | null;
  getExtensionsBtn: () => HTMLElement | null;
  updateHealthBadge: () => void;
  renderHealthModal: () => void;
  closeHealthModal: () => void;
  locateFromHealth: (filename: string) => void;
}

export interface ExtensionsController {
  getTranslateProviders: () => TranslateProvider[];
  getTranslatePreview: () => TranslatePreviewData | null;
  getTranslateJob: () => TranslateJobPayload | null;
  getTranslateBusy: () => boolean;
  getAutofixReport: () => AutofixReport | null;
  setAutofixReport: (val: AutofixReport | null) => void;
  getScanningAutofix: () => boolean;
  getCrashReport: () => CrashReport | null;
  setCrashReport: (val: CrashReport | null) => void;
  getScanningCrashes: () => boolean;
  getExternalTools: () => ExternalToolsInfo | null;
  getInstallingDotnet9: () => boolean;
  getRunningPatcher: () => boolean;
  updateExtensionsButtonState: () => void;
  updateConflictsTabBadge: () => void;
  ensureTranslateListener: () => void;
  renderTranslatePanels: () => void;
  refreshTranslateProviders: (forceUpdateCheck?: boolean) => Promise<void>;
  currentTranslateTargetLang: () => string;
  setTranslateTargetLang: (code: string) => void;
  runTranslatePreview: (provider: TranslateProvider) => Promise<void>;
  runTranslateSync: (provider: TranslateProvider) => Promise<void>;
  appendTranslateSection: (container?: HTMLElement | null) => void;
  appendTranslateHealthShortcut: () => void;
  runAutofixScan: (opts?: { silent?: boolean }) => Promise<AutofixReport | null>;
  runAutofixGenerate: () => Promise<void>;
  appendAutofixSection: (container: HTMLElement) => void;
  runCrashDiagnosis: (opts?: { silent?: boolean }) => Promise<void>;
  crashReportSignature: (report: CrashReport | null) => string;
  isCrashReportDismissed: (report: CrashReport | null) => boolean;
  getActiveCrashFindings: (report: CrashReport | null) => CrashFinding[];
  buildCrashAiPrompt: () => string;
  openCrashAiExportModal: () => void;
  appendCrashDoctorSection: (container: HTMLElement) => void;
  refreshExternalTools: () => Promise<ExternalToolsInfo | null>;
  placeFixerPatchAtAnchor: (fixerFilename: string) => Promise<void>;
  installDotnet9Runtime: () => Promise<void>;
  launchKenshiFixerTool: () => Promise<void>;
  invokeKenshiPatcher: (action: string, modFilenames?: string[]) => Promise<void>;
  appendPatcherInteropSection: (container: HTMLElement) => void;
  renderExtensionsModal: () => void;
  openExtensionsModal: () => void;
  closeExtensionsModal: () => void;
}

type AnyApi = Record<string, (...args: unknown[]) => unknown>;

// Crash findings and log tails leave the device in the AI export, so they
// get the same scrubber as feedback text. The old local regex only
// redacted drive-letter Users paths: UNC, rooted, relative, home-directory
// and end-of-line profile paths leaked the username into the export.
export function sanitizeCrashPath(input: string): string {
  return scrubFeedbackText(String(input || ''));
}

export function installExtensionsFeature(deps: ExtensionsFeatureDeps): ExtensionsController {
  const api = () => (window as unknown as { api?: AnyApi }).api;

  let translateProviders: TranslateProvider[] = [];
  let translatePreview: TranslatePreviewData | null = null;
  let translateJob: TranslateJobPayload | null = null;
  let translateBusy = false;
  let translateUnlisten: (() => void) | null = null;
  let unilangUpdateInfo: UnilangUpdateInfo | null = null;
  let unilangUpdateChecking = false;
  let translateTargetLang: string | null = null;
  let unilangInstalling = false;
  let unilangInstallStatus = '';

  let crashReport: CrashReport | null = null;
  let scanningCrashes = false;
  let autofixReport: AutofixReport | null = null;
  let scanningAutofix = false;
  let generatingAutofix = false;
  let externalTools: ExternalToolsInfo | null = null;
  let runningPatcher = false;
  let installingDotnet9 = false;
  let dotnetInstallProgress: { elapsedSec: number; message: string } | null = null;
  let patcherLastOutput: { ok: boolean; summary: string; raw: string } | null = null;
  const healthExpandedDetails = new Set<string>();

  function updateExtensionsButtonState(): void {
    const extensionsBtn = deps.getExtensionsBtn();
    if (!extensionsBtn) return;
    const active = Boolean(translateJob && ['queued', 'running', 'cancelling'].includes(translateJob.state));
    extensionsBtn.classList.toggle('is-busy', active);
    if (active && translateJob) {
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

  function updateConflictsTabBadge(): void {
    const badge = document.getElementById('conflicts-tab-badge');
    if (!badge) return;
    const conflictData = deps.getConflictData();
    const count = conflictData ? Object.keys(conflictData.modConflicts || {}).length : 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.classList.toggle('hidden', count === 0);
  }

  function renderTranslatePanels(): void {
    updateExtensionsButtonState();
    const extensionsModal = deps.getExtensionsModal();
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      deps.renderHealthModal();
    }
  }

  function buildOrderedTranslateMods() {
    const orderedNames = deps.computeLoadOrder();
    const byLower = new Map<string, ModItem>();
    for (const m of deps.getMods()) {
      if (!m.shadowed) byLower.set(m.filename.toLowerCase(), m);
    }
    const list: Array<{ id: string; name: string; path: string | undefined; enabled: boolean }> = [];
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

  function getDefaultTranslateTargetLang(): string {
    try {
      const saved = localStorage.getItem('beep.translate.targetLang');
      if (saved && TRANSLATE_TARGET_LANGS.some((l) => l.code === saved)) return saved;
    } catch { /* ignore */ }
    const config = deps.getConfig();
    return defaultTranslateTargetLang(
      config?.language,
      typeof navigator !== 'undefined' ? navigator.language : '',
    );
  }

  function currentTranslateTargetLang(): string {
    if (!translateTargetLang) {
      translateTargetLang = getDefaultTranslateTargetLang();
    }
    return translateTargetLang;
  }

  function setTranslateTargetLang(code: string): void {
    translateTargetLang = code;
    translatePreview = null;
    try {
      localStorage.setItem('beep.translate.targetLang', code);
    } catch { /* ignore */ }
    renderTranslatePanels();
  }

  async function refreshTranslatePreviewAfterJob(): Promise<void> {
    const provider = translateProviders[0];
    const a = api();
    if (!provider || !a?.ecoTranslatePreview) return;
    try {
      const ordered = buildOrderedTranslateMods();
      const targetLang = currentTranslateTargetLang();
      const previewRes = (await a.ecoTranslatePreview(
        provider.id,
        deps.getConfig().gamePath || '',
        ordered,
        targetLang,
      )) as { ok?: boolean; data?: TranslatePreviewData } | undefined;
      if (previewRes?.ok && previewRes.data) {
        translatePreview = previewRes.data;
      }
    } catch { /* non-fatal */ }
  }

  async function autoEnqueueTranslationPatch(patchFilename: string): Promise<void> {
    await deps.loadMods();
    const lower = patchFilename.toLowerCase();
    const mods = deps.getMods();
    const patchMod = mods.find((m) => m.filename.toLowerCase() === lower && !m.shadowed);
    const UNCATEGORIZED = deps.getUncategorizedId();
    if (patchMod) {
      deps.setModActive(patchMod.filename, true);
      const sortedCats = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const lastCat = sortedCats[sortedCats.length - 1];
      const hasActiveUncat = mods.some(
        (m) => deps.isActiveSlot(m) && (!m.category || m.category === UNCATEGORIZED) && m.filename.toLowerCase() !== lower,
      );
      const targetCatId = (!hasActiveUncat && lastCat) ? lastCat.id : UNCATEGORIZED;
      for (const m of mods) {
        if (m.filename.toLowerCase() === lower) m.category = targetCatId;
      }
      const modCategories = deps.getModCategories();
      if (targetCatId === UNCATEGORIZED) delete modCategories[patchMod.filename];
      else modCategories[patchMod.filename] = targetCatId;
      const modOrders = deps.getModOrders();
      for (const key of Object.keys(modOrders)) {
        modOrders[key] = (modOrders[key] || []).filter((f) => f.toLowerCase() !== lower);
      }
      const list = modOrders[targetCatId] || [];
      list.push(patchMod.filename);
      modOrders[targetCatId] = list;
      await deps.persistConfig();
    }
    const ordered = deps.computeLoadOrder().filter((f) => f.toLowerCase() !== lower);
    if (patchMod) ordered.push(patchMod.filename);
    const saveResult = (await api()!.saveLoadOrder({
      gamePath: deps.getConfig().gamePath,
      activeModFilenames: ordered,
    })) as { success?: boolean; error?: string; backupError?: string };
    await deps.loadMods();
    deps.renderColumns();
    deps.updateHealthBadge();
    if (!saveResult.success) {
      deps.setStatus(t('status.saveError', { error: saveResult.error || '' }), 'error');
    } else if (saveResult.backupError) {
      deps.showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
    }
  }

  function ensureTranslateListener(): void {
    const a = api();
    if (translateUnlisten || !a?.onTranslateProgress) return;
    translateUnlisten = a.onTranslateProgress(async (rawPayload: unknown) => {
      const payload = rawPayload as TranslateJobPayload | null;
      if (!payload) return;
      translateJob = payload;
      renderTranslatePanels();
      const patchName = payload.patchFilename || payload.details?.patch || 'Unilang_ZH_Patch.mod';
      if (payload.state === 'succeeded') {
        translateBusy = false;
        await autoEnqueueTranslationPatch(patchName);
        await refreshTranslatePreviewAfterJob();
        deps.setStatus(payload.message || t('health.translateDone'), 'success');
        renderTranslatePanels();
      } else if (payload.state === 'failed') {
        translateBusy = false;
        if (payload.patchPath || payload.outputPath) {
          await autoEnqueueTranslationPatch(patchName);
        }
        await refreshTranslatePreviewAfterJob();
        deps.setStatus(payload.error || payload.message || t('health.translateFailed'), 'error');
        renderTranslatePanels();
      } else if (payload.state === 'cancelled') {
        translateBusy = false;
        if (payload.phase === 'cancelled_saved' || payload.patchPath || payload.outputPath) {
          await autoEnqueueTranslationPatch(patchName);
        }
        await refreshTranslatePreviewAfterJob();
        deps.setStatus(payload.message || t('health.translateCancelled'), 'info');
        renderTranslatePanels();
      }
    }) as (() => void) | null;
  }

  async function checkUnilangUpdateStatus(force = false): Promise<void> {
    const a = api();
    if (!a?.checkUnilangUpdate || unilangUpdateChecking) return;
    if (!force && unilangUpdateInfo && unilangUpdateInfo.ok) return;
    unilangUpdateChecking = true;
    try {
      const res = (await a.checkUnilangUpdate()) as UnilangUpdateInfo | undefined;
      if (res && typeof res === 'object') {
        unilangUpdateInfo = res;
        renderTranslatePanels();
      }
    } catch { /* ignore */ } finally {
      unilangUpdateChecking = false;
    }
  }

  async function refreshTranslateProviders(forceUpdateCheck = false): Promise<void> {
    const a = api();
    if (!a?.discoverTranslateProviders) return;
    try {
      const res = (await a.discoverTranslateProviders()) as { providers?: TranslateProvider[] } | undefined;
      translateProviders = res?.providers || [];
      renderTranslatePanels();
      if (translateProviders.length > 0) {
        void checkUnilangUpdateStatus(forceUpdateCheck);
      }
    } catch { /* ignore */ }
  }

  async function runTranslatePreview(provider: TranslateProvider): Promise<void> {
    if (translateBusy || !provider) return;
    translateBusy = true;
    translatePreview = null;
    renderTranslatePanels();
    try {
      const orderedMods = buildOrderedTranslateMods();
      const targetLang = currentTranslateTargetLang();
      const res = (await api()!.ecoTranslatePreview(
        provider.id,
        deps.getConfig().gamePath || '',
        orderedMods,
        targetLang,
      )) as { ok?: boolean; data?: TranslatePreviewData; error?: string } | undefined;
      if (res?.ok && res.data) {
        translatePreview = res.data;
        await refreshTranslateProviders();
      } else {
        deps.setStatus(res?.error || t('health.translateFailed'), 'error');
      }
    } catch (e: unknown) {
      const msg = (e as { message?: string })?.message || String(e || t('health.translateFailed'));
      deps.setStatus(msg, 'error');
    } finally {
      translateBusy = false;
      renderTranslatePanels();
    }
  }

  async function runTranslateSync(provider: TranslateProvider): Promise<void> {
    if (translateBusy || !provider) return;
    ensureTranslateListener();
    translateBusy = true;
    translateJob = { state: 'queued', done: 0, total: 0, message: t('health.translateStarting') };
    renderTranslatePanels();
    try {
      const orderedMods = buildOrderedTranslateMods();
      const targetLang = currentTranslateTargetLang();
      const res = (await api()!.ecoTranslateSync(
        provider.id,
        deps.getConfig().gamePath || '',
        orderedMods,
        { useMt: true, excludeMods: [], targetLang },
      )) as { ok?: boolean; jobId?: string; error?: string } | undefined;
      if (!res?.ok) {
        translateBusy = false;
        translateJob = null;
        deps.setStatus(res?.error || t('health.translateFailed'), 'error');
        renderTranslatePanels();
      } else if (res.jobId && translateJob) {
        translateJob = { ...translateJob, jobId: res.jobId };
        renderTranslatePanels();
      }
    } catch (e: unknown) {
      translateBusy = false;
      translateJob = null;
      const msg = (e as { message?: string })?.message || String(e || t('health.translateFailed'));
      deps.setStatus(msg, 'error');
      renderTranslatePanels();
    }
  }

  async function startOneClickInstallUnilang(): Promise<void> {
    const a = api();
    if (unilangInstalling || !a?.installUnilangExtension) return;
    unilangInstalling = true;
    unilangInstallStatus = t('extensions.unilangChecking');
    renderTranslatePanels();

    let unsub: (() => void) | null = null;
    if (a.onUnilangInstallProgress) {
      unsub = a.onUnilangInstallProgress((raw: unknown) => {
        const p = raw as { phase?: string; received?: number; total?: number; message?: string } | null;
        if (!p) return;
        if (p.phase === 'downloading') {
          const mbRec = ((p.received || 0) / (1024 * 1024)).toFixed(1);
          if (p.total && p.total > 0) {
            const mbTot = (p.total / (1024 * 1024)).toFixed(1);
            const pct = Math.min(100, Math.round(((p.received || 0) / p.total) * 100));
            unilangInstallStatus = t('extensions.unilangDownloadingPct', { rec: mbRec, tot: mbTot, pct });
          } else {
            unilangInstallStatus = t('extensions.unilangDownloading', { rec: mbRec });
          }
        } else if (p.message) {
          unilangInstallStatus = p.message;
        }
        renderTranslatePanels();
      }) as (() => void) | null;
    }

    try {
      const res = (await a.installUnilangExtension()) as { ok?: boolean; version?: string; error?: string } | undefined;
      if (res && res.ok) {
        unilangInstallStatus = '';
        unilangUpdateInfo = null;
        deps.setStatus(
          t('extensions.unilangInstalled', { version: res.version || '' }).trim(),
          'success',
        );
        await refreshTranslateProviders(true);
      } else {
        const errMsg = res?.error || t('extensions.installFailed');
        unilangInstallStatus = errMsg;
        deps.setStatus(errMsg, 'error');
      }
    } catch (err: unknown) {
      const errMsg = String((err as { message?: string })?.message || err);
      unilangInstallStatus = errMsg;
      deps.setStatus(errMsg, 'error');
    } finally {
      if (typeof unsub === 'function') unsub();
      unilangInstalling = false;
      renderTranslatePanels();
    }
  }

  async function startImportLocalUnilang(): Promise<void> {
    const a = api();
    if (unilangInstalling || !a?.importLocalUnilangExe) return;
    unilangInstalling = true;
    renderTranslatePanels();

    try {
      const res = (await a.importLocalUnilangExe()) as {
        ok?: boolean;
        cancelled?: boolean;
        canceled?: boolean;
        version?: string;
        error?: string;
      } | undefined;
      if (res && (res.cancelled || res.canceled)) {
        return;
      }
      if (res && res.ok) {
        unilangInstallStatus = '';
        unilangUpdateInfo = null;
        deps.setStatus(
          t('extensions.unilangImported', { version: res.version || '' }).trim(),
          'success',
        );
        await refreshTranslateProviders(true);
      } else {
        const errMsg = res?.error || t('extensions.installFailed');
        unilangInstallStatus = errMsg;
        deps.setStatus(errMsg, 'error');
      }
    } catch (err: unknown) {
      const errMsg = String((err as { message?: string })?.message || err);
      unilangInstallStatus = errMsg;
      deps.setStatus(errMsg, 'error');
    } finally {
      unilangInstalling = false;
      renderTranslatePanels();
    }
  }

  function appendTranslateSection(container: HTMLElement | null = deps.getHealthBody()): void {
    const a = api();
    if (!a?.discoverTranslateProviders || !container) return;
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
        () => { void startOneClickInstallUnilang(); },
      );
      installBtn.classList.add('btn-primary');
      installBtn.disabled = unilangInstalling;
      actions.appendChild(installBtn);

      const importLocalBtn = healthButton(
        t('extensions.importLocalBtn'),
        () => { void startImportLocalUnilang(); },
      );
      importLocalBtn.disabled = unilangInstalling;
      actions.appendChild(importLocalBtn);

      const releasesUrl = getCurrentLocale() === 'zh'
        ? 'https://gitee.com/lurmoumu/Unilang/releases'
        : 'https://github.com/lurmou/Unilang/releases';
      const manualBtn = healthButton(
        t('extensions.releasesBtn'),
        () => { void a.openExternal(releasesUrl); },
      );
      actions.appendChild(manualBtn);

      const redetectBtn = healthButton(
        t('health.translateRedetect'),
        () => { void refreshTranslateProviders(); },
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
        () => { void startOneClickInstallUnilang(); },
      );
      updBtn.classList.add('btn-primary');
      updBtn.disabled = unilangInstalling || translateBusy;
      head.appendChild(updBtn);
    }
    if (provider.hasUi) {
      head.appendChild(healthButton(t('health.translateOpenUi'), () => {
        const route = translatePreview && !translatePreview.hasEngine ? '#/engines' : '#/?game=kenshi';
        void Promise.resolve(a.openTranslateProviderUi(provider.id, route)).catch(() => {});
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
      () => { void runTranslatePreview(provider); },
    );
    previewBtn.disabled = translateBusy;
    actions.appendChild(previewBtn);

    const coveredUnits = Number(translatePreview?.patchCoveredUnits || 0);
    const missingUnits = Number(translatePreview?.totalMissingUnits || 0);
    const repairableUnits = Number(translatePreview?.repairableUnits || 0);
    const patchName = translatePreview?.patchFilename || patchFilenameForTargetLang(activeLang);
    const existingPatchMod = deps.getMods().find(
      (m) => m.filename.toLowerCase() === patchName.toLowerCase() && !m.shadowed,
    );
    const patchExistsDisabled = Boolean(existingPatchMod && !existingPatchMod.active);
    const langBadge = activeLang.toUpperCase();
    const baseSyncLabel = repairableUnits > 0
      ? (missingUnits > 0 ? t('extensions.syncUpdateAndRepair') : t('extensions.syncRepairOnly'))
      : (!translatePreview || coveredUnits === 0
        ? t('health.translateSync')
        : (missingUnits === 0 ? t('health.translateSyncRefresh') : t('health.translateSyncIncremental')));
    const syncBtn = healthButton(`${baseSyncLabel} (${langBadge})`, () => { void runTranslateSync(provider); });
    syncBtn.title = coveredUnits > 0
      ? t('health.translateSyncIncrementalHint', { patch: patchName })
      : t('health.translateSyncCreateHint', { patch: patchName });
    syncBtn.disabled = translateBusy || Boolean(translatePreview && translatePreview.runningGame);
    actions.appendChild(syncBtn);

    footer.appendChild(actions);
    card.appendChild(footer);
    section.appendChild(card);

    if (patchExistsDisabled && existingPatchMod) {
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
        () => {
          void (async () => {
            enableBtn.disabled = true;
            try {
              await autoEnqueueTranslationPatch(existingPatchMod.filename);
              await refreshTranslatePreviewAfterJob();
              deps.setStatus(
                t('extensions.patchEnabled', { name: existingPatchMod.filename }),
                'success',
              );
              renderTranslatePanels();
            } finally {
              enableBtn.disabled = false;
            }
          })();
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
        const reviewRoute = String(translateJob.phaseData?.reviewUrl || '#/?game=kenshi');
        const reviewBtn = healthButton(t('extensions.qaReviewBtn', { count: doubtCount }), () => {
          void Promise.resolve(a.openTranslateProviderUi(provider.id, reviewRoute)).catch(() => {});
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
        if ((translateJob.concurrencyLimit ?? 0) > 1) {
          headParts.push(t('health.translateConcurrency', {
            cur: translateJob.concurrency || 1,
            max: translateJob.concurrencyLimit ?? 1,
          }));
        } else if ((translateJob.concurrency ?? 0) > 1) {
          headParts.push(t('health.translateConcurrency', {
            cur: translateJob.concurrency ?? 1,
            max: translateJob.concurrency ?? 1,
          }));
        }
      }
      if ((translateJob.speed ?? 0) > 0) headParts.push(t('health.translateSpeed', { speed: translateJob.speed ?? 0 }));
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

      const metaLines: string[] = [];
      if (Array.isArray(translateJob.activeMods) && translateJob.activeMods.length > 0) {
        metaLines.push(t('health.translateActiveMods', { mods: translateJob.activeMods.join(', ') }));
      }
      if (translateJob.stats) {
        const { reused = 0, mtNew = 0 } = translateJob.stats;
        const parts: string[] = [];
        if (reused > 0 || mtNew > 0) {
          parts.push(t('health.translateStatsReusedMt', { reused, mt: mtNew }));
        }
        if ((translateJob.dedupSaved ?? 0) > 0) {
          parts.push(t('health.translateStatsDedup', { saved: translateJob.dedupSaved ?? 0 }));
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
        const currentJobId = translateJob.jobId;
        const isCancelling = translateJob.state === 'cancelling';
        const cancelBtn = healthButton(
          isCancelling ? t('health.translateCancelling') : t('health.translateCancel'),
          () => {
            if (translateJob) {
              translateJob = { ...translateJob, state: 'cancelling', message: t('health.translateCancelling') };
            }
            renderTranslatePanels();
            void Promise.resolve(a.ecoTranslateCancel(provider.id, currentJobId)).catch(() => {});
          },
        );
        cancelBtn.disabled = isCancelling;
        progRow.appendChild(cancelBtn);
      }
      section.appendChild(progRow);
    }

    container.appendChild(section);
  }

  function appendTranslateHealthShortcut(): void {
    const a = api();
    const healthBody = deps.getHealthBody();
    if (!a?.discoverTranslateProviders || !healthBody) return;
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
        deps.closeHealthModal();
        openExtensionsModal();
      },
    }));
    healthBody.appendChild(section);
  }

  function activeModFilesForFixer() {
    const ordered = deps.computeLoadOrder();
    const byLower = new Map<string, ModItem>();
    for (const m of deps.getMods()) {
      if (!m.shadowed && m.filePath) {
        byLower.set(m.filename.toLowerCase(), m);
      }
    }
    const out: Array<{ filename: string; filePath: string }> = [];
    for (const filename of ordered) {
      const m = byLower.get(filename.toLowerCase());
      if (m && m.filePath) {
        out.push({ filename: m.filename, filePath: m.filePath });
      }
    }
    return out;
  }

  function rerenderOpenModals(): void {
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      deps.renderHealthModal();
    }
    const extensionsModal = deps.getExtensionsModal();
    if (extensionsModal && !extensionsModal.classList.contains('hidden')) {
      renderExtensionsModal();
    }
  }

  async function runAutofixScan({ silent = false }: { silent?: boolean } = {}): Promise<AutofixReport | null> {
    const a = api();
    const config = deps.getConfig();
    if (!a?.scanDanglingReferences || !config?.gamePath || scanningAutofix) return null;
    scanningAutofix = true;
    rerenderOpenModals();
    try {
      autofixReport = (await a.scanDanglingReferences(
        config.gamePath,
        activeModFilesForFixer(),
      )) as AutofixReport | null;
      deps.updateHealthBadge();
      if (!silent && autofixReport) {
        if (!autofixReport.ok) {
          deps.setStatus(t('autofix.scanFailed', { error: autofixReport.error || 'Unknown error' }), 'error');
        } else if (autofixReport.totalDanglingRefs > 0) {
          deps.setStatus(
            t('autofix.statusFound', {
              refs: autofixReport.totalDanglingRefs,
              mods: (autofixReport.affectedMods || []).length,
              ms: autofixReport.elapsedMs ?? 0,
            }),
            'error',
          );
        } else {
          deps.setStatus(
            t('autofix.statusClean', {
              mods: autofixReport.scannedModFiles ?? 0,
              ms: autofixReport.elapsedMs ?? 0,
            }),
            'success',
          );
        }
      }
      return autofixReport;
    } catch (err: unknown) {
      if (!silent) {
        deps.setStatus(t('autofix.scanFailed', { error: (err as { message?: string })?.message || String(err) }), 'error');
      }
      return null;
    } finally {
      scanningAutofix = false;
      rerenderOpenModals();
    }
  }

  async function runAutofixGenerate(): Promise<void> {
    const a = api();
    const config = deps.getConfig();
    if (!a?.generateAutofixPatch || !config?.gamePath || generatingAutofix) return;
    generatingAutofix = true;
    rerenderOpenModals();
    deps.setStatus(t('autofix.generating'), 'info');
    try {
      const res = (await a.generateAutofixPatch(
        config.gamePath,
        activeModFilesForFixer(),
      )) as {
        ok?: boolean;
        modFilename?: string;
        fixedRefs?: number;
        fixedRecords?: number;
        elapsedMs?: number;
        error?: string;
      } | undefined;
      if (res && res.ok) {
        await deps.loadMods();
        await placeFixerPatchAtAnchor(res.modFilename || 'BEEP_AutoFix_Patch.mod');
        await runAutofixScan({ silent: true });
        deps.setStatus(
          t('autofix.generateSuccess', {
            name: res.modFilename || 'BEEP_AutoFix_Patch.mod',
            refs: res.fixedRefs ?? 0,
            records: res.fixedRecords ?? 0,
            ms: res.elapsedMs ?? 0,
          }),
          'success',
        );
      } else {
        deps.setStatus(t('autofix.generateFailed', { error: res?.error || 'Unknown error' }), 'error');
      }
    } catch (err: unknown) {
      deps.setStatus(t('autofix.generateFailed', { error: (err as { message?: string })?.message || String(err) }), 'error');
    } finally {
      generatingAutofix = false;
      deps.updateHealthBadge();
      rerenderOpenModals();
    }
  }

  function appendAutofixSection(container: HTMLElement): void {
    if (!api()?.scanDanglingReferences) return;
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
        onAction: () => { void runAutofixScan(); },
      }));
      container.appendChild(section);
      return;
    }

    if (!autofixReport.ok) {
      section.appendChild(healthRow({
        label: t('autofix.scanFailed', { error: autofixReport.error || '' }),
        detail: t('autofix.hint'),
        actionLabel: t('autofix.rescanBtn'),
        onAction: () => { void runAutofixScan(); },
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
      const actions = row.querySelector('.health-inline-actions')!;
      if (autofixReport.autofixPatchActive) {
        const regenBtn = healthButton(
          generatingAutofix ? t('autofix.generatingShort') : t('autofix.regenerateBtn'),
          () => { void runAutofixGenerate(); },
        );
        regenBtn.disabled = generatingAutofix;
        actions.appendChild(regenBtn);
      }
      actions.appendChild(healthButton(t('autofix.rescanBtn'), () => { void runAutofixScan(); }));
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
    const summaryActions = summaryRow.querySelector('.health-inline-actions')!;
    const fixBtn = healthButton(
      generatingAutofix ? t('autofix.generatingShort') : t('autofix.generateBtn'),
      () => { void runAutofixGenerate(); },
    );
    fixBtn.classList.add('btn-primary');
    fixBtn.disabled = generatingAutofix;
    summaryActions.appendChild(fixBtn);
    summaryActions.appendChild(healthButton(t('autofix.rescanBtn'), () => { void runAutofixScan(); }));
    section.appendChild(summaryRow);

    const samplesByMod = new Map<string, AutofixSample>();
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
        onLocate: () => deps.locateFromHealth(item.modName),
      });
      section.appendChild(row);
    }

    container.appendChild(section);
  }

  async function runCrashDiagnosis({ silent = false }: { silent?: boolean } = {}): Promise<void> {
    const a = api();
    const config = deps.getConfig();
    if (!a?.diagnoseCrashes || !config?.gamePath || scanningCrashes) return;
    scanningCrashes = true;
    deps.renderHealthModal();
    try {
      const modInputs = deps.getMods().map((m) => ({
        filename: m.filename,
        displayName: m.displayName || '',
        filePath: m.filePath || '',
        url: m.url || '',
      }));
      crashReport = (await a.diagnoseCrashes(config.gamePath, modInputs)) as CrashReport | null;
      if (!silent && crashReport) {
        const fatalCount = (crashReport.findings || []).filter((f) => f.severity === 'fatal').length;
        deps.setStatus(
          fatalCount > 0
            ? t('crashDoctor.statusFatal', { count: fatalCount })
            : t('crashDoctor.statusDone'),
          fatalCount > 0 ? 'error' : 'success',
        );
      }
    } catch (err: unknown) {
      if (!silent) {
        deps.setStatus(`${t('crashDoctor.scanFailed')}: ${(err as { message?: string })?.message || err}`, 'error');
      }
    } finally {
      scanningCrashes = false;
      const healthModal = deps.getHealthModal();
      if (healthModal && !healthModal.classList.contains('hidden')) {
        deps.renderHealthModal();
      }
    }
  }

  async function disableModFromCrashDoctor(filename: string): Promise<void> {
    if (!filename) return;
    const target = deps.getMods().find((m) => m.filename.toLowerCase() === filename.toLowerCase() && !m.shadowed);
    if (!target) return;
    deps.setModActive(target.filename, false);
    await deps.persistConfig();
    const ordered = deps.computeLoadOrder();
    const saveResult = (await api()!.saveLoadOrder({
      gamePath: deps.getConfig().gamePath,
      activeModFilenames: ordered,
    })) as { success?: boolean; error?: string; backupError?: string };
    if (saveResult.success) {
      deps.setLastSavedLoadOrder([...ordered]);
      deps.updateSaveStateUI();
    }
    deps.renderColumns();
    deps.updateHealthBadge();
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      deps.renderHealthModal();
    }
    if (!saveResult.success) {
      deps.setStatus(t('status.saveError', { error: saveResult.error || '' }), 'error');
    } else if (saveResult.backupError) {
      deps.showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
      deps.setStatus(t('crashDoctor.disabledMod', { name: target.displayName || target.filename }), 'success');
    } else {
      deps.setStatus(t('crashDoctor.disabledMod', { name: target.displayName || target.filename }), 'success');
    }
  }

  function crashReportSignature(report: CrashReport | null): string {
    if (!report || !report.hasCrashData) return '';
    if (report.dumpFile) return `${report.dumpFile}|${report.dumpModifiedMs || 0}`;
    const keys = (report.findings || [])
      .filter((f) => f.severity !== 'info')
      .map((f) => `${f.category}:${f.title}`)
      .sort()
      .join('|');
    return keys ? `logs|${keys}` : '';
  }

  function isCrashReportDismissed(report: CrashReport | null): boolean {
    const sig = crashReportSignature(report);
    return Boolean(sig && deps.getConfig()?.dismissedCrashSignature === sig);
  }

  function getActiveCrashFindings(report: CrashReport | null): CrashFinding[] {
    if (!report || !report.hasCrashData || isCrashReportDismissed(report)) return [];
    const mods = deps.getMods();
    return (report.findings || []).filter((f) => {
      if (f.severity === 'info') return false;
      if (!f.matchedModFilename) return true;
      const m = mods.find((x) => x.filename.toLowerCase() === f.matchedModFilename!.toLowerCase() && !x.shadowed);
      return !m || Boolean(m.active);
    });
  }

  function toggleDismissCrashReport(): void {
    const sig = crashReportSignature(crashReport);
    if (!sig) return;
    const config = deps.getConfig();
    if (config.dismissedCrashSignature === sig) {
      delete config.dismissedCrashSignature;
    } else {
      config.dismissedCrashSignature = sig;
    }
    void deps.persistConfig();
    deps.updateHealthBadge();
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      deps.renderHealthModal();
    }
  }

  function crashDoctorFixAdvice(category: string): string {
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

  function resolveCrashReplyLanguage(): string {
    const configLang = String(deps.getConfig()?.language || '').trim();
    const uiLocale = (configLang && configLang.toLowerCase() !== 'auto')
      ? configLang
      : (getCurrentLocale() || (typeof navigator !== 'undefined' ? navigator.language : '') || 'en');
    const sysLang = typeof navigator !== 'undefined' ? String(navigator.language || '').trim() : '';
    let tag = uiLocale.replace('_', '-');
    if (tag.toLowerCase() === 'zh' && /^zh[-_](tw|hk|mo|hant)/i.test(sysLang)) {
      tag = 'zh-TW';
    } else if (tag.toLowerCase() === 'zh') {
      tag = 'zh-CN';
    }
    const lower = tag.toLowerCase();
    const names: Record<string, string> = {
      'en': 'English',
      'zh-cn': 'Simplified Chinese',
      'zh-tw': 'Traditional Chinese',
      'zh': 'Chinese',
      'de': 'German',
      'es': 'Spanish',
      'fr': 'French',
      'ja': 'Japanese',
      'ko': 'Korean',
      'pl': 'Polish',
      'pt': 'Portuguese',
      'pt-br': 'Brazilian Portuguese',
      'ru': 'Russian',
      'tr': 'Turkish',
    };
    const base = lower.split('-')[0];
    const name = names[lower] || names[base];
    return name ? `${name} (${tag})` : tag;
  }

  function buildCrashAiPrompt(): string {
    const report = crashReport;
    const replyLang = resolveCrashReplyLanguage();
    const lines: string[] = [];

    lines.push('# Kenshi Crash Diagnosis Package (Exported by BEEP Kenshi Mod Manager Plus)');
    lines.push('');
    lines.push('Act as an expert Kenshi modding & crash troubleshooter. Analyze the sanitized crash dump metadata, diagnostic findings, active load order, and log tails below:');
    lines.push('1. Separate genuine fatal root causes from routine non-fatal engine noise (e.g. missing distant meshes in `kenshi_info.log`).');
    lines.push('2. Rank the top 1-3 most likely root causes with concrete evidence (DLL, stack frames, exception code, OGRE error, or mod interaction).');
    lines.push('3. Provide a **concrete, step-by-step fix checklist** (exact mod to disable or replace, load-order adjustment, RE_Kenshi plugin DLL or shader cache action). Avoid generic filler like "reinstall the game".');
    lines.push(`4. Write your response in ${replyLang}.`);

    lines.push('');
    lines.push('## 1. Crash Summary');
    if (report?.dumpFile) lines.push(`- Dump: \`${report.dumpFile}\``);
    if (report?.dumpModifiedMs) {
      lines.push(`- Time: ${new Date(report.dumpModifiedMs).toISOString()}`);
    }
    if (report?.exceptionCode) lines.push(`- Exception Code: \`${report.exceptionCode}\``);
    if (report?.exceptionModule) lines.push(`- Exception Module: \`${sanitizeCrashPath(report.exceptionModule)}\``);
    if (report?.ogreException) {
      lines.push(`- OGRE Exception: \`${sanitizeCrashPath(report.ogreException)}\``);
    }

    const findings = report?.findings || [];
    lines.push('');
    lines.push(`## 2. Diagnostic Findings (${findings.length})`);
    if (findings.length === 0) {
      lines.push('- (No automated finding matched; focus on log tails and active load order below.)');
    } else {
      for (const f of findings) {
        const sev = (f.severity || 'info').toUpperCase();
        lines.push(`- **[${sev}]** (${f.category}) ${sanitizeCrashPath(f.title)}`);
        if (f.matchedModFilename) {
          lines.push(`  - Matched Mod: \`${f.matchedModFilename}\`${f.matchedModName ? ` (${f.matchedModName})` : ''}`);
        }
        if (f.dllName) {
          lines.push(`  - DLL: \`${f.dllName}\`${f.dllPath ? ` — \`${sanitizeCrashPath(f.dllPath)}\`` : ''}`);
        }
        if (f.sourceLog) lines.push(`  - Source: \`${f.sourceLog}\``);
        if (f.detail) lines.push(`  - Detail: ${sanitizeCrashPath(f.detail)}`);
        if (Array.isArray(f.stackFrames) && f.stackFrames.length > 0) {
          lines.push(`  - Stack Frames: ${f.stackFrames.slice(0, 8).map((s) => `\`${sanitizeCrashPath(s)}\``).join(' -> ')}`);
        }
      }
    }

    const activeOrder = deps.computeLoadOrder();
    const modsByFn = new Map<string, ModItem>();
    for (const m of deps.getMods()) {
      if (!modsByFn.has(m.filename) || !m.shadowed) modsByFn.set(m.filename, m);
    }
    const catNameById = new Map<string, string>();
    for (const c of deps.getCategories()) catNameById.set(c.id, c.name);

    lines.push('');
    lines.push(`## 3. Active Load Order (${activeOrder.length} mods)`);
    if (autofixReport && (autofixReport.totalDanglingRefs ?? 0) > 0) {
      lines.push(`- Dangling References (AutoFix): ${autofixReport.totalDanglingRefs}`);
    }
    const conflictData = deps.getConflictData() as { totalConflicts?: number } | null;
    if (conflictData && (conflictData.totalConflicts ?? 0) > 0) {
      lines.push(`- Detected Mod File Conflicts: ${conflictData.totalConflicts}`);
    }
    if (activeOrder.length > 0) {
      lines.push('```text');
      activeOrder.forEach((fn, idx) => {
        const m = modsByFn.get(fn);
        const cat = m?.category ? (catNameById.get(m.category) || m.category) : 'uncategorized';
        const wid = m?.workshopId ? ` [WS:${m.workshopId}]` : (m?.source === 'local' ? ' [Local]' : '');
        lines.push(`${idx + 1}. ${fn} (${cat})${wid}`);
      });
      lines.push('```');
    }

    const kenshiTail = report?.kenshiLogTail || [];
    if (kenshiTail.length > 0) {
      lines.push('');
      lines.push('## 4. kenshi.log Tail');
      lines.push('```text');
      for (const l of kenshiTail.slice(-25)) lines.push(sanitizeCrashPath(l));
      lines.push('```');
    }

    const reTail = report?.reKenshiLogTail || [];
    if (reTail.length > 0) {
      lines.push('');
      lines.push('## 5. RE_Kenshi_log.txt Tail');
      lines.push('```text');
      for (const l of reTail.slice(-25)) lines.push(sanitizeCrashPath(l));
      lines.push('```');
    }

    return lines.join('\n');
  }

  function openCrashAiExportModal(): void {
    const existing = document.getElementById('crash-ai-export-modal');
    if (existing) existing.remove();

    const promptText = buildCrashAiPrompt();
    const chars = promptText.length;
    const estTokens = Math.max(1, Math.round(chars / 3.5));

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay dynamic-modal-overlay';
    overlay.id = 'crash-ai-export-modal';

    const box = document.createElement('div');
    box.className = 'modal-box crash-ai-modal-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');

    const title = document.createElement('div');
    title.className = 'modal-title';
    title.textContent = t('crashDoctor.exportAiTitle');

    const hint = document.createElement('div');
    hint.className = 'crash-ai-modal-hint';
    hint.textContent = t('crashDoctor.exportAiHint');

    const stats = document.createElement('div');
    stats.className = 'crash-ai-modal-stats';
    stats.textContent = t('crashDoctor.promptStats', { chars, tokens: estTokens });

    const textarea = document.createElement('textarea');
    textarea.className = 'crash-ai-modal-textarea';
    textarea.readOnly = true;
    textarea.value = promptText;

    const buttons = document.createElement('div');
    buttons.className = 'modal-buttons';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn';
    saveBtn.textContent = t('crashDoctor.saveReport');
    saveBtn.addEventListener('click', async () => {
      const a = api();
      if (!a?.saveFileDialog || !a?.writeFile) return;
      const targetPath = await a.saveFileDialog('kenshi-crash-diagnosis.md');
      if (!targetPath) return;
      await a.writeFile(targetPath, promptText);
      deps.showToast(t('crashDoctor.savedReport'), 'success');
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-primary';
    copyBtn.dataset.crashCopyBtn = 'true';
    copyBtn.textContent = t('crashDoctor.copyPrompt');
    copyBtn.addEventListener('click', async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(promptText);
        } else {
          textarea.select();
          document.execCommand('copy');
        }
      } catch {
        textarea.select();
        try { document.execCommand('copy'); } catch { /* ignore */ }
      }
      copyBtn.textContent = t('crashDoctor.copiedPrompt');
      deps.showToast(t('crashDoctor.copiedPrompt'), 'success');
      setTimeout(() => {
        if (document.contains(copyBtn)) copyBtn.textContent = t('crashDoctor.copyPrompt');
      }, 2400);
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = t('health.close');

    function close(): void {
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);

    buttons.append(closeBtn, saveBtn, copyBtn);
    box.append(title, hint, stats, textarea, buttons);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    copyBtn.focus();
  }

  function appendCrashDoctorSection(container: HTMLElement): void {
    const a = api();
    if (!a?.diagnoseCrashes) return;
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
        onAction: () => { void runCrashDiagnosis(); },
      }));
      container.appendChild(section);
      return;
    }

    const metaParts: string[] = [];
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
        const exportAiBtn = healthButton(t('crashDoctor.exportAiBtn'), () => openCrashAiExportModal());
        exportAiBtn.classList.add('btn-primary');
        exportAiBtn.dataset.crashExportAiBtn = 'true';
        metaActions.appendChild(exportAiBtn);
        if (crashSig) {
          const dismissBtn = healthButton(
            crashDismissed ? t('crashDoctor.restoreHistory') : t('crashDoctor.dismissHistory'),
            () => toggleDismissCrashReport(),
          );
          dismissBtn.dataset.crashDismissBtn = 'true';
          metaActions.appendChild(dismissBtn);
        }
        metaActions.appendChild(healthButton(t('crashDoctor.rescan'), () => { void runCrashDiagnosis(); }));
      }
      section.appendChild(metaRow);
    }

    const mods = deps.getMods();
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
          ? () => deps.locateFromHealth(finding.matchedModFilename!)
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
            (m) => m.filename.toLowerCase() === finding.matchedModFilename!.toLowerCase() && !m.shadowed,
          );
          if (matchedMod) {
            if (matchedMod.active) {
              const disableBtn = healthButton(t('crashDoctor.disableMod'), () => {
                disableBtn.disabled = true;
                void disableModFromCrashDoctor(matchedMod.filename);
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
          && a.generateAutofixPatch
          && (autofixReport?.totalDanglingRefs ?? 0) > 0
        ) {
          const autoFixBtn = healthButton(
            generatingAutofix ? t('autofix.generatingShort') : t('autofix.generateBtn'),
            () => { void runAutofixGenerate(); },
          );
          autoFixBtn.disabled = generatingAutofix;
          actions.appendChild(autoFixBtn);
        }
      }

      section.appendChild(row);
    }

    container.appendChild(section);
  }

  async function refreshExternalTools(): Promise<ExternalToolsInfo | null> {
    const a = api();
    const config = deps.getConfig();
    if (!a?.detectExternalTools || !config?.gamePath) return null;
    try {
      externalTools = (await a.detectExternalTools(
        config.gamePath,
        config.steamModsPath || null,
        config.kenshiPatcherPath || null,
      )) as ExternalToolsInfo | null;
    } catch {
      externalTools = null;
    }
    rerenderOpenModals();
    return externalTools;
  }

  async function placeFixerPatchAtAnchor(fixerFilename: string): Promise<void> {
    const lower = fixerFilename.toLowerCase();
    const mods = deps.getMods();
    const fixerMod = mods.find((m) => m.filename.toLowerCase() === lower && !m.shadowed);
    if (!fixerMod) return;
    const UNCATEGORIZED = deps.getUncategorizedId();
    deps.setModActive(fixerMod.filename, true);
    const sortedCats = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const lastCat = sortedCats[sortedCats.length - 1];
    const hasActiveUncat = mods.some(
      (m) => deps.isActiveSlot(m) && (!m.category || m.category === UNCATEGORIZED) && m.filename.toLowerCase() !== lower,
    );
    const targetCatId = (!hasActiveUncat && lastCat) ? lastCat.id : UNCATEGORIZED;
    for (const m of mods) {
      if (m.filename.toLowerCase() === lower) m.category = targetCatId;
    }
    const modCategories = deps.getModCategories();
    if (targetCatId === UNCATEGORIZED) delete modCategories[fixerMod.filename];
    else modCategories[fixerMod.filename] = targetCatId;
    const modOrders = deps.getModOrders();
    for (const key of Object.keys(modOrders)) {
      modOrders[key] = (modOrders[key] || []).filter((f) => f.toLowerCase() !== lower);
    }
    const list = modOrders[targetCatId] || [];
    const firstUnilangIdx = list.findIndex((f) => /^unilang_[a-z]+_patch\.mod$/i.test(f));
    if (firstUnilangIdx >= 0) list.splice(firstUnilangIdx, 0, fixerMod.filename);
    else list.push(fixerMod.filename);
    modOrders[targetCatId] = list;
    await deps.persistConfig();

    const ordered = deps.computeLoadOrder().filter((f) => f.toLowerCase() !== lower);
    const unilangIdx = ordered.findIndex((f) => /^unilang_[a-z]+_patch\.mod$/i.test(f));
    if (unilangIdx >= 0) ordered.splice(unilangIdx, 0, fixerMod.filename);
    else ordered.push(fixerMod.filename);
    const saveResult = (await api()!.saveLoadOrder({
      gamePath: deps.getConfig().gamePath,
      activeModFilenames: ordered,
    })) as { success?: boolean; error?: string; backupError?: string };
    await deps.loadMods();
    deps.renderColumns();
    deps.updateHealthBadge();
    const healthModal = deps.getHealthModal();
    if (healthModal && !healthModal.classList.contains('hidden')) {
      deps.renderHealthModal();
    }
    if (!saveResult.success) {
      deps.setStatus(t('status.saveError', { error: saveResult.error || '' }), 'error');
    } else if (saveResult.backupError) {
      deps.showToast(t('status.backupFailed', { error: saveResult.backupError }), 'error');
      deps.setStatus(t('patcher.healthFixerFixed', { name: fixerMod.filename }), 'success');
    } else {
      deps.setStatus(t('patcher.healthFixerFixed', { name: fixerMod.filename }), 'success');
    }
  }

  async function installDotnet9Runtime(): Promise<void> {
    const a = api();
    if (!a?.installDotnet9Desktop || installingDotnet9) return;
    installingDotnet9 = true;
    dotnetInstallProgress = { elapsedSec: 0, message: '' };
    rerenderOpenModals();
    deps.setStatus(t('patcher.installingDotnet'), 'info');
    const unlisten = typeof a.onDotnetInstallProgress === 'function'
      ? (a.onDotnetInstallProgress((raw: unknown) => {
        const payload = raw as { elapsedSec?: number; message?: string } | null;
        if (!payload) return;
        dotnetInstallProgress = {
          elapsedSec: payload.elapsedSec ?? dotnetInstallProgress?.elapsedSec ?? 0,
          message: payload.message || dotnetInstallProgress?.message || '',
        };
        rerenderOpenModals();
      }) as () => void)
      : () => {};
    try {
      const res = (await a.installDotnet9Desktop()) as { installed?: boolean; fallbackUrl?: string } | undefined;
      await refreshExternalTools();
      if (res?.installed || externalTools?.dotnet9DesktopInstalled) {
        deps.setStatus(t('patcher.dotnetInstalled'), 'success');
      } else {
        deps.setStatus(t('patcher.dotnetInstallFailed'), 'error');
        if (res?.fallbackUrl) {
          void Promise.resolve(a.openExternal(res.fallbackUrl)).catch(() => {});
        }
      }
    } catch (err: unknown) {
      deps.setStatus(`${t('patcher.dotnetInstallFailed')}: ${(err as { message?: string })?.message || err}`, 'error');
    } finally {
      unlisten();
      installingDotnet9 = false;
      dotnetInstallProgress = null;
      rerenderOpenModals();
    }
  }

  async function launchKenshiFixerTool(): Promise<void> {
    const a = api();
    const exePath = externalTools?.kenshiFixerPath;
    if (!exePath || !a?.launchKenshiFixer) return;
    const config = deps.getConfig();
    try {
      await a.launchKenshiFixer(exePath, config?.gamePath || null, config?.steamModsPath || null);
      deps.setStatus(t('patcher.fixerLaunched'), 'success');
    } catch (err: unknown) {
      const msg = String((err as { message?: string })?.message || err);
      if (msg.includes('DOTNET9_MISSING')) {
        deps.setStatus(t('patcher.dotnetMissingDetail'), 'error');
      } else {
        deps.setStatus(`${t('patcher.runFailed')}: ${msg}`, 'error');
      }
    }
  }

  async function invokeKenshiPatcher(action: string, modFilenames: string[] = []): Promise<void> {
    const a = api();
    const exePath = externalTools?.kenshiPatcherPath;
    if (!exePath || !a?.runKenshiPatcher || runningPatcher) return;
    runningPatcher = true;
    patcherLastOutput = null;
    renderExtensionsModal();
    const config = deps.getConfig();
    try {
      const res = (await a.runKenshiPatcher(
        exePath,
        action,
        modFilenames,
        config?.gamePath || null,
        config?.steamModsPath || null,
      )) as { ok?: boolean; stdout?: string; stderr?: string; exitCode?: number };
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
      deps.setStatus(summary, res.ok ? 'success' : 'error');
      if (res.ok) {
        await deps.loadMods();
      }
    } catch (err: unknown) {
      const msg = String((err as { message?: string })?.message || err);
      if (msg.includes('DOTNET9_MISSING')) {
        patcherLastOutput = { ok: false, summary: t('patcher.dotnetMissingDetail'), raw: msg };
        deps.setStatus(t('patcher.dotnetMissingDetail'), 'error');
      } else {
        patcherLastOutput = { ok: false, summary: t('patcher.runFailed'), raw: msg };
        deps.setStatus(`${t('patcher.runFailed')}: ${msg}`, 'error');
      }
    } finally {
      runningPatcher = false;
      deps.updateHealthBadge();
      rerenderOpenModals();
    }
  }

  function appendPatcherInteropSection(container: HTMLElement): void {
    const a = api();
    if (!a?.detectExternalTools) return;
    const section = document.createElement('div');
    section.className = 'health-section';

    const mods = deps.getMods();
    const config = deps.getConfig();
    const patchMods = mods.filter((m) => m.hasPatchRule && !m.shadowed);
    const activePatchMods = patchMods.filter((m) => m.active);
    const fixerMod = mods.find(
      (m) => m.filename.toLowerCase() === 'kenshifixer_generated.mod' && !m.shadowed,
    );

    const heading = document.createElement('div');
    heading.className = 'health-section-title';
    heading.textContent = t('patcher.sectionTitle');
    section.appendChild(heading);

    const makeSubscribeButton = (workshopId: string, toolKey: 'kenshiPatcherPath' | 'kenshiFixerPath') => {
      if (typeof a.subscribeWorkshopItems !== 'function' || !config?.gamePath) {
        return null;
      }
      const subBtn = healthButton(t('collection.subscribeOne'), () => {
        void (async () => {
          subBtn.disabled = true;
          subBtn.textContent = t('collection.subscribing');
          try {
            const res = (await a.subscribeWorkshopItems(config.gamePath, [String(workshopId)])) as {
              ok?: boolean;
              elapsedMs?: number;
            } | undefined;
            if (res && res.ok) {
              subBtn.textContent = t('patcher.waitingSteamDownload');
              deps.setStatus(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), 'success');
              let attempts = 0;
              const poll = async () => {
                attempts += 1;
                const tools = await refreshExternalTools();
                if (tools?.[toolKey]) {
                  deps.setStatus(`${t('patcher.detected')}: ${tools[toolKey]}`, 'success');
                  return;
                }
                if (attempts < 15) {
                  setTimeout(() => { void poll(); }, 2000);
                }
              };
              setTimeout(() => { void poll(); }, 2000);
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
      const dotnetActions = dotnetRow.querySelector('.health-inline-actions')!;
      const installBtn = healthButton(
        installingDotnet9 ? `${t('patcher.installingDotnet')}${elapsedSuffix}` : t('patcher.installDotnet'),
        () => { void installDotnet9Runtime(); },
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
    const patcherActions = patcherRow.querySelector('.health-inline-actions')!;
    if (patcherPath) {
      const runBtn = healthButton(
        runningPatcher ? t('patcher.running') : t('patcher.updateAll'),
        () => { void invokeKenshiPatcher('updateall', []); },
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
        () => { void Promise.resolve(a.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3585091348')).catch(() => {}); },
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
    const fixerActions = fixerRow.querySelector('.health-inline-actions')!;
    if (fixerPath) {
      const launchBtn = healthButton(t('patcher.launchFixer'), () => { void launchKenshiFixerTool(); });
      launchBtn.disabled = !dotnetReady;
      launchBtn.title = fixerPath;
      fixerActions.appendChild(launchBtn);
    }
    if (fixerMod) {
      fixerActions.appendChild(healthButton(t('deps.locate'), () => {
        closeExtensionsModal();
        deps.locateFromHealth(fixerMod.filename);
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
        () => { void Promise.resolve(a.openExternal('https://steamcommunity.com/sharedfiles/filedetails/?id=3618459884')).catch(() => {}); },
      ));
    }
    section.appendChild(fixerRow);

    container.appendChild(section);
  }

  function renderExtensionsModal(): void {
    const extensionsBody = deps.getExtensionsBody();
    if (!extensionsBody) return;
    extensionsBody.innerHTML = '';
    appendTranslateSection(extensionsBody);
    appendPatcherInteropSection(extensionsBody);
  }

  function openExtensionsModal(): void {
    renderExtensionsModal();
    void refreshTranslateProviders();
    refreshExternalTools().catch(() => {});
    deps.getExtensionsModal()?.classList.remove('hidden');
    document.getElementById('extensions-close-btn')?.focus();
  }

  function closeExtensionsModal(): void {
    deps.getExtensionsModal()?.classList.add('hidden');
  }

  // Bind Extensions Modal DOM listeners
  deps.getExtensionsBtn()?.addEventListener('click', openExtensionsModal);
  document.getElementById('extensions-close-btn')?.addEventListener('click', closeExtensionsModal);
  document.getElementById('extensions-refresh-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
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
      deps.setStatus(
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
  const extensionsModalEl = deps.getExtensionsModal();
  extensionsModalEl?.addEventListener('click', (e) => {
    if (e.target === extensionsModalEl) closeExtensionsModal();
  });

  return {
    getTranslateProviders: () => translateProviders,
    getTranslatePreview: () => translatePreview,
    getTranslateJob: () => translateJob,
    getTranslateBusy: () => translateBusy,
    getAutofixReport: () => autofixReport,
    setAutofixReport: (val) => { autofixReport = val; },
    getScanningAutofix: () => scanningAutofix,
    getCrashReport: () => crashReport,
    setCrashReport: (val) => { crashReport = val; },
    getScanningCrashes: () => scanningCrashes,
    getExternalTools: () => externalTools,
    getInstallingDotnet9: () => installingDotnet9,
    getRunningPatcher: () => runningPatcher,
    updateExtensionsButtonState,
    updateConflictsTabBadge,
    ensureTranslateListener,
    renderTranslatePanels,
    refreshTranslateProviders,
    currentTranslateTargetLang,
    setTranslateTargetLang,
    runTranslatePreview,
    runTranslateSync,
    appendTranslateSection,
    appendTranslateHealthShortcut,
    runAutofixScan,
    runAutofixGenerate,
    appendAutofixSection,
    runCrashDiagnosis,
    crashReportSignature,
    isCrashReportDismissed,
    getActiveCrashFindings,
    buildCrashAiPrompt,
    openCrashAiExportModal,
    appendCrashDoctorSection,
    refreshExternalTools,
    placeFixerPatchAtAnchor,
    installDotnet9Runtime,
    launchKenshiFixerTool,
    invokeKenshiPatcher,
    appendPatcherInteropSection,
    renderExtensionsModal,
    openExtensionsModal,
    closeExtensionsModal,
  };
}
