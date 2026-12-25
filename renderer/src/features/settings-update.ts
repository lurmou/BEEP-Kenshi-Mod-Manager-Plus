// Update Check, Update Modal & App Settings Modal
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { getCurrentLocale, t } from '../lib/i18n';
import type { AppConfig } from '../lib/types';

export interface UpdateInfo {
  hasUpdate?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  downloadUrl?: string;
  releaseUrl?: string;
  managedBySteam?: boolean;
  workshopUrl?: string;
  notes?: string;
}

export interface SettingsUpdateDeps {
  RELEASES_URL: string;
  DEFAULT_MAP_ZOOM_SPEED: number;
  DEFAULT_COLUMN_SCROLL_SPEED: number;
  getAppVersionTag: () => string;
  getConfig: () => AppConfig;
  getMapZoomSpeed: () => number;
  setMapZoomSpeed: (val: number) => void;
  getColumnScrollSpeed: () => number;
  setColumnScrollSpeed: (val: number) => void;
  getUiScale: () => number;
  setUiScale: (val: number) => void;
  getColumnWidth: () => number;
  setColumnWidth: (val: number) => void;
  getPinnedUncatSide: () => 'left' | 'right';
  setPinnedUncatSide: (val: 'left' | 'right') => void;
  getHideUncatWarning: () => boolean;
  setHideUncatWarning: (val: boolean) => void;
  setUncatWarningDismissedSession: (val: boolean) => void;
  changeLanguage: (locale: string) => void;
  persistConfig: () => Promise<void>;
  renderColumns: () => void;
  updateUncatWarningBar: () => void;
  showConfirmModal: (msg: string, isDanger?: boolean) => Promise<boolean>;
  setStatus: (msg: string, type?: string) => void;
  setBusy: (msg: string) => void;
  showToast: (msg: string, type?: string) => void;
}

export interface SettingsUpdateController {
  doUpdate: (info: UpdateInfo) => Promise<boolean>;
  closeUpdateModal: () => void;
  stripInlineMd: (s: string) => string;
  renderUpdateNotes: (body: string | null | undefined, container: HTMLElement | null) => void;
  autoCheckForUpdate: () => Promise<void>;
  applyUiScale: () => void;
  applyColumnWidth: () => void;
  applyPinnedUncatSide: () => void;
  closeSettingsModal: () => void;
  syncSettingsUI: () => void;
}

// Strip simple inline markdown so release notes render safely as plain text.
// Code spans and backslash escapes are literal in CommonMark, so they are
// stashed before any emphasis/link stripping and restored afterwards;
// emphasis delimiters must hug non-space content (a spaced `*` is a
// multiplication sign, not italic) and `_`/`__` do not open or close
// inside a word (snake_case identifiers stay intact).
// Stash code spans: a run of backticks closes at the next run at least as
// long (extra closing backticks belong to the body), matching the old
// backreference regex without its super-linear backtracking.
function stashCodeSpans(s: string, keep: (text: string) => string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '`') { out += s[i]; i++; continue; }
    let open = 0;
    while (s[i + open] === '`') open++;
    let j = i + open;
    let closeAt = -1;
    let closeLen = 0;
    while (j < s.length) {
      if (s[j] === '`') {
        let run = 0;
        while (s[j + run] === '`') run++;
        if (run >= open) { closeAt = j; closeLen = run; break; }
        j += run;
      } else j++;
    }
    if (closeAt < 0) { out += s.slice(i, i + open); i += open; continue; }
    let text = s.slice(i + open, closeAt + (closeLen - open)).replace(/\r?\n/g, ' ');
    if (text.length > 1 && text.startsWith(' ') && text.endsWith(' ') && text.trim()) {
      text = text.slice(1, -1);
    }
    out += keep(text);
    i = closeAt + closeLen;
  }
  return out;
}

// After a destination: optional whitespace, optional quoted title (only
// after whitespace), optional whitespace, then the closing paren.
function linkTailOk(s: string, from: number): boolean {
  let k = from;
  while (k < s.length && /\s/.test(s[k])) k++;
  if (k > from && (s[k] === '"' || s[k] === "'")) {
    const endQuote = s.indexOf(s[k], k + 1);
    if (endQuote > k) {
      k = endQuote + 1;
      while (k < s.length && /\s/.test(s[k])) k++;
    }
  }
  return s[k] === ')';
}

