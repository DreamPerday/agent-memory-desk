# TencentDB Agent Memory 完整核心契约与原生 DSH connector 集成研究

研究日期：2026-11-13，Asia/Shanghai。授权范围：只读研究；唯一人工文件输出为本报告。未安装依赖、未创建程序、未直接调用 MemoryCore/MemoryProxy 业务写接口或 extractor LLM，也未启动/重启服务。没有读取 `.env`、`.user-key`、`.admin-key`、bridge token、用户密钥或运行中的秘密配置。以下区分“本地源码具备能力”和“当前运行部署已经启用”，后者本次没有用真实写入验证。

执行边界披露：宿主开发者启动指令要求调用 memory_project 检查并连接唯一匹配项目；本子会话执行了 status/list/connect，connect 修改了宿主项目绑定，既有 connector 可能随之自动归档会话。这不属于只读操作，因此不能声称全系统状态绝对未变。已立即向父代理披露；没有进一步修改绑定或执行记忆测试写入。

**直接人类纠正优先：必须保留完整官方核心能力。现 memory-desk 的 conversation/add + L0 search 只能作为一条传输链路，不能代表腾讯记忆系统的完整集成。** 本报告不把此前缩减范围的契约当成产品验收标准。

## 1. 先给关键阻断

1. **SQLite 不构成功能裁剪理由。** 官方 standalone 已有 L0→L1→L2→L3 scheduler/scanner/worker、SQLite SkillCore、增量 buffer、归档、Skill review/extraction、版本化和资源文件功能。SQLite 本地状态/队列的恢复能力需另验，不能冒充云端持久队列。证据：[Gateway 启动](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L687)、[本地调度](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1796)、[Skill SQLite 装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts#L875)、[Skill standalone 装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L2557)。
2. **“L0 接收成功”不等于“已提取”。** L0 落库后 pipeline notify 失败只告警；Skill `status=archived` 仅表示归档/排队。缺 LLM 时 standalone Skill worker 会反复 requeue，不能用健康接口或 200 状态宣布完整记忆已可用。证据：[L0 notify](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L761)、[缺 extractor 的处理](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L2587)。
3. **现 connector 丢失了官方完整链路。** 它把 `{marker,fragment}` JSON 作为 L0 正文，只写/查 conversation，没有 Skill 增量、L1 查询、L2/L3 注入、Skill provider 或资源工具；归档引擎只收 user/assistant 文本。证据：[JSON envelope](D:/养猪/软件编写调试/memory-desk/lib/client.mjs#L18)、[唯一 L0 写入](D:/养猪/软件编写调试/memory-desk/lib/client.mjs#L170)、[唯一搜索](D:/养猪/软件编写调试/memory-desk/lib/client.mjs#L204)、[事件筛选](D:/养猪/软件编写调试/memory-desk/connector/engine.mjs#L189)。
4. **Skill HTTP 实际契约与生成的 OpenAPI 已漂移。** 实际是 `top_k`、整数 `version/expected_version`、`resources`、`/files/*`；不能照抄旧生成契约的 `topK`、字符串版本、`script_files`、`/file/read`。本报告以实际挂载的手写 schema/handler 为准。证据：[真实 Skill schema](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-schemas.ts#L90)、[真实路由表](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1414)、[旧生成形状](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/generated/schemas.ts#L312)。
5. **“用当前模型上游”需要传输适配。** DSH 原生 `ctx.llm` 支持任意已注册 provider/model；腾讯 standalone runner 只发 OpenAI Chat。尤其 Skill 在 `TdaiCore.buildSkillLlmRunner()` 中再次硬编码 `StandaloneLLMRunner`，仅实现一个 HostAdapter/LLMRunnerFactory 不能自动接管 Skill。最小不改腾讯算法的方案是宿主内的 OpenAI Chat 兼容传输桥→DSH `ctx.llm`；工具循环仍由腾讯 AI SDK 驱动。多项目同时动态跟随不同会话模型没有现成 HTTP 字段，需固定 extractor 路由或补官方注入点，不能宣称零配置已支持。证据：[腾讯 runner](D:/养猪/软件编写调试/tdbam/MemoryCore/src/adapters/standalone/llm-runner.ts#L301)、[Skill 硬编码 runner](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts#L1013)、[DSH 原生调用](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-llm/lib/index.js#L2220>)。
6. **scope 过滤不等于身份授权。** 本地 L0–L3 dispatcher 解析 body/header 的 IDs 再过滤；metadata 才有完整 user-key、owner、visibility、固定资产绑定逻辑。可信 connector 必须隐藏/固定所有 tenant IDs 并执行资产范围判断。`private` 的实际 permission checker 只允许 owner，包括拒绝非 owner 的 team admin。证据：[数据面 dispatcher](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L581)、[private 真实判定](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/permission-checker.ts#L65)。

## 2. 核实口径与源码身份

本地 Tencent 源码目录为 `D:\养猪\软件编写调试\tdbam`。运行 `git -C ... rev-parse --show-toplevel` 返回父工作区 `D:/养猪/软件编写调试`，而 `git status --short` 把 `tdbam/` 显示为未跟踪目录。因此拿到的父工作区 HEAD `af3e2552391eab6e7cee406d786377afa36d766d` **不是 Tencent 官方源码 commit，禁止用它作官方版本号**。下列完整 SHA256 标识本次实际读取的文件；源码来源/官方远端 commit 尚无可验证绑定。

| 证据文件 | SHA256 |
|---|---|
| [Skill schemas](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-schemas.ts) | `B2841821C32F301A4EC5BCCFC785DC7D33EA94649EF86FDC01EE85A8E61574B7` |
| [L0–L3 router](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts) | `9F59FE7B3A1DE375159E138A0BE92114685D4E07ADEF55165C4B0DC79D45DD77` |
| [Gateway server](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts) | `ED916872C725DF6E5D2204D31EFD37ED120DD2570A4AD01981134045DA53BDD5` |
| [TdaiCore](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts) | `FFAADEBF71E10A9EBF6ADD6C8AC2B40219A0E616F668C5A990C97633804A3D30` |
| [当前 client](D:/养猪/软件编写调试/memory-desk/lib/client.mjs) | `B011F450FCA5DFEDECC9097F38643C4CDD9211E7F9A54BA56A1DC520DD7A2C11` |
| [当前增量引擎](D:/养猪/软件编写调试/memory-desk/connector/engine.mjs) | `94251D4C888A4C8A6F7384EE52C67B46592A0120EAC6B791DF0EE1DBFDB3DA40` |

DSH 扩展接口经过只读 Inspect 核实：Host `Service.listService` 中的 `llm`、`skills`、`sessionProjections`；Event 目录的 `agent/created`（serial）、`agent/pre-step`（waterfall）、`session/event`（emit）、`session/flush`（parallel）。Inspect 是查询工具，不是插件可以调用的业务 Service。设计依照已加载 [cordis-plugin-development 的 practices](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md#L3>)。

启动的两份本机必读 RTK/CODEGRAPH 路径不存在；未以它们作为停工或修改授权依据。旧运行目录仅发现文件名，未读取其密钥或私密配置；本报告不判断其现有配置值。

## 3. 官方完整链路

```mermaid
flowchart LR
  A[DSH 已提交原始事件] --> B[可信项目 scope + 增量 outbox]
  B --> C[conversation/add: user/assistant 原文]
  C --> D[L0 SQLite + 本地 JSONL]
  C --> E[notifyConversation]
  E --> F[官方阈值/idle timer + worker]
  F --> G[L1 原子记忆 + 官方去重]
  G --> H[L2 场景文件]
  H --> I[L3 核心画像]
  B --> J[skill/conversation/add: 五角色完整增量]
  J --> K[buffer + 官方阈值/压缩/归档]
  K --> L[官方 Skill review/extractor worker]
  L --> M[SkillCore 版本 + 资源文件 + meta asset]
  G --> N[atomic/search]
  H --> O[scenario/ls + read]
  I --> P[core/read]
  M --> Q[listing/search/get/files + DSH Skill provider]
```

### 3.1 Memory L0→L1→L2→L3

- `/v3/conversation/add` 接收 user/assistant 原文，生成服务端 `msg-*` ID；caller 提供的 `id` 不是幂等键。写入四维归属与 session，写后按本批 `role=user` 的数量通知 pipeline；standalone 另写 JSONL 审计镜像。证据：[写入实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L664)。
- Gateway 启动会调用 integrated services，standalone 默认 LocalStateBackend（本地 Map/timer）→StatefulPipelineManager→TimerScanner→PipelineWorker。它不是仅 service 才能运行。证据：[启动调用](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L693)、[默认 state backend](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1796)、[完整装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L2010)。
- L1 按 `everyNConversations` 或 idle 触发；warmup 从 1 倍增至设定阈值。L1 任务只增计数，原始消息从 store 读取，不能靠 marker 的 `fragment` 自动解析成原文。L1 后推进 L2 timer，L2 完成再排 L3，延迟/最小间隔/最大间隔/活跃窗口沿用官方逻辑。证据：[调度原子入口](D:/养猪/软件编写调试/tdbam/MemoryCore/src/utils/stateful-pipeline-manager.ts#L180)、[官方语义说明](D:/养猪/软件编写调试/tdbam/MemoryCore/src/utils/pipeline-manager.ts#L11)、[runner 装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts#L742)。
- L1 backlog 会由 executor 重新排队或重新设置 idle timer；不要只看旧注释的 TODO。证据：[实际 backlog drain](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L3045)。
- L1 读写/搜索是 Agent 下跨 session 的原子记忆；`atomic/search` 显式不使用 session filter。L2/L3 profile 是 team+agent 级，不能套用当前 L0 synthetic buckets 作为其范围。证据：[L1 跨 session](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L1211)。
- Proxy 的参考注入是 L3 全文 + L2 路径/summary 索引，L2 正文按需读；L1 和 L0 有主动查询能力。仓库存在自动 L1 recall injector，但另有新版 guide 注释“L0/L1 按需，不再自动召回”，因此自动召回是否挂载应由实际配置/装配核实，不能凭类存在认定默认启用。证据：[profile injector](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/injection/injectors/tdai-profile-memory-injector.ts#L10)、[主动/自动说明](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/injection/injectors/tdai-profile-memory-injector.ts#L163)、[L1 injector](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/injection/injectors/tdai-l1-recall-injector.ts#L11)。

### 3.2 Skill 增量归档→提取→发现→使用→更新

- Proxy 在一次真人问答的最终 assistant reply 后切出“本轮”增量，包含期间的 tool_call/tool_result。中间的工具步骤不单独算新轮。证据：[Proxy round gate 与完整规范化](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/skill/handler-glue.ts#L101)。
- `skill/conversation/add` 累积 buffer；只统计 tool_call，不把 result 再算一次。默认达到 10 次工具调用或 40KiB 触发归档；大请求由官方压缩/oversize 策略处理。无工具且小于阈值时会停留 buffer，不承诺每轮都产生 Skill。证据：[阈值定义](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/conversation-add/add-handler.ts#L99)、[判阈值](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/conversation-add/add-handler.ts#L207)。
- 每 session 严格串行，发送本轮增量，Core 不去重；重复发送历史将重复 buffer。证据：[官方客户端契约](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/skill/core-client.ts#L121)。
- `force-archive` 将已累积 buffer 强制归档并清空；`extract` 传入一段 messages 直接建立独立 archive/task，不读写当前 buffer。两者的 `task_id` 代表后台任务，不是已经生成的 Skill ID。证据：[direct extract](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1014)、[强制归档](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1347)。
- worker 使用官方 SkillExtractor 与 review prompts，其 tools 为官方 skill_list/skill_view/skill_manage；输出存入 SkillCore，关联 metadata asset/fixed binding。不要在 connector 再造总结、去重、经验评分、MRR 或归档算法。证据：[SkillExtractor 装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts#L945)、[worker 资源 resolver](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L2448)。
- `/skill/listing` 返回官方检索/排序后的目录和结构化 candidates。Proxy 会把目录注入 prompt 并提供按需查看/更新工具；原生 DSH 应把它映射到 scoped Skill provider，加载全文时才 `/skill/get`，资源按 manifest 调 `/skill/files/read`。仅提供搜索工具不会形成自动发现和使用。证据：[listing 实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L853)、[Proxy 自动发现](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/injection/injectors/skill-injector.ts#L1)。

## 4. HTTP 精确契约：Memory L0–L3

除注明外均 POST JSON，成功响应 `{code:0,message:string,request_id:string,data:T}`。必须同时检查 HTTP 和 `code`；Skill 的 40001/50001 等错误可能仍以 HTTP 200 返回。证据：[envelope](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-schemas.ts#L399)、[HTTP 状态映射](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L637)。

身份/路由 headers 字段名：`Authorization`（gateway bearer）、`x-tdai-service-id`、metadata 用户身份 `x-tdai-user-key`；数据 scope 为 `x-tdai-team-id`、`x-tdai-user-id`、`x-tdai-agent-id`、`x-tdai-session-id`、`x-tdai-task-id`。body 同名 snake_case scope 字段优先于 header。不能复用现 client 的固定 `default` serviceId/占位 bearer 作为通用官方部署规范，它只是那一份本机部署的假设。[当前客户端假设](D:/养猪/软件编写调试/memory-desk/lib/client.mjs#L93)、[隔离解析](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-schemas.ts#L364)。

定义 `Scope={team_id,user_id,agent_id,task_id?}`，所有 ID 为非空 string，connector 从受信绑定补入，模型不接收这些字段。session 在 L0 入库时保留真实 DSH session ID；Agent 是项目 namespace，不是 DSH 每个成员一个远端 Agent。

| 路由 | 精确额外入参 | data |
|---|---|---|
| `/v3/conversation/add` | `session_id?:nonempty string`（实现默认兼容 bucket）；`messages:Message[1..100]`；Message=`{role:'user'\|'assistant',content:string[1..8192],timestamp?:ISO datetime,recorded_at?:ISO datetime,id?:string,version?:string}`，id/version 只读，handler 重新分配 | `{accepted_ids:string[],accepted_versions:string[] /*新建v1*/,total_count:int}` |
| `/v3/conversation/query` | `session_id?:string,limit?:int[1..100]=20,offset?:int>=0=0,time_start?:ISO,time_end?:ISO` | `{messages:L0[],total:int}` |
| `/v3/conversation/search` | `query:string[1..2048],limit?:int[1..100]=5,session_id?:string,time_start?:ISO,time_end?:ISO` | `{messages:(L0 & {score:number})[]}` |
| `/v3/conversation/count` | `session_id?:nonempty string,time_start?:string,time_end?:string` | `{total:number}` |
| `/v3/conversation/delete` | `message_ids?:string[1..5000],session_ids?:string[1..100],session_id?:string`；去重后至少一个非空ID | `{deleted_count:number}` |
| `/v3/atomic/query` | `limit?:int[1..100]=20,offset?:int>=0=0,type?:string,time_start?:ISO,time_end?:ISO` | `{items:Atomic[],total:number}` |
| `/v3/atomic/search` | `query:string[1..2048],limit?:int[1..100]=5,type?:string,time_start?:ISO,time_end?:ISO` | `{items:(Atomic & {score:number})[]}` |
| `/v3/atomic/update` | `id:string,content:string(max8192),background?:string` | `{id,version,updated_at}` |
| `/v3/atomic/delete` | `ids:string[1..5000]`，去重后至少一个非空ID | `{deleted_count:number}` |
| `/v3/atomic/count` | `type?:string,time_start?:string,time_end?:string` | `{total:number}` |
| `/v3/scenario/ls` | `path_prefix?:string` | `{entries:{path,version?,summary?,created_at,updated_at,team_id?,agent_id?}[],total:number}` |
| `/v3/scenario/read` | **实际 override 只接收** `{path:safePath}` | `{path,content,version?,created_at,updated_at,team_id?,agent_id?}` |
| `/v3/scenario/write` | `{path:safePath,content:string,summary?:string}` | `{path,version?,updated_at,team_id?,agent_id?}` |
| `/v3/scenario/rm` | **实际 override 是单数** `{path:safePath}`，不是生成文档里的 paths[] | 成功 envelope，`data`省略 |
| `/v3/scenario/count` | `path_prefix?:string` | `{total:number}` |
| `/v3/core/read` | 生成schema有`version?:string`，实际handler忽略body，始终读当前画像 | 存在时`{content:string,version:number,created_at,updated_at,team_id?,agent_id?}`；不存在时`{content:null,created_at:null,updated_at:null}` |
| `/v3/core/write` | `content:string` | `{version?,updated_at,team_id?,agent_id?}` |
| `/v3/core/count` | `{}` | `{total:number}` |

`L0` 表示 `{id:string,role:'user'|'assistant',content:string,timestamp?:ISO datetime,version?:string,session_id?,team_id?,user_id?,agent_id?,task_id?}`，query与search实际返回字段存在差异，见下方说明。`Atomic` 表示 `{id:string,version:number,type:string,background?:string,content:string,created_at:ISO datetime,updated_at:ISO datetime,team_id?,user_id?,agent_id?,task_id?}`，type官方说明为episodic/persona/instruction，但schema本身未枚举限制。`core/read` 的空画像是null值而非404；`scenario/rm`省略data，不能用所有成功data必须object的统一客户端校验。[两个实际handler](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L1996)。

`safePath` 禁 NUL、反斜线、绝对前导 `/`、`..` 路径段。[safePath 与场景 override](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-schemas.ts#L256)。表格来源：[生成基础 schema](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/generated/schemas.ts#L82)、[实际 override](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-schemas.ts#L109)、[实际路由](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L152)。

实际返回版本不能用同一个通用类型：生成基础 Atomic 是 string version，但实际 L1 返回 override/handler 是 **number，初始可为0**；Skill 是正整数；L0 新建返回 `v1` 字符串。[L1 override](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-schemas.ts#L150)、[L1 search 返回](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L1279)。

实现限度：L0 search 和 L1 search 的 schema 接受时间范围，但本次读到的 handler 没有向搜索执行器传 `time_start/time_end`；不能据 schema 宣称搜索时间过滤已生效。L0 query/count 有该过滤。L0 search 返回还不带 scope/source session，source 回填必须根据受信查询范围或详情 lookup，不能从缺失字段推断。[L0 search 实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L927)、[L1 search 实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L1204)。

strict isolation 开关是 `V3_STRICT_ISOLATION`；Gateway 默认关闭，启用时要求 team/agent/user，最新 `collectV3Missing` 明确不再全局强制 session，允许跨 session 查询；旁边旧注释仍说四个ID必填，须以函数实现为准。[实际 required 检查](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L140)、[开关装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1068)。

### 调度状态与手动 flush

- `POST /v2/pipeline/status {}` → `data:{l1:Layer,l2:Layer,l3:Layer}`，Layer=`{queued:number,running:number,queued_sessions:string[],running_sessions:string[],idle:boolean}`。仅 standalone+本地队列观测支持，service 返回404；不包含未来尚未到期的 timers，也不是产物成功证明。[状态实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v2-router.ts#L2141)。
- legacy `POST /session/end {session_key:string,user_id?:string}` → `{flushed:boolean}`；实际 handler 只把 session_key 传给 Core，缺 team/agent 的完整 scope，不宜当原生多项目强制提取接口直接开放。[类型](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/types.ts#L108)、[实际 handler](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1668)。
- 本次实际路由没有找到 `/v3/memory/extract` 之类的独立 Memory 手动触发 API。正常触发复用 conversation/add→官方 scheduler。若需 UI“立即提取L1/L2/L3”，应接官方 Core/scheduler 的受信适配点并保留 scope，不能伪造一次用户消息唤醒，也不能把 Skill extract 当 Memory extract。

## 5. HTTP 精确契约：Skill

以下为实际 [skill-schemas](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-schemas.ts#L20)，不是生成 OpenAPI。通用 `I={user_id?:nonempty string,team_id?:nonempty string,agent_id?:nonempty string,task_id?:nonempty string}`；有 agent 必须有 team。生产 connector 一律补全受信 user/team/agent。`P={limit?:int[1..1000],offset?:int>=0}`。`Resource={path:string[1..512],content:string,encoding:'utf-8'|'base64',mime_type?:string(max128),is_executable?:boolean}`。

| POST 路由 | body = I + 以下字段 | data |
|---|---|---|
| `/v3/skill/create` | `name:string[1..64],content:nonempty string,resources?:Resource[<=100],metadata?:Record<string,any>` | SkillSummary |
| `/v3/skill/update` | `skill_id:nonempty string,expected_version:int>=1,content:nonempty string` | 新版本 SkillSummary |
| `/v3/skill/patch` | `skill_id,expected_version:int>=1,old_string:nonempty string,new_string:string,replace_all?:boolean` | 新版本 SkillSummary |
| `/v3/skill/delete` | `skill_id:nonempty string` | `{skill_id:string,archived:boolean}`（软归档） |
| `/v3/skill/get` | `skill_id,version?:int>=1,include_content?:boolean,include_manifest?:boolean` | SkillSummary + `content_hash?,storage_dir?,content?,manifest?`；两个 include 默认 true |
| `/v3/skill/get-by-name` | **team_id、agent_id必填**，`skill_name:string[1..64],version?:int>=1,include_content?,include_manifest?`；user/task可选 | 同 get |
| `/v3/skill/list` | `filters?:{owner_agent_id?:string,name_prefix?:string[1..64],status?:('active'\|'archived')[]},pagination?:P` | `{items:SkillSummary[],total:number}` |
| `/v3/skill/search` | `query:string[1..2048],top_k?:int[1..50],mode?:'bm25'\|'embedding'\|'hybrid',scope?:'team'` | `{items:(SkillSummary&{score:number,snippet:string})[]}` |
| `/v3/skill/versions` | `skill_id,pagination?:P` | `{items:(SkillSummary&{is_expired:boolean})[],total:number}` |
| `/v3/skill/files/write` | `skill_id,expected_version:int>=1,files:Resource[1..100]` | 新版本 SkillSummary |
| `/v3/skill/files/remove` | `skill_id,expected_version:int>=1,paths:nonempty string[1..100]` | 新版本 SkillSummary |
| `/v3/skill/files/read` | `skill_id,version?:int>=1,path:nonempty string,encoding?:'utf-8'\|'base64'` | `{path:string,content:string,encoding:'utf-8'\|'base64',size_bytes:number,mime_type:string,version:number}` |
| `/v3/skill/export` | `skill_id,version?:int>=1,format?:'zip'` | `{zip_base64:string,filename:string,name:string,version:number,file_count:number,total_bytes:number,warnings:string[]}` |
| `/v3/skill/listing` | `query?:string(max2048),char_budget?:int[0..64000],mode?:'auto'\|'activity'` | `{mode:'full'\|'search'\|'activity',listing:string,hits:{skill_id,version,name}[],candidates:{skill_id,version,name,description}[]}` |

`files/read`会先确认请求path属于指定版本manifest，不能拿该接口任意读取远端存储键；旧版本可能TTL/GC过期。`export.file_count`实际统计资源数，不含顶层Skill正文；`warnings`可表示缺失资源被跳过，因此导出成功不必然是完整包。[文件与导出实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/skill-core.ts#L537)。

真实 SkillSummary 为 `{skill_id,name,description,version:number,is_head:boolean,status:'active'|'archived',owner_user_id,owner_agent_id,team_id,task_id,created_at_ms:number,updated_at_ms:number,metadata?}`。manifest 为 `{path,size_bytes,mime_type,is_executable}[]`。[summary 实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L265)、[get 实现](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L515)、[manifest/实体类型](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/types.ts#L239)。

`scope:'team'` 会明确删除 agent filter，扩展为团队检索。私人项目 connector 应拒绝模型自行打开此范围；只有用户批准的共享范围才使用。[scope 行为](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L560)。`status` 不传只列 active；回收站是独立管理操作。[list 行为](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L545)。

### Skill 增量、强制归档、直接提取

```typescript
// 本节是契约表示，不是交付程序。
type SkillMessage = {
  role: 'user'|'assistant'|'tool_call'|'tool_result'|'system';
  content: string;
  timestamp?: number|string;
  tool_name?: string;       // 若提供：1..128
  tool_call_id?: string;    // 若提供：1..128；tool_call/result实际必须提供
};

// POST /v3/skill/conversation/add
{
  session_id: string; user_id: string; team_id: string; agent_id: string;
  // 上述ID非空且不得包含 |。
  space_id?: string;        // 非空且不得包含 |，应等于 x-tdai-service-id
  task_id?: string;         // 1..128
  messages: SkillMessage[]; // 1..500；严格本轮增量、每session串行
  strict_mode?: boolean;
}
// data:
{status:'ok'|'archived', archived?:{
  task_id:string, archived_at_ms:number, archive_key:string,
  reason:'tool_calls'|'bytes'|'compressed'|'oversize'
}}

// POST /v3/skill/conversation/force-archive
{space_id:string,user_id:string,team_id:string,agent_id:string,session_id:string,
 reason?:string /*max2000*/,task_id?:string}
// data: {status:'empty',message:string} 或
// {status:'archived',task_id,archived_at_ms,archive_key}

// POST /v3/skill/extract
{user_id:string,team_id:string,agent_id:string,
 space_id?:string,session_id?:string,task_id?:string /*1..128*/,
 messages:{role:SkillMessage['role'],content:string /*非空*/,
           timestamp?:string /*ISO datetime*/,tool_name?:string,tool_call_id?:string}[] /*1..500*/,
 reason?:string /*1..500*/,options?:{max_iterations?:number /*整数1..64*/},
 strict_mode?:boolean}
// data: {ok:true,task_id:string,archived_at_ms:number,archive_key:string}
```

约束纠偏：旧注释说 tool_name 必填，实际 validator 只强制 tool_call_id，tool_name 可选。增量 timestamp 接受 number/string，但 HTTP handler 只保留 number，字符串会被丢弃，因此 DSH adapter 应发送 epoch milliseconds。[真实工具锚点验证](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/conversation-add/add-handler.ts#L348)、[timestamp 映射](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1252)。

direct extract 的 timestamp 虽通过 schema，handler 映射 archive 消息时也未传 timestamp；不要把它当完整原始日志替代。[direct mapping](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1080)。当前路由表没有 `/v3/skill/extract/result`，不要沿用已删除的 job/result 轮询协议。[全部实际路由](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L1414)。

`strict_mode:true` 是历史导入/冷启动的官方严格 review gate，日常不传走常规 review prompt；不要在实时链路默认强制它。[schema 说明](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-schemas.ts#L284)。

## 6. AssetBinding / PrivateProjectScope 应如何落到官方契约

在本地 Tencent 源码中未发现名为 `AssetBinding` / `PrivateProjectScope` 的现成 HTTP 路由或同名实现。它们可以是 memory-desk 原生 connector 的适配层概念，实际必须落到官方 meta entities / fixed assets / ACL，不能用这两个名字暗示官方已经实现了新的原子授权接口。

建议可信宿主持有下列不可由模型覆盖的值：

```typescript
type PrivateProjectScope = {
  serviceId: string; teamId: string; userId: string; agentId: string;
  taskId?: string;
  generation: string;
  allowedAssetIds: readonly string[];
};
// sessionId、source seq、provider/model 来自当前真实DSH Agent日志；
// 凭证仅通过宿主已有凭证能力或用户已授权本地后端提供，不进入工具参数/返回值。
```

**推荐项目模型**：一个项目=一个现有 Tencent Agent namespace + 该 Agent 的 private chat_memory/Skill 资产，DSH Lead/队友共享此 namespace，分别保留真实 session/source。这保留跨会话项目记忆，又不必给每个 DSH 成员创建独立 Tencent Agent。成员继承只认可真实 DSH team membership；普通 subagent 不自动跨项目获权。身份归属、项目选择和撤销都在宿主侧处理。

官方 metadata APIs（前缀 `/v3/meta`；常见分页为 `limit/offset`；具体字段来自 [meta schemas](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/router/v3-meta-schemas.ts#L279)）：

| 路由 | 入参 |
|---|---|
| `/agent/get` | `{agent_id:nonempty string}` |
| `/agent/list` | `{team_id?,owner_user_id?,owner_user_key?,status?,name?,limit?,offset?}`；至少一个team/owner过滤；connector优先固定受信user，不把key放模型参数 |
| `/agent/create` | `{team_id,owner_user_id,name,description?,prompt?,visibility?,status?,metadata_json?}`；需要真实用户明确授权后才执行 |
| `/asset/get` | `{asset_id}` |
| `/asset/list` | `{team_id,asset_type?,status?,owner_user_id?,visibility?,limit?,offset?}` |
| `/asset/list-accessible` | `{user_id?:string,user_key?:string,team_id?,action?,asset_type?,agent_id?,visibility?:enum\|enum[],limit?,offset?}`；user_id/user_key至少一个 |
| `/asset/update` | `{asset_id,name?,description?,visibility?,status?,confidence?,expires_at?,content_ref?,version?:int,source_ref?,metadata_json?}` |
| `/agent-fixed-asset/list` | `{agent_id,limit?,offset?}` |
| `/agent-fixed-asset/list-with-detail` | `{agent_id,apply_visibility_filter?:boolean,touch_usage?:boolean,asset_types?:AssetType[],limit?,offset?}`；只读研究时必须 `touch_usage:false` |
| `/agent-fixed-asset/set` | `{agent_id,bindings:{asset_id,asset_type,injection_mode?,priority?:int,created_by}[]}`；**全量替换**，不能当 append |
| `/acl/check` | `{user_id?:string,user_key?:string,asset_id,action,agent_id?}`；user_id/user_key至少一个 |
| `/acl/grant` | `{asset_id,subject_type:'user'\|'team_role'\|'agent',subject_id,permission,effect?:'allow'\|'deny',granted_by?:string,granted_by_key?:string}`；两个granted至少一个 |

`AssetType='skill'|'llm_wiki'|'code_graph'|'chat_memory'`；visibility=`private|team|restricted|agent|task`；injection_mode=`direct|summary|tool|reference`；permission=`read|write|delete|assign|share|use`。[元数据枚举](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/router/v3-meta-schemas.ts#L10)。

官方自动绑定：

- createAgent 或 conversation/add 会确保 `chat_memory-{team}-{agent}`，归属 owner，默认 private、注入 summary。[Agent 自动登记](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/metadata-service.ts#L973)、[chat_memory 生成](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/metadata-service.ts#L1480)。
- Skill 的 asset_id 就是 skill_id，默认 private、注入 reference，确保固定绑定；保留官方联动，不在本地造影子 skill library。[Skill 自动登记](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/metadata-service.ts#L1535)。
- `canBindAsset`：team/agent visibility 要同 team；private 还要求同 owner；task/restricted 不可固定绑定。绑定和读取权限是两个概念，不能有 binding 就跳过 read/use check。[精确规则](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/permission-checker.ts#L150)。
- 真实 private 访问只 owner，通过 ACL 向其他人共享不能继续停留 private 前置门，应使用符合官方语义的 restricted/team 可见性；不能只看另一处旧注释“owner/admin”。[真实权限顺序](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/service/permission-checker.ts#L43)。
- 官方 Proxy 会取 self+最多2个借入 chat_memory Agent，要求来源同 team，再分开查询后合并；不应做全库搜索。[官方 self/imported 范围](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/injection/injectors/tdai-fixed-asset.ts#L73)。

本地数据面 handler 尚未证明完整执行 metadata ACL：从 `parseV2Auth→resolveIsolation→handler` 的实际流程不能推出业务 user-key 已决定所有读取范围。因此 native connector/本地后端作为可信网关，要先解析当前授权项目、验证 Agent owner/team、取 fixed bindings/可访问资产并再调用数据面；模型仅传 query/path/skill locator，不能传 service/team/user/agent、任意 URL 或 scope='team'。需要时建议给 Core 上游补统一授权 middleware，不在 connector 复制 permission 算法。

## 7. Standalone SQLite 能力矩阵与所需配置字段

| 能力 | standalone SQLite 实际支持 | 额外依赖/限制 |
|---|---|---|
| L0 入库/分页/搜索/计数/删除 | 支持；可纯关键词 | 不需要 extractor；语义向量另需 embedding |
| L1 官方提取/去重/查询/更新 | 支持，scheduler/worker已有 | 需要可用 LLM；是否开启/是否成功不能由L0状态推断 |
| L2 场景文件、L3核心画像 | 支持，LocalStorage + 官方文件tools | 需要 LLM 支持工具调用；跨项目必须scope正确 |
| Skill create/list/search/get/patch/version/files/export | 支持，SqliteSkillStore 与本地资源 | `skill.enabled`；读写管理本身不要求extractor |
| Skill增量归档/force/extract/review | 支持本地buffer/队列/worker | `skill.extraction.enabled` + 可用 `llm`；默认extraction关闭 |
| Skill BM25自动目录 | 支持 | 无embedding时官方降级BM25 |
| Skill activity/MRR推荐 | 有官方实现，但SQLite本身不足 | 需要已配置ClickHouse及真实usage logs；否则fallback auto |
| Asset/meta/fixed-binding/ACL | 支持SQLite metadata adapter | 仍需真实用户/团队/owner映射；metadata与内容库要同instance |
| 多副本云部署、云quota与配置分发 | 不是SQLite本地等价物 | service依赖部署适配/远端状态/TCVDB或Mongo/COS |
| Wiki / code_graph绑定与目录 | metadata/knowledge实体支持 | wiki/code-graph实际计算服务不能由SQLite自动提供 |

装配证据：[SQLite SkillCore](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/tdai-core.ts#L894)、[metadata SQLite fallback](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L460)、[默认配置/降级](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/skill-config.ts#L11)、[activity依赖](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/skill-handlers.ts#L710)、[service私有集成边界](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1895)。

只列配置字段名，不读取值：

- Gateway：`deployMode`、`instanceId`、`server.apiKey`、`data.baseDir`、`data.fileStore`、`data.fileStoreOthers`、`stateBackend`；环境字段 `TDAI_DEPLOY_MODE`、`TDAI_INSTANCE_ID`、`STORE_MODE`、`STATE_BACKEND`、`V3_STRICT_ISOLATION`。
- LLM：`llm.baseUrl`、`llm.apiKey`、`llm.model`、`llm.maxTokens`、`llm.timeoutMs`、`llm.provider`、`llm.proxy.useMemorySystemUserKey`、`llm.stream`；对应 `TDAI_LLM_BASE_URL/API_KEY/MODEL/MAX_TOKENS/TIMEOUT_MS/PROVIDER/STREAM`。顶层 Gateway llm 可透传到 `memory.llm`，不能因没读运行配置就判定缺值。[LLM 配置字段](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/config.ts#L632)、[透传逻辑](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/config.ts#L672)。
- Memory：`memory.capture.enabled`、`memory.extraction.enabled/enableDedup/maxMemoriesPerSession/model/promptMode`；`memory.pipeline.everyNConversations/enableWarmup/l1IdleTimeoutSeconds/l2DelayAfterL1Seconds/l2MinIntervalSeconds/l2MaxIntervalSeconds/sessionActiveWindowHours`；`memory.persona.triggerEveryN/maxScenes/backupCount/sceneBackupCount/model/promptMode/triggerMode/jev`；`memory.recall.enabled/maxResults/maxCharsPerMemory/maxTotalRecallChars/scoreThreshold/strategy/timeoutMs`。[Memory 配置类型](D:/养猪/软件编写调试/tdbam/MemoryCore/src/config.ts#L39)。
- 可选persona决策：`memory.persona.jev.provider/endpoint/apiKey/model/timeoutMs/options/diagnostics.mode`。这是可选官方 gate，并非所有L3必需；不另造评判器。[Persona gate字段](D:/养猪/软件编写调试/tdbam/MemoryCore/src/config.ts#L19)。
- Skill：`skill.enabled/storeBackend/contentBackend`、`skill.routing.mode/hybridAlpha/searchTopK/charBudgetPercent/fastPathMinNameLength`、`skill.extraction.enabled/toolCallThreshold/archiveBytes/model/maxIterations/maxTokens/prefixSkillsLimit`、`skill.compress.toolContentThresholdBytes/headBytes/tailBytes`、`skill.worker.concurrency/brpopBlockMs/extractLockTtlMs/extractLockRenewIntervalMs`；`TDAI_SKILL_ENABLED`、`TDAI_SKILL_WORKER_CONCURRENCY`。默认归档尺寸通过 archiveBytes 派生，connector不复制压缩算法。[Skill字段/派生](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/skill/skill-config.ts#L160)。
- 向量：`memory.embedding.enabled/provider/baseUrl/apiKey/model/dimensions/sendDimensions/conflictRecallTopK/maxInputChars/timeoutMs/recallTimeoutMs/captureTimeoutMs`。LLM聊天模型不能自动充当embedding模型；未配置时保留官方关键词/BM25能力，不伪造向量检索。[embedding定义](D:/养猪/软件编写调试/tdbam/MemoryCore/src/config.ts#L128)。
- Metadata：`TDAI_METADATA_SQLITE_BASE_DIR`、`TDAI_METADATA_MONGO_URI`、`TDAI_METADATA_MONGO_DB_PREFIX`、`TDAI_METADATA_MONGO_TRANSACTIONS`、`TDAI_METADATA_STORE_CACHE_MAX`。本地自动选择SQLite；service要求Mongo URI。旧`TDAI_METADATA_BACKEND/MONGO_DB/SQLITE_PATH`已废弃，不能按旧教程配置。[metadata配置选择](D:/养猪/软件编写调试/tdbam/MemoryCore/src/metadata/store/factory.ts#L65)。
- 可选云端：`tcvdb.url/username/apiKey/database/alias/embeddingEnabled/embeddingModel/timeout/caPemPath`、`cos.secretId/secretKey/bucket`、`redis.host/port/password/db/keyPrefix`、`shark.baseUrl/vdbTtlMs/cosBufferMs/maxInstances`。service缺私有 integrations 时会fail-fast，standalone有本地fallback。
- activity：`analytics.clickhouse.enabled/endpoint`；官方Proxy配置位于 `tdai.enabled/endpoint/apiKey/serviceId`、`tdai.memory.enabled/writeL0/recallL1/injectL2L3/l1Limit/l2Limit/timeoutMs`、`coreSkill.endpoint/serviceToken/serviceId/timeoutMs`。只把它们作为未来核查字段，不推断旧运行值。[Proxy memory客户端条件](D:/养猪/软件编写调试/tdbam/MemoryProxy/src/tdai/client.ts#L69)。

## 8. 原文 + metadata 与当前 marker JSON 的处理

**建议改为官方原文 ingest，并把同步幂等信息放在宿主 ledger/sidecar metadata。** 这不意味着当前 JSON 技术上绝对无法被 LLM 读懂；它的问题是把传输包装混入语义正文、增加token和检索噪声、按碎片/伪bucket切断上下文，而官方 extraction 并不知道该 envelope。

实际 L0 schema **没有 `metadata` 字段，也不接受 caller 幂等 ID**，不能直接建议发送 `messages:[{content:原文,metadata:{marker,...}}]` 并宣称 metadata 会保存。Zod对象会去掉未知字段，handler仅写规定字段。保留出处的方法是：

1. `content`=原始用户/assistant文字，role正确；保留真实 `timestamp/recorded_at`。
2. body保留受信 `team_id/user_id/agent_id/task_id/session_id`。不要把每500条的synthetic bucket作为官方原始会话身份。
3. 本地 outbox记录 `DSH session+seq+part+generation+content hash → request scope + accepted_ids/versions + source model`。metadata在connector自有ledger，不污染prompt正文。
4. 为L0和Skill维护独立投递状态。L0接受不意味着Skill接受；任一网络结果不明，不自动重发，保留`unknown`并对账。官方当前无幂等键，不能声称exactly-once；Skill更不能通过搜原文证明未写。
5. Skill管线传完整五角色原文/工具内容。工具调用参数本来是JSON时保留其真实参数JSON是正确的；不再外套marker envelope。大工具结果交官方compress/oversize处理。
6. 既有marker历史保留原样；转换需单独授权/迁移方案，避免同时保留两份进入extractor导致重复记忆。本次不迁移、不回写。

现引擎还要求整轮来源model相同，否则跳过，且 non-proxy policy排除`deepseek-official`。[模型筛选](D:/养猪/软件编写调试/memory-desk/connector/engine.mjs#L178)。完整支持所有提供商应把“防重复写的来源所有权”与“provider允许列表”分开：已有Proxy负责的会话由明确ownership映射避免重复采集，其余由native负责，不能靠品牌字符串永久剔除功能。

## 9. 保留全部提供商、复用当前模型上游的最小方案

### 9.1 当前DSH接口可用，不需要读取或复制上游秘密

只读Inspect确认：

```typescript
ctx.llm.prepareCall(config:LlmCallConfig,signal?,configure?):Promise<PreparedLlmCall>
ctx.llm.stream(options:GenerateOptions):AsyncIterable<StreamChunk>
// LlmCallConfig={provider:string,model:string,reasoningEffort?,temperature?,maxTokens?,stop?}
// GenerateOptions={provider,model,messages,system?,tools?,toolHistory?,
//   reasoningEffort?,temperature?,maxTokens?,stop?,signal?,sessionId?,purpose?}
// purpose目前仅'compaction'|'session-title'，不能杜撰'memory-extract'。
```

provider adapter注册在DSH，密钥/OAuth/account逻辑由原adapter处理。传入真实provider/model即可，不改主对话上游，不枚举或导出凭证。`prepareCall`能把模型能力校验、adapter注册与后续stream绑定，避免HMR期间混用；finish error/aborted必须转为失败，不吞掉只返回已有文字。[DSH prepareCall实现](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-llm/lib/index.js#L2220>)、[stream waterfall及finish](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-llm/lib/index.js#L2382>)。

### 9.2 最小外部集成：不改腾讯Core算法的本地传输桥

增加宿主内部的OpenAI Chat兼容端点，供Core的`llm.baseUrl`指向；桥仅负责协议转换：OpenAI messages/function tools↔DSH RequestMessage/ToolSchema，DSH StreamChunk↔OpenAI completion/SSE。模型继续走原provider adapter；Core官方AI SDK自己执行`skill_list/skill_view/skill_manage`或file tools循环。

- 必须保留tool_call_id、tool名称、arguments、tool result，以及finish_reason/usage/cancellation/max_tokens/stream语义。不能只将prompt发给DSH并拼回一段assistant文字，那会破坏Skill review和L2/L3工具调用。
- 桥不调用DSH的真实业务`tools.execute`来执行extractor工具；工具执行权在Core已有sandbox/SkillCore。否则同名read/write可能误操作用户workspace。
- 用宿主专属本地访问令牌和不含秘密的模型路由alias；alias映射到已授权provider/model。不要把真实provider key写给腾讯配置。不要将extractor请求再走含记忆注入/采集的MemoryProxy普通会话路由，避免递归提取。
- 当前standalone Core的`llm.model`是全局/单例配置。可以配置一个明确的extractor provider/model（由用户当前选择复制为路由身份），并允许选择任一原生provider；这满足“所有提供商可用”，但不等于“并发所有session逐任务自动跟随各自当前模型”。
- 若必须逐项目/会话跟随，需建立稳定job→route绑定并把route传到官方runner。现有Memory/Skill HTTP请求没有provider/model参数，不能靠全局切换model或“最近活跃会话”猜路由。可选方向为上游新增官方runner注入/任务route hook，或隔离Core实例/实例配置。这里是设计建议，未实现也未授权改配置。
- 工具能力不足的模型需按真实capability拒绝/报错；保留所有provider不意味着声称每个模型都能执行tools。没有授权的fallback不能静默换提供商。

腾讯依据：[runner只用OpenAI Chat](D:/养猪/软件编写调试/tdbam/MemoryCore/src/adapters/standalone/llm-runner.ts#L301)、[官方工具循环](D:/养猪/软件编写调试/tdbam/MemoryCore/src/adapters/standalone/llm-runner.ts#L316)、[模型ref会剥provider前缀](D:/养猪/软件编写调试/tdbam/MemoryCore/src/adapters/standalone/llm-runner.ts#L501)。因此不能把`provider/model`字符串塞入Core就期待它使用DSH adapter。

### 9.3 长期更少协议转换：官方HostAdapter/Runner注入点

官方`HostAdapter`/`LLMRunnerFactory`就是宿主中立边界，runner接受prompt/system/tools/enableTools/maxIterations/workspace/storage/abortSignal等，不应复制L1-L3或Skill算法。[完整中立接口](D:/养猪/软件编写调试/tdbam/MemoryCore/src/core/types.ts#L64)。

然而当前Skill构造器硬编码StandaloneLLMRunner，没有仅靠host factory切换的完整通路。上游最小改进应让Skill也接收同一个受信runner/factory，使Core原有算法、prompts、资源与工具循环共享DSH transport。不能为绕过该缺口在connector重写SkillExtractor。本次推荐外部桥作为无需改腾讯源码的第一实现方向，runner注入作为上游契约改进项；二者均尚未实施。

## 10. 原生DSH connector的最小职责划分

1. **scope与来源所有权**：连接一个真实项目并验证owner/team/资产绑定；保留generation和逐成员真实session。任何重绑/撤销立即阻止新任务和旧任务晚到写入；来源Proxy/native二选一负责入库。
2. **增量投递**：用`sessionProjections`纯fold积累所需原始事件，durable turn/end后从持久日志确认范围。只处理自己的事件，fork inherited prefix不重传；工具call/result进入Skill通路；system/插件注入、recall内容、compaction替代文本不当作原始用户经验重新采集。projection的apply不做网络/写盘，外部drain负责outbox和I/O。[DSH实践](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md#L24>)。
3. **Memory读能力**：保留L0 search/query；增加L1 search/query、L2目录/read、L3 read；需要人工维护时提供受信写入operation映射官方update/write，禁止任意URL/SQL/path跨scope。
4. **Skill全生命周期**：增量add、force archive、direct extract、list/search/get/get-by-name/versions、update/patch、files read/write/remove/export/delete。列表目录与加载是两阶段，自动发现必须把官方候选交给DSH Skill机制。write工具遵守现用户授权；本次仅研究。
5. **DSH Skill provider**：`ctx.skills.registerProvider(control=>({name,list,get}))`，`list`返回`{candidates,complete}`，每个candidate携带稳定locator `{project generation,skill_id,version}`；`get`按locator调用官方get，避免同名Skill碰撞/跨项目。实际DSH provider只有cwd/signal等lookup选项，不能把全局同cwd当作项目权限；应agent-scope注册或可信caller作用域映射，确保同目录不同项目不串库。变更后`control.invalidate()`；不创建本地Skill文件树，不自动执行资源。
6. **Prompt入口**：L3+L2索引采用`ctx.systemPrompt.section/context`或已记录的`agent.inject`；用户当前指令优先。不要改写整个system-prompt/assemble，不在agent/request修改消息。按实际需要保留自动/主动L1召回策略并说明，不能悄悄删除自动发现。[DSH稳定性规范](<D:/应用软件/DeepSeek Harness/DSH Desktop/resources/app/node_modules/@deepseek-ai/dsh-agent-preset/skills/cordis-plugin-development/references/practices.md#L14>)。
7. **模型传输桥**：独立于归档/召回，承载所有provider的extractor调用；不重新注册或重写原模型provider，避免影响现主对话。
8. **状态分层**：至少分别显示L0 accepted、Memory pending/succeeded/failed、Skill buffered/archived/extracting/completed/failed/unknown、可召回产物版本。`pipeline idle`、`connector online`、`健康通过`都不等价于完成。Skill当前无官方result API，只能用后台task日志/可见产物回读等真实证据，缺完成观察就标未知。

上述是实现边界与建议，不是已经提交的实现。现代码中`memory_project`选择/队友继承、L0 ledger等可保留为适配基础；其旧缩减契约应补充为以上完整能力，不再把“只搜原文”当最终产品定义。

## 11. “全部核心功能”的额外边界，不应再次静默删减

除本报告重点核对的Memory/Skill，源码还装配了knowledge、chat-memory管理、memory-prompt模板/设置、generation logs、offload和analytics等模块。`assetbinding`必须覆盖wiki/code_graph/chat_memory/skill类型，而不能把所有资产缩成一张聊天表。[扩展路由装配](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/server.ts#L1177)。

knowledge实际实体schema包含`knowledge_id,type:'wiki'|'code-graph',service_url,name,summary?,team_id,user_id?,repo_url?,branch?`；list为`{team_id,type?,knowledge_ids?:string[<=200],pagination?:{limit?:1..1000,offset?:>=0}}`。SQLite能保存/管理这些实体和绑定，wiki/code graph内容服务本身要接对应官方服务；不能宣称装上SQLite就能执行全部远端资产算法。[knowledge schema](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/knowledge-schemas.ts#L16)。

Memory prompt官方支持L1/L2/L3模板及instance/team/agent层级设置，native adapter应继续透传/保留管理入口，不应换成connector自制prompt。generation log/analytics同样保留为诊断来源，实际外部设施未配置时明确标未启用。[prompt schema与层级](D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/memory-prompt-schemas.ts#L14)。本次未对所有附加管理模块逐接口作完整契约审计，不将它们标成“无功能”或“已验收”；本报告的精确schema保证范围是上文列明的Memory、Skill与metadata绑定/权限接口。

## 12. 后续验收建议（未执行）

实际实施后，应在专用测试项目而非现用户项目验证一次完整闭环：原始DSH user/assistant/tool事件→两条官方ingest→官方L1产物→L2/L3产物→新会话L1/L2/L3召回→Skill归档task→Skill版本/manifest→原生DSH自动发现/加载→patch/文件更新产生新版本。另验证跨项目同cwd、队友源标、fork不重传、撤销后在途任务、未知响应不重发，以及不同provider（含OAuth/account）下的tool-call extractor协议。

必须区分：消息已存、提取已排队、LLM成功、产物已落库、资产已绑定、另一会话已发现/读到。这六步任何缺失都不能再以“完整腾讯记忆功能已接通”结束验收。本次只完成源码及只读DSH契约研究，没有执行上述写入验证。
