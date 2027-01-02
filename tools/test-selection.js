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
  applyActiveModSet,
  getColumnMenuVisibility,
  getModMenuState,
  arraysEqual,
  orderFilenamesByGlobalOrder,
  computeSendToInsertion,
  computeImportedDiffActiveRemovals,
  modMatchesQuery,
  normalizeSearchText,
  modMatchesFacet,
  dependencyPool,
  resolveDependencyMod,
  MOD_TAG_PRESETS,
  resolveAllModTagDefs,
  modMatchesTag,
  toggleModTagBulk,
  clearModTagsBulk,
  modSelectionKey,
  buildVisualCategoryOrder,
  computeKeyboardNavTarget,
  classifyBoardKeydown,
} = require('../renderer/selection-helpers.js');
const {
  classifyModsForQuickSort,
} = require('../renderer/quick-sort.js');
const { parseImportedModList } = require('../renderer/dist/beep-core.cjs').modListIO;
const { getWorkshopId, parseAiResponseText, conflictPairWinner } = require('../renderer/dist/beep-core.cjs').aiSort;
const { t: translate, setLocale, getCurrentLocale, normalizeLocale } = require('../renderer/dist/beep-core.cjs').i18n;
const { aggregateZoneConflicts, installZoneMapModal } = require('../renderer/dist/beep-core.cjs').zoneMap;
const { evaluateConflictOrders } = require('../renderer/dist/beep-core.cjs').conflictsTab;
const { planDependencyEnable } = require('../renderer/dist/beep-core.cjs').healthCenter;
const { scrubFeedbackText } = require('../renderer/dist/beep-core.cjs').feedback;
const { sanitizeCrashPath, defaultTranslateTargetLang } = require('../renderer/dist/beep-core.cjs').extensions;
const { stripInlineMd, parseReleaseNoteLine } = require('../renderer/dist/beep-core.cjs').settingsUpdate;
const { classifyEmbeddedOpenSettle } = require('../renderer/dist/beep-core.cjs').embeddedPanel;
const { enqueueSharedModal } = require('../renderer/dist/beep-core.cjs').modalsUI;
const { formatSubsCount } = require('../renderer/dist/beep-core.cjs').workshopImport;
const { cloneJson } = require('../renderer/dist/beep-core.cjs').detailPanel;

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

