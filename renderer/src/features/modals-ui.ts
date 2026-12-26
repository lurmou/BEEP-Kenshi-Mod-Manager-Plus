// Shared Modals, Busy Guard, Toolbar Dropdowns, Toggles, Panel Resizing & Drag Auto-Scroll
// Extracted from renderer/app.js (Batch 3G)

import { t } from '../lib/i18n';
import type { CategoryItem, ModFacet, ModItem } from '../lib/types';

export interface ConfirmModalOptions {
  confirmLabel?: string;
  cancelLabel?: string;
  extraLabel?: string;
  extraDanger?: boolean;
}

export async function withBusyButton<T>(
  btn: HTMLButtonElement | null | undefined,
  fn: () => Promise<T> | T,
): Promise<T | undefined> {
  if (btn && btn.dataset.busyLock === '1') return undefined;
  if (btn) {
    btn.dataset.busyLock = '1';
    btn.disabled = true;
  }
  try {
    return await fn();
  } finally {
    if (btn) {
      delete btn.dataset.busyLock;
      btn.disabled = false;
    }
  }
}

// showInputModal and showConfirmModal share one DOM overlay (same title,
// input, and OK/cancel buttons). Opening one while the other is up — e.g.
// the window close guard firing while a rename input is open — overwrites
// the title, hides the input, and stacks a second set of click listeners on
// the same buttons, so one click resolves BOTH promises: the rename is
// submitted and the app saves-and-exits on a single confirmation the user
// only saw once. Serialize them: a later modal opens only after the
// current one settles. A rejected modal must not jam the queue.
let sharedModalTail: Promise<void> = Promise.resolve();

export function enqueueSharedModal<T>(open: () => Promise<T>): Promise<T> {
  const run = sharedModalTail.then(open, open);
  sharedModalTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function showInputModal(title: string, defaultValue?: string): Promise<string | null> {
  return enqueueSharedModal(() => openInputModal(title, defaultValue));
}

function openInputModal(title: string, defaultValue?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const overlay = document.getElementById('input-modal');
    const input = document.getElementById('input-modal-input') as HTMLInputElement | null;
    const okBtn = document.getElementById('input-modal-ok');
    const cancelBtn = document.getElementById('input-modal-cancel');
    const titleEl = document.getElementById('input-modal-title');
    if (!overlay || !input || !okBtn || !cancelBtn || !titleEl) {
      resolve(null);
      return;
    }
    const prevFocus = document.activeElement as HTMLElement | null;

    titleEl.textContent = title;
    input.value = defaultValue || '';
    overlay.classList.remove('hidden');
    input.focus();
    input.select();

    function cleanup(): void {
      overlay!.classList.add('hidden');
      okBtn!.removeEventListener('click', onOk);
      cancelBtn!.removeEventListener('click', onCancel);
      input!.removeEventListener('keydown', onInputKey);
      overlay!.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onDocKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    }

    function onOk(): void {
      cleanup();
      resolve(input!.value);
    }

    function onCancel(): void {
      cleanup();
      resolve(null);
    }

    function onBackdrop(e: MouseEvent): void {
      if (e.target === overlay) onCancel();
    }

    function onInputKey(e: KeyboardEvent): void {
      if (e.key === 'Enter') onOk();
    }

    function onDocKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('keydown', onInputKey);
    overlay.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onDocKey);
  });
}

export function showConfirmModal(
  title: string,
  danger = false,
  opts: ConfirmModalOptions | null = null,
): Promise<boolean | 'extra'> {
  return enqueueSharedModal(() => openConfirmModal(title, danger, opts));
}

