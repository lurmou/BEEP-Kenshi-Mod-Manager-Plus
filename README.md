# BEEP Kenshi Mod Manager Plus

**English** | [简体中文](README.zh-CN.md)

A mod load order manager for [Kenshi](https://store.steampowered.com/app/233860/Kenshi/), supporting Steam and GOG installations. Mods are organized into columns whose order determines the load order; the application also performs conflict detection, visualizes conflicts on the world map, and prepares mod lists for AI-assisted sorting.

## Relationship to the original project

This repository continues [BEEP Kenshi Mod Manager](https://github.com/Derthi/BEEP-Kenshi-Mod-Manager) by Derthi under the MIT license. It retains the upstream commit history and the original copyright notice; see [LICENSE](LICENSE). The upstream repository remains the reference baseline.

## Changes in this branch

- Conflict scanning runs in a separate process and reports progress while it works.
- Scan results are cached against each `.mod` file's size and modification time.
- AI Sort import accepts case-insensitive names, abbreviated headers such as `[UI]`, and common list markers.
- Per-mod notes are stored with the configuration and survive restarts.
- Updates are applied in place: the build is staged, the application exits, files are replaced, and it relaunches.
- An optional HTTP proxy can be configured for update checks and Workshop metadata requests.
- Interface scale and category column width are configurable.

## Updating

| Method | Behaviour |
|---|---|
| **Steam Workshop** | Subscribe to the workshop item; Steam delivers new builds to the workshop directory. |
| **In-app updater** | Toolbar → More → Check for updates. The build is downloaded, staged, swapped in, and the application restarts. Settings and mod packs are preserved. |
| **Manual** | Download the `.zip` from Releases and extract it over the existing folder. |

Settings are stored in `%APPDATA%\BEEP Kenshi Mod Manager Plus\` for packaged builds. On first launch, a configuration folder from the original BEEP is copied over if present, preserving categories, load order, notes and mod packs.

## Features

### Mod sorting

- **Category columns** — Mods are grouped into customizable categories displayed as columns. Load order reads left to right, top to bottom.
- **Drag and drop** — Reorder mods within a category or move them between categories. Column headers can be dragged to reorder the categories themselves.
- **Multi-select** — Ctrl+click to toggle, Shift+click to select a range. Right-click moves the whole selection to a category.
- **Group drag** — Multiple selected mods are dragged together, with a preview listing their names.
- **Pinned Uncategorized column** — Docks the uncategorized mods to a resizable side panel.
- **Horizontal and vertical layouts** — Column view or stacked list view.
- **Preserved load order** — The first scan reads the existing `mods.cfg` order rather than sorting alphabetically.

### Categories

- **Rename** — Click a category name, or use the context menu.
- **Header actions** — The header carries the colour swatch and the collapse toggle. Rename, colour, enable/disable all mods, move earlier or later, and delete are in the header's context menu.
- **Reorder** — Drag a header, or use Move earlier / Move later in the context menu.
- **Translations category** — Added after Economy in the default set. Localisation patches replace text used by other mods, so they load last.
- **Reset Categories** — Restores the default category set.

### Dependency detection

- **Missing dependencies** — Mods whose dependencies are not installed are highlighted.
- **Inactive dependencies** — Dependencies that exist but are disabled are flagged.
- **Load order validation** — Dependencies that load after the mods requiring them are reported.
- **Status bar summary** — A running count of dependency problems.
- **Detail panel** — Missing dependencies are marked in the Dependencies and References rows.

### Conflict detection

- **Data conflicts** — Parses `.mod` files, level data and interior data to identify game data modified by more than one mod.
- **Values shown** — Each conflicting property can be expanded to show the value set by every mod, with the effective value highlighted.
- **Same-value filtering** — Entries where all mods set identical values are not counted as conflicts.
- **Asset overrides** — Scans mod directories for file-level overrides of meshes, textures and sounds.
- **Level data parsing** — `.level` files are parsed to detect exterior and interior conflicts at item and property level.
- **Three-way indicators** — Winning, overridden, and overridden by a third mod.
- **Focus mode** — Dims non-conflicting mods to isolate the conflicts.

### Conflict map

- **World map** — Derived from the game's GUI map texture.
- **Zone overlays** — Zones containing conflicts are marked; clicking one shows its details.
- **Zoom and pan** — Wheel zooms toward the cursor, drag pans.
- **Exterior and interior views** — Toggle between world placement and building interiors.
- **Sidebar grouped by winning mod** — Collapsible groups with per-zone entries.
- **Navigation** — Clicking a zone focuses the sidebar entry, and vice versa.

### Import and export

- **Export List** — Writes categories, load order and active state to a text file.
- **Import List (BEEP format)** — Restores categories, ordering and active state from an export.
- **Import List (generic)** — Applies a plain list of `.mod` filenames.
- **Mod Packs** — Saves and restores complete configurations.

### AI-assisted sorting

- **AI Sort Export** — Collects Workshop descriptions into a text file for an external assistant.
- **AI Sort Import** — Applies the assistant's reply as categories and order.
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

### Settings

- **Interface scale** — 90% to 150%, applied through Chromium's zoom so all dimensions scale together.
- **Category column width** — 175 to 280 px.
- **Map zoom speed** and **category scroll speed**.
- **Network proxy** — HTTP proxy address used for update checks and Workshop metadata, with a connection test. Leave empty for a direct connection. HTTPS through an HTTP proxy is supported; SOCKS5 is not.

### Other

- **Steam and GOG detection** — Searches Steam libraries, the GOG Galaxy registry and common install paths.
- **Mod notes** — Notes are stored per mod and marked with a pencil icon on the card.
- **Themes** — Kenshi (warm) and Dark.
- **Tutorial** — Usage guide available from the Tutorial tab.
- **Preview images** — Workshop thumbnails in the detail panel.
- **Integrated browsing** — Mod pages, the modding guide and the Workshop open inside the application.
- **Update check** — Runs at launch and indicates availability in the toolbar menu without opening a dialog.
- **Launch game** — Saves the load order and starts Kenshi.

## Install

### From release

1. Download the latest archive from [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases).
2. Extract it to any directory.
3. Run `BEEP Kenshi Mod Manager Plus.exe`.

Supports Steam and GOG installations of Kenshi. Windows x64 only.

### From source

```bash
git clone https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus.git
cd BEEP-Kenshi-Mod-Manager
npm install
npm start
```

### Build

```bash
npm run build
```

Output is written to `dist/win-unpacked/`.

## How it works

- Mods are discovered in `{GamePath}/Mods/` and in Steam Workshop (`steamapps/workshop/content/233860/`). Workshop mods are read in place and are not copied into the game directory.
- Metadata (author, description, dependencies) is read from the binary `.mod` header.
- Dependencies are matched by case-insensitive substring.
- Conflict detection reads `.mod` files for data conflicts, `.level` files for world and interior conflicts, and scans directories for asset overrides.
- Level items carrying zone coordinates are mapped onto the world map.
- The load order is written to `{GamePath}/data/mods.cfg`, the file Kenshi reads.
- Categories, assignments and ordering are stored in `config.json` under the application data directory.

## AI Sort Export modes

- **Uncategorized Only** — Unsorted mods with full descriptions (recommended)
- **Uncategorized Compact** — Unsorted mods with tags and truncated descriptions (lists of 50+)
- **All Mods Compact** — All mods with tags and short descriptions (several hundred mods)
- **All Mods Full** — Complete descriptions (largest file)
- **Split Batches** — Several files of roughly 50 mods each

## Troubleshooting

**Apply Order does not change anything.**
The dialog remains open and states the reason. Two causes account for most cases:

1. The reply contains no `[Category]` header. At least one bracketed header is required before filenames are accepted.
2. The reply uses category names that do not exist. Names are matched case-insensitively with a prefix fallback; `[Weapons]` does not match `Armor & Weapons`.

**Only part of the list was applied.**
The status bar reports the number of unmatched filenames and category names. The DevTools console (`Ctrl+Shift+I`) lists the specific entries with a `[BEEP Plus]` prefix.

**Symlink creation fails on Windows.**
Creating directory symlinks requires administrative rights. Use the relaunch-as-admin action, or enable Windows Developer Mode. Symlinks are only needed to open Workshop mods in the Forgotten Construction Set; the game loads Workshop mods without them.

## Credits and third-party assets

- Application code: MIT, originally by **Derthi**, modifications by **lurmou** — see [LICENSE](LICENSE).
- `renderer/kenshi-map.jpg` is derived from Kenshi's in-game GUI map texture, and the Beep artwork originates from Kenshi. Both remain the property of **Lo-Fi Games** and are not covered by the MIT license. They are included for the same non-commercial, player-facing purpose as in the original project.
- Kenshi is a trademark of Lo-Fi Games. This tool is unofficial and is neither affiliated with nor endorsed by Lo-Fi Games.

## License

[MIT](LICENSE)
