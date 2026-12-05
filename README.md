# BEEP Kenshi Mod Manager Plus

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/actions/workflows/ci.yml/badge.svg)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lurmou/BEEP-Kenshi-Mod-Manager-Plus?label=release)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases)
[![License](https://img.shields.io/github/license/lurmou/BEEP-Kenshi-Mod-Manager-Plus)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)](#download)
[![Downloads](https://img.shields.io/github/downloads/lurmou/BEEP-Kenshi-Mod-Manager-Plus/total)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases)

![BEEP Kenshi Mod Manager Plus main window](docs/screenshots/main.png)

BEEP Kenshi Mod Manager Plus is a desktop mod manager for [Kenshi](https://store.steampowered.com/app/233860/Kenshi/), supporting Steam and GOG installations. Mods are organized into category columns whose order determines the load order. The application also checks the health of the list, keeps rotating load-order backups, manages multiple load profiles, detects Workshop updates and dependencies, reviews data and asset conflicts, and prepares mod lists for AI-assisted sorting.

Version 1.4 is built with **Tauri 2 and Rust**. The Windows package is about 6.4 MB, down from roughly 116 MB in the Electron build, because the application now uses the system WebView2 runtime instead of bundling Chromium.

## Download

Download the latest archive from [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases), extract it to any directory, and run `beep-kenshi-mod-manager-plus.exe`.

- Windows 10 or 11, x64.
- The Microsoft Edge WebView2 runtime is required. It is present on most current Windows installations; the package includes `WebView2Loader.dll`.
- Steam and GOG versions of Kenshi are supported.

## What's new in 1.4

- **Tauri 2 and Rust backend** — the Electron shell was replaced while the renderer was kept, cutting the release binary to ~11 MB (down from ~158 MB), with Rayon parallel `.mod` scanning and zero-admin NTFS directory junctions.
- **Extensions & multi-language mod translation ([Unilang](https://github.com/lurmou/Unilang))** — dedicated **Extensions** toolbar entry supporting 11 target languages (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ru`, `pl`, `tr`), official Kenshi `.po` glossary seeding across 8 languages, cross-mod deduplication, adaptive concurrency, incremental `Unilang_<LANG>_Patch.mod` merging, and partial patch saving on cancel.
- **Steam Workshop Collection import** — paste any Steam Collection URL or ID from the Profile menu to compare installed vs. missing mods, open direct subscribe links, and apply the collection order as a new Profile without touching your current setup.
- **Import List diff preview** — preview `+enabled / -disabled / ~moved / !missing` changes before importing a `.txt` mod list, with a choice to import as a new Profile or overwrite the current one.
- **Auto-find missing dependencies** — resolves missing required mods via Steam Workshop metadata and links directly to their Workshop pages.
- **Health Check** — one place that lists only the decisions that need attention, with direct fixes for missing or inactive dependencies, load-order problems, duplicate copies, Workshop updates and unreadable mod files.
- **Load-order backups** — every change keeps the previous `mods.cfg`, with the latest ten timestamped copies available for restore from the application.
- **Load profiles** — save and switch between different sets of enabled mods. Switching a profile does not rewrite `mods.cfg` until you save or launch the game.
- **Duplicate `.mod` handling** — when two Workshop items share a filename, both copies are shown, the shadowed copy is marked, and you choose which one is loaded.
- **Dependency graph** — inspect every dependency, enable all inactive dependencies in one step, and repair the load order with a stable topological sort inside each category.
- **Workshop update detection** — the application remembers the last seen Workshop timestamp and flags mods that were updated or newly added.
- **Conflict review** — conflicts are presented as reviewable overlaps rather than errors. Fully overridden mods are separated, each opponent can be inspected, and a local optimizer can preview a lower-conflict order before applying it.
- **Signed updates** — release archives are verified with SHA-256 and a Minisign signature bound to the application version.

## Screenshots

### Health Check

![Health Check](docs/screenshots/health.png)

The health center opens on decisions only. Duplicate copies, dependency problems, Workshop updates, unlinked Workshop mods and parse failures are grouped, with an action next to each item. The long lists stay behind **More details**.

### Conflict review

![Conflict review](docs/screenshots/conflicts.png)

The overview separates mods that are fully overridden and have no effect from mods with harmless partial overlaps. Names, conflict counts and a one-click **Disable mod** action are shown for the former.

### Conflict details

![Conflict details](docs/screenshots/conflict-detail.png)

Selecting a mod shows its description and metadata without leaving the conflict view. Each opponent lists whether it overrides the selected mod, is overridden by it, or is overridden by both, with actions to move the selected mod before or after that opponent. **Auto-optimize order** previews a locally optimized order.

## Features

### Mod organization

- **Category columns** — mods are grouped into customizable categories displayed as columns. Load order reads left to right, top to bottom.
- **Drag and drop** — reorder mods within a category or move them between categories. Column headers can be dragged to reorder the categories themselves.
- **Multi-select** — Ctrl+click to toggle, Shift+click to select a range. Right-click moves the whole selection to a category.
- **Group drag** — multiple selected mods are dragged together, with a preview listing their names.
- **Pinned Uncategorized column** — docks the uncategorized mods to a resizable side panel.
- **Horizontal and vertical layouts** — column view or stacked list view.
- **Preserved load order** — the first scan reads the existing `mods.cfg` order rather than sorting alphabetically.
- **Duplicate copies** — same-name `.mod` files are shown together, with the loaded copy marked and the shadowed copy switchable.

### Categories

- **Rename** — click a category name, or use the context menu.
- **Header actions** — the header carries the colour swatch and the collapse toggle. Rename, colour, enable/disable all mods, move earlier or later, and delete are in the header's context menu.
- **Reorder** — drag a header, or use Move earlier / Move later in the context menu.
- **Translations category** — added after Economy in the default set. Localisation patches replace text used by other mods, so they load last.
- **Reset Categories** — restores the default category set.

### Health center and safety net

- **Decision-first summary** — the modal opens with the issues that require a choice, not with a wall of statistics.
- **Duplicate decisions** — switch the loaded copy or keep the current one; acknowledged duplicates stop counting against the badge.
- **Missing and inactive dependencies** — search the Workshop for a missing dependency, or enable installed dependencies in one step.
- **Automatic fixes** — enable inactive dependencies and repair load-order problems, with a single undo.
- **Workshop updates** — open the Workshop page or mark an update as handled.
- **Unlinked Workshop mods** — informational. Linking is only needed when Workshop mods do not appear in Kenshi's launcher.
- **Unreadable mod files** — locate the file in Explorer and open its folder.
- **Rotating backups** — the previous `mods.cfg` is kept as `mods.cfg.backup`, plus up to ten timestamped `mods.cfg.bak-*` copies.
- **Restore** — choose a backup from the More menu. The current load order is backed up before the restore, so the restore itself can be undone.

### Load profiles

- **Per-profile state** — categories, assignments, order, notes and the enabled mod set are saved per profile.
- **Switching** — switching profiles does not write `mods.cfg` automatically; the status bar reminds you to save or launch the game.
- **Management** — create a profile from the current state, rename it, or delete it. At least one profile is always kept.
- **Startup migration** — existing configurations receive a `Default` profile on first launch.

### Dependency detection

- **Missing dependencies** — mods whose dependencies are not installed are highlighted.
- **Inactive dependencies** — dependencies that exist but are disabled are flagged.
- **Load order validation** — dependencies that load after the mods requiring them are reported.
- **Full dependency graph** — lists every mod with dependencies, its status, and actions to locate the mod or enable a dependency.
- **One-click completion** — enables the transitive closure of installed dependencies; missing dependencies are summarized.
- **Order repair** — performs a stable topological sort inside each category. Cross-category dependencies that still load later are reported afterwards.
- **Status bar summary** — a running count of dependency problems.

### Workshop updates

- **Timestamp baseline** — the first check records each installed Workshop mod's `time_updated`; later checks compare against it.
- **Manual check** — no automatic network request is made. Checking is started from the health center.
- **Card badges** — updated mods are marked on their cards and in the health center.
- **Acknowledge** — updates can be marked as handled individually, which updates the stored baseline.

### Conflict detection

- **Data conflicts** — parses `.mod` files, level data and interior data to identify game data modified by more than one mod.
- **Values shown** — each conflicting property can be expanded to show the value set by every mod, with the effective value highlighted.
- **Same-value filtering** — entries where all mods set identical values are not counted as conflicts.
- **Asset overrides** — scans mod directories for file-level overrides of meshes, textures and sounds.
- **Level data parsing** — `.level` files are parsed to detect exterior and interior conflicts at item and property level.
- **Fully overridden detection** — a mod that wins none of its contested entries is separated from partial overlaps.
- **Review actions** — move a mod before or after a specific opponent, disable it, or open its page.
- **Local optimizer** — a greedy search proposes an order with fewer fully overridden mods, shown as a preview before it is applied.
- **Stale-result banner** — changing the enabled set marks the previous scan as stale and offers a rescan.
- **Conflict type labels** — data types are shown in the interface language, with the raw identifier in a tooltip.

### Conflict map

- **World map** — derived from the game's GUI map texture.
- **Zone overlays** — zones containing conflicts are marked; clicking one shows its details.
- **Zoom and pan** — wheel zooms toward the cursor, drag pans.
- **Exterior and interior views** — toggle between world placement and building interiors.
- **Sidebar grouped by winning mod** — collapsible groups with per-zone entries.
- **Navigation** — clicking a zone focuses the sidebar entry, and vice versa.

### Import and export

- **Export List** — writes categories, load order and active state to a text file.
- **Import List (BEEP format)** — restores categories, ordering and active state from an export.
- **Import List (generic)** — applies a plain list of `.mod` filenames.
- **Mod Packs** — saves and restores complete configurations.

### AI-assisted sorting

- **AI Sort Export** — collects Workshop descriptions into a text file for an external assistant.
- **AI Sort Import** — applies the assistant's reply as categories and order.
- No data is transmitted automatically; the application contacts only Steam's public API, and the file is transferred by the user.
- Written for Claude and ChatGPT.

**Procedure**

1. Open the **Packs** tab and save a pack. This is the restore point.
2. Select **AI Sort Export** and choose a mode. `Uncategorized Only` produces the most accurate result; `All Mods Compact` handles lists of several hundred mods.
3. Save the `.txt` file and paste its complete contents into the assistant.
4. Copy the complete reply, including the `[Category]` lines.
5. Select **AI Sort Import**, paste the reply, then **Apply Order**.

The reply must contain bracketed category headers, each followed by `filename.mod` lines:

```text
[UI, Graphics, Performance]
Dark UI.mod
Nice Map.mod

[Animations]
AnimationOverhaul.mod
```

Parsing rules:

- Category names and filenames are matched case-insensitively (`.MOD` is accepted).
- List markers (`-`, `*`, `1.`) and trailing remarks are stripped.
- An abbreviated header such as `[UI]` matches `UI, Graphics, Performance`.
- Filenames under a category that does not exist are reported as unmatched; they are not assigned elsewhere.

### Other

- **Steam and GOG detection** — searches Steam libraries, the GOG Galaxy registry and common install paths.
- **Mod notes** — notes are stored per mod and marked with a pencil icon on the card.
- **Themes** — Kenshi (warm) and Dark.
- **Tutorial** — usage guide available from the Tutorial tab.
- **Preview images** — Workshop thumbnails in the detail panel.
- **Integrated browsing** — mod pages, the modding guide and the Workshop open inside the application.
- **Undo** — destructive list operations can be undone.
- **Persistent UI state** — selections, category collapse state and scroll positions survive refreshes.
- **Update check** — runs at launch and indicates availability in the toolbar menu without opening a dialog.
- **Launch game** — saves the load order and starts Kenshi.
- **Language packs** — Chinese, English, Japanese, Korean, Russian, German, French, Spanish, Portuguese, Polish and Turkish are included. Strings added in 1.4 fall back to English where a translation is not yet present.

### Settings

- **Interface scale** — 90% to 150%, applied through WebView2 zoom so all dimensions scale together.
- **Category column width** — 175 to 280 px.
- **Map zoom speed** and **category scroll speed**.
- **Network proxy** — HTTP proxy address used for update checks and Workshop metadata, with a connection test. Leave empty for a direct connection. HTTPS through an HTTP proxy is supported; SOCKS5 is not.

## Install

### From a release

1. Download the latest archive from [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases).
2. Extract it to any directory.
3. Run `beep-kenshi-mod-manager-plus.exe`.

The archive contains the executable and `WebView2Loader.dll`; keep them together.

### From source

Prerequisites:

- Node.js 20 or newer.
- Rust stable. Either the MSVC or the GNU Windows toolchain works; MSVC Build Tools are recommended.
- The WebView2 runtime.
- The Tauri CLI is declared as a dev dependency and installed by `npm install`.

```bash
git clone https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus.git
cd BEEP-Kenshi-Mod-Manager-Plus
npm install
npm run tauri:dev
```

### Build a release package

```bash
npm run tauri:build
npm run tauri:zip
```

The executable is written to `src-tauri/target/release/`, and the package to `dist-tauri/BEEP-Plus-<version>-win.zip` together with its `.sha256` and `.sig` files.

`tauri:zip` signs the archive for the in-app updater. Point `TAURI_SIGNING_PRIVATE_KEY_PATH` at the private key, or set `BEEP_ALLOW_UNSIGNED=1` for a local test build. The private key must never be committed.

### Legacy Electron build

The original Electron backend is still present for reference: `main.js`, `preload.js`, `lib/` and `worker/`. It is not used by the 1.4 release. `npm start` and `npm run build` still target that legacy build; use the `tauri:*` scripts above for the current application.

## Repository layout

```text
renderer/                 Shared UI: HTML, CSS, JavaScript and locales
  app.js                  Application logic
  tauri-adapter.js        window.api bridge to Tauri commands
  locales/                Interface translations
src-tauri/                Current backend: Tauri 2 and Rust
  src/                    Commands, mod discovery, conflict analysis, updater
  capabilities/           Tauri permissions
  tauri.conf.json         Window and build configuration
docs/
  screenshots/            Images used by the READMEs
  superpowers/            Design specifications and implementation plans
tools/                    Packaging and database helper scripts
main.js, preload.js,      Legacy Electron backend (reference only)
lib/, worker/
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the backend architecture, data formats, update flow and development notes.

## How it works

- Mods are discovered in `{GamePath}/Mods/` and in Steam Workshop (`steamapps/workshop/content/233860/`). Workshop mods are read in place and are not copied into the game directory.
- Metadata (author, description, dependencies) is read from the binary `.mod` header.
- Dependencies are matched by case-insensitive substring, preserving the original BEEP behaviour.
- Conflict detection reads `.mod` files for data conflicts, `.level` files for world and interior conflicts, and scans directories for asset overrides. The scan runs on a blocking Rust thread and reports progress.
- Level items carrying zone coordinates are mapped onto the world map.
- The load order is written to `{GamePath}/data/mods.cfg`, the file Kenshi reads. Writes are atomic, and the previous file is kept as a backup.
- Categories, assignments, notes, profiles and enabled sets are stored in `config.json` under `%APPDATA%\com.beepkenshi.modmanagerplus\`.
- On first launch, an existing Electron configuration is imported automatically from `%APPDATA%\beep-kenshi-mod-manager-plus\`, `%APPDATA%\BEEP Kenshi Mod Manager Plus\` or `%APPDATA%\BEEP Kenshi Mod Manager\`.
- Before `config.json` is overwritten, the previous file is copied to `config.json.bak`.

## Updates and signatures

- The in-app updater queries the latest GitHub release, selects the Windows `.zip` asset, downloads it, verifies its SHA-256 checksum, verifies the Minisign signature and the version bound to it, then replaces the executable and restarts.
- The release assets are `BEEP-Plus-<version>-win.zip`, `BEEP-Plus-<version>-win.zip.sha256` and `BEEP-Plus-<version>-win.zip.sig`.
- The public update key is embedded in `src-tauri/src/updater.rs`. The private key is kept outside the repository.

## Troubleshooting

**Apply Order does not change anything.**
The dialog remains open and states the reason. Two causes account for most cases:

1. The reply contains no `[Category]` header. At least one bracketed header is required before filenames are accepted.
2. The reply uses category names that do not exist. Names are matched case-insensitively with a prefix fallback; `[Weapons]` does not match `Armor & Weapons`.

**Only part of the list was applied.**
The status bar reports the number of unmatched filenames and category names. The developer console (`Ctrl+Shift+I`) lists the specific entries with a `[BEEP Plus]` prefix.

**Switching a duplicate copy fails with "The client does not have the required privilege" (Windows error 1314).**
Switching the loaded copy of a same-name mod updates a directory symlink in `Kenshi/Mods`. Creating symlinks requires Windows Developer Mode or administrator rights. The application explains the requirement and can complete the switch after a restart with the required privilege. Symlinks are also what the **Unlinked Workshop mods** section manages; linking is only needed when Workshop mods do not appear in Kenshi's launcher.

**The health badge shows unlinked Workshop mods.**
Those mods are installed in the Workshop directory but do not have a directory link in `Kenshi/Mods`. Kenshi's Steam version normally loads them without links, so this section is informational. Use **Link all** only when the launcher does not list them.

**A save or restore went wrong.**
Restore `config.json.bak` from the application data directory, or use **More → Restore load order** to roll back `mods.cfg`. Timestamped backups are stored next to `mods.cfg` in `Kenshi/data/`.

## Credits and third-party assets

- Application code: MIT, originally by **Derthi**, modifications by **lurmou** — see [LICENSE](LICENSE).
- `renderer/kenshi-map.jpg` is derived from Kenshi's in-game GUI map texture, and the Beep artwork originates from Kenshi. Both remain the property of **Lo-Fi Games** and are not covered by the MIT license. They are included for the same non-commercial, player-facing purpose as in the original project.
- Kenshi is a trademark of Lo-Fi Games. This tool is unofficial and is neither affiliated with nor endorsed by Lo-Fi Games.

Third-party attribution is collected in [NOTICE.md](NOTICE.md).

Development conventions, build verification and release steps are in [CONTRIBUTING.md](CONTRIBUTING.md). Community participation is covered by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)
