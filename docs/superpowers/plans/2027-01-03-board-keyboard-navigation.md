# Board Keyboard Navigation & Toggle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add full keyboard navigation (`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Home`/`End`, plus `Shift` range selection), keep-in-view auto-scrolling, and `Space`/`Enter` active-state toggling across all mod board columns.

**Architecture:** Extract all pure navigation order, target resolution, and keydown guard logic into `renderer/src/lib/selection.ts` with headless unit tests in `tools/test-selection.js`. Add lightweight in-place selection/conflict visual updates and minimal keep-in-view scrolling in `renderer/src/features/board.ts` (avoiding full DOM teardown on arrow key repeat), debounce `modpageView` loads during keyboard repeat in `renderer/src/features/detail-panel.ts`, and wire the unified keyboard handler in `renderer/src/features/state-persist.ts` and `renderer/app.js`.

**Tech Stack:** TypeScript (Vite library bundle to `renderer/dist/beep-core.{js,cjs}`), vanilla DOM/CSS, Node `assert` test runner (`tools/test-selection.js`).

**Spec:** `docs/superpowers/specs/2027-01-03-board-keyboard-navigation-design.md`

## Global Constraints

- Renderer pure logic without DOM dependencies belongs in `renderer/src/lib/selection.ts` and is tested in `tools/test-selection.js` (per `AGENTS.md`).
- No new user-facing locale strings are introduced in this feature; `node tools/check-locales.js` must remain green.
- `npm run typecheck`, `npm run build:ui`, `node tools/test-selection.js`, and `node tools/check-locales.js` must all pass before completion.
- Tauri is the product; do not modify legacy Electron backend files (`main.js`, `preload.js`, `lib/`, `worker/`).

## Review Focus

- Clicking a card's `<input type="checkbox">` and immediately pressing `ArrowDown` or `Enter` must work instead of being swallowed by the `HTMLInputElement` guard, while pressing `Space` on a focused card checkbox must not double-toggle.
- Duplicate mods sharing a `filename` (one primary, one `shadowed`) must highlight and navigate distinctly via `(filename, filePath)` without jumping back to the primary copy.
- When `activeTagFilter` is active, `getVisibleModsInCategory()` must match the rendered cards so keyboard navigation never lands on a filtered-out mod.
- In-place conflict highlight updates (`syncSelectionVisuals`) must preserve dependency warning tooltips stored on `.mod-card` (`dataset.depTitle`) rather than wiping them.
- Open overlays (`.dynamic-modal-overlay`, `.dropdown:not(.hidden)`, `#board-filter-popover:not(.hidden)`, `#uncat-warning-popover:not(.hidden)`, context menus) and focused `<button>`/`<a>`/`[role="button"]` controls must not have `Space`, `Enter`, or arrow keys hijacked by the board.

---

### Task 1: Pure Keyboard Navigation & Keydown Guard Helpers

**Files:**
- Modify: `renderer/src/lib/selection.ts`
- Test: `tools/test-selection.js`

**Interfaces:**
- Consumes: `CategoryItem`, `ModItem` from `renderer/src/lib/types.ts`
- Produces (exported from `renderer/src/lib/selection.ts` and re-exported via `renderer/selection-helpers.js`):
  - `export type KeyboardNavDirection = 'up' | 'down' | 'left' | 'right' | 'home' | 'end';`
  - `export interface BoardNavColumn<T extends ModItem = ModItem> { catId: string; mods: T[]; }`
  - `export interface KeyboardNavResult<T extends ModItem = ModItem> { catId: string; mod: T; colIndex: number; rowIndex: number; }`
  - `export interface KeyboardGuardContext { mainHidden: boolean; modalOpen: boolean; overlayMenuOpen: boolean; tagName: string; inputType?: string; isCardCheckbox?: boolean; isContentEditable?: boolean; role?: string | null; key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; }`
  - `export type BoardKeyAction = 'none' | 'escape' | 'select-all' | 'toggle-active' | 'nav';`
  - `export function modSelectionKey(mod: Pick<ModItem, 'filename' | 'filePath'> | null | undefined): string`
  - `export function buildVisualCategoryOrder(categories: readonly CategoryItem[], uncategorizedId: string, uncategorizedPinned: boolean, pinnedUncatSide: string): string[]`
  - `export function computeKeyboardNavTarget<T extends ModItem>(columns: readonly BoardNavColumn<T>[], currentMod: Pick<ModItem, 'filename' | 'filePath'> | null | undefined, direction: KeyboardNavDirection): KeyboardNavResult<T> | null`
  - `export function classifyBoardKeydown(ctx: KeyboardGuardContext): BoardKeyAction`

