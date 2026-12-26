#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'renderer', 'locales');
const HTML_PATH = path.join(ROOT, 'renderer', 'index.html');
const APP_JS_PATH = path.join(ROOT, 'renderer', 'app.js');
const SRC_DIR = path.join(ROOT, 'renderer', 'src');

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
    for (const m of js.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*[,)]/g)) {
      if (!m[1].endsWith('.') && !(m[1] in en)) missingInEn.add(`${label}:${m[1]}`);
    }
    // t(cond ? 'key.a' : 'key.b') — neither branch matches the plain t('...') scan.
    for (const m of js.matchAll(/\bt\([^'")]*\?\s*'([a-zA-Z0-9_.-]+)'\s*:\s*'([a-zA-Z0-9_.-]+)'/g)) {
      for (const key of [m[1], m[2]]) {
        if (!(key in en)) missingInEn.add(`${label}-ternary:${key}`);
      }
    }
    // Keys referenced through metadata tables: { key: '...', placeholderKey: '...' }
    for (const m of js.matchAll(/\b(?:key|placeholderKey|labelKey|titleKey|reasonKey)\s*:\s*'([a-zA-Z0-9_.-]+)'/g)) {
      if (!(m[1] in en)) missingInEn.add(`${label}-meta:${m[1]}`);
    }
    // data-i18n attributes built inside JS template strings.
    for (const m of js.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
      if (!(m[1] in en)) missingInEn.add(`${label}-html:${m[1]}`);
    }
    // Dynamic prefixes: t('prefix.' + x) and t(`prefix.${x}`) must be declared
    // in DYNAMIC_KEY_SUFFIXES, and every declared suffix must exist in en.json.
    for (const m of js.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+\.)'\s*\+/g)) dynamicPrefixes.add(m[1]);
    for (const m of js.matchAll(/\bt\(`([a-zA-Z0-9_.-]+\.)\$\{/g)) dynamicPrefixes.add(m[1]);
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

main();
