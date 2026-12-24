// Export / Import Mod List + Import Diff Modal + Dev DB Builder (Ctrl+Shift+B)
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { t } from '../lib/i18n';
import { computeImportedDiffActiveRemovals } from '../lib/selection';
import type { AppConfig, CategoryItem, ModItem } from '../lib/types';

export interface ParsedBeepEntry {
  filename: string;
  active: boolean;
}

export interface ParsedFlatEntry {
  filename: string;
  active: boolean | null;
  catName: string;
}

export interface ParsedModList {
  isBeepFormat: boolean;
  catMap: Record<string, ParsedBeepEntry[]>;
  filenames: string[];
  flat: ParsedFlatEntry[];
}

export interface ImportedMoveDiff {
  filename: string;
  fromCat: string;
  toCat: string;
  fromPos: number | null;
  toPos: number;
}

export interface ImportedListDiff {
  addedActive: string[];
  removedActive: string[];
  moved: ImportedMoveDiff[];
  missingLocal: string[];
}

export interface DefaultCategoryDef {
  name: string;
  color: string;
}

export interface ModListIODeps {
  UNCATEGORIZED: string;
  getDefaultCategories: () => DefaultCategoryDef[];
  getConfig: () => AppConfig;
  getMods: () => ModItem[];
  getCategories: () => CategoryItem[];
  setCategories: (next: CategoryItem[]) => void;
  getModCategories: () => Record<string, string>;
  setModCategories: (next: Record<string, string>) => void;
  getModOrders: () => Record<string, string[]>;
  setModOrders: (next: Record<string, string[]>) => void;
  setModNotes: (next: Record<string, string>) => void;
  getUndoStack: () => unknown[];
  getRedoStack: () => unknown[];
  clearConflictsState: () => void;
  getModsForCategory: (catId: string) => ModItem[];
  generateId: () => string;
  profileSnapshot: (name: string, overrides?: Record<string, unknown>) => Record<string, unknown>;
  pushUndo: () => void;
  setModActive: (filename: string, active: boolean) => void;
  sanitizeModOrders: () => void;
  syncModCategories: () => void;
  persistConfig: () => Promise<void>;
  updateProfileLabel: () => void;
  updateUndoRedoButtons: () => void;
  renderColumns: () => void;
  setStatus: (msg: string, type?: string) => void;
  withBusyButton: (btn: HTMLElement | null, fn: () => Promise<void>) => Promise<void>;
}

export interface ModListIOController {
  parseImportedModList: (content: string) => ParsedModList;
  computeImportedListDiff: (parsed: ParsedModList) => ImportedListDiff;
  applyParsedModList: (parsed: ParsedModList, asNewProfile: boolean, defaultProfileName: string) => Promise<void>;
  openImportDiffModal: (parsed: ParsedModList, fileName: string) => void;
  closeImportDiffModal: () => void;
}

export function parseImportedModList(content: string): ParsedModList {
  const lines = String(content || '')
    .split('\n')
    .map((l) => l.trim())
    // Export headers are '# ...' comments, but a mod filename may itself
    // start with '#' ('#Foo.mod' and '# Foo.mod' are legal Windows names
    // and export writes them verbatim). A '# ' line that is shaped like
    // an entry ('...mod' or '...mod|active/inactive') is a filename,
    // not a comment, or re-import silently drops those mods; the export
    // headers match neither shape and stay comments.
    .filter(
      (l) =>
        l && l !== '#' && !(l.startsWith('# ') && !/\.mod(\|(active|inactive))?$/i.test(l)),
    );
  const hasCategories = lines.some((l) => l.startsWith('['));
  const hasPipes = lines.some((l) => l.includes('|'));
  const isBeepFormat = hasCategories && hasPipes;

  if (isBeepFormat) {
    let currentCat: string | null = null;
    // Null-prototype dictionary: category names are user data, and on a
    // plain object '[__proto__]'/'[constructor]'/'[toString]' resolve to
    // inherited Object.prototype members instead of a fresh entry array,
    // so the push below throws and the whole import fails.
    const catMap: Record<string, ParsedBeepEntry[]> = Object.create(null);
    const flat: ParsedFlatEntry[] = [];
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
      const active = parts.length > 1 ? parts[1].trim().toLowerCase() === 'active' : true;
      // Backend scan accepts any-case .mod (mods.rs lowercases before checking),
      // and export writes the filename verbatim, so import must accept it too
      // or an exported list silently drops those mods on re-import.
      if (/\.mod$/i.test(filename)) {
        catMap[currentCat].push({ filename, active });
        flat.push({ filename, active, catName: currentCat });
      }
    }
    return { isBeepFormat: true, catMap, filenames: [], flat };
  }

  const filenames = lines.filter((l) => /\.mod$/i.test(l));
  const flat: ParsedFlatEntry[] = filenames.map((filename) => ({
    filename,
    active: null,
    catName: 'Uncategorized',
  }));
  return { isBeepFormat: false, catMap: {}, filenames, flat };
}

