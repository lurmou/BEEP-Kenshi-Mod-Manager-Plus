# Steam Workshop listing

BEEP Plus is a desktop application, not a gameplay mod. The Workshop listing is a **discovery page**, following the approach used by the original BEEP manager: the item description says that subscribing does nothing and points players to GitHub Releases for the actual download.

Do **not** upload the executable or `WebView2Loader.dll` as Workshop content. Steam would manage those files as game content, the in-app updater and Steam would compete for the same executable, and a standalone tool is not what the Workshop is designed to distribute.

## Create the placeholder item

1. Launch Kenshi through Steam and choose **Launch Modding Tool** (FCS). Uploading requires the Steam context; running the FCS executable directly is not enough.
2. In FCS, choose **Create new mod file** and name it:
   ```text
   BEEP Kenshi Mod Manager Plus
   ```
3. Save, then exit FCS. This creates:
   ```text
   Kenshi/mods/BEEP Kenshi Mod Manager Plus/BEEP Kenshi Mod Manager Plus.mod
   ```
4. Optionally add a short `README.txt` to that folder. Do not add the application binaries.
5. Launch FCS through Steam again, open the placeholder mod and confirm it is **ACTIVE**.
6. Click **Steam Workshop** in the FCS toolbar.
7. Set the title, description and preview image (see below), choose the **GUI** tag, and upload.
8. On the published Workshop page, set the visibility to public and add or adjust the preview image if the upload dialog did not include it.

## Suggested listing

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

[b]This is a discovery page, not a gameplay mod.[/b]
Subscribing does nothing, and enabling it in Kenshi has no effect.
Download the Windows build from GitHub Releases:
[url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases]github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases[/url]

Source, documentation and issue tracker:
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
1.4.0. See GitHub Releases for the signed package and changelog.

[h2]中文说明[/h2]
本条目仅用于让玩家更容易找到 BEEP Plus，不是游戏模组。订阅或启用都不会改变 Kenshi。请从 GitHub Releases 下载 Windows 版本。

[i]Based on BEEP Kenshi Mod Manager by Derthi (MIT). Kenshi is a trademark of Lo-Fi Games; this tool is unofficial.[/i]
```

## Updating the listing

- Change the description, preview image and version text directly on the Workshop page. The placeholder mod does not need to be re-uploaded for a text-only update.
- When the application version changes, update the **Version** section and the GitHub link if the release URL changes.
- Keep the first two lines explicit: the item does nothing in game and the download is on GitHub.
- Do not attach the executable to the Workshop item. Use the signed GitHub release instead.

## After publishing

Add the Workshop URL to both READMEs next to the download links. The existing `README.md` and `README.zh-CN.md` use the GitHub Releases URL as the primary download, which should remain the source of truth.
