# Steam Workshop distribution

BEEP Plus is a desktop application, not a gameplay mod. Two Workshop patterns are in use for Kenshi tools:

1. **Discovery only** — the original BEEP manager (Workshop ID `3704937622`) publishes a placeholder mod and tells players to download from GitHub. Its description says that subscribing does nothing.
2. **Full delivery** — KenshiFixer (Workshop ID `3618459884`) puts a Windows executable inside a Workshop item and tells subscribers to open it from `steamapps/workshop/content/233860/<id>/`. Steam distributes and updates the files. It has several hundred subscribers and is actively maintained.

BEEP Plus supports the second pattern. The application detects when its executable is running from a Workshop content directory and disables the built-in GitHub updater, so Steam remains the only update source for that copy.

## Full delivery

### 1. Build the portable files

```bash
npm run tauri:build
```

The executable is written to `src-tauri/target/release/beep-kenshi-mod-manager-plus.exe`. On the GNU toolchain, copy `WebView2Loader.dll` from the same directory as well; the MSVC build is self-contained.

Do not copy `config.json`, logs, mod databases or any personal configuration into the Workshop folder.

### 2. Create the placeholder mod

1. Launch Kenshi through Steam and choose **Launch Modding Tool** (FCS). The upload requires the Steam context; starting the FCS executable directly is not enough.
2. Choose **Create new mod file** and name it:
   ```text
   BEEP Kenshi Mod Manager Plus
   ```
3. Save and exit. FCS creates:
   ```text
   Kenshi/mods/BEEP Kenshi Mod Manager Plus/BEEP Kenshi Mod Manager Plus.mod
   ```

### 3. Assemble the item

Put these files next to the `.mod`:

```text
BEEP Kenshi Mod Manager Plus/
  BEEP Kenshi Mod Manager Plus.mod   ← created by FCS
  beep-kenshi-mod-manager-plus.exe
  WebView2Loader.dll                 ← only when the build needs it
  README.txt
  Launch BEEP Plus.bat
```

`Launch BEEP Plus.bat`:

```bat
@echo off
start "" "%~dp0beep-kenshi-mod-manager-plus.exe"
```

The placeholder mod appears in Kenshi's mod list, but enabling it has no effect. Say so in the description.

### 4. Upload

1. Launch FCS through Steam again, open the placeholder mod and confirm it is **ACTIVE**.
2. Click **Steam Workshop** in the FCS toolbar.
3. Set the title, description and preview image, choose the **GUI** tag, and upload.
4. On the published Workshop page, set visibility to public and add or adjust the preview image if needed.
5. Tell players how to launch it:
   ```text
   Steam → Library → Kenshi → Workshop → Browse local files → Launch BEEP Plus.bat
   ```
   Recommend creating a desktop shortcut to the executable.

### 5. Publish updates (FCS)

1. Replace the executable and `WebView2Loader.dll` in the mod folder.
2. Update the **Version** section of the Workshop description and the changelog.
3. Open FCS, select the placeholder mod as **ACTIVE**, click **Steam Workshop**, and update the same item.
4. Steam delivers the new files to subscribers on its next update.

### 6. Publish updates via SteamCMD (recommended)

Use Valve's official `steamcmd` CLI to push only the updated content directory without touching multi-language titles, descriptions, or preview images configured on the Steam Workshop web page.

