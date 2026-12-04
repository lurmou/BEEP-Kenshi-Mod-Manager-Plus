# Architecture and development notes

Current as of BEEP Kenshi Mod Manager Plus 1.4.0 (2026-12-02).

## Stack

- **Shell:** Tauri 2.13, Windows x64.
- **Backend:** Rust (stable, MSVC or GNU toolchain), WebView2 for rendering.
- **Frontend:** plain HTML, CSS and JavaScript. There is no bundler and no frontend build step; `renderer/` is served as-is through `frontendDist`.
- **Distribution:** a zip containing the executable and `WebView2Loader.dll`. MSI and NSIS bundling are disabled.

The 1.4 rewrite replaced the Electron main process while keeping the renderer and its `window.api` contract. The original Electron backend remains in the repository as a reference implementation and is not used by release builds.

## Process and module layout

```text
WebView (renderer/)
  app.js  ──►  window.api  ──►  renderer/tauri-adapter.js
                                      │ invoke()
                                      ▼
                              src-tauri/src/main.rs
                                      │
        ┌───────────────┬─────────────┼──────────────┬────────────────┐
        ▼               ▼             ▼              ▼                ▼
   commands.rs      mods.rs      conflict.rs     steam.rs         updater.rs
   config/packs     discovery    data conflicts  Steam/GOG        GitHub release
   load order       duplicates   .level parsing  detection        download/verify
   backups          parseError   asset overrides                  replace/restart
        │               │             │
        └───────────────┴─────────────┴──► binary_parser.rs (.mod / .level)
```

Other command modules:

- `commands_fs.rs` — folder and file dialogs, file writes.
- `commands_launch.rs` — launch Kenshi, launch FCS, relaunch elevated.
- `commands_links.rs` — Workshop directory links, duplicate primary switching, symlink privilege handling.
- `commands_network.rs` — Workshop metadata, proxy test.
- `commands_shell.rs` — open folders, reveal files, external URLs.
- `commands_webview.rs` — embedded mod page, guide and Workshop child webviews, zoom.

`state.rs` loads `config.json` once at startup and keeps it in an `RwLock` inside Tauri state. Commands and background fetchers read the same in-memory copy, which keeps the proxy and other settings consistent.

## Frontend contract

`renderer/tauri-adapter.js` defines `window.api` when `window.__TAURI__` exists. It forwards each method to a Rust command and rejects explicitly when a method has no backend implementation, instead of failing silently. This lets the same renderer run under the legacy Electron preload and under Tauri.

Long-running operations report through Tauri events:

| Event | Producer | Consumer |
|---|---|---|
| `worker-progress` | conflict scan | progress bar and status text |
| `update-progress` | update download | update dialog |

Progress emission is throttled in Rust (about 250 ms) so the WebView is not flooded.

`tauri.conf.json` must keep `withGlobalTauri: true`; without it the adapter cannot see `window.__TAURI__`.

## Data formats

### config.json

Location: `%APPDATA%\com.beepkenshi.modmanagerplus\config.json`.

The file is passed through as `serde_json::Value`; the backend does not drop unknown fields. Important keys:

- `gamePath`, `steamModsPath`
- `categories`, `modCategories`, `modOrders`, `modNotes`
- `activeProfileId`, `profiles`
- `duplicatePrimary`, `duplicateAcknowledged`
- `workshopSeen`
- UI settings such as `language`, `uiScale`, `columnWidth`, theme and scroll settings

Before overwriting, `save_config` copies the previous file to `config.json.bak`.

On first launch, `state::migrate_legacy_config` imports an old Electron configuration from one of:

