// Load Profiles & Restore Load Order Backups feature module (v1.8 TS migration, Batch 3B).

import { getCurrentLocale, t } from '../lib/i18n';
import type { AppConfig, BeepBridgeApi, CategoryItem, ModItem } from '../lib/types';

export interface LoadProfile {
  id: string;
  name: string;
  categories: CategoryItem[];
  modCategories: Record<string, string>;
  modOrders: Record<string, string[]>;
  modNotes: Record<string, string>;
  activeMods: string[] | null;
  createdAt: number;
  updatedAt: number;
}

export interface LoadOrderBackupEntry {
  name: string;
  modifiedMs: number;
  size: number;
}

export interface ProfilesDeps {
  getConfig: () => AppConfig;
  getMods: () => Array<ModItem & { order?: number }>;
  getCategories: () => CategoryItem[];
  setCategories: (next: CategoryItem[]) => void;
  getModCategories: () => Record<string, string>;
  setModCategories: (next: Record<string, string>) => void;
  getModOrders: () => Record<string, string[]>;
  setModOrders: (next: Record<string, string[]>) => void;
  getModNotes: () => Record<string, string>;
  setModNotes: (next: Record<string, string>) => void;
  getIgnoredMods: () => Set<string>;
  getUncategorizedId: () => string;
  activePrimaryMods: () => ModItem[];
  pushUndo: () => void;
  popUndo: () => void;
  clearUndo: () => void;
  updateUndoRedoButtons: () => void;
  clearConflictData: () => void;
  loadMods: () => Promise<void>;
  applyCategoriesToMods: () => void;
  sanitizeModOrders: () => void;
  syncModCategories: () => void;
  persistConfig: () => Promise<void>;
  renderColumns: () => void;
  closeDropdowns: () => void;
  showConfirmModal: (message: string, danger?: boolean) => Promise<boolean>;
  showInputModal: (message: string, defaultValue?: string) => Promise<string | null>;
  showToast: (message: string, kind?: string) => void;
  setStatus: (message: string, kind?: string) => void;
  openCollectionModal: () => void;
}

export interface ProfilesController {
  openRestoreModal: () => Promise<void>;
  closeRestoreModal: () => void;
  currentProfile: () => LoadProfile | null;
  profileSnapshot: (name: string, base?: Partial<LoadProfile>) => LoadProfile;
  loadProfileIntoWorking: (profile: LoadProfile) => void;
  applyProfileActiveMods: (profile: LoadProfile | null) => boolean;
  applyActiveProfileAfterLoad: () => void;
  updateProfileLabel: () => void;
  renderProfileMenu: () => void;
  switchProfile: (id: string) => Promise<void>;
  createProfile: () => Promise<void>;
  renameProfileById: (targetId: string) => Promise<void>;
  deleteProfileById: (targetId: string) => Promise<void>;
  initProfiles: () => Promise<void>;
}

function cloneJson<T>(value: T): T {
  return value == null ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function getApi(): BeepBridgeApi | undefined {
  return (window as unknown as { api?: BeepBridgeApi }).api;
}

function getProfilesMap(config: AppConfig): Record<string, LoadProfile> | undefined {
  const raw = config.profiles;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, LoadProfile>;
  }
  return undefined;
}

function getActiveProfileId(config: AppConfig): string | undefined {
  return typeof config.activeProfileId === 'string' ? config.activeProfileId : undefined;
}

function formatBackupTime(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString();
}