1. Install SteamCMD once (for example `winget install Valve.SteamCMD`, or extract Valve's `steamcmd.zip`).
2. Build and stage a clean Workshop folder and VDF:

```powershell
npm run tauri:build
npm run workshop:stage -- --note "v1.5.1: dual-mirror download racing, .mo/.layout/.txt localization, and load-order fixes"
```

   `tools/stage-workshop.js` discovers the local placeholder files (`.mod`, `.img`, `.info`) from Steam's `libraryfolders.vdf` (or `--template <dir>`), copies only the release executable, `WebView2Loader.dll`, updated `README.txt` with the computed SHA-256, and writes `dist-tauri/workshop-update.vdf`. `title`, `description`, `previewfile`, and `visibility` are intentionally omitted from the VDF so web-edited multi-language tabs remain intact.
3. Upload to Steam Workshop (confirm Steam Guard on the first run or when the session token expires):

```powershell
steamcmd +login <steam_account> +workshop_build_item "dist-tauri\workshop-update.vdf" +quit
```

## Update behavior

When the running executable is under:

```text
...\steamapps\workshop\content\233860\<id>\
```

the backend returns `managedBySteam: true` from the update check. The frontend shows "This copy is updated by Steam Workshop" instead of checking GitHub, and the download command refuses to replace the executable. Steam therefore remains the only writer of that directory.

If a player copies the executable outside the Workshop directory, the built-in GitHub updater works normally again. Such a copy is no longer managed by Steam, so that behaviour is intentional.

Unit tests in `src-tauri/src/updater.rs` cover the path detection, including forward-slash paths and the `2338600` prefix trap.

## Suggested listing — full delivery

**Title**

```text
BEEP Kenshi Mod Manager Plus
```

**Tag**

```text
GUI
```

**Preview image**

Use `docs/screenshots/main.png`, or a newer screenshot of the main window. A wide screenshot works better than the square application icon.

**Description (BBCode)**

```text
[h1]BEEP Kenshi Mod Manager Plus[/h1]
[i]Beep Enhances Every Playthrough[/i]

[b]This is a desktop tool delivered through the Workshop, not a gameplay mod.[/b]
Enabling it in Kenshi does nothing.

[b]How to launch[/b]
[list]
[*] Subscribe to this item and wait for Steam to finish downloading it.
[*] Open Steam → Library → Kenshi → Workshop → Browse local files.
[*] Run [b]Launch BEEP Plus.bat[/b] or [b]beep-kenshi-mod-manager-plus.exe[/b].
[*] Create a desktop shortcut if you use it often.
[/list]

Updates are delivered by Steam. The application disables its GitHub updater when it runs from the Workshop folder.

Source, issue tracker and manual downloads:
[url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus[/url]

[h2]What it does[/h2]
[list]
[*] [b]Category-based load order[/b] — organize mods into columns; load order reads left to right, top to bottom.
[*] [b]Health Check[/b] — duplicate copies, missing dependencies, load-order problems, Workshop updates and unreadable files in one place.
[*] [b]Load-order backups[/b] — the previous mods.cfg is kept, with ten timestamped copies available for restore.
[*] [b]Load profiles[/b] — save and switch between different enabled sets without rewriting mods.cfg until you save or play.
[*] [b]Duplicate .mod handling[/b] — when two Workshop items share a filename, both copies are shown and you choose which one loads.
[*] [b]Dependency graph[/b] — inspect dependencies, enable installed ones in one step, and repair the order inside each category.
[*] [b]Workshop update detection[/b] — flags mods whose Workshop timestamp changed since the last check.
[*] [b]Conflict review[/b] — overlapping data is reviewable, fully overridden mods are separated, and a local optimizer can preview a lower-conflict order.
[*] [b]AI-assisted sorting[/b] — export Workshop descriptions, get an order from an assistant, and import the result.
[*] [b]Steam and GOG[/b] — detects either installation. Windows 10/11 x64 with the WebView2 runtime.
[/list]

[h2]Version[/h2]
1.4.0. Steam updates the Workshop copy; GitHub Releases contains the signed standalone package.

[h2]中文说明[/h2]
本条目是桌面工具，不是游戏模组。订阅后在 Steam 库 → Kenshi → 创意工坊 → 浏览本地文件，运行 Launch BEEP Plus.bat。更新由 Steam 负责。

[i]Based on BEEP Kenshi Mod Manager by Derthi (MIT). Kenshi is a trademark of Lo-Fi Games; this tool is unofficial.[/i]
```

## Discovery-only alternative

If you prefer not to distribute the executable through Steam, use the original BEEP pattern instead:

- Create the same placeholder mod.
- Do not add the executable, DLL or launcher.
- Write in the description that subscribing does nothing and link to GitHub Releases.
- Update only the description and preview image.

This has the least policy and update risk, but players need two steps: subscribe for discovery, then download from GitHub.