function openConfirmModal(
  title: string,
  danger = false,
  opts: ConfirmModalOptions | null = null,
): Promise<boolean | 'extra'> {
  return new Promise((resolve) => {
    const overlay = document.getElementById('input-modal');
    const input = document.getElementById('input-modal-input') as HTMLInputElement | null;
    const okBtn = document.getElementById('input-modal-ok') as HTMLButtonElement | null;
    const cancelBtn = document.getElementById('input-modal-cancel') as HTMLButtonElement | null;
    const extraBtn = document.getElementById('input-modal-extra') as HTMLButtonElement | null;
    const titleEl = document.getElementById('input-modal-title');
    if (!overlay || !input || !okBtn || !cancelBtn || !titleEl) {
      resolve(false);
      return;
    }
    const prevFocus = document.activeElement as HTMLElement | null;

    const prevOkText = okBtn.textContent;
    const prevCancelText = cancelBtn.textContent;

    titleEl.textContent = title;
    input.classList.add('hidden');
    if (opts?.confirmLabel) okBtn.textContent = opts.confirmLabel;
    if (opts?.cancelLabel) cancelBtn.textContent = opts.cancelLabel;

    const hasExtra = Boolean(opts?.extraLabel && extraBtn);
    if (extraBtn) {
      extraBtn.classList.toggle('hidden', !hasExtra);
      extraBtn.textContent = hasExtra ? (opts?.extraLabel || '') : '';
      extraBtn.classList.toggle('btn-danger', Boolean(opts?.extraDanger));
    }

    overlay.classList.remove('hidden');
    okBtn.classList.toggle('btn-danger', Boolean(danger));
    (danger ? cancelBtn : okBtn).focus();

    function cleanup(): void {
      overlay!.classList.add('hidden');
      input!.classList.remove('hidden');
      okBtn!.classList.remove('btn-danger');
      okBtn!.textContent = prevOkText;
      cancelBtn!.textContent = prevCancelText;
      if (extraBtn) {
        extraBtn.classList.add('hidden');
        extraBtn.classList.remove('btn-danger');
        extraBtn.textContent = '';
        extraBtn.removeEventListener('click', onExtra);
      }
      okBtn!.removeEventListener('click', onOk);
      cancelBtn!.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        prevFocus.focus();
      }
    }

    function onOk(): void { cleanup(); resolve(true); }
    function onCancel(): void { cleanup(); resolve(false); }
    function onExtra(): void { cleanup(); resolve('extra'); }
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    if (hasExtra && extraBtn) extraBtn.addEventListener('click', onExtra);
    document.addEventListener('keydown', onKey);
  });
}

export interface ModalsUiDeps {
  REPO_URL: string;
  UNCATEGORIZED: string;
  getMods: () => ModItem[];
  getCategories: () => CategoryItem[];
  getVerticalLayout: () => boolean;
  setVerticalLayout: (v: boolean) => void;
  getUncategorizedPinned: () => boolean;
  setUncategorizedPinned: (v: boolean) => void;
  getPinnedUncatSide: () => string;
  getActiveOnlyFilter: () => boolean;
  setActiveOnlyFilter: (v: boolean) => void;
  getBoardFilter: () => ModFacet;
  setBoardFilter: (v: ModFacet) => void;
  setTutorialDismissed: (v: boolean) => void;
  getHideUncatWarning: () => boolean;
  setHideUncatWarning: (v: boolean) => void;
  getUncatWarningDismissedSession: () => boolean;
  setUncatWarningDismissedSession: (v: boolean) => void;
  getColumnScrollSpeed: () => number;
  setDetailPanelWidth: (w: number) => void;
  setPinnedPanelWidth: (w: number) => void;
  getColumnsContainer: () => HTMLElement;
  getDetailPanel: () => HTMLElement;
  getTabTutorial: () => HTMLElement | null;
  getAiExportBtn: () => HTMLElement | null;
  isActiveSlot: (mod: ModItem) => boolean;
  activePrimaryMods: () => ModItem[];
  uniqueModCount: () => number;
  persistConfig: () => Promise<void> | void;
  renderColumns: () => void;
  applyGlobalSearchFilter: () => void;
  updateBoardFilterUI: () => void;
  renderProfileMenu: () => void;
  switchTab: (tab: HTMLElement | null) => void;
  openQuickSortModal: () => void;
  setStatus: (msg: string, type?: string) => void;
}

