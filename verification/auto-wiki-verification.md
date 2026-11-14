# 自动项目 Wiki 验证记录

状态：实现已完成并通过真实合成项目验证；当前生产项目尚未启用生成。MCP 只读工具与 EasyTier 异地接入仍在本轮实施，尚无可复用的 `mcp-server.mjs`。

## 实现

- `auto-wiki.mjs`：项目级持久状态机；SQLite WAL/FULL，写入意图先落盘，素材按来源与摘要增量更新。
- `auto-wiki-transport.mjs`：受控官方接口；固定项目身份、私有回读和单人团队保护。
- `auto-wiki-runtime.mjs` / `auto-wiki-scheduler.mjs`：项目级去重与定时检查。
- 应用：`server.mjs` 正式启动时开启自动任务。

## 已完成验证

- Windows、Linux 干净解包回归各 172/172 通过。
- 专用合成项目首次生成 `ready`、11 页并读回；增量生成版本 3→7、页数 11→12，新增“紫罗兰回执”页面。
- 证据：[首次](<D:/养猪/软件编写调试/memory-desk/verification/auto-wiki-fixture-cc4c42ca-ad66-422f-ae3c-a8e9ac4846d6/evidence-resume.json>)、[增量](<D:/养猪/软件编写调试/memory-desk/verification/auto-wiki-fixture-cc4c42ca-ad66-422f-ae3c-a8e9ac4846d6/evidence-incremental-violet.json>)。

## 已知边界

- 官方 Wiki 素材写入只校验团队，应用以“单人团队”限制缓冲区写风险。
- 自动化不对生产项目启用；未做浏览器点击验收。
