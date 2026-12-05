# Steam Workshop Multi-Language Descriptions (BBCode)

> Steam Workshop natively supports per-language titles and descriptions (under **Edit Title & Description → Language dropdown**).
> Paste each block into its corresponding language tab on Steam; English serves as the default fallback for all other regions.

---

## 1. English (Default Tab)

**Title:** `BEEP Kenshi Mod Manager Plus (v1.4 · Rust / Tauri 2)`

```bbcode
[h1]BEEP Kenshi Mod Manager Plus (v1.4 · Rust / Tauri 2)[/h1]

[b]A lightweight (~11 MB), fast, open-source mod manager for Kenshi[/b] — rewritten from Electron in Rust + Tauri 2 (down from ~158 MB), with 11 UI languages, native Steam Workshop Collection import, import-list diff preview, auto-dependency finder, conflict visualization, and a dedicated [b]Extensions[/b] panel for one-click multi-language AI mod translation via [b]Unilang[/b].

[quote][b]Download:[/b] Subscribing on Steam Workshop helps others discover this tool. Grab the latest signed Windows build from GitHub below (includes built-in auto-updater):
[url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases]GitHub Releases (Download)[/url] · [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]Source Code (MIT)[/url] · [url=https://github.com/lurmou/Unilang]Unilang Multi-Game Translator[/url][/quote]

[h2]Key Highlights[/h2]
[list]
[*][b]Ultra-Light & Fast (Rust + Tauri 2):[/b] ~11 MB standalone Windows build, Rayon parallel `.mod` header scanning, and zero-admin NTFS directory junctions for Steam Workshop mods (works seamlessly with FCS).
[*][b]Native Steam Workshop Collection Import:[/b] Paste any Steam Collection URL or ID from the Profile menu to compare installed vs. missing mods, open direct subscribe links, and apply the collection's order as a brand-new Profile without touching your current setup.
[*][b]Import List Diff Preview & Profiles:[/b] Preview exact [b]+enabled / -disabled / ~moved / !missing[/b] changes before importing any `.txt` mod list, and choose between creating a new Profile or overwriting the current one (with full Undo & 10 rotating backups).
[*][b]Auto-Find Missing Dependencies:[/b] Automatically resolves missing master/required mods via Steam Workshop metadata and links straight to their Workshop pages.
[*][b]Deep Conflict Review & Interactive World Map:[/b] Inspect data/asset/interior/exterior conflicts with winning values, fully-overridden mod detection, and local load-order optimization.
[*][b]Extensions — One-Click Multi-Language Mod Translation (Unilang):[/b] Connect with Unilang to translate untranslated mod strings into [b]11 target languages[/b] (ZH, JA, KO, ES, FR, DE, PT-BR, RU, PL, TR, etc.) into a single incremental `Unilang_<LANG>_Patch.mod` — with official Kenshi `.po` glossary seeding, cross-mod deduplication, adaptive concurrency, and instant cancel with partial patch save.
[*][b]11 UI Languages & Signed Auto-Updates:[/b] English, 中文, 日本語, 한국어, Español, Français, Deutsch, Português, Русский, Polski, Türkçe.
[/list]

[h2]Credits[/h2]
Based on the MIT-licensed [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url] by Derthi.
```

---

## 2. 简体中文 (Simplified Chinese Tab)

**标题：** `BEEP Kenshi 模组管理器 Plus（v1.4 · Rust 轻量重写）`

```bbcode
[h1]BEEP Kenshi 模组管理器 Plus（v1.4 · Rust / Tauri 2 重写）[/h1]

[b]轻量（约 11 MB）、极速、完全开源的 Kenshi 模组管理器[/b]——基于原版 BEEP 全量使用 Rust + Tauri 2 重写（体积从 Electron 版约 158 MB 压减至 11 MB），原生支持 11 国语言、Steam 创意工坊合集导入、导入列表 Diff 差异预览、缺失前置依赖自动查找、冲突地图可视化，以及独立 [b]「扩展」[/b] 面板联动 [b]Unilang[/b] 一键多语言翻译模组。

[quote][b]下载说明：[/b]欢迎订阅收藏帮助更多人发现本项目，程序本体请前往 GitHub Releases 下载（自带签名校验与一键自动更新）：
[url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases]GitHub Releases 下载[/url] · [url=https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus]开源仓库（MIT）[/url] · [url=https://github.com/lurmou/Unilang]Unilang 多游戏翻译扩展[/url][/quote]

[h2]核心亮点[/h2]
[list]
[*][b]极速轻量（Rust + Tauri 2）：[/b]仅约 11 MB，Rayon 多线程并行扫描 `.mod`，支持免管理员权限创建 NTFS 目录联接，完美兼容官方编辑器 FCS。
[*][b]Steam 创意工坊合集原生导入：[/b]在档案菜单粘贴任意 Steam 合集链接或 ID，自动比对本地已装/未装模组，支持跳转一键订阅，并可新建独立配置方案按合集顺序启用，不破坏原有排序。
[*][b]导入列表 Diff 差异预览 + 多档案管理：[/b]导入 `.txt` 模组列表前清晰展示 [b]+新增启用 / -将被禁用 / ~排序变更 / !本地缺失[/b]，支持新建档案导入或覆盖当前档案（保留撤销与 10 份滚动备份）。
[*][b]缺失前置依赖自动查找：[/b]自动通过 Steam 工坊元数据定位缺失的前置 Mod 并提供直达订阅链接。
[*][b]深度冲突审阅与世界地图：[/b]解析 `.mod` / `.level` 数据与资源覆盖冲突，分离完全被覆盖的无效 Mod，支持本地自动优化排序。
[*][b]「扩展」一键多语言翻译（联动 Unilang）：[/b]自动扫描加载顺序中未翻译的条目，支持 [b]11 种目标语言[/b]，自动导入 Kenshi 官方 8 国术语库、跨 Mod 去重、自适应并发、增量合并至单个 `Unilang_<LANG>_Patch.mod` 补丁，且中途取消自动保存已完成译文。
[*][b]11 国完整界面语言：[/b]简中、英、日、韩、西、法、德、葡、俄、波、土全部覆盖。
[/list]

[h2]致谢[/h2]
基于 Derthi 开源的 MIT 协议项目 [url=https://github.com/Derthi/BEEP-Kenshi-Mod-Manager]BEEP Kenshi Mod Manager[/url]。
```
