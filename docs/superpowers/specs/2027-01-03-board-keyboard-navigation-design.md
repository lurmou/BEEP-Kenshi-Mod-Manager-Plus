# Board Keyboard Navigation & Toggle — Design

日期：2027-01-03
状态：已实现（v1.8.5）

## 目标

为 BEEP 模组看板提供完整、流畅的键盘操作支持：

1. 使用 `ArrowUp` / `ArrowDown` 在当前分类列的可见模组中上下移动选中项（支持 `Shift + ArrowUp/ArrowDown` 连续范围多选）。
2. 使用 `ArrowLeft` / `ArrowRight` 在各分类列之间切换（按屏幕视觉顺序，跳过空列和折叠列，保持行索引并 clamp）。
3. 支持 `Home` / `End` 快速跳转到当前列的第一个/最后一个可见模组（支持 `Shift + Home/End` 范围多选）。
4. 自动滚动（auto-scroll）：每次键盘切换都保证当前选中的模组（及所在列）处于可见区域内。
5. 支持 `Space` 与 `Enter` 切换当前选中模组（单选或多选）的启用/禁用状态，并与撤销栈、跳过 `shadowed` / `ignored` 规则保持一致。

## 约束与现状

- 前端代码遵循 `AGENTS.md`：纯无 DOM 逻辑放入 `renderer/src/lib/selection.ts`，由 `tools/test-selection.js` 覆盖测试。
- 看板存在多种真实布局和筛选组合：
  - 默认横向多列（`#category-columns` 水平滚动 + 各列 `.column-mods` 垂直滚动）
  - 纵向布局（`verticalLayout = true`，`#category-columns` 垂直滚动，`.column-mods` 不独立滚动）
  - 固定未分类面板（`uncategorizedPinned = true`，可位于左侧或右侧 `pinnedUncatSide`，拥有独立搜索框 `.pinned-search-input`）
  - 折叠列（`minimizedCategories`）、状态/分面筛选（`activeOnlyFilter`、`boardFilter`）、标签筛选（`activeTagFilter`）、全局搜索（`#global-search-input`）
  - 同名重复副本（主副本与 `shadowed` 副本共享 `filename`，以 `filePath` 区分）
- `state-persist.ts` 现有 `getVisibleModsInCategory(catId)` 遗漏了 `activeTagFilter` 过滤，需同步补齐，确保键盘导航、`Shift+Click`、`Ctrl+A` 与看板渲染完全一致。
- 全量 `renderColumns()` 会清空重建所有 DOM 并在 `requestAnimationFrame` 中恢复旧滚动位置；长按方向键时走全量重绘会掉帧并与自动滚动产生竞态，因此导航选中切换采用**轻量原位更新**。

## 架构设计

### 1. 纯导航与按键守卫层（`renderer/src/lib/selection.ts`）

- `modSelectionKey(mod)`：以 `${filename}\0${filePath || ''}` 唯一标识模组条目，区分同文件名的主副本与 `shadowed` 副本。
- `buildVisualCategoryOrder(categories, uncategorizedId, uncategorizedPinned, pinnedUncatSide)`：
  - 按 `order` 排序常规分类；
  - 若未分类固定在左侧，放入首位；否则（未固定或固定在右侧）放入末尾。
- `computeKeyboardNavTarget(columns, currentMod, direction)`：
  - `direction`: `'up' | 'down' | 'left' | 'right' | 'home' | 'end'`
  - 过滤空列；若全部为空返回 `null`。
  - 查找当前选中项：优先精确匹配 `modSelectionKey`，回退到同 `filename` 的非 `shadowed` 项或首项。
  - 若当前无选中项或选中项已被筛选/折叠隐藏：返回首个非空列的第 0 项。
  - 边界策略为 **clamp（停在边界，不循环）**：
    - `up` / `down`：在当前列内 `rowIndex ± 1` 并 clamp 到 `[0, len - 1]`。
    - `home` / `end`：跳到当前列 `0` 或 `len - 1`。
    - `left` / `right`：切到相邻非空列 `colIndex ± 1` 并 clamp，行号取 `Math.min(rowIndex, targetCol.mods.length - 1)`。
- `classifyBoardKeydown(ctx)`：
  - 返回 `'none' | 'escape' | 'select-all' | 'toggle-active' | 'nav'`。
  - 守卫规则：
    - `mainScreen` 隐藏或存在打开的模态框（`.modal-overlay:not(.hidden)` / `.dynamic-modal-overlay`）→ `'none'`。
    - 焦点在 `<textarea>`、`<select>`、`contentEditable` 或非卡片勾选框的 `<input>` → `'none'`。
    - 焦点在卡片勾选框（`.card-checkbox input[type="checkbox"]`）：
      - 方向键/`Home`/`End` → `'nav'`（由调用方先 `blur()` 再导航）；
      - 无修饰键 `Enter` → `'toggle-active'`（原生 checkbox 不响应 Enter）；
      - `Space` → `'none'`（放行给原生 checkbox，避免与 `change` 监听器双重翻转抵消）；
      - `Escape` → `'escape'`。
    - 存在打开的右键菜单、下拉菜单（`.dropdown:not(.hidden)`）或筛选/未分类浮层（`#board-filter-popover:not(.hidden)`、`#uncat-warning-popover:not(.hidden)`）：仅允许 `Escape`，其余返回 `'none'`。
    - `Space` / `Enter` 当焦点在 `<button>`、`<a>` 或 `role="button" | "tab" | "menuitem"` 上时返回 `'none'`，不劫持原生控件。
    - `Shift + ArrowLeft / ArrowRight` 返回 `'none'`（不跨列拉选）。

