#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  computeShiftRange,
  toggleCtrlSelection,
  dedupePrimaryMods,
  decideBulkToggleTarget,
  applyBulkActiveState,
  getColumnMenuVisibility,
  getModMenuState,
} = require('../renderer/selection-helpers.js');

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

test('computeShiftRange selects forward, backward, filtered subset, cross-column fallback, and additive', () => {
  const visible = ['a.mod', 'b.mod', 'c.mod', 'd.mod'];

  // Forward non-additive replaces previous selection outside range
  const fwd = computeShiftRange(visible, 'b.mod', 'd.mod', ['x.mod'], false);
  assert.deepStrictEqual([...fwd], ['b.mod', 'c.mod', 'd.mod']);

  // Backward non-additive
  const bwd = computeShiftRange(visible, 'd.mod', 'a.mod', ['x.mod'], false);
  assert.deepStrictEqual([...bwd], ['a.mod', 'b.mod', 'c.mod', 'd.mod']);

  // Additive (Ctrl+Shift) preserves prior selection from another column
  const add = computeShiftRange(visible, 'a.mod', 'b.mod', ['other.mod'], true);
  assert.deepStrictEqual([...add], ['other.mod', 'a.mod', 'b.mod']);

  // Cross-column or filtered-out anchor falls back cleanly to target mod
  const fallbackReplace = computeShiftRange(visible, 'hidden.mod', 'c.mod', ['other.mod'], false);
  assert.deepStrictEqual([...fallbackReplace], ['c.mod']);

  const fallbackAdditive = computeShiftRange(visible, 'hidden.mod', 'c.mod', ['other.mod'], true);
  assert.deepStrictEqual([...fallbackAdditive], ['other.mod', 'c.mod']);

  // Unknown target leaves selection unchanged
  const missingTarget = computeShiftRange(visible, 'a.mod', 'missing.mod', ['other.mod'], false);
  assert.deepStrictEqual([...missingTarget], ['other.mod']);
});

test('toggleCtrlSelection adds, removes non-primary, and reassigns primary on deselect', () => {
  const r1 = toggleCtrlSelection(['a.mod'], 'b.mod', 'a.mod');
  assert.deepStrictEqual([...r1.selected], ['a.mod', 'b.mod']);
  assert.strictEqual(r1.primaryFilename, 'b.mod');

  // Remove non-primary keeps current primary
  const r2 = toggleCtrlSelection(r1.selected, 'a.mod', r1.primaryFilename);
  assert.deepStrictEqual([...r2.selected], ['b.mod']);
  assert.strictEqual(r2.primaryFilename, 'b.mod');

  // Remove primary falls back to null when empty
  const r3 = toggleCtrlSelection(r2.selected, 'b.mod', r2.primaryFilename);
  assert.deepStrictEqual([...r3.selected], []);
  assert.strictEqual(r3.primaryFilename, null);

  // Remove primary with others remaining picks another remaining item
  const r4 = toggleCtrlSelection(['a.mod', 'b.mod', 'c.mod'], 'c.mod', 'c.mod');
  assert.deepStrictEqual([...r4.selected], ['a.mod', 'b.mod']);
  assert.strictEqual(r4.primaryFilename, 'b.mod');
});

test('dedupePrimaryMods prefers non-shadowed copies while preserving order', () => {
  const deduped = dedupePrimaryMods([
    { filename: 'dup.mod', shadowed: true, active: false },
    { filename: 'solo.mod', shadowed: false, active: true },
    { filename: 'dup.mod', shadowed: false, active: false },
  ]);
  assert.strictEqual(deduped.length, 2);
  assert.strictEqual(deduped[0].filename, 'dup.mod');
  assert.strictEqual(deduped[0].shadowed, false);
  assert.strictEqual(deduped[1].filename, 'solo.mod');
});

test('decideBulkToggleTarget handles all-inactive, mixed, all-active, and shadowed-only', () => {
  assert.strictEqual(
    decideBulkToggleTarget([
      { filename: 'a.mod', active: false, shadowed: false },
      { filename: 'b.mod', active: false, shadowed: false },
    ]),
    true,
  );
  assert.strictEqual(
    decideBulkToggleTarget([
      { filename: 'a.mod', active: true, shadowed: false },
      { filename: 'b.mod', active: false, shadowed: false },
    ]),
    true,
  );
  assert.strictEqual(
    decideBulkToggleTarget([
      { filename: 'a.mod', active: true, shadowed: false },
      { filename: 'b.mod', active: true, shadowed: false },
    ]),
    false,
  );
  assert.strictEqual(
    decideBulkToggleTarget([{ filename: 's.mod', active: false, shadowed: true }]),
    null,
  );
});

test('applyBulkActiveState toggles duplicate copies in sync and counts unique changed mods', () => {
  const allMods = [
    { filename: 'a.mod', active: false, shadowed: false },
    { filename: 'a.mod', active: false, shadowed: true },
    { filename: 'b.mod', active: true, shadowed: false },
    { filename: 'c.mod', active: false, shadowed: false },
  ];

  // Enable a.mod and b.mod (only a.mod actually changes)
  const r1 = applyBulkActiveState(allMods, ['a.mod', 'b.mod'], true);
  assert.strictEqual(r1.changedCount, 1);
  assert.strictEqual(allMods[0].active, true);
  assert.strictEqual(allMods[1].active, true);
  assert.strictEqual(allMods[2].active, true);
  assert.strictEqual(allMods[3].active, false);

  // Re-applying same state changes 0
  const r2 = applyBulkActiveState(allMods, ['a.mod', 'b.mod'], true);
  assert.strictEqual(r2.changedCount, 0);

  // Disable both changes 2 unique mods and keeps duplicate in sync
  const r3 = applyBulkActiveState(allMods, ['a.mod', 'b.mod'], false);
  assert.strictEqual(r3.changedCount, 2);
  assert.strictEqual(allMods[0].active, false);
  assert.strictEqual(allMods[1].active, false);
  assert.strictEqual(allMods[2].active, false);
});