- [ ] **Step 1: Write failing tests in `tools/test-selection.js`**

Add imports for `modSelectionKey`, `buildVisualCategoryOrder`, `computeKeyboardNavTarget`, and `classifyBoardKeydown` from `../renderer/selection-helpers.js`, and add tests covering:
1. `buildVisualCategoryOrder`: sorts by `order`, appends uncategorized when unpinned, prepends when pinned left, appends when pinned right.
2. `computeKeyboardNavTarget`:
   - returns `null` when all columns are empty
   - selects `(0, 0)` of first non-empty column when `currentMod` is `null` or hidden/missing
   - `up`/`down` move within column and clamp at `0` and `len - 1`
   - `home`/`end` jump to `0` and `len - 1`
   - `left`/`right` skip empty columns, clamp at first/last non-empty column, and clamp row index to target column length
   - distinguishes shadowed duplicate copies sharing `filename` via `filePath` (`modSelectionKey`)
3. `classifyBoardKeydown`:
   - blocks everything when `mainHidden` or `modalOpen`
   - blocks non-checkbox `<input>`, `<textarea>`, `<select>`, `isContentEditable`
   - on card checkbox (`isCardCheckbox: true`): allows `ArrowDown`/`Enter` (`'nav'`/`'toggle-active'`), returns `'none'` for `Space` (no double-toggle)
   - blocks `'nav'` and `'toggle-active'` when `overlayMenuOpen` is true, while allowing `'escape'`
   - blocks `'toggle-active'` (`Space`/`Enter`) on `BUTTON`, `A`, `role="button"`, `role="tab"`, `role="menuitem"`, allows `'nav'` and `'toggle-active'` on `BODY`/`DIV`
   - rejects `Shift + ArrowLeft`/`ArrowRight` (`'none'`), allows `Shift + ArrowUp`/`ArrowDown`/`Home`/`End` (`'nav'`)

- [ ] **Step 2: Build UI bundle and run `tools/test-selection.js` to verify tests fail**

Run: `npm run build:ui && node tools/test-selection.js`
Expected: FAIL because the new helper functions are not yet exported.

- [ ] **Step 3: Implement the pure helpers in `renderer/src/lib/selection.ts`**

Add the exported types and four functions (`modSelectionKey`, `buildVisualCategoryOrder`, `computeKeyboardNavTarget`, `classifyBoardKeydown`) matching the exact signatures above.

- [ ] **Step 4: Run typecheck, build, and tests to verify Task 1 passes**

Run: `npm run typecheck && npm run build:ui && node tools/test-selection.js`
Expected: PASS with all new assertions green.

---

### Task 2: Lightweight Selection Sync, Auto-Scroll & Modpage Debounce

**Files:**
- Modify: `renderer/src/features/board.ts`
- Modify: `renderer/src/features/detail-panel.ts`

**Interfaces:**
- Consumes: `modSelectionKey` (or exact `(filename, filePath)` comparison), `ModItem`
- Produces:
  - `BoardController.syncSelectionVisuals: (opts?: { deferModpage?: boolean }) => void`
  - `BoardController.scrollSelectedCardIntoView: (targetMod?: ModItem | null) => void`
  - `DetailPanelController.updateDetailPanel: (opts?: { deferModpage?: boolean }) => void`
  - `DetailPanelController.syncModpageState: (opts?: { deferModpage?: boolean }) => void`

- [ ] **Step 1: Add `deferModpage` debounce to `renderer/src/features/detail-panel.ts`**

In `installDetailPanelFeature`:
- Track a `modpageLoadTimer: ReturnType<typeof setTimeout> | null = null`.
- Update `syncModpageState(opts?: { deferModpage?: boolean })` and `updateDetailPanel(opts?: { deferModpage?: boolean })`:
  - Cancel any pending `modpageLoadTimer`.
  - When `modpageActive && selectedMod?.url && opts?.deferModpage`, schedule assigning `modpageView.src = selectedMod.url` after `150ms` (re-checking that `deps.getSelectedMod()?.url === selectedMod.url` and `tabModpage` is still active when the timer fires).
  - Otherwise assign immediately as before.

