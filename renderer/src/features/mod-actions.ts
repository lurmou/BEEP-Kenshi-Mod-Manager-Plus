// Drag Move, Active/Inactive Toggle, Context Menus, Add Category & Reset Categories
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { t } from '../lib/i18n';
import {
  clearModTagsBulk,
  computeSendToInsertion,
  getColumnMenuVisibility,
  getModMenuState,
  resolveAllModTagDefs,
  toggleModTagBulk,
} from '../lib/selection';
import type { AppConfig, CategoryItem, ModItem, ModTagDef } from '../lib/types';

export interface DefaultCategoryDef {
  name: string;
  color: string;
}

export interface ModActionsDeps {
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
  getModTagDefs: () => ModTagDef[];
  setModTagDefs: (next: ModTagDef[]) => void;
  getModTags: () => Record<string, string[]>;
  setModTags: (next: Record<string, string[]>) => void;
  getActiveTagFilter: () => string | null;
  setActiveTagFilter: (tagId: string | null) => void;
  updateBoardFilterUI: () => void;
  getSelectedMods: () => Set<string>;
  getIgnoredMods: () => Set<string>;
  getLinkedMods: () => Set<string>;
  getReKenshiJunctionMods: () => Set<string>;
  getJustMovedMods: () => Set<string>;
  getContextTarget: () => string | null;
  setContextTarget: (catId: string | null) => void;
  setConflictsStale: (val: boolean) => void;
  getModsForCategory: (catId: string) => ModItem[];
  isActiveSlot: (mod: ModItem) => boolean;
  activePrimaryMods: () => ModItem[];
  getSelectedPrimaryMods: () => ModItem[];
  categoryLabel: (cat: CategoryItem) => string;
  generateId: () => string;
  randomColor: () => string;
  pushUndo: () => void;
  setModActive: (filename: string, active: boolean) => void;
  setModsActiveBulk: (targets: ModItem[], active: boolean) => void;
  setModsIgnoredBulk: (targets: ModItem[], ignored: boolean) => void;
  moveModsBulkToCategory: (targets: ModItem[], catId: string) => void;
  selectAllVisibleInCategory: (catId: string) => void;
  clearMultiSelection: () => void;
  openQuickSortModal: () => void;
  applyCreateLinksResult: (result: unknown) => Promise<void>;
  formatUgcError: (res: unknown) => string;
  syncModCategories: () => void;
  persistConfig: () => Promise<void> | void;
  renderColumns: () => void;
  renderConflictsTab: () => void;
  updateHealthBadge: () => void;
  showInputModal: (promptText: string, defaultValue?: string) => Promise<string | null>;
  showConfirmModal: (msg: string, isDanger?: boolean) => Promise<boolean>;
  setStatus: (msg: string, type?: string) => void;
}

export interface ModActionsController {
  moveMod: (
    mod: ModItem,
    targetCatId: string,
    beforeFilename?: string | null,
    skipRender?: boolean,
  ) => void;
  moveModRelativeTo: (mod: ModItem, otherFilename: string, after: boolean) => void;
  toggleModActive: (mod: ModItem) => void;
  clampMenuPosition: (menu: HTMLElement, x: number, y: number) => void;
  showContextMenu: (x: number, y: number, catId: string) => void;
  showModContextMenu: (x: number, y: number, mod: ModItem) => void;
  hideContextMenu: () => void;
}