test('bulk toggle decision and menu state exclude ignored mods like the executor does', () => {
  const ignored = new Set(['ig.mod']);
  // Active + ignored-inactive: toggle must turn off, not decide "on" and no-op.
  assert.strictEqual(
    decideBulkToggleTarget(
      [
        { filename: 'a.mod', active: true, shadowed: false },
        { filename: 'ig.mod', active: false, shadowed: false },
      ],
      ignored,
    ),
    false,
  );
  // Only ignored selected: nothing toggleable.
  assert.strictEqual(
    decideBulkToggleTarget([{ filename: 'ig.mod', active: false, shadowed: false }], ignored),
    null,
  );
  // Inactive + ignored: still turns on (healthy path preserved).
  assert.strictEqual(
    decideBulkToggleTarget(
      [
        { filename: 'b.mod', active: false, shadowed: false },
        { filename: 'ig.mod', active: false, shadowed: false },
      ],
      ignored,
    ),
    true,
  );
  // Menu: ignored neither offers Enable nor inflates its count.
  const mixed = getModMenuState(
    [
      { filename: 'a.mod', active: true, shadowed: false },
      { filename: 'ig.mod', active: false, shadowed: false },
    ],
    ignored,
  );
  assert.strictEqual(mixed.showEnable, false);
  assert.strictEqual(mixed.enableCount, 0);
  assert.strictEqual(mixed.showDisable, true);
  assert.strictEqual(mixed.disableCount, 1);
  const enableable = getModMenuState(
    [
      { filename: 'b.mod', active: false, shadowed: false },
      { filename: 'ig.mod', active: false, shadowed: false },
    ],
    ignored,
  );
  assert.strictEqual(enableable.showEnable, true);
  assert.strictEqual(enableable.enableCount, 1);
  // Without an ignored set, behaviour is unchanged.
  assert.strictEqual(
    decideBulkToggleTarget([{ filename: 'ig.mod', active: false, shadowed: false }]),
    true,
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

test('getColumnMenuVisibility exposes bulk actions and quickSort only for uncategorized', () => {
  const uncat = getColumnMenuVisibility('uncategorized', 'uncategorized');
  assert.deepStrictEqual(uncat, {
    rename: false,
    color: false,
    enableAll: true,
    disableAll: true,
    selectAll: true,
    quickSort: true,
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
    quickSort: false,
    moveEarlier: true,
    moveLater: true,
    deleteCat: true,
    showCatSeparators: true,
  });
});

test('classifyModsForQuickSort classifies by tags, keywords, and leaves meta-mods unmatched', () => {
  const categories = [
    { id: 'c-ui', name: 'UI, Graphics, Performance', order: 0 },
    { id: 'c-anim', name: 'Animations', order: 1 },
    { id: 'c-races', name: 'New Races & Race Edits', order: 2 },
    { id: 'c-patches', name: 'Patches', order: 3 },
    { id: 'c-trans', name: 'Translations', order: 4 },
  ];
  const targetMods = [
    { filename: 'Universal Animation Patcher.mod', displayName: 'Universal Animation Patcher', source: 'steam', filePath: 'D:/ws/111/Universal Animation Patcher.mod' },
    { filename: 'Nude Mod HD.mod', displayName: 'Nude Mod HD', source: 'local', filePath: 'D:/Mods/Nude Mod HD.mod' },
    { filename: 'Nude Mod HD Races - JRPG Vanilla.mod', displayName: 'Nude Mod HD Races - JRPG Vanilla', source: 'local', filePath: 'D:/Mods/Nude Mod HD Races - JRPG Vanilla.mod' },
    { filename: 'Mystery Steam Mod.mod', displayName: 'Mystery Steam Mod', source: 'steam', filePath: 'D:/ws/222/Mystery Steam Mod.mod', url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=222' },
    { filename: 'AwesomeMod_CN.mod', displayName: 'Awesome Mod 汉化', source: 'local', filePath: 'D:/Mods/AwesomeMod_CN.mod' },
    { filename: 'BEEP Kenshi Mod Manager Plus.mod', displayName: 'BEEP Kenshi Mod Manager Plus', source: 'local', filePath: 'D:/Mods/BEEP.mod' },
  ];
  const workshopDetails = {
    '222': { title: 'Mystery Steam Mod', tags: ['Graphical', 'UI'] },
  };

  const plan = classifyModsForQuickSort(targetMods, categories, workshopDetails, targetMods);
  const byFile = Object.fromEntries(plan.matched.map((m) => [m.filename, m]));

  assert.strictEqual(byFile['Universal Animation Patcher.mod'].targetCatId, 'c-anim');
  assert.strictEqual(byFile['Nude Mod HD.mod'].targetCatId, 'c-races');
  assert.strictEqual(byFile['Nude Mod HD Races - JRPG Vanilla.mod'].targetCatId, 'c-races');
  assert.strictEqual(byFile['Mystery Steam Mod.mod'].targetCatId, 'c-ui');
  assert.strictEqual(byFile['Mystery Steam Mod.mod'].reasonType, 'tag');
  assert.strictEqual(byFile['AwesomeMod_CN.mod'].targetCatId, 'c-trans');
  assert.deepStrictEqual(plan.unmatched.map((u) => u.filename), ['BEEP Kenshi Mod Manager Plus.mod']);
});

test('classifyModsForQuickSort resolves shortened and singular category renames', () => {
  // Each case: user category name(s) -> a mod that only that rule matches.
  // Multi-word canonical names split on ,&/ left "Starts", "Races",
  // "Factions" and "World" resolving to nothing, silently disabling the
  // rule; singular renames ("Animation") failed the same way.
  const cases = [
    [['Starts'], 'Wanderer Start.mod'],
    [['Start'], 'Wanderer Start.mod'],
    [['Game Start'], 'Wanderer Start.mod'],
    [['Races'], 'New Race Hair.mod'],
    [['Race'], 'New Race Hair.mod'],
    [['Factions'], 'Recruitable Faction.mod'],
    [['Faction'], 'Recruitable Faction.mod'],
    [['World'], 'Reactive World.mod'],
    [['Overhaul'], 'Total Overhaul.mod'],
    [['Animation'], 'Combat Animation.mod'],
    [['Building'], 'New Building.mod'],
    [['Animal'], 'Tame Animal.mod'],
    [['Translation'], 'Chinese Translation.mod'],
    [['Patch'], 'Compat Patch.mod'],
    // Healthy paths unchanged: exact canonical and segment aliases.
    [['Game Starts'], 'Wanderer Start.mod'],
    [['New Races & Race Edits'], 'New Race Hair.mod'],
    [['UI'], 'Dark UI.mod'],
    [['Armor'], 'New Armor.mod'],
    // Exact canonical wins over a shortened alias listed first.
    [['Starts', 'Game Starts'], 'Wanderer Start.mod'],
  ];
  for (const [names, filename] of cases) {
    const categories = names.map((name, i) => ({ id: `c-${i}`, name, order: i }));
    const mod = { filename, displayName: filename.replace(/\.mod$/, ''), source: 'local' };
    const plan = classifyModsForQuickSort([mod], categories, {}, [mod]);
    assert.strictEqual(plan.matched.length, 1, `${names} should resolve for ${filename}`);
    assert.strictEqual(plan.matched[0].targetCatId, `c-${names.length - 1}`, names.join(','));
  }
  // Generic fragments alone must not claim a category.
  for (const name of ['Edits', 'Game', 'New', 'Changes', 'Misc']) {
    const categories = [{ id: 'c-x', name, order: 0 }];
    const mod = { filename: 'Wanderer Start.mod', displayName: 'Wanderer Start', source: 'local' };
    const plan = classifyModsForQuickSort([mod], categories, {}, [mod]);
    assert.deepStrictEqual(plan.unmatched.map((m) => m.filename), ['Wanderer Start.mod'], name);
  }
});

test('classifyModsForQuickSort category resolution tiers: exact beats decorated, negation rejected', () => {
  // Weak substring matches used to claim rules ("Armored Vehicles" ->
  // Armor & Weapons, "Not Translations" -> Translations) and, listed
  // first, shadow later exact segment aliases ("Graphics Tweaks" over
  // "UI"). Resolution is now tiered: full name, segment alias,
  // shortened rename, then decorated whole-word segment.
  const cases = [
    // [category names, mod filename, expected target id or null]
    [['Weaponsmith', 'Armor'], 'New Armor.mod', 'c-1'],
    [['Graphics Tweaks', 'UI'], 'Dark UI.mod', 'c-1'],
    [['Not Translations', 'Translation'], 'Chinese Translation.mod', 'c-1'],
    [['Armored Vehicles'], 'New Armor.mod', null],
    [['Weaponsmith'], 'New Armor.mod', null],
    [['Not Translations'], 'Chinese Translation.mod', null],
    [['No Translations'], 'Chinese Translation.mod', null],
    [['Anti-Translations'], 'Chinese Translation.mod', null],
    // Healthy decorated names still resolve.
    [['01 - Translations'], 'Chinese Translation.mod', 'c-0'],
    [['My Armor Mods'], 'New Armor.mod', 'c-0'],
    [['Translations Archive'], 'Chinese Translation.mod', 'c-0'],
  ];
  for (const [names, filename, expected] of cases) {
    const categories = names.map((name, i) => ({ id: `c-${i}`, name, order: i }));
    const mod = { filename, displayName: filename.replace(/\.mod$/, ''), source: 'local' };
    const plan = classifyModsForQuickSort([mod], categories, {}, [mod]);
    if (expected === null) {
      assert.deepStrictEqual(plan.unmatched.map((m) => m.filename), [filename], names.join(','));
    } else {
      assert.strictEqual(plan.matched.length, 1, `${names} should resolve for ${filename}`);
      assert.strictEqual(plan.matched[0].targetCatId, expected, names.join(','));
    }
  }
});

test('classifyModsForQuickSort resolves workshop id from the standard Steam path layout', () => {
  const categories = [{ id: 'c-ui', name: 'UI, Graphics, Performance', order: 0 }];
  const details = { '222333444': { title: 'Mystery', tags: ['Graphical'] } };
  const base = { filename: 'Mystery.mod', displayName: 'Mystery', source: 'steam' };
  const forms = [
    // Standard layout: content/<appid>/<workshopId>/<file>.mod. The old
    // fixed offset read the appid (233860) as the id, so tags never matched
    // and the URL fallback was skipped.
    { ...base, filePath: 'D:\\SteamLibrary\\steamapps\\workshop\\content\\233860\\222333444\\Mystery.mod', url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=222333444' },
    // File nested in a subfolder of the workshop item.
    { ...base, filePath: 'D:/Steam/steamapps/workshop/content/233860/222333444/sub/Mystery.mod' },
    // Non-standard layout with numeric parent folder, no URL.
    { ...base, filePath: 'D:/ws/222333444/Mystery.mod' },
    // URL only (healthy path, unchanged).
    { ...base, url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=222333444' },
  ];
  for (const mod of forms) {
    const plan = classifyModsForQuickSort([mod], categories, details, [mod]);
    assert.strictEqual(plan.matched.length, 1, JSON.stringify(mod));
    assert.strictEqual(plan.matched[0].targetCatId, 'c-ui');
    assert.strictEqual(plan.matched[0].reasonType, 'tag');
  }
  // No id anywhere: stays unmatched rather than matching the appid entry.
  const orphan = { ...base, filePath: 'D:/Steam/steamapps/workshop/content/233860/Mystery.mod' };
  const plan = classifyModsForQuickSort([orphan], categories, { '233860': { tags: ['Graphical'] } }, [orphan]);
  assert.deepStrictEqual(plan.unmatched.map((m) => m.filename), ['Mystery.mod']);
});

test('getWorkshopId parses the Steam workshop structure, not the first content segment', () => {
  const steam = { filename: 'Foo.mod', source: 'steam' };
  const local = { filename: 'Foo.mod', source: 'local' };
  const cases = [
    // Healthy standard layout (unchanged).
    [{ ...steam, filePath: 'D:\\Steam\\steamapps\\workshop\\content\\233860\\222333444\\Foo.mod' }, '222333444'],
    // Ancestor folder named content: first-'content' offset returned 'steamapps'.
    [{ ...steam, filePath: 'D:/content/Steam/steamapps/workshop/content/233860/222333444/Foo.mod' }, '222333444'],
    // Windows paths are case-insensitive.
    [{ ...steam, filePath: 'D:/Steam/steamapps/WORKSHOP/CONTENT/233860/222333444/Foo.mod' }, '222333444'],
    // Nested inside the workshop item folder.
    [{ ...steam, filePath: 'D:/Steam/steamapps/workshop/content/233860/222333444/sub/Foo.mod' }, '222333444'],
    // Non-standard Steam layout: numeric parent folder is the item id.
    [{ ...steam, filePath: 'D:/ws/222333444/Foo.mod' }, '222333444'],
    // Appid folder with no item folder: not an id (old code returned 'Foo.mod').
    [{ ...steam, filePath: 'D:/Steam/steamapps/workshop/content/233860/Foo.mod' }, null],
    // Non-numeric item folder is not an id.
    [{ ...steam, filePath: 'D:/Steam/steamapps/workshop/content/233860/abc/Foo.mod' }, null],
    // Local mods never get an invented id from content/<a>/<b> or a numeric folder.
    [{ ...local, filePath: 'D:/Mods/content/123/456/Foo.mod' }, null],
    [{ ...local, filePath: 'D:/Mods/456/Foo.mod' }, null],
    // A local copy inside a real workshop structure still resolves.
    [{ ...local, filePath: 'D:/Steam/steamapps/workshop/content/233860/222333444/Foo.mod' }, '222333444'],
    [{ ...steam, filePath: '' }, null],
  ];
  for (const [mod, want] of cases) {
    assert.strictEqual(getWorkshopId(mod), want, JSON.stringify(mod));
  }
});

test('conflictPairWinner never names a side that won nothing', () => {
  // Healthy: one side wins the pair's shared records.
  assert.strictEqual(conflictPairWinner('A.mod', 'B.mod', 2, 0), 'A.mod');
  assert.strictEqual(conflictPairWinner('A.mod', 'B.mod', 0, 2), 'B.mod');
  assert.strictEqual(conflictPairWinner('A.mod', 'B.mod', 2, 1), 'A.mod');
  // A third mod won every shared record: neither side is the winner,
  // regardless of alphabetical order (old code returned the first file).
  assert.strictEqual(conflictPairWinner('A.mod', 'B.mod', 0, 0), 'third-party');
  assert.strictEqual(conflictPairWinner('A.mod', 'Z.mod', 0, 0), 'third-party');
  // Equal wins above zero: still no pair winner.
  assert.strictEqual(conflictPairWinner('A.mod', 'B.mod', 1, 1), 'third-party');
});

test('parseAiResponseText accepts drifted category headers and filename forms', () => {
  const cats = [
    { id: 'ui', name: 'UI, Graphics, Performance' },
    { id: 'patch', name: 'Patches' },
    { id: 'armor', name: 'Armor & Weapons' },
  ];
  const mods = [
    { filename: 'Dark UI.mod' },
    { filename: 'Patch for Foo.mod Bar.mod' },
    { filename: 'Katana.mod' },
    { filename: 'Fix.mod' },
  ];
  const parse = (text) => parseAiResponseText(text, cats, [], mods, 'uncat');

  // Healthy canonical form (unchanged).
  let r = parse('[Patches]\nFix.mod\n');
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  assert.deepStrictEqual(r.missing, []);

  // Trailing colon / bold+colon / fullwidth brackets+colon headers used to
  // be missed entirely, silently filing following mods under the previous
  // category (or dropping them when the missed header came first).
  r = parse('[UI, Graphics, Performance]:\nDark UI.mod\n**[Armor & Weapons]**:\nKatana.mod\n【Patches】：\nFix.mod\n');
  assert.deepStrictEqual(r.groups.get('ui'), ['Dark UI.mod']);
  assert.deepStrictEqual(r.groups.get('armor'), ['Katana.mod']);
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  assert.deepStrictEqual(r.unknownCategories, []);

  // Bullet and heading wrappers around the header.
  r = parse('- [Patches]\nFix.mod\n## [Armor & Weapons]\nKatana.mod\n');
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  assert.deepStrictEqual(r.groups.get('armor'), ['Katana.mod']);

  // Markdown checkbox lines are mod lines, not missing filenames.
  r = parse('[UI, Graphics, Performance]\n- [ ] Dark UI.mod\n- [x] Katana.mod\n');
  assert.deepStrictEqual(r.groups.get('ui'), ['Dark UI.mod', 'Katana.mod']);
  assert.deepStrictEqual(r.missing, []);

  // A filename containing ".mod" is matched whole, not truncated at the
  // first occurrence; trailing commentary after a plain filename is ignored.
  r = parse('[Patches]\nPatch for Foo.mod Bar.mod\nFix.mod - load last\n');
  assert.deepStrictEqual(r.groups.get('patch'), ['Patch for Foo.mod Bar.mod', 'Fix.mod']);
  assert.deepStrictEqual(r.missing, []);

  // A category name may itself contain a closing bracket (rename accepts
  // any text, e.g. a '[UI] 界面' tag prefix): the header ends at the last
  // closing bracket, or it is missed whole and following mods silently
  // land in the previous category.
  const bracketCats = [
    { id: 'tagged', name: '[UI] 界面' },
    { id: 'brace', name: 'Foo]Bar' },
    { id: 'full', name: '【补丁】合集' },
    { id: 'patch', name: 'Patches' },
  ];
  const parseBracket = (text) => parseAiResponseText(text, bracketCats, [], mods, 'uncat');
  r = parseBracket('[Patches]\nFix.mod\n[[UI] 界面]\nDark UI.mod\n[Foo]Bar]\nKatana.mod\n');
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  assert.deepStrictEqual(r.groups.get('tagged'), ['Dark UI.mod']);
  assert.deepStrictEqual(r.groups.get('brace'), ['Katana.mod']);
  assert.deepStrictEqual(r.unknownCategories, []);
  // Same names under the drift wrappers, plus an unknown bracketed
  // category surfaced whole instead of leaking its mods backwards.
  r = parseBracket('**[Foo]Bar]**:\nKatana.mod\n- [[UI] 界面]\nDark UI.mod\n【【补丁】合集】：\nFix.mod\n');
  assert.deepStrictEqual(r.groups.get('brace'), ['Katana.mod']);
  assert.deepStrictEqual(r.groups.get('tagged'), ['Dark UI.mod']);
  assert.deepStrictEqual(r.groups.get('full'), ['Fix.mod']);
  r = parseBracket('[Patches]\nFix.mod\n[Nope]X]\nKatana.mod\n');
  assert.deepStrictEqual(r.unknownCategories, ['Nope]X']);
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);

  // A filename that itself looks like a list marker is matched whole, not
  // stripped into a different (missing) name; real list markers around a
  // plain filename still strip, and a numbered ghost still reports the
  // stripped name.
  const markerMods = [
    { filename: '1.5x Overhaul.mod' },
    { filename: '- Foo.mod' },
    { filename: '+ Bar.mod' },
    { filename: '[x] Baz.mod' },
    { filename: "'Tis.mod" },
    { filename: 'Fix.mod' },
  ];
  const parseMarker = (text) => parseAiResponseText(text, cats, [], markerMods, 'uncat');
  r = parseMarker("[Patches]\n1.5x Overhaul.mod\n- Foo.mod\n+ Bar.mod\n[x] Baz.mod\n'Tis.mod\n");
  assert.deepStrictEqual(r.groups.get('patch'), [
    '1.5x Overhaul.mod',
    '- Foo.mod',
    '+ Bar.mod',
    '[x] Baz.mod',
    "'Tis.mod",
  ]);
  assert.deepStrictEqual(r.missing, []);
  r = parseMarker('[Patches]\n1. Fix.mod\n- Fix.mod\n2. Ghost.mod\n');
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  assert.deepStrictEqual(r.missing, ['Ghost.mod']);

  // Unknown mods still report the first candidate; unknown categories are
  // still surfaced and their mods are not filed anywhere.
  r = parse('[Nope]\nFix.mod\n[Patches]\nGhost.mod\n');
  assert.deepStrictEqual(r.unknownCategories, ['Nope']);
  assert.deepStrictEqual(r.missing, ['Ghost.mod']);
  assert.strictEqual(r.groups.has('patch'), false);

  // Mod lines before any category header used to vanish: a headerless
  // reply parsed > 0, applied nothing and still reported success. They
  // are now reported as unassigned, installed and ghost alike.
  r = parse('Fix.mod\nKatana.mod\n');
  assert.strictEqual(r.parsed, 2);
  assert.strictEqual(r.groups.size, 0);
  assert.deepStrictEqual(r.unassigned, ['Fix.mod', 'Katana.mod']);
  r = parse('Ghost.mod\n');
  assert.deepStrictEqual(r.unassigned, ['Ghost.mod']);
  assert.deepStrictEqual(r.missing, []);
  // Preamble lines before a real header are reported, the rest applies.
  r = parse('Fix.mod\n[Patches]\nKatana.mod\n');
  assert.deepStrictEqual(r.unassigned, ['Fix.mod']);
  assert.deepStrictEqual(r.groups.get('patch'), ['Katana.mod']);
  // A name mentioned in the preamble but filed later is not double
  // reported; same for a ghost later reported missing under a header.
  r = parse('Fix.mod\n[Patches]\nFix.mod\n');
  assert.deepStrictEqual(r.unassigned, []);
  assert.deepStrictEqual(r.groups.get('patch'), ['Fix.mod']);
  r = parse('Ghost.mod\n[Patches]\nGhost.mod\n');
  assert.deepStrictEqual(r.unassigned, []);
  assert.deepStrictEqual(r.missing, ['Ghost.mod']);
  // Healthy replies report no unassigned lines.
  r = parse('[Patches]\nFix.mod\n');
  assert.deepStrictEqual(r.unassigned, []);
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

test('arraysEqual compares load-order arrays accurately', () => {
  assert.strictEqual(arraysEqual(['a.mod', 'b.mod'], ['a.mod', 'b.mod']), true);
  assert.strictEqual(arraysEqual([], []), true);
  assert.strictEqual(arraysEqual(['a.mod', 'b.mod'], ['b.mod', 'a.mod']), false);
  assert.strictEqual(arraysEqual(['a.mod'], ['a.mod', 'b.mod']), false);
  assert.strictEqual(arraysEqual(null, ['a.mod']), false);
});

test('orderFilenamesByGlobalOrder preserves visual load order and deduplicates', () => {
  const global = ['1.mod', '2.mod', '3.mod', '4.mod', '5.mod'];
  const selectedOutOfOrder = ['4.mod', '2.mod', '4.mod', 'unknown.mod', '1.mod'];
  assert.deepStrictEqual(
    orderFilenamesByGlobalOrder(selectedOutOfOrder, global),
    ['1.mod', '2.mod', '4.mod', 'unknown.mod'],
  );
});

test('computeSendToInsertion places #1 at index 0, middle without off-by-one, end as null, and guards 0 active mods', () => {
  const emptyRes = computeSendToInsertion([], 'a.mod', 1);
  assert.strictEqual(emptyRes.ok, false);
  assert.strictEqual(emptyRes.empty, true);

  const globalList = [
    { filename: 'a.mod', category: 'ui' },
    { filename: 'b.mod', category: 'ui' },
    { filename: 'c.mod', category: 'overhaul' },
    { filename: 'd.mod', category: 'patches' },
  ];

  // Move c.mod from #3 to #1 -> lands before a.mod in 'ui'
  assert.deepStrictEqual(computeSendToInsertion(globalList, 'c.mod', 1), {
    ok: true,
    empty: false,
    targetCategory: 'ui',
    insertBeforeFilename: 'a.mod',
  });

  // Move a.mod from #1 to #3 -> without a.mod: [b, c, d]; #3 = index 2 -> before d.mod in 'patches'
  assert.deepStrictEqual(computeSendToInsertion(globalList, 'a.mod', 3), {
    ok: true,
    empty: false,
    targetCategory: 'patches',
    insertBeforeFilename: 'd.mod',
  });

  // Move a.mod from #1 to #4 (end) -> appends to end of last category ('patches', insertBeforeFilename: null)
  assert.deepStrictEqual(computeSendToInsertion(globalList, 'a.mod', 4), {
    ok: true,
    empty: false,
    targetCategory: 'patches',
    insertBeforeFilename: null,
  });

  // Move c.mod to #2 -> without c.mod: [a, b, d]; #2 = index 1 -> before b.mod in 'ui'
  assert.deepStrictEqual(computeSendToInsertion(globalList, 'c.mod', 2), {
    ok: true,
    empty: false,
    targetCategory: 'ui',
    insertBeforeFilename: 'b.mod',
  });
});

test('computeImportedDiffActiveRemovals detects disabled active mods only in replace mode', () => {
  const current = [
    { filename: 'keep.mod', active: true, shadowed: false },
    { filename: 'drop.mod', active: true, shadowed: false },
    { filename: 'drop.mod', active: true, shadowed: true },
    { filename: 'inactive.mod', active: false, shadowed: false },
    { filename: 'shadowedOnly.mod', active: true, shadowed: true },
  ];
  const importedSet = new Set(['keep.mod', 'extra.mod']);

  assert.deepStrictEqual(
    computeImportedDiffActiveRemovals(current, importedSet, true),
    ['drop.mod'],
  );
  assert.deepStrictEqual(
    computeImportedDiffActiveRemovals(current, importedSet, false),
    [],
  );
});

test('modMatchesQuery searches displayName, filename, author, and modNotes case-insensitively and honors search scopes', () => {
  const mod = {
    filename: 'Dark_UI_v2.mod',
    displayName: 'Dark Sleek Interface',
    author: 'Eldryn',
    source: 'steam',
    active: true,
  };
  const notes = { 'Dark_UI_v2.mod': 'Load at top before ReShade' };
  assert.strictEqual(modMatchesQuery(mod, '', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'sleek', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'dark_ui_v2.mod', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'eldryn', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'reshade', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'nonexistent', notes), false);

  // Explicit single-field search scopes
  assert.strictEqual(modMatchesQuery(mod, 'sleek', notes, 'name'), true);
  assert.strictEqual(modMatchesQuery(mod, 'eldryn', notes, 'name'), false);
  assert.strictEqual(modMatchesQuery(mod, 'dark_ui_v2.mod', notes, 'filename'), true);
  assert.strictEqual(modMatchesQuery(mod, 'sleek', notes, 'filename'), false);
  assert.strictEqual(modMatchesQuery(mod, 'eldryn', notes, 'author'), true);
  assert.strictEqual(modMatchesQuery(mod, 'sleek', notes, 'author'), false);
  assert.strictEqual(modMatchesQuery(mod, 'reshade', notes, 'note'), true);
  assert.strictEqual(modMatchesQuery(mod, 'sleek', notes, 'note'), false);
});

test('modMatchesQuery matches canonically equivalent and compatibility spellings (NFKC both sides)', () => {
  const nfd = 'Cafe\u0301 UI'; // decomposed accent, as some Steam titles/authors store it
  const nfc = 'Caf\u00e9 UI'; // composed accent, as typed on most keyboards
  const mod = { filename: 'cafe_ui.mod', displayName: nfd, author: 'Jose\u0301', source: 'local', active: true };
  const notes = { 'cafe_ui.mod': 'companion to the \uFB01nal pack' };
  // Composed query against decomposed text, and the reverse.
  assert.strictEqual(modMatchesQuery(mod, nfc, notes), true);
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: nfc }, nfd, notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'jos\u00e9', notes, 'author'), true);
  assert.strictEqual(modMatchesQuery(mod, nfc, notes, 'name'), true);
  // Compatibility forms: full-width Latin on either side, ﬁ ligature in notes.
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: '\uFF24\uFF41\uFF52\uFF4B UI' }, 'dark', notes), true);
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: 'Dark UI' }, '\uFF24\uFF21\uFF32\uFF2B', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'final', notes, 'note'), true);
  assert.strictEqual(normalizeSearchText('\uFF24\uFF41\uFF52\uFF4B'), 'dark');
  // Healthy paths unchanged: plain ASCII match / non-match, empty query.
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: 'Sleek Dark UI' }, 'sleek', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'nonexistent', notes), false);
  assert.strictEqual(modMatchesQuery(mod, '  ', notes), true);
});