### 2. 轻量原位选中更新与自动滚动（`renderer/src/features/board.ts`）

- `createModCard`：
  - 补充 `card.dataset.filepath = mod.filePath || ''`；
  - 若存在依赖告警文本，将其存入 `card.dataset.depTitle`，避免原位刷新冲突提示时覆盖依赖提示；
  - 勾选框 `change` 后执行 `cb.blur()`，点击模组卡片时若当前 `document.activeElement` 为按钮或卡片勾选框则 `blur()`，确保鼠标点击后紧跟键盘操作不断流。
- `syncSelectionVisuals(opts?: { deferModpage?: boolean })`：
  - 遍历 `.mod-card` 原位更新 `.selected`（沿用重复副本判定逻辑）与冲突高亮类（`.conflict-highlight-green/red/yellow`）及合成 `title`；
  - 调用 `clearDetailBackStack()`、`updateDetailPanel(opts)`、必要时 `renderConflictsTab()`、`updateConflictsTabBadge()`。
- `scrollSelectedCardIntoView(targetMod?: ModItem | null)`：
  - 采用最小滚动（keep-in-view，边缘留白 `10px`），仅在目标元素超出容器可见范围时滚动最小位移：
    - 横向布局：若所在列位于 `#category-columns`，先水平滚入该列，再垂直滚入该列的 `.column-mods`；若位于 `#pinned-uncat-panel`，仅垂直滚入其 `.column-mods`。
    - 纵向布局：若位于 `#category-columns`，直接垂直滚入 `#category-columns`；若位于 `#pinned-uncat-panel`，垂直滚入其 `.column-mods`。
  - 针对 `.mod-card` 的 `content-visibility: auto`，首次滚动后在下一帧做一次轻量复检，防止长距离跳转因估算高度导致半截裁切。

### 3. 详情栏防抖（`renderer/src/features/detail-panel.ts`）

- `updateDetailPanel(opts?: { deferModpage?: boolean })` 与 `syncModpageState(opts)`：
  - 当 `deferModpage: true` 且 `Mod Page` 标签页处于激活状态时，对 `modpageView.src` 赋值做 `150ms` 防抖，避免长按方向键期间高频发起外部网页加载；普通点击或切 Tab 仍立即加载。

### 4. 统一键盘分发与状态联动（`renderer/src/features/state-persist.ts` & `renderer/app.js`）

- 修复 `getVisibleModsInCategory(catId)`：补充 `activeTagFilter` 过滤。
- 新增 `navigateSelectionByKey(direction, extendRange)`：
  - 构造非折叠可见列列表并调用 `computeKeyboardNavTarget`；
  - 普通导航设为单选并更新 `selectedMod` / `lastClickedMod`；
  - `Shift + ArrowUp/ArrowDown/Home/End` 在同列内复用 `computeShiftRange` 扩展选区（保持 `lastClickedMod` 为锚点）；
  - 调用 `syncSelectionVisuals({ deferModpage: true })` 与 `scrollSelectedCardIntoView(target.mod)`。
- 统一 `keydown` 监听改由 `classifyBoardKeydown` 驱动：
  - `'toggle-active'` 调用现有 `toggleSelectedModsActive()`（走 `renderColumns()`），并在下一帧调用 `scrollSelectedCardIntoView()` 保持焦点卡片可见。

## 非目标

- 不在本次变更中新增或修改 11 份 locale 的教程文案（如需在 Tutorial 补充快捷键说明可另开增量）。
- 不新增键盘拖拽排序（如 `Alt + ↑/↓` 移动模组顺序）；仅覆盖列表导航、自动滚动与启用切换。

## 验证标准

- 单元测试（`tools/test-selection.js`）：覆盖 `modSelectionKey`、`buildVisualCategoryOrder`、`computeKeyboardNavTarget`、`classifyBoardKeydown` 的所有分支与边界输入。
- 自动化检查：`npm run typecheck`、`npm run build:ui`、`node tools/test-selection.js`、`node tools/check-locales.js` 全部通过。
- 手动验证（Tauri 窗口）：横向/纵向布局、固定未分类（左/右）、折叠列与筛选搜索状态、长列表按住方向键自动滚动、鼠标勾选 checkbox 后接键盘、`Space`/`Enter` 切换及 `Ctrl+Z` 撤销、弹窗/输入框不串味。
