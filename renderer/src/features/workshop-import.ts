// Steam Workshop Collection Import feature module (v1.8 TS migration, Batch 3B).

import { getCurrentLocale, t } from '../lib/i18n';
import { normalizeSearchText } from '../lib/selection';
import type { AppConfig, BeepBridgeApi, CategoryItem, ModItem } from '../lib/types';
import type { LoadProfile } from './profiles';

export interface CollectionModItem {
  workshopId: string;
  title: string;
  url?: string;
  tags?: string[];
  fileSize?: number;
  timeUpdated?: number;
  subscriptions?: number;
}

export interface SteamCollectionResponse {
  ok: boolean;
  collectionId?: string;
  title?: string;
  url?: string;
  timeUpdated?: number;
  items?: CollectionModItem[];
  errorCode?: string;
  errorDetail?: string;
  error?: string;
}

export interface UgcActionResponse {
  ok?: boolean;
  submittedIds?: string[];
  elapsedMs?: number;
  errorCode?: string;
  error?: string;
  message?: string;
}

export interface DefaultCategoryDef {
  name: string;
  color: string;
}

export interface WorkshopImportDeps {
  getConfig: () => AppConfig;
  getMods: () => ModItem[];
  getCategories: () => CategoryItem[];
  getModCategories: () => Record<string, string>;
  getDefaultCategories: () => DefaultCategoryDef[];
  getUncategorizedId: () => string;
  getWorkshopId: (mod: ModItem) => string | null | undefined;
  generateId: () => string;
  normalizeKey: (value: string) => string;
  loadMods: () => Promise<void>;
  persistConfig: () => Promise<void>;
  loadProfileIntoWorking: (profile: LoadProfile) => void;
  applyCategoriesToMods: () => void;
  applyProfileActiveMods: (profile: LoadProfile | null) => boolean;
  sanitizeModOrders: () => void;
  clearUndo: () => void;
  clearConflictData: () => void;
  setActiveOnlyFilter: (value: boolean) => void;
  updateProfileLabel: () => void;
  renderColumns: () => void;
  pushUndo: () => void;
  setModActive: (filename: string, active: boolean) => void;
  closeDropdowns: () => void;
  setStatus: (message: string, kind?: string) => void;
}

export interface WorkshopImportController {
  open: () => void;
  close: () => void;
  formatUgcError: (res: UgcActionResponse | null | undefined) => string;
}

function getApi(): BeepBridgeApi | undefined {
  return (window as unknown as { api?: BeepBridgeApi }).api;
}

export function formatUgcError(res: UgcActionResponse | null | undefined): string {
  if (!res) return t('common.unknownError');
  switch (res.errorCode) {
    case 'steam_api_not_found':
      return t('collection.ugcErrApiNotFound');
    case 'steam_api_load_failed':
      return t('collection.ugcErrApiLoadFailed', { detail: res.message || res.error || t('common.unknownError') });
    case 'steam_init_failed':
      return t('collection.ugcErrInitFailed');
    case 'ugc_interface_failed':
      return t('collection.ugcErrInterfaceFailed');
    default:
      return res.error || res.message || t('common.unknownError');
  }
}

