// AI Sort & Quick Sort UI feature module (v1.8 TS migration, Batch 3B-2).
// Handles Quick Sort modal, AI Export (Single / Compact TOON / Split Batches),
// and AI Response Import & Parsing.

import { t } from '../lib/i18n';
import * as selection from '../lib/selection';
import * as quickSort from '../lib/quick-sort';
import type { BeepBridgeApi, CategoryItem, ModItem, QuickSortResult, WorkshopDetail } from '../lib/types';
import type { ConflictDataPayload, ConflictEntry } from './zone-map';
import type { DefaultCategoryDef } from './workshop-import';

export type AiExportChoice = 'uncategorized' | 'uncategorized-compact' | 'compact' | 'all' | 'split';

export interface ParsedAiResponse {
  parsed: number;
  groups: Map<string, string[]>;
  unknownCategories: string[];
  missing: string[];
  /** Mod lines seen before any category header, never filed anywhere. */
  unassigned: string[];
}

export interface AppliedAiAssignments {
  matched: number;
  missing: string[];
  unknownCategories: string[];
  unassigned: string[];
}

export interface AiSortDeps {
  getMods: () => ModItem[];
  getCategories: () => Array<CategoryItem & { order?: number }>;
  getModCategories: () => Record<string, string>;
  getModOrders: () => Record<string, string[]>;
  getIgnoredMods: () => Set<string>;
  getDefaultCategories: () => DefaultCategoryDef[];
  getUncategorizedId: () => string;
  getConflictData: () => ConflictDataPayload | null;
  getConflictsStale: () => boolean;
  uniqueConflictList: () => ConflictEntry[];
  deadConflictMods: () => string[];
  activePrimaryMods: () => ModItem[];
  uniqueModCount: () => number;
  getModsForCategory: (catId: string) => ModItem[];
  categoryLabel: (cat: CategoryItem) => string;
  ensureDefaultCategories: () => void;
  generateId: () => string;
  moveMod: (mod: ModItem, targetCatId: string, insertBeforeFilename: string | null, silent?: boolean) => void;
  pushUndo: () => void;
  syncModCategories: () => void;
  persistConfig: () => Promise<void> | void;
  renderColumns: () => void;
  closeDropdowns: () => void;
  runConflictCheck: () => Promise<unknown>;
  setBusy: (message: string) => void;
  clearBusy: () => void;
  setStatus: (message: string, kind?: string) => void;
  showConfirmModal: (
    message: string,
    danger?: boolean,
    opts?: { confirmLabel?: string; cancelLabel?: string },
  ) => Promise<boolean>;
  getModCountEl: () => HTMLElement | null;
}

export interface AiSortController {
  openQuickSortModal: () => Promise<void>;
  closeQuickSortModal: () => void;
  closeActiveAiImport: () => void;
  parseAiResponse: (text: string) => ParsedAiResponse;
  applyAiAssignments: (parsed: ParsedAiResponse) => AppliedAiAssignments;
}

const SPLIT_MAX_BYTES = 50 * 1024;
const AI_MOD_LINE = /\.mod/i;
const AI_DEFAULT_CAT_PREFIX = '__default_cat__:';
const LOAD_ORDER_HINT_RE =
  /\b(?:load\s*order|load\s*(?:after|before|below|above)|put\s*(?:below|above|under|after|before)|at\s+the\s+(?:bottom|top)|incompatib\w*|compatib\w*|conflict\w*|patch(?:es)?|require[sd]?|depend(?:s|enc\w*)?|overhaul)\b|(?:加载顺序|排序|置于.*(?:下|上|后|前)|放在.*(?:下|上|后|前)|兼容|冲突|前置|依赖|补丁)/i;

function getApi(): BeepBridgeApi | undefined {
  return (window as unknown as { api?: BeepBridgeApi }).api;
}

export function getWorkshopId(
  mod: Pick<ModItem, 'filePath' | 'filename' | 'source'>,
): string | null {
  // Share Quick Sort's structural parse (workshop/content/<appid>/<id>):
  // taking the segment after the first 'content' returns 'steamapps' when
  // an ancestor folder is named content, misses uppercase WORKSHOP/CONTENT,
  // and invents an id for local mods under any content/<a>/<b> folder.
  // The numeric-parent fallback is Steam-only, so a local mod in a numeric
  // folder is not mistaken for a workshop item.
  const wid = quickSort.workshopIdFromPath(
    mod.filePath || '',
    mod.filename || '',
    mod.source === 'steam',
  );
  return wid || null;
}

