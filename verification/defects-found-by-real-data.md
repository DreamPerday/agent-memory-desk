# 完整核心接入：真实会话驱动发现并修复的缺陷

> 历史报告，部分定性已撤回。后续以[更正记录](<D:/养猪/软件编写调试/memory-desk/verification/corrections-20261113.md>)为准；下文原始文字保留供追溯，不再作为全部真实缺陷的证明。

记录依据：真实主对话日志（`session-40ec3ced…`，10657 条事件）与真实官方服务实测结果。全部结论可追溯到命令与文件哈希，未使用模拟数据替代实测。

## 一、官方核心能力实测通过（专用验证项目 `agt-p4uy4pyyls`）

| 环节 | 结果 |
|---|---|
| 原始对话写入官方 L0 | 2 条 accepted，返回 `msg-*` ID |
| 官方 L1 原子记忆 | 1 条，可被 `atomic_search` 命中 |
| 官方 L2 场景 | 1 个场景文件 |
| 官方 L3 核心画像 | 已生成（`core_read` 有内容） |
| 官方 Skill 自动提取 | `skl-xZqZP18d5TZz` / `nodejs-atomic-json-state` v1 |
| Skill 资源写入与回读 | 写入 `references/memory-desk-verification.txt` → v2，回读内容一致，版本数 2 |

证据文件：`verification/full-core-live.json`。这一组证明官方 scheduler、extractor、SkillCore、版本与资源链路在本机真实可用，无需替换为自研算法。

## 二、适配器与连接器缺陷（均由真实数据暴露）

1. **元数据分页上限写错**：`official-core.mjs` 对 `agent-fixed-asset/list-with-detail` 与 `skill/list` 请求 `limit:200`，官方实际上限 100，导致项目上下文里的 skills/assets 长期失败、前端报 `returned skill … for provider …`。已改为 100 并在 `full-core-live.json` 保留失败样本与 `moduleFixes`。
2. **原生 Skill 提供方注册违反 DSH 契约**：`candidate.provider` 必须等于注册时的 provider 名，原实现写死为 `tencent-project-memory`；且名称必须匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`，原实现遇到纯中文名会产出 `tencent--xxxx`（双连字符非法）。已修并加回归测试。
3. **真实事件结构与引擎假设不符**（6 处，逐一下修）：
   - `surfaceOp` 在真实事件里是对象 `{op,startSeq,endSeq}`，引擎按字符串比较，导致所有 `append` 被误判；
   - 规范化函数对含 `undefined` 值的对象抛 `SOURCE_INVALID`；
   - `tool-call` 的 `arguments` 在 block 里是字符串、在 `tool/call` 事件里是对象，需统一；
   - 真实工具调用 ID 形如 `call_<hex>|fc`，含竖线被安全校验误拒；
   - `agent/inbox/spliced`、`system/message`、`compaction/prune` 属提示登记，不应判坏整轮；
   - 被模型额度错误中断的轮次（`reason.kind==='error'`）与未闭合轮次应跳过推进，而非让账本永久 `SOURCE_INVALID`。
4. **接入边界落在轮次中间**：旧版曾在 `agent/inbox/spliced`（非轮次起点）注册接入点，新引擎要求接入点可独立校验导致永久失败。已提供 `reanchor-ledger.mjs` 重定位到下一个真实 `turn/start` 并重建头哈希。
5. **模块缓存导致旧代码继续运行**：连接器入口用固定 query 导入，重启后仍是旧模块；已改为新的物理入口 `full-host-v2.0.1.mjs` 并提升包版本到 `2.0.1`。

## 三、旧版范围不足（已撤回）

v1 只做 `conversation/add` + L0 检索，界面为自造项目页，未接入官方 L1/L2/L3、Skill 提取与原生 Skill 加载，不满足"保留腾讯全部核心功能"。v1 的 61/61 测试与队友召回证据仍保留在 `verification/`，但不再作为完整核心验收依据。