function formatBytesHuman(bytes: number | undefined): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUnixDate(ts: number | undefined): string {
  const n = Number(ts) || 0;
  if (n <= 0) return '';
  const d = new Date(n * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Only zh/ja/ko count subscriptions in myriads (万/만); every other shipped
// locale counts in thousands. Deciding by comparing the subsWan template
// against the English '{val}0k' string let de/ru/pl/tr through — their
// translated '{val}0 Tsd.'-style templates differ from English, so the
// myriad branch rendered e.g. 50000 as '5.00 Tsd.' (ten times too small).
const MYRIAD_LOCALES = new Set(['zh', 'ja', 'ko']);

export function formatSubsCount(n: number | undefined): string {
  const v = Number(n) || 0;
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v >= 10000 && MYRIAD_LOCALES.has(getCurrentLocale())) {
    return t('collection.subsWan', { val: (v / 10000).toFixed(1) });
  }
  if (v >= 1000) return t('collection.subsK', { val: (v / 1000).toFixed(1) });
  return String(v);
}

function formatCollectionError(res: SteamCollectionResponse | null | undefined): string {
  if (!res) return t('collection.fetchFailed');
  switch (res.errorCode) {
    case 'invalid_url':
      return t('collection.errInvalidUrl');
    case 'not_found_or_private':
      return t('collection.errNotFoundOrPrivate');
    case 'empty_collection':
      return t('collection.errEmpty');
    case 'request_failed':
      return t('collection.errRequestFailed', { detail: res.errorDetail || res.error || t('common.unknownError') });
    case 'invalid_response':
      return t('collection.errInvalidResponse', { detail: res.errorDetail || res.error || t('common.unknownError') });
    default:
      return res.error || t('collection.fetchFailed');
  }
}

export function installWorkshopImportFeature(deps: WorkshopImportDeps): WorkshopImportController {
  const collectionModal = document.getElementById('collection-modal');
  const collectionUrlInput = document.getElementById('collection-url-input') as HTMLInputElement | null;
  const collectionFetchBtn = document.getElementById('collection-fetch-btn') as HTMLButtonElement | null;
  const collectionResultEl = document.getElementById('collection-result');

  let fetchedCollection: SteamCollectionResponse | null = null;
  let fetchingCollection = false;
  let collectionFilter: 'all' | 'missing' | 'installed' = 'all';
  let collectionSearchQuery = '';
  let collectionApplyMode: 'standard' | 'linear' = 'standard';

  function open(): void {
    deps.closeDropdowns();
    if (collectionResultEl && !fetchedCollection) {
      collectionResultEl.innerHTML = `<div class="health-row health-row-more">${t('collection.hint')}</div>`;
    }
    collectionModal?.classList.remove('hidden');
    collectionUrlInput?.focus();
  }

  function close(): void {
    collectionModal?.classList.add('hidden');
  }

  function buildLocalWorkshopMap(): Map<string, ModItem> {
    const map = new Map<string, ModItem>();
    for (const m of deps.getMods()) {
      if (m.shadowed) continue;
      const wid = deps.getWorkshopId(m);
      if (wid && !map.has(wid)) {
        map.set(wid, m);
      }
    }
    return map;
  }

  async function applyCollectionAsNewProfile(
    installedList: Array<{ item: CollectionModItem; mod: ModItem }>,
  ): Promise<void> {
    if (!installedList.length) return;
    const baseName = (fetchedCollection?.title || 'Steam Collection').slice(0, 48).trim();
    await deps.persistConfig();
    const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const activeSet = new Set(installedList.map((x) => x.mod.filename));
    const orderedFilenames: string[] = [];
    const seen = new Set<string>();
    for (const x of installedList) {
      const fn = x.mod.filename;
      if (seen.has(fn)) continue;
      seen.add(fn);
      orderedFilenames.push(fn);
    }
    const now = Date.now();

    let newCategories: Array<CategoryItem & { order?: number }> = [];
    const newModCategories: Record<string, string> = {};
    const newModOrders: Record<string, string[]> = {};
    const UNCATEGORIZED = deps.getUncategorizedId();

    if (collectionApplyMode === 'linear') {
      const catId = `cat-col-${Date.now().toString(36)}`;
      newCategories = [{ id: catId, name: baseName, color: '#4ea8de', order: 0, collapsed: false }];
      for (const fn of orderedFilenames) newModCategories[fn] = catId;
      newModOrders[catId] = orderedFilenames;
    } else {
      newCategories = deps.getDefaultCategories().map((def, i) => ({
        id: deps.generateId(),
        name: def.name,
        color: def.color,
        order: i,
      }));
      const stdIdByKey = new Map(newCategories.map((c) => [deps.normalizeKey(c.name), c.id]));
      const curCatNameById = new Map(deps.getCategories().map((c) => [c.id, deps.normalizeKey(c.name)]));
      const curModCategories = deps.getModCategories();
      const uncatColOrder: string[] = [];

      for (const fn of orderedFilenames) {
        const oldCatId = curModCategories[fn];
        const oldCatKey = oldCatId ? curCatNameById.get(oldCatId) : null;
        const mappedStdId = oldCatKey ? stdIdByKey.get(oldCatKey) : null;
        if (mappedStdId) {
          newModCategories[fn] = mappedStdId;
          if (!newModOrders[mappedStdId]) newModOrders[mappedStdId] = [];
          newModOrders[mappedStdId].push(fn);
        } else {
          uncatColOrder.push(fn);
        }
      }
      if (uncatColOrder.length > 0) {
        newModOrders[UNCATEGORIZED] = uncatColOrder;
      }
    }

    const cfg = deps.getConfig();
    const profiles = (cfg.profiles as Record<string, LoadProfile> | undefined) || {};
    cfg.profiles = profiles;
    const newProfile: LoadProfile = {
      id,
      name: baseName,
      categories: newCategories,
      modCategories: newModCategories,
      modOrders: newModOrders,
      modNotes: {},
      activeMods: Array.from(activeSet),
      createdAt: now,
      updatedAt: now,
    };
    profiles[id] = newProfile;
    cfg.activeProfileId = id;
    deps.loadProfileIntoWorking(newProfile);
    deps.applyCategoriesToMods();
    deps.applyProfileActiveMods(newProfile);
    deps.sanitizeModOrders();
    deps.clearUndo();
    deps.clearConflictData();
    deps.setActiveOnlyFilter(true);
    await deps.persistConfig();
    deps.updateProfileLabel();
    deps.renderColumns();
    close();
    deps.setStatus(t('collection.appliedNewProfile', { name: baseName, count: installedList.length }), 'success');
  }

  async function enableCollectionInCurrentProfile(
    installedList: Array<{ item: CollectionModItem; mod: ModItem }>,
  ): Promise<void> {
    if (!installedList.length) return;
    deps.pushUndo();
    for (const x of installedList) {
      deps.setModActive(x.mod.filename, true);
    }
    await deps.persistConfig();
    deps.renderColumns();
    close();
    deps.setStatus(t('collection.enabledCurrent', { count: installedList.length }), 'success');
  }

  function renderCollectionResult(): void {
    if (!collectionResultEl) return;
    collectionResultEl.innerHTML = '';

    if (fetchingCollection) {
      collectionResultEl.innerHTML = `<div class="collection-empty">${t('collection.fetching')}</div>`;
      return;
    }
    if (!fetchedCollection) {
      collectionResultEl.innerHTML = `<div class="collection-empty">${t('collection.hint')}</div>`;
      return;
    }
    if (!fetchedCollection.ok) {
      const err = document.createElement('div');
      err.className = 'collection-empty';
      err.textContent = formatCollectionError(fetchedCollection);
      collectionResultEl.appendChild(err);
      return;
    }

    const col = fetchedCollection;
    const localMap = buildLocalWorkshopMap();
    const items = col.items || [];
    const installed: Array<{ item: CollectionModItem; mod: ModItem }> = [];
    const missing: CollectionModItem[] = [];
    let totalBytes = 0;
    let missingBytes = 0;

    const enriched = items.map((it, idx) => {
      const localMod = localMap.get(String(it.workshopId)) || null;
      const sz = Number(it.fileSize) || 0;
      totalBytes += sz;
      if (localMod) {
        installed.push({ item: it, mod: localMod });
      } else {
        missing.push(it);
        missingBytes += sz;
      }
      return { item: it, localMod, index: idx + 1 };
    });

    const pct = items.length > 0 ? Math.round((installed.length / items.length) * 100) : 0;

    const overview = document.createElement('div');
    overview.className = 'collection-overview';

    const headerRow = document.createElement('div');
    headerRow.className = 'collection-header-row';
    const titleEl = document.createElement('div');
    titleEl.className = 'collection-title-text';
    titleEl.textContent = col.title || t('collection.defaultTitle', { id: col.collectionId || '' });
    const metaSub = document.createElement('div');
    metaSub.className = 'collection-meta-sub';
    const updatedStr = formatUnixDate(col.timeUpdated);
    metaSub.textContent = `#${col.collectionId || ''}` + (updatedStr ? ` · ${t('collection.updated', { date: updatedStr })}` : '');
    headerRow.appendChild(titleEl);
    headerRow.appendChild(metaSub);
    overview.appendChild(headerRow);

    const statsGrid = document.createElement('div');
    statsGrid.className = 'collection-stats-grid';
    const makeStat = (label: string, val: string, extraClass = ''): HTMLElement => {
      const card = document.createElement('div');
      card.className = 'collection-stat-card';
      card.innerHTML = `<span class="collection-stat-label">${label}</span><span class="collection-stat-val ${extraClass}">${val}</span>`;
      return card;
    };
    statsGrid.appendChild(makeStat(t('collection.statTotal'), `${items.length}`));
    statsGrid.appendChild(makeStat(t('collection.statInstalled'), `${installed.length} (${pct}%)`, 'is-installed'));
    statsGrid.appendChild(
      makeStat(t('collection.statMissing'), `${missing.length}`, missing.length > 0 ? 'is-missing' : 'is-installed'),
    );
    const sizeVal =
      missingBytes > 0
        ? `${formatBytesHuman(missingBytes)} / ${formatBytesHuman(totalBytes)}`
        : formatBytesHuman(totalBytes);
    statsGrid.appendChild(makeStat(t('collection.statSize'), sizeVal));
    overview.appendChild(statsGrid);

    const track = document.createElement('div');
    track.className = 'collection-progress-track';
    const fill = document.createElement('div');
    fill.className = 'collection-progress-fill';
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    overview.appendChild(track);

    if (installed.length > 0) {
      const modeBar = document.createElement('div');
      modeBar.className = 'collection-mode-bar';
      const modeLabel = document.createElement('span');
      modeLabel.className = 'collection-mode-label';
      modeLabel.textContent = t('collection.layoutLabel');
      const modeGroup = document.createElement('div');
      modeGroup.className = 'collection-mode-group';
      const modeDefs: Array<{ id: 'standard' | 'linear'; label: string }> = [
        { id: 'standard', label: t('collection.layoutStandard') },
        { id: 'linear', label: t('collection.layoutLinear') },
      ];
      for (const def of modeDefs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'collection-mode-btn' + (collectionApplyMode === def.id ? ' active' : '');
        btn.textContent = def.label;
        btn.addEventListener('click', () => {
          collectionApplyMode = def.id;
          modeGroup.querySelectorAll('.collection-mode-btn').forEach((el) => el.classList.remove('active'));
          btn.classList.add('active');
        });
        modeGroup.appendChild(btn);
      }
      modeBar.append(modeLabel, modeGroup);
      overview.appendChild(modeBar);
    }

    const actionsBar = document.createElement('div');
    actionsBar.className = 'collection-actions-bar';
    const ugcBanner = document.createElement('div');
    ugcBanner.className = 'collection-ugc-banner hidden';
    const showUgcBanner = (msg: string, isError = false): void => {
      ugcBanner.textContent = msg;
      ugcBanner.classList.toggle('is-error', isError);
      ugcBanner.classList.remove('hidden');
    };

    const api = getApi();
    const gamePath = String(deps.getConfig().gamePath || '');

    if (missing.length > 0 && typeof api?.subscribeWorkshopItems === 'function') {
      const subAllBtn = document.createElement('button');
      subAllBtn.className = 'btn btn-primary';
      subAllBtn.title = t('collection.ugcHint');
      subAllBtn.textContent = t('collection.subscribeAllMissing', { count: missing.length });
      subAllBtn.addEventListener('click', async () => {
        const ids = missing.map((x) => x.workshopId).filter(Boolean);
        if (ids.length === 0) return;
        subAllBtn.disabled = true;
        subAllBtn.textContent = t('collection.subscribing');
        try {
          const res = (await api.subscribeWorkshopItems(gamePath, ids)) as UgcActionResponse | undefined;
          if (res && res.ok) {
            const count = Array.isArray(res.submittedIds) ? res.submittedIds.length : ids.length;
            showUgcBanner(t('collection.subscribeSuccess', { count, ms: res.elapsedMs ?? 0 }), false);
            deps.setStatus(t('collection.subscribeSuccess', { count, ms: res.elapsedMs ?? 0 }));
          } else {
            const err = formatUgcError(res);
            showUgcBanner(t('collection.ugcFailed', { error: err }), true);
            deps.setStatus(t('collection.ugcFailed', { error: err }), 'error');
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          showUgcBanner(t('collection.ugcFailed', { error: message }), true);
          deps.setStatus(t('collection.ugcFailed', { error: message }), 'error');
        } finally {
          subAllBtn.disabled = false;
          subAllBtn.textContent = t('collection.subscribeAllMissing', { count: missing.length });
        }
      });
      actionsBar.appendChild(subAllBtn);
    }

    if (installed.length > 0) {
      const newProfBtn = document.createElement('button');
      newProfBtn.className = missing.length > 0 ? 'btn' : 'btn btn-primary';
      newProfBtn.textContent = `${t('collection.applyNewProfile')} (${installed.length})`;
      newProfBtn.addEventListener('click', () => void applyCollectionAsNewProfile(installed));
      actionsBar.appendChild(newProfBtn);

      const curProfBtn = document.createElement('button');
      curProfBtn.className = 'btn';
      curProfBtn.textContent = `${t('collection.enableCurrent')} (${installed.length})`;
      curProfBtn.addEventListener('click', () => void enableCollectionInCurrentProfile(installed));
      actionsBar.appendChild(curProfBtn);
    }

    if (col.url && api) {
      const colUrl = col.url;
      const steamClientBtn = document.createElement('button');
      steamClientBtn.className = 'btn';
      steamClientBtn.textContent = t('collection.openInSteam');
      steamClientBtn.addEventListener('click', () => {
        api.openExternal(`steam://openurl/${colUrl}`).catch(() => {
          api.openExternal(colUrl).catch(() => {});
        });
      });
      actionsBar.appendChild(steamClientBtn);

      const openColBtn = document.createElement('button');
      openColBtn.className = 'btn';
      openColBtn.textContent = t('collection.openPage');
      openColBtn.addEventListener('click', () => void api.openExternal(colUrl));
      actionsBar.appendChild(openColBtn);
    }

    const refreshLocalBtn = document.createElement('button');
    refreshLocalBtn.className = 'btn';
    refreshLocalBtn.textContent = t('collection.refreshLocal');
    refreshLocalBtn.addEventListener('click', async () => {
      refreshLocalBtn.disabled = true;
      refreshLocalBtn.textContent = t('collection.refreshing');
      try {
        await deps.loadMods();
      } finally {
        renderCollectionResult();
      }
    });
    actionsBar.appendChild(refreshLocalBtn);
    overview.appendChild(actionsBar);
    overview.appendChild(ugcBanner);
    collectionResultEl.appendChild(overview);

    const filterBar = document.createElement('div');
    filterBar.className = 'collection-filter-bar';

    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'collection-tabs';
    const tabDefs: Array<{ id: 'all' | 'missing' | 'installed'; label: string }> = [
      { id: 'all', label: t('collection.tabAll', { count: items.length }) },
      { id: 'missing', label: t('collection.tabMissing', { count: missing.length }) },
      { id: 'installed', label: t('collection.tabInstalled', { count: installed.length }) },
    ];

    const listWrap = document.createElement('div');
    listWrap.className = 'collection-list';

    function renderFilteredRows(): void {
      listWrap.innerHTML = '';
      const q = normalizeSearchText(collectionSearchQuery).trim();
      const filtered = enriched.filter(({ item, localMod }) => {
        if (collectionFilter === 'missing' && localMod) return false;
        if (collectionFilter === 'installed' && !localMod) return false;
        if (!q) return true;
        const hay = normalizeSearchText(
          [item.title, item.workshopId, localMod?.filename || '', ...(item.tags || [])].join(' '),
        );
        return hay.includes(q);
      });

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'collection-empty';
        empty.textContent = t('collection.noMatches');
        listWrap.appendChild(empty);
        return;
      }

      for (const { item, localMod, index } of filtered) {
        const row = document.createElement('div');
        row.className = 'collection-row';

        const idxEl = document.createElement('span');
        idxEl.className = 'collection-row-idx';
        idxEl.textContent = `${index}`;
        row.appendChild(idxEl);

        const badge = document.createElement('span');
        badge.className = `collection-badge ${localMod ? 'installed' : 'missing'}`;
        badge.textContent = localMod ? t('collection.installed') : t('collection.missing');
        row.appendChild(badge);

        const main = document.createElement('div');
        main.className = 'collection-row-main';

        const titleLine = document.createElement('div');
        titleLine.className = 'collection-row-title-line';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'collection-row-title';
        nameSpan.textContent = item.title;
        titleLine.appendChild(nameSpan);
        for (const tag of (item.tags || []).slice(0, 2)) {
          const chip = document.createElement('span');
          chip.className = 'collection-tag-chip';
          chip.textContent = tag;
          titleLine.appendChild(chip);
        }
        main.appendChild(titleLine);

        const metaLine = document.createElement('div');
        metaLine.className = 'collection-row-meta';
        const metaParts: string[] = [];
        if (localMod) metaParts.push(localMod.filename);
        metaParts.push(`#${item.workshopId}`);
        if ((item.fileSize ?? 0) > 0) metaParts.push(formatBytesHuman(item.fileSize));
        const upd = formatUnixDate(item.timeUpdated);
        if (upd) metaParts.push(t('collection.metaUpdated', { date: upd }));
        const subs = formatSubsCount(item.subscriptions);
        if (subs) metaParts.push(t('collection.metaSubs', { count: subs }));
        for (const p of metaParts) {
          const sp = document.createElement('span');
          sp.textContent = p;
          metaLine.appendChild(sp);
        }
        main.appendChild(metaLine);
        row.appendChild(main);

        const rowActions = document.createElement('div');
        rowActions.className = 'collection-row-actions';
        if (!localMod && item.workshopId && typeof api?.subscribeWorkshopItems === 'function') {
          const subBtn = document.createElement('button');
          subBtn.className = 'btn btn-primary';
          subBtn.style.padding = '4px 10px';
          subBtn.style.fontSize = '12px';
          subBtn.title = t('collection.ugcHint');
          subBtn.textContent = t('collection.subscribeOne');
          subBtn.addEventListener('click', async () => {
            subBtn.disabled = true;
            subBtn.textContent = t('collection.subscribing');
            try {
              const res = (await api.subscribeWorkshopItems(gamePath, [item.workshopId])) as
                | UgcActionResponse
                | undefined;
              if (res && res.ok) {
                subBtn.textContent = t('collection.subscribedOne');
                showUgcBanner(t('collection.subscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), false);
              } else {
                const err = formatUgcError(res);
                showUgcBanner(t('collection.ugcFailed', { error: err }), true);
                subBtn.disabled = false;
                subBtn.textContent = t('collection.subscribeOne');
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              showUgcBanner(t('collection.ugcFailed', { error: message }), true);
              subBtn.disabled = false;
              subBtn.textContent = t('collection.subscribeOne');
            }
          });
          rowActions.appendChild(subBtn);
        }
        if (localMod && item.workshopId && typeof api?.unsubscribeWorkshopItems === 'function') {
          const unsubBtn = document.createElement('button');
          unsubBtn.className = 'btn';
          unsubBtn.style.padding = '4px 10px';
          unsubBtn.style.fontSize = '12px';
          unsubBtn.textContent = t('collection.unsubscribeOne');
          unsubBtn.addEventListener('click', async () => {
            if (!confirm(t('collection.unsubscribeConfirm', { name: item.title || item.workshopId }))) return;
            unsubBtn.disabled = true;
            unsubBtn.textContent = t('collection.unsubscribing');
            try {
              const res = (await api.unsubscribeWorkshopItems(gamePath, [item.workshopId])) as
                | UgcActionResponse
                | undefined;
              if (res && res.ok) {
                unsubBtn.textContent = t('collection.unsubscribedOne');
                showUgcBanner(t('collection.unsubscribeSuccess', { count: 1, ms: res.elapsedMs ?? 0 }), false);
              } else {
                const err = formatUgcError(res);
                showUgcBanner(t('collection.ugcFailed', { error: err }), true);
                unsubBtn.disabled = false;
                unsubBtn.textContent = t('collection.unsubscribeOne');
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              showUgcBanner(t('collection.ugcFailed', { error: message }), true);
              unsubBtn.disabled = false;
              unsubBtn.textContent = t('collection.unsubscribeOne');
            }
          });
          rowActions.appendChild(unsubBtn);
        }
        if (item.url && api) {
          const itemUrl = item.url;
          const btn = document.createElement('button');
          btn.className = 'btn';
          btn.style.padding = '4px 10px';
          btn.style.fontSize = '12px';
          btn.textContent = t('collection.workshopBtn');
          btn.addEventListener('click', () => void api.openExternal(itemUrl));
          rowActions.appendChild(btn);
        }
        row.appendChild(rowActions);
        listWrap.appendChild(row);
      }
    }

    for (const td of tabDefs) {
      const tabBtn = document.createElement('button');
      tabBtn.className = `collection-tab${collectionFilter === td.id ? ' active' : ''}`;
      tabBtn.textContent = td.label;
      tabBtn.addEventListener('click', () => {
        collectionFilter = td.id;
        tabsWrap.querySelectorAll('.collection-tab').forEach((b) => b.classList.remove('active'));
        tabBtn.classList.add('active');
        renderFilteredRows();
      });
      tabsWrap.appendChild(tabBtn);
    }
    filterBar.appendChild(tabsWrap);

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'collection-search-input';
    searchInput.placeholder = t('collection.searchPlaceholder');
    searchInput.value = collectionSearchQuery;
    searchInput.addEventListener('input', () => {
      collectionSearchQuery = searchInput.value;
      renderFilteredRows();
    });
    filterBar.appendChild(searchInput);

    collectionResultEl.appendChild(filterBar);
    collectionResultEl.appendChild(listWrap);
    renderFilteredRows();
  }

  async function fetchCollection(): Promise<void> {
    const raw = (collectionUrlInput?.value || '').trim();
    const api = getApi();
    if (!raw || fetchingCollection || !api?.fetchSteamCollection) return;
    fetchingCollection = true;
    if (collectionFetchBtn) collectionFetchBtn.disabled = true;
    renderCollectionResult();
    try {
      fetchedCollection = (await api.fetchSteamCollection(raw)) as SteamCollectionResponse;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      fetchedCollection = { ok: false, error: message };
    } finally {
      fetchingCollection = false;
      if (collectionFetchBtn) collectionFetchBtn.disabled = false;
      renderCollectionResult();
    }
  }

  collectionFetchBtn?.addEventListener('click', () => void fetchCollection());
  collectionUrlInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void fetchCollection();
  });
  document.getElementById('collection-close-btn')?.addEventListener('click', close);
  collectionModal?.addEventListener('click', (e) => {
    if (e.target === collectionModal) close();
  });

  return { open, close, formatUgcError };
}
