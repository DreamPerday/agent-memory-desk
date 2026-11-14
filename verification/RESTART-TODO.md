# 重启后待办（DSH 重启会中断本会话进程）

> 此为重启前历史快照，不再作为当前待办。2.0.2已实际加载，当前结论见[最终运行验证](<D:/养猪/软件编写调试/memory-desk/verification/runtime-live-2.0.2.json>)和[排查更正](<D:/养猪/软件编写调试/memory-desk/verification/corrections-20261113.md>)。

用户已同意重启 DSH 以加载完整版连接器 2.0.1。重启前状态如下。

## 已完成并验证

- 官方 Memory Hub 完整界面已挂到独立应用 http://127.0.0.1:8436/ ：官方全部页面（工作台、Wiki、Code Graph、Skills、Chat Memory、统计、成员/Agent/API Key、使用说明）保留，仅顶栏增加 DSH 项目接入；`/api/v1/*` 原样代理 8125。启动命令：
  `node server.mjs --data-dir .\data --port 8436`（工作目录 `D:\养猪\软件编写调试\memory-desk`）
- 完整核心链路已在专用验证项目 `agt-p4uy4pyyls` 实测：原始对话 → 官方 L1 原子记忆 / L2 场景 / L3 核心画像 → 官方 Skill 自动提取（`skl-xZqZP18d5TZz`，name `nodejs-atomic-json-state`）→ 资源文件写入后版本 1→2 且回读一致。证据 `verification/full-core-live.json`。
- 连接器测试 48/48 通过（full-sync 33、full-runtime 12、full-connector 3）。
- 旧版裁量：v1 只做 conversation/add + L0 检索，已被判定范围不足；旧连接器 `@local/dsh-project-memory-team-connect` 已禁用。

## 重启后要验证（按顺序）

1. 连接器自报文件 `data/ledgers/connector-status.json` 应显示 `version: 2.0.1`、`phase: running`。若仍 2.0.0-beta.1，说明模块缓存未刷新，需再次重启。
2. 主对话绑定 `session-40ec3ced-da22-4dba-be99-a1051f2650ee`：`data/memory-desk.sqlite` 里应不再有 `SOURCE_INVALID`；账本已重定位到 9630。若仍报错，读 `st.diagnosis`（已加入 store 白名单）定位。
3. 真实队友（如 `memory-engine`、`f118c04b…`）应显示 `phase: ready` 且 `nextSeq` 前进；此前已是 ready。
4. Skill 分页报错已修（`official-core.mjs` 元数据分页 200→100）；本地 44 个适配器测试通过。重启后确认不再出现 `list: Too big: expected number to be <=100`。
5. 原生 Skill 提供方报错已修两处：`candidate.provider` 必须等于注册名（原来写死 `tencent-project-memory`），以及纯中文名会生成 `tencent--xxxx` 非法名（已加 slug 兜底）。重启后确认不再出现 `returned skill "…" for provider "…"` 之类报错。
6. 若要复验应用服务：`Invoke-WebRequest http://127.0.0.1:8436/health` 应返回 `version: 2.0.0-beta.1`。

## 已知限制（须在交付中如实说明）

- 官方 DeepSeek 代理按其账户默认空间写入，不随项目选择改路由；连接器用 `proxyOwnedProviders=['deepseek-official']` 避免同一轮重复采集，切到原生模型后恢复采集。选项目与代理原项目不一致时，会在 LLM 调用前明确报错而不是静默串项目。
- 提取用的 LLM 沿用腾讯已配置的 memory 组，不改 DSH 模型上游；原生对话模型不变。
- 尚未做浏览器视觉验收（无浏览器控制能力）。

## 临时文件

`diagnose-sync.mjs`、`reanchor-ledger.mjs`、`probe-*.mjs` 为诊断脚本，交付前清理；`verify-full-core*.mjs` 为验证脚本，保留作证据来源。
