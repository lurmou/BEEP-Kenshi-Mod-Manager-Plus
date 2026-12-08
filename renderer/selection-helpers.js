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

  return {
    computeShiftRange,
    toggleCtrlSelection,
    dedupePrimaryMods,
    decideBulkToggleTarget,
    applyBulkActiveState,
    getColumnMenuVisibility,
    getModMenuState,
  };
}));
