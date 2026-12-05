# Steam Workshop Multi-Language Descriptions (BBCode)

> Steam Workshop natively supports per-language titles and descriptions (under **Edit Title & Description → Language dropdown**).
> Paste each block into its corresponding language tab on Steam; English serves as the default fallback for all other regions.

---

## 1. English (Default Tab)

**Title:** `BEEP Kenshi Mod Manager Plus (v1.5 · Rust / Tauri 2)`

```bbcode
[h1]BEEP Kenshi Mod Manager Plus (v1.5 · Rust / Tauri 2)[/h1]

[b]A lightweight (~11 MB), fast, open-source mod manager for Kenshi[/b] — rewritten from Electron in Rust + Tauri 2 (down from ~158 MB), with 11 UI languages, native Steam Workshop Collection import, import-list diff preview, auto-dependency finder, conflict visualization + AI load-order export, and a dedicated [b]Extensions[/b] panel for one-click multi-language mod translation via [b]Unilang[/b].

[h2]Quick Start (Do NOT enable in Kenshi Launcher)[/h2]
This item delivers the standalone desktop tool directly through Steam Workshop — you do [b]not[/b] need to enable it in the Kenshi launcher.
[olist]
[*]Click [b]Subscribe[/b] and wait for Steam to finish downloading.
[*]Open the Workshop folder: [code]...\steamapps\workshop\content\233860\<WORKSHOP_ID>\[/code] (or Steam → Library → Kenshi → Workshop → Browse local files).
[*]Run [b]beep-kenshi-mod-manager-plus.exe[/b] (right-click → Send to → Desktop to create a shortcut; keep [code]WebView2Loader.dll[/code] in the same folder).
[*]If Windows SmartScreen prompts on first launch, click [b]More info → Run anyway[/b]. Steam handles updates automatically for the Workshop copy; standalone signed builds are also available on [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases/latest]GitHub Releases[/url].
[/olist]

[h2]Open Source & Security Verification[/h2]
[list]
[*][b]100% Open Source (MIT):[/b] Full source code is public at [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]BEEP Plus GitHub[/url] and [url=https://github.com/lurmou/Unilang]Unilang GitHub[/url] — inspect or build from source anytime.
[*][b]Main Executable SHA-256 (v1.5.0):[/b] [code]8ca4fdf7e013b124b372552e0a004b1fc45321fca3990db681937ca228a9f4bb[/code]
[*][b]Unilang Extension VirusTotal (v0.1.0):[/b] [url=https://www.virustotal.com/gui/file/071c51e1f4e579859277af3d4b4eb3917aae71628ce8a53c9d58daba9db35f77]0 detections[/url] ([code]071c51e1f4e579859277af3d4b4eb3917aae71628ce8a53c9d58daba9db35f77[/code])
[*][b]Transparent Permissions:[/b] Only accesses Kenshi / Workshop folders and its own config directory. No telemetry, no background service, no Steam credential access; network requests occur only when you check updates, import a Workshop collection, or run translations.
[/list]

[h2]Key Highlights[/h2]
[list]
[*][b]Ultra-Light & Fast (Rust + Tauri 2):[/b] ~11 MB standalone Windows build, Rayon parallel `.mod` header scanning, and zero-admin NTFS directory junctions for Steam Workshop mods (works seamlessly with FCS).
[*][b]Native Steam Workshop Collection Import:[/b] Paste any Steam Collection URL or ID from the Profile menu to compare installed vs. missing mods, open direct subscribe links, and apply the collection's order as a brand-new Profile without touching your current setup.
[*][b]Import List Diff Preview & Profiles:[/b] Preview exact [b]+enabled / -disabled / ~moved / !missing[/b] changes before importing any `.txt` mod list, and choose between creating a new Profile or overwriting the current one (with full Undo & 10 rotating backups).
[*][b]Auto-Find Missing Dependencies:[/b] Automatically resolves missing master/required mods via Steam Workshop metadata and links straight to their Workshop pages.
[*][b]Conflict Scan × AI Load-Order Export:[/b] Inspect data/asset/interior/exterior conflicts with winning values, fully-overridden mod detection, and automatic conflict summary injection when exporting load orders for AI sorting.
[*][b]Extensions — One-Click Multi-Language Mod Translation (Unilang):[/b] One-click install & launch Unilang to translate untranslated mod strings into [b]11 target languages[/b] (ZH, JA, KO, ES, FR, DE, PT-BR, RU, PL, TR, etc.) into a single incremental `Unilang_<LANG>_Patch.mod` — with built-in free translation fallback (zero API key required), official Kenshi `.po` glossary seeding, cross-mod deduplication, and instant cancel with partial patch save.
[*][b]11 UI Languages:[/b] English, 中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, Polski, Türkçe.
[/list]

[h2]Credits[/h2]
Based on the MIT-licensed [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url] by Derthi. Kenshi is a trademark of Lo-Fi Games; this tool is unofficial.
```

---

## 2. 简体中文 (Simplified Chinese Tab)

