#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES_DIR = path.join(ROOT, 'renderer', 'locales');
const HTML_PATH = path.join(ROOT, 'renderer', 'index.html');
const APP_JS_PATH = path.join(ROOT, 'renderer', 'app.js');

function extractPlaceholders(str) {
  const matches = String(str).match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(matches)].sort((a, b) => a.localeCompare(b));
}

function main() {
  const enPath = path.join(LOCALES_DIR, 'en.json');
  const en = JSON.parse(fs.readFileSync(enPath, 'utf8'));
  const enKeys = Object.keys(en);

  let hasError = false;

  // 1. Verify HTML data-i18n* and JS t('...') keys exist in en.json
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const js = fs.readFileSync(APP_JS_PATH, 'utf8');
  const missingInEn = new Set();
  for (const m of html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)) {
    if (!(m[1] in en)) missingInEn.add(`HTML:${m[1]}`);
  }
  for (const m of js.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*[,)]/g)) {
    if (!m[1].endsWith('.') && !(m[1] in en)) missingInEn.add(`JS:${m[1]}`);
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
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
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

    const ok = missing.length === 0 && extra.length === 0 && empty.length === 0 && badPlaceholders.length === 0;
    console.log(
      `${file.padEnd(8)} total=${keys.length}/${enKeys.length} missing=${missing.length} extra=${extra.length} empty=${empty.length} badPlaceholders=${badPlaceholders.length}${ok ? ' OK' : ' FAIL'}`
    );
    if (!ok) {
      hasError = true;
      if (missing.length > 0) console.error(`  missing sample:`, missing.slice(0, 8));
      if (extra.length > 0) console.error(`  extra:`, extra.slice(0, 8));
      if (empty.length > 0) console.error(`  empty:`, empty.slice(0, 8));
      if (badPlaceholders.length > 0) console.error(`  badPlaceholders:`, badPlaceholders.slice(0, 8));
    }
  }

  if (hasError) {
    process.exitCode = 1;
  } else {
    console.log(`All ${files.length + 1} locale files verified cleanly (${enKeys.length} keys each).`);
  }
}

main();
