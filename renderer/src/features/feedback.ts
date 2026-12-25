// In-App Feedback Modal feature module (v1.8 TS migration, Batch 3A).
// Follows the locked universal feedback gateway spec (`lurmou/feedback-gateway`).

import { t } from '../lib/i18n';
import type {
  AppConfig,
  BeepBridgeApi,
  FeedbackCategory,
  FeedbackSubmitPayload,
  FeedbackSubmitResponse,
  ModItem,
} from '../lib/types';

export interface FeedbackHistoryItem {
  id: string;
  title: string;
  status: string;
  github_issue_number: number;
  github_issue_url: string;
  createdAt: number;
}

export interface FeedbackTranslateProviderInfo {
  status?: string;
  version?: string;
}

export interface FeedbackExternalToolsInfo {
  kenshiPatcher?: { found?: boolean };
  kenshiFixer?: { found?: boolean };
}

export interface FeedbackModalDeps {
  getMods: () => ModItem[];
  isActiveSlot: (mod: ModItem) => boolean;
  getConfig: () => AppConfig | null;
  getAppVersionTag: () => string;
  getTranslateProviders: () => FeedbackTranslateProviderInfo[];
  getExternalTools: () => FeedbackExternalToolsInfo | null;
  getRepoUrl: () => string;
  closeDropdowns: () => void;
  showToast: (message: string, kind?: string) => void;
  getMainScreen: () => HTMLElement | null;
}

export interface FeedbackModalController {
  open: (initialCategory?: FeedbackCategory) => void;
  close: () => void;
  collectDiagnostics: () => string;
}

const FEEDBACK_HISTORY_KEY = 'beep_feedback_history_v1';
const FEEDBACK_RELAY_URL = 'https://feedback.944695239.xyz';
const FEEDBACK_APP_ID = 'beep';
const FEEDBACK_MAX_SHOTS = 4;

const recentFeedbackErrors: string[] = [];
let errorListenersInstalled = false;

function ensureErrorListeners(): void {
  if (errorListenersInstalled || typeof window === 'undefined') return;
  errorListenersInstalled = true;
  window.addEventListener('error', (ev: ErrorEvent) => {
    const msg = String(ev?.message || 'Runtime error').slice(0, 200);
    recentFeedbackErrors.push(`${new Date().toISOString().slice(11, 19)} [error] ${msg}`);
    if (recentFeedbackErrors.length > 12) recentFeedbackErrors.shift();
  });
  window.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    const reason = (ev?.reason as { message?: string } | undefined)?.message || String(ev?.reason || 'Unhandled rejection');
    recentFeedbackErrors.push(`${new Date().toISOString().slice(11, 19)} [rejection] ${String(reason).slice(0, 200)}`);
    if (recentFeedbackErrors.length > 12) recentFeedbackErrors.shift();
  });
}