/**
 * Winner label for one overlapping pair in the AI-export conflict summary.
 * Pure and exported for tests.
 *
 * A pair's shared records can all be won by a third mod loading after both;
 * then neither side has a win and the label must say so instead of naming
 * the alphabetically first file (the old `winsA >= winsB ? a : b` did that,
 * contradicting the dead_mods table in the same export). Equal wins above
 * zero get the same label: neither side is the pair's winner.
 */
export function conflictPairWinner(a: string, b: string, winsA: number, winsB: number): string {
  if (winsA > winsB) return a;
  if (winsB > winsA) return b;
  return 'third-party';
}

export function normalizeKey(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—:;,.]+$/, '')
    .trim();
}

function stripListMarker(line: string): string {
  return line
    .replace(/^[-*•+]\s+/, '')
    .replace(/^\d+[.)]\s*/, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/^[`"']+/, '')
    .replace(/^\*\*/, '')
    .replace(/[`"']+$/, '')
    .replace(/\*\*$/, '')
    .trim();
}

/**
 * Parse an AI sort reply ("[Category]" headers + "filename.mod" lines).
 * Pure and exported for tests; the feature closure supplies live state.
 *
 * Header forms accepted beyond the canonical "[Name]": markdown heading /
 * bullet / bold wrappers, a trailing colon (ASCII or fullwidth), and
 * fullwidth brackets 【Name】 — all common when a model drifts from the
 * requested format. A missed header is worse than a missed mod line: every
 * following mod would silently land in the previous category.
 *
 * Filename candidates are every prefix ending in ".mod", preferring one
 * that names an installed mod, so a filename that itself contains ".mod"
 * ("Patch for Foo.mod Bar.mod") is not truncated at the first occurrence.
 * When nothing matches, the first candidate is reported as missing, as
 * before.
 */
export function parseAiResponseText(
  text: string,
  categories: readonly CategoryItem[],
  defaultCategories: readonly DefaultCategoryDef[],
  mods: readonly ModItem[],
  uncategorizedId: string,
): ParsedAiResponse {
  const lookup = new Map<string, string>();
  for (const cat of categories) lookup.set(normalizeKey(cat.name), cat.id);
  for (const def of defaultCategories) {
    const key = normalizeKey(def.name);
    if (!lookup.has(key)) lookup.set(key, `${AI_DEFAULT_CAT_PREFIX}${def.name}`);
  }
  lookup.set('uncategorized', uncategorizedId);
  lookup.set('unsorted', uncategorizedId);

  const resolveCategoryId = (rawName: string): string | null => {
    const key = normalizeKey(rawName);
    if (!key) return null;
    if (lookup.has(key)) return lookup.get(key) ?? null;
    if (key.length < 2) return null;

    let bestId: string | null = null;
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
  };

  const modByName = new Map<string, ModItem>();
  for (const mod of mods) {
    modByName.set(mod.filename, mod);
    modByName.set(mod.filename.toLowerCase(), mod);
  }

  const groups = new Map<string, string[]>();
  const unknownCategories: string[] = [];
  const missing: string[] = [];
  // Mod lines before the first header have no category to land in. They
  // used to be dropped silently: a headerless reply parsed > 0, applied
  // zero assignments and still reported success. Collect them so the
  // caller can report them; a name that later appears under a header
  // (filed, missing or under an unknown category) is already accounted
  // for there and is filtered out at the end.
  const unassigned: string[] = [];
  const seenUnderHeader = new Set<string>();

  let currentCatId: string | null = null;
  let currentCatRaw: string | null = null;
  let parsed = 0;

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('```')) continue;

    // Greedy inner capture: a category name may itself contain a closing
    // bracket ('[UI] 界面', 'Foo]Bar' — rename accepts any text), so the
    // header ends at the LAST closing bracket on the line, matching
    // parseImportedModList. A [^\]】]+ capture misses such headers whole
    // and files every following mod under the previous category.
    const catMatch = line.match(
      /^(?:#{1,6}\s+)?(?:[-*•+]\s+)?(?:\*\*)?[\[【](.+)[\]】](?:\*\*)?\s*[:：]?\s*$/,
    );
    if (catMatch) {
      currentCatRaw = catMatch[1].trim();
      currentCatId = resolveCategoryId(currentCatRaw);
      if (!currentCatId && !unknownCategories.includes(currentCatRaw)) {
        unknownCategories.push(currentCatRaw);
      }
      continue;
    }

    if (!AI_MOD_LINE.test(line)) continue;

    // A filename may itself look like a list marker ('1.5x Overhaul.mod',
    // '- Foo.mod', '[x] Baz.mod' are all legal names): stripping first
    // mangles it into a different name that matches nothing and is
    // reported missing. Offer both the raw prefix and the marker-stripped
    // prefix per '.mod' occurrence and prefer whichever names an installed
    // mod (raw first — the line literally spells it); the missing report
    // still uses the stripped form so '1. Ghost.mod' reports 'Ghost.mod'.
    const candidates: string[] = [];
    const strippedCandidates: string[] = [];
    for (const m of line.matchAll(/\.mod/gi)) {
      const prefix = line.slice(0, (m.index ?? 0) + 4);
      candidates.push(prefix.trim(), stripListMarker(prefix).trim());
      strippedCandidates.push(stripListMarker(prefix).trim());
    }
    const candidate =
      candidates.find((c) => modByName.has(c) || modByName.has(c.toLowerCase())) ||
      strippedCandidates[0] ||
      '';
    if (!candidate) continue;

    parsed += 1;
    const mod = modByName.get(candidate) || modByName.get(candidate.toLowerCase());
    if (!currentCatRaw) {
      const label = mod ? mod.filename : candidate;
      if (!unassigned.includes(label)) unassigned.push(label);
      continue;
    }
    seenUnderHeader.add((mod ? mod.filename : candidate).toLowerCase());

    if (!mod) {
      if (!missing.includes(candidate)) missing.push(candidate);
      continue;
    }
    if (!currentCatId) continue;

    if (!groups.has(currentCatId)) groups.set(currentCatId, []);
    const list = groups.get(currentCatId)!;
    if (!list.includes(mod.filename)) list.push(mod.filename);
  }

  return {
    parsed,
    groups,
    unknownCategories,
    missing,
    unassigned: unassigned.filter((name) => !seenUnderHeader.has(name.toLowerCase())),
  };
}