test('modMatchesQuery collapses whitespace runs on both sides (double space, tab, note newline)', () => {
  const mod = { filename: 'Foo Bar.mod', displayName: 'Foo Bar', author: 'A\tB', source: 'local', active: true };
  const notes = { 'Foo Bar.mod': 'load after\ncore patch' };
  // Query-side runs: pasted double space / tab / ideographic space.
  assert.strictEqual(modMatchesQuery(mod, 'foo  bar', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'foo\tbar', notes), true);
  assert.strictEqual(modMatchesQuery(mod, 'foo\u3000bar', notes), true);
  // Text-side runs: tab in author, newline inside a note.
  assert.strictEqual(modMatchesQuery(mod, 'a b', notes, 'author'), true);
  assert.strictEqual(modMatchesQuery(mod, 'after core', notes, 'note'), true);
  assert.strictEqual(normalizeSearchText('a \t\n b'), 'a b');
  // Healthy paths unchanged: no-space text still does not match a spaced
  // query, and plain non-matches stay non-matches.
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: 'FooBar', filename: 'FooBar.mod' }, 'foo bar', {}), false);
  assert.strictEqual(modMatchesQuery(mod, 'foo baz', notes), false);
});

test('modMatchesQuery folds sharp s and final sigma (case folding, not just lowercase)', () => {
  const mod = { filename: 'strasse.mod', displayName: 'Stra\u00dfe Pack', author: 'x', source: 'local', active: true };
  // German: ß and ss name the same text in either direction (de ships).
  assert.strictEqual(modMatchesQuery(mod, 'strasse', {}), true);
  assert.strictEqual(modMatchesQuery(mod, 'STRASSE', {}), true);
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: 'STRASSE Pack' }, 'stra\u00dfe', {}), true);
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: 'STRA\u1e9eE Pack' }, 'strasse', {}), true);
  assert.strictEqual(normalizeSearchText('Stra\u00dfe'), 'strasse');
  // Greek: word-final ς and medial σ are one letter for search.
  const greek = { ...mod, displayName: '\u039f\u0394\u039f\u03a3' };
  assert.strictEqual(modMatchesQuery(greek, '\u03bf\u03b4\u03bf\u03c3', {}), true);
  assert.strictEqual(modMatchesQuery({ ...mod, displayName: '\u03bf\u03b4\u03bf\u03c2' }, '\u039f\u0394\u039f\u03a3', {}), true);
  // Healthy paths unchanged: single s is not ss, plain non-matches stay.
  assert.strictEqual(modMatchesQuery(mod, 'strase', {}), false);
  assert.strictEqual(modMatchesQuery(mod, 'gasse', {}), false);
  assert.strictEqual(normalizeSearchText('Dark UI'), 'dark ui');
});

test('modMatchesFacet evaluates all board filter facets including has-note cleanly', () => {
  const steamMod = {
    filename: 'Dark UI.mod',
    source: 'steam',
    active: true,
    url: 'https://steamcommunity.com/sharedfiles/filedetails/?id=1691422256',
  };
  const localMod = {
    filename: 'CustomPatch.mod',
    source: 'local',
    active: false,
  };
  const ctx = {
    depIssueFilenames: new Set(['CustomPatch.mod']),
    conflictFilenames: new Set(['Dark UI.mod']),
    updatedWorkshopIds: new Set(['1691422256']),
    getWorkshopId: (m) => (m.url ? '1691422256' : null),
    modNotes: { 'CustomPatch.mod': 'Apply after core patch' },
  };
  assert.strictEqual(modMatchesFacet(localMod, 'all', ctx), true);
  assert.strictEqual(modMatchesFacet(localMod, 'has-note', ctx), true);
  assert.strictEqual(modMatchesFacet(steamMod, 'has-note', ctx), false);
  assert.strictEqual(modMatchesFacet(localMod, 'inactive', ctx), true);
  assert.strictEqual(modMatchesFacet(steamMod, 'inactive', ctx), false);
  assert.strictEqual(modMatchesFacet(steamMod, 'steam', ctx), true);
  assert.strictEqual(modMatchesFacet(localMod, 'steam', ctx), false);
  assert.strictEqual(modMatchesFacet(localMod, 'local', ctx), true);
  assert.strictEqual(modMatchesFacet(localMod, 'dep-issues', ctx), true);
  assert.strictEqual(modMatchesFacet(steamMod, 'conflicts', ctx), true);
  assert.strictEqual(modMatchesFacet(steamMod, 'updated', ctx), true);
  assert.strictEqual(modMatchesFacet(localMod, 'updated', ctx), false);

  const ignoredCtx = {
    ...ctx,
    ignoredMods: new Set([localMod.filename]),
  };
  assert.strictEqual(modMatchesFacet(localMod, 'ignored', ignoredCtx), true);
  assert.strictEqual(modMatchesFacet(localMod, 'all', ignoredCtx), false);
  assert.strictEqual(modMatchesFacet(localMod, 'inactive', ignoredCtx), false);
  assert.strictEqual(modMatchesFacet(localMod, 'local', ignoredCtx), false);
  assert.strictEqual(modMatchesFacet(localMod, 'has-note', ignoredCtx), false);
  assert.strictEqual(modMatchesFacet(steamMod, 'ignored', ignoredCtx), false);
  assert.strictEqual(modMatchesFacet(steamMod, 'all', ignoredCtx), true);
});

test('embedded panel open settle is classified against the currently active view', () => {
  // Healthy: still on the same view and page when the open settles.
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', 'workshop-view', 'https://a', true), 'apply');
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', 'workshop-view', 'https://a', false), 'apply');
  // Left the tab while the open was in flight: a late success must hide the
  // panel again, a late failure must not count or pop the page externally.
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', null, 'https://a', true), 'stale-success-hide');
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', null, 'https://a', false), 'stale-failure-ignore');
  // Switched page (same view) or view (same URL) mid-flight is equally stale.
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', 'workshop-view', 'https://b', true), 'stale-success-hide');
  assert.strictEqual(classifyEmbeddedOpenSettle('workshop-view', 'https://a', 'guide-view', 'https://a', false), 'stale-failure-ignore');
  // Left and came back to the same view and page: applying is correct.
  assert.strictEqual(classifyEmbeddedOpenSettle('guide-view', 'https://a', 'guide-view', 'https://a', true), 'apply');
});

