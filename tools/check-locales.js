#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'renderer', 'locales');
const HTML_PATH = path.join(ROOT, 'renderer', 'index.html');
const APP_JS_PATH = path.join(ROOT, 'renderer', 'app.js');
const SRC_DIR = path.join(ROOT, 'renderer', 'src');
const I18N_PATH = path.join(SRC_DIR, 'lib', 'i18n.ts');

// Keys built dynamically in the renderer sources: t(`deps.status.${status}`), t('zoneMap.' + zoneLayer).
// Every dynamic prefix used in code must be declared here with its full suffix set,
// so removing/renaming one of those keys from the locales fails this check instead
// of silently rendering the raw key at runtime.
const DYNAMIC_KEY_SUFFIXES = {
  'deps.status.': ['ok', 'missing', 'inactive', 'order'],
  'zoneMap.': ['exterior', 'interior'],
};

// JSON.parse silently keeps the last of duplicate keys, so scan the raw text for
// top-level keys (locale files are flat objects) and report repeats.
function findDuplicateKeys(raw) {
  const seen = new Set();
  const dupes = new Set();
  let depth = 0;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < raw.length && raw[j] !== '"') {
        if (raw[j] === '\\') j += 1;
        j += 1;
      }
      if (depth === 1) {
        let k = j + 1;
        while (k < raw.length && /\s/.test(raw[k])) k += 1;
        if (raw[k] === ':') {
          const key = JSON.parse(raw.slice(i, j + 1));
          if (seen.has(key)) dupes.add(key);
          seen.add(key);
        }
      }
      i = j + 1;
    } else {
      if (ch === '{' || ch === '[') depth += 1;
      if (ch === '}' || ch === ']') depth -= 1;
      i += 1;
    }
  }
  return [...dupes];
}

function extractPlaceholders(str) {
  const matches = String(str).match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(matches)].sort((a, b) => a.localeCompare(b));
}