function toonCell(val: unknown): string {
  return String(val ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

function buildToonTable(name: string, columns: string[], rows: unknown[][]): string {
  if (!rows || rows.length === 0) return '';
  let out = `${name}[${rows.length}\t]{${columns.join('\t')}}:\n`;
  for (const row of rows) {
    out += '  ' + row.map(toonCell).join('\t') + '\n';
  }
  return out;
}

function stripBbcodeLossless(raw: string | null | undefined): string {
  if (!raw) return '';
  let text = String(raw);
  text = text.replace(/\[img\][\s\S]*?\[\/img\]/gi, '');
  text = text.replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, '$1');
  text = text.replace(/\[\/?[a-z*][^\]]*\]/gi, '');
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function compactDescriptionWithHints(raw: string | null | undefined, maxLen = 240): string {
  const clean = stripBbcodeLossless(raw);
  if (!clean) return '';
  const flat = clean.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (flat.length <= maxLen) return flat;

  const lines = clean
    .split(/\n+/)
    .map((l) => l.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean);
  const hints: string[] = [];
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

function buildPromptHeader(catNames: string[], expectedCount: number, endMarker: string): string {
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

function buildModEntry(
  mod: ModItem,
  workshopDetails: Record<string, WorkshopDetail>,
  index: number | null = null,
  total: number | null = null,
): string {
  const numTag = index != null && total != null ? ` [${index}/${total}]` : '';
  let e = `=== MOD${numTag}: ${mod.displayName || mod.filename} ===\n`;
  e += `Filename: ${mod.filename}\n`;
  e += `Source: ${mod.source || 'local'}\n`;
  if (mod.author) e += `Author: ${mod.author}\n`;
  let rawDesc = mod.description || '';
  const wid = getWorkshopId(mod);
  if (wid && workshopDetails[wid]) rawDesc = workshopDetails[wid].description || rawDesc;
  const desc = stripBbcodeLossless(rawDesc);
  if (desc) e += `\nDescription:\n${desc}\n`;
  e += '\n---\n\n';
  return e;
}

function buildCompactModTable(
  modList: ModItem[],
  workshopDetails: Record<string, WorkshopDetail>,
  tableName = 'mods',
): string {
  const rows = modList.map((mod, idx) => {
    const wid = getWorkshopId(mod);
    const detail = wid ? workshopDetails[wid] : null;
    const tags = detail?.tags?.length ? detail.tags.join('|') : '';
    const desc = compactDescriptionWithHints(detail?.description || mod.description || '', 240);
    return [idx + 1, mod.filename, tags, desc];
  });
  return buildToonTable(tableName, ['idx', 'file', 'tags', 'desc'], rows);
}

function buildPromptFooter(count: number, endMarker: string): string {
  let f = '---\n\n';
  f += `That is all ${count} mods. Sort them into the categories above.\n\n`;
  f += 'IMPORTANT: I am pasting your response directly into a machine parser.\n';
  f += 'The parser reads ONLY lines matching [Category Name] and filename.mod — everything else is discarded.\n';
  f += 'So please just give me the clean sorted list with no other text.\n\n';
  f += `${endMarker}\n`;
  return f;
}

export function installAiSortFeature(deps: AiSortDeps): AiSortController {
  const aiExportBtn = document.getElementById('ai-export-btn') as HTMLButtonElement | null;
  const aiImportBtn = document.getElementById('ai-import-btn');
  const quickSortModal = document.getElementById('quick-sort-modal');
  const quickSortSummary = document.getElementById('quick-sort-summary');
  const quickSortBody = document.getElementById('quick-sort-body');
  const quickSortCancelBtn = document.getElementById('quick-sort-cancel-btn');
  const quickSortApplyBtn = document.getElementById('quick-sort-apply-btn') as HTMLButtonElement | null;
  const quickSortMenuBtn = document.getElementById('quick-sort-btn');

  let activeAiImportClose: (() => void) | null = null;
  let quickSortPending: QuickSortResult | null = null;
  let aiExportCancelId = 0;

  function showExportChoiceModal(): Promise<AiExportChoice | null> {
    return new Promise((resolve) => {
      const overlay = document.getElementById('ai-export-modal');
      const uncatBtn = document.getElementById('ai-export-uncat');
      const uncatCompactBtn = document.getElementById('ai-export-uncat-compact');
      const compactBtn = document.getElementById('ai-export-compact');
      const allBtn = document.getElementById('ai-export-all');
      const splitBtn = document.getElementById('ai-export-split');
      const cancelBtn = document.getElementById('ai-export-cancel');
      const warning = document.getElementById('ai-export-warning');

      if (!overlay || !uncatBtn || !uncatCompactBtn || !compactBtn || !allBtn || !splitBtn || !cancelBtn || !warning) {
        resolve(null);
        return;
      }

      const activeMods = deps.activePrimaryMods();
      const UNCATEGORIZED = deps.getUncategorizedId();
      const uncatCount = activeMods.filter((m) => m.category === UNCATEGORIZED).length;
      const sortedCount = activeMods.length - uncatCount;
      const modsToSort = uncatCount > 0 ? uncatCount : activeMods.length;

      const uncatCountEl = document.getElementById('ai-export-uncat-count');
      const uncatCompactCountEl = document.getElementById('ai-export-uncat-compact-count');
      const compactCountEl = document.getElementById('ai-export-compact-count');
      const allCountEl = document.getElementById('ai-export-all-count');
      const splitCountEl = document.getElementById('ai-export-split-count');

      const noUncat = uncatCount === 0;
      if (noUncat) {
        if (uncatCountEl) uncatCountEl.textContent = t('aiExport.countUncatEmpty', { sorted: sortedCount });
        uncatBtn.classList.remove('export-not-recommended');
        uncatBtn.classList.add('is-disabled');
        uncatCompactBtn.classList.add('is-disabled');
        if (uncatCompactCountEl) {
          uncatCompactCountEl.textContent = t('aiExport.countUncatEmpty', { sorted: sortedCount });
        }
      } else {
        uncatBtn.classList.remove('is-disabled');
        uncatCompactBtn.classList.remove('is-disabled');
        if (uncatCount > 50) {
          if (uncatCountEl) uncatCountEl.textContent = t('aiExport.countUncatNotRec', { count: uncatCount });
          uncatBtn.classList.add('export-not-recommended');
        } else {
          if (uncatCountEl) {
            uncatCountEl.textContent = t('aiExport.countUncat', { count: uncatCount, sorted: sortedCount });
          }
          uncatBtn.classList.remove('export-not-recommended');
        }
        if (uncatCompactCountEl) {
          uncatCompactCountEl.textContent = t('aiExport.countUncatCompact', { count: uncatCount });
        }
      }
      if (compactCountEl) compactCountEl.textContent = t('aiExport.countCompact', { count: activeMods.length });
      if (allCountEl) allCountEl.textContent = t('aiExport.countAll', { count: activeMods.length });
      if (splitCountEl) splitCountEl.textContent = t('aiExport.countSplit', { count: activeMods.length });

      if (modsToSort > 100) warning.classList.remove('hidden');
      else warning.classList.add('hidden');

      overlay.classList.remove('hidden');

      function cleanup(): void {
        overlay!.classList.add('hidden');
        uncatBtn!.removeEventListener('click', onUncat);
        uncatCompactBtn!.removeEventListener('click', onUncatCompact);
        compactBtn!.removeEventListener('click', onCompact);
        allBtn!.removeEventListener('click', onAll);
        splitBtn!.removeEventListener('click', onSplit);
        uncatBtn!.removeEventListener('keydown', onCardKey);
        uncatCompactBtn!.removeEventListener('keydown', onCardKey);
        compactBtn!.removeEventListener('keydown', onCardKey);
        allBtn!.removeEventListener('keydown', onCardKey);
        splitBtn!.removeEventListener('keydown', onCardKey);
        cancelBtn!.removeEventListener('click', onCancel);
        overlay!.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onKey);
      }

      function onUncat(): void {
        if (!noUncat) {
          cleanup();
          resolve('uncategorized');
        }
      }
      function onUncatCompact(): void {
        if (!noUncat) {
          cleanup();
          resolve('uncategorized-compact');
        }
      }
      function onCompact(): void {
        cleanup();
        resolve('compact');
      }
      function onAll(): void {
        cleanup();
        resolve('all');
      }
      function onSplit(): void {
        cleanup();
        resolve('split');
      }
      function onCancel(): void {
        cleanup();
        resolve(null);
      }
      function onBackdrop(e: MouseEvent): void {
        if (e.target === overlay) onCancel();
      }
      function onKey(e: KeyboardEvent): void {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }
      function onCardKey(e: KeyboardEvent): void {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.click();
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

  function closeQuickSortModal(): void {
    quickSortPending = null;
    quickSortModal?.classList.add('hidden');
  }

  async function openQuickSortModal(): Promise<void> {
    if (!quickSortModal || !quickSortSummary || !quickSortBody || !quickSortApplyBtn) return;
    const UNCATEGORIZED = deps.getUncategorizedId();
    const ignoredMods = deps.getIgnoredMods();
    const mods = deps.getMods();
    const allUncat = selection.dedupePrimaryMods(
      mods.filter((m) => (m.category || UNCATEGORIZED) === UNCATEGORIZED && !m.shadowed && !ignoredMods.has(m.filename)),
    );
    const activeUncat = allUncat.filter((m) => m.active);
    const targetMods = activeUncat.length > 0 ? activeUncat : allUncat;

    if (targetMods.length === 0) {
      deps.setStatus(t('status.allSorted'), 'success');
      return;
    }

    quickSortPending = null;
    quickSortSummary.textContent = t('quickSort.fetching');
    quickSortBody.innerHTML = '';
    quickSortApplyBtn.disabled = true;
    quickSortModal.classList.remove('hidden');

    const workshopIds = [
      ...new Set(
        targetMods
          .filter((m) => m.source === 'steam')
          .map(getWorkshopId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    let workshopDetails: Record<string, WorkshopDetail> = {};
    const api = getApi();
    if (workshopIds.length > 0 && api?.fetchWorkshopDetails) {
      try {
        workshopDetails = ((await api.fetchWorkshopDetails(workshopIds)) as Record<string, WorkshopDetail>) || {};
      } catch {
        workshopDetails = {};
      }
    }

    deps.ensureDefaultCategories();
    const categories = deps.getCategories();
    const plan = quickSort.classifyModsForQuickSort(targetMods, categories, workshopDetails || {}, mods);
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
        catBadge.textContent = catObj ? deps.categoryLabel(catObj) : item.targetCatName;

        const reason = document.createElement('span');
        reason.className = 'quick-sort-reason';
        const reasonKey =
          item.reasonType === 'tag'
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

  function buildCurrentSortSection(sortedCats: CategoryItem[]): string {
    let s = '=== MY CURRENT SORTED MODS (keep these in place) ===\n\n';
    for (const cat of sortedCats) {
      const catMods = deps.getModsForCategory(cat.id).filter((m) => m.active);
      s += `[${cat.name}]\n`;
      for (const mod of catMods) s += `${mod.filename}\n`;
      s += '\n';
    }
    return s;
  }

  function buildConflictSummarySection(focusFilenames: string[] | null = null): string {
    const conflictData = deps.getConflictData();
    if (!conflictData || !conflictData.modConflicts) return '';
    const allConflicts = deps.uniqueConflictList();
    if (allConflicts.length === 0) return '';

    const focusSet = focusFilenames ? new Set(focusFilenames) : null;
    const deadList = deps.deadConflictMods().filter((fn) => !focusSet || focusSet.has(fn));

    const pairMap = new Map<
      string,
      { a: string; b: string; count: number; winsA: number; winsB: number; types: Set<string> }
    >();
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

    const pairs = [...pairMap.values()].sort((p1, p2) => p2.count - p1.count).slice(0, 60);
    if (deadList.length === 0 && pairs.length === 0) return '';

    let s = '=== DETECTED BINARY CONFLICTS (TOON tabular format, tab-delimited) ===\n';
    s += 'In Kenshi, mods loaded LATER overwrite earlier mods on overlapping records.\n';
    s += "winner 'third-party' means a mod outside the pair wins their shared records; neither a nor b takes effect there.\n";
    s += 'Rules: compatibility patches, fixes, and translations MUST load AFTER targets; move unintentionally dead mods AFTER their overriders.\n\n';

    if (deadList.length > 0) {
      const deadRows = deadList.slice(0, 25).map((fn) => {
        const winners = new Set<string>();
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
        const curWinner = conflictPairWinner(p.a, p.b, p.winsA, p.winsB);
        const typeList = [...p.types].slice(0, 4).join('|');
        return [p.a, p.b, p.count, typeList, curWinner];
      });
      s += `# Top ${pairs.length} of ${pairMap.size} overlapping mod pairs:\n`;
      s += buildToonTable('conflicts', ['a', 'b', 'records', 'types', 'winner'], pairRows) + '\n';
    }

    return s;
  }

  function setAiExportProgress(stepText: string, detailText = '', onCancel: (() => void) | null = null): void {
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

  function hideAiExportProgress(): void {
    const overlay = document.getElementById('ai-export-progress-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function parseAiResponse(text: string): ParsedAiResponse {
    return parseAiResponseText(
      text,
      deps.getCategories(),
      deps.getDefaultCategories(),
      deps.getMods(),
      deps.getUncategorizedId(),
    );
  }

  function applyAiAssignments(parsed: ParsedAiResponse): AppliedAiAssignments {
    deps.pushUndo();
    const mods = deps.getMods();
    const categories = deps.getCategories();
    const modCategories = deps.getModCategories();
    const modOrders = deps.getModOrders();
    const ignoredMods = deps.getIgnoredMods();
    const defaultCategories = deps.getDefaultCategories();
    const UNCATEGORIZED = deps.getUncategorizedId();

    const knownFilenames = new Set(mods.map((m) => m.filename));
    let matched = 0;

    for (const [rawCatId, filenames] of parsed.groups) {
      let catId = rawCatId;
      if (catId.startsWith(AI_DEFAULT_CAT_PREFIX)) {
        const defName = catId.slice(AI_DEFAULT_CAT_PREFIX.length);
        const defIdx = defaultCategories.findIndex((d) => d.name === defName);
        const def = defaultCategories[defIdx];
        let existing = categories.find((c) => normalizeKey(c.name) === normalizeKey(defName));
        if (!existing && def) {
          existing = {
            id: deps.generateId(),
            name: def.name,
            color: def.color,
            order: defIdx >= 0 ? defIdx : categories.length,
          };
          categories.push(existing);
        }
        catId = existing ? existing.id : UNCATEGORIZED;
      }
      const valid: string[] = [];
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

      const leftovers = (modOrders[catId] || []).filter((f) => !valid.includes(f));
      modOrders[catId] = [...valid, ...leftovers];
    }

    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();

    return {
      matched,
      missing: parsed.missing,
      unknownCategories: parsed.unknownCategories,
      unassigned: parsed.unassigned,
    };
  }

  quickSortCancelBtn?.addEventListener('click', closeQuickSortModal);
  quickSortModal?.addEventListener('click', (e) => {
    if (e.target === quickSortModal) closeQuickSortModal();
  });

  quickSortMenuBtn?.addEventListener('click', () => {
    deps.closeDropdowns();
    void openQuickSortModal();
  });

  quickSortApplyBtn?.addEventListener('click', () => {
    if (!quickSortPending || !quickSortBody) return;
    const checked = new Set(
      [...quickSortBody.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map(
        (cb) => cb.dataset.filename || '',
      ),
    );
    const items = quickSortPending.matched.filter((item) => checked.has(item.filename));
    closeQuickSortModal();
    if (items.length === 0) {
      deps.setStatus(t('status.quickSortNone'), 'info');
      return;
    }

    deps.pushUndo();
    const mods = deps.getMods();
    let moved = 0;
    for (const item of items) {
      const mod =
        mods.find((m) => m.filename === item.filename && !m.shadowed) ||
        mods.find((m) => m.filename === item.filename);
      if (mod) {
        deps.moveMod(mod, item.targetCatId, null, true);
        moved += 1;
      }
    }
    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
    deps.setStatus(t('status.quickSorted', { count: moved }), 'success');
  });

  aiExportBtn?.addEventListener('click', async () => {
    const activeMods = deps.activePrimaryMods();
    if (activeMods.length === 0) {
      deps.setStatus(t('status.noModsExport'), 'error');
      return;
    }

    const choice = await showExportChoiceModal();
    if (!choice) return;

    const UNCATEGORIZED = deps.getUncategorizedId();
    const uncatMods = activeMods.filter((m) => m.category === UNCATEGORIZED);
    const sortedCats = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const catNames =
      sortedCats.length <= 1 ? deps.getDefaultCategories().map((c) => c.name) : sortedCats.map((c) => c.name);
    catNames.push('Uncategorized');

    const isUncatMode = choice === 'uncategorized' || choice === 'uncategorized-compact';
    if (isUncatMode && uncatMods.length === 0) {
      deps.setStatus(t('status.allSorted'), 'success');
      return;
    }

    const modsToDescribe = choice === 'all' || choice === 'compact' || choice === 'split' ? activeMods : uncatMods;
    const origBtnText = aiExportBtn.textContent;
    const runId = ++aiExportCancelId;
    const isCancelled = (): boolean => aiExportCancelId !== runId;
    const cancelExport = (): void => {
      aiExportCancelId++;
      hideAiExportProgress();
      deps.setStatus(t('status.exportCancelled'));
    };

    aiExportBtn.disabled = true;
    aiExportBtn.dataset.busy = '1';
    aiExportBtn.textContent = t('aiExport.exporting');

    try {
      if (!deps.getConflictData() || deps.getConflictsStale()) {
        const scanMsg = t('aiExport.step1Title');
        deps.setBusy(scanMsg);
        setAiExportProgress(scanMsg, t('aiExport.step1Detail', { count: activeMods.length }), cancelExport);
        try {
          await deps.runConflictCheck();
        } catch {
          // Non-fatal
        }
        if (isCancelled()) return;
      }

      const workshopIds = modsToDescribe
        .filter((m) => m.source === 'steam')
        .map(getWorkshopId)
        .filter((id): id is string => Boolean(id));

      const api = getApi();
      let workshopDetails: Record<string, WorkshopDetail> = {};
      if (workshopIds.length > 0 && api) {
        const fetchMsg = t('aiExport.step2Title', { count: workshopIds.length });
        deps.setBusy(fetchMsg);
        setAiExportProgress(fetchMsg, t('aiExport.step2Detail'), cancelExport);
        workshopDetails = ((await api.fetchWorkshopDetails(workshopIds)) as Record<string, WorkshopDetail>) || {};
        if (isCancelled()) return;
      }

      const buildMsg = t('aiExport.step3Title');
      deps.setBusy(buildMsg);
      setAiExportProgress(buildMsg, t('aiExport.step3Detail'), cancelExport);

      if (choice === 'split') {
        const encoder = new TextEncoder();
        const byteLen = (str: string): number => encoder.encode(str).length;
        const maxBodyBytes = Math.max(12 * 1024, SPLIT_MAX_BYTES - 6 * 1024);

        const batches: ModItem[][] = [];
        let currentBatch: ModItem[] = [];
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

        hideAiExportProgress();
        const parentDir = await api?.pickFolder();
        if (!parentDir) {
          deps.setStatus(t('status.exportCancelled'));
          return;
        }

        const saveMsg = t('aiExport.stepSaveTitle', { count: batches.length });
        deps.setBusy(saveMsg);
        setAiExportProgress(saveMsg, t('aiExport.stepSaveDetail'));

        const sep = parentDir.includes('\\') ? '\\' : '/';
        const now = new Date();
        const pad2 = (n: number): string => String(n).padStart(2, '0');
        const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
        const cleanParent = parentDir.replace(/[/\\]+$/, '');
        const batchDir = `${cleanParent}${sep}kenshi_ai_sort_batches_${stamp}`;

        let firstBatchPath: string | null = null;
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
          await api?.writeFile(batchPath, output);
        }

        if (firstBatchPath && typeof api?.showInFolder === 'function') {
          try {
            await api.showInFolder(firstBatchPath);
          } catch {
            // ignore
          }
        }
        deps.setStatus(t('status.exportedBatch', { mods: modsToDescribe.length, batches: batches.length }), 'success');
      } else {
        const expectedCount =
          choice === 'uncategorized-compact' || choice === 'uncategorized' ? uncatMods.length : activeMods.length;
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
        const filePath = await api?.saveFileDialog('kenshi_ai_sort_prompt.txt');
        if (!filePath) {
          deps.setStatus(t('status.exportCancelled'));
          return;
        }
        await api?.writeFile(filePath, output);
        deps.setStatus(t('status.exportedPrompt', { count: modsToDescribe.length }), 'success');
      }
    } finally {
      hideAiExportProgress();
      delete aiExportBtn.dataset.busy;
      aiExportBtn.disabled = false;
      aiExportBtn.textContent = origBtnText;
      deps.clearBusy();
    }
  });

  aiImportBtn?.addEventListener('click', () => {
    const overlay = document.getElementById('ai-import-modal');
    const textarea = document.getElementById('ai-import-textarea') as HTMLTextAreaElement | null;
    const okBtn = document.getElementById('ai-import-ok');
    const cancelBtn = document.getElementById('ai-import-cancel');
    const errorEl = document.getElementById('ai-import-error');
    if (!overlay || !textarea || !okBtn || !cancelBtn || !errorEl) return;

    textarea.value = '';
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
    overlay.classList.remove('hidden');
    textarea.focus();

    function cleanup(): void {
      overlay!.classList.add('hidden');
      if (activeAiImportClose === onCancel) activeAiImportClose = null;
      okBtn!.removeEventListener('click', onOk);
      cancelBtn!.removeEventListener('click', onCancel);
      overlay!.removeEventListener('click', onBackdrop);
    }

    function fail(message: string): void {
      errorEl!.textContent = message;
      errorEl!.classList.remove('hidden');
    }

    function onCancel(): void {
      cleanup();
    }
    function onBackdrop(e: MouseEvent): void {
      if (e.target === overlay) onCancel();
    }
    activeAiImportClose = onCancel;

    async function onOk(): Promise<void> {
      let parsed: ParsedAiResponse;
      try {
        parsed = parseAiResponse(textarea!.value);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        fail(t('aiImport.parseError', { error: message }));
        return;
      }

      if (parsed.parsed === 0) {
        fail(t('aiImport.noLines'));
        return;
      }

      cleanup();
      const result = applyAiAssignments(parsed);

      const modCountEl = deps.getModCountEl();
      if (modCountEl) {
        const activeCount = deps.activePrimaryMods().length;
        modCountEl.textContent = t('modCount', { total: deps.uniqueModCount(), active: activeCount });
      }

      const problems =
        result.missing.length + result.unknownCategories.length + result.unassigned.length;
      if (problems === 0) {
        deps.setStatus(t('status.aiApplied', { matched: result.matched }), 'success');
      } else {
        deps.setStatus(
          t('status.aiAppliedPartial', {
            matched: result.matched,
            unmatched: problems,
            missing: result.missing.length,
            categories: result.unknownCategories.length,
          }),
          'error',
        );
        const lines: string[] = [];
        if (result.unknownCategories.length) {
          lines.push(
            t('aiImport.unknownCategoriesLine', {
              list: result.unknownCategories.slice(0, 10).join(', '),
            }),
          );
        }
        if (result.missing.length) {
          lines.push(
            t('aiImport.missingFilesLine', {
              list: result.missing.slice(0, 10).join(', '),
            }),
          );
        }
        if (result.unassigned.length) {
          lines.push(
            t('aiImport.unassignedLine', {
              list: result.unassigned.slice(0, 10).join(', '),
            }),
          );
        }
        if (lines.length > 0) {
          await deps.showConfirmModal(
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

  return {
    openQuickSortModal,
    closeQuickSortModal,
    closeActiveAiImport: () => activeAiImportClose?.(),
    parseAiResponse,
    applyAiAssignments,
  };
}
