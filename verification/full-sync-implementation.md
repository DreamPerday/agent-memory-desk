# FullSyncEngine 原文双路投递实现

任务 task-7；仅新增 `connector/full-sync.mjs`、`connector/full-sync.test.mjs` 与本报告。旧 engine、ledger、index、服务器、上游模型及原服务均未修改；测试不访问真实会话、网络或腾讯业务服务。

## 接线契约

```js
const sync = new FullSyncEngine({
  statePath, sessionId, activationSeq, firstOwnSeq: 0,
  generation, sourceOwner: 'native', // 手动整体归属仍可用 'proxy'
  proxyOwnedProviders: [], // 配对连接器明示的逐轮 Proxy 路由映射
});
const result = await sync.sync({ header, events, signal }, api);
const status = sync.status();
await sync.close();
```

- `api(op,input,signal)` 返回已解包的官方 `data`。引擎只提交业务字段，受信 Host closure 固定 session/team/user/agent 与 generation，逐次检查授权。
- 使用 `memory_add({messages})`、`memory_query({time_start,time_end,limit,offset})`、`skill_conversation_add({messages})`。Lead 的 closure 必须为 `memory_query` 加 `current_session:true`，由 official-core 映射实际 session 范围；引擎不接受模型传 scope。
- Memory 官方限制是每请求 100 messages；Skill 是 500。一个完整轮次超出时分别按对应上限严格串行投递，只提交本轮原文增量。Memory `content` 按 UTF-16 8192 字符切分，不切断合法 surrogate pair、不丢原字；Skill 长工具内容交官方压缩/归档算法，connector 不截尾。
- Memory content 不包含 marker/JSON envelope；role 为 user/assistant，timestamp 和 recorded_at 均使用源事件时间的 ISO 表示。Skill role 使用 user/assistant/tool_call/tool_result；虽然官方 schema 支持 system，本 connector 按授权明确排除系统/插件注入，绝不伪造 system 消息。
- status 包含 initialized/activationSeq/firstOwnSeq/nextSeq/confirmed/pending 与独立 outbox/pipelines；不包含正文、工具参数、原始错误或凭据。
- 导出同步只读 helper `readFullSyncBinding({statePath,sessionId,generation})`，现存合法 full_state 返回 `{activationSeq,firstOwnSeq,sourceOwner}`；非空时额外返回 `proxyOwnedProviders`，默认空映射维持旧三字段。文件不存在返回 null；错误、旧 ledger、symlink（包括父目录）和 session/generation 不匹配固定码拒绝。它不创建表、不获取 writer claim、不执行 ingest。Host 必须先用该结果恢复构造参数，只有 null 才回退旧 engine.nextSeq 或当前 session.seq；错误不能被视为不存在。这样即使崩溃发生在首次 status poll 之前，持久 activation/sourceOwner 仍不会被新 live.seq/provider 覆盖，原 ctor 的 binding conflict 保持严格。

## 来源与隐私

完整 v4 header 首次固定为摘要；session/generation/activation/firstOwn/sourceOwner 构造绑定持久且冲突拒绝。事件必须从 activationSeq 起连续，activation 不早于 firstOwnSeq；已处理授权后前缀每 run 单次 hash 验证。接入中途的旧轮尾部只校验/推进，之后新 turn/start 且 completed 才生成投递。继承历史不能放进输入快照；旧 ledger 接管边界由 Host 取旧 engine.nextSeq。

native 支持各提供商及已经提交的 provider/model 变化；`proxyOwnedProviders` 是配对连接器提供的实际 Proxy 归属路由映射，不是内置品牌黑名单。只看该完整轮次最后一个原始、已提交且有效的 assistant.source.provider：命中映射时整轮不生成任何 native Memory/Skill outbox，但持久推进 cursor、累计 `proxySkippedTurns`；末尾 request/context、header 或后续模型选项不能覆盖归属。native→proxy→native 会逐轮恢复 native 归档，不能因当前 session provider 永久关闭 ledger。映射按去重校验及稳定排序存入不可变 config，变更触发 BINDING_CONFLICT，不重解释既有 queued/unknown outbox；空映射不增加 config 字段，兼容此前空策略账本。手动 `sourceOwner:'proxy'` 保持整个 ledger 仅推进源 cursor、不调用 ingest 的原行为。Proxy 跳过计数不代表官方提取或归档成功。