// Collect every locale key a renderer source references, in all the shapes
// the codebase actually uses. A shape missed here is a key that can be
// deleted from every locale while this check still passes, rendering the
// raw key at runtime (modal.close shipped that way; the lookup-table,
// variable-ternary and setAttribute shapes below were likewise unscanned,
// covering 25 keys).
function collectReferencedKeys(js, label, en, missingInEn, dynamicPrefixes) {
  const check = (via, key) => {
    if (!(key in en)) missingInEn.add(`${label}${via}:${key}`);
  };
  for (const m of js.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*[,)]/g)) {
    if (!m[1].endsWith('.')) check('', m[1]);
  }
  // t(cond ? 'key.a' : 'key.b') — neither branch matches the plain t('...') scan.
  for (const m of js.matchAll(/\bt\([^'")]*\?\s*'([a-zA-Z0-9_.-]+)'\s*:\s*'([a-zA-Z0-9_.-]+)'/g)) {
    check('-ternary', m[1]);
    check('-ternary', m[2]);
  }
  // Keys referenced through metadata tables: { key: '...', placeholderKey: '...' }
  for (const m of js.matchAll(/\b(?:key|placeholderKey|labelKey|titleKey|reasonKey)\s*:\s*'([a-zA-Z0-9_.-]+)'/g)) {
    check('-meta', m[1]);
  }
  // data-i18n attributes built inside JS template strings.
  for (const m of js.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
    check('-html', m[1]);
  }
  // data-i18n set programmatically: el.setAttribute('data-i18n', 'key').
  for (const m of js.matchAll(/setAttribute\(\s*'data-i18n(?:-[a-z]+)?'\s*,\s*'([a-zA-Z0-9_.-]+)'\s*\)/g)) {
    check('-setattr', m[1]);
  }
  // Keys held in lookup tables ({ ASSET: 'conflicts.typeAsset' },
  // { 'animations': 'category.animations' }) or assigned through a variable
  // ternary (const reasonKey = cond ? 'quickSort.reasonTag' : '...') and
  // only later passed to t(variable): the dotted literal sits after a ':'
  // or '?' with no t( anywhere near it. Dotted literals in those positions
  // are locale keys in this codebase (storage keys and filenames such as
  // 'beep.translate.targetLang' / 'mods.cfg.backup' never appear there);
  // a future non-key dotted value in a table will fail here and needs a
  // deliberate exception, which is the point.
  for (const m of js.matchAll(/[?:]\s*(['"])([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)\1/g)) {
    check('-table', m[2]);
  }
  // Dynamic prefixes: t('prefix.' + x) and t(`prefix.${x}`) must be declared
  // in DYNAMIC_KEY_SUFFIXES, and every declared suffix must exist in en.json.
  for (const m of js.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+\.)'\s*\+/g)) dynamicPrefixes.add(m[1]);
  for (const m of js.matchAll(/\bt\(`([a-zA-Z0-9_.-]+\.)\$\{/g)) dynamicPrefixes.add(m[1]);
}

// The shipped language set is declared in three places that must agree:
// SUPPORTED_LOCALES in i18n.ts (normalizeLocale only accepts these, and
// applyLocale fetches locales/<code>.json), the locale files on disk, and
// every language <select> in index.html. Checking only the files present
// against en.json misses a deleted locale file (the UI still offers the
// language, the fetch fails, and every string silently falls back to
// English) and an orphan file no code path can ever select.
function parseSupportedLocales(ts) {
  const block = ts.match(/SUPPORTED_LOCALES[^=]*=\s*\{([\s\S]*?)\};/);
  if (!block) return [];
  const codes = [];
  for (const m of block[1].matchAll(/^\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z][A-Za-z0-9_-]*))\s*:/gm)) {
    codes.push(m[1] || m[2] || m[3]);
  }
  return codes;
}

function parseLanguageSelects(html) {
  const selects = [];
  for (const m of html.matchAll(/<select\b[^>]*\bid="([^"]*language[^"]*)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const values = [...m[2].matchAll(/<option\b[^>]*\bvalue="([^"]*)"/g)].map((o) => o[1]);
    selects.push({ id: m[1], values });
  }
  return selects;
}

// Compare one declared set against SUPPORTED_LOCALES. Returns human-readable
// problems; an empty array means the sets agree exactly (no missing, extra
// or duplicate entries).
function localeSetProblems(label, supported, actual) {
  const problems = [];
  const seen = new Set();
  for (const code of actual) {
    if (seen.has(code)) problems.push(`${label}: duplicate '${code}'`);
    seen.add(code);
  }
  for (const code of supported) {
    if (!seen.has(code)) problems.push(`${label}: missing '${code}'`);
  }
  for (const code of seen) {
    if (!supported.includes(code)) problems.push(`${label}: unexpected '${code}'`);
  }
  return problems;
}

function main() {
  const enPath = path.join(LOCALES_DIR, 'en.json');
  const enRaw = fs.readFileSync(enPath, 'utf8');
  const en = JSON.parse(enRaw);
  const enKeys = Object.keys(en);

  let hasError = false;
  const enDupes = findDuplicateKeys(enRaw);
  if (enDupes.length > 0) {
    console.error('Duplicate keys in en.json:', enDupes);
    hasError = true;
  }

  // 1. Verify HTML data-i18n* and JS t('...') keys exist in en.json
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const missingInEn = new Set();
  for (const m of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
    if (!(m[1] in en)) missingInEn.add(`HTML:${m[1]}`);
  }
  // The strict-TS migration moved nearly every t() call out of app.js into
  // renderer/src/**/*.ts (app.js itself has none left), so scanning only
  // app.js checked almost nothing: a key referenced solely from TS could be
  // missing from every locale and still pass, rendering the raw key at
  // runtime (modal.close shipped that way). Scan every renderer source.
  const sourceFiles = [APP_JS_PATH];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) sourceFiles.push(full);
    }
  };
  walk(SRC_DIR);
  const dynamicPrefixes = new Set();
  for (const file of sourceFiles) {
    const js = fs.readFileSync(file, 'utf8');
    const label = path.relative(ROOT, file);
    collectReferencedKeys(js, label, en, missingInEn, dynamicPrefixes);
  }
  for (const prefix of dynamicPrefixes) {
    const suffixes = DYNAMIC_KEY_SUFFIXES[prefix];
    if (!suffixes) {
      missingInEn.add(`dynamic-undeclared:${prefix}* (declare suffixes in tools/check-locales.js)`);
      continue;
    }
    for (const suffix of suffixes) {
      if (!(`${prefix}${suffix}` in en)) missingInEn.add(`dynamic:${prefix}${suffix}`);
    }
  }
  if (missingInEn.size > 0) {
    console.error('Keys referenced in code but missing from en.json:', [...missingInEn]);
    hasError = true;
  }

  // 2. Verify every locale file against en.json
  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'en.json')
    .sort((a, b) => a.localeCompare(b));

  // 2a. The declared language set, the files on disk and every language
  // select must name exactly the same locales (see parseSupportedLocales).
  const supported = parseSupportedLocales(fs.readFileSync(I18N_PATH, 'utf8'));
  if (supported.length === 0) {
    console.error('Could not parse SUPPORTED_LOCALES from renderer/src/lib/i18n.ts');
    hasError = true;
  } else {
    const onDisk = ['en', ...files.map((f) => f.slice(0, -'.json'.length))];
    const selects = parseLanguageSelects(html);
    if (selects.length === 0) {
      console.error('No language <select> found in renderer/index.html');
      hasError = true;
    }
    const setProblems = [
      ...localeSetProblems('locale files', supported, onDisk),
      ...selects.flatMap((s) => localeSetProblems(`select#${s.id}`, supported, s.values)),
    ];
    if (setProblems.length > 0) {
      console.error('Locale set mismatch:', setProblems);
      hasError = true;
    }
  }

  for (const file of files) {
    const filePath = path.join(LOCALES_DIR, file);
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    const duplicateKeys = findDuplicateKeys(raw);
    const keys = Object.keys(data);

    const missing = enKeys.filter((k) => !(k in data));
    const extra = keys.filter((k) => !(k in en));
    const empty = enKeys.filter((k) => k in data && String(data[k]).trim() === '' && String(en[k]).trim() !== '');
    const badPlaceholders = [];

    for (const k of enKeys) {
      if (!(k in data)) continue;
      const expected = extractPlaceholders(en[k]);
      const actual = extractPlaceholders(data[k]);
      if (expected.join(',') !== actual.join(',')) {
        badPlaceholders.push({ key: k, expected, actual });
      }
    }

    const ok =
      missing.length === 0 &&
      extra.length === 0 &&
      empty.length === 0 &&
      badPlaceholders.length === 0 &&
      duplicateKeys.length === 0;
    console.log(
      `${file.padEnd(8)} total=${keys.length}/${enKeys.length} missing=${missing.length} extra=${extra.length} empty=${empty.length} badPlaceholders=${badPlaceholders.length} duplicateKeys=${duplicateKeys.length}${ok ? ' OK' : ' FAIL'}`
    );
    if (!ok) {
      hasError = true;
      if (missing.length > 0) console.error(`  missing sample:`, missing.slice(0, 8));
      if (extra.length > 0) console.error(`  extra:`, extra.slice(0, 8));
      if (empty.length > 0) console.error(`  empty:`, empty.slice(0, 8));
      if (badPlaceholders.length > 0) console.error(`  badPlaceholders:`, badPlaceholders.slice(0, 8));
      if (duplicateKeys.length > 0) console.error(`  duplicateKeys:`, duplicateKeys.slice(0, 8));
    }
  }

  if (hasError) {
    process.exitCode = 1;
  } else {
    console.log(`All ${files.length + 1} locale files verified cleanly (${enKeys.length} keys each).`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  collectReferencedKeys,
  findDuplicateKeys,
  extractPlaceholders,
  parseSupportedLocales,
  parseLanguageSelects,
  localeSetProblems,
};
