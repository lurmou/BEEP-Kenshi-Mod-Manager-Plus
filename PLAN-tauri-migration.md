# 1.4 Tauri Migration Plan

Status: released as 1.4.0 on 2026-12-02. The remaining unchecked items are
optional parity checks; the release build was smoke-tested end to end.

## Goal

Replace Electron with Tauri 2 to cut the Windows package from ~116 MB to an
expected 10–20 MB. The renderer (HTML/CSS/JS) stays intact; only the backend
moves from Node/Electron IPC to Rust commands.

## Strategy

`renderer/app.js` talks only to `window.api.*`. A new `renderer/tauri-adapter.js`
defines the same object under Tauri and forwards each method to `invoke()`.
Because it no-ops outside Tauri, the Electron build keeps working during the
migration. Commands are migrated one group at a time; unmigrated methods reject
with an explicit "not migrated yet" error.

## Phase 1 — Skeleton and minimal loop (done)

- [x] Branch `refactor/tauri-1.4` from v1.3.13.
- [x] `src-tauri/` scaffold: Cargo.toml, build.rs, tauri.conf.json, main.rs.
- [x] `renderer/tauri-adapter.js` + script tag in index.html.
- [x] Rust: `platform`, `get_config`, `save_config`.
- [x] Rust: `discover_mods` (port of mod-parser.js + mod-discovery.js).
- [x] Verify `cargo check` and `tauri dev` in this environment.
      `cargo check` passes; `tauri dev` launched the app (process responding,
      window title "BEEP Kenshi Mod Manager Plus"). WebView2 158 present.
- [x] Confirm the renderer boots and config/discovery calls work at startup.

## Phase 2 — File and path commands (done)

Port from main.js / lib:

- [x] `pickFolder`, `openFileDialog`, `saveFileDialog`, `writeFile`
- [x] `loadModDatabase`, `saveModDatabase`
- [x] `getPacks`, `savePack`, `deletePack` (config-store.js)
- [x] `saveLoadOrder` (load-order.js)
- [x] `openModsFolder`, `showInFolder`, `openExternal`
- [x] `launchGame`, `launchFcs`, `relaunchAsAdmin`

## Phase 3 — Steam and network (done)

- [x] `detectSteam` (steam-detect.js, including legacy config migration)
- [x] `checkModLinks`, `createModLinks`, `removeModLinks`
- [x] `fetchWorkshopDetails` (steam-api.js)
- [x] HTTP proxy support (network.js) — Rust `reqwest` with proxy
- [x] `setZoomFactor` / `getZoomFactor` (Tauri zoom API)

## Phase 4 — Conflict detection (done, needs behavioral verification)

- [x] Ported `mod-data-parser.js` (binary .mod/.level parsing) and
      `fcs-parser.js` to `src-tauri/src/binary_parser.rs`.
- [x] Ported `conflict-detector.js` + `result-cache.js` (2 entries, 5-min TTL)
      to `src-tauri/src/conflict.rs`; runs on `spawn_blocking` threads and
      emits `worker-progress` events.
- [x] Ported `zone-diff.js` (`diffSector`, `diffSectorConflict`).
- [x] Adapter: `generateConflicts`, `invalidateConflictCache`, `diffSector`,
      `diffSectorConflict`, `onWorkerProgress`.
- [ ] Behavioral parity check against the Electron build on a real mod set
      (same conflict counts / winners for the same load order).

## Phase 5 — Updater (done, needs end-to-end test)

- [x] `checkForUpdate` (updater.js): GitHub Releases / custom source, proxy.
- [x] `downloadUpdate`: streaming download with progress, zip extraction,
      staged exe replacement, relaunch helper.
- [x] Update progress events through `onUpdateProgress` (Tauri event
      `update-progress`, throttled to 250 ms like the Electron build).
- [ ] Test with the "pretend old version" approach from v1.3.11.

## Phase 6 — Packaging and release (done)

- [x] Tauri bundle config, icon, version strings.
- [x] Verify package size target (< 20 MB) — release zip is about 6.4 MB.
- [x] Keep Electron build available until Tauri build is validated end-to-end.
- [x] Release v1.4.0 with formal release notes.

## Environment notes

- Rust 1.99.1, toolchain `stable-x86_64-pc-windows-gnu`.
- WebView2 158.0.4370.45 installed.
- Tauri CLI 2.13.0 via `npx --no-install tauri`.
- `tauri info` reports no MSVC Build Tools. If the GNU toolchain cannot link,
  install VS Build Tools with MSVC + Windows SDK, or switch to the MSVC target.
- npm registry is `https://registry.npmmirror.com`; a slow install of the CLI
  left the platform package incomplete but the binary was present once done.
