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

`full-sync.mjs` 每次同步都要从 `activationSeq` 起回放整段会话做校验，上限：

- `MAX_BYTES = 128 MiB`（单次源事件 JSON 总量）
- `MAX_EVENTS = 200,000`
- `MAX_TURN_MESSAGES = 50,000` / `MAX_OPERATIONS = 50,000`

长会话会先撞 `MAX_BYTES`。实测 `session-82111723…`：会话日志解压后
246,394,042 字节、92,010 个事件；从它的 `activationSeq=17851` 起算仍有
201,240,580 字节（约 191.9 MiB）> 128 MiB，因此每次同步都直接 `CAPACITY`。
`memory_project` 的 `memory:queued` / `skill:failed` 是连接器本地 outbox 状态，
不是腾讯控制台的错误；但 `CAPACITY` 确实会阻止这段会话后来的内容再上传。

**处置**：在该对话里重新锚定绑定（见下）。官方项目数据不删；旧 generation 的
本地账本会原样留在 `data/ledgers/<generation>.full-v2.sqlite`，**未发送的旧积压
不会自动补发**。需要保留取证时可以留着它，不要手工改 activationSeq
（`reanchor-ledger.mjs` 已被撤回，禁止使用）。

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
