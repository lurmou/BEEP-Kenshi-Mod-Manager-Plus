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

let currentLocale = 'en';
let strings: Record<string, string> = {};
let fallbackStrings: Record<string, string> = {};

async function loadLocale(locale: string): Promise<Record<string, string>> {
  try {
    const resp = await fetch(`locales/${locale}.json`);
    return (await resp.json()) as Record<string, string>;
  } catch {
    console.warn(`Failed to load locale: ${locale}`);
    return {};
  }
}

export async function initI18n(locale?: string): Promise<void> {
  currentLocale = locale || 'en';
  fallbackStrings = await loadLocale('en');
  if (currentLocale !== 'en') {
    strings = await loadLocale(currentLocale);
  } else {
    strings = fallbackStrings;
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLocale;
    updateDOM();
  }
}

export async function setLocale(locale: string): Promise<void> {
  currentLocale = locale;
  if (locale !== 'en') {
    strings = await loadLocale(locale);
  } else {
    strings = fallbackStrings;
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLocale;
    updateDOM();
  }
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