- [ ] **Step 2: Update `createModCard` and add `syncSelectionVisuals` & `scrollSelectedCardIntoView` in `renderer/src/features/board.ts`**

In `installBoardFeature`:
- In `createModCard`:
  - Set `card.dataset.filepath = mod.filePath || ''`.
  - Store dependency warning text in `card.dataset.depTitle = problems.join('\n')` when `problems.length > 0`.
  - In checkbox `change` listener, call `cb.blur()` so mouse-toggled checkboxes do not trap keyboard focus.
  - In card `click` listener, if `document.activeElement instanceof HTMLElement` and it is a `BUTTON` or `.card-checkbox input`, call `document.activeElement.blur()`.
- Add `syncSelectionVisuals(opts?: { deferModpage?: boolean })`:
  - For every `.mod-card`, update `.selected` using `(filename, filepath)` matching the exact logic in `createModCard`.
  - Refresh `.conflict-highlight-green`, `.conflict-highlight-red`, `.conflict-highlight-yellow` based on `deps.getConflictData()` and `selectedMod`, reconstructing `card.title = [conflictTitle, card.dataset.depTitle || ''].filter(Boolean).join('\n')`.
  - Call `deps.clearDetailBackStack()`, `deps.updateDetailPanel(opts)`, `if (deps.getTabConflicts()?.classList.contains('active')) deps.renderConflictsTab()`, `deps.updateConflictsTabBadge()`.
- Add `scrollSelectedCardIntoView(targetMod?: ModItem | null)`:
  - Locate the target `.mod-card` by exact `dataset.filename` + `dataset.filepath` (falling back to non-shadowed match for `filename`, then first match).
  - Implement keep-in-view scrolling with `MARGIN = 10`:
    - Horizontal mode (`!deps.getVerticalLayout()`): if `col` is inside `columnsContainer`, minimally adjust `columnsContainer.scrollLeft` to keep `col` in view; then minimally adjust `modsList.scrollTop` to keep `card` in view.
    - Vertical mode (`deps.getVerticalLayout()`): if `card` is inside `#pinned-uncat-panel`, minimally adjust `modsList.scrollTop`; else minimally adjust `columnsContainer.scrollTop`.
  - Schedule one `requestAnimationFrame` correction pass (only adjusting if the card is still outside the viewport after `content-visibility: auto` resolves intrinsic size).
- Expose `syncSelectionVisuals` and `scrollSelectedCardIntoView` on the returned `BoardController`, and update `BoardFeatureDeps.updateDetailPanel` signature to `(opts?: { deferModpage?: boolean }) => void`.

- [ ] **Step 3: Run typecheck & build**

Run: `npm run typecheck && npm run build:ui`
Expected: PASS with zero TypeScript errors.

---

### Task 3: Unified Board Keyboard Handler, Tag Filter Parity & Wiring

**Files:**
- Modify: `renderer/src/features/state-persist.ts`
- Modify: `renderer/app.js`

**Interfaces:**
- Consumes: `buildVisualCategoryOrder`, `classifyBoardKeydown`, `computeKeyboardNavTarget`, `computeShiftRange`, `modMatchesTag` from `renderer/src/lib/selection.ts`; `syncSelectionVisuals`, `scrollSelectedCardIntoView` from `BoardController`
- Produces:
  - `StatePersistController.navigateSelectionByKey: (direction: KeyboardNavDirection, extendRange?: boolean) => boolean`

- [ ] **Step 1: Fix `getVisibleModsInCategory` tag filter parity in `renderer/src/features/state-persist.ts`**

- Add optional `getActiveTagFilter?: () => string | null`, `syncSelectionVisuals?: (opts?: { deferModpage?: boolean }) => void`, `scrollSelectedCardIntoView?: (mod?: ModItem | null) => void` to `StatePersistDeps`.
- In `getVisibleModsInCategory(catId)`, after facet filtering, filter by `activeTagFilter` using `modMatchesTag(m, activeTagFilter, deps.getModTags())`.

- [ ] **Step 2: Implement `navigateSelectionByKey` and upgrade `keydown` listener in `renderer/src/features/state-persist.ts`**

