# 会话绑定卡住时怎么办

本页记录 2026-12-30 生产排查的结论与处置步骤。适用于 DSH 里某个对话已经
`memory_project connect`，但工具仍不可用、绑定长时间停在 `waiting` / `attention` /
`pending-review` 的情况。

## 先分清三层，别混在一起

| 层 | 在哪里 | 出问题会怎样 |
|---|---|---|
| 官方项目数据 | 腾讯 core 的 `l0_conversations` / `l1_records` / `skills` | 项目记忆本身；删除或重建绑定不会动它 |
| 服务端绑定记录 | `memory-desk/data/memory-desk.sqlite` 的 `bindings` | 只表示“这个会话怎么连那个项目” |
| 连接器运行时 | DSH 插件 `full-connector` 内存里的 `states` | 只有它成功启动 runtime，绑定才会从 `waiting` 变成 `ready` |

绑定停在 `waiting`、`provider=""`、`confirmed=0` 时，**不要先怀疑项目数据或后端降级**。
先看连接器有没有报错：`memory-desk/data/ledgers/bind-error-<generation>.json`。

## 2026-12-30 实际遇到的三个根因

### 1. `waiting` + `bind-error` 的 `CONNECTOR_FAILED`：新对话的占位工具与真实工具重名

当天新增的“未绑定先询问”功能会给未绑定的根对话注册三个拒绝调用的占位工具
`tencent_memory` / `tencent_skill` / `tencent_knowledge`。用户随后选择项目，
连接器 `bind()` 去注册真实工具时，DSH 拒绝同一作用域内重名注册，异常被
`errorCode()` 统一映射成 `CONNECTOR_FAILED`。结果：服务端绑定记录一直是
`waiting`，`tencent_*` 还是占位工具，调它只会得到 `PROJECT_UNBOUND`。

**修复**：`full-connector/index.mjs` 的 `bind()` 在 `createFullRuntime()` 之前调用
`clearStubs(live.agent)`。若启动失败，下一次 poll 的 `reconcileStubs()` 会恢复占位工具。
`bind-error-*.json` 也增加了 `detail` 字段，记录真实异常文本。

**验证**：`session-8067…` 的绑定 `bind-6549…` 重载插件后自动从 `waiting`
变为 `ready`，`confirmed=3`，`lastSync` 更新，`raw=succeeded`；腾讯 core 的
`l0_conversations` 中 `agt-og77yp56g7` 从 5,462 行变为 5,465 行。

### 2. `memory_project optOut` 返回 `INVALID_ARGUMENT`

工具 schema 已加入 `optOut`，但 `execute()` 里的动作允许列表漏了它，导致请求
到不了服务端。**修复**：允许列表加入 `optOut`。`optOut:false` 已在当前会话实测
返回 `optedOut:false`；`optOut:true` 的断开与恢复由服务端测试覆盖（恢复同一个
binding，不新建 generation）。

### 3. `attention` + `error=CAPACITY`：连接器本地回放超限，不是腾讯后端满

`full-sync.mjs` 每次同步都要从 `activationSeq` 起回放整段会话做校验。2026-12-30 晚
修复后的上限：

- `MAX_BYTES = 256 MiB`（规范化后的源事件 JSON 总量；原为 128 MiB）
- `MAX_EVENTS = 200,000`
- `MAX_TURN_MESSAGES = 50,000` / `MAX_OPERATIONS = 50,000`

实测 `session-82111723…`：从 `activationSeq=17851` 到当时末尾约 74,204 个事件，
规范化回放量 **201,563,110 字节（约 192.2 MiB）**，超过旧上限 128 MiB，所以
每次同步一开始就 `CAPACITY`。`memory_project` 的 `memory:queued` /
`skill:failed` 是连接器本地 outbox 状态，不是腾讯控制台的错误；但 `CAPACITY`
确实阻止了这段会话后续内容上传。

**已修复**：上限提高到 256 MiB 后重载连接器，旧 generation 不需重连就在
2026-12-30 20:13–20:14（北京时间）自动恢复，两次管线均从旧积压追到会话末尾：

| 项目 | 修复前 | 恢复后 |
|---|---|---|
| binding `bind-708264c3…` | `attention` / `CAPACITY` | `ready` / `error:null` / `pending:false` |
| 官方 L0 已确认消息 | 378 | **1,598**（`raw:succeeded`） |
| memory outbox | 112 succeeded、265 queued、1 unknown | **545 succeeded** |
| skill outbox | 112 succeeded、265 queued、1 unknown | **546 succeeded** |
| 腾讯官方 L0（`agt-tnfni9ykvt`） | 604 行 | **1,824 行**（+1,220，含旧积压和中断后新回合） |

恢复前官方该项目的 L1 为 193 条、Skills 为 167 条；回填后 20:17 只读看到
L1 **196 条**、Skills **170 条**，更新时间进入 2026-12-30T12:17Z，说明官方抽取
也已开始消费回填内容。派生结果可能继续增长；本地 `memory:queued` 只表示 L0 已接收，
不能拿它当作 L1/Skills 已全部完成的证据。

