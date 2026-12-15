// Pure multi-select and column/mod context-menu helpers shared by renderer/app.js
// and Node verification tests.

(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.BeepSelection = exportsObj;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function computeShiftRange(visibleFilenames, anchorFilename, targetFilename, currentSelected, additive) {
    const list = Array.isArray(visibleFilenames) ? visibleFilenames : [];
    const base = new Set(currentSelected || []);
    const targetIdx = list.indexOf(targetFilename);
    if (targetIdx < 0) return base;

    const next = additive ? new Set(base) : new Set();
    const anchorIdx = anchorFilename ? list.indexOf(anchorFilename) : -1;
    if (anchorIdx < 0) {
      next.add(targetFilename);
      return next;
    }

    const lo = Math.min(anchorIdx, targetIdx);
    const hi = Math.max(anchorIdx, targetIdx);
    for (let i = lo; i <= hi; i++) {
      next.add(list[i]);
    }
    return next;
  }

  function toggleCtrlSelection(currentSelected, targetFilename, currentPrimaryFilename) {
    const next = new Set(currentSelected || []);
    let primary = currentPrimaryFilename || null;

    if (next.has(targetFilename)) {
      next.delete(targetFilename);
      if (primary === targetFilename) {
        const remaining = [...next];
        primary = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }
    } else {
      next.add(targetFilename);
      primary = targetFilename;
    }

    return { selected: next, primaryFilename: primary };
  }

  function dedupePrimaryMods(modsList) {
    const list = Array.isArray(modsList) ? modsList : [];
    const byFilename = new Map();
    const order = [];

    for (const m of list) {
      if (!m || !m.filename) continue;
      if (!byFilename.has(m.filename)) {
        byFilename.set(m.filename, m);
        order.push(m.filename);
      } else if (byFilename.get(m.filename).shadowed && !m.shadowed) {
        byFilename.set(m.filename, m);
      }
    }

    return order.map((fn) => byFilename.get(fn));
  }

  function decideBulkToggleTarget(selectedPrimaryMods) {
    const toggleable = dedupePrimaryMods(selectedPrimaryMods).filter((m) => !m.shadowed);
    if (toggleable.length === 0) return null;
    return toggleable.some((m) => !m.active);
  }

  function applyBulkActiveState(allMods, targetFilenames, turnOn) {
    const list = Array.isArray(allMods) ? allMods : [];
    const targetSet = new Set(targetFilenames || []);
    const primaryTargets = dedupePrimaryMods(list.filter((m) => targetSet.has(m.filename)));

    let changedCount = 0;
    for (const m of primaryTargets) {
      if (!m.shadowed && Boolean(m.active) !== Boolean(turnOn)) {
        changedCount++;
      }
    }

    for (const m of list) {
      if (m && targetSet.has(m.filename)) {
        m.active = Boolean(turnOn);
      }
    }

    return { changedCount };
  }

  function getColumnMenuVisibility(catId, uncategorizedId) {
    const uncat = uncategorizedId || 'uncategorized';
    const isUncat = catId === uncat;
    return {
      rename: !isUncat,
      color: !isUncat,
      enableAll: true,
      disableAll: true,
      selectAll: true,
      quickSort: isUncat,
      moveEarlier: !isUncat,
      moveLater: !isUncat,
      deleteCat: !isUncat,
      showCatSeparators: !isUncat,
    };
  }

  function getModMenuState(bulkMods) {
    const list = dedupePrimaryMods(bulkMods);
    const toggleable = list.filter((m) => !m.shadowed);
    const inactiveCount = toggleable.filter((m) => !m.active).length;
    const activeCount = toggleable.filter((m) => m.active).length;
    const isBulk = list.length > 1;
    return {
      count: list.length,
      isBulk,
      showEnable: inactiveCount > 0,
      enableCount: inactiveCount,
      showDisable: activeCount > 0,
      disableCount: activeCount,
      showSingleActions: !isBulk,
      showClearSelection: isBulk,
    };
  }

  function arraysEqual(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function orderFilenamesByGlobalOrder(filenames, globalOrderList) {
    const raw = Array.isArray(filenames) ? filenames.filter(Boolean) : [...(filenames || [])].filter(Boolean);
    const order = Array.isArray(globalOrderList) ? globalOrderList : [];
    const indexMap = new Map();
    for (let i = 0; i < order.length; i += 1) {
      if (!indexMap.has(order[i])) indexMap.set(order[i], i);
    }
    const seen = new Set();
    const deduped = [];
    for (let i = 0; i < raw.length; i += 1) {
      const fn = raw[i];
      if (!seen.has(fn)) {
        seen.add(fn);
        deduped.push({ fn, fallback: i });
      }
    }
    deduped.sort((x, y) => {
      const xi = indexMap.has(x.fn) ? indexMap.get(x.fn) : Number.MAX_SAFE_INTEGER;
      const yi = indexMap.has(y.fn) ? indexMap.get(y.fn) : Number.MAX_SAFE_INTEGER;
      if (xi !== yi) return xi - yi;
      return x.fallback - y.fallback;
    });
    return deduped.map((item) => item.fn);
  }

  function computeSendToInsertion(globalList, movingFilename, targetPosition1Based) {
    const list = Array.isArray(globalList) ? globalList : [];
    if (list.length === 0) {
      return { ok: false, empty: true, targetCategory: null, insertBeforeFilename: null };
    }
    const pos = Number(targetPosition1Based);
    if (!Number.isFinite(pos)) {
      return { ok: false, empty: false, targetCategory: null, insertBeforeFilename: null };
    }
    const withoutMod = list.filter((entry) => entry && entry.filename !== movingFilename);
    if (withoutMod.length === 0) {
      return {
        ok: true,
        empty: false,
        targetCategory: list[0].category,
        insertBeforeFilename: null,
      };
    }
    const clampedPos = Math.max(1, Math.min(Math.floor(pos), list.length));
    const targetIdx = Math.min(clampedPos - 1, withoutMod.length);
    if (targetIdx < withoutMod.length) {
      return {
        ok: true,
        empty: false,
        targetCategory: withoutMod[targetIdx].category,
        insertBeforeFilename: withoutMod[targetIdx].filename,
      };
    }
    return {
      ok: true,
      empty: false,
      targetCategory: withoutMod[withoutMod.length - 1].category,
      insertBeforeFilename: null,
    };
  }

  function computeImportedDiffActiveRemovals(currentMods, importedFilenameSet, replaceActiveMode) {
    if (!replaceActiveMode) return [];
    const keepSet = importedFilenameSet instanceof Set
      ? importedFilenameSet
      : new Set(importedFilenameSet || []);
    const primary = dedupePrimaryMods(currentMods);
    return primary
      .filter((m) => m.active && !m.shadowed && !keepSet.has(m.filename))
      .map((m) => m.filename);
  }

  function modMatchesQuery(mod, rawQuery, modNotesMap, scope = 'all') {
    const query = String(rawQuery || '').trim().toLowerCase();
    if (!query) return true;
    if (!mod) return false;
    const note = modNotesMap && mod.filename ? (modNotesMap[mod.filename] || '') : '';
    const mode = scope || 'all';
    if (mode === 'name') {
      return String(mod.displayName || '').toLowerCase().includes(query);
    }
    if (mode === 'filename') {
      return String(mod.filename || '').toLowerCase().includes(query);
    }
    if (mode === 'author') {
      return String(mod.author || '').toLowerCase().includes(query);
    }
    if (mode === 'note') {
      return String(note).toLowerCase().includes(query);
    }
    const haystack = `${mod.displayName || ''} ${mod.filename || ''} ${mod.author || ''} ${note}`.toLowerCase();
    return haystack.includes(query);
  }

  function modMatchesFacet(mod, facet, ctx) {
    if (!mod) return false;
    const mode = facet || 'all';
    const isIgnored = Boolean(ctx?.ignoredMods && ctx.ignoredMods.has(mod.filename));
    if (mode === 'ignored') return isIgnored;
    if (isIgnored) return false;
    if (mode === 'all') return true;
    if (mode === 'has-note') {
      return Boolean(ctx?.modNotes && String(ctx.modNotes[mod.filename] || '').trim());
    }
    if (mode === 'inactive') return !mod.active;
    if (mode === 'steam') return mod.source === 'steam';
    if (mode === 'local') return mod.source !== 'steam';
    if (mode === 'dep-issues') {
      return Boolean(ctx?.depIssueFilenames && ctx.depIssueFilenames.has(mod.filename));
    }
    if (mode === 'conflicts') {
      return Boolean(ctx?.conflictFilenames && ctx.conflictFilenames.has(mod.filename));
    }
    if (mode === 'updated') {
      if (mod.source !== 'steam' || !ctx?.updatedWorkshopIds || !ctx?.getWorkshopId) return false;
      const wid = ctx.getWorkshopId(mod);
      return Boolean(wid && ctx.updatedWorkshopIds.has(wid));
    }
    return true;
  }

  // Dependency names in a .mod header are filenames (e.g. "Lib.mod"), but
  // some mods list a bare name ("Hats"). An exact filename match must win
  // over a substring match: "Lib.mod" is also a substring of "MyLib.mod",
  // and resolving to the latter reports a disabled dependency as satisfied,
  // enables an unrelated mod, and adds a wrong load-order edge. The
  // substring pool is only a fallback when no exact filename exists.
  function dependencyPool(modList, dep) {
    const depLower = String(dep || '').trim().toLowerCase();
    if (!depLower || !Array.isArray(modList)) return [];
    const exact = modList.filter(
      (m) => String(m.filename || '').toLowerCase() === depLower,
    );
    if (exact.length > 0) return exact;
    return modList.filter(
      (m) => String(m.filename || '').toLowerCase().includes(depLower),
    );
  }

  function resolveDependencyMod(modList, dep, isActiveSlot) {
    const pool = dependencyPool(modList, dep);
    if (pool.length === 0) return null;
    const active = typeof isActiveSlot === 'function'
      ? isActiveSlot
      : (m) => Boolean(m.active) && !m.shadowed;
    // Prefer the copy that is actually enabled/loaded when duplicated.
    return pool.find((m) => active(m)) || pool.find((m) => !m.shadowed) || pool[0];
  }

  return {
    computeShiftRange,
    toggleCtrlSelection,
    dedupePrimaryMods,
    decideBulkToggleTarget,
    applyBulkActiveState,
    getColumnMenuVisibility,
    getModMenuState,
    arraysEqual,
    orderFilenamesByGlobalOrder,
    computeSendToInsertion,
    computeImportedDiffActiveRemovals,
    modMatchesQuery,
    modMatchesFacet,
    dependencyPool,
    resolveDependencyMod,
  };
}));
