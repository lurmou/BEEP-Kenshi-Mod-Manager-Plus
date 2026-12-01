# Health Center and Load-Order Backups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a health center (duplicates, missing dependencies, unlinked Workshop mods, parse failures, conflict summary) and rotating `mods.cfg` backups with restore.

**Architecture:** Backup/restore and parse-error flags live in Rust (`commands.rs`, `mods.rs`); health data is derived in the renderer from the existing `mods`, `linkedMods` and `conflictData` state. UI reuses existing modal and toolbar patterns.

**Tech Stack:** Tauri 2 / Rust, vanilla JS renderer, JSON locales.

**Spec:** `docs/superpowers/specs/2026-12-01-health-center-and-backups-design.md`

## Global Constraints

- Do not write to the real game directory during tests; use a temp directory.
- Keep the existing `data/mods.cfg.backup` file for compatibility.
- Backup only when content changes; keep at most 10 `mods.cfg.bak-<epochMillis>` files.
- Restore accepts only `mods.cfg.backup` or `mods.cfg.bak-<digits>`; reject path separators.
- Health badge excludes conflict counts.
- New UI strings must exist in `en.json` and `zh.json` (other locales fall back to English).

## Review Focus

- Saving when `data/` is read-only: save must still report a clear error, not silently succeed.
- Saving identical content repeatedly: must not rotate away useful backups.
- A `mods.cfg` containing CRLF vs LF: backups preserve bytes exactly.
- Duplicate filenames: missing-dependency counts must not double-count shadowed copies.
- Restoring a backup while the game is running: no special handling, but the restored file must be complete (copy then replace).

---

### Task 1: Rust backup engine, commands, and parse-error flag

**Files:**
- Modify: `src-tauri/src/commands.rs` (backup helpers + commands)
- Modify: `src-tauri/src/main.rs` (register commands)
- Modify: `src-tauri/src/mods.rs` (`parseError` flag)
- Test: `src-tauri/src/commands.rs` (`#[cfg(test)]`)

**Interfaces:**
- Produces:
  - `save_load_order(game_path: String, active_mod_filenames: Vec<String>) -> Value` returns `{ success, error?, backupError? }`.
  - `list_load_order_backups(game_path: String) -> Value` returns `{ backups: [{ name, modifiedMs, size }] }`.
  - `restore_load_order_backup(game_path: String, name: String) -> Value` returns `{ success, error? }`.
  - Discovery entries gain `"parseError": true` when the `.mod` header cannot be parsed.

- [ ] **Step 1: Write failing tests** for a pure helper `write_load_order(data_dir: &Path, content: &str) -> Result<(), String>` in `commands.rs`:
  - saving different content twice leaves the first content in `mods.cfg.bak-*` and `mods.cfg.backup`;
  - saving identical content twice creates no additional backup;
  - more than 10 backups prunes the oldest;
  - `restore_load_order_backup` restores bytes and backs up the current file;
  - names containing `/` or `..` are rejected.
- [ ] **Step 2: Run** `cargo test -p beep-kenshi-mod-manager-plus` and confirm the tests fail to compile/fail.
- [ ] **Step 3: Implement** the helpers, commands, registration and the `parseError` flag.
- [ ] **Step 4: Run** `cargo test` again; all pass.
- [ ] **Step 5: Commit** (`1.4: back up load order and expose parse failures`).

### Task 2: Health data, toolbar button, modal and locate

**Files:**
- Modify: `renderer/index.html` (health button, `#health-modal`)
- Modify: `renderer/app.js` (`computeHealth`, `updateHealthBadge`, `renderHealthModal`, `focusModByFilename`, missing-dependency detail)
- Modify: `renderer/style.css`
- Modify: `renderer/locales/en.json`, `renderer/locales/zh.json`

**Interfaces:**
- Consumes: `mods` (`duplicateGroup`, `shadowed`, `parseError`), `linkedMods`, `conflictData`, `isActiveSlot`, `useDuplicateCopy`, `runConflictCheck`.
- Produces: `computeHealth(): { duplicates, missingDeps, unlinked, parseErrors, conflicts }`, `updateHealthBadge()`, `openHealthModal()`.

- [ ] **Step 1: Add locale keys** for the button, sections, actions and empty states.
- [ ] **Step 2: Add the toolbar button and modal skeleton** with section containers.
- [ ] **Step 3: Implement `computeHealth()` and render sections**; call `updateHealthBadge()` at the end of `renderColumns()` and after conflict scans.
- [ ] **Step 4: Implement locate and actions** (switch duplicate copy, enable dependency, link all, view/scan conflicts).
- [ ] **Step 5: Verify in the running app** (read-only): badge count, sections, locate, keyboard.
- [ ] **Step 6: Commit.**

### Task 3: Restore UI

**Files:**
- Modify: `renderer/index.html` (menu item, `#restore-modal`)
- Modify: `renderer/app.js`
- Modify: `renderer/tauri-adapter.js`
- Modify: `renderer/locales/en.json`, `renderer/locales/zh.json`
- Modify: `renderer/style.css`

**Interfaces:**
- Consumes: `window.api.listLoadOrderBackups({ gamePath })`, `window.api.restoreLoadOrderBackup({ gamePath, name })`.
- Produces: menu entry `#restore-backup-btn`, modal `#restore-modal`.

- [ ] **Step 1: Add adapter methods and locale keys.**
- [ ] **Step 2: Build the modal list** with formatted time/size and a confirm-gated restore action.
- [ ] **Step 3: After restore**, call `loadMods()` and show success/error.
- [ ] **Step 4: Verify with a temp game path via CDP** (list + restore), then open the real modal read-only.
- [ ] **Step 5: Commit.**

### Task 4: Accessibility, styles and release verification

**Files:**
- Modify: `renderer/app.js` (duplicate badge keyboard support, modal focus)
- Modify: `renderer/style.css` (dark + Kenshi themes)
- Build output: `src-tauri/target/release/beep-kenshi-mod-manager-plus.exe`

- [ ] **Step 1: Make the duplicate badge and health rows keyboard-operable** (`role`, `tabindex`, Enter/Space).
- [ ] **Step 2: Style the badge and modal rows** in both themes.
- [ ] **Step 3: Build** with `cargo build --release`.
- [ ] **Step 4: Smoke test** the app: health modal, badge colors, restore modal list, no console errors.
- [ ] **Step 5: Commit.**
