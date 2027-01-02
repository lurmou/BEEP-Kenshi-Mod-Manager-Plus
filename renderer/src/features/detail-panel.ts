// Detail Panel Tabs, Mod Packs, Detail Panel & Mod Notes
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { t } from '../lib/i18n';
import { applyActiveModSet, modMatchesFacet, modMatchesQuery, modMatchesTag } from '../lib/selection';
import type { CategoryItem, ModFacet, ModFacetContext, ModItem, ModSearchScope } from '../lib/types';

export interface SavedModPack {
  name: string;
  savedAt: string;
  categories?: CategoryItem[];
  modCategories?: Record<string, string>;
  modOrders?: Record<string, string[]>;
  modNotes?: Record<string, string>;
  activeMods?: string[];
}

export interface DetailPanelDeps {
  UNCATEGORIZED: string;
  getMods: () => ModItem[];
  getCategories: () => CategoryItem[];
  setCategories: (next: CategoryItem[]) => void;
  getModCategories: () => Record<string, string>;
  setModCategories: (next: Record<string, string>) => void;
  getModOrders: () => Record<string, string[]>;
  setModOrders: (next: Record<string, string[]>) => void;
  getModNotes: () => Record<string, string>;
  setModNotes: (next: Record<string, string>) => void;
  getSelectedMod: () => ModItem | null;
  setSelectedMod: (mod: ModItem | null) => void;
  setSelectedMods: (next: Set<string>) => void;
  setLastClickedMod: (mod: ModItem | null) => void;
  getMinimizedCategories: () => Set<string>;
  getActiveOnlyFilter: () => boolean;
  setActiveOnlyFilter: (val: boolean) => void;
  getBoardFilter: () => ModFacet;
  setBoardFilter: (val: ModFacet) => void;
  getSearchScope: () => ModSearchScope;
  setSearchScope: (val: ModSearchScope) => void;
  getIgnoredMods: () => Set<string>;
  getModTags: () => Record<string, string[]>;
  getActiveTagFilter: () => string | null;
  setActiveTagFilter: (tagId: string | null) => void;
  getBoardFilterContext: () => ModFacetContext;
  getVerticalLayout: () => boolean;
  getColumnsContainer: () => HTMLElement | null;
  getDetailPanel: () => HTMLElement | null;
  getDetailContent: () => HTMLElement | null;
  activePrimaryMods: () => ModItem[];
  clearConflictsState: () => void;
  applyCategoriesToMods: () => void;
  sanitizeModOrders: () => void;
  syncModCategories: () => void;
  pushUndo: () => void;
  persistConfig: () => Promise<void>;
  renderColumns: (opts?: { skipScrollRestore?: boolean }) => void;
  renderConflictsTab: () => void;
  updateActiveOnlyBtn: () => void;
  updateBoardFilterUI: () => void;
  findDepMod: (depName: string) => ModItem | undefined;
  isDepInstalled: (depName: string) => boolean;
  showInputModal: (promptText: string, defaultValue?: string) => Promise<string | null>;
  showConfirmModal: (msg: string, isDanger?: boolean) => Promise<boolean>;
  setStatus: (msg: string, type?: string) => void;
}