1. `%APPDATA%\beep-kenshi-mod-manager-plus\`
2. `%APPDATA%\BEEP Kenshi Mod Manager Plus\`
3. `%APPDATA%\BEEP Kenshi Mod Manager\`

### mods.cfg

Location: `{GamePath}\data\mods.cfg`.

- Kenshi requires **CRLF** line endings; the writer normalises them.
- Writes go through a temporary file followed by a rename, so an interrupted write cannot leave a partial file.
- Before overwriting, the previous file is copied to `mods.cfg.backup`.
- A timestamped copy `mods.cfg.bak-<epochMillis>` is also created, but only when the content actually changes.
- Timestamped backups are pruned to the latest ten.
- `restore_load_order_backup` accepts only `mods.cfg.backup` or `mods.cfg.bak-<digits>`, backs up the current file first, then restores.

### .mod and .level binaries

`binary_parser.rs` is a port of the Electron parsers. Item property blocks are read in this order:

```text
bool → float → int → vec3 → quat → string → file → section
```

`zone_x_<idx>` and `zone_y_<idx>` keys inside int blocks carry zone coordinates. Only complete coordinate pairs are used, matching the JavaScript filter.

### Conflict results

Each conflict entry keeps the shape consumed by the renderer:

```json
{
  "type": "data",
  "name": "record name",
  "key": "property key",
  "keyDesc": "human-readable description",
  "allMods": ["a.mod", "b.mod"],
  "winner": "b.mod",
  "values": { "a.mod": "...", "b.mod": "..." }
}
```

The conflict scan runs on a blocking thread and caches results against file size and modification time (two entries, five-minute TTL). The renderer stores the last result and marks it stale when the enabled set changes.

## Health, profiles and duplicates

These are renderer-side features built on backend state; no additional database is used.

- **Health check** computes duplicate groups, dependency status, Workshop updates, unlinked Workshop mods and parse failures from the loaded mod list. The badge counts only items that need a decision (acknowledged duplicates are excluded; conflicts have their own button).
- **Profiles** are snapshots of `categories`, `modCategories`, `modOrders`, `modNotes` and the enabled filename set. `activeMods` stores filenames, so duplicate copies switch as a group. `duplicatePrimary` stays global because it controls the on-disk link. Switching a profile does not write `mods.cfg`.
- **Duplicate handling** groups mods by lowercase `.mod` filename. One copy occupies the Kenshi load slot; the others are marked `shadowed`. Switching the active copy repoints or creates the `Mods/<stem>` directory link. Windows error 5 or 1314 means the process lacks `SeCreateSymbolicLinkPrivilege`; the UI reports this and can complete the switch after an elevated restart.
- **Dependency repair** performs a stable topological sort inside each category, because categories themselves define the global order. A dependency that remains in a later category is reported instead of moving the mod across categories. Enabling dependencies is a transitive closure over installed mods.

## Updates and signatures

`updater.rs`:

1. Reads the latest GitHub release and trims a leading `v` from the tag.
2. Selects an asset whose name contains `win` and ends in `.zip`.
3. Downloads it with progress events.
4. If `<zip>.sha256` exists, compares the archive hash.
5. If `<zip>.sig` exists, verifies the Minisign signature against the embedded public key.
6. Replaces the executable through a staged helper and restarts the application.

The signing key is deliberately outside the repository. `tools/zip-tauri.js` signs with:

```text
tauri signer sign -f <private-key> --app-version <package version> <zip>
```

The `--app-version` value is part of the trusted comment, so a signature cannot be reused for a different version. Release assets are named `BEEP-Plus-<version>-win.zip`, `.sha256` and `.sig`.

## Build and release

Prerequisites: Node.js 20+, Rust stable, WebView2 runtime. The Tauri CLI is a dev dependency (`@tauri-apps/cli`).

```bash
npm install
npm run tauri:dev          # development window
npm run tauri:build        # release executable
npm run tauri:zip          # zip + sha256 + signature
```

Outputs:

- `src-tauri/target/release/beep-kenshi-mod-manager-plus.exe`
- `src-tauri/target/release/WebView2Loader.dll`
- `dist-tauri/BEEP-Plus-<version>-win.zip`
- `dist-tauri/BEEP-Plus-<version>-win.zip.sha256`
- `dist-tauri/BEEP-Plus-<version>-win.zip.sig`

`tauri.conf.json` sets `bundle.active: false` on purpose: MSI/NSIS bundling downloads WiX and NSIS from GitHub, which is unreliable on some networks. The release only ships the bare executable plus the WebView2 loader.

CI (`.github/workflows/ci.yml`) runs on `windows-latest`: clippy with warnings denied, `cargo test`, JavaScript syntax checks and a full `tauri build`. The unsigned executable is uploaded as a short-lived build artifact. Signing and publishing remain manual.

For a local package without a signing key, set `BEEP_ALLOW_UNSIGNED=1`. Never publish an unsigned archive.

## Development constraints and known pitfalls

- Tauri 2 dialog and opener functionality live in separate crates (`tauri-plugin-dialog`, `tauri-plugin-opener`), not in the `tauri` crate features.
- `tauri_plugin_dialog::FilePath::into_path()` returns a `Result`.
- Tauri 2 has no `app.path().current_exe()`; use `std::env::current_exe()`.
- `src-tauri/icons/icon.ico` must exist for release builds.
- Rust `str::find` has no start offset; slice the string instead.
- The GNU toolchain works here, but MSVC Build Tools are the safer default for contributors.
- Killing the running application is required before replacing a locked executable or reusing build output.
- Symlink creation on Windows requires Developer Mode or administrator rights; this is a Windows security constraint, not an application bug.

## Manual verification checklist

Automated tests are intentionally limited. The following checks are performed against a real installation:

1. Startup discovers local and Workshop mods without duplicate columns.
2. Health badge and modal counts match the items shown.
3. Save load order creates `mods.cfg.backup` and a timestamped copy; restore round-trips.
4. A profile switch changes the enabled set without writing `mods.cfg`.
5. Conflict scan completes and reports progress; the overview separates fully overridden mods.
6. Optimizer preview changes the proposed order and can be undone.
7. Workshop update check builds a baseline on the first run and detects a later timestamp change.
8. A second launch focuses the existing window (single-instance plugin).
9. The packaged executable starts with `WebView2Loader.dll` present.
10. Release archive hash and signature match the published `.sha256` and `.sig`.

## Related documents

- [Health center and backups design](superpowers/specs/2026-12-01-health-center-and-backups-design.md)
- [Load profiles design](superpowers/specs/2026-12-01-load-profiles-design.md)
- [Workshop updates and dependency graph design](superpowers/specs/2026-12-01-workshop-updates-and-dependency-graph-design.md)
- [Health center implementation plan](superpowers/plans/2026-12-01-health-center-and-backups.md)
- [Tauri migration plan](../PLAN-tauri-migration.md)
- [Database builder plan](../PLAN-database-builder.md)
- [Steam Workshop listing guide](WORKSHOP.md)