export function installProfilesFeature(deps: ProfilesDeps): ProfilesController {
  const restoreModal = document.getElementById('restore-modal');
  const restoreList = document.getElementById('restore-list');

  let openProfileActionId: string | null = null;
  let editingProfileId: string | null = null;
  let profileBusy = false;

  function currentProfile(): LoadProfile | null {
    const cfg = deps.getConfig();
    const map = getProfilesMap(cfg);
    const activeId = getActiveProfileId(cfg);
    return map && activeId ? map[activeId] || null : null;
  }

  function profileSnapshot(name: string, base: Partial<LoadProfile> = {}): LoadProfile {
    const mods = deps.getMods();
    return {
      id: base.id || '',
      name,
      categories: cloneJson(deps.getCategories()),
      modCategories: { ...deps.getModCategories() },
      modOrders: cloneJson(deps.getModOrders()),
      modNotes: { ...deps.getModNotes() },
      activeMods:
        mods.length > 0
          ? deps.activePrimaryMods().map((m) => m.filename)
          : Array.isArray(base.activeMods)
            ? base.activeMods
            : null,
      createdAt: base.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
  }

  function loadProfileIntoWorking(profile: LoadProfile): void {
    deps.setCategories(cloneJson(profile.categories || []));
    deps.setModCategories({ ...(profile.modCategories || {}) });
    deps.setModOrders(cloneJson(profile.modOrders || {}));
    deps.setModNotes({ ...(profile.modNotes || {}) });
  }

  function applyProfileActiveMods(profile: LoadProfile | null): boolean {
    const mods = deps.getMods();
    if (!profile || !Array.isArray(profile.activeMods) || mods.length === 0) return false;
    const activeSet = new Set(profile.activeMods);
    const ignoredMods = deps.getIgnoredMods();
    for (const mod of mods) {
      mod.active = activeSet.has(mod.filename) && !ignoredMods.has(mod.filename);
    }
    return true;
  }

  function applyActiveProfileAfterLoad(): void {
    const profile = currentProfile();
    if (!profile) return;
    const mods = deps.getMods();
    if (Array.isArray(profile.activeMods)) {
      applyProfileActiveMods(profile);
    } else if (mods.length > 0) {
      profile.activeMods = mods.filter((m) => m.active && !m.shadowed).map((m) => m.filename);
    }
  }

  function updateProfileLabel(): void {
    const profile = currentProfile();
    const label = document.getElementById('profile-name');
    if (label) label.textContent = profile ? profile.name : '';
    const button = document.getElementById('profile-menu-btn');
    if (button) {
      const title = profile ? t('profiles.tooltipName', { name: profile.name }) : t('profiles.tooltip');
      button.title = title;
      button.setAttribute('aria-label', title);
    }
  }

  function closeRestoreModal(): void {
    restoreModal?.classList.add('hidden');
  }

  function renderRestoreList(backups: LoadOrderBackupEntry[]): void {
    if (!restoreList) return;
    restoreList.textContent = '';
    if (backups.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'health-empty';
      empty.textContent = t('restore.empty');
      restoreList.appendChild(empty);
      return;
    }
    for (const backup of backups) {
      const row = document.createElement('div');
      row.className = 'health-row';
      const main = document.createElement('div');
      main.className = 'health-row-main';
      const label = document.createElement('div');
      label.className = 'health-row-label';
      label.textContent =
        backup.name === 'mods.cfg.backup' ? t('restore.legacy') : formatBackupTime(backup.modifiedMs);
      const sub = document.createElement('div');
      sub.className = 'health-row-sub';
      sub.textContent = `${backup.name} · ${Math.max(1, Math.round(backup.size / 1024))} KB`;
      main.append(label, sub);
      row.appendChild(main);

      const button = document.createElement('button');
      button.className = 'btn btn-small health-action';
      button.textContent = t('restore.restore');
      button.addEventListener('click', async () => {
        const confirmed = await deps.showConfirmModal(t('restore.confirm'), true);
        if (!confirmed) return;
        button.disabled = true;
        try {
          deps.pushUndo();
          const api = getApi();
          const gamePath = String(deps.getConfig().gamePath || '');
          const result = (await api?.restoreLoadOrderBackup({
            gamePath,
            name: backup.name,
          })) as { success?: boolean; error?: string; backupError?: string } | undefined;
          if (!result?.success) {
            deps.popUndo();
            deps.updateUndoRedoButtons();
            deps.setStatus(t('status.restoreError', { error: result?.error || '' }), 'error');
            button.disabled = false;
            return;
          }
          closeRestoreModal();
          const activeProfile = currentProfile();
          if (activeProfile) activeProfile.activeMods = null;
          await deps.loadMods();

          const UNCATEGORIZED = deps.getUncategorizedId();
          const categories = deps.getCategories();
          const mods = deps.getMods();
          const modOrders = deps.getModOrders();
          const allCatIds = new Set([...categories.map((c) => c.id), UNCATEGORIZED]);
          for (const catId of allCatIds) {
            const catMods = mods.filter((m) => (m.category || UNCATEGORIZED) === catId && !m.shadowed);
            const existingList = modOrders[catId] || [];
            const existingIdx = new Map(existingList.map((fn, idx) => [fn, idx]));
            const activeModsSorted = catMods
              .filter((m) => (m.order ?? -1) >= 0)
              .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
              .map((m) => m.filename);
            const activeSet = new Set(activeModsSorted);
            const inactiveSorted = catMods
              .filter((m) => !activeSet.has(m.filename))
              .sort((a, b) => {
                const ai = existingIdx.has(a.filename)
                  ? (existingIdx.get(a.filename) ?? Number.MAX_SAFE_INTEGER)
                  : Number.MAX_SAFE_INTEGER;
                const bi = existingIdx.has(b.filename)
                  ? (existingIdx.get(b.filename) ?? Number.MAX_SAFE_INTEGER)
                  : Number.MAX_SAFE_INTEGER;
                if (ai !== bi) return ai - bi;
                return (a.displayName || a.filename).localeCompare(b.displayName || b.filename);
              })
              .map((m) => m.filename);
            modOrders[catId] = [...activeModsSorted, ...inactiveSorted];
          }
          deps.sanitizeModOrders();
          deps.syncModCategories();
          await deps.persistConfig();
          deps.renderColumns();
          if (result.backupError) {
            deps.showToast(t('status.backupFailed', { error: result.backupError }), 'error');
          }
          deps.setStatus(t('status.loadOrderRestored'), 'success');
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          deps.setStatus(t('status.restoreError', { error: message }), 'error');
          button.disabled = false;
        }
      });
      row.appendChild(button);
      restoreList.appendChild(row);
    }
  }

  async function openRestoreModal(): Promise<void> {
    if (!restoreModal || !restoreList) return;
    restoreModal.classList.remove('hidden');
    restoreList.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'health-empty';
    loading.textContent = t('restore.loading');
    restoreList.appendChild(loading);
    try {
      const gamePath = String(deps.getConfig().gamePath || '');
      const result = (await getApi()?.listLoadOrderBackups(gamePath)) as
        | { backups?: LoadOrderBackupEntry[] }
        | undefined;
      renderRestoreList(result?.backups || []);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      restoreList.textContent = '';
      const error = document.createElement('div');
      error.className = 'health-empty';
      error.textContent = t('status.restoreError', { error: message });
      restoreList.appendChild(error);
    }
  }

  async function commitInlineProfileRename(targetId: string, rawName: string): Promise<void> {
    const profiles = getProfilesMap(deps.getConfig());
    const profile = profiles?.[targetId];
    editingProfileId = null;
    openProfileActionId = null;
    if (!profile) {
      renderProfileMenu();
      return;
    }
    const trimmed = String(rawName || '').trim();
    if (!trimmed || trimmed === profile.name) {
      renderProfileMenu();
      return;
    }
    profile.name = trimmed;
    await deps.persistConfig();
    updateProfileLabel();
    renderProfileMenu();
    deps.setStatus(t('status.profileRenamed', { name: trimmed }), 'success');
  }

  async function switchProfile(id: string): Promise<void> {
    deps.closeDropdowns();
    if (profileBusy) return;
    const cfg = deps.getConfig();
    const profiles = getProfilesMap(cfg);
    if (!profiles || !profiles[id] || id === getActiveProfileId(cfg)) return;
    profileBusy = true;
    try {
      await deps.persistConfig();
      cfg.activeProfileId = id;
      const profile = profiles[id];
      loadProfileIntoWorking(profile);
      deps.applyCategoriesToMods();
      applyProfileActiveMods(profile);
      deps.sanitizeModOrders();
      deps.clearUndo();
      deps.clearConflictData();
      await deps.persistConfig();
      updateProfileLabel();
      deps.renderColumns();
      deps.setStatus(t('status.profileSwitched', { name: profile.name }), 'success');
    } finally {
      profileBusy = false;
    }
  }

  async function createProfile(): Promise<void> {
    deps.closeDropdowns();
    const cfg = deps.getConfig();
    const profiles = getProfilesMap(cfg) || {};
    cfg.profiles = profiles;
    const suggested = t('profiles.defaultName', {
      count: Object.keys(profiles).length + 1,
    });
    const name = await deps.showInputModal(t('profiles.namePrompt'), suggested);
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    await deps.persistConfig();
    const id = `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    profiles[id] = profileSnapshot(trimmed, { id });
    cfg.activeProfileId = id;
    deps.clearUndo();
    await deps.persistConfig();
    updateProfileLabel();
    deps.renderColumns();
    deps.setStatus(t('status.profileCreated', { name: trimmed }), 'success');
  }

  async function renameProfileById(targetId: string): Promise<void> {
    deps.closeDropdowns();
    const profiles = getProfilesMap(deps.getConfig());
    const profile = profiles?.[targetId];
    if (!profile) return;
    const name = await deps.showInputModal(t('profiles.renamePrompt'), profile.name);
    const trimmed = (name || '').trim();
    if (!trimmed || trimmed === profile.name) return;
    profile.name = trimmed;
    await deps.persistConfig();
    updateProfileLabel();
    deps.setStatus(t('status.profileRenamed', { name: trimmed }), 'success');
  }

  async function deleteProfileById(targetId: string): Promise<void> {
    deps.closeDropdowns();
    const cfg = deps.getConfig();
    const profiles = getProfilesMap(cfg);
    const profile = profiles?.[targetId];
    if (!profiles || !profile) return;
    if (Object.keys(profiles).length <= 1) {
      deps.setStatus(t('status.profileLast'), 'error');
      return;
    }
    const confirmed = await deps.showConfirmModal(t('profiles.deleteConfirm', { name: profile.name }), true);
    if (!confirmed) return;
    const deletingActive = targetId === getActiveProfileId(cfg);
    delete profiles[targetId];
    if (deletingActive) {
      const nextId = Object.keys(profiles)[0];
      cfg.activeProfileId = nextId;
      const nextProfile = profiles[nextId];
      if (nextProfile) {
        loadProfileIntoWorking(nextProfile);
        deps.applyCategoriesToMods();
        applyProfileActiveMods(nextProfile);
        deps.sanitizeModOrders();
      }
      deps.clearUndo();
      deps.clearConflictData();
    }
    await deps.persistConfig();
    updateProfileLabel();
    deps.renderColumns();
    deps.setStatus(t('status.profileDeleted', { name: profile.name }), 'success');
  }

  function renderProfileMenu(): void {
    const list = document.getElementById('profile-list');
    const cfg = deps.getConfig();
    const profiles = getProfilesMap(cfg);
    if (!list || !profiles) return;
    list.innerHTML = '';
    const entries = Object.values(profiles).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const canDelete = entries.length > 1;
    const renameLabel = t('profiles.rename').replace(/[…\.]+$/g, '');
    const deleteLabel = t('profiles.delete');
    const activeId = getActiveProfileId(cfg);

    for (const profile of entries) {
      const wrap = document.createElement('div');
      wrap.className = 'profile-row-wrap';

      const row = document.createElement('div');
      row.className = 'profile-row';
      const active = profile.id === activeId;

      if (editingProfileId === profile.id) {
        const editBox = document.createElement('div');
        editBox.className = 'profile-inline-edit';
        editBox.addEventListener('click', (e) => e.stopPropagation());

        const check = document.createElement('span');
        check.className = 'profile-check';
        check.textContent = active ? '\u2713' : '';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'profile-rename-input';
        input.value = profile.name;
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            void commitInlineProfileRename(profile.id, input.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            editingProfileId = null;
            renderProfileMenu();
          }
        });

        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'profile-inline-btn ok';
        okBtn.textContent = '\u2713';
        okBtn.title = renameLabel;
        okBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void commitInlineProfileRename(profile.id, input.value);
        });

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'profile-inline-btn';
        cancelBtn.textContent = '\u2715';
        cancelBtn.title = t('modal.cancel');
        cancelBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          editingProfileId = null;
          renderProfileMenu();
        });

        editBox.append(check, input, okBtn, cancelBtn);
        row.appendChild(editBox);
        wrap.appendChild(row);
        list.appendChild(wrap);

        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        continue;
      }

      const item = document.createElement('button');
      item.className = 'dropdown-item profile-item' + (active ? ' active' : '');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', active ? 'true' : 'false');
      const check = document.createElement('span');
      check.className = 'profile-check';
      check.textContent = active ? '\u2713' : '';
      const name = document.createElement('span');
      name.className = 'profile-item-name';
      name.textContent = profile.name;
      item.append(check, name);
      item.addEventListener('click', () => {
        openProfileActionId = null;
        editingProfileId = null;
        void switchProfile(profile.id);
      });

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'profile-more-btn' + (openProfileActionId === profile.id ? ' open' : '');
      moreBtn.textContent = '⋯';
      moreBtn.title = `${renameLabel} / ${deleteLabel}`;
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingProfileId = null;
        openProfileActionId = openProfileActionId === profile.id ? null : profile.id;
        renderProfileMenu();
      });

      row.append(item, moreBtn);
      wrap.appendChild(row);

      if (openProfileActionId === profile.id) {
        const actionsBar = document.createElement('div');
        actionsBar.className = 'profile-row-actions';
        const ren = document.createElement('button');
        ren.type = 'button';
        ren.className = 'profile-row-action';
        ren.textContent = renameLabel;
        ren.addEventListener('click', (e) => {
          e.stopPropagation();
          openProfileActionId = null;
          editingProfileId = profile.id;
          renderProfileMenu();
        });
        actionsBar.appendChild(ren);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'profile-row-action danger';
        del.textContent = deleteLabel;
        if (!canDelete) {
          del.disabled = true;
          del.title = getCurrentLocale().startsWith('zh')
            ? '至少保留一个档案'
            : 'At least one profile must remain';
        } else {
          del.addEventListener('click', (e) => {
            e.stopPropagation();
            openProfileActionId = null;
            editingProfileId = null;
            void deleteProfileById(profile.id);
          });
        }
        actionsBar.appendChild(del);
        wrap.appendChild(actionsBar);
      }

      list.appendChild(wrap);
    }
  }

  async function initProfiles(): Promise<void> {
    const cfg = deps.getConfig();
    const existing = getProfilesMap(cfg);
    const hasProfiles = existing && Object.keys(existing).length > 0;

    if (!hasProfiles) {
      const id = 'p-default';
      cfg.profiles = { [id]: profileSnapshot('Default', { id }) };
      cfg.activeProfileId = id;
      await deps.persistConfig();
      updateProfileLabel();
      return;
    }

    const activeId = getActiveProfileId(cfg);
    if (!activeId || !existing[activeId]) {
      cfg.activeProfileId = Object.keys(existing)[0];
    }
    const resolvedId = getActiveProfileId(cfg)!;
    loadProfileIntoWorking(existing[resolvedId]);
    updateProfileLabel();
  }

  document.getElementById('restore-backup-btn')?.addEventListener('click', () => void openRestoreModal());
  document.getElementById('restore-cancel-btn')?.addEventListener('click', closeRestoreModal);
  restoreModal?.addEventListener('click', (e) => {
    if (e.target === restoreModal) closeRestoreModal();
  });

  document.getElementById('profile-new-btn')?.addEventListener('click', () => void createProfile());
  document.getElementById('profile-import-collection-btn')?.addEventListener('click', () => {
    deps.openCollectionModal();
  });

  return {
    openRestoreModal,
    closeRestoreModal,
    currentProfile,
    profileSnapshot,
    loadProfileIntoWorking,
    applyProfileActiveMods,
    applyActiveProfileAfterLoad,
    updateProfileLabel,
    renderProfileMenu,
    switchProfile,
    createProfile,
    renameProfileById,
    deleteProfileById,
    initProfiles,
  };
}