// Mirror the backend scrubber (commands_feedback.rs scrub_local_text): the
// Tauri path re-scrubs server-side, but the renderer fetch fallback and the
// copy-to-GitHub markdown leave the device with only this pass, so it must
// cover the same shapes. Requiring a drive letter missed UNC shares
// (\\\\NAS\\Users\\<name>), rooted paths (\\Users\\<name>) and relative
// Users\\<name>; excluding apostrophes truncated O'Brien to O and leaked
// the rest. The profile name runs to the next separator or quote (spaces
// included), an apostrophe only ends it when not followed by a letter, and
// trailing spaces belong to the surrounding prose.
export function scrubFeedbackText(text: string): string {
  const input = String(text || '');
  const lower = input.toLowerCase();
  let out = '';
  let copied = 0;
  let i = 0;
  while (i < input.length) {
    let segLen = 0;
    if (lower.startsWith('users', i)) segLen = 5;
    else if (lower.startsWith('home', i)) segLen = 4;
    // Boundary = previous char is not an ASCII letter/digit. An allowlist
    // of wrappers missed backtick/bracket/brace/angle/comma/semicolon/
    // pipe/bold and fullwidth CJK wrappers around a relative path
    // (`Users\<name>` in markdown or Chinese prose), leaking the name;
    // a letter/digit before the segment means it is a longer segment
    // name (`myhome`, `xUsers`) and stays untouched. Over-redacting a
    // punctuation-prefixed look-alike in feedback text is the safe side.
    const beforeOk = i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]);
    const sep = input[i + segLen];
    if (!segLen || !beforeOk || (sep !== '\\' && sep !== '/')) {
      i += 1;
      continue;
    }
    // Repeated separators (`Users//<name>`) are still one profile path.
    let nameStart = i + segLen + 1;
    while (input[nameStart] === '\\' || input[nameStart] === '/') nameStart += 1;
    let nameEnd = nameStart;
    while (nameEnd < input.length) {
      const c = input[nameEnd];
      // Closing wrappers and list separators end the name too: without
      // them `[Users\alice]` eats the bracket, and `Users\alice,Users\bob`
      // swallows the second segment head so bob is never scanned.
      if ('\\/"\r\n\t`)]}>,;|*:，。；：）】」』〉》、'.includes(c)) break;
      if (c === "'") {
        const next = input[nameEnd + 1] || '';
        if (/[A-Za-z\u0080-\uffff]/.test(next)) {
          nameEnd += 1;
          continue;
        }
        break;
      }
      nameEnd += 1;
    }
    let spanEnd = nameEnd;
    while (spanEnd > nameStart && input[spanEnd - 1] === ' ') spanEnd -= 1;
    const name = input.slice(nameStart, spanEnd);
    if (name && name !== '%USER%' && name !== '~') {
      out += input.slice(copied, nameStart) + '%USER%';
      copied = spanEnd;
    }
    i = Math.max(nameEnd, nameStart);
  }
  out += input.slice(copied);
  // Same token threshold as the backend (>8 chars after the prefix), so a
  // short look-alike (ghp_example) stays but a real token is caught.
  return out.replace(
    /\b(gh[pousr]_[A-Za-z0-9_]{9,}|github_pat_[A-Za-z0-9_]{9,})\b/g,
    '[REDACTED_TOKEN]',
  );
}

function getApi(): BeepBridgeApi | undefined {
  return (window as unknown as { api?: BeepBridgeApi }).api;
}

function loadFeedbackHistory(): FeedbackHistoryItem[] {
  try {
    const raw = localStorage.getItem(FEEDBACK_HISTORY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed.slice(0, 8) as FeedbackHistoryItem[]) : [];
  } catch {
    return [];
  }
}

function compressFeedbackImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const maxSide = 1920;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const scale = Math.min(maxSide / width, maxSide / height);
          width = Math.max(1, Math.round(width * scale));
          height = Math.max(1, Math.round(height * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        let out = canvas.toDataURL('image/webp', 0.85);
        if (!out.startsWith('data:image/webp')) {
          out = canvas.toDataURL('image/jpeg', 0.85);
        }
        resolve(out);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function installFeedbackModal(deps: FeedbackModalDeps): FeedbackModalController {
  ensureErrorListeners();

  const feedbackModal = document.getElementById('feedback-modal');
  const feedbackBtn = document.getElementById('feedback-btn');
  const moreFeedbackBtn = document.getElementById('more-feedback-btn');
  const feedbackXBtn = document.getElementById('feedback-x-btn');
  const feedbackCancelBtn = document.getElementById('feedback-cancel-btn');
  const feedbackSubmitBtn = document.getElementById('feedback-submit-btn') as HTMLButtonElement | null;
  const feedbackChips = document.getElementById('feedback-chips');
  const feedbackTitleInput = document.getElementById('feedback-title-input') as HTMLInputElement | null;
  const feedbackDescInput = document.getElementById('feedback-desc-input') as HTMLTextAreaElement | null;
  const feedbackDropzone = document.getElementById('feedback-dropzone');
  const feedbackFileInput = document.getElementById('feedback-file-input') as HTMLInputElement | null;
  const feedbackThumbs = document.getElementById('feedback-thumbs');
  const feedbackShotCount = document.getElementById('feedback-shot-count');
  const feedbackIncludeDiag = document.getElementById('feedback-include-diag') as HTMLInputElement | null;
  const feedbackDiagPreview = document.getElementById('feedback-diag-preview');
  const feedbackResult = document.getElementById('feedback-result');
  const feedbackHistoryWrap = document.getElementById('feedback-history-wrap');
  const feedbackHistoryList = document.getElementById('feedback-history-list');
  const feedbackLightbox = document.getElementById('feedback-lightbox');
  const feedbackLightboxImg = document.getElementById('feedback-lightbox-img') as HTMLImageElement | null;

  let feedbackCategory: FeedbackCategory = 'bug';
  let feedbackScreenshots: string[] = [];
  let feedbackSubmitting = false;

  function collectDiagnostics(): string {
    const mods = deps.getMods();
    const totalMods = Array.isArray(mods) ? mods.length : 0;
    const activeCount = Array.isArray(mods) ? mods.filter((m) => deps.isActiveSlot(m)).length : 0;
    const steamCount = Array.isArray(mods) ? mods.filter((m) => m.source === 'steam').length : 0;
    const config = deps.getConfig();
    const api = getApi();
    const locale = (config && config.language) || document.documentElement.lang || 'en';
    const lines = [
      `BEEP Version: ${deps.getAppVersionTag() || 'unknown'}`,
      `Platform: ${api?.platform || navigator.platform || 'unknown'}`,
      `Locale: ${locale}`,
      `Theme: ${document.body.classList.contains('kenshi-theme') ? 'kenshi' : 'dark'}`,
      `Game Folder Configured: ${Boolean(config && config.gamePath)}`,
      `Steam Workshop Configured: ${Boolean(config && config.steamPath)}`,
      `Proxy Configured: ${Boolean(config && config.proxyUrl)}`,
      `Mods: ${totalMods} total / ${activeCount} active / ${steamCount} steam`,
    ];

    const translateProviders = deps.getTranslateProviders();
    if (Array.isArray(translateProviders) && translateProviders.length > 0) {
      const p = translateProviders[0];
      lines.push(`Unilang: ${p.status || 'unknown'}${p.version ? ` (${p.version})` : ''}`);
    }
    const externalTools = deps.getExternalTools();
    if (externalTools) {
      const kp = externalTools.kenshiPatcher?.found ? 'found' : 'missing';
      const kf = externalTools.kenshiFixer?.found ? 'found' : 'missing';
      lines.push(`External Tools: KenshiPatcher=${kp}, KenshiFixer=${kf}`);
    }
    if (recentFeedbackErrors.length > 0) {
      lines.push('', 'Recent Errors:', ...recentFeedbackErrors);
    }
    return scrubFeedbackText(lines.join('\n'));
  }

  function renderFeedbackHistory(): void {
    if (!feedbackHistoryWrap || !feedbackHistoryList) return;
    const items = loadFeedbackHistory();
    if (items.length === 0) {
      feedbackHistoryWrap.classList.add('hidden');
      feedbackHistoryList.innerHTML = '';
      return;
    }
    feedbackHistoryWrap.classList.remove('hidden');
    feedbackHistoryList.innerHTML = '';
    for (const item of items.slice(0, 5)) {
      const row = document.createElement('div');
      row.className = 'feedback-history-row';

      const main = document.createElement('div');
      main.className = 'feedback-history-main';
      const titleEl = document.createElement('div');
      titleEl.className = 'feedback-history-title';
      titleEl.textContent = item.title || item.id;
      const metaEl = document.createElement('div');
      metaEl.className = 'feedback-history-meta';
      const tag = item.github_issue_number > 0 ? `#${item.github_issue_number}` : item.id;
      metaEl.textContent = `${tag} · ${item.status || 'submitted'}`;
      main.appendChild(titleEl);
      main.appendChild(metaEl);
      row.appendChild(main);

      if (item.github_issue_url) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn';
        openBtn.textContent = t('feedback.openIssue');
        openBtn.addEventListener('click', () => {
          getApi()?.openExternal?.(item.github_issue_url);
        });
        row.appendChild(openBtn);
      }
      feedbackHistoryList.appendChild(row);
    }
  }

  function saveFeedbackHistoryItem(item: FeedbackHistoryItem): void {
    const list = loadFeedbackHistory().filter((x) => x.id !== item.id);
    list.unshift(item);
    try {
      localStorage.setItem(FEEDBACK_HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
    } catch {
      // ignore storage quota errors
    }
    renderFeedbackHistory();
  }

  function renderFeedbackThumbs(): void {
    if (!feedbackThumbs || !feedbackShotCount) return;
    feedbackShotCount.textContent = `${feedbackScreenshots.length} / ${FEEDBACK_MAX_SHOTS}`;
    if (feedbackScreenshots.length === 0) {
      feedbackThumbs.classList.add('hidden');
      feedbackThumbs.innerHTML = '';
      return;
    }
    feedbackThumbs.classList.remove('hidden');
    feedbackThumbs.innerHTML = '';
    feedbackScreenshots.forEach((dataUrl, idx) => {
      const item = document.createElement('div');
      item.className = 'feedback-thumb-item';

      const img = document.createElement('img');
      img.src = dataUrl;
      img.alt = `Screenshot ${idx + 1}`;
      img.addEventListener('click', () => {
        if (feedbackLightbox && feedbackLightboxImg) {
          feedbackLightboxImg.src = dataUrl;
          feedbackLightbox.classList.remove('hidden');
        }
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'feedback-thumb-remove';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        feedbackScreenshots.splice(idx, 1);
        renderFeedbackThumbs();
      });

      item.appendChild(img);
      item.appendChild(del);
      feedbackThumbs.appendChild(item);
    });
  }

  async function addFeedbackImageFiles(files: FileList | File[] | null | undefined): Promise<void> {
    const list = Array.from(files || []).filter((f) => f && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(f.type));
    if (list.length === 0) return;

    for (const file of list) {
      if (feedbackScreenshots.length >= FEEDBACK_MAX_SHOTS) {
        deps.showToast(t('feedback.maxScreenshots', { max: FEEDBACK_MAX_SHOTS }), 'warn');
        break;
      }
      try {
        const compressed = await compressFeedbackImage(file);
        feedbackScreenshots.push(compressed);
      } catch {
        deps.showToast(t('feedback.imageReadError'), 'error');
      }
    }
    renderFeedbackThumbs();
  }

  function buildFeedbackMarkdownFallback(): string {
    const title = (feedbackTitleInput?.value || '').trim();
    const desc = (feedbackDescInput?.value || '').trim();
    const diag = feedbackIncludeDiag?.checked ? collectDiagnostics() : '';
    const parts = [`### [${feedbackCategory}] ${scrubFeedbackText(title)}`, '', scrubFeedbackText(desc) || '(No description)'];
    if (diag) {
      parts.push('', '```text', diag, '```');
    }
    return parts.join('\n');
  }

  function showFeedbackResult(kind: 'ok' | 'info' | 'err', renderFn: (box: HTMLElement) => void): void {
    if (!feedbackResult) return;
    feedbackResult.className = `feedback-result ${kind}`;
    feedbackResult.innerHTML = '';
    renderFn(feedbackResult);
    feedbackResult.classList.remove('hidden');
  }

  function open(initialCategory?: FeedbackCategory): void {
    if (!feedbackModal) return;
    deps.closeDropdowns();
    if (initialCategory) {
      feedbackCategory = initialCategory;
      feedbackChips?.querySelectorAll<HTMLElement>('.feedback-chip').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.category === feedbackCategory);
      });
    }
    if (feedbackDiagPreview) {
      feedbackDiagPreview.textContent = collectDiagnostics();
    }
    if (feedbackResult) {
      feedbackResult.classList.add('hidden');
      feedbackResult.innerHTML = '';
    }
    renderFeedbackThumbs();
    renderFeedbackHistory();
    feedbackModal.classList.remove('hidden');
    setTimeout(() => feedbackTitleInput?.focus(), 30);
  }

  function close(): void {
    feedbackModal?.classList.add('hidden');
    feedbackLightbox?.classList.add('hidden');
  }

  function showFeedbackSubmitError(errText: string): void {
    showFeedbackResult('err', (box) => {
      const msg = document.createElement('div');
      msg.textContent = `${t('feedback.submitFailed')}: ${errText}`;
      const actions = document.createElement('div');
      actions.className = 'feedback-result-actions';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn';
      copyBtn.textContent = t('feedback.copyFallback');
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(buildFeedbackMarkdownFallback());
        deps.showToast(t('feedback.fallbackCopied'), 'success');
        getApi()?.openExternal?.(`${deps.getRepoUrl()}/issues/new`);
      });
      actions.appendChild(copyBtn);
      box.appendChild(msg);
      box.appendChild(actions);
    });
  }

  async function submitFeedbackForm(options: { forceCreate?: boolean } = {}): Promise<void> {
    if (feedbackSubmitting) return;
    const title = (feedbackTitleInput?.value || '').trim();
    if (title.length < 2) {
      deps.showToast(t('feedback.titleRequired'), 'warn');
      feedbackTitleInput?.focus();
      return;
    }

    feedbackSubmitting = true;
    if (feedbackSubmitBtn) {
      feedbackSubmitBtn.disabled = true;
      feedbackSubmitBtn.textContent = t('feedback.submitting');
    }

    const config = deps.getConfig();
    const locale = (config && config.language) || document.documentElement.lang || 'en';
    const payload: FeedbackSubmitPayload = {
      category: feedbackCategory,
      title: scrubFeedbackText(title),
      description: scrubFeedbackText((feedbackDescInput?.value || '').trim()),
      locale,
      diagnostics: feedbackIncludeDiag?.checked ? collectDiagnostics() : '',
      screenshotsB64: feedbackScreenshots.slice(0, FEEDBACK_MAX_SHOTS),
      forceCreate: Boolean(options.forceCreate),
    };

    try {
      let res: FeedbackSubmitResponse;
      const api = getApi();
      if (api && typeof api.submitFeedback === 'function') {
        res = await api.submitFeedback(payload);
      } else {
        const resp = await fetch(`${FEEDBACK_RELAY_URL}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Feedback-App': FEEDBACK_APP_ID },
          body: JSON.stringify({
            app: FEEDBACK_APP_ID,
            category: payload.category,
            title: payload.title,
            description: payload.description,
            app_version: deps.getAppVersionTag() || 'web',
            channel: 'web',
            os: navigator.platform || 'unknown',
            locale: payload.locale,
            diagnostics: payload.diagnostics,
            screenshots_b64: payload.screenshotsB64,
            force_create: payload.forceCreate,
          }),
        });
        res = (await resp.json()) as FeedbackSubmitResponse;
      }

      if (res && res.ok) {
        if (res.status === 'faq' && res.faq_reply) {
          showFeedbackResult('info', (box) => {
            const heading = document.createElement('div');
            heading.textContent = t('feedback.faqTitle');
            const pre = document.createElement('div');
            pre.className = 'feedback-faq-text';
            pre.textContent = res.faq_reply ?? '';
            const actions = document.createElement('div');
            actions.className = 'feedback-result-actions';
            const forceBtn = document.createElement('button');
            forceBtn.type = 'button';
            forceBtn.className = 'btn';
            forceBtn.textContent = t('feedback.forceSubmit');
            forceBtn.addEventListener('click', () => {
              void submitFeedbackForm({ forceCreate: true });
            });
            actions.appendChild(forceBtn);
            box.appendChild(heading);
            box.appendChild(pre);
            box.appendChild(actions);
          });
        } else {
          const issueNo = Number(res.github_issue_number || 0);
          const issueUrl = String(res.github_issue_url || '');
          saveFeedbackHistoryItem({
            id: res.id || `FB-${Date.now()}`,
            title,
            status: res.status || 'synced',
            github_issue_number: issueNo,
            github_issue_url: issueUrl,
            createdAt: Date.now(),
          });

          showFeedbackResult('ok', (box) => {
            const msg = document.createElement('div');
            if (res.status === 'duplicate' && issueNo > 0) {
              msg.textContent = t('feedback.duplicateMatched', { num: issueNo });
            } else if (issueNo > 0) {
              msg.textContent = t('feedback.submittedIssue', { num: issueNo });
            } else {
              msg.textContent = t('feedback.submittedQueued', { id: res.id || '' });
            }
            box.appendChild(msg);
            if (issueUrl) {
              const actions = document.createElement('div');
              actions.className = 'feedback-result-actions';
              const openBtn = document.createElement('button');
              openBtn.type = 'button';
              openBtn.className = 'btn btn-primary';
              openBtn.textContent = t('feedback.openIssue');
              openBtn.addEventListener('click', () => getApi()?.openExternal?.(issueUrl));
              const copyBtn = document.createElement('button');
              copyBtn.type = 'button';
              copyBtn.className = 'btn';
              copyBtn.textContent = t('feedback.copyLink');
              copyBtn.addEventListener('click', () => {
                void navigator.clipboard?.writeText(issueUrl);
                deps.showToast(t('feedback.linkCopied'), 'success');
              });
              actions.appendChild(openBtn);
              actions.appendChild(copyBtn);
              box.appendChild(actions);
            }
          });

          if (feedbackTitleInput) feedbackTitleInput.value = '';
          if (feedbackDescInput) feedbackDescInput.value = '';
          feedbackScreenshots = [];
          renderFeedbackThumbs();
        }
      } else {
        showFeedbackSubmitError((res && res.error) || t('feedback.submitFailed'));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showFeedbackSubmitError(message);
    } finally {
      feedbackSubmitting = false;
      if (feedbackSubmitBtn) {
        feedbackSubmitBtn.disabled = false;
        feedbackSubmitBtn.textContent = t('feedback.submit');
      }
    }
  }

  feedbackBtn?.addEventListener('click', () => open());
  moreFeedbackBtn?.addEventListener('click', () => open());
  feedbackXBtn?.addEventListener('click', close);
  feedbackCancelBtn?.addEventListener('click', close);
  feedbackSubmitBtn?.addEventListener('click', () => void submitFeedbackForm());
  feedbackLightbox?.addEventListener('click', () => feedbackLightbox.classList.add('hidden'));

  feedbackModal?.addEventListener('click', (e) => {
    if (e.target === feedbackModal) close();
  });

  feedbackChips?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest<HTMLElement>('.feedback-chip');
    const cat = btn?.dataset.category as FeedbackCategory | undefined;
    if (!btn || !cat) return;
    feedbackCategory = cat;
    feedbackChips.querySelectorAll('.feedback-chip').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
  });

  feedbackDropzone?.addEventListener('click', () => feedbackFileInput?.click());
  feedbackDropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      feedbackFileInput?.click();
    }
  });
  feedbackFileInput?.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    void addFeedbackImageFiles(input.files);
    input.value = '';
  });
  feedbackDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    feedbackDropzone.classList.add('dragover');
  });
  feedbackDropzone?.addEventListener('dragleave', () => {
    feedbackDropzone.classList.remove('dragover');
  });
  feedbackDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    feedbackDropzone.classList.remove('dragover');
    void addFeedbackImageFiles(e.dataTransfer?.files);
  });

  document.addEventListener('paste', (e) => {
    if (!feedbackModal || feedbackModal.classList.contains('hidden')) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null);
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addFeedbackImageFiles(imageFiles);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (feedbackLightbox && !feedbackLightbox.classList.contains('hidden')) {
        feedbackLightbox.classList.add('hidden');
        return;
      }
      if (feedbackModal && !feedbackModal.classList.contains('hidden')) {
        close();
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      const mainScreen = deps.getMainScreen();
      if (mainScreen && !mainScreen.classList.contains('hidden')) {
        e.preventDefault();
        open();
      }
    }
  });

  return { open, close, collectDiagnostics };
}