test('static integrity of index.html, app.js, tauri-adapter.js, en.json, and zh.json', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
  function readAllTsFiles(dir) {
    let out = '';
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out += readAllTsFiles(full);
      else if (entry.name.endsWith('.ts')) out += '\n' + fs.readFileSync(full, 'utf8');
    }
    return out;
  }
  const rendererSrc = appJs + readAllTsFiles(path.join(root, 'renderer', 'src'));
  const adapterJs = fs.readFileSync(path.join(root, 'renderer', 'src', 'lib', 'embedded-panel.ts'), 'utf8');
  const en = JSON.parse(fs.readFileSync(path.join(root, 'renderer', 'locales', 'en.json'), 'utf8'));
  const zh = JSON.parse(fs.readFileSync(path.join(root, 'renderer', 'locales', 'zh.json'), 'utf8'));

  const requiredIds = [
    'mod-context-enable',
    'mod-context-disable',
    'mod-context-toggle-separator',
    'mod-context-send-sep',
    'mod-context-send-row',
    'mod-context-clear-sep',
    'mod-context-clear-selection',
    'undo-btn',
    'redo-btn',
    'modpage-empty',
    'input-modal-extra',
    'quick-sort-btn',
    'quick-sort-modal',
    'uncat-warning-wrap',
    'uncat-warning-pill',
    'uncat-warning-popover',
    'set-show-uncat-warning',
    'board-filter-wrap',
    'board-filter-btn',
    'board-filter-label',
    'board-filter-popover',
    'collapse-all-btn',
    'global-search-clear',
    'detail-note-status',
    'game-path-warning',
    'mod-context-ignore',
    'mod-context-unignore',
    'conflicts-tab-badge',
  ];
  for (const id of requiredIds) {
    assert(html.includes(`id="${id}"`), `Missing #${id} in renderer/index.html`);
    assert(rendererSrc.includes(id), `Missing reference to #${id} in renderer/app.js or renderer/src/**/*.ts`);
  }
  assert(!html.includes('id="category-jump-select"'), 'Removed category-jump-select should not exist');
  assert(!html.includes('id="first-run-hint"'), 'Duplicate first-run-hint banner should be removed');
  assert(!html.includes('id="ai-guide-modal"'), 'Dead ai-guide-modal should be removed');
  assert(
    html.includes('id="more-menu"') && html.indexOf('id="reset-categories-btn"') > html.indexOf('id="more-menu"'),
    '#reset-categories-btn must live inside #more-menu overflow menu',
  );
  assert(
    html.includes('id="set-language"') && html.includes('id="set-proxy-status"'),
    '#app-settings-modal must include #set-language and #set-proxy-status',
  );
  assert(
    html.includes('<button id="save-btn" class="btn"'),
    '#save-btn must start as secondary .btn and gain .btn-primary only when dirty',
  );
  const i18nJs = fs.readFileSync(path.join(root, 'renderer', 'src', 'lib', 'i18n.ts'), 'utf8');
  assert(i18nJs.includes('document.documentElement.lang = currentLocale'), 'i18n.ts must keep <html lang> synced');
  const isZhMatches = rendererSrc.match(/\bconst\s+isZh\b|\bisZh\s*\?/g) || [];
  assert.strictEqual(isZhMatches.length, 0, 'All inline isZh branches must use t() keys');
  assert.deepStrictEqual(
    Object.keys(en).sort(),
    Object.keys(zh).sort(),
    'en.json and zh.json must maintain exact key parity',
  );
  const styleCss = fs.readFileSync(path.join(root, 'renderer', 'style.css'), 'utf8');
  assert(styleCss.includes('color-scheme: dark'), 'Dark color-scheme rule required for Windows selects');

  assert(html.includes('data-action="select-all"'), 'Missing select-all item in #context-menu');
  assert(html.includes('data-action="quick-sort"'), 'Missing quick-sort item in #context-menu');
  assert(html.includes('id="ai-export-warning" class="ai-export-warning hidden" data-i18n="aiExport.warning"'), '#ai-export-warning must have data-i18n');
  assert(html.includes('<script src="dist/beep-core.js"></script>'), 'Missing dist/beep-core.js script tag');
  assert(
    html.indexOf('<script src="dist/beep-core.js"></script>') < html.indexOf('<script src="app.js"></script>'),
    'dist/beep-core.js must load before app.js',
  );

  // Batch 1 & 1.5 static regressions
  const reorderMatches = rendererSrc.match(/function reorderCategory\(/g) || [];
  assert.strictEqual(reorderMatches.length, 1, 'Dead duplicate reorderCategory must stay removed');
  assert(rendererSrc.includes('payload.patchPath || payload.outputPath'), 'Partial translation patchPath key missing');
  assert(adapterJs.includes('.dropdown:not(.hidden)'), 'overlaysOpen must include dropdown menus');
  assert(adapterJs.includes('.uncat-warning-popover:not(.hidden)'), 'overlaysOpen must include uncat warning popover');
  assert(adapterJs.includes('.board-filter-popover:not(.hidden)'), 'overlaysOpen must include board filter popover');
  assert(adapterJs.includes('.panel-resize-handle.dragging'), 'overlaysOpen must include resize drags');

  const requiredKeys = [
    'category.selectAll',
    'context.enableMod',
    'context.disableMod',
    'context.enableSelected',
    'context.disableSelected',
    'context.enableSelectedCount',
    'context.disableSelectedCount',
    'context.clearSelection',
    'status.enabledMods',
    'status.disabledMods',
    'status.movedMods',
    'status.selectedMods',
    'toolbar.saveAndPlay',
    'toolbar.unsavedTooltip',
    'toolbar.undo',
    'toolbar.redo',
    'status.redone',
    'status.nothingToRedo',
    'status.noActiveForSendTo',
    'closeGuard.title',
    'closeGuard.saveAndExit',
    'closeGuard.discardAndExit',
    'fcsGuard.title',
    'fcsGuard.saveAndLaunch',
    'fcsGuard.launchWithoutSaving',
    'detail.noModPage',
    'aiExport.countUncat',
    'aiExport.countCompact',
    'aiExport.countAll',
    'toolbar.quickSort',
    'category.quickSort',
    'uncatWarn.pill',
    'uncatWarn.quickSort',
    'uncatWarn.dontShowAgain',
    'settings.showUncatWarning',
    'drag.movingCount',
    'drag.more',
    'quickSort.title',
    'quickSort.apply',
    'status.quickSorted',
    'search.clear',
    'search.hiddenInactive',
    'filter.tooltip',
    'filter.all',
    'filter.inactive',
    'filter.steam',
    'filter.local',
    'filter.depIssues',
    'filter.conflicts',
    'filter.updated',
    'filter.button',
    'filter.scopeTitle',
    'filter.statusTitle',
    'filter.scopeAll',
    'filter.scopeName',
    'filter.scopeAuthor',
    'filter.scopeNote',
    'filter.scopeFilename',
    'filter.hasNote',
    'filter.reset',
    'toolbar.collapseAll',
    'toolbar.expandAll',
    'detail.noteSaving',
    'detail.noteSaved',
    'health.moveAfterDep',
    'setup.invalidGamePath',
    'setup.modsSubfolderWarn',
    'setup.useParentFolder',
    'status.located',
    'status.locatedInCol',
    'settings.language',
    'confirm.unlinkAll',
    'confirm.resetSettings',
    'status.settingsReset',
    'category.emptyName',
    'context.ignoreMod',
    'context.unignoreMod',
    'filter.ignored',
    'filter.restoreShort',
    'status.ignoredMods',
    'status.restoredMods',
    'conflicts.showMoreProps',
    'aiExport.skipOrCancel',
    'aiImport.partialReportTitle',
    'collection.openInSteam',
    'extensions.unilangChecking',
    'detail.depCollapse',
    'zoneMap.winnerTag',
    'packs.meta',
  ];
  for (const k of requiredKeys) {
    assert(typeof en[k] === 'string' && en[k].length > 0, `Missing en.json key: ${k}`);
    assert(typeof zh[k] === 'string' && zh[k].length > 0, `Missing zh.json key: ${k}`);
  }
});

test('resolveDependencyMod prefers exact filename over substring match', () => {
  const isActiveSlot = (m) => Boolean(m.active) && !m.shadowed;
  // Exact copy inactive, substring-extended copy active: the dependency is
  // the exact (inactive) mod, not the unrelated active one.
  let mods = [
    { filename: 'MyLib.mod', active: true },
    { filename: 'Lib.mod', active: false },
  ];
  assert.strictEqual(resolveDependencyMod(mods, 'Lib.mod', isActiveSlot).filename, 'Lib.mod');
  assert.deepStrictEqual(
    dependencyPool(mods, 'Lib.mod').map((m) => m.filename),
    ['Lib.mod'],
  );
  // Exact copy active but listed after an active substring match.
  mods = [
    { filename: 'MyLib.mod', active: true },
    { filename: 'Lib.mod', active: true },
  ];
  assert.strictEqual(resolveDependencyMod(mods, 'Lib.mod', isActiveSlot).filename, 'Lib.mod');
  // Case-insensitive exact match, surrounding whitespace tolerated.
  assert.strictEqual(resolveDependencyMod(mods, ' lib.MOD ', isActiveSlot).filename, 'Lib.mod');
  // Bare dependency name still falls back to substring matching.
  mods = [{ filename: 'Hats.mod', active: true }];
  assert.strictEqual(resolveDependencyMod(mods, 'Hats', isActiveSlot).filename, 'Hats.mod');
  // Duplicated exact filename: prefer the loaded (non-shadowed active) copy,
  // then a non-shadowed copy, then any copy.
  mods = [
    { filename: 'Lib.mod', active: true, shadowed: true },
    { filename: 'Lib.mod', active: true },
  ];
  assert.strictEqual(resolveDependencyMod(mods, 'Lib.mod', isActiveSlot).shadowed, undefined);
  mods = [
    { filename: 'Lib.mod', active: false, shadowed: true },
    { filename: 'Lib.mod', active: false },
  ];
  assert.strictEqual(resolveDependencyMod(mods, 'Lib.mod', isActiveSlot).shadowed, undefined);
  // No match / empty dep.
  assert.strictEqual(resolveDependencyMod(mods, 'Nope.mod', isActiveSlot), null);
  assert.strictEqual(resolveDependencyMod(mods, '', isActiveSlot), null);
  assert.deepStrictEqual(dependencyPool(mods, 'Nope.mod'), []);
});

test('resolveDependencyMod prefers bare-name stem-exact file over substring neighbours', () => {
  const isActiveSlot = (m) => Boolean(m.active) && !m.shadowed;
  const cases = [
    // [mods, dep, expected filename] -- stem-exact beats active neighbours
    [[['MyHats.mod', 1], ['Hats.mod', 0]], 'Hats', 'Hats.mod'],
    [[['HatsExtra.mod', 1], ['Hats.mod', 1]], 'hats', 'Hats.mod'],
    // No stem-exact file: substring fallback still applies (healthy path).
    [[['HatsPack.mod', 1]], 'Hats', 'HatsPack.mod'],
  ];
  for (const [spec, dep, expected] of cases) {
    const mods = spec.map(([filename, active]) => ({ filename, active: Boolean(active) }));
    assert.strictEqual(resolveDependencyMod(mods, dep, isActiveSlot).filename, expected);
  }
  // Pool holds only stem-exact copies; resolving prefers non-shadowed.
  const dup = [
    { filename: 'Hats.mod', active: true, shadowed: true },
    { filename: 'Hats.mod', active: false },
    { filename: 'MyHats.mod', active: true },
  ];
  assert.strictEqual(dependencyPool(dup, 'Hats').length, 2);
  assert.strictEqual(resolveDependencyMod(dup, 'Hats', isActiveSlot).shadowed, undefined);
  // A dep already carrying .mod gains no second suffix tier.
  const suffixed = [
    { filename: 'Lib.mod.mod', active: true },
    { filename: 'MyLib.mod', active: false },
  ];
  assert.deepStrictEqual(
    dependencyPool(suffixed, 'Lib.mod').map((m) => m.filename),
    ['Lib.mod.mod', 'MyLib.mod'],
  );
});

test('v1.8.1 link color tags: presets, bulk toggle, clear & tag filtering', () => {
  assert.strictEqual(MOD_TAG_PRESETS.length, 8);
  const defs = resolveAllModTagDefs([{ id: 'tag-custom', color: '#ff00aa', label: 'Combat Pair' }]);
  assert.strictEqual(defs.length, 9);
  assert.strictEqual(defs[8].label, 'Combat Pair');

  // Bulk add to 2 mods
  let res = toggleModTagBulk({}, ['A.mod', 'B.mod'], 'tag-cyan');
  assert.strictEqual(res.mode, 'added');
  assert.strictEqual(res.changedCount, 2);
  assert.deepStrictEqual(res.next, { 'A.mod': ['tag-cyan'], 'B.mod': ['tag-cyan'] });

  // Mixed selection adds to the missing mod
  res = toggleModTagBulk(res.next, ['A.mod', 'C.mod'], 'tag-cyan');
  assert.strictEqual(res.mode, 'added');
  assert.strictEqual(res.changedCount, 1);
  assert.deepStrictEqual(res.next['C.mod'], ['tag-cyan']);

  // All selected already have tag -> removes from all selected
  res = toggleModTagBulk(res.next, ['A.mod', 'B.mod'], 'tag-cyan');
  assert.strictEqual(res.mode, 'removed');
  assert.strictEqual(res.changedCount, 2);
  assert.strictEqual(res.next['A.mod'], undefined);
  assert.deepStrictEqual(res.next['C.mod'], ['tag-cyan']);

  // Filtering
  assert.strictEqual(modMatchesTag({ filename: 'C.mod' }, 'tag-cyan', res.next), true);
  assert.strictEqual(modMatchesTag({ filename: 'A.mod' }, 'tag-cyan', res.next), false);
  assert.strictEqual(modMatchesTag({ filename: 'A.mod' }, null, res.next), true);

  // Clear tags bulk
  const cleared = clearModTagsBulk(res.next, ['C.mod', 'A.mod']);
  assert.strictEqual(cleared.changedCount, 1);
  assert.deepStrictEqual(cleared.next, {});
});

test('i18n t() inserts parameter values literally, without $-pattern or placeholder re-expansion', () => {
  // Unknown keys fall back to the key itself as the template, so these
  // exercise the real interpolation without loading a locale file.
  // Healthy paths: plain value, repeated placeholder, numeric zero,
  // unknown placeholder left untouched, no params.
  assert.strictEqual(translate('Profile "{name}" switched', { name: 'Vanilla' }), 'Profile "Vanilla" switched');
  assert.strictEqual(translate('{name} / {name}', { name: 'A' }), 'A / A');
  assert.strictEqual(translate('{count} mods', { count: 0 }), '0 mods');
  assert.strictEqual(translate('{name} {missing}', { name: 'A' }), 'A {missing}');
  assert.strictEqual(translate('{name}'), '{name}');
  // $-patterns in user-controlled values (profile/mod names, error text)
  // must not be treated as replacement patterns.
  assert.strictEqual(translate('Profile "{name}" switched', { name: '$&' }), 'Profile "$&" switched');
  assert.strictEqual(translate('Profile "{name}" switched', { name: '$$100' }), 'Profile "$$100" switched');
  assert.strictEqual(translate('Profile "{name}" switched', { name: "$'" }), 'Profile "$\'" switched');
  assert.strictEqual(translate('Profile "{name}" switched', { name: '$`' }), 'Profile "$`" switched');
  assert.strictEqual(translate('{name} / {name}', { name: '$&' }), '$& / $&');
  // A placeholder inside a value is not re-expanded by a later parameter.
  assert.strictEqual(translate('{name}: {count} mods', { name: '{count}', count: 3 }), '{count}: 3 mods');
});

