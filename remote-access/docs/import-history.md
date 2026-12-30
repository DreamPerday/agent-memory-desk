# 导入本地历史到新 Agent（实测结论）

## 先说结论

官方**没有**“一键导入历史”的接口。新建 agent 后想把本地已整理的历史灌进去，只有一条真正可用的通道：**写 L3（`core_write`）**。写场景（`scenario_write`）在新建 agent 上必然失败。

## 为什么写场景会失败

`MemoryCore/src/gateway/v2-router.ts` 的 `handleScenarioWrite`（约第 1935 行）：

```ts
// Existence check: path must already exist (no upsert/create)
const existing = await storage.readFile(key);
if (existing === null) return errorEnvelope(404, `Scenario file not found: ${path}`, requestId);
```

`/scenario/write` **只更新已存在的场景文件，不支持新建**。新建 agent 的场景数为 0，因此任何“把历史写成新场景文件”的尝试都会得到 404。适配器从 2026-12-30 起把官方 HTTP 404 映射为 `OFFICIAL_NOT_FOUND`（此前一律是 `OFFICIAL_HTTP`），两者都表示目标场景不存在，不是服务故障，重试不会成功。

### 场景路径的两种写法（2026-12-30 实测）

官方 gateway 的写、删、读、列表都会在传入的 `path` / `path_prefix` 前拼上 `scene_blocks/`。
`scenario_ls` 返回的 path 不带这个前缀（例如 `训练巡检-认证与自动汇总.md`），而 L3 画像正文里
可能写成 `scene_blocks/训练巡检-认证与自动汇总.md`。若把带前缀的写法直接传给 gateway，
会被拼成 `scene_blocks/scene_blocks/...`：

- `scenario_read` 对不存在的键仍返回 HTTP 200，但 `content` 是 `null`（不是报错）；
- `scenario_write` 遇到不存在文件返回 404，适配器旧版显示成 `OFFICIAL_HTTP`。

`official-core.mjs` 现在会在发请求前去掉**一个或多个**开头的 `scene_blocks/`，再做原有的路径安全校验；
因此两种写法都能更新已存在的场景。**这不会让 `scenario_write` 能创建新文件**：
目标本身不存在时仍然是 `OFFICIAL_NOT_FOUND`。要确认目标是否存在，先 `scenario_ls`；
读回后 `content:null` 就表示该场景不存在。

2026-12-30 的 `OFFICIAL_HTTP` 报告即属此类：本轮实际场景列表 14 个，尝试写的
`scene_blocks/训练命名规范-日期模型样本.md`（去掉前缀后也不存在）与 `scene_blocks/_probe.md`
都不在列表中，三次官方请求均记录为 HTTP 404。读路径成功不代表写接口坏了。

注意生成的 schema 注释里写着“新建文件初始版本 v1”，与实现不一致——以**实现**为准。

## 可用的通道：L3

`handleCoreWrite`（约第 2115 行）直接写文件，没有存在性检查：

```ts
const personaBody = stripSceneNavigation(content).trim();
await storage.writeFile(StoragePaths.persona, personaBody);
```

所以 `core_write` 可以初始化一个全新的 agent。它写入的是“项目画像”（L3），会被注入到该项目的每次对话。

注意 `stripSceneNavigation(...)` 会去掉场景导航段落，这是正常行为。

## 实测步骤

1. 确认目标 agent 已在本机连接，并取得其绑定：

```js
// data/memory-desk.sqlite 的 bindings 表里按 agentId 找 enabled 且非 legacy 的记录
const binding = rows.find(b => b.agentId === AGENT && b.enabled === true);
```

2. 准备画像文本。建议 1500–2500 字符，聚焦“项目是什么 / 当前状态 / 关键口径与边界 / 未完成事项 / 工作约定”。不要把整份长篇历史直接塞进 L3：它是每次对话都会带的上下文，太长会挤占窗口。

3. 通过本机桥接写入并回读：

```js
const res = await fetch('http://127.0.0.1:8436/bridge/official', {
  method: 'POST',
  headers: {authorization: `Bearer ${bridgeToken}`, 'content-type': 'application/json'},
  body: JSON.stringify({bindingId: binding.id, generation: binding.generation,
    operation: 'core_write', input: {content}}),
});
// 然后 operation: 'core_read' 回读，确认 startsWithHeading 与字符数
```

本次实测结果：

```
{"step":"write","ok":true,"version":0}
{"step":"readback","ok":true,"chars":2032,"startsWithHeading":true}
```

## 局限

- **L3 是画像，不是全文档案。** 完整历史仍留在本地 Markdown（例如 `planning/89_project_memory_summary.md`）。
- **场景（L2）无法手工新建。** 只能等官方管线在后续回合自动生成；绑定后新回合会进入 `raw/memory/skill` 队列。
- **写入会覆盖该 agent 的现有 L3。** 初始化前先 `core_read` 确认是否为空；非空时先备份原文。
- **历史对话不会自动回灌。** 绑定只影响之后的回合。
- 需要一个可写的通道：本机 `bridge/official`（需 `data/bridge-token`）或面板 API。只读 MCP（8770）**不提供任何写操作**，不要指望用它导入。

## 替代方案：Wiki

若需要完整长文可检索，走 Wiki 通道（`wiki/create` → `raw/write` → `ingest`），它支持新建页面。适合“归档全文”，但不会像 L3 那样自动进入每次对话的上下文。
