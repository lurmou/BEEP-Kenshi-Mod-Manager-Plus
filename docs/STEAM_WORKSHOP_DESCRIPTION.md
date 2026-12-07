# Steam Workshop Multi-Language Descriptions (BBCode)

> Paste each block into its corresponding language tab under **Edit Title & Description → Language dropdown** on Steam Workshop (`id=3851327721`).

---

## 1. English (Default Tab)

**Title:** `BEEP Kenshi Mod Manager Plus`

```bbcode
[h1]BEEP Kenshi Mod Manager Plus (v1.5.0)[/h1]
An open-source, lightweight Kenshi mod manager for Windows 10/11, extended from Derthi's BEEP Kenshi Mod Manager. Designed for managing medium-to-large mod lists cleanly, with dedicated support for multi-playthrough profiles, Steam Workshop collections, binary conflict inspection, conflict-aware AI sorting, and one-click multi-language mod translation.

[b]Notice:[/b] This item is a standalone desktop application, not an in-game mod. You do not need to enable it in the Kenshi launcher.

[h2]Key Additions & Enhancements in Plus[/h2]
[list]
[*][b]Lightweight & Responsive:[/b] Compact standalone executable with fast startup, low memory usage, and responsive scanning across large mod lists.
[*][b]Integrated Multi-Language Mod Translation (Unilang):[/b] Install and launch the open-source [b]Unilang[/b] extension directly inside the manager. Automatically detects untranslated strings across your active load order and consolidates them into a single patch ([code]Unilang_<LANG>_Patch.mod[/code]) supporting 11 target languages, with a built-in free translation channel, optional custom AI/translation APIs, official Kenshi glossary alignment, and automatic progress saving on cancellation.
[*][b]Steam Workshop Collection Management:[/b] Paste any Workshop collection link to inspect installed vs. missing mods and total download size. Create an isolated profile in one click using either [b]Standard 12 Categories[/b] (preserving existing category assignments for easy sorting) or [b]Keep Collection Order[/b] (preserving curated modpack order), paired with an [b]Active Only[/b] board filter.
[*][b]Multi-Playthrough Profiles & Import Diff Preview:[/b] Maintain independent mod configurations and load orders for different saves or modpacks and switch in one click. Importing a [code].txt[/code] mod list previews all added, removed, repositioned, and missing mods before applying.
[*][b]Enhanced Health Check & Backup Safety:[/b] Automatically looks up missing prerequisite filenames on Steam Workshop with direct links, manages duplicate local/Workshop copies with explicit winner selection, and keeps the last 10 automatic load-order backups alongside instant undo.
[*][b]Extended Conflict Analysis & Conflict-Aware AI Sorting:[/b] Supports newer Kenshi mod file formats for complete conflict detection across items, dialogue, characters, textures, and world-map zones. AI Sort exports include detected conflict summaries and completely overridden mod warnings, with compact single-file, auto-split batch (≤50 KB per file), and completeness verification options.
[*][b]Direct FCS Linking:[/b] Links Workshop mods into Kenshi's Forgotten Construction Set without manual folder copying or elevated administrator prompts.
[/list]

[h2]Core Capabilities[/h2]
[list]
[*][b]Visual Category Board:[/b] Color-coded drag-and-drop columns (load order reads left to right, top to bottom), global search, per-mod notes, [b]Active Only[/b] view toggle, and alerts when active mods in Uncategorized would load after patches or translations.
[*][b]Conflict & World-Map Inspector:[/b] Clearly identifies which mod takes effect for each overlapping record, flags completely overridden mods, visualizes world-map sector conflicts, and previews local order optimizations.
[*][b]Dependency & Update Checks:[/b] One-click enable installed prerequisites, fix dependency load order, and highlight recently updated Workshop mods.
[*][b]Broad Compatibility:[/b] Supports both Steam and GOG editions of Kenshi, Dark and Kenshi themes, and 11 interface languages.
[/list]

[h2]Usage & Updates[/h2]
[olist]
[*]Click [b]Subscribe[/b] above and wait for Steam to finish downloading.
[*]Open the Workshop folder: [code]...\steamapps\workshop\content\233860\3851327721\[/code] (or Steam → Library → Kenshi → Workshop → Browse local files).
[*]Run [code]beep-kenshi-mod-manager-plus.exe[/code] (keep [code]WebView2Loader.dll[/code] in the same folder; right-click the executable → Send to → Desktop to create a shortcut).
[*]Workshop copies update automatically through Steam. Standalone archives are also published on [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases/latest]GitHub Releases[/url].
[/olist]

[h2]Open Source, Privacy & Security Verification[/h2]
[list]
[*][b]Open Source (MIT License):[/b] [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]BEEP Kenshi Mod Manager Plus[/url] · [url=https://github.com/lurmou/Unilang]Unilang Translator[/url].
[*][b]Privacy & Permissions:[/b] Accesses only Kenshi/Workshop folders and its own configuration directory. No telemetry, no background daemon, and never accesses Steam account credentials. Network requests occur only when you explicitly check updates, query Workshop details/collections, or run translations.
[*][b]Windows SmartScreen Notice:[/b] Because the release is not signed with a commercial certificate, Windows may display a prompt on first launch — select [b]More info → Run anyway[/b].
[*][b]Main Executable (v1.5.0) SHA-256:[/b] [code]88c941764f4b9a77aac2088df55e0d6be8a31c10e4f8ce2263e5a39e308cffb5[/code] (verifiable via GitHub Releases & VirusTotal).
[*][b]Unilang Extension (v0.1.0) SHA-256:[/b] [code]838fa31073d2af0b4d3157acdeaff4c41abaad4c36e19343c12dcb3cbd36b117[/code] (verifiable via GitHub Releases & VirusTotal).
[/list]

[h2]Credits & Disclaimer[/h2]
Built upon [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url] by Derthi (MIT License), with gratitude to the original project. Kenshi is a trademark of Lo-Fi Games; this is an unofficial community tool.
```