**标题：** `BEEP Kenshi 模组管理器 Plus（v1.5 · Rust 轻量重写）`

```bbcode
[h1]BEEP Kenshi 模组管理器 Plus（v1.5 · Rust / Tauri 2 重写）[/h1]

[b]轻量（约 11 MB）、极速、完全开源的 Kenshi 模组管理器[/b]——基于原版 BEEP 全量使用 Rust + Tauri 2 重写（体积从 Electron 版约 158 MB 压减至 11 MB），原生支持 11 国语言、Steam 创意工坊合集导入、导入列表 Diff 差异预览、缺失前置依赖自动查找、冲突检测联动 AI 排序导出，以及独立 [b]「扩展」[/b] 面板联动 [b]Unilang[/b] 一键多语言翻译模组。

[h2]快速启动（无需在游戏启动器勾选）[/h2]
本条目通过创意工坊直接分发独立桌面工具，[b]不需要[/b]在 Kenshi 游戏启动器中勾选启用。
[olist]
[*]点击上方「订阅」等待 Steam 下载完成。
[*]打开本工坊目录：[code]...\steamapps\workshop\content\233860\<工坊ID>\[/code]（或在 Steam 库 → Kenshi → 创意工坊 → 浏览本地文件）。
[*]直接双击运行 [b]beep-kenshi-mod-manager-plus.exe[/b]（建议右键 → 发送到 → 桌面快捷方式，方便以后启动；请保持 [code]WebView2Loader.dll[/code] 与主程序在同一目录）。
[*]若首次运行遇到 Windows「未知发布者」提示，点击「更多信息 → 仍要运行」即可。工坊版由 Steam 自动推送更新；独立签名版也可在 [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases/latest]GitHub Releases[/url] 获取。
[/olist]

[h2]开源与安全自证[/h2]
[list]
[*][b]100% 开源无加壳（MIT 协议）：[/b]全部源码公开于 [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]BEEP Plus GitHub[/url] 与 [url=https://github.com/lurmou/Unilang]Unilang GitHub[/url]，支持随时审查或自行编译。
[*][b]主程序 SHA-256 校验值（v1.5.0）：[/b][code]8ca4fdf7e013b124b372552e0a004b1fc45321fca3990db681937ca228a9f4bb[/code]
[*][b]Unilang 翻译扩展 VirusTotal（v0.1.0）：[/b][url=https://www.virustotal.com/gui/file/071c51e1f4e579859277af3d4b4eb3917aae71628ce8a53c9d58daba9db35f77]点击查看公开扫描结果（0 检出）[/url]（[code]071c51e1f4e579859277af3d4b4eb3917aae71628ce8a53c9d58daba9db35f77[/code]）
[*][b]权限透明：[/b]仅读写 Kenshi 目录、Mod 文件夹与工具自身配置，无后台驻留、无遥测统计、不读取 Steam 账号信息；仅在你主动检查更新、导入合集或使用翻译时发起网络请求。
[/list]

[h2]核心亮点[/h2]
[list]
[*][b]极速轻量（Rust + Tauri 2）：[/b]仅约 11 MB，Rayon 多线程并行扫描 `.mod`，支持免管理员权限创建 NTFS 目录联接，完美兼容官方编辑器 FCS。
[*][b]Steam 创意工坊合集原生导入：[/b]在档案菜单粘贴任意 Steam 合集链接或 ID，自动比对本地已装/未装模组，支持跳转一键订阅，并可新建独立配置方案按合集顺序启用，不破坏原有排序。
[*][b]导入列表 Diff 差异预览 + 多档案管理：[/b]导入 `.txt` 模组列表前清晰展示 [b]+新增启用 / -将被禁用 / ~排序变更 / !本地缺失[/b]，支持新建档案导入或覆盖当前档案（保留撤销与 10 份滚动备份）。
[*][b]缺失前置依赖自动查找：[/b]自动通过 Steam 工坊元数据定位缺失的前置 Mod 并提供直达订阅链接。
[*][b]深度冲突检测 × AI 排序联动：[/b]解析 `.mod` / `.level` 数据与资源覆盖冲突，分离完全被覆盖的无效 Mod；导出给 AI 排序时自动附带冲突摘要，辅助 AI 决策最终加载顺序。
[*][b]「扩展」一键安装与多语言翻译（联动 Unilang）：[/b]支持应用内一键下载安装 Unilang，内置免 Key 免费翻译兜底（也支持自定义大模型 API），自动导入 Kenshi 官方 8 国术语库、跨 Mod 去重、增量合并至单个 `Unilang_<LANG>_Patch.mod` 补丁，且中途取消自动保存已完成译文。
[*][b]11 国完整界面语言：[/b]简中、英、日、韩、西、法、德、葡、俄、波、土全部覆盖。
[/list]

[h2]致谢[/h2]
基于 Derthi 开源的 MIT 协议项目 [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url]。Kenshi 为 Lo-Fi Games 商标，本工具为非官方开源项目。
```