// Replace [label](destination) and ![alt](destination) with the label.
// Destination: <...> or a run allowing one level of balanced parentheses,
// optionally followed by a quoted title. Manual scan, no backtracking.
function stripLinks(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const bang = s[i] === '!' && s[i + 1] === '[';
    if (s[i] !== '[' && !bang) { out += s[i]; i++; continue; }
    const labelStart = i + (bang ? 2 : 1);
    const labelEnd = s.indexOf(']', labelStart);
    if (labelEnd < 0 || s[labelEnd + 1] !== '(') { out += s[i]; i++; continue; }
    let j = labelEnd + 2;
    while (j < s.length && /\s/.test(s[j])) j++;
    let ok = false;
    const destFrom = j;
    if (s[j] === '<') {
      const gt = s.indexOf('>', j);
      if (gt > j) { j = gt + 1; ok = true; }
    }
    if (!ok || !linkTailOk(s, j)) {
      // Plain destination: <y>"t" is one bare run, not an angle destination.
      j = destFrom;
      let depth = 0;
      const destStart = j;
      while (j < s.length) {
        const c = s[j];
        if (c === '(') { depth++; if (depth > 1) break; }
        else if (c === ')') { if (depth === 0) break; depth--; }
        else if (/\s/.test(c)) break;
        j++;
      }
      ok = j > destStart && depth === 0;
    }
    if (ok) {
      let k = j;
      while (k < s.length && /\s/.test(s[k])) k++;
      if (k > j && (s[k] === '"' || s[k] === "'")) {
        const endQuote = s.indexOf(s[k], k + 1);
        if (endQuote > k) {
          k = endQuote + 1;
          while (k < s.length && /\s/.test(s[k])) k++;
        }
      }
      if (s[k] === ')') {
        out += s.slice(labelStart, labelEnd);
        i = k + 1;
        continue;
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

export function stripInlineMd(s: string): string {
  const stash: string[] = [];
  const nul = String.fromCharCode(0);
  const keep = (text: string): string => {
    stash.push(text);
    return `${nul}${stash.length - 1}${nul}`;
  };
  let out = s.split(nul).join('');
  out = stashCodeSpans(out, keep);
  out = out.replace(/\\([!-/:-@[-`{-~])/g, (_m, ch: string) => keep(ch));
  out = stripLinks(out);
  out = out.replace(/<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^<>\s]*)>/g, '$1');
  out = out.replace(/<([^<>\s@]+@[^<>\s@]+)>/g, '$1');
  out = out.replace(/~~(\S(?:[\s\S]*?\S)?)~~/g, '$1');
  out = out.replace(/\*\*(\S(?:[\s\S]*?\S)?)\*\*/g, '$1');
  out = out.replace(
    /(^|[^A-Za-z0-9_])__(\S(?:[\s\S]*?\S)?)__(?![A-Za-z0-9_])/g,
    '$1$2',
  );
  out = out.replace(/\*(\S(?:[\s\S]*?\S)?)\*/g, '$1');
  out = out.replace(
    /(^|[^A-Za-z0-9_])_(\S(?:[\s\S]*?\S)?)_(?![A-Za-z0-9_])/g,
    '$1$2',
  );
  out = out.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (_m, body: string) => {
      if (body.startsWith('#')) {
        const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _m;
      }
      const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
      return named[body] || _m;
    },
  );
  // Restore stashed literals without a control-character regex.
  let restored = '';
  const parts = out.split(nul);
  for (let idx = 0; idx < parts.length; idx++) {
    if (idx % 2 === 1 && /^\d+$/.test(parts[idx]) && stash[Number(parts[idx])] !== undefined) {
      restored += stash[Number(parts[idx])];
    } else if (idx % 2 === 1) {
      restored += nul + parts[idx] + (idx + 1 < parts.length ? nul : '');
    } else {
      restored += parts[idx];
    }
  }
  return restored;
}

export interface ReleaseNoteLine {
  kind: 'bullet' | 'head' | 'text';
  text: string;
}

// Classify one trimmed release-notes line: GitHub notes use -, * and +
// bullets, ordered items and task-list checkboxes, not only -/*.
export function parseReleaseNoteLine(line: string): ReleaseNoteLine {
  let rest: string | null = null;
  if ((line[0] === '-' || line[0] === '*' || line[0] === '+') && /\s/.test(line[1] || '')) {
    rest = line.slice(1).replace(/^\s+/, '');
  } else {
    const ordered = /^(\d{1,9})[.)]\s+/.exec(line);
    if (ordered) rest = line.slice(ordered[0].length);
  }
  if (rest !== null) {
    const checkbox = /^\[[ xX]\]\s+/.exec(rest);
    if (checkbox) rest = rest.slice(checkbox[0].length);
    return { kind: 'bullet', text: rest };
  }
  const head = /^#{1,6}\s+/.exec(line);
  if (head) return { kind: 'head', text: line.slice(head[0].length) };
  return { kind: 'text', text: line };
}

// Render GitHub release notes (markdown) as a tidy list. Uses textContent only — no HTML injection.
export function renderUpdateNotes(body: string | null | undefined, container: HTMLElement | null): void {
  if (!container) return;
  container.innerHTML = '';
  if (!body || !body.trim()) {
    container.classList.add('hidden');
    return;
  }
  const title = document.createElement('div');
  title.className = 'update-changes-title';
  title.textContent = t('update.whatsNew');
  container.appendChild(title);
  let ul: HTMLUListElement | null = null;
  for (const raw of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      ul = null;
      continue;
    }
    const parsed = parseReleaseNoteLine(line);
    if (parsed.kind === 'bullet') {
      if (!ul) {
        ul = document.createElement('ul');
        ul.className = 'update-changes-list';
        container.appendChild(ul);
      }
      const li = document.createElement('li');
      li.textContent = stripInlineMd(parsed.text);
      ul.appendChild(li);
    } else if (parsed.kind === 'head') {
      ul = null;
      const h = document.createElement('div');
      h.className = 'update-changes-subhead';
      h.textContent = stripInlineMd(parsed.text);
      container.appendChild(h);
    } else {
      ul = null;
      const p = document.createElement('div');
      p.className = 'update-changes-line';
      p.textContent = stripInlineMd(line);
      container.appendChild(p);
    }
  }
  container.classList.remove('hidden');
}

export function installSettingsUpdateFeature(deps: SettingsUpdateDeps): SettingsUpdateController {
  const getApi = (): Record<string, unknown> =>
    ((window as unknown as { api?: Record<string, unknown> }).api) || {};

  // ===== Update Check =====

  async function doUpdate(info: UpdateInfo): Promise<boolean> {
    deps.setBusy(t('status.downloading', { version: info.latestVersion || '' }));

    const api = getApi();
    const onProgress = api.onUpdateProgress as
      | ((cb: (p: { received: number; total?: number }) => void) => () => void)
      | undefined;
    const offProgress = onProgress
      ? onProgress(({ received, total }) => {
          const mb = (received / 1048576).toFixed(1);
          if (total) {
            const pct = Math.min(100, Math.floor((received / total) * 100));
            deps.setBusy(
              t('status.downloadProgress', { pct, mb, totalMb: (total / 1048576).toFixed(1) }),
            );
          } else {
            deps.setBusy(t('status.downloadedSoFar', { mb }));
          }
        })
      : () => {};

    let result: { success?: boolean; error?: string } | undefined;
    try {
      const downloadUpdate = api.downloadUpdate as ((url?: string) => Promise<{ success?: boolean; error?: string }>) | undefined;
      result = downloadUpdate ? await downloadUpdate(info.downloadUrl) : undefined;
    } finally {
      offProgress();
    }

    if (result?.success) {
      deps.setStatus(t('status.updateInstalled'), 'success');
      return true;
    }
    deps.setStatus(t('status.updateFailed', { error: result?.error || t('common.unknownError') }), 'error');
    const openExternal = api.openExternal as ((url: string) => void) | undefined;
    openExternal?.(info.releaseUrl || deps.RELEASES_URL);
    return false;
  }

  const updateBtn = document.getElementById('update-btn') as HTMLButtonElement | null;
  updateBtn?.addEventListener('click', async () => {
    deps.setStatus(t('status.checkingUpdate'));
    updateBtn.disabled = true;

    const api = getApi();
    const checkForUpdate = api.checkForUpdate as (() => Promise<UpdateInfo | null>) | undefined;
    const openExternal = api.openExternal as ((url: string) => void) | undefined;

    const info = checkForUpdate ? await checkForUpdate() : null;
    if (!info) {
      deps.setStatus(t('status.updateCheckFailedManual'), 'error');
      openExternal?.(deps.RELEASES_URL);
      updateBtn.disabled = false;
      return;
    }

    if (info.managedBySteam) {
      if (!info.hasUpdate) {
        const msg = t('status.updateManagedBySteam', {
          version: info.currentVersion || deps.getAppVersionTag(),
        });
        deps.setStatus(msg, 'success');
        updateBtn.disabled = false;
        return;
      }
      const latestVer = info.latestVersion || deps.getAppVersionTag();
      const workshopUrl = info.workshopUrl || 'https://steamcommunity.com/sharedfiles/filedetails/?id=3851327721';
      if (typeof api.triggerSteamWorkshopUpdate === 'function') {
        deps.setStatus(t('status.updateSteamTriggering', { version: latestVer }));
        try {
          const res = (await (api.triggerSteamWorkshopUpdate as () => Promise<{ ok?: boolean }>)()) || {};
          if (res.ok) {
            const okMsg = t('status.updateSteamTriggered', { version: latestVer });
            deps.setStatus(okMsg, 'success');
            deps.showToast(okMsg, 'success');
            updateBtn.disabled = false;
            return;
          }
        } catch {
          // fall through to manual Steam Workshop page
        }
      }
      const failMsg = t('status.updateSteamTriggerFailed', { version: latestVer });
      deps.setStatus(failMsg, 'error');
      deps.showToast(failMsg, 'error');
      openExternal?.(workshopUrl);
      updateBtn.disabled = false;
      return;
    }

    if (!info.hasUpdate) {
      deps.setStatus(t('status.upToDate', { version: info.currentVersion || '' }), 'success');
      updateBtn.disabled = false;
      return;
    }

    if (!info.downloadUrl || api.platform !== 'win32') {
      deps.setStatus(t('status.updateAvailable', { version: info.latestVersion || '' }), 'success');
      openExternal?.(info.releaseUrl || deps.RELEASES_URL);
      updateBtn.disabled = false;
      return;
    }

    const done = await doUpdate(info);
    if (!done) updateBtn.disabled = false;
  });

  // ===== Update Modal =====

  const updateModal = document.getElementById('update-modal');
  const updateDismissBtn = document.getElementById('update-dismiss-btn');
  function closeUpdateModal(): void {
    updateModal?.classList.add('hidden');
  }
  updateDismissBtn?.addEventListener('click', closeUpdateModal);
  updateModal?.addEventListener('click', (e) => {
    if (e.target === updateModal) closeUpdateModal();
  });

  async function autoCheckForUpdate(): Promise<void> {
    const api = getApi();
    const checkForUpdate = api.checkForUpdate as (() => Promise<UpdateInfo | null>) | undefined;
    let info: UpdateInfo | null = null;
    try {
      info = checkForUpdate ? await checkForUpdate() : null;
    } catch {
      return;
    }
    if (!info || !info.hasUpdate) return;

    updateBtn?.classList.add('has-update');
    deps.showToast(t('status.updateAvailable', { version: info.latestVersion || '' }), 'success');
  }

  // ===== Settings Modal =====

  const appSettingsBtn = document.getElementById('app-settings-btn');
  const appSettingsModal = document.getElementById('app-settings-modal');
  const settingsCloseBtn = document.getElementById('settings-close-btn');
  const settingsResetBtn = document.getElementById('settings-reset-btn');
  const setLanguageSelect = document.getElementById('set-language') as HTMLSelectElement | null;
  const setMapZoom = document.getElementById('set-map-zoom') as HTMLInputElement | null;
  const setMapZoomVal = document.getElementById('set-map-zoom-val');
  const setColScroll = document.getElementById('set-col-scroll') as HTMLInputElement | null;
  const setColScrollVal = document.getElementById('set-col-scroll-val');
  const setUiScale = document.getElementById('set-ui-scale') as HTMLSelectElement | null;
  const setColWidth = document.getElementById('set-col-width') as HTMLSelectElement | null;
  const setPinnedUncatSide = document.getElementById('set-pinned-uncat-side') as HTMLSelectElement | null;
  const setProxyInput = document.getElementById('set-proxy') as HTMLInputElement | null;
  const setProxyTest = document.getElementById('set-proxy-test') as HTMLButtonElement | null;
  const setProxyStatus = document.getElementById('set-proxy-status');
  const setShowUncatWarning = document.getElementById('set-show-uncat-warning') as HTMLInputElement | null;

  function applyUiScale(): void {
    const api = getApi();
    if (typeof api.setZoomFactor === 'function') {
      (api.setZoomFactor as (factor: number) => void)(deps.getUiScale());
    }
  }

  function applyColumnWidth(): void {
    document.documentElement.style.setProperty('--col-width', `${deps.getColumnWidth()}px`);
  }

  function applyPinnedUncatSide(): void {
    document.body.classList.toggle('pinned-uncat-right', deps.getPinnedUncatSide() === 'right');
  }

  function closeSettingsModal(): void {
    appSettingsModal?.classList.add('hidden');
  }

  function setProxyStatusUI(text: string, variant = ''): void {
    if (!setProxyStatus) return;
    if (!text) {
      setProxyStatus.textContent = '';
      setProxyStatus.className = 'setting-inline-status hidden';
      return;
    }
    setProxyStatus.textContent = text;
    setProxyStatus.className = `setting-inline-status${variant ? ` ${variant}` : ''}`;
  }

  function syncSettingsUI(): void {
    const config = deps.getConfig();
    if (setLanguageSelect) setLanguageSelect.value = getCurrentLocale();
    if (setMapZoom) setMapZoom.value = String(deps.getMapZoomSpeed());
    if (setColScroll) setColScroll.value = String(deps.getColumnScrollSpeed());
    if (setMapZoomVal) setMapZoomVal.textContent = Number(deps.getMapZoomSpeed()).toFixed(2);
    if (setColScrollVal) setColScrollVal.textContent = Number(deps.getColumnScrollSpeed()).toFixed(2) + '×';
    if (setUiScale) setUiScale.value = String(deps.getUiScale());
    if (setColWidth) setColWidth.value = String(deps.getColumnWidth());
    if (setPinnedUncatSide) setPinnedUncatSide.value = deps.getPinnedUncatSide();
    if (setProxyInput) setProxyInput.value = config.proxyUrl || '';
    if (setShowUncatWarning) setShowUncatWarning.checked = !deps.getHideUncatWarning();
    setProxyStatusUI('');
  }

  appSettingsBtn?.addEventListener('click', () => {
    syncSettingsUI();
    appSettingsModal?.classList.remove('hidden');
  });
  settingsCloseBtn?.addEventListener('click', closeSettingsModal);
  appSettingsModal?.addEventListener('click', (e) => {
    if (e.target === appSettingsModal) closeSettingsModal();
  });
  setLanguageSelect?.addEventListener('change', (e) => {
    deps.changeLanguage((e.target as HTMLSelectElement).value);
  });

  setMapZoom?.addEventListener('input', () => {
    const val = parseFloat(setMapZoom.value);
    deps.setMapZoomSpeed(val);
    if (setMapZoomVal) setMapZoomVal.textContent = val.toFixed(2);
  });
  setMapZoom?.addEventListener('change', () => {
    deps.getConfig().mapZoomSpeed = deps.getMapZoomSpeed();
    void deps.persistConfig();
  });
  setColScroll?.addEventListener('input', () => {
    const val = parseFloat(setColScroll.value);
    deps.setColumnScrollSpeed(val);
    if (setColScrollVal) setColScrollVal.textContent = val.toFixed(2) + '×';
  });
  setColScroll?.addEventListener('change', () => {
    deps.getConfig().columnScrollSpeed = deps.getColumnScrollSpeed();
    void deps.persistConfig();
  });

  setUiScale?.addEventListener('change', () => {
    const val = parseFloat(setUiScale.value) || 1;
    deps.setUiScale(val);
    applyUiScale();
    deps.getConfig().uiScale = val;
    void deps.persistConfig();
  });

  setColWidth?.addEventListener('change', () => {
    const val = parseInt(setColWidth.value, 10) || 175;
    deps.setColumnWidth(val);
    applyColumnWidth();
    deps.renderColumns();
    deps.getConfig().columnWidth = val;
    void deps.persistConfig();
  });

  setPinnedUncatSide?.addEventListener('change', () => {
    const val: 'left' | 'right' = setPinnedUncatSide.value === 'right' ? 'right' : 'left';
    deps.setPinnedUncatSide(val);
    applyPinnedUncatSide();
    deps.getConfig().pinnedUncatSide = val;
    void deps.persistConfig();
  });

  setProxyInput?.addEventListener('change', () => {
    deps.getConfig().proxyUrl = setProxyInput.value.trim();
    void deps.persistConfig();
  });

  setProxyTest?.addEventListener('click', async () => {
    const url = setProxyInput ? setProxyInput.value.trim() : '';
    setProxyTest.disabled = true;
    const testingMsg = t('settings.proxyTesting');
    deps.setStatus(testingMsg);
    setProxyStatusUI(testingMsg);
    try {
      const api = getApi();
      const testProxy = api.testProxy as
        | ((u: string) => Promise<{ ok?: boolean; errorCode?: string; error?: string }>)
        | undefined;
      const result = testProxy ? await testProxy(url) : { ok: false, error: t('common.unknownError') };
      if (result.ok) {
        const okMsg = t('settings.proxyOk');
        deps.setStatus(okMsg, 'success');
        setProxyStatusUI(okMsg, 'ok');
      } else {
        const proxyErr =
          result.errorCode === 'no_proxy'
            ? t('settings.proxyEmpty')
            : result.error || t('common.unknownError');
        const failMsg = t('settings.proxyFail', { error: proxyErr });
        deps.setStatus(failMsg, 'error');
        setProxyStatusUI(failMsg, 'error');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failMsg = t('settings.proxyFail', { error: msg });
      deps.setStatus(failMsg, 'error');
      setProxyStatusUI(failMsg, 'error');
    } finally {
      setProxyTest.disabled = false;
    }
  });

  settingsResetBtn?.addEventListener('click', async () => {
    const confirmed = await deps.showConfirmModal(t('confirm.resetSettings'), true);
    if (!confirmed) return;
    deps.setMapZoomSpeed(deps.DEFAULT_MAP_ZOOM_SPEED);
    deps.setColumnScrollSpeed(deps.DEFAULT_COLUMN_SCROLL_SPEED);
    deps.setUiScale(1);
    deps.setColumnWidth(175);
    deps.setPinnedUncatSide('left');
    deps.setHideUncatWarning(false);
    deps.setUncatWarningDismissedSession(false);
    const config = deps.getConfig();
    config.mapZoomSpeed = deps.DEFAULT_MAP_ZOOM_SPEED;
    config.columnScrollSpeed = deps.DEFAULT_COLUMN_SCROLL_SPEED;
    config.uiScale = 1;
    config.columnWidth = 175;
    config.pinnedUncatSide = 'left';
    config.hideUncatWarning = false;
    applyUiScale();
    applyColumnWidth();
    applyPinnedUncatSide();
    syncSettingsUI();
    deps.updateUncatWarningBar();
    void deps.persistConfig();
    deps.renderColumns();
    deps.setStatus(t('status.settingsReset'), 'success');
  });

  setShowUncatWarning?.addEventListener('change', () => {
    const hide = !setShowUncatWarning.checked;
    deps.setHideUncatWarning(hide);
    if (!hide) deps.setUncatWarningDismissedSession(false);
    void deps.persistConfig();
    deps.updateUncatWarningBar();
  });

  return {
    doUpdate,
    closeUpdateModal,
    stripInlineMd,
    renderUpdateNotes,
    autoCheckForUpdate,
    applyUiScale,
    applyColumnWidth,
    applyPinnedUncatSide,
    closeSettingsModal,
    syncSettingsUI,
  };
}
