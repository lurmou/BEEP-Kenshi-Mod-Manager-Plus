#!/usr/bin/env node
'use strict';

// Regression tests for the locale-key scanner in tools/check-locales.js.
// Every reference shape used in renderer/src must be collected: a missed
// shape lets a key be deleted from every locale while the check passes,
// rendering the raw key at runtime.

const assert = require('assert');
const {
  collectReferencedKeys,
  parseSupportedLocales,
  parseLanguageSelects,
  localeSetProblems,
} = require('./check-locales.js');

function scan(js, en) {
  const missing = new Set();
  const dynamicPrefixes = new Set();
  collectReferencedKeys(js, 'test.ts', en, missing, dynamicPrefixes);
  return { missing: [...missing].sort((a, b) => a.localeCompare(b)), dynamicPrefixes: [...dynamicPrefixes].sort((a, b) => a.localeCompare(b)) };
}

const EN = {
  'plain.key': 'x',
  'ternary.a': 'x',
  'ternary.b': 'x',
  'meta.key': 'x',
  'html.key': 'x',
  'setattr.key': 'x',
  'table.value': 'x',
  'table.quoted': 'x',
  'reason.tag': 'x',
  'reason.keyword': 'x',
};

// Healthy: every shape referencing an existing key reports nothing.
{
  const js = [
    "t('plain.key');",
    "t(cond ? 'ternary.a' : 'ternary.b');",
    "const defs = [{ key: 'meta.key' }];",
    'const s = `<div data-i18n="html.key"></div>`;',
    "note.setAttribute('data-i18n', 'setattr.key');",
    "const KEYS = { ASSET: 'table.value', 'animations': 'table.quoted' };",
    "const reasonKey = kind === 'tag' ? 'reason.tag' : 'reason.keyword';",
    't(reasonKey);',
    // Dotted non-keys outside table/ternary positions stay unflagged:
    // storage keys and filenames are not locale keys.
    "localStorage.getItem('beep.translate.targetLang');",
    "const backup = 'mods.cfg.backup';",
  ].join('\n');
  assert.deepStrictEqual(scan(js, EN).missing, []);
}

// Each shape referencing a deleted key is reported.
for (const [shape, js, expected] of [
  ['plain', "t('gone.key');", 'test.ts:gone.key'],
  ['ternary', "t(cond ? 'gone.a' : 'ternary.b');", 'test.ts-ternary:gone.a'],
  ['meta', "const defs = [{ placeholderKey: 'gone.key' }];", 'test.ts-meta:gone.key'],
  ['html', 'const s = `<div data-i18n-title="gone.key"></div>`;', 'test.ts-html:gone.key'],
  ['setattr', "note.setAttribute('data-i18n', 'gone.key');", 'test.ts-setattr:gone.key'],
  ['table', "const KEYS = { ASSET: 'gone.key' };", 'test.ts-table:gone.key'],
  ['table-quoted', "const KEYS = { 'animations': 'gone.key' };", 'test.ts-table:gone.key'],
  ['variable-ternary-then', "const k = cond ? 'gone.key' : 'reason.keyword';", 'test.ts-table:gone.key'],
  ['variable-ternary-else', "const k = cond ? 'reason.tag' : 'gone.key';", 'test.ts-table:gone.key'],
  ['nested-ternary', "const k = a ? 'reason.tag' : b ? 'gone.key' : 'reason.keyword';", 'test.ts-table:gone.key'],
]) {
  const { missing } = scan(js, EN);
  assert.ok(missing.includes(expected), `${shape}: expected ${expected} in ${JSON.stringify(missing)}`);
}

// Dynamic prefixes are collected for the declared-suffix check.
{
  const { dynamicPrefixes } = scan("t(`deps.status.${status}`); t('zoneMap.' + layer);", EN);
  assert.deepStrictEqual(dynamicPrefixes, ['deps.status.', 'zoneMap.']);
}

// The declared language set, locale files and language selects must agree:
// a deleted locale file or an orphan file previously passed this check
// while the UI still offered (or could never reach) that language.
{
  const ts = [
    'export const SUPPORTED_LOCALES: Record<string, string> = {',
    "  en: 'English',",
    "  'pt-BR': 'Português',",
    '  zh: \'中文\',',
    '};',
  ].join('\n');
  assert.deepStrictEqual(parseSupportedLocales(ts), ['en', 'pt-BR', 'zh']);
  assert.deepStrictEqual(parseSupportedLocales('const x = {};'), []);

  const html = [
    '<select id="set-language" class="setting-select">',
    '  <option value="en">English</option>',
    '  <option value="zh">中文</option>',
    '</select>',
    '<select id="set-ui-scale"><option value="1">100%</option></select>',
  ].join('\n');
  assert.deepStrictEqual(parseLanguageSelects(html), [{ id: 'set-language', values: ['en', 'zh'] }]);
  assert.deepStrictEqual(parseLanguageSelects('<p>none</p>'), []);

  const supported = ['en', 'de', 'zh'];
  // Healthy: exact agreement in any order reports nothing.
  assert.deepStrictEqual(localeSetProblems('files', supported, ['zh', 'en', 'de']), []);
  // Deleted locale file, orphan file, missing select option, extra select
  // option and a duplicated option are each reported.
  assert.deepStrictEqual(localeSetProblems('files', supported, ['en', 'de']), ["files: missing 'zh'"]);
  assert.deepStrictEqual(localeSetProblems('files', supported, ['en', 'de', 'zh', 'xx']), [
    "files: unexpected 'xx'",
  ]);
  assert.deepStrictEqual(localeSetProblems('select#set-language', supported, ['en', 'zh']), [
    "select#set-language: missing 'de'",
  ]);
  assert.deepStrictEqual(localeSetProblems('select#set-language', supported, ['en', 'de', 'zh', 'xx']), [
    "select#set-language: unexpected 'xx'",
  ]);
  assert.deepStrictEqual(localeSetProblems('select#set-language', supported, ['en', 'de', 'zh', 'zh']), [
    "select#set-language: duplicate 'zh'",
  ]);
}

console.log('test-check-locales: all assertions passed');