test('normalizeLocale maps BCP 47 / POSIX language tags to shipped locale files', () => {
  // Healthy paths: bare supported codes pass through unchanged.
  for (const code of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'pl', 'pt', 'ru', 'tr', 'zh']) {
    assert.strictEqual(normalizeLocale(code), code);
  }
  // Region/script subtags, underscore and POSIX forms, case and padding:
  // these used to fetch locales/<tag>.json, miss, and silently render
  // English while currentLocale claimed the requested language.
  assert.strictEqual(normalizeLocale('zh-CN'), 'zh');
  assert.strictEqual(normalizeLocale('zh-TW'), 'zh');
  assert.strictEqual(normalizeLocale('zh-Hant-TW'), 'zh');
  assert.strictEqual(normalizeLocale('zh_CN.UTF-8'), 'zh');
  assert.strictEqual(normalizeLocale('en-US'), 'en');
  assert.strictEqual(normalizeLocale('pt-BR'), 'pt');
  assert.strictEqual(normalizeLocale('de-DE'), 'de');
  assert.strictEqual(normalizeLocale('fr_FR'), 'fr');
  assert.strictEqual(normalizeLocale('ko-KR'), 'ko');
  assert.strictEqual(normalizeLocale('JA'), 'ja');
  assert.strictEqual(normalizeLocale(' ja '), 'ja');
  // Unsupported or empty values fall back to English, never to a
  // nonexistent locale file.
  assert.strictEqual(normalizeLocale('it'), 'en');
  assert.strictEqual(normalizeLocale('it-IT'), 'en');
  assert.strictEqual(normalizeLocale(''), 'en');
  assert.strictEqual(normalizeLocale(null), 'en');
  assert.strictEqual(normalizeLocale(undefined), 'en');
  assert.strictEqual(normalizeLocale('constructor'), 'en');
});

test('zone map group winner is the highest load order, not the last conflict processed', () => {
  const placement = {
    type: 'LEVEL:EXTERIORS', name: 'sector 1,2', key: 'placement', winner: 'High.mod',
    allMods: [{ filename: 'Low.mod', loadOrder: 1 }, { filename: 'High.mod', loadOrder: 5 }],
    zones: [{ zx: 1, zy: 2 }],
  };
  const prop = {
    type: 'LEVEL:EXTERIORS', name: 'building', key: 'prop', winner: 'Mid.mod',
    allMods: [{ filename: 'Low.mod', loadOrder: 1 }, { filename: 'Mid.mod', loadOrder: 3 }],
    zones: [{ zx: 1, zy: 2 }],
  };
  // The backend pushes each conflict under every participating mod; the
  // group winner must not depend on that iteration order.
  for (const payload of [
    { 'Low.mod': [placement, prop], 'High.mod': [placement], 'Mid.mod': [prop] },
    { 'Mid.mod': [prop], 'Low.mod': [prop, placement], 'High.mod': [placement] },
  ]) {
    const { exterior, interior } = aggregateZoneConflicts(payload);
    assert.strictEqual(exterior.length, 1);
    assert.strictEqual(exterior[0].winner, 'High.mod');
    assert.deepStrictEqual(Object.keys(exterior[0].mods).sort((a, b) => a.localeCompare(b)), ['High.mod', 'Low.mod', 'Mid.mod']);
    assert.strictEqual(exterior[0].details.length, 2);
    assert.strictEqual(interior.length, 0);
  }
  // Healthy paths: single conflict keeps its winner; interiors stay separate;
  // non-LEVEL and zone-less conflicts are ignored.
  const single = aggregateZoneConflicts({
    'Low.mod': [placement, { type: 'ASSET', name: 'x', key: 'y', winner: 'Low.mod', allMods: [] }],
    'High.mod': [placement, { ...prop, type: 'LEVEL:INTERIORS', zones: [{ zx: 1, zy: 2 }] }],
  });
  assert.strictEqual(single.exterior[0].winner, 'High.mod');
  assert.strictEqual(single.interior[0].winner, 'Mid.mod');
});

test('zone map reopen after switching to interiors shows exterior groups again', () => {
  // Minimal DOM stub: installZoneMapModal only needs element lookup,
  // classList/style/textContent, listeners, and child appends.
  const fakeEl = (id) => {
    const el = {
      id: id || '', children: [], style: {}, textContent: '', className: '',
      clientWidth: 640, clientHeight: 640, complete: true, scrollLeft: 0, scrollTop: 0,
      _listeners: {}, _innerHTML: '',
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        contains(c) { return this._s.has(c); },
      },
      addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
      appendChild(c) { this.children.push(c); return c; },
      append(...cs) { this.children.push(...cs); },
      click() { (this._listeners.click || []).forEach((fn) => fn({ target: this })); },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(v) { this._innerHTML = v; if (v === '') this.children = []; },
    });
    return el;
  };
  const byId = {};
  const prevDocument = global.document;
  const prevWindow = global.window;
  const prevRaf = global.requestAnimationFrame;
  global.document = {
    getElementById(id) { return byId[id] || (byId[id] = fakeEl(id)); },
    createElement() { return fakeEl(''); },
    querySelector() { return fakeEl('sidebar-title'); },
    addEventListener() {},
  };
  global.window = global;
  global.requestAnimationFrame = (cb) => cb();
  try {
    const conflict = (type, zx, zy) => ({
      type, name: 'n', key: 'k', winner: 'A.mod',
      allMods: [{ filename: 'A.mod', loadOrder: 1 }], zones: [{ zx, zy }],
    });
    const data = {
      modConflicts: {
        'A.mod': [conflict('LEVEL:EXTERIORS', 1, 2), conflict('LEVEL:INTERIORS', 9, 9)],
      },
    };
    const ctl = installZoneMapModal({
      getConflictData: () => data,
      runConflictCheck: async () => {},
      getConfig: () => null,
      getMapZoomSpeed: () => 0.1,
    });
    const overlayLabels = () =>
      byId['zone-map-overlays'].children.map((c) => c.children[0] && c.children[0].textContent);
    const layerBtn = byId['zone-layer-btn'];

    // Healthy path: first open shows the exterior group.
    ctl.open();
    assert.deepStrictEqual(overlayLabels(), ['1,2 (1)']);
    // Switching layers shows the interior group.
    layerBtn.click();
    assert.deepStrictEqual(overlayLabels(), ['9,9 (1)']);
    // Reopening resets to exteriors: the button label and the rendered
    // groups must agree (previously the interior groups stayed on screen
    // under an "exterior" label).
    ctl.close();
    ctl.open();
    assert.strictEqual(layerBtn.textContent, translate('zoneMap.exterior'));
    assert.deepStrictEqual(overlayLabels(), ['1,2 (1)']);
    // And the toggle still reaches interiors from the reset state.
    layerBtn.click();
    assert.deepStrictEqual(overlayLabels(), ['9,9 (1)']);
  } finally {
    global.document = prevDocument;
    global.window = prevWindow;
    global.requestAnimationFrame = prevRaf;
  }
});

test('applyActiveModSet keeps ignored mods inactive when restoring a saved active set', () => {
  const cases = [
    // [activeFilenames, ignored, expectedActiveByFilename]
    [['a.mod', 'b.mod'], ['b.mod'], { 'a.mod': true, 'b.mod': false, 'c.mod': false }],
    [['a.mod', 'b.mod'], [], { 'a.mod': true, 'b.mod': true, 'c.mod': false }],
    [[], ['b.mod'], { 'a.mod': false, 'b.mod': false, 'c.mod': false }],
    [['a.mod', 'b.mod', 'c.mod'], null, { 'a.mod': true, 'b.mod': true, 'c.mod': true }],
    [null, ['a.mod'], { 'a.mod': false, 'b.mod': false, 'c.mod': false }],
  ];
  for (const [activeNames, ignored, expected] of cases) {
    const mods = ['a.mod', 'b.mod', 'c.mod'].map((filename) => ({ filename, active: true }));
    applyActiveModSet(mods, activeNames, ignored ? new Set(ignored) : null);
    assert.deepStrictEqual(Object.fromEntries(mods.map((m) => [m.filename, m.active])), expected);
  }
  applyActiveModSet(null, ['a.mod'], new Set());
});


test('evaluateConflictOrders positions mirror the real load order, not just the order lists', () => {
  const cats = [{ id: 'core', order: 0 }];
  const isActive = (m) => Boolean(m.active) && !m.shadowed;
  const conflict = (a, b) => ({
    type: 'ASSET', name: 'x', key: 'k', winner: b,
    allMods: [{ filename: a, loadOrder: 0 }, { filename: b, loadOrder: 1 }],
  });
  const evaluate = (orders, conflicts, mods) => evaluateConflictOrders(
    orders, conflicts, [...new Set(conflicts.flatMap((c) => c.allMods.map((m) => m.filename)))],
    mods, cats, 'uncat', isActive,
  );

  // Active mod missing from its category order list (newly installed while
  // the uncategorized list is already non-empty) loads after the listed
  // mods and wins; it must not be counted dead.
  let mods = [
    { filename: 'Old.mod', category: 'uncat', active: true },
    { filename: 'New.mod', category: 'uncat', active: true },
  ];
  let result = evaluate({ uncat: ['Old.mod'] }, [conflict('Old.mod', 'New.mod')], mods);
  assert.deepStrictEqual(result.deadMods, ['Old.mod']);
  assert.strictEqual(result.wins, 1);

  // Several missing mods sort alphabetically at the category tail.
  mods = [
    { filename: 'Listed.mod', category: 'core', active: true },
    { filename: 'Beta.mod', category: 'core', active: true },
    { filename: 'Alpha.mod', category: 'core', active: true },
  ];
  result = evaluate({ core: ['Listed.mod'] }, [conflict('Alpha.mod', 'Beta.mod')], mods);
  assert.deepStrictEqual(result.deadMods, ['Alpha.mod']);

  // A stale entry under another category does not move the mod: X belongs
  // to core (missing from core's list, so core tail) and still loads before
  // the uncategorized Z, which wins.
  mods = [
    { filename: 'X.mod', category: 'core', active: true },
    { filename: 'Y.mod', category: 'core', active: true },
    { filename: 'Z.mod', category: 'uncat', active: true },
  ];
  result = evaluate(
    { core: ['Y.mod'], uncat: ['Z.mod', 'X.mod'] },
    [conflict('X.mod', 'Z.mod')],
    mods,
  );
  assert.deepStrictEqual(result.deadMods, ['X.mod']);

  // Healthy path: every mod listed in its own category keeps list order,
  // categories load in category order, uncategorized last.
  mods = [
    { filename: 'A.mod', category: 'core', active: true },
    { filename: 'B.mod', category: 'core', active: true },
    { filename: 'C.mod', category: 'uncat', active: true },
  ];
  result = evaluate(
    { core: ['B.mod', 'A.mod'], uncat: ['C.mod'] },
    [conflict('B.mod', 'A.mod'), conflict('A.mod', 'C.mod')],
    mods,
  );
  assert.deepStrictEqual(result.deadMods, ['B.mod']);
  assert.strictEqual(result.wins, 2);

  // Inactive and shadowed mods take no position and are never dead.
  mods = [
    { filename: 'On.mod', category: 'core', active: true },
    { filename: 'Off.mod', category: 'core', active: false },
    { filename: 'Shadow.mod', category: 'core', active: true, shadowed: true },
  ];
  result = evaluate(
    { core: ['Off.mod', 'Shadow.mod', 'On.mod'] },
    [conflict('Off.mod', 'On.mod')],
    mods,
  );
  assert.deepStrictEqual(result.deadMods, []);
  assert.strictEqual(result.wins, 1);
});


test('planDependencyEnable does not plan ignored or shadowed-only dependencies', () => {
  const plan = (mods, ignored) => planDependencyEnable(
    mods,
    (m) => Boolean(m.active) && !m.shadowed && !ignored.has(m.filename),
    (fn) => ignored.has(fn),
    (dep) => mods.find((m) => m.filename.toLowerCase() === dep.toLowerCase()) || null,
    (m) => m.dependencies || [],
  );

  // Ignored dependency: not planned, and its own dependency is not
  // enabled through it while it stays off.
  let result = plan([
    { filename: 'A.mod', active: true, dependencies: ['B.mod'] },
    { filename: 'B.mod', active: false, dependencies: ['C.mod'] },
    { filename: 'C.mod', active: false, dependencies: [] },
  ], new Set(['B.mod']));
  assert.deepStrictEqual(result.planned, []);
  assert.deepStrictEqual(result.blocked, ['B.mod']);
  assert.deepStrictEqual(result.missing, []);

  // Shadowed-only copy can never become the active slot.
  result = plan([
    { filename: 'A.mod', active: true, dependencies: ['B.mod'] },
    { filename: 'B.mod', active: false, shadowed: true, dependencies: [] },
  ], new Set());
  assert.deepStrictEqual(result.planned, []);
  assert.deepStrictEqual(result.blocked, ['B.mod']);

  // Healthy chain still plans transitively, missing stays missing, and
  // an already-active dependency is neither planned nor blocked.
  result = plan([
    { filename: 'A.mod', active: true, dependencies: ['B.mod', 'D.mod', 'Gone.mod'] },
    { filename: 'B.mod', active: false, dependencies: ['C.mod'] },
    { filename: 'C.mod', active: false, dependencies: [] },
    { filename: 'D.mod', active: true, dependencies: [] },
  ], new Set());
  assert.deepStrictEqual(result.planned.sort(), ['B.mod', 'C.mod']);
  assert.deepStrictEqual(result.blocked, []);
  assert.deepStrictEqual(result.missing, ['Gone.mod']);

  // A blocked branch does not stop a healthy branch from planning.
  result = plan([
    { filename: 'A.mod', active: true, dependencies: ['B.mod', 'E.mod'] },
    { filename: 'B.mod', active: false, dependencies: [] },
    { filename: 'E.mod', active: false, dependencies: [] },
  ], new Set(['B.mod']));
  assert.deepStrictEqual(result.planned, ['E.mod']);
  assert.deepStrictEqual(result.blocked, ['B.mod']);
});

