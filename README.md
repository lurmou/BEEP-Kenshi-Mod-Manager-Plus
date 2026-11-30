# BEEP Kenshi Mod Manager Plus

**Beep Enhances Every Playthrough** — continued.

A mod load order manager for [Kenshi](https://store.steampowered.com/app/233860/Kenshi/), working with both **Steam** and **GOG** installs. Organize your mods into categories, detect conflicts at every level, visualize them on the world map, and get AI-assisted sorting suggestions.

Based on [BEEP Kenshi Mod Manager](https://github.com/Derthi/BEEP-Kenshi-Mod-Manager) by Derthi, used under the MIT license.

> **This is an independent continuation.** The original project's last commit was 2026-06-14 and its issue tracker has gone unanswered since. Fixes and features land here; the upstream repo stays as the reference baseline.

## What's different in Plus

- **Conflict scans no longer freeze the window.** Parsing moved into a separate process, with a live progress counter in the status bar.
- **Repeat scans are instant.** Results are cached against each `.mod` file's size and mtime, so nothing is re-parsed unless a mod actually changed.
- **AI Sort import actually works.** The old parser demanded exact category and filename matches and did nothing when it failed. It now matches case-insensitively, accepts shortened headers like `[UI]`, and keeps the dialog open with an explanation.
- **Mod notes.** Write "load above X, below Y" on any mod — it persists between sessions and shows a pencil marker on the card.
- **In-place updates that work.** The new build is staged, the app quits, the files are swapped and the app restarts — instead of writing over the running `.exe`, which Windows blocks.
- **Configurable update source.** A self-hosted manifest is tried before GitHub; until one is configured, GitHub Releases is the only source, and a failed check offers the download page instead of a dead end.

## Updating

| Method | What happens |
|---|---|
| **Steam Workshop** (recommended for players) | Subscribe to the workshop item — Steam syncs new builds into the workshop folder automatically. |
| **In-app updater** | Toolbar → update. Downloads, stages, swaps, relaunches. No reinstall; settings and mod packs are untouched. |
| **Manual** | Grab the `.zip` from Releases and extract over the existing folder. |

Settings live in `%APPDATA%\BEEP Kenshi Mod Manager Plus\`. On first launch an existing
folder from the original BEEP is copied over automatically, so upgrading keeps your
categories, load order, notes and mod packs.

## Features

### Mod Sorting
- **Category-based sorting** — Organize mods into customizable categories (UI, Animations, Races, Weapons, etc.) displayed as columns. Load order reads left-to-right, top-to-bottom.
- **Drag and drop** — Reorder mods within and between categories. Drag column headers to reorder entire categories.
- **Multi-select** — Ctrl+click to toggle, Shift+click for range select. Right-click to move all selected mods to a category at once.
- **Group drag** — Drag multiple selected mods together with a visual preview of all mod names.
- **Pin Uncategorized** — Pin uncategorized mods to a resizable side panel for easy sorting.
- **Horizontal & vertical layouts** — Toggle between column view and stacked list view.
- **Preserved load order** — First launch respects your existing mods.cfg load order instead of alphabetical.

### Categories
- **Click to rename** — Click category names directly to rename them.
- **Inline controls** — Arrow buttons to reorder, color picker, collapse/expand, and delete on every header.
- **Position picker** — Choose where new categories appear when creating them.
- **Reset Categories** — Restore the default category set.

### Dependency Detection
- **Missing dependency warnings** — Mods with uninstalled dependencies are highlighted in red.
- **Inactive dependency detection** — Dependencies that exist but are disabled are flagged.
- **Load order validation** — Dependencies that load after the mods that need them are caught.
- **Hover for details** — Hover over red-highlighted mods to see the specific dependency issue.
- **Status bar alerts** — Summary of all dependency problems shown in the status bar, updated in real-time.
- **Detail panel** — Missing dependencies shown in red in the Dependencies/References rows.

### Conflict Detection
- **Deep conflict detection** — Parses .mod binary files, leveldata, and interior data to detect when multiple mods modify the same game data.
- **Actual values shown** — Expand any conflicting property to see what each mod sets, with the winning value highlighted in green.
- **Same-value filtering** — Conflicts where all mods set identical values are hidden (no false positives from FCS saving unchanged properties).
- **Asset override detection** — Scans mod directories for file-level overrides (meshes, textures, sounds) where one mod's files replace another's.
- **Level data parsing** — Deep-parses .level files to detect exterior (world placement) and interior (building layout) conflicts at the item/property level.
- **Three-way conflict indicators** — Green (winning), red (overridden), and yellow (both overridden by a third mod).
- **Focus mode** — Dims all non-conflicting mods to 15% opacity for easy identification.

### Interactive Conflict Map
- **4K Kenshi world map** — Converted from the game's GUI map texture.
- **Conflict zone overlays** — Red squares highlight zones with conflicts, click to see details.
- **Zoom and pan** — Scroll wheel to zoom toward cursor, click and drag to pan.
- **Exterior/Interior toggle** — Switch between viewing world placement and building interior conflicts.
- **Sidebar grouped by winning mod** — Collapsible mod groups with zone sub-items showing conflicting mods and properties.
- **Click-to-focus** — Click a zone on the map to scroll the sidebar to details. Click zone filenames in the conflicts tab to open the map.

### Import & Export
- **Export List** — Save your full setup (categories, load order, active/inactive state) to a shareable text file.
- **Import List (BEEP format)** — Restore categories, ordering, and active state from a BEEP export file.
- **Import List (generic)** — Import a plain list of .mod filenames to reorder uncategorized mods.
- **Mod Packs** — Save and load complete mod configurations. Great for switching between playthroughs or backing up before AI sort.

### AI-Assisted Sorting
- **AI Sort Export** — Fetches Steam Workshop descriptions and builds a text file for AI chatbots.
- **AI Sort Import** — Paste the AI's sorted response to apply the new category order.
- No data is sent automatically — you are the middleman. The app only contacts Steam's public API.
- Supports Claude (recommended for large lists) and ChatGPT.

**Step by step**

1. Switch to the **Packs** tab and save a pack — this is your undo button.
2. Click **AI Sort Export** and pick a mode (`Uncategorized Only` is the most accurate; `All Mods Compact` handles 500+ mods).
3. Save the `.txt` file and paste its **entire contents** into Claude or ChatGPT.
4. Copy the **complete reply**, including the `[Category]` header lines.
5. Click **AI Sort Import**, paste, then **Apply Order**.
6. The status bar reports what happened. If nothing could be applied, the dialog stays open and explains why instead of closing silently.

The reply must contain bracketed category headers, each followed by `filename.mod` lines:

```text
[UI, Graphics, Performance]
Dark UI.mod
Nice Map.mod

[Animations]
AnimationOverhaul.mod
```

Matching is deliberately forgiving:

- Case does not matter, for category names or filenames (`.MOD` works too).
- List markers (`-`, `*`, `1.`) and trailing commentary (`Foo.mod — loads late`) are stripped.
- A shortened header like `[UI]` matches `UI, Graphics, Performance`.
- If the AI invents a category you do not have, those mods are reported as unmatched instead of being dropped somewhere random.

### Other Features
- **Steam & GOG support** — Auto-detects Kenshi from Steam libraries, GOG Galaxy registry, and common install paths on all drives.
- **Folder Setup** — Easily change or clear game paths from the toolbar or welcome screen.
- **Mod notes** — Select a mod and write a note in the Details panel ("load above X, below Y"). Notes are saved per mod, persist between sessions, and show a pencil marker on the mod card.
- **Kenshi & Dark themes** — Toggle between a warm Kenshi-inspired theme with grain texture and a dark grey theme.
- **Built-in tutorial** — Full usage guide accessible from the Tutorial tab.
- **Mod preview images** — Displays Steam Workshop thumbnails in the detail panel.
- **Integrated browsing** — View mod Steam/Nexus pages, the Kenshi modding guide, and the Steam Workshop directly in the app.
- **Auto-update** — Checks for updates on launch and notifies you with download links.
- **Launch game** — Save your load order and launch Kenshi directly from the app.
- **GitHub link** — Quick access to the project repository from the toolbar.

## Install

### From release (recommended)

1. Download the latest release from the [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases) page.
2. Extract anywhere.
3. Run `BEEP Kenshi Mod Manager.exe`.

Works with both **Steam** and **GOG** versions of Kenshi. Windows 64-bit only.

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

Output is in `dist/win-unpacked/`.

## How it works

- Mods are discovered from `{GamePath}/Mods/` (local) and Steam Workshop (`steamapps/workshop/content/233860/`).
- Mod metadata (author, description, dependencies) is read from the binary `.mod` file header.
- Dependencies are matched using case-insensitive substring matching.
- Conflict detection parses `.mod` files for data conflicts, `.level` files for world/interior conflicts, and scans directories for asset overrides.
- Level data items with zone coordinates are mapped to the Kenshi world map for visual conflict display.
- Load order is saved to `{GamePath}/data/mods.cfg` — the same file Kenshi reads.
- Categories, mod assignments, and ordering are persisted in `%APPDATA%/kenshi-mod-sorter/config.json`.

## AI Sort Export Modes

- **Uncategorized Only** — Only unsorted mods, full descriptions (recommended)
- **Uncategorized Compact** — Unsorted mods with tags + truncated descriptions (best for 50+ mods)
- **All Mods Compact** — Everything in one file with tags + short descriptions (handles 500+ mods)
- **All Mods Full** — Complete descriptions (most accurate, largest file)
- **Split Batches** — Multiple files with ~50 mods each

## Troubleshooting

**Apply Order does nothing.**
The import dialog stays open and shows the reason. The two real causes are:

1. The reply has no `[Category]` header lines — the parser needs at least one bracketed header before it accepts filenames.
2. The reply uses category names you do not have. Names are matched case-insensitively with a prefix fallback, but `[Weapons]` will not match a category called `Armor & Weapons` unless that is the closest prefix.

**Only some mods were applied.**
The status bar reports how many filenames and category names failed. Open the DevTools console (`Ctrl+Shift+I`) — the exact filenames and unknown category names are logged with a `[BEEP Plus]` prefix.

**Checking conflicts freezes the window (v1.2.10 and earlier).**
Fixed in v1.2.11: parsing moved into a separate utility process, so the window stays responsive and the status bar shows progress. Repeat scans with no file changes are served from a cache.

**Symlink creation fails on Windows.**
Creating directory symlinks requires administrator rights. Use the in-app relaunch-as-admin action, or enable Windows Developer Mode.

## Credits & third-party assets

- Application code: MIT, originally by **Derthi**, modifications by **lurmou** — see [LICENSE](LICENSE).
- `renderer/kenshi-map.jpg` is derived from Kenshi's in-game GUI map texture, and the Beep artwork comes from Kenshi. Both remain the property of **Lo-Fi Games** and are **not** covered by the MIT license. They are included for the same non-commercial, player-facing purpose as the original project, and using this tool requires owning Kenshi.
- Kenshi is a trademark of Lo-Fi Games. This tool is unofficial and is neither affiliated with nor endorsed by Lo-Fi Games.

## License

[MIT](LICENSE)
