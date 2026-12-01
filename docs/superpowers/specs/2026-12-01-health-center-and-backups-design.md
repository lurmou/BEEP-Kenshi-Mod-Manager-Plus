# 健康中心与加载顺序备份 — 设计规格

日期：2026-12-01
范围：BEEP Kenshi Mod Manager Plus 1.4 Tauri 版
状态：已与用户确认，待实现

## 目标

给玩家一个"保存前后都安心"的最小安全网：

1. 一处集中看到当前模组列表的可操作问题（重名副本、缺失依赖、未链接的工坊模组、解析失败、冲突摘要），并能直接定位或修复。
2. 每次写入 `data/mods.cfg` 前自动保留可回滚的历史，并提供恢复入口。

## 非目标（本增量不做）

- Profiles / 多档案
- 工坊更新检测
- 依赖拓扑排序
- 列内筛选徽标
- 增量 DOM 渲染
- 游戏进程检测

## 1. 健康中心

### 入口与视觉

- 在工具栏 `Check Conflicts` 左侧新增按钮 `健康`，右侧带数字徽标。
- 徽标数字 = 重名组数 + 缺失依赖条目数 + 未链接的工坊模组数 + 解析失败文件数。
  - 冲突数不计入徽标（可能很大，且已有独立按钮）。
  - 0：绿色/中性；有问题：琥珀色；存在解析失败：红色。
- `renderColumns()` 末尾重算徽标（O(n)，n 为模组数）；冲突扫描、链接/取消链接、切换副本、保存/恢复后同样会经过刷新或显式重算。

### 弹窗结构

复用现有 `.modal-overlay` + `.modal-box`，新增 `#health-modal`。

- 标题：健康检查
- 分区（没有内容的区块不渲染）：
  1. **重名副本**：文件名、当前加载路径、被遮蔽路径；每个被遮蔽副本一个"切换到此副本"按钮（调用现有 `useDuplicateCopy`）。切换完成后弹窗内容刷新。
  2. **缺失依赖**：每行 `模组 → 依赖名（未安装 / 未启用）`；未启用且已安装的给"启用依赖"（按文件名批量启用，含重复副本同步）；未安装的给"定位"。
  3. **未链接的工坊模组**：数量 + "全部链接"（复用 Link All 的逻辑；需要管理员时沿用现有提权提示）。
  4. **解析失败**：文件名 + "定位"（数据来自发现阶段新增的 `parseError` 字段）。
  5. **冲突**：若已有扫描结果，显示冲突数与模组数，按钮"查看冲突"；否则显示"尚未扫描"与"开始扫描"。
- 每行可点击定位：选中该模组、切到"详情"标签、在对应列内滚动到卡片（同名副本优先定位当前加载的那一份）。纯操作行（如"全部链接""开始扫描"）不触发定位。
- 底部：重新检查、关闭。

### 数据来源

全部在渲染进程计算，不新增状态源：

- 重名：`mods` 中的 `duplicateGroup` / `shadowed`（已有）。
- 缺失依赖：复用 `updateDepStatus` 的判断逻辑，改为返回明细（模组、依赖、原因）；只统计实际启用的主副本（`active && !shadowed`），避免同名副本重复计数。
- 未链接：`mods` 中 `source === 'steam'`、非 `shadowed`、且不在 `linkedMods`。
- 解析失败：Rust 发现阶段在 `.mod` 头解析失败时写入 `"parseError": true`（当前只写日志）。
- 冲突：`conflictData.totalConflicts`、`conflictData.parseErrors`。

## 2. 加载顺序备份与恢复

### 保存行为（修改 `save_load_order`）

- 现有逻辑已把旧文件复制到 `data/mods.cfg.backup`；在此基础上：
  - 仅当新内容与现有 `mods.cfg` 不同才生成备份（连续保存相同内容不消耗备份）。
  - 额外生成带时间戳的副本 `data/mods.cfg.bak-<epochMillis>`。
  - 轮转上限 10 份；按文件名中的时间戳保留最新 10 份，其余删除。
  - `.backup` 继续写入，保持与旧版行为兼容。
- 写入失败时原 `mods.cfg` 不受影响（仍是"先备份、后覆盖"）。
- 返回值增加备份是否成功的信息：`{ success, backupError? }`。保存成功但备份失败时，前端提示"已保存，但备份失败"。

### 恢复行为（新增命令）

- `list_load_order_backups(game_path) -> { backups: [{ name, modifiedMs, size }] }`
  - 包含 `mods.cfg.backup` 与所有 `mods.cfg.bak-*`，按时间倒序。
- `restore_load_order_backup(game_path, name) -> { success, error? }`
  - 只接受 `mods.cfg.backup` 或 `mods.cfg.bak-<数字>`，拒绝路径分隔符与其它名称。
  - 恢复前先把当前 `mods.cfg` 备份一次（复用保存备份逻辑），因此恢复本身也可回滚。
  - 复制成功后前端重新执行 `loadMods()`，启用状态从新的 `mods.cfg` 读取。

### 入口

- ⋯ 菜单新增"恢复加载顺序…"。
- 弹窗 `#restore-modal`：列出时间、文件大小，逐行"恢复"；点击后二次确认，再调用命令。

## 3. 可访问性

- 重名"未加载"徽标：`role="button"`、`tabindex="0"`，Enter/Space 触发，补 `aria-label`。
- 健康按钮、健康弹窗行、恢复弹窗行均可键盘操作。
- 弹窗打开时聚焦标题/第一个可操作项，Esc 关闭（沿用现有弹窗习惯）。

## 4. 错误处理

- 备份失败不阻塞保存，但必须显式提示。
- 恢复名称非法、备份不存在、复制失败：保持原文件不变，状态栏报错。
- 健康弹窗中的动作失败统一走 `setStatus(..., 'error')`，不静默。
- 解析失败只影响显示与统计，不影响模组加载。

## 5. 测试计划

- 临时目录模拟 `Kenshi/data`（不触碰真实游戏目录）：
  1. 写入 A，保存 B → 备份内容为 A，出现 1 份时间戳备份。
  2. 再次保存 B（内容相同）→ 不新增备份。
  3. 保存 C → 备份包含 A、B（`.backup` 为 B，时间戳备份包含 A）。
  4. `list_load_order_backups` 返回倒序列表。
  5. 恢复到 A → `mods.cfg` 为 A，当前 C 被备份；列表仍可再次恢复。
  6. 非法名称（`../x`）被拒绝。
- 真实应用只做只读验证：健康按钮数字、弹窗分区、行定位、键盘操作、两套主题样式。
- 不点击"保存/全部链接"以避免改动用户真实游戏目录。

## 6. 涉及文件

- `src-tauri/src/commands.rs`：保存备份轮转、备份列表、恢复命令。
- `src-tauri/src/main.rs`：注册新命令。
- `src-tauri/src/mods.rs`：解析失败标记 `parseError`。
- `renderer/index.html`：健康按钮、健康弹窗、恢复弹窗、菜单项。
- `renderer/app.js`：健康计算/渲染、定位、备份恢复 UI、徽标可访问性。
- `renderer/style.css`：徽标、健康/恢复弹窗样式（含 Kenshi 主题）。
- `renderer/tauri-adapter.js`：`listLoadOrderBackups`、`restoreLoadOrderBackup`。
- `renderer/locales/en.json`、`zh.json`：新增文案。
