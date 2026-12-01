# Load Profiles — Design

日期：2026-12-01
状态：已实现（跟随健康中心增量）

## 目标

让玩家在一个管理器里维护多套加载方案：每套包含分类、分类归属、列内顺序、备注和启用的模组列表，可一键切换。

## 数据模型

`config.json` 新增：

```json
{
  "activeProfileId": "p-default",
  "profiles": {
    "p-default": {
      "id": "p-default",
      "name": "Default",
      "categories": [],
      "modCategories": {},
      "modOrders": {},
      "modNotes": {},
      "activeMods": ["some.mod"],
      "createdAt": 0,
      "updatedAt": 0
    }
  }
}
```

- `activeMods` 存唯一文件名（重复副本共享文件名），切换时整组生效。
- `duplicatePrimary` 保持全局：它决定磁盘链接指向，不适合按档案来回切换。
- 顶层 `categories/modCategories/modOrders/modNotes` 继续作为工作副本，兼容旧版渲染逻辑；`persistConfig()` 每次都会把它们快照进当前档案。

## 迁移

- 首次启动若没有 `profiles`：用当前配置创建 `Default` 档案，`activeMods` 先为 `null`。
- 首次 `loadMods()` 后，若 `activeMods` 仍为 `null`，用当前 `mods.cfg` 的启用集合填充（内存中，随后续保存落盘）。
- `save_config` 写入前把旧 `config.json` 复制为 `config.json.bak`，迁移失败可恢复。

## 行为

- 启动/刷新：先读档案的分类与顺序，再按 `activeMods` 覆盖启用状态（档案是 UI 的真实来源）。
- 切换档案：先把当前工作状态快照回旧档案，再载入目标档案；`mods.cfg` 不自动写入，状态栏提示按保存/启动写入。
- 切换/删除档案时清空 `conflictData`，避免显示上一套启用集合的冲突结果。
- 新建档案 = 复制当前状态；支持重命名、删除（至少保留一个）。
- 健康中心、撤销、AI 排序、Packs 均作用于当前档案。

## 非目标

- Profile 导出/导入（Packs 已覆盖快照导入导出）
- 按档案切换重复副本的链接
- 按存档自动匹配档案

## 验证

- 迁移后只有一个 `Default`，含 12 个分类、13 个顺序列表、118 个启用模组。
- 新建档案→禁用 1 个模组（117）→切回 Default（118）→切回新档案（117）。
- 重命名、删除正常；重启与刷新后档案与启用集合保持不变。
- `config.json.bak` 生成；应用无控制台异常。
