// Native child webview fallback manager for Tauri 2 multiwebview panels.
// Swaps <webview> elements in index.html for positioned placeholder <div>s and keeps
// the native child webview synchronized with layout, zoom, drag, and overlay states.

import type { BeepBridgeApi, EmbeddedPanelRect } from './types';

export type TauriInvokeFn = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export interface EmbeddedPanelOptions {
  invoke: TauriInvokeFn;
  api: BeepBridgeApi;
  getUiScale: () => number;
  setUiScale: (scale: number) => void;
}

export type EmbeddedOpenSettle = 'apply' | 'stale-success-hide' | 'stale-failure-ignore';

// An open request settles against whatever is active *now*, not what was active
// when it started: the user may have switched tab or page while it was in
// flight. A stale success must hide the panel the backend just showed instead
// of marking it visible over the new tab; a stale failure must not count
// toward the broken-panel fallback or pop the abandoned page open externally.
export function classifyEmbeddedOpenSettle(
  capturedId: string,
  capturedUrl: string,
  activeId: string | null,
  activeUrl: string,
  succeeded: boolean,
): EmbeddedOpenSettle {
  if (activeId === capturedId && activeUrl === capturedUrl) return 'apply';
  return succeeded ? 'stale-success-hide' : 'stale-failure-ignore';
}

const EMBEDDED_VIEW_IDS = new Set(['guide-view', 'workshop-view', 'modpage-view']);

const OVERLAY_SELECTOR =
  '.modal-overlay:not(.hidden), .context-menu:not(.hidden), .dropdown:not(.hidden), .uncat-warning-popover:not(.hidden), .board-filter-popover:not(.hidden), .panel-resize-handle.dragging';