export function installModActionsFeature(deps: ModActionsDeps): ModActionsController {
  const contextMenu = document.getElementById('context-menu');
  const modContextMenu = document.getElementById('mod-context-menu');
  const modContextCategories = document.getElementById('mod-context-categories');
  const colorPicker = document.getElementById('color-picker') as HTMLInputElement | null;
  const addCategoryBtn = document.getElementById('add-category-btn');
  const resetCategoriesBtn = document.getElementById('reset-categories-btn');

  let modContextTarget: ModItem | null = null;

  const getApi = (): Record<string, unknown> =>
    ((window as unknown as { api?: Record<string, unknown> }).api) || {};

  // ===== Drag Move =====

  function moveMod(
    mod: ModItem,
    targetCatId: string,
    beforeFilename?: string | null,
    skipRender?: boolean,
  ): void {
    if (!skipRender) deps.pushUndo();
    const mods = deps.getMods();
    const modCategories = deps.getModCategories();
    const modOrders = deps.getModOrders();

    for (const m of mods) {
      if (m.filename === mod.filename) m.category = targetCatId;
    }
    if (targetCatId === deps.UNCATEGORIZED) delete modCategories[mod.filename];
    else modCategories[mod.filename] = targetCatId;

    for (const key of Object.keys(modOrders)) {
      modOrders[key] = (modOrders[key] || []).filter((f) => f !== mod.filename);
    }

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

    deps.getJustMovedMods().add(mod.filename);
    if (!skipRender) {
      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
    }
  }

  // ===== Active/Inactive Toggle =====

  function moveModRelativeTo(mod: ModItem, otherFilename: string, after: boolean): void {
    const mods = deps.getMods();
    const other =
      mods.find((m) => m.filename === otherFilename && !m.shadowed)
      || mods.find((m) => m.filename === otherFilename);
    if (!other || other.filename === mod.filename) return;

    const targetCat = other.category || deps.UNCATEGORIZED;
    deps.pushUndo();
    for (const m of mods) {
      if (m.filename === mod.filename) m.category = targetCat;
    }
    const modCategories = deps.getModCategories();
    if (targetCat === deps.UNCATEGORIZED) delete modCategories[mod.filename];
    else modCategories[mod.filename] = targetCat;

    const modOrders = deps.getModOrders();
    for (const key of Object.keys(modOrders)) {
      modOrders[key] = (modOrders[key] || []).filter((f) => f !== mod.filename);
    }
    const list = modOrders[targetCat] || (modOrders[targetCat] = []);
    const idx = list.indexOf(other.filename);
    const insert = idx >= 0 ? idx + (after ? 1 : 0) : list.length;
    list.splice(insert, 0, mod.filename);

    deps.setConflictsStale(true);
    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
    deps.renderConflictsTab();
    deps.setStatus(
      t('status.conflictOrderAdjusted', {
        name: mod.displayName || mod.filename,
        other: other.displayName || other.filename,
      }),
      'success',
    );
  }

  function toggleModActive(mod: ModItem): void {
    deps.pushUndo();
    deps.setModActive(mod.filename, !mod.active);
    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
  }

  // ===== Context Menu =====

  function clampMenuPosition(menu: HTMLElement, x: number, y: number): void {
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.classList.remove('hidden');
    const rect = menu.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    let nx = x;
    let ny = y;
    if (nx + w > window.innerWidth) nx = window.innerWidth - w - 4;
    if (ny + h > window.innerHeight) ny = window.innerHeight - h - 4;
    if (nx < 0) nx = 4;
    if (ny < 0) ny = 4;
    menu.style.left = nx + 'px';
    menu.style.top = ny + 'px';
  }

  function hideContextMenu(): void {
    contextMenu?.classList.add('hidden');
    modContextMenu?.classList.add('hidden');
    deps.setContextTarget(null);
    modContextTarget = null;
  }

  function showContextMenu(x: number, y: number, catId: string): void {
    if (!contextMenu) return;
    hideContextMenu();
    deps.setContextTarget(catId);
    const vis = getColumnMenuVisibility(catId, deps.UNCATEGORIZED);
    const toggleAction = (action: string, show: boolean): void => {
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

  function getContextBulkTargets(): ModItem[] {
    const selectedMods = deps.getSelectedMods();
    if (selectedMods.size > 1 && modContextTarget && selectedMods.has(modContextTarget.filename)) {
      return deps.getSelectedPrimaryMods();
    }
    return modContextTarget ? [modContextTarget] : [];
  }

  document.getElementById('mod-context-enable')?.addEventListener('click', () => {
    const targets = getContextBulkTargets();
    hideContextMenu();
    deps.setModsActiveBulk(targets, true);
  });

  document.getElementById('mod-context-disable')?.addEventListener('click', () => {
    const targets = getContextBulkTargets();
    hideContextMenu();
    deps.setModsActiveBulk(targets, false);
  });

  document.getElementById('mod-context-ignore')?.addEventListener('click', () => {
    const targets = getContextBulkTargets();
    hideContextMenu();
    deps.setModsIgnoredBulk(targets, true);
  });

  document.getElementById('mod-context-unignore')?.addEventListener('click', () => {
    const targets = getContextBulkTargets();
    hideContextMenu();
    deps.setModsIgnoredBulk(targets, false);
  });

  document.getElementById('mod-context-clear-selection')?.addEventListener('click', () => {
    hideContextMenu();
    deps.clearMultiSelection();
  });

  document.getElementById('mod-context-open-folder')?.addEventListener('click', () => {
    const api = getApi();
    if (modContextTarget && modContextTarget.filePath) {
      (api.showInFolder as ((p: string) => void) | undefined)?.(modContextTarget.filePath);
    }
    hideContextMenu();
  });

  document.getElementById('mod-context-unsubscribe-workshop')?.addEventListener('click', async () => {
    const bulkMods = getContextBulkTargets();
    const targets = bulkMods.filter((m) => m.source === 'steam' && m.workshopId);
    hideContextMenu();
    const api = getApi();
    const unsub = api.unsubscribeWorkshopItems as
      | ((gamePath: unknown, ids: string[]) => Promise<{ ok?: boolean; submittedIds?: string[]; elapsedMs?: number }>)
      | undefined;
    if (targets.length === 0 || typeof unsub !== 'function') return;
    const label =
      targets.length === 1
        ? targets[0].displayName || targets[0].filename
        : `${targets.length} Steam Workshop mods`;
    if (!confirm(t('collection.unsubscribeConfirm', { name: label }))) return;
    const ids = targets.map((m) => String(m.workshopId));
    deps.setStatus(t('collection.unsubscribing'));
    try {
      const res = await unsub(deps.getConfig().gamePath, ids);
      if (res && res.ok) {
        const count = Array.isArray(res.submittedIds) ? res.submittedIds.length : ids.length;
        deps.setStatus(t('collection.unsubscribeSuccess', { count, ms: res.elapsedMs ?? 0 }));
      } else {
        deps.setStatus(t('collection.ugcFailed', { error: deps.formatUgcError(res) }), 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('collection.ugcFailed', { error: msg }), 'error');
    }
  });

  document.getElementById('mod-context-create-links')?.addEventListener('click', async () => {
    const bulkMods = getContextBulkTargets();
    const ignoredMods = deps.getIgnoredMods();
    const linkedMods = deps.getLinkedMods();
    const targetIsIgnored = bulkMods.length > 0 && bulkMods.every((m) => ignoredMods.has(m.filename));
    hideContextMenu();
    if (targetIsIgnored) return;
    const steamMods = bulkMods.filter(
      (m) => m.source === 'steam' && !m.shadowed && !linkedMods.has(m.filename),
    );
    if (steamMods.length === 0) return;

    deps.setStatus(t('status.creatingLinks', { count: steamMods.length }));
    try {
      const api = getApi();
      const createModLinks = api.createModLinks as ((req: unknown) => Promise<unknown>) | undefined;
      const result = createModLinks
        ? await createModLinks({
            gamePath: deps.getConfig().gamePath,
            mods: steamMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
          })
        : null;
      await deps.applyCreateLinksResult(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('status.linkError', { error: msg }), 'error');
    }
  });

  document.getElementById('mod-context-remove-links')?.addEventListener('click', async () => {
    const bulkMods = getContextBulkTargets();
    const linkedMods = deps.getLinkedMods();
    const steamMods = bulkMods.filter(
      (m) => m.source === 'steam' && !m.shadowed && linkedMods.has(m.filename),
    );
    hideContextMenu();
    if (steamMods.length === 0) return;

    deps.setStatus(t('status.removingLinks', { count: steamMods.length }));
    try {
      const api = getApi();
      const removeModLinks = api.removeModLinks as
        | ((req: unknown) => Promise<{ removed: string[]; errors: unknown[] }>)
        | undefined;
      const result = removeModLinks
        ? await removeModLinks({
            gamePath: deps.getConfig().gamePath,
            mods: steamMods.map((m) => ({ filename: m.filename, filePath: m.filePath })),
          })
        : { removed: [], errors: [] };
      const reKenshiJunctionMods = deps.getReKenshiJunctionMods();
      for (const fn of result.removed) {
        linkedMods.delete(fn);
        reKenshiJunctionMods.delete(fn);
      }
      deps.renderColumns();
      deps.updateHealthBadge();
      if (result.errors.length > 0) {
        deps.setStatus(
          t('status.unlinksPartial', { count: result.removed.length, errors: result.errors.length }),
          'error',
        );
      } else {
        deps.setStatus(t('status.linksRemoved', { count: result.removed.length }), 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.setStatus(t('status.linkError', { error: msg }), 'error');
    }
  });

  // Send to # — reposition mod to a global load order position
  const sendToEl = document.getElementById('mod-context-send-to') as HTMLInputElement | null;
  sendToEl?.addEventListener('click', (e) => e.stopPropagation());
  sendToEl?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const input = e.target as HTMLInputElement;
    const pos = parseInt(input.value, 10);
    if (!modContextTarget || Number.isNaN(pos)) return;

    const mod = modContextTarget;
    const sorted = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const allCats: Array<{ id: string; name: string; color?: string }> = [
      ...sorted,
      { id: deps.UNCATEGORIZED, name: 'Uncategorized', color: '#555' },
    ];
    const globalList: Array<{ filename: string; category: string }> = [];
    for (const cat of allCats) {
      for (const m of deps.getModsForCategory(cat.id)) {
        if (deps.isActiveSlot(m)) globalList.push({ filename: m.filename, category: cat.id });
      }
    }

    const placement = computeSendToInsertion(globalList, mod.filename, pos);
    if (placement.empty) {
      deps.setStatus(t('status.noActiveForSendTo'), 'info');
      hideContextMenu();
      return;
    }
    if (!placement.ok || !placement.targetCategory) return;

    deps.pushUndo();
    moveMod(mod, placement.targetCategory, placement.insertBeforeFilename, true);
    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
    hideContextMenu();
  });

  function showModContextMenu(x: number, y: number, mod: ModItem): void {
    if (!modContextMenu || !modContextCategories) return;
    hideContextMenu();
    modContextTarget = mod;

    const selectedMods = deps.getSelectedMods();
    const bulkMods =
      selectedMods.size > 1 && selectedMods.has(mod.filename) ? deps.getSelectedPrimaryMods() : [mod];

    const ignoredMods = deps.getIgnoredMods();
    const menuState = getModMenuState(bulkMods, ignoredMods);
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
    enableItem?.classList.toggle('hidden', !showEnable);
    if (showEnable && enableItem) {
      enableItem.textContent = menuState.isBulk
        ? t('context.enableSelectedCount', { count: menuState.enableCount })
        : t('context.enableMod');
    }
    disableItem?.classList.toggle('hidden', !showDisable);
    if (showDisable && disableItem) {
      disableItem.textContent = menuState.isBulk
        ? t('context.disableSelectedCount', { count: menuState.disableCount })
        : t('context.disableMod');
    }
    toggleSep?.classList.toggle('hidden', !showEnable && !showDisable);
    openFolderItem?.classList.toggle('hidden', !menuState.showSingleActions);
    sendSep?.classList.toggle('hidden', allIgnored || !menuState.showSingleActions);
    sendRow?.classList.toggle('hidden', allIgnored || !menuState.showSingleActions);
    const modContextTagLabel = document.getElementById('mod-context-tag-label');
    const modContextTags = document.getElementById('mod-context-tags');
    const modContextCatSep = document.getElementById('mod-context-cat-sep');
    modContextTagLabel?.classList.toggle('hidden', allIgnored);
    modContextTags?.classList.toggle('hidden', allIgnored);
    modContextCatSep?.classList.toggle('hidden', allIgnored);

    if (modContextTags && !allIgnored) {
      modContextTags.innerHTML = '';
      const modTagsMap = deps.getModTags();
      const targetFilenames = bulkMods.map((m) => m.filename);
      const allTagDefs = resolveAllModTagDefs(deps.getModTagDefs());

      const hasAnyTag = targetFilenames.some((fn) => Array.isArray(modTagsMap[fn]) && modTagsMap[fn].length > 0);
      for (const def of allTagDefs) {
        const countWithTag = targetFilenames.filter(
          (fn) => Array.isArray(modTagsMap[fn]) && modTagsMap[fn].includes(def.id),
        ).length;
        const allHave = countWithTag > 0 && countWithTag === targetFilenames.length;
        const someHave = countWithTag > 0 && countWithTag < targetFilenames.length;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'context-tag-swatch'
          + (def.label ? ' has-label' : '')
          + (allHave ? ' active' : '')
          + (someHave ? ' partial' : '');
        btn.dataset.tagId = def.id;
        btn.style.setProperty('--tag-color', def.color);
        btn.title = def.label || def.color;
        if (def.label) {
          const dot = document.createElement('span');
          dot.className = 'context-tag-dot';
          dot.style.backgroundColor = def.color;
          const lbl = document.createElement('span');
          lbl.className = 'context-tag-lbl';
          lbl.textContent = def.label;
          btn.append(dot, lbl);
        } else {
          btn.style.backgroundColor = def.color;
        }
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.pushUndo();
          const res = toggleModTagBulk(deps.getModTags(), targetFilenames, def.id);
          deps.setModTags(res.next);
          const curFilter = deps.getActiveTagFilter();
          if (curFilter && !Object.values(res.next).some((list) => list.includes(curFilter))) {
            deps.setActiveTagFilter(null);
            deps.updateBoardFilterUI();
          }
          void deps.persistConfig();
          deps.renderColumns();
          hideContextMenu();
          deps.setStatus(
            res.mode === 'added'
              ? t('tag.statusApplied', { count: targetFilenames.length })
              : t('tag.statusRemoved', { count: targetFilenames.length }),
            'success',
          );
        });
        modContextTags.appendChild(btn);
      }

      const customBtn = document.createElement('button');
      customBtn.type = 'button';
      customBtn.className = 'context-tag-action';
      customBtn.dataset.action = 'new-custom-tag';
      customBtn.textContent = '+';
      customBtn.title = t('tag.newCustomTitle');
      customBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const targets = [...bulkMods];
        hideContextMenu();
        openCreateTagModal(targets);
      });
      modContextTags.appendChild(customBtn);

      if (hasAnyTag) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'context-tag-action context-tag-clear';
        clearBtn.dataset.action = 'clear-mod-tags';
        clearBtn.textContent = '\u00D7';
        clearBtn.title = t('tag.clearTags');
        clearBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deps.pushUndo();
          const res = clearModTagsBulk(deps.getModTags(), targetFilenames);
          deps.setModTags(res.next);
          const curFilter = deps.getActiveTagFilter();
          if (curFilter && !Object.values(res.next).some((list) => list.includes(curFilter))) {
            deps.setActiveTagFilter(null);
            deps.updateBoardFilterUI();
          }
          void deps.persistConfig();
          deps.renderColumns();
          hideContextMenu();
          deps.setStatus(t('tag.statusCleared', { count: res.changedCount }), 'success');
        });
        modContextTags.appendChild(clearBtn);
      }
    }

    if (moveLabel) {
      moveLabel.classList.toggle('hidden', allIgnored);
    }
    modContextCategories.classList.toggle('hidden', allIgnored);

    ignoreSep?.classList.toggle('hidden', false);
    if (ignoreItem) {
      ignoreItem.classList.toggle('hidden', allIgnored);
      ignoreItem.textContent =
        bulkMods.length > 1
          ? t('context.ignoreSelectedCount', { count: bulkMods.length })
          : t('context.ignoreMod');
    }
    if (unignoreItem) {
      unignoreItem.classList.toggle('hidden', !allIgnored);
      unignoreItem.textContent =
        bulkMods.length > 1
          ? t('context.unignoreSelectedCount', { count: bulkMods.length })
          : t('context.unignoreMod');
    }

    clearSep?.classList.toggle('hidden', !menuState.showClearSelection);
    clearItem?.classList.toggle('hidden', !menuState.showClearSelection);

    const linkSep = document.getElementById('mod-context-link-separator');
    const createLinksItem = document.getElementById('mod-context-create-links');
    const removeLinksItem = document.getElementById('mod-context-remove-links');
    const unsubWorkshopItem = document.getElementById('mod-context-unsubscribe-workshop');
    const linkedMods = deps.getLinkedMods();
    const steamInSelection = allIgnored ? [] : bulkMods.filter((m) => m.source === 'steam' && !m.shadowed);
    const unlinkedSteam = steamInSelection.filter((m) => !linkedMods.has(m.filename));
    const linkedSteam = steamInSelection.filter((m) => linkedMods.has(m.filename));
    const unsubbableSteam = bulkMods.filter((m) => m.source === 'steam' && m.workshopId);
    const api = getApi();
    const canUnsubWorkshop =
      unsubbableSteam.length > 0 && typeof api.unsubscribeWorkshopItems === 'function';

    if (steamInSelection.length > 0 || canUnsubWorkshop) {
      linkSep?.classList.remove('hidden');
      if (unlinkedSteam.length > 0 && createLinksItem) {
        createLinksItem.classList.remove('hidden');
        createLinksItem.textContent =
          unlinkedSteam.length > 1
            ? t('context.createLinksCount', { count: unlinkedSteam.length })
            : t('context.createLinks');
      } else {
        createLinksItem?.classList.add('hidden');
      }
      if (linkedSteam.length > 0 && removeLinksItem) {
        removeLinksItem.classList.remove('hidden');
        removeLinksItem.textContent =
          linkedSteam.length > 1
            ? t('context.removeLinksCount', { count: linkedSteam.length })
            : t('context.removeLinks');
      } else {
        removeLinksItem?.classList.add('hidden');
      }
      if (unsubWorkshopItem) {
        if (canUnsubWorkshop) {
          unsubWorkshopItem.classList.remove('hidden');
          unsubWorkshopItem.textContent =
            unsubbableSteam.length > 1
              ? t('context.unsubscribeWorkshopCount', { count: unsubbableSteam.length })
              : t('context.unsubscribeWorkshop');
        } else {
          unsubWorkshopItem.classList.add('hidden');
        }
      }
    } else {
      linkSep?.classList.add('hidden');
      createLinksItem?.classList.add('hidden');
      removeLinksItem?.classList.add('hidden');
      unsubWorkshopItem?.classList.add('hidden');
    }

    const sendToInput = document.getElementById('mod-context-send-to') as HTMLInputElement | null;
    const sendToRange = document.getElementById('mod-context-send-range');
    const totalActive = deps.activePrimaryMods().length;
    if (sendToInput) {
      sendToInput.value = '';
      sendToInput.disabled = totalActive === 0;
      sendToInput.max = String(Math.max(1, totalActive));
      sendToInput.placeholder = totalActive > 0 ? '1' : '0';
    }
    if (sendToRange) {
      sendToRange.textContent = totalActive > 0 ? `(1–${totalActive})` : '(0)';
    }

    modContextCategories.innerHTML = '';

    if (bulkMods.length > 1) {
      const header = document.createElement('div');
      header.className = 'context-item';
      header.style.cssText = 'color:#8ab4f8;font-weight:600;cursor:default;font-size:10px;';
      header.textContent = t('moveMods', { count: bulkMods.length });
      modContextCategories.appendChild(header);
    }

    const allCats: CategoryItem[] = [...deps.getCategories()].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );
    allCats.push({ id: deps.UNCATEGORIZED, name: 'Uncategorized', color: '#555' });

    for (const cat of allCats) {
      if (bulkMods.length === 1 && cat.id === mod.category) continue;
      const item = document.createElement('div');
      item.className = 'context-item';
      const dot = document.createElement('span');
      dot.className = 'context-cat-dot';
      dot.style.backgroundColor = cat.color || '#555';
      item.appendChild(dot);
      item.appendChild(document.createTextNode(deps.categoryLabel(cat)));
      item.addEventListener('click', () => {
        deps.moveModsBulkToCategory(bulkMods, cat.id);
        hideContextMenu();
      });
      modContextCategories.appendChild(item);
    }

    const newCatSep = document.createElement('div');
    newCatSep.className = 'context-separator';
    modContextCategories.appendChild(newCatSep);

    const newCatItem = document.createElement('div');
    newCatItem.className = 'context-item context-new-category';
    newCatItem.dataset.action = 'move-to-new-category';
    newCatItem.textContent = t('category.moveToNew');
    newCatItem.addEventListener('click', () => {
      const targets = [...bulkMods];
      hideContextMenu();
      openCreateCategoryModal({ modsToMove: targets });
    });
    modContextCategories.appendChild(newCatItem);

    clampMenuPosition(modContextMenu, x, y);
  }

  document.addEventListener('click', hideContextMenu);
  document.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (!target?.closest('.column-header') && !target?.closest('.mod-card')) {
      hideContextMenu();
    }
  });

  contextMenu?.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement | null;
    const action = target?.dataset.action;
    const contextTarget = deps.getContextTarget();
    if (!action || !contextTarget) return;

    if (action === 'enable-all' || action === 'disable-all') {
      const turnOn = action === 'enable-all';
      const colMods = deps.getMods().filter((m) => m.category === contextTarget);
      hideContextMenu();
      deps.setModsActiveBulk(colMods, turnOn);
      return;
    } else if (action === 'select-all') {
      const targetCat = contextTarget;
      hideContextMenu();
      deps.selectAllVisibleInCategory(targetCat);
      return;
    } else if (action === 'quick-sort') {
      hideContextMenu();
      deps.openQuickSortModal();
      return;
    }

    const categories = deps.getCategories();
    const cat = categories.find((c) => c.id === contextTarget);
    if (!cat) return;

    if (action === 'rename') {
      hideContextMenu();
      const newName = await deps.showInputModal(t('category.namePrompt'), cat.name);
      if (newName && newName.trim() && newName.trim() !== cat.name) {
        deps.pushUndo();
        cat.name = newName.trim();
        deps.syncModCategories();
        void deps.persistConfig();
        deps.renderColumns();
      }
      return;
    } else if (action === 'color' && colorPicker) {
      colorPicker.value = cat.color || '#888888';
      colorPicker.dataset.catId = cat.id;
      colorPicker.click();
    } else if (action === 'move-earlier' || action === 'move-later') {
      const sorted = [...categories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const idx = sorted.findIndex((c) => c.id === cat.id);
      const swapIdx = idx + (action === 'move-earlier' ? -1 : 1);
      hideContextMenu();
      if (swapIdx < 0 || swapIdx >= sorted.length) return;
      deps.pushUndo();
      const tmp = sorted[idx].order;
      sorted[idx].order = sorted[swapIdx].order;
      sorted[swapIdx].order = tmp;
      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
      return;
    } else if (action === 'delete') {
      const confirmed = await deps.showConfirmModal(
        t('confirm.deleteCategory', { name: deps.categoryLabel(cat) }),
        true,
      );
      if (!confirmed) {
        hideContextMenu();
        return;
      }
      deps.pushUndo();
      const modCategories = deps.getModCategories();
      for (const mod of deps.getMods()) {
        if (mod.category === cat.id) {
          mod.category = deps.UNCATEGORIZED;
          delete modCategories[mod.filename];
        }
      }
      const nextCats = categories.filter((c) => c.id !== cat.id);
      nextCats.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).forEach((c, i) => {
        c.order = i;
      });
      deps.setCategories(nextCats);
      delete deps.getModOrders()[cat.id];
      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
    }

    hideContextMenu();
  });

  let colorUndoPending = false;
  colorPicker?.addEventListener('change', () => {
    colorUndoPending = false;
  });

  colorPicker?.addEventListener('input', () => {
    const catId = colorPicker.dataset.catId;
    const cat = deps.getCategories().find((c) => c.id === catId);
    if (cat) {
      if (!colorUndoPending) {
        deps.pushUndo();
        colorUndoPending = true;
      }
      cat.color = colorPicker.value;
      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
    }
  });

  // ===== Add Category / Move to New Category =====

  const CATEGORY_COLOR_SWATCHES = [
    '#4a9f4a',
    '#4a6fa5',
    '#a54a4a',
    '#a5894a',
    '#7a4aa5',
    '#4aa5a5',
    '#a54a7a',
    '#6b8f3e',
  ];

  function openCreateTagModal(targetMods: ModItem[]): void {
    const existingOverlay = document.getElementById('create-tag-modal');
    if (existingOverlay) existingOverlay.remove();

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay dynamic-modal-overlay';
    overlay.id = 'create-tag-modal';

    const box = document.createElement('div');
    box.className = 'modal-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.style.minWidth = '340px';

    const title = document.createElement('div');
    title.className = 'modal-title';
    title.textContent = t('tag.newCustomTitle');

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'modal-input';
    nameInput.placeholder = t('tag.labelPlaceholder');
    nameInput.maxLength = 24;
    nameInput.autocomplete = 'off';
    nameInput.style.marginBottom = '10px';

    const colorLabel = document.createElement('div');
    colorLabel.style.cssText = 'font-size:11px;color:#9a9aa8;margin-bottom:4px;';
    colorLabel.textContent = t('category.colorLabel');

    let chosenColor = '#38a3b8';
    const colorRow = document.createElement('div');
    colorRow.className = 'cat-color-row';

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'cat-color-input';
    colorInput.value = chosenColor;

    const swatchEls: HTMLButtonElement[] = [];
    const syncSwatches = (): void => {
      const lower = chosenColor.toLowerCase();
      for (const sw of swatchEls) {
        sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === lower);
      }
    };

    colorInput.addEventListener('input', () => {
      chosenColor = colorInput.value;
      syncSwatches();
    });

    colorRow.appendChild(colorInput);
    for (const preset of resolveAllModTagDefs(null)) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'cat-color-swatch';
      sw.dataset.color = preset.color;
      sw.style.backgroundColor = preset.color;
      sw.title = preset.color;
      sw.addEventListener('click', () => {
        chosenColor = preset.color;
        colorInput.value = preset.color;
        syncSwatches();
      });
      swatchEls.push(sw);
      colorRow.appendChild(sw);
    }
    syncSwatches();

    const btnRow = document.createElement('div');
    btnRow.className = 'modal-buttons';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = t('modal.cancel');
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn btn-primary';
    okBtn.textContent = t('modal.ok');
    btnRow.append(cancelBtn, okBtn);

    box.append(title, nameInput, colorLabel, colorRow, btnRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const close = (): void => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
    };
    const submit = (): void => {
      const label = nameInput.value.trim();
      const newDef: ModTagDef = {
        id: 'tag-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        color: chosenColor,
        ...(label ? { label } : {}),
      };
      const targetFilenames = targetMods.map((m) => m.filename);
      deps.pushUndo();
      deps.setModTagDefs([...deps.getModTagDefs(), newDef]);
      const res = toggleModTagBulk(deps.getModTags(), targetFilenames, newDef.id);
      deps.setModTags(res.next);
      void deps.persistConfig();
      deps.renderColumns();
      deps.updateBoardFilterUI();
      deps.setStatus(t('tag.statusApplied', { count: targetFilenames.length }), 'success');
      close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    };

    cancelBtn.addEventListener('click', close);
    okBtn.addEventListener('click', submit);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => nameInput.focus());
  }

  function openCreateCategoryModal(options: { modsToMove?: ModItem[] } = {}): void {
    const modsToMove = options.modsToMove && options.modsToMove.length > 0 ? options.modsToMove : [];
    const categories = deps.getCategories();
    const sorted = [...categories].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay dynamic-modal-overlay';
    overlay.id = 'create-category-modal';

    const box = document.createElement('div');
    box.className = 'modal-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.style.minWidth = '340px';

    const title = document.createElement('div');
    title.className = 'modal-title';
    title.textContent = modsToMove.length > 0
      ? t('category.newAndMoveTitle', { count: modsToMove.length })
      : t('category.newTitle');

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'modal-input';
    nameInput.placeholder = t('category.namePlaceholder');
    nameInput.autocomplete = 'off';
    nameInput.style.marginBottom = '10px';

    const errorEl = document.createElement('div');
    errorEl.className = 'modal-error hidden';
    errorEl.style.marginBottom = '8px';

    const colorLabel = document.createElement('div');
    colorLabel.style.cssText = 'font-size:11px;color:#9a9aa8;margin-bottom:4px;';
    colorLabel.textContent = t('category.colorLabel');

    let chosenColor = deps.randomColor();
    const colorRow = document.createElement('div');
    colorRow.className = 'cat-color-row';

    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'cat-color-input';
    colorInput.value = chosenColor;

    const swatchEls: HTMLButtonElement[] = [];
    const syncSwatches = (): void => {
      const lower = chosenColor.toLowerCase();
      for (const sw of swatchEls) {
        sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === lower);
      }
    };

    colorInput.addEventListener('input', () => {
      chosenColor = colorInput.value;
      syncSwatches();
    });

    colorRow.appendChild(colorInput);
    for (const hex of CATEGORY_COLOR_SWATCHES) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'cat-color-swatch';
      sw.dataset.color = hex;
      sw.style.backgroundColor = hex;
      sw.title = hex;
      sw.addEventListener('click', () => {
        chosenColor = hex;
        colorInput.value = hex;
        syncSwatches();
      });
      swatchEls.push(sw);
      colorRow.appendChild(sw);
    }
    syncSwatches();

    const posLabel = document.createElement('div');
    posLabel.style.cssText = 'font-size:11px;color:#9a9aa8;margin-bottom:4px;';
    posLabel.textContent = t('category.loadBefore');

    const posSelect = document.createElement('select');
    posSelect.className = 'modal-input';
    posSelect.style.marginBottom = '10px';

    for (const cat of sorted) {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = deps.categoryLabel(cat);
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
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn';
    cancelBtn.textContent = t('modal.cancel');
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn btn-primary';
    okBtn.textContent = t('modal.ok');

    buttons.append(cancelBtn, okBtn);
    box.append(title, nameInput, errorEl, colorLabel, colorRow, posLabel, posSelect, buttons);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    nameInput.focus();

    function onDocKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }

    function close(): void {
      document.removeEventListener('keydown', onDocKey);
      if (overlay.parentNode) document.body.removeChild(overlay);
      if (modsToMove.length === 0) addCategoryBtn?.focus();
    }

    document.addEventListener('keydown', onDocKey);
    cancelBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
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

      const currentCats = deps.getCategories();
      const posId = posSelect.value;
      const insertOrder =
        posId === '__end__'
          ? currentCats.length
          : (currentCats.find((c) => c.id === posId)?.order ?? currentCats.length);

      // Push a single undo snapshot so Ctrl+Z reverts both category creation and all moved mods together.
      deps.pushUndo();
      for (const c of currentCats) {
        if ((c.order ?? 0) >= insertOrder) c.order = (c.order ?? 0) + 1;
      }

      const newCat: CategoryItem = {
        id: deps.generateId(),
        name,
        color: chosenColor || deps.randomColor(),
        order: insertOrder,
      };
      currentCats.push(newCat);
      deps.getModOrders()[newCat.id] = [];

      if (modsToMove.length > 0) {
        for (const m of modsToMove) {
          moveMod(m, newCat.id, null, true);
        }
        if (deps.getSelectedMods().size > 1) {
          deps.clearMultiSelection();
        }
        deps.setStatus(
          t('status.createdCategoryAndMoved', { name, count: modsToMove.length }),
          'success',
        );
      }

      deps.syncModCategories();
      void deps.persistConfig();
      deps.renderColumns();
      close();
    });
  }

  addCategoryBtn?.addEventListener('click', () => openCreateCategoryModal());

  // ===== Reset Categories =====

  resetCategoriesBtn?.addEventListener('click', async () => {
    const confirmed = await deps.showConfirmModal(t('confirm.resetCategories'), true);
    if (!confirmed) return;

    deps.pushUndo();
    for (const mod of deps.getMods()) {
      mod.category = deps.UNCATEGORIZED;
    }
    deps.setModCategories({});
    deps.setModOrders({});

    deps.setCategories(
      deps.getDefaultCategories().map((def, i) => ({
        id: deps.generateId(),
        name: def.name,
        color: def.color,
        order: i,
      })),
    );

    deps.syncModCategories();
    void deps.persistConfig();
    deps.renderColumns();
    deps.setStatus(t('status.categoriesReset'), 'success');
  });

  return {
    moveMod,
    moveModRelativeTo,
    toggleModActive,
    clampMenuPosition,
    showContextMenu,
    showModContextMenu,
    hideContextMenu,
  };
}