回放期间连接器进程工作集约 3.6 GB，完成后回落；旧账本归档保留。由于每次新回合
仍会从 `activationSeq` 回放整段历史，接近 256 MiB 时仍会再次 `CAPACITY`；这种
超长会话在追平后应计划重新锚定到新 generation 以换回轻量增量同步（见下），
或以后把回放改为增量校验。任何情况下都不要手工改 `activationSeq`
（`reanchor-ledger.mjs` 已被撤回，禁止使用）。

**这次还发现不确定写入会堵住后面的积压**：FIFO outbox 遇到第一条 `unknown` 就停止
该管线，即使后面几百条是正常 `queued`。仅提高容量不会解决这一点。
2026-12-30 的恢复有单独的证据：turn 300 的两条 `unknown`（seq 36520..36530）
在官方 `l0_conversations` 与当日官方 `conversations/*.jsonl` 中都不存在，
最近一条官方记录停在 2026-11-24T08:52:45.653Z，而这两条写入时间是 09:11。
因此先原样备份账本（`data/ledger-backups/9447b333…-20261230-before-verified-retry.sqlite`，
SHA256 `24f46dd41f4e10e6041b0d113c5851795f36e908c0d60332d21030e2b3209766`，
`integrity_check=ok`），只在备份后把这两条 `unknown` 改回 `queued` 各重试一次，
其余状态未动。这是**一次有外部证据的人工恢复**，不是连接器会自动重试 `unknown`：
没有“官方确实没收到”的证据时仍禁止重发 `UNKNOWN` / `SKILL_UNKNOWN`。

### 其他：`pending-review` + `UNKNOWN` / `SKILL_UNKNOWN`

写入结果不确定（超时/未知）时连接器按设计**不自动重发**，避免重复记录。
`UNKNOWN` / `SKILL_UNKNOWN` 的 outbox 行会保留，绑定停在 `pending-review`。
处置同样是重新锚定；旧的未决写入保留原样，不重试、不删除。

## 在一个卡住的对话里怎么恢复（重新锚定）

只操作那个对话自己的 `memory_project` 工具，不需要重启服务或动数据库。

1. 打开该对话，让它的 AI 依次调用：

   ```text
   memory_project {action:"status"}
   memory_project {action:"disconnect"}
   memory_project {action:"connect", projectId:"<目标项目 id>"}
   memory_project {action:"status"}
   ```

   目标项目 id 用 `memory_project {action:"list"}` 查（例如养猪研发是
   `agt-og77yp56g7`）。如果 `disconnect` 说没有绑定，直接 `connect` 即可。

2. 看最后一条 `status`：应为 `phase:"ready"`、`confirmed>0`、`error:null`，
   并且 `lastSync` 在刷新。`pipelines.memory.state:"queued"` 只表示 L0 已收、
   后续抽取不在本地状态里，不等于失败。

3. 让该对话调 `tencent_memory {action:"core_read"}`，应读到该项目正文。

`disconnect` 只撤销本会话绑定并级联撤销旧成员绑定，**不删除腾讯项目、不删除
L1/L3、不删除历史账本**；`connect` 会得到一个新的 generation，从当前对话进度
开始同步，因此绕开了超大的旧历史回放。

### 可以直接粘给那个对话 AI 的话

> 你的记忆绑定卡住了。请只调用 `memory_project`：先 `status`，再 `disconnect`，
> 然后用 `list` 找到目标项目并 `connect`，最后再 `status` 和读一次 `core_read`。
> 把每一步的真实返回贴出来。不要删除任何数据库、卷或账本文件；不要调用
> `run_code` 改 binding 数据库。

## 团队 / 子代理

- `memory_project` 只装在根对话；团队成员继承根对话的项目，不单独询问。
- `disconnect` 会级联停用旧的成员绑定，这是原有设计；重新 `connect` 根对话后，
  再新开的队友会跟随新的根绑定。
- 不要为了让某个队友“先能用”去单独 connect 它；应只修根对话。
- 修复后的占位工具仅安装在根对话，成员永远不会收到占位工具。

## 加载修复

`full-connector` 是 DSH 的链接插件。直接改 `index.mjs` **不会**自动热重载。
本次通过插件管理将 `include:dsh-project-memory-full` 禁用再启用，返回
`application:"applied"`，连接器立即从新文件启动。数据、绑定和已完成的写入不受影响；
重载瞬间正在写的请求可能结果不确定（按上面的 `UNKNOWN` 规则保留）。

## 不要做什么

- 不要因为 `waiting` 就删 `memory-desk.sqlite`、删 ledger、删 Docker 卷或重建项目。
- 不要手工改 `.full-v2.sqlite` 的 `activationSeq` / `nextSeq`；旧脚本已撤回。
- 不要把 `pipelines.memory=queued` 当成腾讯后端队列积压数；本地 `nextSeq-activationSeq`
  是事件跨度，也不是待发送消息数。待发送量看 `outbox WHERE status='queued'`。
- 不要用“重建新项目”来绕开连接问题；项目数据和绑定是两件事。