export function installModListIOFeature(deps: ModListIODeps): ModListIOController {
  const exportListBtn = document.getElementById('export-list-btn');
  const importListBtn = document.getElementById('import-list-btn');
  const importDiffModal = document.getElementById('import-diff-modal');
  const importDiffBody = document.getElementById('import-diff-body');
  let pendingImportList: { parsed: ParsedModList; baseName: string } | null = null;

  const getApi = (): Record<string, (...args: unknown[]) => unknown> =>
    ((window as unknown as { api?: Record<string, (...args: unknown[]) => unknown> }).api) || {};

  exportListBtn?.addEventListener('click', () => {
    void deps.withBusyButton(exportListBtn, async () => {
      const api = getApi();
      const filePath = (await api.saveFileDialog?.('BEEP-mod-list.txt')) as string | null;
      if (!filePath) return;

      const lines = [
        '# BEEP Kenshi Mod Manager - Mod List Export',
        '# Format: [Category] then filename|active/inactive',
        '',
      ];

      const sorted: Array<{ id: string; name: string; color?: string }> = [...deps.getCategories()].sort(
        (a, b) => (a.order ?? 0) - (b.order ?? 0),
      );
      sorted.push({ id: deps.UNCATEGORIZED, name: 'Uncategorized', color: '#555' });

      for (const cat of sorted) {
        const catMods = deps.getModsForCategory(cat.id);
        if (catMods.length === 0) continue;
        lines.push(`[${cat.name}]`);
        for (const mod of catMods) {
          lines.push(`${mod.filename}|${mod.active ? 'active' : 'inactive'}`);
        }
        lines.push('');
      }

      await api.writeFile?.(filePath, lines.join('\n'));
      deps.setStatus(t('status.exported'), 'success');
    });
  });

  function computeImportedListDiff(parsed: ParsedModList): ImportedListDiff {
    const mods = deps.getMods();
    const categories = deps.getCategories();
    const localByName = new Map(mods.map((m) => [m.filename, m]));
    const catNameById = new Map(categories.map((c) => [c.id, c.name]));
    catNameById.set(deps.UNCATEGORIZED, 'Uncategorized');

    const currentOrderIndex = new Map<string, number>();
    const sortedCats: Array<{ id: string; name: string }> = [...categories].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );
    sortedCats.push({ id: deps.UNCATEGORIZED, name: 'Uncategorized' });
    let pos = 0;
    for (const cat of sortedCats) {
      for (const m of deps.getModsForCategory(cat.id)) {
        if (!currentOrderIndex.has(m.filename)) {
          currentOrderIndex.set(m.filename, pos++);
        }
      }
    }

    const addedActive: string[] = [];
    const removedActive: string[] = [];
    const moved: ImportedMoveDiff[] = [];
    const missingLocal: string[] = [];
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
      const curCatName = catNameById.get(local.category || deps.UNCATEGORIZED) || 'Uncategorized';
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
      for (const fn of computeImportedDiffActiveRemovals(mods, importedNames, true)) {
        if (!removedActive.includes(fn)) removedActive.push(fn);
      }
    }

    return { addedActive, removedActive, moved, missingLocal };
  }

  async function applyParsedModList(
    parsed: ParsedModList,
    asNewProfile: boolean,
    defaultProfileName: string,
  ): Promise<void> {
    const mods = deps.getMods();
    const config = deps.getConfig();

    if (asNewProfile) {
      await deps.persistConfig();
      const profileName = (defaultProfileName || 'Imported List').slice(0, 48).trim();
      const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

      for (const mod of mods) {
        mod.active = false;
        mod.category = deps.UNCATEGORIZED;
      }
      deps.setModCategories({});
      deps.setModOrders({});
      deps.setModNotes({});
      deps.setCategories(
        parsed.isBeepFormat
          ? []
          : deps.getDefaultCategories().map((def, i) => ({
              id: deps.generateId(),
              name: def.name,
              color: def.color,
              order: i,
            })),
      );

      if (!config.profiles) config.profiles = {};
      (config.profiles as Record<string, unknown>)[id] = deps.profileSnapshot(profileName, {
        id,
        activeMods: [],
      });
      config.activeProfileId = id;
      deps.getUndoStack().length = 0;
      deps.getRedoStack().length = 0;
    } else {
      deps.pushUndo();
    }

    deps.clearConflictsState();

    const categories = deps.getCategories();
    const modCategories = deps.getModCategories();
    const modOrders = deps.getModOrders();

    if (parsed.isBeepFormat) {
      for (const [catName, catMods] of Object.entries(parsed.catMap)) {
        let catId: string;
        if (catName === 'Uncategorized') {
          catId = deps.UNCATEGORIZED;
        } else {
          let cat = categories.find((c) => c.name === catName);
          if (!cat) {
            cat = {
              id: deps.generateId(),
              name: catName,
              color: '#' + Math.floor(Math.random() * 0xcccccc + 0x333333).toString(16),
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
          deps.setModActive(mod.filename, active);
          if (catId !== deps.UNCATEGORIZED) modCategories[mod.filename] = catId;
          else delete modCategories[mod.filename];
          modOrders[catId].push(mod.filename);
        }
      }
      deps.sanitizeModOrders();
      deps.syncModCategories();
      await deps.persistConfig();
      deps.updateProfileLabel();
      deps.updateUndoRedoButtons();
      deps.renderColumns();
      deps.setStatus(
        asNewProfile
          ? t('importDiff.appliedNewProfile', { name: defaultProfileName })
          : t('status.importedBeep', { count: Object.keys(parsed.catMap).length }),
        'success',
      );
    } else {
      const newOrder: string[] = [];
      for (const fn of parsed.filenames) {
        const mod = mods.find((m) => m.filename === fn);
        if (mod) {
          for (const m of mods) {
            if (m.filename === fn) m.category = deps.UNCATEGORIZED;
          }
          if (asNewProfile) deps.setModActive(fn, true);
          delete modCategories[mod.filename];
          newOrder.push(fn);
        }
      }
      for (const mod of mods) {
        if (mod.category === deps.UNCATEGORIZED && !newOrder.includes(mod.filename)) {
          newOrder.push(mod.filename);
        }
      }
      modOrders[deps.UNCATEGORIZED] = newOrder;
      deps.sanitizeModOrders();
      deps.syncModCategories();
      await deps.persistConfig();
      deps.updateProfileLabel();
      deps.updateUndoRedoButtons();
      deps.renderColumns();
      deps.setStatus(
        asNewProfile
          ? t('importDiff.appliedNewProfile', { name: defaultProfileName })
          : t('status.importedGeneric', { count: parsed.filenames.length }),
        'success',
      );
    }
  }

  function closeImportDiffModal(): void {
    pendingImportList = null;
    importDiffModal?.classList.add('hidden');
  }

  function openImportDiffModal(parsed: ParsedModList, fileName: string): void {
    if (!importDiffModal || !importDiffBody) {
      void applyParsedModList(parsed, false, fileName);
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

    const addGroup = (title: string, items: string[], prefix: string, color: string): void => {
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
      diff.moved.map((m) =>
        m.fromCat !== m.toCat
          ? `${m.filename} (${m.fromCat} → ${m.toCat})`
          : `${m.filename} (#${m.fromPos} → #${m.toPos})`,
      ),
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
    void applyParsedModList(parsed, true, baseName);
  });
  document.getElementById('import-diff-overwrite-btn')?.addEventListener('click', () => {
    if (!pendingImportList) return;
    const { parsed, baseName } = pendingImportList;
    closeImportDiffModal();
    void applyParsedModList(parsed, false, baseName);
  });
  document.getElementById('import-diff-cancel-btn')?.addEventListener('click', closeImportDiffModal);
  importDiffModal?.addEventListener('click', (e) => {
    if (e.target === importDiffModal) closeImportDiffModal();
  });

  importListBtn?.addEventListener('click', () => {
    void deps.withBusyButton(importListBtn, async () => {
      const api = getApi();
      const file = (await api.openFileDialog?.([{ name: 'Text Files', extensions: ['txt'] }])) as {
        content?: string;
        path?: string;
        name?: string;
      } | null;
      if (!file) return;

      const parsed = parseImportedModList(file.content || '');
      if (parsed.flat.length === 0) {
        deps.setStatus(t('status.noModFilenames'), 'error');
        return;
      }
      const fileName = (file.path || file.name || 'Imported List').split(/[/\\]/).pop() || 'Imported List';
      openImportDiffModal(parsed, fileName);
    });
  });

  // Build database from current categories (dev tool — Ctrl+Shift+B)
  document.addEventListener('keydown', async (e) => {
    if (e.ctrlKey && e.shiftKey && e.key === 'B') {
      const db: Record<string, string> = {};
      const categories = deps.getCategories();
      for (const mod of deps.getMods()) {
        if (mod.category === deps.UNCATEGORIZED) continue;
        const cat = categories.find((c) => c.id === mod.category);
        if (cat) db[mod.filename] = cat.name;
      }
      const count = Object.keys(db).length;
      const api = getApi();
      const dbPath = (await api.saveModDatabase?.(db)) as string;
      deps.setStatus(t('status.dbBuilt', { count, path: dbPath }), 'success');
    }
  });

  return {
    parseImportedModList,
    computeImportedListDiff,
    applyParsedModList,
    openImportDiffModal,
    closeImportDiffModal,
  };
}