// Local copy, same semantics as profiles.ts: app.js has no cloneJson to
// inject (the old dep wrapper referenced an undefined global, so loading a
// mod pack threw "cloneJson is not defined" — issue #118).
export function cloneJson<T>(value: T): T {
  return value == null ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export interface DetailPanelController {
  syncModpageState: (opts?: { deferModpage?: boolean }) => void;
  switchTab: (activeTab: HTMLElement | null) => void;
  switchToTabName: (name: 'details' | 'modpage' | 'tutorial' | 'conflicts' | 'guide' | 'packs' | 'workshop') => void;
  isConflictsTabActive: () => boolean;
  refreshPacksList: () => Promise<void>;
  applyPack: (pack: SavedModPack) => Promise<void>;
  persistNotesNow: () => Promise<void>;
  clearBackStack: () => void;
  locateAndSelectMod: (targetMod: ModItem | null | undefined, pushHistory?: boolean) => void;
  updateDetailPanel: (opts?: { deferModpage?: boolean }) => void;
}

export function installDetailPanelFeature(deps: DetailPanelDeps): DetailPanelController {
  const tabDetails = document.getElementById('tab-details');
  const tabModpage = document.getElementById('tab-modpage');
  const tabTutorial = document.getElementById('tab-tutorial');
  const tabConflicts = document.getElementById('tab-conflicts');
  const tabGuide = document.getElementById('tab-guide');
  const tabPacks = document.getElementById('tab-packs');
  const tabWorkshop = document.getElementById('tab-workshop');
  const detailView = document.getElementById('detail-view');
  const modpageView = document.getElementById('modpage-view') as HTMLIFrameElement | null;
  const modpageEmpty = document.getElementById('modpage-empty');
  const tutorialView = document.getElementById('tutorial-view');
  const conflictsView = document.getElementById('conflicts-view');
  const guideView = document.getElementById('guide-view');
  const packsView = document.getElementById('packs-view');
  const workshopView = document.getElementById('workshop-view');

  const getApi = (): Record<string, unknown> =>
    ((window as unknown as { api?: Record<string, unknown> }).api) || {};

  let modpageLoadTimer: ReturnType<typeof setTimeout> | null = null;

  function syncModpageState(opts?: { deferModpage?: boolean }): void {
    if (modpageLoadTimer) {
      clearTimeout(modpageLoadTimer);
      modpageLoadTimer = null;
    }
    const selectedMod = deps.getSelectedMod();
    const modpageActive = Boolean(tabModpage?.classList.contains('active'));
    if (selectedMod && selectedMod.url) {
      if (modpageActive && modpageView) {
        const targetUrl = selectedMod.url;
        if (opts?.deferModpage) {
          modpageLoadTimer = setTimeout(() => {
            modpageLoadTimer = null;
            if (tabModpage?.classList.contains('active') && deps.getSelectedMod()?.url === targetUrl) {
              modpageView.src = targetUrl;
            }
          }, 150);
        } else {
          modpageView.src = targetUrl;
        }
      }
      modpageView?.classList.toggle('hidden', !modpageActive);
      modpageEmpty?.classList.add('hidden');
    } else {
      if (modpageView) modpageView.src = 'about:blank';
      modpageView?.classList.add('hidden');
      if (modpageEmpty) {
        modpageEmpty.textContent = t('detail.noModPage');
        modpageEmpty.classList.toggle('hidden', !modpageActive);
      }
    }
  }

  function switchTab(activeTab: HTMLElement | null): void {
    const tabs = [tabDetails, tabModpage, tabTutorial, tabConflicts, tabGuide, tabPacks, tabWorkshop];
    const views = [detailView, modpageView, tutorialView, conflictsView, guideView, packsView, workshopView];
    tabs.forEach((tabEl, i) => {
      const selected = tabEl === activeTab;
      tabEl?.classList.toggle('active', selected);
      tabEl?.setAttribute('aria-selected', String(selected));
      views[i]?.classList.toggle('hidden', !selected);
    });
    if (activeTab === tabModpage) {
      syncModpageState();
    } else {
      modpageEmpty?.classList.add('hidden');
    }
  }

  function switchToTabName(
    name: 'details' | 'modpage' | 'tutorial' | 'conflicts' | 'guide' | 'packs' | 'workshop',
  ): void {
    const map: Record<string, HTMLElement | null> = {
      details: tabDetails,
      modpage: tabModpage,
      tutorial: tabTutorial,
      conflicts: tabConflicts,
      guide: tabGuide,
      packs: tabPacks,
      workshop: tabWorkshop,
    };
    switchTab(map[name] || tabDetails);
  }

  tabDetails?.addEventListener('click', () => switchTab(tabDetails));
  tabTutorial?.addEventListener('click', () => switchTab(tabTutorial));
  tabGuide?.addEventListener('click', () => switchTab(tabGuide));
  tabModpage?.addEventListener('click', () => switchTab(tabModpage));
  tabConflicts?.addEventListener('click', () => {
    switchTab(tabConflicts);
    deps.renderConflictsTab();
  });

  const conflictFocusCb = document.getElementById('conflict-focus-cb') as HTMLInputElement | null;
  conflictFocusCb?.addEventListener('change', () => {
    document
      .getElementById('category-columns')
      ?.classList.toggle('conflict-focus-active', conflictFocusCb.checked);
    document
      .getElementById('pinned-uncat-panel')
      ?.classList.toggle('conflict-focus-active', conflictFocusCb.checked);
  });

  tabPacks?.addEventListener('click', () => {
    switchTab(tabPacks);
    void refreshPacksList();
  });
  tabWorkshop?.addEventListener('click', () => switchTab(tabWorkshop));

  // ===== Mod Packs =====

  const savePackBtn = document.getElementById('save-pack-btn');
  const packsList = document.getElementById('packs-list');

  savePackBtn?.addEventListener('click', async () => {
    const name = await deps.showInputModal(t('packs.savePrompt'), '');
    if (!name || !name.trim()) return;

    const pack: SavedModPack = {
      name: name.trim(),
      savedAt: new Date().toISOString(),
      categories: JSON.parse(JSON.stringify(deps.getCategories())) as CategoryItem[],
      modCategories: { ...deps.getModCategories() },
      modOrders: JSON.parse(JSON.stringify(deps.getModOrders())) as Record<string, string[]>,
      modNotes: { ...deps.getModNotes() },
      activeMods: deps.activePrimaryMods().map((m) => m.filename),
    };

    const api = getApi();
    await (api.savePack as ((p: SavedModPack) => Promise<void>) | undefined)?.(pack);
    deps.setStatus(t('status.packSaved', { name: pack.name }), 'success');
    void refreshPacksList();
  });

  async function refreshPacksList(): Promise<void> {
    if (!packsList) return;
    const api = getApi();
    const getPacks = api.getPacks as (() => Promise<SavedModPack[]>) | undefined;
    const packs = getPacks ? await getPacks() : [];
    packsList.innerHTML = '';

    if (packs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'detail-placeholder';
      empty.textContent = t('packs.noPacks');
      empty.style.marginTop = '20px';
      packsList.appendChild(empty);
      return;
    }

    for (const pack of packs) {
      const item = document.createElement('div');
      item.className = 'pack-item';

      const info = document.createElement('div');
      const nameEl = document.createElement('div');
      nameEl.className = 'pack-name';
      nameEl.textContent = pack.name;
      const meta = document.createElement('div');
      meta.className = 'pack-meta';
      const date = new Date(pack.savedAt);
      meta.textContent = t('packs.meta', {
        count: pack.activeMods?.length || 0,
        date: date.toLocaleDateString(),
      });
      info.append(nameEl, meta);

      const actions = document.createElement('div');
      actions.className = 'pack-actions';

      const loadBtn = document.createElement('button');
      loadBtn.className = 'btn';
      loadBtn.textContent = t('packs.load');
      loadBtn.addEventListener('click', async () => {
        const confirmed = await deps.showConfirmModal(
          t('confirm.loadPack', { name: pack.name }),
          true,
        );
        if (!confirmed) return;
        void applyPack(pack);
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-danger-subtle';
      delBtn.textContent = t('packs.del');
      delBtn.addEventListener('click', async () => {
        const confirmed = await deps.showConfirmModal(
          t('confirm.deletePack', { name: pack.name }),
          true,
        );
        if (!confirmed) return;
        await (api.deletePack as ((n: string) => Promise<void>) | undefined)?.(pack.name);
        void refreshPacksList();
        deps.setStatus(t('status.packDeleted', { name: pack.name }), 'success');
      });

      actions.append(loadBtn, delBtn);
      item.append(info, actions);
      packsList.appendChild(item);
    }
  }

  async function applyPack(pack: SavedModPack): Promise<void> {
    deps.pushUndo();
    deps.setCategories(cloneJson(pack.categories || []));
    deps.setModCategories({ ...(pack.modCategories || {}) });
    deps.setModOrders(cloneJson(pack.modOrders || {}));
    if (pack.modNotes && typeof pack.modNotes === 'object') {
      deps.setModNotes({ ...pack.modNotes });
    }

    applyActiveModSet(deps.getMods(), pack.activeMods || [], deps.getIgnoredMods());

    deps.clearConflictsState();
    deps.applyCategoriesToMods();
    deps.sanitizeModOrders();
    deps.syncModCategories();
    await deps.persistConfig();
    deps.renderColumns();

    deps.setStatus(t('status.packLoaded', { name: pack.name }), 'success');
  }

  // ===== Detail Panel & Mod Notes =====

  const detailNoteInput = document.getElementById('detail-note') as HTMLTextAreaElement | null;
  const detailNoteStatus = document.getElementById('detail-note-status');
  let notePersistTimer: ReturnType<typeof setTimeout> | null = null;
  let noteSavedFadeTimer: ReturnType<typeof setTimeout> | null = null;

  async function persistNotesNow(): Promise<void> {
    if (notePersistTimer) {
      clearTimeout(notePersistTimer);
      notePersistTimer = null;
    }
    await deps.persistConfig();
    if (detailNoteStatus) {
      detailNoteStatus.textContent = t('detail.noteSaved');
      if (noteSavedFadeTimer) clearTimeout(noteSavedFadeTimer);
      noteSavedFadeTimer = setTimeout(() => {
        if (detailNoteStatus) detailNoteStatus.textContent = '';
      }, 1800);
    }
  }

  function schedulePersistNotes(): void {
    if (detailNoteStatus) detailNoteStatus.textContent = t('detail.noteSaving');
    if (notePersistTimer) clearTimeout(notePersistTimer);
    notePersistTimer = setTimeout(() => {
      void persistNotesNow();
    }, 400);
  }

  if (detailNoteInput) {
    detailNoteInput.addEventListener('input', () => {
      const selectedMod = deps.getSelectedMod();
      if (!selectedMod) return;
      const value = detailNoteInput.value;
      const modNotes = deps.getModNotes();
      if (value.trim()) modNotes[selectedMod.filename] = value;
      else delete modNotes[selectedMod.filename];
      schedulePersistNotes();
    });

    detailNoteInput.addEventListener('blur', () => {
      const selectedMod = deps.getSelectedMod();
      if (!selectedMod) return;
      if (notePersistTimer) {
        void persistNotesNow();
      }
      const hasNote = Boolean((deps.getModNotes()[selectedMod.filename] || '').trim());
      if (hasNote !== Boolean(selectedMod.__noteShown)) {
        selectedMod.__noteShown = hasNote;
        deps.renderColumns();
      }
    });
  }

  const detailBackStack: ModItem[] = [];

  function resolveInstalledModByDep(depName: string): ModItem | undefined {
    return deps.findDepMod(depName);
  }

  function renderDetailBackBar(): void {
    const bar = document.getElementById('detail-back-bar');
    if (!bar) return;
    const selectedMod = deps.getSelectedMod();
    while (
      detailBackStack.length > 0
      && selectedMod
      && detailBackStack[detailBackStack.length - 1].filename === selectedMod.filename
    ) {
      detailBackStack.pop();
    }
    if (detailBackStack.length === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    const prev = detailBackStack[detailBackStack.length - 1];
    bar.classList.remove('hidden');
    bar.innerHTML = '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'detail-back-btn';
    btn.textContent = `← ${prev.displayName || prev.filename}`;
    btn.addEventListener('click', () => {
      const target = detailBackStack.pop();
      if (target) locateAndSelectMod(target, false);
    });
    bar.appendChild(btn);
  }

  function locateAndSelectMod(targetMod: ModItem | null | undefined, pushHistory = true): void {
    if (!targetMod) return;
    const currentSelected = deps.getSelectedMod();
    if (pushHistory && currentSelected && currentSelected.filename !== targetMod.filename) {
      detailBackStack.push(currentSelected);
      if (detailBackStack.length > 20) detailBackStack.shift();
    }

    const catId = targetMod.category || deps.UNCATEGORIZED;
    const minimized = deps.getMinimizedCategories();
    if (minimized.has(catId)) {
      minimized.delete(catId);
    }

    if (deps.getActiveOnlyFilter() && !targetMod.active) {
      deps.setActiveOnlyFilter(false);
      deps.updateActiveOnlyBtn();
    }
    // Same reveal rule as activeOnly/facet/search below: a target hidden by
    // the tag filter has no rendered card to scroll to or highlight.
    const activeTagFilter = deps.getActiveTagFilter();
    if (activeTagFilter && !modMatchesTag(targetMod, activeTagFilter, deps.getModTags())) {
      deps.setActiveTagFilter(null);
      deps.updateBoardFilterUI();
    }
    const currentBoardFilter = deps.getBoardFilter();
    if (currentBoardFilter !== 'ignored' && deps.getIgnoredMods().has(targetMod.filename)) {
      deps.setBoardFilter('ignored');
      deps.updateBoardFilterUI();
    } else if (
      currentBoardFilter !== 'all'
      && !modMatchesFacet(targetMod, currentBoardFilter, deps.getBoardFilterContext())
    ) {
      deps.setBoardFilter('all');
      deps.updateBoardFilterUI();
    }

    const modNotes = deps.getModNotes();
    const globalInputEl = document.getElementById('global-search-input') as HTMLInputElement | null;
    if (
      globalInputEl
      && globalInputEl.value.trim()
      && !modMatchesQuery(targetMod, globalInputEl.value, modNotes, deps.getSearchScope())
    ) {
      deps.setSearchScope('all');
      deps.updateBoardFilterUI();
      globalInputEl.value = '';
      globalInputEl.dispatchEvent(new Event('input'));
    }
    const pinnedInputEl = document.querySelector(
      '#pinned-uncat-panel .pinned-search-input',
    ) as HTMLInputElement | null;
    if (
      pinnedInputEl
      && pinnedInputEl.value.trim()
      && !modMatchesQuery(targetMod, pinnedInputEl.value, modNotes, 'all')
    ) {
      pinnedInputEl.value = '';
      pinnedInputEl.dispatchEvent(new Event('input'));
    }

    deps.setSelectedMod(targetMod);
    deps.setSelectedMods(new Set([targetMod.filename]));
    deps.setLastClickedMod(targetMod);
    deps.renderColumns({ skipScrollRestore: true });
    switchTab(tabDetails);
    renderDetailBackBar();

    const scrollAndHighlight = (playPulse: boolean): void => {
      const matches = Array.from(document.querySelectorAll<HTMLElement>('.mod-card')).filter(
        (el) => el.dataset.filename === targetMod.filename,
      );
      const card = matches.find((el) => !el.classList.contains('mod-shadowed')) || matches[0];
      if (!card) return;

      const col = card.closest('.category-column') as HTMLElement | null;
      const modsList = card.closest('.column-mods') as HTMLElement | null;
      const columnsContainer = deps.getColumnsContainer();

      if (col && columnsContainer && columnsContainer.contains(col)) {
        const cRect = columnsContainer.getBoundingClientRect();
        const colRect = col.getBoundingClientRect();
        if (deps.getVerticalLayout()) {
          const deltaTop = colRect.top - cRect.top - (cRect.height - colRect.height) / 2;
          const maxTop = Math.max(0, columnsContainer.scrollHeight - columnsContainer.clientHeight);
          columnsContainer.scrollTop = Math.min(maxTop, Math.max(0, columnsContainer.scrollTop + deltaTop));
        } else {
          const deltaLeft = colRect.left - cRect.left - (cRect.width - colRect.width) / 2;
          const maxLeft = Math.max(0, columnsContainer.scrollWidth - columnsContainer.clientWidth);
          columnsContainer.scrollLeft = Math.min(maxLeft, Math.max(0, columnsContainer.scrollLeft + deltaLeft));
        }
      }

      if (modsList) {
        const listRect = modsList.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const deltaTop = cardRect.top - listRect.top - (listRect.height - cardRect.height) / 2;
        const maxTop = Math.max(0, modsList.scrollHeight - modsList.clientHeight);
        modsList.scrollTop = Math.min(maxTop, Math.max(0, modsList.scrollTop + deltaTop));
      } else {
        card.scrollIntoView({ block: 'center', inline: 'center' });
      }

      if (playPulse) {
        card.classList.remove('jump-highlight');
        void card.offsetWidth;
        card.classList.add('jump-highlight');
        card.addEventListener('animationend', () => card.classList.remove('jump-highlight'), {
          once: true,
        });

        if (col) {
          col.classList.remove('jump-col-highlight');
          void col.offsetWidth;
          col.classList.add('jump-col-highlight');
          setTimeout(() => col.classList.remove('jump-col-highlight'), 2000);
        }

        const colTitle = col?.querySelector('.column-header-name')?.textContent?.trim() || '';
        const label = targetMod.displayName || targetMod.filename;
        deps.setStatus(
          colTitle
            ? t('status.locatedInCol', { name: label, col: colTitle })
            : t('status.located', { name: label }),
          'info',
        );
      }
    };

    requestAnimationFrame(() => scrollAndHighlight(true));
    setTimeout(() => scrollAndHighlight(false), 80);
  }

  function renderCollapsibleDepList<T>(
    container: HTMLElement | null,
    items: T[],
    renderItem: (item: T) => Node,
    limit = 6,
  ): void {
    if (!container) return;
    container.innerHTML = '';
    let expanded = false;
    const draw = (): void => {
      container.innerHTML = '';
      const visible = expanded ? items : items.slice(0, limit);
      for (const item of visible) {
        if (container.childNodes.length > 0) {
          container.appendChild(document.createTextNode(', '));
        }
        container.appendChild(renderItem(item));
      }
      if (items.length > limit) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'dep-toggle-btn';
        toggle.textContent = expanded
          ? t('detail.depCollapse')
          : t('detail.depExpandAll', { count: items.length });
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          expanded = !expanded;
          draw();
        });
        container.appendChild(document.createTextNode(' '));
        container.appendChild(toggle);
      }
    };
    draw();
  }

  function updateDetailPanel(opts?: { deferModpage?: boolean }): void {
    const detailPanel = deps.getDetailPanel();
    const detailContent = deps.getDetailContent();
    const placeholder = detailPanel?.querySelector('.detail-placeholder');
    const selectedMod = deps.getSelectedMod();

    if (!selectedMod) {
      placeholder?.classList.remove('hidden');
      detailContent?.classList.add('hidden');
      if (detailNoteInput) detailNoteInput.value = '';
      syncModpageState(opts);
      return;
    }

    placeholder?.classList.add('hidden');
    detailContent?.classList.remove('hidden');

    const detailImage = document.getElementById('detail-image') as HTMLImageElement | null;
    if (detailImage) {
      if (selectedMod.imagePath) {
        const imagePath = selectedMod.imagePath;
        const tauri = (window as unknown as { __TAURI__?: { core?: { convertFileSrc?: (p: string) => string } } })
          .__TAURI__;
        const toSrc = tauri?.core?.convertFileSrc;
        const api = getApi();
        const allowAssetFile = api.allowAssetFile as ((p: string) => Promise<unknown>) | undefined;
        const applyImage = (): void => {
          if (deps.getSelectedMod()?.imagePath !== imagePath || !toSrc) return;
          detailImage.src = toSrc(imagePath);
        };
        if (toSrc && allowAssetFile) {
          allowAssetFile(imagePath).then(applyImage, applyImage);
        } else if (toSrc) {
          applyImage();
        } else {
          detailImage.src = 'file:///' + imagePath.replace(/\\/g, '/');
        }
        detailImage.classList.remove('hidden');
      } else {
        detailImage.classList.add('hidden');
        detailImage.src = '';
      }
    }

    syncModpageState(opts);

    const setText = (id: string, text: string): void => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    setText('detail-name', selectedMod.displayName || selectedMod.filename);
    setText('detail-author', selectedMod.author || t('detail.unknown'));
    setText('detail-version', String(selectedMod.version || t('detail.na')));
    setText(
      'detail-source',
      selectedMod.source === 'steam' ? t('detail.sourceStream') : t('detail.sourceLocal'),
    );
    setText('detail-path', selectedMod.filePath || '');
    setText('detail-desc', selectedMod.description || t('detail.noDescription'));

    if (detailNoteInput) {
      const savedNote = deps.getModNotes()[selectedMod.filename] || '';
      detailNoteInput.value = savedNote;
      selectedMod.__noteShown = Boolean(savedNote.trim());
    }

    renderDetailBackBar();

    const renderDepSpan = (depName: string): HTMLSpanElement => {
      const targetMod = resolveInstalledModByDep(depName);
      const span = document.createElement('span');
      span.textContent = depName;
      if (!targetMod) {
        span.className = 'dep-missing';
        span.title = t('deps.notInstalledTooltip');
      } else {
        span.className = 'dep-link' + (targetMod.active ? '' : ' dep-inactive');
        span.title = targetMod.displayName || targetMod.filename;
        span.addEventListener('click', () => locateAndSelectMod(targetMod, true));
      }
      return span;
    };

    const sortDepsProblemFirst = (list: string[]): string[] =>
      [...list].sort((a, b) => {
        const ma = resolveInstalledModByDep(a);
        const mb = resolveInstalledModByDep(b);
        const sa = !ma ? 0 : !ma.active ? 1 : 2;
        const sb = !mb ? 0 : !mb.active ? 1 : 2;
        return sa - sb;
      });

    const depsRow = document.getElementById('detail-deps-row');
    const depsEl = document.getElementById('detail-deps');
    if (selectedMod.dependencies && selectedMod.dependencies.length > 0) {
      depsRow?.classList.remove('hidden');
      renderCollapsibleDepList(depsEl, sortDepsProblemFirst(selectedMod.dependencies), renderDepSpan);
    } else {
      depsRow?.classList.add('hidden');
    }

    const refsRow = document.getElementById('detail-refs-row');
    const refsEl = document.getElementById('detail-refs');
    if (selectedMod.references && selectedMod.references.length > 0) {
      refsRow?.classList.remove('hidden');
      renderCollapsibleDepList(refsEl, sortDepsProblemFirst(selectedMod.references), renderDepSpan);
    } else {
      refsRow?.classList.add('hidden');
    }

    const allDeps = (selectedMod.dependencies || []).concat(selectedMod.references || []);
    const missingDeps = allDeps.filter((dep) => !deps.isDepInstalled(dep));
    const missingRow = document.getElementById('detail-missing-row');
    const missingEl = document.getElementById('detail-missing');
    if (missingDeps.length > 0) {
      missingRow?.classList.remove('hidden');
      renderCollapsibleDepList(missingEl, missingDeps, (dep) => {
        const targetMod = resolveInstalledModByDep(dep);
        const span = document.createElement('span');
        span.textContent = dep;
        if (targetMod) {
          span.className = 'dep-link dep-missing-clickable';
          span.title = targetMod.displayName || targetMod.filename;
          span.addEventListener('click', () => locateAndSelectMod(targetMod, true));
        } else {
          span.className = 'dep-missing';
          span.title = t('deps.notInstalledTooltip');
        }
        return span;
      });
    } else {
      missingRow?.classList.add('hidden');
    }

    const neededByRow = document.getElementById('detail-needed-by-row');
    const neededByEl = document.getElementById('detail-needed-by');
    const dependents = deps.getMods().filter((m) => {
      const mDeps = (m.dependencies || []).concat(m.references || []);
      return mDeps.some((d) => deps.findDepMod(d)?.filename === selectedMod.filename);
    });
    if (dependents.length > 0) {
      neededByRow?.classList.remove('hidden');
      const sortedDependents = [...dependents].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
      renderCollapsibleDepList(neededByEl, sortedDependents, (depMod) => {
        const span = document.createElement('span');
        span.textContent = depMod.displayName || depMod.filename;
        span.className = 'dep-link' + (depMod.active ? '' : ' dep-inactive');
        span.title = depMod.filename;
        span.addEventListener('click', () => locateAndSelectMod(depMod, true));
        return span;
      });
    } else {
      neededByRow?.classList.add('hidden');
    }

    if (tabConflicts?.classList.contains('active')) {
      deps.renderConflictsTab();
    }
  }

  return {
    syncModpageState,
    switchTab,
    switchToTabName,
    isConflictsTabActive: () => Boolean(tabConflicts?.classList.contains('active')),
    refreshPacksList,
    applyPack,
    persistNotesNow,
    clearBackStack: () => {
      detailBackStack.length = 0;
    },
    locateAndSelectMod,
    updateDetailPanel,
  };
}
