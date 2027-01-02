// Board Rendering, Category Drag-Reorder, Mod Cards & Duplicate Copy Promotion
// Extracted from renderer/app.js (Batch 3F)

import { t } from '../lib/i18n';
import {
  computeShiftRange,
  modMatchesFacet,
  modMatchesQuery,
  normalizeSearchText,
  modMatchesTag,
  orderFilenamesByGlobalOrder,
  resolveAllModTagDefs,
  toggleCtrlSelection,
} from '../lib/selection';
import type { AppConfig, CategoryItem, ModFacet, ModFacetContext, ModItem, ModTagDef } from '../lib/types';

export interface BoardFeatureDeps {
  getMods: () => ModItem[];
  getSelectedMod: () => ModItem | null;
  setSelectedMod: (mod: ModItem | null) => void;
  getSelectedMods: () => Set<string>;
  setSelectedMods: (set: Set<string>) => void;
  getLastClickedMod: () => ModItem | null;
  setLastClickedMod: (mod: ModItem | null) => void;
  getConfig: () => AppConfig;
  getCategories: () => CategoryItem[];
  getModNotes: () => Record<string, string>;
  getModTagDefs: () => ModTagDef[];
  getModTags: () => Record<string, string[]>;
  getActiveTagFilter: () => string | null;
  setActiveTagFilter: (tagId: string | null) => void;
  getIgnoredMods: () => Set<string>;
  getLinkedMods: () => Set<string>;
  getJustMovedMods: () => Set<string>;
  getMinimizedCategories: () => Set<string>;
  getDuplicatePrimary: () => Record<string, string>;
  getDuplicateAcknowledged: () => Record<string, string>;
  getConflictData: () => { modConflicts: Record<string, unknown> } | null;
  getVerticalLayout: () => boolean;
  getUncategorizedPinned: () => boolean;
  getActiveOnlyFilter: () => boolean;
  getBoardFilter: () => ModFacet;
  getUncategorizedId: () => string;
  getColumnsContainer: () => HTMLElement;
  getColorPicker: () => HTMLInputElement;
  getGlobalSearchInput: () => HTMLInputElement | null;
  getTabConflicts: () => HTMLElement | null;
  syncDuplicateCategories: () => void;
  isActiveSlot: (mod: ModItem) => boolean;
  findDepMod: (dep: string) => ModItem | null;
  getBoardFilterContext: () => ModFacetContext;
  getModsForCategory: (catId: string, includeIgnored?: boolean) => ModItem[];
  getVisibleModsInCategory: (catId: string) => ModItem[];
  getAllModsVisualOrder: () => string[];
  getSelectedPrimaryMods: () => ModItem[];
  categoryLabel: (cat: { name?: string }) => string;
  workshopUpdateFor: (mod: ModItem) => { timeUpdated: number } | null;
  getConflictRelationship: (selectedFile: string, otherFile: string, selConflicts: unknown) => string | null;
  showInputModal: (prompt: string, defaultValue?: string) => Promise<string | null>;
  showConfirmModal: (message: string, isDanger?: boolean) => Promise<boolean>;
  ensureSavedBeforeRelaunch: () => Promise<boolean>;
  pushUndo: () => void;
  syncModCategories: () => void;
  persistConfig: () => Promise<void>;
  loadMods: () => Promise<void>;
  setStatus: (msg: string, type?: string) => void;
  moveMod: (mod: ModItem, catId: string, beforeFilename: string | null, isBulk?: boolean) => void;
  toggleModActive: (mod: ModItem) => void;
  setModsActiveBulk: (targetMods: ModItem[], turnOn: boolean) => number;
  setModsIgnoredBulk: (targetMods: ModItem[], shouldIgnore: boolean) => number;
  clearMultiSelection: () => void;
  showContextMenu: (x: number, y: number, catId: string) => void;
  showModContextMenu: (x: number, y: number, mod: ModItem) => void;
  clearDetailBackStack: () => void;
  updateDetailPanel: (opts?: { deferModpage?: boolean }) => void;
  updateDepStatus: () => void;
  updateHealthBadge: () => void;
  updateActiveOnlyBtn: () => void;
  updateUncatWarningBar: () => void;
  updateSaveStateUI: () => void;
  updateUndoRedoButtons: () => void;
  updateCollapseAllBtn: () => void;
  updateBoardFilterUI: () => void;
  updateConflictsTabBadge: () => void;
  updateExtensionsButtonState: () => void;
  applyGlobalSearchFilter: () => void;
  renderConflictsTab: () => void;
}

export interface BoardController {
  renderColumns: (opts?: { skipScrollRestore?: boolean }) => void;
  reorderCategory: (sourceId: string | null, targetId: string, before: boolean) => void;
  useDuplicateCopy: (mod: ModItem) => Promise<void>;
  syncSelectionVisuals: (opts?: { deferModpage?: boolean }) => void;
  scrollSelectedCardIntoView: (targetMod?: ModItem | null) => void;
}

type AnyApi = Record<string, (...args: unknown[]) => unknown>;