export function installModalsUiFeature(deps: ModalsUiDeps) {
  // Layout toggle
  const layoutToggleBtn = document.getElementById('layout-toggle-btn');
  layoutToggleBtn?.addEventListener('click', () => {
    const next = !deps.getVerticalLayout();
    deps.setVerticalLayout(next);
    deps.getColumnsContainer().classList.toggle('vertical', next);
    layoutToggleBtn.title = next ? t('layout.switchHorizontal') : t('layout.switchVertical');
    void deps.persistConfig();
    deps.renderColumns();
  });

  // Theme toggle
  const themeToggleCb = document.getElementById('theme-toggle-cb') as HTMLInputElement | null;
  themeToggleCb?.addEventListener('change', () => {
    document.body.classList.toggle('kenshi-theme', themeToggleCb.checked);
    void deps.persistConfig();
  });

  // Tutorial modal
  const tutorialModal = document.getElementById('tutorial-modal');
  const tutorialOkBtn = document.getElementById('tutorial-ok-btn');
  const tutorialDismissCb = document.getElementById('tutorial-dismiss-cb') as HTMLInputElement | null;
  const tutorialShowBtn = document.getElementById('tutorial-show-btn');
  const tutorialFolderSetupBtn = document.getElementById('tutorial-folder-setup-btn');
  const settingsBtn = document.getElementById('settings-btn');

  function closeTutorialModal(): void {
    tutorialModal?.classList.add('hidden');
  }

  tutorialOkBtn?.addEventListener('click', () => {
    closeTutorialModal();
    if (tutorialDismissCb?.checked) {
      deps.setTutorialDismissed(true);
      void deps.persistConfig();
    }
  });

  tutorialShowBtn?.addEventListener('click', () => {
    closeTutorialModal();
    if (tutorialDismissCb?.checked) {
      deps.setTutorialDismissed(true);
      void deps.persistConfig();
    }
    deps.switchTab(deps.getTabTutorial());
  });

  tutorialFolderSetupBtn?.addEventListener('click', () => {
    closeTutorialModal();
    settingsBtn?.click();
  });

  // ===== Toolbar dropdowns =====
  function closeDropdowns(): void {
    document.querySelectorAll('.dropdown').forEach((m) => m.classList.add('hidden'));
    document.querySelectorAll('.dropdown-trigger[aria-expanded]').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function positionDropdown(menu: HTMLElement, trigger: HTMLElement): void {
    const toolbar = document.querySelector('.toolbar');
    if (!toolbar) return;
    const tRect = trigger.getBoundingClientRect();
    const tbRect = toolbar.getBoundingClientRect();
    const left = tRect.left - tbRect.left;
    const maxLeft = tbRect.width - menu.offsetWidth - 10;
    menu.style.left = `${Math.max(8, Math.min(left, maxLeft))}px`;
    menu.style.top = `${Math.round(tRect.bottom - tbRect.top + 4)}px`;
  }

  function setupDropdown(triggerId: string, menuId: string): void {
    const trigger = document.getElementById(triggerId);
    const menu = document.getElementById(menuId);
    if (!trigger || !menu) return;

    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = menu.classList.contains('hidden');
      closeDropdowns();
      if (!willOpen) return;
      menu.classList.remove('hidden');
      trigger.setAttribute('aria-expanded', 'true');
      positionDropdown(menu, trigger);
    });

    menu.addEventListener('click', () => closeDropdowns());
  }

  setupDropdown('ai-sort-menu-btn', 'ai-sort-menu');
  setupDropdown('more-menu-btn', 'more-menu');
  setupDropdown('profile-menu-btn', 'profile-menu');
  document.getElementById('profile-menu-btn')?.addEventListener('click', () => deps.renderProfileMenu());

  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('.dropdown')) closeDropdowns();
  });

  window.addEventListener('blur', closeDropdowns);

  // GitHub link
  document.getElementById('github-btn')?.addEventListener('click', () => {
    void window.api.openExternal(deps.REPO_URL);
  });

  // Create Desktop Shortcut
  const createShortcutBtn = document.getElementById('create-shortcut-btn') as HTMLButtonElement | null;
  if (createShortcutBtn) {
    createShortcutBtn.addEventListener('click', async () => {
      if (!window.api.createDesktopShortcut) return;
      createShortcutBtn.disabled = true;
      try {
        const res = (await window.api.createDesktopShortcut()) as {
          success?: boolean;
          path?: string;
          error?: string;
        } | null;
        if (res && res.success) {
          deps.setStatus(t('status.shortcutCreated', { path: res.path || '' }), 'success');
        } else {
          deps.setStatus(t('status.shortcutFailed', { error: (res && res.error) || 'Unknown error' }), 'error');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        deps.setStatus(t('status.shortcutFailed', { error: msg }), 'error');
      } finally {
        createShortcutBtn.disabled = false;
      }
    });
  }

  // Pin Uncategorized toggle
  const pinUncatBtn = document.getElementById('pin-uncat-btn');
  pinUncatBtn?.addEventListener('click', () => {
    const next = !deps.getUncategorizedPinned();
    deps.setUncategorizedPinned(next);
    pinUncatBtn.classList.toggle('btn-pinned-active', next);
    pinUncatBtn.textContent = next ? t('toolbar.unpinUncat') : t('toolbar.pinUncat');
    void deps.persistConfig();
    deps.renderColumns();
  });

  // Active Only view filter toggle
  const activeOnlyBtn = document.getElementById('active-only-btn');
  function updateActiveOnlyBtn(): void {
    if (!activeOnlyBtn) return;
    const isActiveOnly = deps.getActiveOnlyFilter();
    activeOnlyBtn.classList.toggle('btn-pinned-active', isActiveOnly);
    const activeCount = deps.activePrimaryMods().length;
    const totalCount = deps.uniqueModCount();
    activeOnlyBtn.textContent = isActiveOnly && totalCount > 0
      ? `${t('toolbar.activeOnly')} (${activeCount}/${totalCount})`
      : t('toolbar.activeOnly');
  }

  activeOnlyBtn?.addEventListener('click', () => {
    const next = !deps.getActiveOnlyFilter();
    deps.setActiveOnlyFilter(next);
    const bf = deps.getBoardFilter();
    if (next && (bf === 'inactive' || bf === 'ignored')) {
      deps.setBoardFilter('all');
      deps.updateBoardFilterUI();
    }
    updateActiveOnlyBtn();
    deps.renderColumns();
    deps.applyGlobalSearchFilter();
  });

  // Uncategorized Warning Popover
  const uncatWarnWrap = document.getElementById('uncat-warning-wrap');
  const uncatWarnPill = document.getElementById('uncat-warning-pill');
  const uncatWarnPopover = document.getElementById('uncat-warning-popover');

  function closeUncatPopover(): void {
    uncatWarnPopover?.classList.add('hidden');
  }

  uncatWarnPill?.addEventListener('click', (e) => {
    e.stopPropagation();
    uncatWarnPopover?.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!uncatWarnPopover || uncatWarnPopover.classList.contains('hidden')) return;
    if (uncatWarnWrap && e.target instanceof Node && !uncatWarnWrap.contains(e.target)) {
      closeUncatPopover();
    }
  });

  function updateUncatWarningBar(): void {
    if (!uncatWarnWrap || !uncatWarnPill || !uncatWarnPopover) return;
    const uncatActive = deps.getMods().filter(
      (m) => deps.isActiveSlot(m) && m.category === deps.UNCATEGORIZED,
    ).length;
    if (
      deps.getCategories().length === 0
      || uncatActive === 0
      || deps.getHideUncatWarning()
      || deps.getUncatWarningDismissedSession()
    ) {
      uncatWarnWrap.classList.add('hidden');
      uncatWarnPopover.classList.add('hidden');
      uncatWarnPopover.innerHTML = '';
      return;
    }

    uncatWarnPill.textContent = `\u26A0 ${t('uncatWarn.pill', { count: uncatActive })}`;
    uncatWarnPopover.innerHTML = '';

    const msg = document.createElement('div');
    msg.textContent = t('uncatWarn.message', { count: uncatActive });

    const actions = document.createElement('div');
    actions.className = 'uncat-popover-actions';

    const quickBtn = document.createElement('button');
    quickBtn.type = 'button';
    quickBtn.className = 'btn btn-small btn-primary';
    quickBtn.textContent = t('uncatWarn.quickSort');
    quickBtn.addEventListener('click', () => {
      closeUncatPopover();
      deps.openQuickSortModal();
    });

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'btn btn-small btn-ai-sort';
    aiBtn.textContent = `\u2726 ${t('uncatWarn.aiSort')}`;
    aiBtn.addEventListener('click', () => {
      closeUncatPopover();
      deps.getAiExportBtn()?.click();
    });

    actions.append(quickBtn, aiBtn);

    const dismissRow = document.createElement('div');
    dismissRow.className = 'uncat-popover-dismiss';

    const dismissSession = document.createElement('button');
    dismissSession.type = 'button';
    dismissSession.className = 'uncat-popover-link';
    dismissSession.textContent = t('uncatWarn.dismissNow');
    dismissSession.addEventListener('click', () => {
      deps.setUncatWarningDismissedSession(true);
      closeUncatPopover();
      updateUncatWarningBar();
    });

    const dontShow = document.createElement('button');
    dontShow.type = 'button';
    dontShow.className = 'uncat-popover-link';
    dontShow.textContent = t('uncatWarn.dontShowAgain');
    dontShow.addEventListener('click', () => {
      deps.setHideUncatWarning(true);
      closeUncatPopover();
      void deps.persistConfig();
      updateUncatWarningBar();
    });

    dismissRow.append(dismissSession, dontShow);
    uncatWarnPopover.append(msg, actions, dismissRow);
    uncatWarnWrap.classList.remove('hidden');
  }

  // ===== Panel Resize =====
  const resizeHandle = document.getElementById('panel-resize-handle');
  let isResizing = false;

  resizeHandle?.addEventListener('mousedown', (e) => {
    isResizing = true;
    resizeHandle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.querySelectorAll<HTMLElement>('webview').forEach((wv) => { wv.style.pointerEvents = 'none'; });
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!isResizing) return;
    const contentEl = document.querySelector('.content');
    if (!contentEl) return;
    const contentRect = contentEl.getBoundingClientRect();
    let newWidth = e.clientX - contentRect.left;
    if (newWidth < 100) newWidth = 100;
    if (newWidth > contentRect.width - 100) newWidth = contentRect.width - 100;
    deps.getDetailPanel().style.width = `${newWidth}px`;
  });

  document.addEventListener('mouseup', () => {
    if (isResizing) {
      isResizing = false;
      resizeHandle?.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.querySelectorAll<HTMLElement>('webview').forEach((wv) => { wv.style.pointerEvents = ''; });
      const parsedW = parseInt(deps.getDetailPanel().style.width, 10);
      if (Number.isFinite(parsedW) && parsedW >= 100) {
        deps.setDetailPanelWidth(parsedW);
        void deps.persistConfig();
      }
    }
  });

  // ===== Pinned Panel Resize =====
  const pinnedResizeHandle = document.getElementById('pinned-resize-handle');
  const pinnedPanel = document.getElementById('pinned-uncat-panel');
  let isPinnedResizing = false;

  pinnedResizeHandle?.addEventListener('mousedown', (e) => {
    isPinnedResizing = true;
    pinnedResizeHandle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.querySelectorAll<HTMLElement>('webview').forEach((wv) => { wv.style.pointerEvents = 'none'; });
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!isPinnedResizing || !pinnedPanel) return;
    const panelRect = pinnedPanel.getBoundingClientRect();
    let newWidth = deps.getPinnedUncatSide() === 'right'
      ? panelRect.right - e.clientX
      : e.clientX - panelRect.left;
    if (newWidth < 150) newWidth = 150;
    if (newWidth > 500) newWidth = 500;
    pinnedPanel.style.width = `${newWidth}px`;
  });

  document.addEventListener('mouseup', () => {
    if (isPinnedResizing) {
      isPinnedResizing = false;
      pinnedResizeHandle?.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.querySelectorAll<HTMLElement>('webview').forEach((wv) => { wv.style.pointerEvents = ''; });
      const parsedW = pinnedPanel ? parseInt(pinnedPanel.style.width, 10) : NaN;
      if (Number.isFinite(parsedW) && parsedW >= 150) {
        deps.setPinnedPanelWidth(parsedW);
        void deps.persistConfig();
      }
    }
  });

  // Shift+wheel pans between columns
  deps.getColumnsContainer().addEventListener('wheel', (e) => {
    if (deps.getVerticalLayout()) return;
    if (!e.shiftKey) return;
    e.preventDefault();
    deps.getColumnsContainer().scrollLeft += (e.deltaY || e.deltaX) * deps.getColumnScrollSpeed();
  }, { passive: false });

  // ===== Drag Auto-Scroll =====
  let dragMouseX = -1;
  let dragMouseY = -1;
  let dragScrollInterval: ReturnType<typeof setInterval> | null = null;

  function onDragMove(e: DragEvent): void {
    dragMouseX = e.clientX;
    dragMouseY = e.clientY;
  }

  function scrollTick(): void {
    const edge = 50;
    const speed = 6;
    const x = dragMouseX;
    const y = dragMouseY;

    if (x < 0 || y < 0) return;

    const colsEl = deps.getColumnsContainer();
    const rect = colsEl.getBoundingClientRect();
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      if (deps.getVerticalLayout()) {
        if (y - rect.top < edge) colsEl.scrollTop -= speed;
        else if (rect.bottom - y < edge) colsEl.scrollTop += speed;
      } else {
        if (x - rect.left < edge) colsEl.scrollLeft -= speed;
        else if (rect.right - x < edge) colsEl.scrollLeft += speed;
      }
    }

    for (const col of document.querySelectorAll<HTMLElement>('.column-mods')) {
      const cr = col.getBoundingClientRect();
      if (x >= cr.left && x <= cr.right && y >= cr.top && y <= cr.bottom) {
        if (y - cr.top < edge) col.scrollTop -= speed;
        else if (cr.bottom - y < edge) col.scrollTop += speed;
      }
    }
  }

  document.addEventListener('dragstart', () => {
    document.addEventListener('dragover', onDragMove);
    dragScrollInterval = setInterval(scrollTick, 16);
  });

  document.addEventListener('dragend', () => {
    document.removeEventListener('dragover', onDragMove);
    if (dragScrollInterval) {
      clearInterval(dragScrollInterval);
      dragScrollInterval = null;
    }
    dragMouseX = -1;
    dragMouseY = -1;
  });

  return {
    closeTutorialModal,
    closeDropdowns,
    updateActiveOnlyBtn,
    closeUncatPopover,
    updateUncatWarningBar,
  };
}