排除派生 user/assistant、系统/运行时消息、压缩替代、reasoning 与附件；未来 compaction 不撤回已接受原文，也不会阻断之后原始轮次。

原生 tool/result 的 `surfaceOp:'append',sourceEventSeqs:[tool/call.seq]` 保留。assistant tool-call block 与原生 tool/call 配对去重，传原始 arguments 字符串、工具名、call ID 及文本结果；反向引用不符则保守跳过该轮。安全轨迹对 API key、Bearer、PEM、密码/令牌字段做启发式 redaction；不承诺彻底脱敏。记忆/Skill/Knowledge 召回工具及其返回不重新进入经验；精确包含统一工具 `tencent_memory`、`tencent_skill`、`tencent_knowledge` 和原生 Skill loader `skill`，这些工具的调用参数及结果都不重新进入 Memory/Skill。其他正常工具操作仍保留。

## 持久化与未知结果

- 新 SQLite：WAL + synchronous FULL；full_state/outbox/claimed/writer 为新表。已有旧 `state` ledger 拒绝原位升级，不迁移、不回写。outbox 只存轮次和 seq/part/role/hash、模型元数据、请求摘要、接受 ID/版本与状态；不存正文或秘密。
- 跨 instance/process 互斥采用 SQLite 短 `BEGIN IMMEDIATE` 事务中的 PID+随机 token 所有权记录；所有事务在 await 之前结束。活 PID 永不以超时/lease 偷锁；只有确定 PID 已不存在时才原子接管。PID 被复用或权限导致无法确认死亡时保守 BUSY，需受控人工处理，不保证自动恢复该情况。此锁面向同一主机的协作进程。
- 每个操作 queued→pending 在任何异步调用之前 FULL 提交。Memory 接受后独立保存 accepted_ids/versions 与 claim；Skill 故障不会重发已经成功的 Memory，反向亦然。每路未知会阻塞该路后续操作，另一条路仍能推进。
- Memory pending/unknown 重启后只调用 memory_query。查询源时间范围，逐页确认 total/唯一 ID，在固定当前 session 内匹配 role+原文+源 recorded_at，并排除已 claim IDs；空结果、部分、重复/不一致、故障均保留未知，绝不重发。返回 timestamp 对应官方 query 的 recorded_at；本实现写入时已将其固定到源事件时间。
- Skill 无官方 buffer lookup API；pending/unknown 后停止该路，不靠搜索原文猜未写、不强制再次 extract、不盲重试。需要后端审计/人工对账。该策略不承诺 exactly-once。
- ingest 接受只证明 raw/L0 成功。Memory/Skill 状态保持 queued（Skill未知为 failed+unknown），不根据 HTTP 成功、archived task ID 或 idle 声称官方 L1/L2/L3/Skill 提取完成。没有产物成功观察 API，本模块不会自造 succeeded。

## 验证

本地 Node 24.21.0 使用临时目录和注入的合成 API；清理前核对实际绝对父路径与本任务随机目录前缀。测试覆盖原文/时间/分片、真实 tool-call/result 引用、隐私过滤、多模型与 proxy ownership、非零 activation/继承边界、独立 outbox、unknown/多次重启、精确回查/已认领 ID 排除、source/hash/config 篡改、SQL 元数据无正文、legacy 拒绝迁移、跨 instance/process 锁、await 期间无写事务、取消/close，以及真实子进程在 Memory pending/远端已写/Skill pending 三处被 kill 后恢复。

运行命令：

```powershell
& 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-plugin-desktop-primary-runtime\dependencies\node\bin\node.exe' --test connector/full-sync.test.mjs
```

最终测试数量/耗时与代码 SHA 随任务结果消息交 Lead；本报告不把离线输运测试当作官方 extractor 的真实验收。
