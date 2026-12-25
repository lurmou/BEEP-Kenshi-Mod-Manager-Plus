// Strict TypeScript i18n translation engine for BEEP Kenshi Mod Manager Plus.

export const SUPPORTED_LOCALES: Record<string, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  ja: '日本語',
  ko: '한국어',
  pl: 'Polski',
  pt: 'Português',
  ru: 'Русский',
  tr: 'Türkçe',
  zh: '中文',
};

/**
 * Map an arbitrary language tag to a shipped locale file. Saved config
 * values are not guaranteed to be bare codes: BCP 47 tags from the OS or
 * browser (`zh-CN`, `en-US`, `pt-BR`), POSIX forms (`zh_CN.UTF-8`), and
 * case/whitespace variants all name a supported language, but fetching
 * `locales/zh-CN.json` misses and silently renders English while
 * `currentLocale` claims Chinese. Only the primary language subtag
 * matters here — every shipped locale is a bare language code.
 */
export function normalizeLocale(locale: string | null | undefined): string {
  const primary = String(locale || '')
    .trim()
    .toLowerCase()
    .split(/[-_.@]/)[0];
  return Object.prototype.hasOwnProperty.call(SUPPORTED_LOCALES, primary) ? primary : 'en';
}

let currentLocale = 'en';
let strings: Record<string, string> = {};
let fallbackStrings: Record<string, string> = {};
let fallbackPromise: Promise<Record<string, string>> | null = null;
// Latest-request-wins: locale files load asynchronously, so two rapid
// switches can resolve out of order. Without a sequence guard the slower
// (older) load overwrites the newer choice, leaving currentLocale naming
// one language while every string renders in another.
let localeRequestSeq = 0;

async function loadLocale(locale: string): Promise<Record<string, string>> {
  try {
    const resp = await fetch(`locales/${locale}.json`);
    return (await resp.json()) as Record<string, string>;
  } catch {
    console.warn(`Failed to load locale: ${locale}`);
    return {};
  }
}

function loadFallback(): Promise<Record<string, string>> {
  if (!fallbackPromise) {
    fallbackPromise = loadLocale('en').then((loaded) => {
      fallbackStrings = loaded;
      return loaded;
    });
  }
  return fallbackPromise;
}

async function applyLocale(rawLocale: string): Promise<void> {
  const locale = normalizeLocale(rawLocale);
  const seq = ++localeRequestSeq;
  currentLocale = locale;
  const [fallback, loaded] = await Promise.all([
    loadFallback(),
    locale === 'en' ? Promise.resolve(null) : loadLocale(locale),
  ]);
  if (seq !== localeRequestSeq) return; // a newer switch superseded this one
  strings = loaded ?? fallback;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLocale;
    updateDOM();
  }
}

export async function initI18n(locale?: string): Promise<void> {
  await applyLocale(locale || 'en');
}

export async function setLocale(locale: string): Promise<void> {
  await applyLocale(locale);
}

export function t(key: string | null | undefined, params?: Record<string, string | number>): string {
  if (!key) return '';
  const str = strings[key] || fallbackStrings[key] || key;
  if (!params) return str;
  // Single pass with a replacer function: parameter values are inserted
  // literally. A string replacement would interpret $&, $$, $' and $` in
  // user-controlled values (profile/mod names, error text) as substitution
  // patterns, and sequential per-key passes would re-expand placeholders
  // that appear inside an earlier value.
  return str.replace(/\{([^{}]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

export function setFormattedStrongText(el: Element, text: string | null | undefined): void {
  el.textContent = '';
  const str = String(text || '');
  const parts = str.split(/(<strong>[\s\S]*?<\/strong>)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith('<strong>') && part.endsWith('</strong>')) {
      const strong = document.createElement('strong');
      strong.textContent = part.slice(8, -9);
      el.appendChild(strong);
    } else {
      el.appendChild(document.createTextNode(part));
    }
  }
}

export function updateDOM(): void {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    el.textContent = t(key);
  });
  document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.placeholder = t(key);
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    el.title = t(key);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html');
    setFormattedStrongText(el, t(key));
  });
}

export function getCurrentLocale(): string {
  return currentLocale;
}