export function installBoardFeature(deps: BoardFeatureDeps): BoardController {
  const api = () => (window as unknown as { api?: AnyApi }).api;
  let draggingCatId: string | null = null;
  let scrollRafId: number | null = null;

  function highlightLinkedTag(tagId: string | null, tagColor?: string): void {
    document.querySelectorAll<HTMLElement>('.mod-card.tag-linked-highlight').forEach((el) => {
      el.classList.remove('tag-linked-highlight');
      el.style.removeProperty('--linked-tag-color');
    });
    document.querySelectorAll<HTMLElement>('.category-column.tag-linked-col-hint').forEach((el) => {
      el.classList.remove('tag-linked-col-hint');
      el.style.removeProperty('--linked-tag-color');
    });
    if (!tagId) return;
    const color = tagColor
      || resolveAllModTagDefs(deps.getModTagDefs()).find((d) => d.id === tagId)?.color
      || '#38a3b8';
    document.querySelectorAll<HTMLElement>('.mod-card[data-tags]').forEach((el) => {
      const tags = (el.dataset.tags || '').split(' ').filter(Boolean);
      if (tags.includes(tagId)) {
        el.classList.add('tag-linked-highlight');
        el.style.setProperty('--linked-tag-color', color);
      }
    });
    document.querySelectorAll<HTMLElement>('.category-column[data-col-tags]').forEach((colEl) => {
      const colTags = (colEl.dataset.colTags || '').split(' ').filter(Boolean);
      if (colTags.includes(tagId) && colEl.querySelector('.column-mods.hidden')) {
        colEl.classList.add('tag-linked-col-hint');
        colEl.style.setProperty('--linked-tag-color', color);
      }
    });
  }

  function reorderCategory(sourceId: string | null, targetId: string, before: boolean): void {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const sorted = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const srcIdx = sorted.findIndex((c) => c.id === sourceId);
    if (srcIdx < 0) return;

    const [moved] = sorted.splice(srcIdx, 1);
    const dstIdx = sorted.findIndex((c) => c.id === targetId);
    if (dstIdx < 0) return;

    deps.pushUndo();
    sorted.splice(before ? dstIdx : dstIdx + 1, 0, moved);
    sorted.forEach((c, i) => { c.order = i; });

    deps.syncModCategories();
    void deps.persistConfig();
    renderColumns();
  }

  async function useDuplicateCopy(mod: ModItem): Promise<void> {
    if (!mod.shadowed) return;
    const key = mod.filename.toLowerCase();
    const duplicatePrimary = deps.getDuplicatePrimary();
    const previousChoice = duplicatePrimary[key];
    const restoreChoice = () => {
      if (previousChoice === undefined) delete duplicatePrimary[key];
      else duplicatePrimary[key] = previousChoice;
    };

    const config = deps.getConfig();
    duplicatePrimary[key] = mod.filePath || '';
    try {
      const result = (await api()!.setDuplicatePrimary({
        gamePath: config.gamePath,
        filename: mod.filename,
        filePath: mod.filePath,
      })) as { needsAdmin?: boolean; ok?: boolean; localCopy?: boolean; error?: string };
      if (result.needsAdmin) {
        const restart = await deps.showConfirmModal(
          t('status.duplicateNeedsAdmin') + '\n\n' + t('confirm.adminRelaunch'),
          false,
        );
        if (restart && await deps.ensureSavedBeforeRelaunch()) {
          config.pendingDuplicateSwitch = {
            gamePath: config.gamePath,
            filename: mod.filename,
            filePath: mod.filePath,
            duplicateGroup: mod.duplicateGroup || '',
            previousPrimary: previousChoice,
          };
          await deps.persistConfig();
          void api()!.relaunchAsAdmin();
        } else {
          restoreChoice();
          await deps.persistConfig();
          deps.setStatus(t('status.duplicateSwitchCancelled'), 'error');
        }
        return;
      }
      if (!result.ok) {
        restoreChoice();
        await deps.persistConfig();
        deps.setStatus(result.localCopy
          ? t('status.duplicateLocalCopy')
          : t('status.duplicateSwitchError', { error: result.error || '' }), 'error');
        return;
      }
      if (mod.duplicateGroup) {
        deps.getDuplicateAcknowledged()[mod.duplicateGroup] = mod.filePath || '';
      }
      await deps.persistConfig();
      await deps.loadMods();
      deps.setStatus(t('status.duplicateSwitched', { name: mod.displayName || mod.filename }), 'success');
    } catch (err: unknown) {
      restoreChoice();
      await deps.persistConfig();
      deps.setStatus(t('status.duplicateSwitchError', { error: (err as { message?: string })?.message || String(err) }), 'error');
    }
  }

  function createModCard(mod: ModItem, catColor: string, globalOrder: Record<string, number>): HTMLDivElement {
    const card = document.createElement('div');
    card.className = 'mod-card';
    const ignoredMods = deps.getIgnoredMods();
    const selectedMods = deps.getSelectedMods();
    const selectedMod = deps.getSelectedMod();
    const modIgnored = ignoredMods.has(mod.filename);
    card.style.borderLeftColor = catColor;
    if (!mod.active) card.classList.add('inactive');
    if (modIgnored) card.classList.add('mod-ignored');
    const isSelected = selectedMods.has(mod.filename)
      && (selectedMods.size > 1 || !selectedMod || selectedMod.filename !== mod.filename || selectedMod.filePath === mod.filePath);
    if (isSelected) card.classList.add('selected');

    if (deps.getJustMovedMods().has(mod.filename)) {
      card.classList.add('mod-placed');
      card.addEventListener('animationend', () => card.classList.remove('mod-placed'), { once: true });
    }
    card.dataset.filename = mod.filename;
    card.dataset.filepath = mod.filePath || '';
    if (mod.shadowed) card.classList.add('mod-shadowed');

    const handle = document.createElement('span');
    handle.className = 'card-handle';
    const num = globalOrder[mod.filename];
    handle.textContent = mod.shadowed ? '\u2014' : (num != null ? String(num) : '');
    if (mod.shadowed) handle.title = t('duplicate.shadowedHandle');

    const cbWrap = document.createElement('span');
    cbWrap.className = 'card-checkbox';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(mod.active);
    cb.disabled = Boolean(mod.shadowed) || modIgnored;
    if (mod.shadowed) cb.title = t('duplicate.shadowedCheckbox');
    cb.addEventListener('change', (e) => {
      e.stopPropagation();
      cb.blur();
      const curSelected = deps.getSelectedMods();
      if (curSelected.size > 1 && curSelected.has(mod.filename)) {
        deps.setModsActiveBulk(deps.getSelectedPrimaryMods(), cb.checked);
      } else {
        deps.toggleModActive(mod);
      }
    });
    cb.addEventListener('click', (e) => e.stopPropagation());
    cbWrap.appendChild(cb);

    const name = document.createElement('span');
    name.className = 'card-name';
    name.textContent = mod.displayName || mod.filename;

    const src = document.createElement('span');
    src.className = 'card-source';
    const badge = document.createElement('span');
    badge.className = 'source-badge ' + (mod.source || '');
    badge.textContent = String(mod.source || '');
    src.appendChild(badge);

    let linkBadge: HTMLSpanElement | null = null;
    if (mod.source === 'steam' && !mod.shadowed && deps.getLinkedMods().has(mod.filename)) {
      linkBadge = document.createElement('span');
      linkBadge.className = 'link-badge';
      linkBadge.textContent = '\uD83D\uDD17';
      linkBadge.title = t('symlinks.linked');
    }

    let duplicateBadge: HTMLSpanElement | null = null;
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
          void useDuplicateCopy(mod);
        });
        duplicateBadge.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            void useDuplicateCopy(mod);
          }
        });
      } else {
        duplicateBadge.textContent = t('duplicate.primary', { count: mod.duplicateCount || 2 });
        duplicateBadge.title = t('duplicate.primaryTooltip', {
          paths: (mod.duplicates || []).join('\n'),
        });
      }
    }

    let updateBadge: HTMLSpanElement | null = null;
    const updateInfo = deps.workshopUpdateFor(mod);
    if (updateInfo) {
      updateBadge = document.createElement('span');
      updateBadge.className = 'workshop-update-badge';
      updateBadge.textContent = t('health.updateBadge');
      updateBadge.title = t('health.updateTooltip', {
        time: new Date(updateInfo.timeUpdated * 1000).toLocaleString(),
      });
      updateBadge.addEventListener('click', (e) => {
        e.stopPropagation();
        if (mod.url) void Promise.resolve(api()?.openExternal(mod.url)).catch(() => {});
      });
    }

    let patchRuleBadge: HTMLSpanElement | null = null;
    if (mod.hasPatchRule) {
      patchRuleBadge = document.createElement('span');
      patchRuleBadge.className = 'patch-rule-badge';
      patchRuleBadge.textContent = '.patch';
      patchRuleBadge.title = t('patcher.badgeTooltip');
    }

    const cardItems: HTMLElement[] = [handle, cbWrap, name];
    if (duplicateBadge) cardItems.push(duplicateBadge);
    if (updateBadge) cardItems.push(updateBadge);
    if (patchRuleBadge) cardItems.push(patchRuleBadge);
    if (linkBadge) cardItems.push(linkBadge);

    const noteText = (deps.getModNotes()[mod.filename] || '').trim();
    if (noteText) {
      const noteBadge = document.createElement('span');
      noteBadge.className = 'mod-note-badge';
      noteBadge.textContent = '\u270E';
      noteBadge.title = noteText;
      cardItems.push(noteBadge);
    }

    const modTagsMap = deps.getModTags();
    const assignedTagIds = Array.isArray(modTagsMap[mod.filename]) ? modTagsMap[mod.filename] : [];
    if (assignedTagIds.length > 0) {
      const tagDefMap = new Map(resolveAllModTagDefs(deps.getModTagDefs()).map((d) => [d.id, d]));
      const validTags = assignedTagIds
        .map((id) => tagDefMap.get(id))
        .filter((d): d is ModTagDef => Boolean(d));
      if (validTags.length > 0) {
        card.dataset.tags = validTags.map((d) => d.id).join(' ');
        const tagGroup = document.createElement('span');
        tagGroup.className = 'mod-tag-group';
        const activeTagId = deps.getActiveTagFilter();
        for (const tagDef of validTags) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'mod-tag-chip' + (tagDef.label ? ' has-label' : '') + (activeTagId === tagDef.id ? ' active' : '');
          chip.dataset.tagId = tagDef.id;
          chip.style.setProperty('--tag-color', tagDef.color);

          const dot = document.createElement('span');
          dot.className = 'mod-tag-dot';
          dot.style.backgroundColor = tagDef.color;
          chip.appendChild(dot);

          if (tagDef.label) {
            const lbl = document.createElement('span');
            lbl.className = 'mod-tag-label';
            lbl.textContent = tagDef.label;
            chip.appendChild(lbl);
          }

          chip.title = tagDef.label
            ? t('tag.chipTooltipNamed', { name: tagDef.label })
            : t('tag.chipTooltip');
          chip.setAttribute('aria-label', chip.title);

          chip.addEventListener('mouseenter', () => highlightLinkedTag(tagDef.id, tagDef.color));
          chip.addEventListener('mouseleave', () => highlightLinkedTag(null));
          chip.addEventListener('click', (e) => {
            e.stopPropagation();
            highlightLinkedTag(null);
            const cur = deps.getActiveTagFilter();
            deps.setActiveTagFilter(cur === tagDef.id ? null : tagDef.id);
            deps.updateBoardFilterUI();
            renderColumns();
          });
          tagGroup.appendChild(chip);
        }
        cardItems.push(tagGroup);
      }
    }

    if (modIgnored) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn-restore-inline';
      restoreBtn.textContent = t('filter.restoreShort');
      restoreBtn.title = t('context.unignoreMod');
      restoreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deps.setModsIgnoredBulk([mod], false);
      });
      cardItems.push(restoreBtn);
    }

    cardItems.push(src);
    card.append(...cardItems);

    const conflictData = deps.getConflictData();
    if (selectedMod && conflictData && selectedMod.filePath !== mod.filePath) {
      const selConflicts = conflictData.modConflicts[selectedMod.filename];
      if (selConflicts) {
        const relationship = deps.getConflictRelationship(selectedMod.filename, mod.filename, selConflicts);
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

    if (deps.isActiveSlot(mod)) {
      const modDeps = (mod.dependencies || []).concat(mod.references || []);
      if (modDeps.length > 0) {
        const problems: string[] = [];
        for (const dep of modDeps) {
          const depMod = deps.findDepMod(dep);
          if (!depMod) {
            problems.push(`${dep} — ${t('deps.notInstalled')}`);
          } else if (!depMod.active) {
            problems.push(`${dep} — ${t('deps.notActive')}`);
          } else if (globalOrder[mod.filename] && globalOrder[depMod.filename]
              && globalOrder[mod.filename] < globalOrder[depMod.filename]) {
            problems.push(`${dep} — ${t('deps.loadsAfter')}`);
          }
        }
        if (problems.length > 0) {
          const depMsg = problems.join('\n');
          card.dataset.depTitle = depMsg;
          card.classList.add('dep-highlight-red');
          card.title = [card.title, depMsg].filter(Boolean).join('\n');
        }
      }
    }

    card.addEventListener('click', (e) => {
      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement
        && (activeEl.tagName === 'BUTTON'
          || (activeEl instanceof HTMLInputElement && activeEl.type === 'checkbox'))
      ) {
        activeEl.blur();
      }
      const lastClickedMod = deps.getLastClickedMod();
      const mods = deps.getMods();
      if (e.shiftKey && lastClickedMod) {
        const visibleFilenames = [...new Set(deps.getVisibleModsInCategory(mod.category || deps.getUncategorizedId()).map((m) => m.filename))];
        const additive = Boolean(e.ctrlKey || e.metaKey);
        deps.setSelectedMods(computeShiftRange(
          visibleFilenames,
          lastClickedMod.filename,
          mod.filename,
          deps.getSelectedMods(),
          additive,
        ));
        deps.setSelectedMod(mod);
        if (!visibleFilenames.includes(lastClickedMod.filename)) {
          deps.setLastClickedMod(mod);
        }
      } else if (e.ctrlKey || e.metaKey) {
        const curSel = deps.getSelectedMod();
        const res = toggleCtrlSelection(
          deps.getSelectedMods(),
          mod.filename,
          curSel ? curSel.filename : null,
        );
        deps.setSelectedMods(res.selected);
        const nextPrimary = res.primaryFilename
          ? (mods.find((m) => m.filename === res.primaryFilename && !m.shadowed)
            || mods.find((m) => m.filename === res.primaryFilename)
            || null)
          : null;
        deps.setSelectedMod(nextPrimary);
        if (res.selected.has(mod.filename)) {
          deps.setLastClickedMod(mod);
        } else if (nextPrimary) {
          deps.setLastClickedMod(nextPrimary);
        } else {
          deps.setLastClickedMod(null);
        }
      } else {
        const curSet = deps.getSelectedMods();
        curSet.clear();
        curSet.add(mod.filename);
        deps.setSelectedMod(mod);
        deps.setLastClickedMod(mod);
      }
      deps.clearDetailBackStack();
      renderColumns();
      if (deps.getTabConflicts()?.classList.contains('active')) deps.renderConflictsTab();
      deps.updateConflictsTabBadge();
    });

    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const curSet = deps.getSelectedMods();
      if (!curSet.has(mod.filename)) {
        curSet.clear();
        curSet.add(mod.filename);
        deps.setSelectedMod(mod);
        deps.setLastClickedMod(mod);
        renderColumns();
      }
      deps.showModContextMenu(e.clientX, e.clientY, mod);
    });

    card.draggable = true;

    card.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      e.dataTransfer.effectAllowed = 'move';
      const curSet = deps.getSelectedMods();
      const mods = deps.getMods();
      const isMulti = curSet.has(mod.filename) && curSet.size > 1;
      const orderedSelection = isMulti
        ? orderFilenamesByGlobalOrder([...curSet], deps.getAllModsVisualOrder())
        : [mod.filename];
      e.dataTransfer.setData('text/plain', orderedSelection.join('\n'));

      const names = orderedSelection.slice(0, 5).map((fn) => {
        const m = mods.find((x) => x.filename === fn);
        return m ? (m.displayName || fn) : fn;
      });

      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.style.width = `${Math.max(140, card.offsetWidth)}px`;
      if (isMulti) {
        const multiBadge = document.createElement('div');
        multiBadge.className = 'drag-ghost-badge';
        multiBadge.textContent = t('drag.movingCount', { count: orderedSelection.length });
        ghost.appendChild(multiBadge);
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
      void ghost.offsetWidth;
      e.dataTransfer.setDragImage(ghost, 12, 12);
      setTimeout(() => ghost.remove(), 0);

      requestAnimationFrame(() => {
        if (isMulti) {
          const selectedSet = new Set(orderedSelection);
          document.querySelectorAll<HTMLElement>('.mod-card').forEach((el) => {
            if (el.dataset.filename && selectedSet.has(el.dataset.filename)) el.classList.add('dragging');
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
      if (draggingCatId) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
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
      const data = e.dataTransfer?.getData('text/plain');
      if (!data) return;
      const filenames = data.split('\n').filter(Boolean);
      if (filenames.length === 0 || (filenames.length === 1 && filenames[0] === mod.filename)) return;

      const targetCatId = mod.category || deps.getUncategorizedId();
      const movingSet = new Set(filenames);
      let insertBefore: string | null = null;
      if (droppedAbove) {
        insertBefore = mod.filename;
      } else {
        const catMods = deps.getModsForCategory(targetCatId);
        const targetIdx = catMods.findIndex((m) => m.filename === mod.filename);
        for (let i = targetIdx + 1; i < catMods.length; i += 1) {
          if (!movingSet.has(catMods[i].filename)) {
            insertBefore = catMods[i].filename;
            break;
          }
        }
      }

      const mods = deps.getMods();
      const isBulk = filenames.length > 1;
      if (isBulk) deps.pushUndo();
      for (const fn of filenames) {
        const draggedMod = mods.find((m) => m.filename === fn);
        if (draggedMod && draggedMod.filename !== mod.filename) {
          deps.moveMod(draggedMod, targetCatId, insertBefore, isBulk);
        }
      }
      if (isBulk) {
        deps.syncModCategories();
        void deps.persistConfig();
        renderColumns();
      }
    });

    return card;
  }

  function createColumn(catId: string, name: string, color: string, globalOrder: Record<string, number>): HTMLDivElement {
    const UNCATEGORIZED = deps.getUncategorizedId();
    const col = document.createElement('div');
    col.className = 'category-column';
    col.dataset.category = catId;

    const header = document.createElement('div');
    header.className = 'column-header';
    header.style.borderTopColor = color;

    const boardFilter = deps.getBoardFilter();
    const showIgnored = boardFilter === 'ignored';
    const catMods = deps.getModsForCategory(catId, showIgnored);
    const activeInCat = catMods.filter((m) => deps.isActiveSlot(m));
    const facetCtx = boardFilter !== 'all' ? deps.getBoardFilterContext() : null;
    const modTagsMap = deps.getModTags();
    const activeTagFilter = deps.getActiveTagFilter();
    let visibleCatMods = (deps.getActiveOnlyFilter() && !showIgnored) ? catMods.filter((m) => m.active) : catMods;
    if (facetCtx) {
      visibleCatMods = visibleCatMods.filter((m) => modMatchesFacet(m, boardFilter, facetCtx));
    }
    if (activeTagFilter) {
      visibleCatMods = visibleCatMods.filter((m) => modMatchesTag(m, activeTagFilter, modTagsMap));
    }

    const colTagIds = new Set<string>();
    for (const m of catMods) {
      const list = modTagsMap[m.filename];
      if (Array.isArray(list)) {
        for (const id of list) colTagIds.add(id);
      }
    }
    if (colTagIds.size > 0) {
      col.dataset.colTags = [...colTagIds].join(' ');
    }

    const headerName = document.createElement('span');
    headerName.className = 'column-header-name';
    headerName.textContent = name;
    if (catId !== UNCATEGORIZED) {
      headerName.classList.add('column-header-name-editable');
      headerName.title = t('category.clickRename');
      headerName.addEventListener('click', async (e) => {
        e.stopPropagation();
        const cat = deps.getCategories().find((c) => c.id === catId);
        if (!cat) return;
        const newName = await deps.showInputModal(t('category.namePrompt'), cat.name);
        if (newName && newName.trim()) {
          deps.pushUndo();
          cat.name = newName.trim();
          deps.syncModCategories();
          void deps.persistConfig();
          renderColumns();
        }
      });
    }

    const headerCount = document.createElement('span');
    headerCount.className = 'column-header-count';
    const modCountText = `${new Set(visibleCatMods.map((m) => m.filename)).size}`;
    if (activeInCat.length > 0) {
      const first = globalOrder[activeInCat[0].filename];
      const last = globalOrder[activeInCat[activeInCat.length - 1].filename];
      headerCount.textContent = `(${modCountText}) #${first}-${last}`;
    } else {
      headerCount.textContent = `(${modCountText})`;
    }

    const minimizedCategories = deps.getMinimizedCategories();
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
      deps.updateCollapseAllBtn();
      void deps.persistConfig();
      renderColumns();
    });

    header.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      deps.showContextMenu(e.clientX, e.clientY, catId);
    });

    if (catId !== UNCATEGORIZED) {
      header.draggable = true;

      header.addEventListener('dragstart', (e) => {
        if (!e.dataTransfer) return;
        draggingCatId = catId;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', catId);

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
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = header.getBoundingClientRect();
        const before = deps.getVerticalLayout()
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
      if (isMinimized && colTagIds.size > 0) {
        const tagDefMap = new Map(resolveAllModTagDefs(deps.getModTagDefs()).map((d) => [d.id, d]));
        const dotsWrap = document.createElement('span');
        dotsWrap.className = 'col-tag-dots';
        let added = 0;
        for (const id of colTagIds) {
          if (added >= 5) break;
          const def = tagDefMap.get(id);
          if (!def) continue;
          const d = document.createElement('span');
          d.className = 'col-tag-dot';
          d.style.backgroundColor = def.color;
          d.title = def.label || t('tag.chipTooltip');
          dotsWrap.appendChild(d);
          added += 1;
        }
        if (added > 0) headerRow1.appendChild(dotsWrap);
      }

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
        const colorPicker = deps.getColorPicker();
        colorPicker.value = color;
        colorPicker.dataset.catId = catId;
        colorPicker.click();
      });

      const headerRow2 = document.createElement('div');
      headerRow2.className = 'column-header-row';
      headerRow2.append(colorBtn, minimizeBtn);

      header.append(headerRow1, headerRow2);
    } else {
      const headerRow1 = document.createElement('div');
      headerRow1.className = 'column-header-row';
      headerRow1.append(headerName, headerCount);
      if (isMinimized && colTagIds.size > 0) {
        const tagDefMap = new Map(resolveAllModTagDefs(deps.getModTagDefs()).map((d) => [d.id, d]));
        const dotsWrap = document.createElement('span');
        dotsWrap.className = 'col-tag-dots';
        let added = 0;
        for (const id of colTagIds) {
          if (added >= 5) break;
          const def = tagDefMap.get(id);
          if (!def) continue;
          const d = document.createElement('span');
          d.className = 'col-tag-dot';
          d.style.backgroundColor = def.color;
          d.title = def.label || t('tag.chipTooltip');
          dotsWrap.appendChild(d);
          added += 1;
        }
        if (added > 0) headerRow1.appendChild(dotsWrap);
      }

      const headerRow2 = document.createElement('div');
      headerRow2.className = 'column-header-row';
      headerRow2.append(minimizeBtn);

      header.append(headerRow1, headerRow2);
    }

    col.appendChild(header);

    const modsList = document.createElement('div');
    modsList.className = 'column-mods';
    if (minimizedCategories.has(catId)) modsList.classList.add('hidden');
    modsList.dataset.category = catId;
    modsList.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if ((target === modsList || target.classList.contains('column-empty')) && deps.getSelectedMods().size > 0) {
        deps.clearMultiSelection();
      }
    });

    for (const mod of visibleCatMods) {
      modsList.appendChild(createModCard(mod, color, globalOrder));
    }

    if (visibleCatMods.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'column-empty';
      empty.textContent = t(catId === UNCATEGORIZED ? 'category.emptyUncat' : 'category.emptyColumn');
      modsList.appendChild(empty);
    }

    modsList.addEventListener('dragover', (e) => {
      if (draggingCatId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const target = e.target as HTMLElement;
      if (target === modsList || target.classList.contains('column-empty')) {
        col.classList.add('drag-over-column');
      }
    });

    modsList.addEventListener('dragleave', (e) => {
      const target = e.target as HTMLElement;
      if (target === modsList || target.classList.contains('column-empty')) {
        col.classList.remove('drag-over-column');
      }
    });

    modsList.addEventListener('drop', (e) => {
      if (draggingCatId) return;
      e.preventDefault();
      col.classList.remove('drag-over-column');
      const data = e.dataTransfer?.getData('text/plain');
      if (!data) return;
      const filenames = data.split('\n').filter(Boolean);

      const target = e.target as HTMLElement;
      if (target === modsList || target === col || target.classList.contains('column-empty')) {
        const mods = deps.getMods();
        const isBulk = filenames.length > 1;
        if (isBulk) deps.pushUndo();
        for (const fn of filenames) {
          const mod = mods.find((m) => m.filename === fn);
          if (mod) deps.moveMod(mod, catId, null, isBulk);
        }
        if (isBulk) {
          deps.syncModCategories();
          void deps.persistConfig();
          renderColumns();
        }
      }
    });

    col.appendChild(modsList);
    return col;
  }

  function renderColumns(opts: { skipScrollRestore?: boolean } = {}): void {
    deps.syncDuplicateCategories();
    const columnsContainer = deps.getColumnsContainer();
    const savedScrollTop = columnsContainer.scrollTop;
    const savedScrollLeft = columnsContainer.scrollLeft;
    const pinnedModsList = document.querySelector('#pinned-uncat-panel .column-mods');
    const savedPinnedScroll = pinnedModsList ? pinnedModsList.scrollTop : 0;
    const savedColScrolls: Record<string, number> = {};
    for (const col of document.querySelectorAll('.column-mods')) {
      const catId = (col.closest('.category-column') as HTMLElement | null)?.dataset.category;
      if (catId) savedColScrolls[catId] = col.scrollTop;
    }
    columnsContainer.innerHTML = '';

    const UNCATEGORIZED = deps.getUncategorizedId();
    const sorted = [...deps.getCategories()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const allCats: Array<{ id: string; name: string; color?: string }> = [
      ...sorted,
      { id: UNCATEGORIZED, name: 'Uncategorized', color: '#555' },
    ];

    const globalOrder: Record<string, number> = {};
    let orderNum = 1;
    for (const cat of allCats) {
      const catMods = deps.getModsForCategory(cat.id);
      for (const mod of catMods) {
        if (deps.isActiveSlot(mod)) {
          globalOrder[mod.filename] = orderNum++;
        }
      }
    }

    const pinnedPanel = document.getElementById('pinned-uncat-panel')!;
    const pinnedHandle = document.getElementById('pinned-resize-handle')!;
    const prevSearch = pinnedPanel.querySelector('.pinned-search-input') as HTMLInputElement | null;
    const searchVal = prevSearch ? prevSearch.value : '';
    pinnedPanel.innerHTML = '';

    const uncategorizedPinned = deps.getUncategorizedPinned();
    for (const cat of allCats) {
      const column = createColumn(cat.id, deps.categoryLabel(cat), cat.color || '#555', globalOrder);
      if (uncategorizedPinned && cat.id === UNCATEGORIZED) {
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
          if (!query && deps.getGlobalSearchInput()?.value) {
            deps.applyGlobalSearchFilter();
            return;
          }
          const mods = deps.getMods();
          const modNotes = deps.getModNotes();
          const cards = pinnedPanel.querySelectorAll<HTMLElement>('.mod-card');
          cards.forEach((card) => {
            const mod = mods.find((m) => m.filename === card.dataset.filename && !m.shadowed)
              || mods.find((m) => m.filename === card.dataset.filename);
            const matched = mod
              ? modMatchesQuery(mod, query, modNotes, 'all')
              : normalizeSearchText(card.querySelector('.card-name')?.textContent).includes(
                  normalizeSearchText(query).trim(),
                );
            card.style.display = matched ? '' : 'none';
          });
        });

        pinnedPanel.appendChild(searchBox);
        pinnedPanel.appendChild(column);
        pinnedPanel.classList.remove('hidden');
        pinnedHandle.classList.remove('hidden');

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

    deps.getJustMovedMods().clear();

    if (!opts.skipScrollRestore) {
      requestAnimationFrame(() => {
        columnsContainer.scrollTop = savedScrollTop;
        columnsContainer.scrollLeft = savedScrollLeft;
        const newPinnedMods = document.querySelector('#pinned-uncat-panel .column-mods');
        if (newPinnedMods) newPinnedMods.scrollTop = savedPinnedScroll;
        for (const col of document.querySelectorAll('.column-mods')) {
          const catId = (col.closest('.category-column') as HTMLElement | null)?.dataset.category;
          if (catId && savedColScrolls[catId]) col.scrollTop = savedColScrolls[catId];
        }
      });
    }

    deps.updateDetailPanel();
    deps.updateDepStatus();
    deps.updateHealthBadge();
    deps.updateActiveOnlyBtn();
    deps.updateUncatWarningBar();
    deps.updateSaveStateUI();
    deps.updateUndoRedoButtons();
    deps.updateCollapseAllBtn();
    deps.updateBoardFilterUI();
    deps.updateConflictsTabBadge();
    deps.updateExtensionsButtonState();
    if (deps.getGlobalSearchInput()?.value) deps.applyGlobalSearchFilter();
  }

  function findCardElement(targetMod: ModItem | null | undefined): HTMLElement | null {
    if (!targetMod) return null;
    const targetPath = targetMod.filePath || '';
    const matches = Array.from(document.querySelectorAll<HTMLElement>('.mod-card')).filter(
      (el) => el.dataset.filename === targetMod.filename,
    );
    if (matches.length === 0) return null;
    return (
      matches.find((el) => (el.dataset.filepath || '') === targetPath)
      || matches.find((el) => !el.classList.contains('mod-shadowed'))
      || matches[0]
    );
  }

  function syncSelectionVisuals(opts?: { deferModpage?: boolean }): void {
    const selectedMods = deps.getSelectedMods();
    const selectedMod = deps.getSelectedMod();
    const selectedPath = selectedMod?.filePath || '';
    const conflictData = deps.getConflictData();
    const selConflicts = selectedMod && conflictData ? conflictData.modConflicts[selectedMod.filename] : null;

    document.querySelectorAll<HTMLElement>('.mod-card').forEach((card) => {
      const fn = card.dataset.filename || '';
      const fp = card.dataset.filepath || '';
      const isSelected = selectedMods.has(fn)
        && (selectedMods.size > 1 || !selectedMod || selectedMod.filename !== fn || selectedPath === fp);
      card.classList.toggle('selected', isSelected);

      card.classList.remove('conflict-highlight-green', 'conflict-highlight-red', 'conflict-highlight-yellow');
      let conflictTitle = '';
      if (selectedMod && selConflicts && selectedPath !== fp) {
        const relationship = deps.getConflictRelationship(selectedMod.filename, fn, selConflicts);
        if (relationship === 'overwriting') {
          card.classList.add('conflict-highlight-green');
          conflictTitle = t('conflicts.relationshipSelectedWins');
        } else if (relationship === 'overwritten') {
          card.classList.add('conflict-highlight-red');
          conflictTitle = t('conflicts.relationshipThisWins');
        } else if (relationship === 'dead') {
          card.classList.add('conflict-highlight-yellow');
          conflictTitle = t('conflicts.relationshipDead');
        }
      }
      const depTitle = card.dataset.depTitle || '';
      card.title = [conflictTitle, depTitle].filter(Boolean).join('\n');
    });

    deps.clearDetailBackStack();
    deps.updateDetailPanel(opts);
    if (deps.getTabConflicts()?.classList.contains('active')) deps.renderConflictsTab();
    deps.updateConflictsTabBadge();
  }

  function scrollSelectedCardIntoView(targetMod?: ModItem | null): void {
    const mod = targetMod ?? deps.getSelectedMod();
    if (!mod) return;

    const MARGIN = 10;
    const keepVisible = (): void => {
      const card = findCardElement(mod);
      if (!card) return;
      const col = card.closest('.category-column') as HTMLElement | null;
      const modsList = card.closest('.column-mods') as HTMLElement | null;
      const columnsContainer = deps.getColumnsContainer();
      const inColumns = Boolean(columnsContainer && columnsContainer.contains(card));

      if (!deps.getVerticalLayout()) {
        if (col && columnsContainer && columnsContainer.contains(col)) {
          const cRect = columnsContainer.getBoundingClientRect();
          const colRect = col.getBoundingClientRect();
          const maxLeft = Math.max(0, columnsContainer.scrollWidth - columnsContainer.clientWidth);
          if (colRect.left < cRect.left + MARGIN) {
            columnsContainer.scrollLeft = Math.max(
              0,
              columnsContainer.scrollLeft + (colRect.left - (cRect.left + MARGIN)),
            );
          } else if (colRect.right > cRect.right - MARGIN) {
            columnsContainer.scrollLeft = Math.min(
              maxLeft,
              columnsContainer.scrollLeft + (colRect.right - (cRect.right - MARGIN)),
            );
          }
        }
        if (modsList) {
          const listRect = modsList.getBoundingClientRect();
          const cardRect = card.getBoundingClientRect();
          const maxTop = Math.max(0, modsList.scrollHeight - modsList.clientHeight);
          if (cardRect.top < listRect.top + MARGIN) {
            modsList.scrollTop = Math.max(
              0,
              modsList.scrollTop + (cardRect.top - (listRect.top + MARGIN)),
            );
          } else if (cardRect.bottom > listRect.bottom - MARGIN) {
            modsList.scrollTop = Math.min(
              maxTop,
              modsList.scrollTop + (cardRect.bottom - (listRect.bottom - MARGIN)),
            );
          }
        }
      } else if (inColumns && columnsContainer) {
        const cRect = columnsContainer.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const maxTop = Math.max(0, columnsContainer.scrollHeight - columnsContainer.clientHeight);
        if (cardRect.top < cRect.top + MARGIN) {
          columnsContainer.scrollTop = Math.max(
            0,
            columnsContainer.scrollTop + (cardRect.top - (cRect.top + MARGIN)),
          );
        } else if (cardRect.bottom > cRect.bottom - MARGIN) {
          columnsContainer.scrollTop = Math.min(
            maxTop,
            columnsContainer.scrollTop + (cardRect.bottom - (cRect.bottom - MARGIN)),
          );
        }
      } else if (modsList) {
        const listRect = modsList.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const maxTop = Math.max(0, modsList.scrollHeight - modsList.clientHeight);
        if (cardRect.top < listRect.top + MARGIN) {
          modsList.scrollTop = Math.max(
            0,
            modsList.scrollTop + (cardRect.top - (listRect.top + MARGIN)),
          );
        } else if (cardRect.bottom > listRect.bottom - MARGIN) {
          modsList.scrollTop = Math.min(
            maxTop,
            modsList.scrollTop + (cardRect.bottom - (listRect.bottom - MARGIN)),
          );
        }
      }
    };

    keepVisible();
    if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      keepVisible();
    });
  }

  return {
    renderColumns,
    reorderCategory,
    useDuplicateCopy,
    syncSelectionVisuals,
    scrollSelectedCardIntoView,
  };
}