test('getColumnMenuVisibility exposes bulk actions for uncategorized without category-only options', () => {
  const uncat = getColumnMenuVisibility('uncategorized', 'uncategorized');
  assert.deepStrictEqual(uncat, {
    rename: false,
    color: false,
    enableAll: true,
    disableAll: true,
    selectAll: true,
    moveEarlier: false,
    moveLater: false,
    deleteCat: false,
    showCatSeparators: false,
  });

  const named = getColumnMenuVisibility('overhauls', 'uncategorized');
  assert.deepStrictEqual(named, {
    rename: true,
    color: true,
    enableAll: true,
    disableAll: true,
    selectAll: true,
    moveEarlier: true,
    moveLater: true,
    deleteCat: true,
    showCatSeparators: true,
  });
});

test('getModMenuState computes single, shadowed, and mixed multi-select menu states', () => {
  const singleInactive = getModMenuState([{ filename: 'a.mod', active: false, shadowed: false }]);
  assert.deepStrictEqual(singleInactive, {
    count: 1,
    isBulk: false,
    showEnable: true,
    enableCount: 1,
    showDisable: false,
    disableCount: 0,
    showSingleActions: true,
    showClearSelection: false,
  });

  const singleActive = getModMenuState([{ filename: 'a.mod', active: true, shadowed: false }]);
  assert.deepStrictEqual(singleActive, {
    count: 1,
    isBulk: false,
    showEnable: false,
    enableCount: 0,
    showDisable: true,
    disableCount: 1,
    showSingleActions: true,
    showClearSelection: false,
  });

  const singleShadowed = getModMenuState([{ filename: 'a.mod', active: false, shadowed: true }]);
  assert.deepStrictEqual(singleShadowed, {
    count: 1,
    isBulk: false,
    showEnable: false,
    enableCount: 0,
    showDisable: false,
    disableCount: 0,
    showSingleActions: true,
    showClearSelection: false,
  });

  const multiMixed = getModMenuState([
    { filename: 'a.mod', active: true, shadowed: false },
    { filename: 'b.mod', active: false, shadowed: false },
    { filename: 'c.mod', active: false, shadowed: false },
  ]);
  assert.deepStrictEqual(multiMixed, {
    count: 3,
    isBulk: true,
    showEnable: true,
    enableCount: 2,
    showDisable: true,
    disableCount: 1,
    showSingleActions: false,
    showClearSelection: true,
  });

  const multiAllActive = getModMenuState([
    { filename: 'a.mod', active: true, shadowed: false },
    { filename: 'b.mod', active: true, shadowed: false },
  ]);
  assert.strictEqual(multiAllActive.showEnable, false);
  assert.strictEqual(multiAllActive.showDisable, true);
  assert.strictEqual(multiAllActive.disableCount, 2);

  const multiAllInactive = getModMenuState([
    { filename: 'a.mod', active: false, shadowed: false },
    { filename: 'b.mod', active: false, shadowed: false },
  ]);
  assert.strictEqual(multiAllInactive.showEnable, true);
  assert.strictEqual(multiAllInactive.enableCount, 2);
  assert.strictEqual(multiAllInactive.showDisable, false);
});

test('static integrity of index.html, app.js, en.json, and zh.json', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
  const en = JSON.parse(fs.readFileSync(path.join(root, 'renderer', 'locales', 'en.json'), 'utf8'));
  const zh = JSON.parse(fs.readFileSync(path.join(root, 'renderer', 'locales', 'zh.json'), 'utf8'));

  const requiredIds = [
    'multi-select-bar',
    'mod-context-enable',
    'mod-context-disable',
    'mod-context-toggle-separator',
    'mod-context-send-sep',
    'mod-context-send-row',
    'mod-context-clear-sep',
    'mod-context-clear-selection',
  ];
  for (const id of requiredIds) {
    assert(html.includes(`id="${id}"`), `Missing #${id} in renderer/index.html`);
    assert(appJs.includes(id), `Missing reference to #${id} in renderer/app.js`);
  }

  assert(html.includes('data-action="select-all"'), 'Missing select-all item in #context-menu');
  assert(html.includes('<script src="selection-helpers.js"></script>'), 'Missing selection-helpers.js script tag');
  assert(
    html.indexOf('<script src="selection-helpers.js"></script>') < html.indexOf('<script src="app.js"></script>'),
    'selection-helpers.js must load before app.js',
  );

  const requiredKeys = [
    'category.selectAll',
    'context.enableMod',
    'context.disableMod',
    'context.enableSelected',
    'context.disableSelected',
    'context.enableSelectedCount',
    'context.disableSelectedCount',
    'context.clearSelection',
    'multiSelect.selectedCount',
    'multiSelect.breakdown',
    'multiSelect.enableSelected',
    'multiSelect.disableSelected',
    'multiSelect.moveTo',
    'multiSelect.clear',
    'status.enabledMods',
    'status.disabledMods',
    'status.movedMods',
    'status.selectedMods',
  ];
  for (const k of requiredKeys) {
    assert(typeof en[k] === 'string' && en[k].length > 0, `Missing en.json key: ${k}`);
    assert(typeof zh[k] === 'string' && zh[k].length > 0, `Missing zh.json key: ${k}`);
  }
});

console.log('ALL SELECTION TESTS PASSED');