---

## 2. 简体中文 (Simplified Chinese Tab)

**标题：** `BEEP Kenshi 模组管理器 Plus`

```bbcode
[h1]BEEP Kenshi 模组管理器 Plus (v1.5.0)[/h1]
基于 Derthi 开源的 BEEP Kenshi Mod Manager 扩展开发的轻量级开源 Kenshi 独立模组管理器（Windows 10/11）。面向中大型模组列表管理场景，重点扩展了多存档配置方案、Steam 创意工坊合集管理、深度冲突分析、结合冲突数据的 AI 辅助排序，以及一键多语言模组翻译能力。

[b]说明：[/b]本条目为独立桌面应用程序，并非游戏内模组，无需在 Kenshi 游戏启动器中勾选启用。

[h2]Plus 版本重点新增与增强功能[/h2]
[list]
[*][b]轻量化桌面体验：[/b]体积精简、启动迅速、内存占用低，管理上百个模组时扫描与操作流畅稳定。
[*][b]集成一键多语言模组翻译（Unilang 扩展）：[/b]可在软件内直接安装并启动开源扩展 [b]Unilang[/b]。自动识别当前加载顺序中尚未翻译的模组文本，统一合并生成单个补丁文件（[code]Unilang_<LANG>_Patch.mod[/code]，支持 11 种目标语言）；内置免费翻译通道，亦支持接入自定义大模型或翻译 API，自动结合 Kenshi 官方术语库统一专有名词，并支持中途取消时自动保存已完成进度。
[*][b]Steam 创意工坊合集管理：[/b]粘贴工坊合集链接即可查看已安装/缺失模组数量与待下载体积，支持一键创建独立配置方案——可选[b]「标准 12 分类」[/b]（沿用已有分类以便继续整理）或[b]「保留合集原序」[/b]（保留整合包原始加载顺序），并配合看板[b]「仅看已启用」[/b]视图开关过滤未启用模组。
[*][b]多套存档配置方案与导入差异预览：[/b]可为不同存档或整合包维护各自独立的启用列表与排序并一键切换；导入外部 [code].txt[/code] 模组列表前先完整预览新增、禁用、移位及缺失项，确认后再决定新建方案或覆盖当前方案。
[*][b]增强型健康检查与自动备份：[/b]检测到缺失前置时自动检索 Steam 创意工坊并提供直达订阅链接；清晰展示本地与工坊同名重复副本并支持指定生效版本；内置操作撤销及最近 10 份加载顺序自动备份还原。
[*][b]扩展冲突检测与结合冲突数据的 AI 排序：[/b]完整支持新版 Kenshi 模组格式解析，准确识别物品、对话、角色、贴图及世界地图区块覆盖关系；AI 排序导出附带真实冲突摘要与完全被覆盖模组清单，提供精简单文件、自动分批（单文件 ≤50 KB）与防截断完整性校验。
[*][b]便捷直连官方编辑器 FCS：[/b]无需手动复制文件夹或频繁提升管理员权限，即可让 FCS 直接识别并编辑创意工坊模组。
[/list]

[h2]基础与日常管理功能[/h2]
[list]
[*][b]可视化分类看板：[/b]支持自定义彩色分类列与拖拽排序（从左到右、从上到下即为加载顺序），提供全局搜索定位、单模组个人备注、「仅看已启用」视图切换，以及「未分类中已启用模组排在汉化/补丁之后」的提示。
[*][b]冲突与世界地图视图：[/b]明确标注每处冲突最终生效的模组，高亮完全被覆盖的无效模组，可视化展示 Kenshi 世界地图区块冲突分布，并支持本地排序优化预览。
[*][b]依赖修复与更新提醒：[/b]一键启用已装前置、自动修正前置加载顺序、标记近期更新的创意工坊模组。
[*][b]广泛兼容与双主题：[/b]兼容 Steam 与 GOG 版 Kenshi，内置暗色与 Kenshi 经典暖棕双主题及 11 种界面语言。
[/list]

[h2]使用方法与更新说明[/h2]
[olist]
[*]点击上方「订阅」并等待 Steam 客户端下载完成。
[*]打开本条目对应的本地工坊目录：[code]...\steamapps\workshop\content\233860\3851327721\[/code]（或在 Steam 库中进入 Kenshi → 创意工坊 → 浏览本地文件）。
[*]直接运行 [code]beep-kenshi-mod-manager-plus.exe[/code]（请保持 [code]WebView2Loader.dll[/code] 与主程序在同一目录；可右键主程序 → 发送到 → 桌面快捷方式以便日常启动）。
[*]工坊版由 Steam 自动推送更新；独立发布包亦可从 [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases/latest]GitHub Releases[/url] 获取。
[/olist]

[h2]开源说明、权限边界与安全校验[/h2]
[list]
[*][b]开源许可（MIT 协议）：[/b][url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]BEEP Kenshi Mod Manager Plus[/url] · [url=https://github.com/lurmou/Unilang]Unilang 翻译扩展[/url]，源码完全公开，欢迎审查或自行构建。
[*][b]权限与隐私说明：[/b]仅访问 Kenshi 游戏目录、创意工坊目录及程序自身配置目录；无后台常驻、无数据统计、不读取 Steam 账号信息。仅在用户主动检查更新、查询工坊信息/合集或执行翻译时发起网络请求。
[*][b]Windows 安全提示说明：[/b]因未使用付费商业代码签名证书，首次运行可能弹出系统提示，选择「更多信息 → 仍要运行」即可。
[*][b]主程序校验（v1.5.0）：[/b]SHA-256 [code]88c941764f4b9a77aac2088df55e0d6be8a31c10e4f8ce2263e5a39e308cffb5[/code]（可通过 GitHub Releases 与 VirusTotal 核验）。
[*][b]Unilang 扩展校验（v0.1.0）：[/b]SHA-256 [code]838fa31073d2af0b4d3157acdeaff4c41abaad4c36e19343c12dcb3cbd36b117[/code]（可通过 GitHub Releases 与 VirusTotal 核验）。
[/list]

[h2]致谢与声明[/h2]
本项目基于 Derthi 开源的 [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url]（MIT 协议）开发扩展，谨向原作者致谢。Kenshi 为 Lo-Fi Games 注册商标，本工具为非官方社区开源项目。
```