test('parseImportedModList accepts any-case .mod extension and active token', () => {
  // Backend scan accepts Foo.MOD and export writes it verbatim; re-import must not drop it.
  const beep = parseImportedModList('[Cat]\nFoo.MOD|active\nBar.Mod|inactive\nbaz.mod|Active\nqux.modx|active\n');
  assert.deepStrictEqual(beep.flat, [
    { filename: 'Foo.MOD', active: true, catName: 'Cat' },
    { filename: 'Bar.Mod', active: false, catName: 'Cat' },
    { filename: 'baz.mod', active: true, catName: 'Cat' },
  ]);
  const plain = parseImportedModList('Foo.MOD\nBar.Mod\nbaz.mod\nqux.mod.bak\nnote.txt\n');
  assert.deepStrictEqual(plain.filenames, ['Foo.MOD', 'Bar.Mod', 'baz.mod']);
});

test('parseImportedModList survives prototype-named categories and #-leading filenames', () => {
  // Category names are user data: on a plain object these resolve to
  // inherited Object.prototype members and the entry push throws.
  for (const cat of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    const parsed = parseImportedModList(`[${cat}]\nFoo.mod|active\n`);
    assert.deepStrictEqual(parsed.flat, [{ filename: 'Foo.mod', active: true, catName: cat }]);
    assert.deepStrictEqual(Object.keys(parsed.catMap), [cat]);
    assert.deepStrictEqual(parsed.catMap[cat], [{ filename: 'Foo.mod', active: true }]);
  }
  // A repeated category section still merges into one entry list.
  const repeated = parseImportedModList('[Cat]\nA.mod|active\n[Cat]\nB.mod|inactive\n');
  assert.deepStrictEqual(repeated.catMap.Cat, [
    { filename: 'A.mod', active: true },
    { filename: 'B.mod', active: false },
  ]);
  // '#Foo.mod' is a legal filename export writes verbatim; only the
  // '# ...' header lines are comments.
  const beep = parseImportedModList(
    '# BEEP Kenshi Mod Manager - Mod List Export\n# Format: [Category] then filename|active/inactive\n[Cat]\n#Foo.mod|active\nBar.mod|inactive\n',
  );
  assert.deepStrictEqual(beep.flat, [
    { filename: '#Foo.mod', active: true, catName: 'Cat' },
    { filename: 'Bar.mod', active: false, catName: 'Cat' },
  ]);
  const plain = parseImportedModList('# a comment\n#Foo.mod\nBar.mod\n');
  assert.deepStrictEqual(plain.filenames, ['#Foo.mod', 'Bar.mod']);
  // '# Foo.mod' ('#' + space) is also a legal filename; the '# ' prefix
  // alone must not turn the entry into a comment in either format.
  const beepSpaced = parseImportedModList(
    '# BEEP Kenshi Mod Manager - Mod List Export\n# Format: [Category] then filename|active/inactive\n[Cat]\n# Foo.mod|active\n# Bar.MOD|Inactive\n',
  );
  assert.deepStrictEqual(beepSpaced.flat, [
    { filename: '# Foo.mod', active: true, catName: 'Cat' },
    { filename: '# Bar.MOD', active: false, catName: 'Cat' },
  ]);
  const plainSpaced = parseImportedModList('# a comment\n# Foo.mod\nBar.mod\n');
  assert.deepStrictEqual(plainSpaced.filenames, ['# Foo.mod', 'Bar.mod']);
});

console.log('ALL SELECTION TESTS PASSED');

test('scrubFeedbackText covers every profile-path root and token shape', () => {
  const cases = [
    [String.raw`UNC \\NAS\Users\alice\kenshi.log`, String.raw`UNC \\NAS\Users\%USER%\kenshi.log`],
    [String.raw`rooted \Users\alice\kenshi.log`, String.raw`rooted \Users\%USER%\kenshi.log`],
    [String.raw`drive C:\Users\O'Brien\AppData`, String.raw`drive C:\Users\%USER%\AppData`],
    [String.raw`relative Users\alice\kenshi.log`, String.raw`relative Users\%USER%\kenshi.log`],
    ['/home/alice/kenshi.log', '/home/%USER%/kenshi.log'],
    ['/Users/alice/kenshi.log', '/Users/%USER%/kenshi.log'],
    ['double C:/Users//alice/kenshi.log', 'double C:/Users//%USER%/kenshi.log'],
    [String.raw`mixed C:/Users/Alice Smith\AppData`, String.raw`mixed C:/Users/%USER%\AppData`],
    [String.raw`quoted 'C:\Users\alice' failed`, String.raw`quoted 'C:\Users\%USER%' failed`],
    ['token ghp_1234567890abc end', 'token [REDACTED_TOKEN] end'],
    // Healthy text stays untouched.
    ['the Users folder and ghp_example stay', 'the Users folder and ghp_example stay'],
    [String.raw`already C:\Users\%USER%\AppData`, String.raw`already C:\Users\%USER%\AppData`],
    ['home page / myhome/alice / homebrew/x', 'home page / myhome/alice / homebrew/x'],
    ['normal title no paths', 'normal title no paths'],
    // Wrapper boundaries around a relative path (markdown/prose/CJK):
    // every shape below leaked the name under the wrapper allowlist.
    [String.raw`code \`Users\alice\kenshi.log\``, String.raw`code \`Users\%USER%\kenshi.log\``],
    [String.raw`bracket [Users\alice]`, String.raw`bracket [Users\%USER%]`],
    [String.raw`brace {Users\alice}`, String.raw`brace {Users\%USER%}`],
    [String.raw`angle <Users\alice>`, String.raw`angle <Users\%USER%>`],
    [String.raw`list a,Users\alice\x`, String.raw`list a,Users\%USER%\x`],
    [String.raw`semi;Users\alice\x`, String.raw`semi;Users\%USER%\x`],
    [String.raw`pipe |Users\alice\x`, String.raw`pipe |Users\%USER%\x`],
    [String.raw`bold *Users\alice*`, String.raw`bold *Users\%USER%*`],
    [String.raw`fullwidth （Users\alice）`, String.raw`fullwidth （Users\%USER%）`],
    [String.raw`cjk 【Users\alice】`, String.raw`cjk 【Users\%USER%】`],
    [String.raw`日志在Users\alice\kenshi.log`, String.raw`日志在Users\%USER%\kenshi.log`],
    ['code `home/alice/kenshi.log`', 'code `home/%USER%/kenshi.log`'],
    // A list separator must not swallow the next segment head.
    [String.raw`Users\alice,Users\bob`, String.raw`Users\%USER%,Users\%USER%`],
    [String.raw`Users\alice；Users\bob`, String.raw`Users\%USER%；Users\%USER%`],
    // Letter/digit-prefixed longer segment names stay untouched.
    [String.raw`xUsers\alice\kenshi.log`, String.raw`xUsers\alice\kenshi.log`],
    [String.raw`1Users\alice\kenshi.log`, String.raw`1Users\alice\kenshi.log`],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(scrubFeedbackText(input), expected, input);
  }
});

test('defaultTranslateTargetLang lets the system tag pick the Chinese script', () => {
  const cases = [
    // Bare UI 'zh' has no script: system zh-TW/HK/MO/Hant must win.
    [['zh', 'zh-TW'], 'zh-TW'],
    [['zh', 'zh-HK'], 'zh-TW'],
    [['zh', 'zh-MO'], 'zh-TW'],
    [['zh', 'zh-Hant-TW'], 'zh-TW'],
    [['zh', 'zh_TW.UTF-8'], 'zh-TW'],
    // No UI language: HK/MO system tags are Traditional too.
    [['', 'zh-HK'], 'zh-TW'],
    [['', 'zh-MO'], 'zh-TW'],
    [['auto', 'zh-HK'], 'zh-TW'],
    // Explicit script beats region; simplified stays simplified.
    [['zh-Hans-HK', 'zh-TW'], 'zh-CN'],
    [['zh-Hant', 'en-US'], 'zh-TW'],
    [['zh', 'zh-CN'], 'zh-CN'],
    [['zh', 'en-US'], 'zh-CN'],
    // Healthy non-Chinese forms unchanged.
    [['ja', 'en-US'], 'ja'],
    [['', 'pt-PT'], 'pt-BR'],
    [['en', 'ja-JP'], 'zh-CN'],
    [['', 'en-US'], 'zh-CN'],
    [[null, null], 'zh-CN'],
  ];
  for (const [[cfg, sys], expected] of cases) {
    assert.strictEqual(defaultTranslateTargetLang(cfg, sys), expected, `${cfg}/${sys}`);
  }
});

test('sanitizeCrashPath uses the feedback scrubber for every profile shape', () => {
  const cases = [
    [String.raw`dll \\NAS\Users\alice\plugin.dll`, String.raw`dll \\NAS\Users\%USER%\plugin.dll`],
    [String.raw`rooted \Users\alice\plugin.dll`, String.raw`rooted \Users\%USER%\plugin.dll`],
    [String.raw`relative Users\alice\kenshi.log`, String.raw`relative Users\%USER%\kenshi.log`],
    ['/home/alice/kenshi.log', '/home/%USER%/kenshi.log'],
    [String.raw`profile at C:\Users\alice`, String.raw`profile at C:\Users\%USER%`],
    ['normal finding no paths', 'normal finding no paths'],
    ['home page / myhome/alice / homebrew/x', 'home page / myhome/alice / homebrew/x'],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(sanitizeCrashPath(input), expected, input);
  }
});



test('stripInlineMd keeps code spans, spaced asterisks and snake_case literal', () => {
  const cases = [
    // Code spans are literal: markup inside must survive verbatim.
    ['use `**force**` flag', 'use **force** flag'],
    ['see `[x](y)` syntax', 'see [x](y) syntax'],
    ['run ``a ` b`` now', 'run a ` b now'],
    // An unmatched backtick run is literal text, not a shorter code span.
    ['``unclosed ` single', '``unclosed ` single'],
    // A spaced * is multiplication, not italic; _/__ do not open intraword.
    ['grid 2 * 3 * 4 cells', 'grid 2 * 3 * 4 cells'],
    ['call foo__bar__baz()', 'call foo__bar__baz()'],
    ['set foo_bar_baz now', 'set foo_bar_baz now'],
    // Images keep alt text, links tolerate balanced parens and titles.
    ['![screenshot](https://example.com/a.png) added', 'screenshot added'],
    ['![](https://example.com/a.png)', ''],
    ['[wiki](https://en.wikipedia.org/wiki/A_(b))', 'wiki'],
    ['[docs](https://example.com "Title")', 'docs'],
    ['~~old path~~ new path', 'old path new path'],
    ['see <https://example.com/x>', 'see https://example.com/x'],
    ['mail <a@b.example>', 'mail a@b.example'],
    [String.raw`literal \*not italic\*`, 'literal *not italic*'],
    ['Tom &amp; Jerry &lt;3 &#39;ok&#x27;', "Tom & Jerry <3 'ok'"],
    ['&amp;lt; stays', '&lt; stays'],
    // Healthy emphasis/link/code forms strip exactly as before.
    ['**Fixed** crash', 'Fixed crash'],
    ['*Fixed* crash', 'Fixed crash'],
    ['_Fixed_ crash', 'Fixed crash'],
    ['__Fixed__ crash', 'Fixed crash'],
    ['***Fixed*** crash', 'Fixed crash'],
    ['**a *b* c**', 'a b c'],
    ['run `beep --check`', 'run beep --check'],
    ['[release](https://example.com)', 'release'],
    ['plain text 1.5x faster', 'plain text 1.5x faster'],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(stripInlineMd(input), expected, input);
  }
});

test('parseReleaseNoteLine classifies GitHub bullet, ordered, checkbox and heading lines', () => {
  const cases = [
    ['- fix a', { kind: 'bullet', text: 'fix a' }],
    ['* fix a', { kind: 'bullet', text: 'fix a' }],
    ['+ fix a', { kind: 'bullet', text: 'fix a' }],
    ['1. fix a', { kind: 'bullet', text: 'fix a' }],
    ['2) fix a', { kind: 'bullet', text: 'fix a' }],
    ['- [ ] todo', { kind: 'bullet', text: 'todo' }],
    ['- [x] done', { kind: 'bullet', text: 'done' }],
    ['## Changes', { kind: 'head', text: 'Changes' }],
    // Healthy non-list lines stay text.
    ['1.5x faster now', { kind: 'text', text: '1.5x faster now' }],
    ['v1.8.2 notes', { kind: 'text', text: 'v1.8.2 notes' }],
    ['#hashtag', { kind: 'text', text: '#hashtag' }],
  ];
  for (const [input, expected] of cases) {
    assert.deepStrictEqual(parseReleaseNoteLine(input), expected, input);
  }
});