export function installEmbeddedPanelFallback(opts: EmbeddedPanelOptions): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const views = Array.from(document.querySelectorAll('webview'));
  if (views.length === 0) return;

  const { invoke, api, getUiScale, setUiScale } = opts;
  const fallbackHint =
    'This page opens in the in-app browser. Click here to open it in your system browser instead.';

  let activeId: string | null = null;
  let activeUrl = '';
  let loadedUrl = '';
  let embeddedVisible = false;
  let embeddedBroken = false;
  let brokenAt = 0;
  let openInFlight: Promise<void> | null = null;
  let openFailures = 0;
  let retryTimer = 0;
  let dragging = false;
  let lastBounds = '';
  let pendingFrame = 0;

  const overlaysOpen = (): boolean => !!document.querySelector(OVERLAY_SELECTOR);

  const rectOf = (element: HTMLElement): EmbeddedPanelRect | null => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const scale = getUiScale();
    return {
      x: Math.round(rect.left * scale),
      y: Math.round(rect.top * scale),
      width: Math.round(rect.width * scale),
      height: Math.round(rect.height * scale),
    };
  };

  const hideEmbedded = (): void => {
    if (!embeddedVisible) return;
    embeddedVisible = false;
    invoke('hide_embedded_panel').catch(() => {});
  };

  const keyOf = (rect: EmbeddedPanelRect): string => `${rect.x},${rect.y},${rect.width},${rect.height}`;

  const placeEmbedded = (rect: EmbeddedPanelRect): void => {
    const key = keyOf(rect);
    if (key !== lastBounds) {
      lastBounds = key;
      invoke('set_embedded_bounds', { ...rect }).catch(() => {});
    }
    if (!embeddedVisible) {
      embeddedVisible = true;
      invoke('show_embedded_panel').catch(() => {});
    }
  };

  const openInBrowser = (url: string): void => {
    if (!url || url === 'about:blank') return;
    api.openExternal(url).catch(() => {});
  };

  const scheduleSync = (): void => {
    if (pendingFrame) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = 0;
      syncEmbedded();
    });
  };

  const syncEmbedded = (): void => {
    if (!activeId || embeddedBroken) return;
    const element = document.getElementById(activeId);
    if (!element || element.classList.contains('hidden')) return;
    if (dragging || overlaysOpen()) {
      hideEmbedded();
      return;
    }
    const rect = rectOf(element);
    if (!rect) {
      hideEmbedded();
      return;
    }
    if (loadedUrl !== activeUrl) {
      if (openInFlight) return;
      const url = activeUrl;
      const capturedId = activeId;
      let succeeded = false;
      let staleFailure = false;
      openInFlight = invoke('open_embedded_panel', { url, ...rect })
        .then(
          () => {
            succeeded = true;
            loadedUrl = url;
            lastBounds = keyOf(rect);
            openFailures = 0;
            if (classifyEmbeddedOpenSettle(capturedId, url, activeId, activeUrl, true) === 'apply') {
              embeddedVisible = true;
            } else {
              // Backend showed the panel for a tab/page the user already
              // left; hide it again (deactivate's hide was a no-op while
              // the open was still in flight).
              embeddedVisible = false;
              invoke('hide_embedded_panel').catch(() => {});
            }
          },
          (error: unknown) => {
            if (classifyEmbeddedOpenSettle(capturedId, url, activeId, activeUrl, false) !== 'apply') {
              staleFailure = true;
              return;
            }
            openFailures += 1;
            console.warn('[embedded] open failed', url, error);
            if (openFailures >= 3) {
              embeddedBroken = true;
              brokenAt = Date.now();
              activeId = null;
              loadedUrl = '';
              openInBrowser(url);
              return;
            }
            window.clearTimeout(retryTimer);
            retryTimer = window.setTimeout(scheduleSync, 300);
          },
        )
        .finally(() => {
          openInFlight = null;
          // A stale failure leaves the current page unopened; sync now
          // instead of waiting for a retry timer meant for the old page.
          if (succeeded || staleFailure) scheduleSync();
        });
      return;
    }
    placeEmbedded(rect);
  };

  const activate = (id: string, url: string): void => {
    if (!url || url === 'about:blank') return;
    activeId = id;
    activeUrl = url;
    if (embeddedBroken) {
      if (Date.now() - brokenAt < 5000) {
        openInBrowser(url);
        return;
      }
      embeddedBroken = false;
      openFailures = 0;
    }
    syncEmbedded();
  };

  const deactivate = (id: string): void => {
    if (activeId !== id) return;
    activeId = null;
    hideEmbedded();
  };

  window.addEventListener('resize', scheduleSync);
  window.addEventListener('scroll', scheduleSync, true);
  document.addEventListener(
    'dragstart',
    () => {
      dragging = true;
      hideEmbedded();
    },
    true,
  );
  document.addEventListener(
    'dragend',
    () => {
      dragging = false;
      scheduleSync();
    },
    true,
  );
  document.addEventListener(
    'drop',
    () => {
      dragging = false;
      scheduleSync();
    },
    true,
  );

  new MutationObserver(scheduleSync).observe(document.body, {
    attributes: true,
    attributeFilter: ['class', 'style'],
    childList: true,
    subtree: true,
  });

  const resizeObserver = new ResizeObserver(scheduleSync);

  for (const view of views) {
    const placeholder = document.createElement('div');
    placeholder.id = view.id;
    placeholder.className = view.className;
    let url = view.getAttribute('src') || '';
    let lastOpened = '';

    const note = document.createElement('div');
    note.setAttribute('data-i18n', 'embedded.openExternalHint');
    note.textContent = fallbackHint;
    note.style.cssText = 'padding:20px 24px;color:#9a9aa5;font-size:13px;line-height:1.7;cursor:pointer;';
    note.addEventListener('click', () => {
      if (url && url !== 'about:blank') openInBrowser(url);
    });
    placeholder.appendChild(note);

    Object.defineProperty(placeholder, 'src', {
      configurable: true,
      get: () => url,
      set: (value: unknown) => {
        const next = String(value || '');
        if (next === url) return;
        url = next;
        if (EMBEDDED_VIEW_IDS.has(placeholder.id) && !placeholder.classList.contains('hidden')) {
          if (url && url !== 'about:blank') activate(placeholder.id, url);
          else deactivate(placeholder.id);
        }
      },
    });

    new MutationObserver(() => {
      if (placeholder.classList.contains('hidden')) {
        deactivate(placeholder.id);
        return;
      }
      if (EMBEDDED_VIEW_IDS.has(placeholder.id)) {
        if (url && url !== 'about:blank') activate(placeholder.id, url);
        else deactivate(placeholder.id);
      } else if (url && url !== lastOpened) {
        lastOpened = url;
        openInBrowser(url);
      }
    }).observe(placeholder, { attributes: true, attributeFilter: ['class'] });

    resizeObserver.observe(placeholder);
    view.replaceWith(placeholder);
  }

  const baseSetZoom = api.setZoomFactor;
  api.setZoomFactor = (factor: number) => {
    const result = baseSetZoom(factor);
    const apply = (): void => {
      const scale = Number(factor);
      if (Number.isFinite(scale) && scale > 0) setUiScale(scale);
      scheduleSync();
    };
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (result as Promise<unknown>).then(apply, apply);
    } else {
      apply();
    }
    return result;
  };
}
