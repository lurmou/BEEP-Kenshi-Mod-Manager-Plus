// Simple i18n translation system
// Loads JSON locale files, provides t(key, params) function,
// and updateDOM() to refresh all [data-i18n] elements.

const SUPPORTED_LOCALES = {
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
let strings = {};
let fallbackStrings = {};

async function loadLocale(locale) {
  try {
    const resp = await fetch(`locales/${locale}.json`);
    return await resp.json();
  } catch {
    console.warn(`Failed to load locale: ${locale}`);
    return {};
  }
}

async function initI18n(locale) {
  currentLocale = locale || 'en';
  fallbackStrings = await loadLocale('en');
  if (currentLocale !== 'en') {
    strings = await loadLocale(currentLocale);
  } else {
    strings = fallbackStrings;
  }
  document.documentElement.lang = currentLocale;
  updateDOM();
}

async function setLocale(locale) {
  currentLocale = locale;
  if (locale !== 'en') {
    strings = await loadLocale(locale);
  } else {
    strings = fallbackStrings;
  }
  document.documentElement.lang = currentLocale;
  updateDOM();
}

// Translate a key with optional interpolation: t('key', { count: 5 })
// Placeholders in strings use {name} syntax: "Found {count} mods"
function t(key, params) {
  let str = strings[key] || fallbackStrings[key] || key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
    }
  }
  return str;
}

// Render localized tutorial strings containing only <strong>...</strong> without innerHTML.
function setFormattedStrongText(el, text) {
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

// Update all DOM elements with data-i18n attribute
function updateDOM() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    el.placeholder = t(key);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    el.title = t(key);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html');
    setFormattedStrongText(el, t(key));
  });
}

function getCurrentLocale() {
  return currentLocale;
}