// Async: rapid language switches must be latest-request-wins. The older
// locale file resolving last must not overwrite the newer choice (which
// left getCurrentLocale() naming one language while t() rendered another).
(async () => {
  const resolvers = {};
  const payloads = {
    // en doubles as the cached fallback strings, so it also carries the
    // real en subscription templates for the formatSubsCount cases below.
    en: { hello: 'Hello', 'collection.subsWan': '{val}0k', 'collection.subsK': '{val}k' },
    zh: { hello: '你好' },
    de: { hello: 'Hallo' },
  };
  const realFetch = global.fetch;
  global.fetch = (url) => {
    const locale = String(url).match(/locales\/([^.]+)\.json/)[1];
    return new Promise((resolve) => {
      resolvers[locale] = () => resolve({ json: async () => payloads[locale] });
    });
  };
  try {
    const zhSwitch = setLocale('zh'); // picked first, resolves last
    const deSwitch = setLocale('de');
    resolvers.en(); // shared fallback load
    resolvers.de();
    await deSwitch;
    assert.strictEqual(getCurrentLocale(), 'de');
    assert.strictEqual(translate('hello'), 'Hallo');
    resolvers.zh(); // stale load lands after the newer switch applied
    await zhSwitch;
    assert.strictEqual(getCurrentLocale(), 'de', 'stale switch must not change locale');
    assert.strictEqual(translate('hello'), 'Hallo', 'stale strings must not overwrite newer');
    // Healthy path: a single switch still applies, including back to en.
    const zhAgain = setLocale('zh');
    resolvers.zh();
    await zhAgain;
    assert.strictEqual(getCurrentLocale(), 'zh');
    assert.strictEqual(translate('hello'), '你好');
    await setLocale('en');
    assert.strictEqual(getCurrentLocale(), 'en');
    assert.strictEqual(translate('hello'), 'Hello');
    console.log('ok - setLocale is latest-request-wins under out-of-order loads');
    // Subscription counts: myriad units only in zh/ja/ko. The old
    // template-string guard let de/ru/pl/tr into the myriad branch,
    // rendering 50000 as '5.00 Tsd.' (10x too small); en/es/fr/pt and
    // zh/ja/ko were healthy controls and must stay byte-identical.
    // Runs inside this block: both tests drive setLocale/global.fetch.
    global.fetch = async (url) => {
      const locale = String(url).match(/locales\/([^.]+)\.json/)[1];
      const payload = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${locale}.json`), 'utf8'),
      );
      return { json: async () => payload };
    };
    const cases = {
      en: ['999', '1.5k', '10.0k', '50.0k', '123.5k'],
      de: ['999', '1.5 Tsd.', '10.0 Tsd.', '50.0 Tsd.', '123.5 Tsd.'],
      es: ['999', '1.5k', '10.0k', '50.0k', '123.5k'],
      fr: ['999', '1.5k', '10.0k', '50.0k', '123.5k'],
      ja: ['999', '1.5k', '1.0\u4e07', '5.0\u4e07', '12.3\u4e07'],
      ko: ['999', '1.5k', '1.0\ub9cc', '5.0\ub9cc', '12.3\ub9cc'],
      pl: ['999', '1.5 tys.', '10.0 tys.', '50.0 tys.', '123.5 tys.'],
      pt: ['999', '1.5k', '10.0k', '50.0k', '123.5k'],
      ru: ['999', '1.5 \u0442\u044b\u0441.', '10.0 \u0442\u044b\u0441.', '50.0 \u0442\u044b\u0441.', '123.5 \u0442\u044b\u0441.'],
      tr: ['999', '1.5B', '10.0B', '50.0B', '123.5B'],
      zh: ['999', '1.5k', '1.0\u4e07', '5.0\u4e07', '12.3\u4e07'],
    };
    const values = [999, 1500, 10000, 50000, 123456];
    for (const [locale, expected] of Object.entries(cases)) {
      await setLocale(locale);
      assert.deepStrictEqual(values.map((v) => formatSubsCount(v)), expected, locale);
    }
    // Bad shapes render nothing instead of 'Infinity\u4e07' / negative counts.
    assert.strictEqual(formatSubsCount(undefined), '');
    assert.strictEqual(formatSubsCount(0), '');
    assert.strictEqual(formatSubsCount(-5), '');
    assert.strictEqual(formatSubsCount(NaN), '');
    assert.strictEqual(formatSubsCount(Infinity), '');
    console.log('ok - formatSubsCount myriad branch is locale-gated, not template-gated');
  } finally {
    global.fetch = realFetch;
  }
})().catch((err) => {
  console.error('not ok - setLocale latest-request-wins');
  console.error(err);
  process.exit(1);
});


// Async: input/confirm modals share one DOM overlay, so a second modal
// (e.g. the close guard) opening while the first is up must wait its turn;
// otherwise one click resolves both promises.
(async () => {
  const order = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const first = enqueueSharedModal(async () => {
    order.push('first-start');
    await gate;
    order.push('first-end');
    return 'first';
  });
  const second = enqueueSharedModal(async () => {
    order.push('second-start');
    return 'second';
  });
  const third = enqueueSharedModal(async () => {
    order.push('third-start');
    return 'third';
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepStrictEqual(order, ['first-start'], 'later modals must not open while one is up');
  releaseFirst();
  assert.strictEqual(await first, 'first');
  assert.strictEqual(await second, 'second');
  assert.strictEqual(await third, 'third');
  assert.deepStrictEqual(order, ['first-start', 'first-end', 'second-start', 'third-start']);
  // A rejected modal does not jam the queue for the next one.
  const rejected = enqueueSharedModal(async () => { throw new Error('boom'); }).catch(() => 'caught');
  assert.strictEqual(await rejected, 'caught');
  assert.strictEqual(await enqueueSharedModal(async () => 'after'), 'after');
  // Healthy path: a single modal opens and resolves as before.
  assert.strictEqual(await enqueueSharedModal(async () => 42), 42);
  console.log('ok - shared input/confirm modals are serialized FIFO');
})().catch((err) => {
  console.error('not ok - shared modal serialization');
  console.error(err);
  process.exit(1);
});

// lib/network proxy address parsing: users paste bare host:port from their proxy
// client. Scheme-less forms must work, unsupported/invalid forms must fail
// through normal request errors (never throw out of getAgent, never go direct).
// Internal try/catch exits nonzero on failure, so the promise is void-marked.
void (async () => {
  const net = require('net');
  const https = require('https');
  const network = require('../lib/network.js');
  try {
    const okForms = [
      ['http://127.0.0.1:7890', '127.0.0.1', '7890'],
      ['127.0.0.1:7890', '127.0.0.1', '7890'],
      ['localhost:7890', 'localhost', '7890'],
      ['[::1]:7890', '[::1]', '7890'],
      ['http://[::1]:7890', '[::1]', '7890'],
      ['user:pass@127.0.0.1:7890', '127.0.0.1', '7890'],
      ['  http://127.0.0.1:7890  ', '127.0.0.1', '7890'],
    ];
    for (const [input, host, port] of okForms) {
      const { url, error } = network.parseProxy(input);
      assert.strictEqual(error, null, input);
      assert.strictEqual(url.hostname, host, input);
      assert.strictEqual(url.port, port, input);
    }
    const badForms = [
      'socks5://127.0.0.1:10808',
      'https://127.0.0.1:7890',
      '127.0.0.1:99999',
      '7890',
      '127.0.0.1',
      'http://127.0.0.1',
    ];
    for (const input of badForms) {
      const { url, error } = network.parseProxy(input);
      assert.strictEqual(url, null, input);
      assert.ok(error, input);
    }
    assert.deepStrictEqual(network.parseProxy(''), { url: null, error: null });

    // Healthy path: no proxy configured keeps https on its default agent.
    network.setProxy('');
    assert.strictEqual(network.getAgent(), undefined);

    // Invalid proxy: getAgent must not throw; the request fails with the reason.
    network.setProxy('socks5://127.0.0.1:10808');
    const badAgent = network.getAgent();
    const reqError = await new Promise((resolve) => {
      const req = https.get('https://example.com', { agent: badAgent }, () => resolve(null));
      req.on('error', resolve);
    });
    assert.match(reqError.message, /Unsupported proxy scheme "socks5"/);
    assert.deepStrictEqual(await network.testProxy(), {
      ok: false,
      error: 'Unsupported proxy scheme "socks5": use the HTTP port (SOCKS5 is not supported)',
    });

    // Scheme-less proxy actually receives a CONNECT with auth when present.
    let connectHead = '';
    const proxyServer = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        connectHead += chunk.toString('latin1');
        if (connectHead.includes('\r\n\r\n')) {
          socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        }
      });
    });
    await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = proxyServer.address();
      network.setProxy(`user:pass@127.0.0.1:${port}`);
      const refused = await new Promise((resolve) => {
        const req = https.get('https://example.com', { agent: network.getAgent() }, () => resolve(null));
        req.on('error', resolve);
      });
      assert.match(refused.message, /Proxy refused CONNECT: HTTP\/1\.1 407/);
      assert.ok(connectHead.startsWith('CONNECT example.com:443 HTTP/1.1\r\n'), connectHead);
      assert.ok(
        connectHead.includes(`Proxy-Authorization: Basic ${Buffer.from('user:pass').toString('base64')}`),
        connectHead,
      );
    } finally {
      proxyServer.close();
    }
    console.log('ok - proxy address parsing normalises scheme-less forms and fails invalid ones cleanly');
  } catch (err) {
    console.error('not ok - proxy address parsing');
    console.error(err);
    process.exit(1);
  } finally {
    network.setProxy('');
  }
})();

// Mod-pack loading (issue #118): cloneJson must exist inside detail-panel
// itself; app.js previously injected a wrapper around an undefined global,
// so applyPack threw "cloneJson is not defined" before persisting anything.
test('cloneJson deep-copies pack categories/modOrders and passes nullish through', () => {
  assert.strictEqual(cloneJson(null), null);
  assert.strictEqual(cloneJson(undefined), undefined);
  assert.deepStrictEqual(cloneJson([]), []);
  assert.deepStrictEqual(cloneJson({}), {});
  const categories = [{ id: 'a', name: 'A', mods: ['x.mod'] }];
  const copiedCategories = cloneJson(categories);
  assert.deepStrictEqual(copiedCategories, categories);
  copiedCategories[0].mods.push('y.mod');
  assert.deepStrictEqual(categories[0].mods, ['x.mod'], 'mutating the copy must not touch the pack');
  const modOrders = { a: ['x.mod', 'y.mod'] };
  const copiedOrders = cloneJson(modOrders);
  copiedOrders.a.reverse();
  assert.deepStrictEqual(modOrders.a, ['x.mod', 'y.mod']);
  // Healthy path: primitives round-trip unchanged.
  assert.strictEqual(cloneJson('pack'), 'pack');
  assert.strictEqual(cloneJson(0), 0);
  // Regression guard: the undefined-global injection must not come back.
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
  assert.ok(!appJs.includes('cloneJson: (val) => cloneJson(val)'), 'app.js must not inject cloneJson from an undefined global');
});

// Tag filter must be part of the visible-list decision: board columns hide
// non-matching cards (board.ts createColumn), so Shift-range/Ctrl+A basis
// (getVisibleModsInCategory) and locate-and-select must agree with what is
// rendered, otherwise bulk actions hit invisible mods.
test('tag filter applies to getVisibleModsInCategory and locate clears it for hidden targets', () => {
  const { installStatePersistFeature } = require('../renderer/dist/beep-core.cjs').statePersist;
  const { installDetailPanelFeature } = require('../renderer/dist/beep-core.cjs').detailPanel;
  const prevDoc = global.document;
  const prevWin = global.window;
  const prevRaf = global.requestAnimationFrame;
  const prevSetTimeout = global.setTimeout;
  global.document = {
    documentElement: { lang: '' },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  global.window = {};
  global.requestAnimationFrame = () => 0;
  global.setTimeout = () => 0;
  try {

  const mods = [
    { filename: 'A.mod', category: 'armor', active: true },
    { filename: 'B.mod', category: 'armor', active: true },
    { filename: 'C.mod', category: 'armor', active: true },
  ];
  const modTags = { 'A.mod': ['tag-rose'], 'C.mod': ['tag-rose'] };
  let activeTagFilter = 'tag-rose';
  const noop = () => {};
  const statePersist = installStatePersistFeature({
    getMods: () => mods,
    getSelectedMod: () => null,
    setSelectedMod: noop,
    getSelectedMods: () => new Set(),
    getLastClickedMod: () => null,
    setLastClickedMod: noop,
    getConfig: () => ({}),
    getCategories: () => [{ id: 'armor', order: 0 }],
    setCategories: noop,
    getModCategories: () => ({}),
    setModCategories: noop,
    getModOrders: () => ({ armor: ['A.mod', 'B.mod', 'C.mod'] }),
    setModOrders: noop,
    getModNotes: () => ({}),
    setModNotes: noop,
    getModTagDefs: () => [],
    setModTagDefs: noop,
    getModTags: () => modTags,
    setModTags: noop,
    getActiveTagFilter: () => activeTagFilter,
    getIgnoredMods: () => new Set(),
    setIgnoredMods: noop,
    getAutoIgnoredTools: () => new Set(),
    getDuplicatePrimary: () => ({}),
    getDuplicateAcknowledged: () => ({}),
    getUncategorizedPinned: () => false,
    getPinnedUncatSide: () => 'left',
    getTutorialDismissed: () => true,
    getHideUncatWarning: () => true,
    getVerticalLayout: () => false,
    getMinimizedCategories: () => new Set(),
    getDetailPanelWidth: () => 0,
    getPinnedPanelWidth: () => 0,
    getConflictData: () => null,
    getConflictsStale: () => false,
    setConflictsStale: noop,
    getActiveOnlyFilter: () => false,
    getBoardFilter: () => 'all',
    setBoardFilter: noop,
    getSearchScope: () => 'all',
    getUncategorizedId: () => 'uncategorized',
    getMainScreen: () => null,
    getStatusBar: () => null,
    getContextMenu: () => null,
    getModContextMenu: () => null,
    getTabConflicts: () => null,
    getGlobalSearchInput: () => null,
    isActiveSlot: () => true,
    setModActive: noop,
    findDepMod: () => null,
    getBoardFilterContext: () => ({}),
    updateBoardFilterUI: noop,
    renderConflictsTab: noop,
    profileSnapshot: () => null,
    moveMod: noop,
    hideContextMenu: noop,
    clearDetailBackStack: noop,
    renderColumns: noop,
  });
  // Filter on: only rendered cards are in the selection basis.
  assert.deepStrictEqual(
    statePersist.getVisibleModsInCategory('armor').map((m) => m.filename),
    ['A.mod', 'C.mod'],
  );
  // Healthy path: no tag filter, full category is visible as before.
  activeTagFilter = null;
  assert.deepStrictEqual(
    statePersist.getVisibleModsInCategory('armor').map((m) => m.filename),
    ['A.mod', 'B.mod', 'C.mod'],
  );

  // Locate: a target hidden by the tag filter clears it (same reveal rule
  // as activeOnly/facet/search); a matching target keeps it.
  activeTagFilter = 'tag-rose';
  const detailPanel = installDetailPanelFeature({
    UNCATEGORIZED: 'uncategorized',
    getMods: () => mods,
    getCategories: () => [],
    setCategories: noop,
    getModCategories: () => ({}),
    setModCategories: noop,
    getModOrders: () => ({}),
    setModOrders: noop,
    getModNotes: () => ({}),
    setModNotes: noop,
    getSelectedMod: () => null,
    setSelectedMod: noop,
    setSelectedMods: noop,
    setLastClickedMod: noop,
    getMinimizedCategories: () => new Set(),
    getActiveOnlyFilter: () => false,
    setActiveOnlyFilter: noop,
    getBoardFilter: () => 'all',
    setBoardFilter: noop,
    getSearchScope: () => 'all',
    setSearchScope: noop,
    getIgnoredMods: () => new Set(),
    getModTags: () => modTags,
    getActiveTagFilter: () => activeTagFilter,
    setActiveTagFilter: (id) => { activeTagFilter = id; },
    getBoardFilterContext: () => ({}),
    getVerticalLayout: () => false,
    getColumnsContainer: () => null,
    getDetailPanel: () => null,
    getDetailContent: () => null,
    activePrimaryMods: () => mods,
    clearConflictsState: noop,
    applyCategoriesToMods: noop,
    sanitizeModOrders: noop,
    syncModCategories: noop,
    pushUndo: noop,
    persistConfig: async () => {},
    renderColumns: noop,
    renderConflictsTab: noop,
    updateActiveOnlyBtn: noop,
    updateBoardFilterUI: noop,
    findDepMod: () => undefined,
    isDepInstalled: () => true,
    showInputModal: async () => null,
    showConfirmModal: async () => false,
    setStatus: noop,
  });
  detailPanel.locateAndSelectMod(mods[0], false); // A.mod matches tag-rose
  assert.strictEqual(activeTagFilter, 'tag-rose', 'matching target keeps the tag filter');
  detailPanel.locateAndSelectMod(mods[1], false); // B.mod hidden by tag-rose
  assert.strictEqual(activeTagFilter, null, 'hidden target clears the tag filter');
  } finally {
    if (prevDoc === undefined) delete global.document; else global.document = prevDoc;
    if (prevWin === undefined) delete global.window; else global.window = prevWin;
    if (prevRaf === undefined) delete global.requestAnimationFrame; else global.requestAnimationFrame = prevRaf;
    global.setTimeout = prevSetTimeout;
  }
});

test('modSelectionKey uniquely distinguishes duplicate mods by filePath', () => {
  assert.strictEqual(modSelectionKey(null), '');
  assert.strictEqual(modSelectionKey(undefined), '');
  assert.strictEqual(
    modSelectionKey({ filename: 'a.mod', filePath: 'C:/Mods/a.mod' }),
    'a.mod\0C:/Mods/a.mod',
  );
  assert.notStrictEqual(
    modSelectionKey({ filename: 'dup.mod', filePath: 'C:/Mods/dup.mod' }),
    modSelectionKey({ filename: 'dup.mod', filePath: 'C:/Workshop/123/dup.mod' }),
  );
});

test('buildVisualCategoryOrder respects category order and pinned uncategorized side', () => {
  const cats = [
    { id: 'c2', name: 'B', order: 2 },
    { id: 'c1', name: 'A', order: 0 },
    { id: 'c3', name: 'C', order: 1 },
  ];
  assert.deepStrictEqual(
    buildVisualCategoryOrder(cats, 'uncategorized', false, 'left'),
    ['c1', 'c3', 'c2', 'uncategorized'],
  );
  assert.deepStrictEqual(
    buildVisualCategoryOrder(cats, 'uncategorized', true, 'left'),
    ['uncategorized', 'c1', 'c3', 'c2'],
  );
  assert.deepStrictEqual(
    buildVisualCategoryOrder(cats, 'uncategorized', true, 'right'),
    ['c1', 'c3', 'c2', 'uncategorized'],
  );
});

test('computeKeyboardNavTarget handles empty board, no selection, hidden selection, clamping, skipping empty columns, and shadowed duplicates', () => {
  assert.strictEqual(computeKeyboardNavTarget([], null, 'down'), null);
  assert.strictEqual(
    computeKeyboardNavTarget([{ catId: 'a', mods: [] }, { catId: 'b', mods: [] }], null, 'down'),
    null,
  );

  const dupPrimary = { filename: 'dup.mod', filePath: 'C:/Mods/dup.mod', shadowed: false };
  const dupShadowed = { filename: 'dup.mod', filePath: 'C:/Workshop/dup.mod', shadowed: true };
  const columns = [
    { catId: 'empty0', mods: [] },
    {
      catId: 'c1',
      mods: [
        { filename: 'a.mod', filePath: 'C:/a.mod' },
        dupPrimary,
        dupShadowed,
        { filename: 'd.mod', filePath: 'C:/d.mod' },
      ],
    },
    { catId: 'empty1', mods: [] },
    {
      catId: 'c2',
      mods: [
        { filename: 'x.mod', filePath: 'C:/x.mod' },
        { filename: 'y.mod', filePath: 'C:/y.mod' },
      ],
    },
  ];

  // No selection or hidden selection picks first item of first non-empty column
  const first = computeKeyboardNavTarget(columns, null, 'down');
  assert.strictEqual(first.catId, 'c1');
  assert.strictEqual(first.mod.filename, 'a.mod');
  assert.strictEqual(first.colIndex, 0);
  assert.strictEqual(first.rowIndex, 0);

  const hiddenFallback = computeKeyboardNavTarget(
    columns,
    { filename: 'filtered-out.mod', filePath: 'C:/filtered.mod' },
    'right',
  );
  assert.strictEqual(hiddenFallback.catId, 'c1');
  assert.strictEqual(hiddenFallback.mod.filename, 'a.mod');

  // Up/Down clamp at boundaries
  const upClamped = computeKeyboardNavTarget(columns, columns[1].mods[0], 'up');
  assert.strictEqual(upClamped.mod.filename, 'a.mod');
  assert.strictEqual(upClamped.rowIndex, 0);

  const downClamped = computeKeyboardNavTarget(columns, columns[1].mods[3], 'down');
  assert.strictEqual(downClamped.mod.filename, 'd.mod');
  assert.strictEqual(downClamped.rowIndex, 3);

  // Duplicate copies navigate distinctly by filePath
  const toShadowed = computeKeyboardNavTarget(columns, dupPrimary, 'down');
  assert.strictEqual(toShadowed.mod, dupShadowed);
  assert.strictEqual(toShadowed.rowIndex, 2);

  const pastShadowed = computeKeyboardNavTarget(columns, dupShadowed, 'down');
  assert.strictEqual(pastShadowed.mod.filename, 'd.mod');
  assert.strictEqual(pastShadowed.rowIndex, 3);

  // Home / End jump to first / last in current column
  const toEnd = computeKeyboardNavTarget(columns, dupPrimary, 'end');
  assert.strictEqual(toEnd.mod.filename, 'd.mod');
  assert.strictEqual(toEnd.rowIndex, 3);
  const toHome = computeKeyboardNavTarget(columns, dupShadowed, 'home');
  assert.strictEqual(toHome.mod.filename, 'a.mod');
  assert.strictEqual(toHome.rowIndex, 0);

  // Right skips empty1 and clamps row index (row 3 -> row 1 in c2 of length 2)
  const rightClamped = computeKeyboardNavTarget(columns, columns[1].mods[3], 'right');
  assert.strictEqual(rightClamped.catId, 'c2');
  assert.strictEqual(rightClamped.mod.filename, 'y.mod');
  assert.strictEqual(rightClamped.colIndex, 1);
  assert.strictEqual(rightClamped.rowIndex, 1);

  // Right at rightmost column clamps
  const rightEdge = computeKeyboardNavTarget(columns, columns[3].mods[1], 'right');
  assert.strictEqual(rightEdge.catId, 'c2');
  assert.strictEqual(rightEdge.mod.filename, 'y.mod');

  // Left skips empty1 and preserves row index
  const leftBack = computeKeyboardNavTarget(columns, columns[3].mods[1], 'left');
  assert.strictEqual(leftBack.catId, 'c1');
  assert.strictEqual(leftBack.mod, dupPrimary);
  assert.strictEqual(leftBack.rowIndex, 1);

  // Left at leftmost column clamps
  const leftEdge = computeKeyboardNavTarget(columns, columns[1].mods[1], 'left');
  assert.strictEqual(leftEdge.catId, 'c1');
  assert.strictEqual(leftEdge.mod, dupPrimary);
});

test('classifyBoardKeydown guards inputs, modals, menus, buttons, and card checkboxes accurately', () => {
  const base = {
    mainHidden: false,
    modalOpen: false,
    overlayMenuOpen: false,
    tagName: 'BODY',
    isCardCheckbox: false,
    isContentEditable: false,
    role: null,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  };

  // Normal board actions
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowDown' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowUp' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowLeft' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowRight' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'Home' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'End' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowDown', shiftKey: true }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'Home', shiftKey: true }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowLeft', shiftKey: true }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowRight', shiftKey: true }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: ' ' }), 'toggle-active');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'Enter' }), 'toggle-active');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'a', ctrlKey: true }), 'select-all');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'Escape' }), 'escape');

  // Blocked when main screen hidden or modal open
  assert.strictEqual(classifyBoardKeydown({ ...base, mainHidden: true, key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, modalOpen: true, key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, modalOpen: true, key: 'Enter' }), 'none');

  // Open overlay menu blocks nav/toggle/select-all but still allows Escape
  assert.strictEqual(classifyBoardKeydown({ ...base, overlayMenuOpen: true, key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, overlayMenuOpen: true, key: 'Enter' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, overlayMenuOpen: true, key: 'Escape' }), 'escape');

  // Text inputs, textareas, selects, contentEditable are never hijacked
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'text', key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'text', key: 'Enter' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'TEXTAREA', key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'SELECT', key: 'ArrowDown' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'DIV', isContentEditable: true, key: 'Enter' }), 'none');

  // Focused card checkbox: arrows nav, Enter toggles, Space deferred to native checkbox (no double toggle)
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'checkbox', isCardCheckbox: true, key: 'ArrowDown' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'checkbox', isCardCheckbox: true, key: 'ArrowRight' }), 'nav');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'checkbox', isCardCheckbox: true, key: 'Enter' }), 'toggle-active');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'checkbox', isCardCheckbox: true, key: ' ' }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, tagName: 'INPUT', inputType: 'checkbox', isCardCheckbox: true, key: 'Escape' }), 'escape');

  // Buttons, links, role=button/tab/menuitem do not have Space/Enter hijacked, but arrows can still navigate
  for (const overrides of [
    { tagName: 'BUTTON' },
    { tagName: 'A' },
    { tagName: 'SPAN', role: 'button' },
    { tagName: 'BUTTON', role: 'tab' },
    { tagName: 'DIV', role: 'menuitem' },
  ]) {
    assert.strictEqual(classifyBoardKeydown({ ...base, ...overrides, key: ' ' }), 'none');
    assert.strictEqual(classifyBoardKeydown({ ...base, ...overrides, key: 'Enter' }), 'none');
  }

  // Modifier keys reject nav / toggle
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowDown', altKey: true }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'ArrowDown', ctrlKey: true }), 'none');
  assert.strictEqual(classifyBoardKeydown({ ...base, key: 'Enter', shiftKey: true }), 'none');
});
