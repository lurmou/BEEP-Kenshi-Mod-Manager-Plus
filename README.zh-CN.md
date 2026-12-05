# BEEP Kenshi Mod Manager Plus

[English](README.md) | **简体中文**

[![CI](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/actions/workflows/ci.yml/badge.svg)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lurmou/BEEP-Kenshi-Mod-Manager-Plus?label=release)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases)
[![License](https://img.shields.io/github/license/lurmou/BEEP-Kenshi-Mod-Manager-Plus)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-blue)](#下载)
[![Downloads](https://img.shields.io/github/downloads/lurmou/BEEP-Kenshi-Mod-Manager-Plus/total)](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases)

![BEEP Kenshi Mod Manager Plus 主界面](docs/screenshots/main.png)

BEEP Kenshi Mod Manager Plus 是 [Kenshi](https://store.steampowered.com/app/233860/Kenshi/) 的桌面模组管理器，支持 Steam 与 GOG 安装版本。模组按分类列排布，列的顺序即加载顺序；同时提供列表健康检查、加载顺序备份、多套加载档案、工坊更新与依赖检测、数据与资源冲突复查，以及供 AI 辅助排序使用的清单导出。

1.4 版使用 **Tauri 2 + Rust** 重写。Windows 发布包约 6.4 MB，相比 Electron 版的约 116 MB 明显缩小，因为应用改用系统 WebView2 运行时，不再打包 Chromium。

## 下载

从 [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases) 下载最新压缩包，解压至任意目录，运行 `beep-kenshi-mod-manager-plus.exe`。

- Windows 10 或 11，x64。
- 需要 Microsoft Edge WebView2 运行时。大多数当前 Windows 安装已自带；压缩包内包含 `WebView2Loader.dll`。
- 支持 Steam 与 GOG 版本的 Kenshi。

## 1.4 新增与改进

- **Tauri 2 + Rust 后端** — 替换 Electron 外壳、保留原有渲染层，体积降至约 11 MB（相比原版约 158 MB 大幅缩减），支持 Rayon 多线程并行扫描 `.mod` 与免管理员 NTFS 目录联接。
- **「扩展」面板与多语言一键翻译（联动 [Unilang](https://github.com/lurmou/Unilang)）** — 顶部独立「扩展」入口，支持 11 种目标翻译语言、自动导入 Kenshi 官方 8 国 `.po` 术语库、跨 Mod 去重、自适应并发、增量合并至单个 `Unilang_<LANG>_Patch.mod` 补丁，以及中途取消自动保存已完成译文。
- **Steam 创意工坊合集原生导入** — 在档案菜单中粘贴任意 Steam 合集链接或 ID，自动比对本地已装/缺失模组，支持跳转订阅并新建独立档案按合集顺序启用。
- **导入列表 Diff 差异预览** — 导入 `.txt` 模组列表前高亮展示 `+新增启用 / -将被禁用 / ~排序变更 / !本地缺失`，支持新建档案导入或覆盖当前档案。
- **缺失前置依赖自动查找** — 通过 Steam 工坊元数据自动定位缺失依赖并提供直达订阅链接。
- **健康检查** — 集中列出真正需要决策的问题，并直接修复缺失/未启用依赖、加载顺序、重名副本、工坊更新与无法解析的模组文件。
- **加载顺序备份** — 每次修改前保留上一份 `mods.cfg`，最近十份带时间戳的备份可在应用内恢复。
- **加载档案** — 保存并切换多套启用方案。切换档案不会立即改写 `mods.cfg`，只有保存或启动游戏时才写入。
- **重名 `.mod` 处理** — 两个工坊项目使用同一文件名时，两份副本都会显示，被遮蔽的一份会标记，由玩家选择实际加载哪一份。
- **依赖图** — 查看每个模组的依赖状态，一键启用全部已安装依赖，并在每个分类内部按稳定拓扑排序修复加载顺序。
- **工坊更新检测** — 记住上次见过的工坊更新时间，标记之后有更新或新增的模组。
- **冲突复查** — 冲突改为可复查的重叠项，而不是报错。完全被覆盖的模组单独列出，可逐个查看对手，并用本地优化器预览冲突更少的顺序后再应用。
- **签名更新** — 发布包使用 SHA-256 与绑定应用版本的 Minisign 签名校验。

## 界面截图

### 健康检查

![健康检查](docs/screenshots/health.png)

健康中心打开时只显示需要决策的内容。重名副本、依赖问题、工坊更新、未链接的工坊模组与解析失败按分区列出，每项旁边都有对应操作。较长的列表收在 **更多信息** 后面。

### 冲突复查

![冲突复查](docs/screenshots/conflicts.png)

总览会把“完全被覆盖、当前不生效”的模组与“仅部分重叠、无需处理”的模组分开。前者显示名称、冲突条目数和一键 **禁用模组** 操作。

### 冲突详情

![冲突详情](docs/screenshots/conflict-detail.png)

选中模组后无需离开冲突页即可查看描述与元数据。每个对手会标明它是覆盖当前模组、被当前模组覆盖，还是双方都被第三方覆盖，并提供把当前模组移到该对手之前或之后的按钮。**自动优化顺序** 会先预览一个本地优化后的顺序。

## 功能

### 模组排序

- **分类列** — 模组归入可自定义的分类列。加载顺序按从左到右、从上到下读取。
- **拖放** — 在分类内调整顺序，或跨分类移动。拖动分类标题可调整分类本身的顺序。
- **多选** — Ctrl+点击切换选中，Shift+点击选择范围。右键可将所选模组整体移至某分类。
- **组拖拽** — 多个选中模组同时拖动，并预览其名称。
- **未分类列固定** — 将未分类模组固定在可调宽度的侧栏。
- **横向与纵向布局** — 列视图或堆叠列表视图。
- **保留既有顺序** — 首次扫描读取 `mods.cfg` 的现有顺序，而非按字母排序。
- **重名副本** — 同名的 `.mod` 文件并排显示，标出当前加载的一份，并可切换到被遮蔽的一份。

### 分类

- **重命名** — 点击分类名，或使用右键菜单。
- **标题控件** — 标题保留色块与折叠按钮。重命名、更改颜色、启用/禁用本列全部模组、前移/后移、删除，均位于标题的右键菜单。
- **调整顺序** — 拖动标题，或使用右键菜单的前移/后移。
- **汉化 / 译本分类** — 默认分类集中位于 Economy 之后。汉化补丁替换的是其他模组同样使用的文本，因此最后加载。
- **重置分类** — 恢复默认分类集。

### 健康中心与安全网

- **决策优先** — 弹窗先列出需要玩家选择的问题，而不是一屏统计数字。
- **重名决策** — 切换到另一份副本，或保持当前副本；确认后不再计入徽标。
- **缺失与未启用依赖** — 缺失依赖可直接搜索工坊，已安装但未启用的依赖可一键启用。
- **自动修复** — 启用未启用依赖并修复加载顺序，支持一次撤销。
- **工坊更新** — 打开工坊页面，或标记为已处理。
- **未链接的工坊模组** — 仅作提示。只有工坊模组没有出现在 Kenshi 启动器时才需要链接。
- **无法解析的模组文件** — 在资源管理器中定位并打开所在文件夹。
- **轮转备份** — 上一份 `mods.cfg` 保留为 `mods.cfg.backup`，另有最多十份带时间戳的 `mods.cfg.bak-*`。
- **恢复** — 从“更多”菜单选择备份。恢复前会先备份当前顺序，因此恢复本身也可回退。

### 加载档案

- **按档案保存** — 分类、归属、顺序、备注与启用集合均按档案保存。
- **切换行为** — 切换档案不会自动写入 `mods.cfg`，状态栏会提示保存或启动游戏。
- **管理** — 以当前状态新建档案、重命名或删除；至少保留一个档案。
- **启动迁移** — 已有配置在首次启动时自动生成 `Default` 档案。

### 依赖检测

- **缺失依赖** — 依赖未安装的模组会被标记。
- **依赖未启用** — 依赖存在但处于禁用状态时提示。
- **加载顺序校验** — 依赖排在其调用方之后时报告。
- **完整依赖图** — 列出所有带依赖的模组、状态，以及定位模组或启用依赖的操作。
- **一键补全** — 启用已安装依赖的传递闭包；未安装的依赖会汇总提示。
- **顺序修复** — 在每个分类内部做稳定拓扑排序。仍位于更晚分类的跨分类依赖会在完成后报告。
- **状态栏汇总** — 实时显示依赖问题数量。

### 工坊更新

- **时间戳基线** — 首次检查记录已安装工坊模组的 `time_updated`，后续检查与基线比较。
- **手动检查** — 不会自动联网，检查由健康中心发起。
- **卡片徽标** — 有更新的模组会在卡片和健康中心标记。
- **标记已处理** — 可逐项标记，标记后更新存储的基线。

### 冲突检测

- **数据冲突** — 解析 `.mod` 文件、关卡数据与室内数据，识别被多个模组修改的同一游戏数据。
- **显示具体值** — 展开任一冲突属性可查看各模组设置的值，并标出实际生效的值。
- **同值过滤** — 所有模组设为相同值的条目不计为冲突。
- **资源覆盖** — 扫描模组目录，识别模型、贴图、音效的文件级覆盖。
- **关卡数据解析** — 解析 `.level` 文件，在物品与属性级别检测室外与室内冲突。
- **完全被覆盖检测** — 在冲突条目中一次都未生效的模组会与部分重叠分开显示。
- **复查操作** — 将模组移到某个对手之前或之后、禁用它，或打开模组页面。
- **本地优化器** — 用贪心搜索给出完全被覆盖模组更少的顺序，应用前先预览。
- **过期提示** — 启用集合变化后，上一次扫描会标记为过期并提供重扫。
- **冲突类型标签** — 数据类型按界面语言显示，原始标识放在提示中。

### 冲突地图

- **世界地图** — 由游戏 GUI 地图贴图转换而来。
- **区域标记** — 存在冲突的区域会被标出，点击查看详情。
- **缩放与平移** — 滚轮以光标为中心缩放，拖动平移。
- **室外/室内切换** — 在世界放置与建筑内部之间切换。
- **按生效模组分组的侧栏** — 可折叠分组，内含各区域条目。
- **联动导航** — 点击地图区域定位侧栏条目，反之亦然。

### 导入与导出

- **导出列表** — 将分类、加载顺序与启用状态写入文本文件。
- **导入列表（BEEP 格式）** — 从导出文件恢复分类、顺序与启用状态。
- **导入列表（通用）** — 应用纯 `.mod` 文件名列表。
- **模组包** — 保存与恢复完整配置。

### AI 辅助排序

- **AI 排序导出** — 汇总工坊描述，生成供外部助手使用的文本文件。
- **AI 排序导入** — 将助手的回复应用为分类与顺序。
- 应用不会自动发送数据；仅访问 Steam 的公开 API，文件由用户自行传递。
- 面向 Claude 与 ChatGPT 编写。

**操作步骤**

1. 打开 **Packs** 标签页保存一个模组包，作为还原点。
2. 选择 **AI 排序导出** 并选择模式。`仅未分类` 结果最准确；`全部模组精简` 适用于数百个模组。
3. 保存 `.txt` 文件，将其完整内容粘贴至助手。
4. 复制完整回复，包含 `[分类]` 行。
5. 选择 **AI 排序导入**，粘贴回复，点击 **应用顺序**。

回复须包含方括号分类标题，其后为 `filename.mod` 行：

```text
[UI, Graphics, Performance]
Dark UI.mod
Nice Map.mod

[Animations]
AnimationOverhaul.mod
```

解析规则：

- 分类名与文件名不区分大小写（`.MOD` 亦可）。
- 列表标记（`-`、`*`、`1.`）与行尾注释会被去除。
- `[UI]` 这类缩写标题可匹配 `UI, Graphics, Performance`。
- 归类到不存在分类的文件名会作为未匹配项报告，不会改派至其他分类。

### 其他

- **Steam 与 GOG 检测** — 搜索 Steam 库、GOG Galaxy 注册表项及常见安装路径。
- **模组备注** — 按模组保存，卡片上以铅笔图标标记。
- **主题** — Kenshi（暖色）与深色。
- **使用教程** — 教程标签页内置完整说明。
- **预览图** — 详情面板显示工坊缩略图。
- **内置浏览** — 模组页面、模组制作指南与工坊在应用内打开。
- **撤销** — 破坏性的列表操作可以撤销。
- **保留界面状态** — 选中项、分类折叠状态与滚动位置在刷新后保留。
- **更新检查** — 启动时执行，通过工具栏菜单标记提示可用性，不弹出对话框。
- **启动游戏** — 保存加载顺序并启动 Kenshi。
- **语言包** — 内置中文、英文、日文、韩文、俄文、德文、法文、西班牙文、葡萄牙文、波兰文与土耳其文。1.4 新增的文案若尚未翻译，会回退为英文。

### 设置

- **界面缩放** — 90% 至 150%，通过 WebView2 缩放实现，所有尺寸等比变化。
- **分类列宽度** — 175 至 280 px。
- **地图缩放速度** 与 **分类列滚动速度**。
- **网络代理** — 用于更新检查与工坊元数据的 HTTP 代理地址，附连接测试。留空则直连。支持经 HTTP 代理访问 HTTPS；不支持 SOCKS5。

## 安装

### 使用发布包

1. 从 [Releases](https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus/releases) 下载最新压缩包。
2. 解压至任意目录。
3. 运行 `beep-kenshi-mod-manager-plus.exe`。

压缩包内包含可执行文件与 `WebView2Loader.dll`，两者需放在同一目录。

### 从源码运行

前置条件：

- Node.js 20 或更新版本。
- Rust stable。MSVC 或 GNU Windows 工具链均可，推荐 MSVC Build Tools。
- WebView2 运行时。
- Tauri CLI 已声明为开发依赖，由 `npm install` 安装。

```bash
git clone https://github.com/lurmou/BEEP-Kenshi-Mod-Manager-Plus.git
cd BEEP-Kenshi-Mod-Manager-Plus
npm install
npm run tauri:dev
```

### 构建发布包

```bash
npm run tauri:build
npm run tauri:zip
```

可执行文件位于 `src-tauri/target/release/`，发布包位于 `dist-tauri/BEEP-Plus-<version>-win.zip`，并生成 `.sha256` 与 `.sig`。

`tauri:zip` 会为应用内更新签名。将 `TAURI_SIGNING_PRIVATE_KEY_PATH` 指向私钥；本地测试构建可设置 `BEEP_ALLOW_UNSIGNED=1`。私钥不得提交到仓库。

### 旧版 Electron 构建

原 Electron 后端仍保留作参考：`main.js`、`preload.js`、`lib/` 与 `worker/`。1.4 发布版不使用它。`npm start` 与 `npm run build` 仍指向旧构建；当前应用请使用上面的 `tauri:*` 脚本。

## 仓库结构

```text
renderer/                 共用界面：HTML、CSS、JavaScript 与语言包
  app.js                  应用逻辑
  tauri-adapter.js        window.api 到 Tauri 命令的桥接层
  locales/                界面翻译
src-tauri/                当前后端：Tauri 2 与 Rust
  src/                    命令、模组发现、冲突分析、更新器
  capabilities/           Tauri 权限
  tauri.conf.json         窗口与构建配置
docs/
  screenshots/            README 使用的截图
  superpowers/            设计规格与实现计划
tools/                    打包与数据库辅助脚本
main.js、preload.js、     旧版 Electron 后端（仅作参考）
lib/、worker/
```

后端架构、数据格式、更新链路与开发注意事项见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 实现说明

- 模组从 `{GamePath}/Mods/` 与 Steam 工坊（`steamapps/workshop/content/233860/`）读取。工坊模组就地读取，不复制到游戏目录。
- 元数据（作者、描述、依赖）读取自二进制 `.mod` 文件头。
- 依赖以大小写不敏感的子串匹配，保持原版 BEEP 的行为。
- 冲突检测解析 `.mod` 文件的数据冲突、`.level` 文件的世界与室内冲突，并扫描目录中的资源覆盖。扫描在 Rust 阻塞线程上运行并报告进度。
- 带区域坐标的关卡物品会映射到世界地图。
- 加载顺序写入 `{GamePath}/data/mods.cfg`，与 Kenshi 读取的是同一文件。写入是原子的，旧文件会保留为备份。
- 分类、归属、备注、档案与启用集合保存在 `%APPDATA%\com.beepkenshi.modmanagerplus\config.json`。
- 首次启动会自动导入旧 Electron 配置，依次查找 `%APPDATA%\beep-kenshi-mod-manager-plus\`、`%APPDATA%\BEEP Kenshi Mod Manager Plus\` 与 `%APPDATA%\BEEP Kenshi Mod Manager\`。
- 覆盖 `config.json` 前，上一份文件会复制为 `config.json.bak`。

## 更新与签名

- 应用内更新查询 GitHub 最新发布，选择 Windows `.zip` 资产，下载后校验 SHA-256、Minisign 签名及绑定版本，然后替换可执行文件并重启。
- 发布资产为 `BEEP-Plus-<version>-win.zip`、`BEEP-Plus-<version>-win.zip.sha256` 与 `BEEP-Plus-<version>-win.zip.sig`。
- 更新公钥内嵌在 `src-tauri/src/updater.rs`；私钥保存在仓库之外。

## 疑难排查

**点击应用顺序后没有变化。**
对话框会保持打开并说明原因。常见原因有两类：

1. 回复中没有 `[分类]` 标题。解析器要求至少存在一个方括号标题，才会接受文件名。
2. 回复使用了不存在的分类名。名称按大小写不敏感匹配并支持前缀回退；`[Weapons]` 不会匹配 `Armor & Weapons`。

**只有部分列表被应用。**
状态栏会报告未匹配的文件名与分类名数量。按 `Ctrl+Shift+I` 打开开发者工具，控制台会以 `[BEEP Plus]` 前缀列出具体条目。

**切换重名副本失败，提示“客户端没有所需的特权”（Windows 错误 1314）。**
切换同名模组的加载副本会更新 `Kenshi/Mods` 中的目录符号链接。创建符号链接需要 Windows 开发者模式或管理员权限。应用会说明该要求，并可在以所需权限重启后完成切换。**未链接的工坊模组** 分区管理的也是这些链接；仅当工坊模组没有出现在 Kenshi 启动器时才需要链接。

**健康徽标显示了未链接的工坊模组。**
这些模组已安装在工坊目录，但 `Kenshi/Mods` 中没有对应的目录链接。Kenshi 的 Steam 版通常无需链接即可加载，因此该分区只作提示。仅当启动器没有列出它们时才使用 **全部链接**。

**保存或恢复出错。**
可从应用数据目录恢复 `config.json.bak`，或使用 **更多 → 恢复加载顺序** 回滚 `mods.cfg`。带时间戳的备份与 `mods.cfg` 位于同一目录（`Kenshi/data/`）。

## 致谢与第三方资源

- 应用代码：MIT 许可，原作者 **Derthi**，修改者 **lurmou** — 见 [LICENSE](LICENSE)。
- `renderer/kenshi-map.jpg` 由 Kenshi 游戏内 GUI 地图贴图转换而来，Beep 美术资源来自 Kenshi。二者版权归 **Lo-Fi Games** 所有，不在 MIT 许可范围内，收录用途与原项目一致，均为非商业的玩家用途。
- Kenshi 是 Lo-Fi Games 的商标。本工具为非官方工具，与 Lo-Fi Games 无隶属关系，亦未获其背书。

第三方归属集中列在 [NOTICE.md](NOTICE.md)。

开发约定、构建验证与发布步骤见 [CONTRIBUTING.md](CONTRIBUTING.md)。社区参与适用 [行为准则](CODE_OF_CONDUCT.md)。

## 许可证

[MIT](LICENSE)