- Implement `navigateSelectionByKey(direction: KeyboardNavDirection, extendRange = false): boolean`:
  - Build ordered visible category IDs via `buildVisualCategoryOrder(deps.getCategories(), deps.getUncategorizedId(), deps.getUncategorizedPinned(), deps.getPinnedUncatSide())`.
  - Exclude collapsed categories (`deps.getMinimizedCategories().has(catId)`).
  - Map to `{ catId, mods: getVisibleModsInCategory(catId) }`.
  - Call `computeKeyboardNavTarget(columns, deps.getSelectedMod(), direction)`. If `null`, return `false`.
  - If `extendRange` (`Shift + ArrowUp/ArrowDown/Home/End`) and `deps.getLastClickedMod()` is in `target.catId`'s visible filenames:
    - Use `computeShiftRange` to replace `selectedMods` (preserving `lastClickedMod` anchor), and set `selectedMod = target.mod`.
  - Otherwise:
    - Clear `selectedMods`, add `target.mod.filename`, set `selectedMod = target.mod`, `lastClickedMod = target.mod`.
  - Call `deps.syncSelectionVisuals ? deps.syncSelectionVisuals({ deferModpage: true }) : deps.renderColumns()`.
  - Call `deps.scrollSelectedCardIntoView?.(target.mod)`.
  - Return `true`.
- Refactor the `document.addEventListener('keydown', ...)` handler in `state-persist.ts` to compute `KeyboardGuardContext` and dispatch via `classifyBoardKeydown`:
  - `modalOpen`: `Boolean(document.querySelector('.modal-overlay:not(.hidden), .dynamic-modal-overlay'))`.
  - `overlayMenuOpen`: checks `#context-menu:not(.hidden)`, `#mod-context-menu:not(.hidden)`, `.dropdown:not(.hidden)`, `#board-filter-popover:not(.hidden)`, `#uncat-warning-popover:not(.hidden)`.
  - `isCardCheckbox`: `target instanceof HTMLInputElement && target.type === 'checkbox' && Boolean(target.closest('.card-checkbox'))`.
  - On `'nav'`: if `target instanceof HTMLInputElement` (card checkbox), call `target.blur()`; `e.preventDefault()`; map `e.key` to `KeyboardNavDirection` and call `navigateSelectionByKey(dir, Boolean(e.shiftKey))`.
  - On `'toggle-active'`: if `deps.getSelectedMods().size > 0`, `e.preventDefault()`, call `toggleSelectedModsActive()`, and schedule `requestAnimationFrame(() => deps.scrollSelectedCardIntoView?.())`.

- [ ] **Step 3: Wire new callbacks in `renderer/app.js`**

- Pass `syncSelectionVisuals: (opts) => boardController.syncSelectionVisuals(opts)` and `scrollSelectedCardIntoView: (mod) => boardController.scrollSelectedCardIntoView(mod)` into `installStatePersistFeature`.
- Update `updateDetailPanel(opts)` wrapper to forward `opts` to `detailPanelController.updateDetailPanel(opts)` and update `boardController` wiring `updateDetailPanel: (opts) => updateDetailPanel(opts)`.

- [ ] **Step 4: Run full frontend verification gate**

Run:
```powershell
npm run typecheck
npm run build:ui
node tools/test-selection.js
node tools/check-locales.js
```
Expected: All four commands exit 0 with zero errors or warnings.

- [ ] **Step 5: Manual verification in Tauri dev window**

Verify against a test Kenshi installation:
1. Horizontal layout: `ArrowUp`/`ArrowDown` moves selection and minimally auto-scrolls `.column-mods`; `ArrowLeft`/`ArrowRight` skips empty/collapsed columns and scrolls `#category-columns` horizontally.
2. Vertical layout: `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` keep selected card visible inside `#category-columns`.
3. Pinned Uncategorized (left & right sides): `ArrowLeft`/`ArrowRight` follow visual screen order into/out of `#pinned-uncat-panel`.
4. `Home`/`End` and `Shift + ArrowUp/ArrowDown` extend range selection properly.
5. `Space` and `Enter` toggle single and multi-selected mods, respect `shadowed`/`ignored`, and undo cleanly with `Ctrl+Z`.
6. Clicking a card checkbox and pressing `ArrowDown` + `Enter` works smoothly; pressing `Space` on a focused checkbox toggles once (not twice).
7. Search bar, notes textarea, modals, dropdowns, filter popover, and context menus are never hijacked.
