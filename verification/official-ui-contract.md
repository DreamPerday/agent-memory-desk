# 官方 Memory Hub 完整 UI 复用与最小改动契约

研究日期：2026-11-13，Asia/Shanghai。范围：本地源码与现有回环服务只读研究。本文件是方案研究，不是已实施或验收回执。

## 1. 结论与必须纠正的交付范围

现有 Memory Desk 只有自造项目、连接和检索界面，官方完整功能仍需跳到另一个页面。它不能作为“保留 Tencent Agent Memory 全部核心功能”的交付。下一版应直接以官方完整 React 应用为主体，仅增加项目选择、DSH 接入和团队成员状态；保留官方工作台、Wiki、Code Graph、Skill、Chat Memory、团队/成员、Agent、API Key、使用说明、配置/角色允许的可观测页面以及原业务弹窗、绑定流程。

**最小且能落地的建议候选：8436 提供官方 React 完整生产构建，`/api/v1/*` 透明反向代理当前 8125 的 Panel BFF；保留现有本地 DSH 连接后端与 `/bridge/*`。只在官方 `GlobalHeader` 加项目/DSH 控件及少量 Agent 选择同步。** 不需要重写数据管理页面，不需要重建 MemoryCore/MemoryKnowledge/MemoryProxy，不需要迁移现有业务数据。

这是待用户/主代理选择的实现候选，本研究没有替用户拍板或改代码。纯代理官方 UI 也可立即保留完整官方页面，但“在完整 UI 内增加一致的项目栏并同步选中 Agent”需要小幅 React 源码补丁，或承认外围栏与官方页内筛选独立；不能靠 DOM 注入/模拟点击冒充集成。

## 2. 已核实的本地部署事实

以下探测只使用公开 GET，无携带用户凭证的业务请求；没有触发导入、资源绑定、注册、登录、重建或停止服务。

| 入口 | 只读结果 | 解释 |
|---|---|---|
| `http://127.0.0.1:8125/health` | 200，`{"status":"ok"}` | 官方 Panel 健康 |
| `http://127.0.0.1:8125/` | 200，title `Memory Hub` | 官方 UI 位于此端口 |
| 同页静态入口 | `/assets/main-BTt32AY0.js`、`/assets/main-COX5XWqW.css`、`/logo.png` | 运行的是生产静态构建，不是 Vite 开发页 |
| `http://127.0.0.1:8125/api/v1/auth/methods` | 仅 `user_key` 启用 | 当前部署不启用 WOA；源码仍支持 WOA，不应删除 |
| `http://127.0.0.1:8125/api/v1/meta/instances` | instance `default`，gateway `http://memory-core:8420`，proxy `http://127.0.0.1:8096`，`analyticsEnabled:false` | 上游容器网络地址应由现有 BFF 使用，不能直接当浏览器地址 |
| `http://127.0.0.1:8424/health` | 200，status ok | Knowledge Service；不是官方 UI 端口 |
| `http://127.0.0.1:8436/health` | 200，Memory Desk 1.1.0 | 现应用仍运行 |

`docker ps` 确认现有三个容器：`tdai-memory-core` 暴露 8420，`tdai-proxy` 暴露 8096，`tdai-memory-hub` 同时暴露 8125、8424，均绑定 127.0.0.1。

Memory Hub 当前镜像 ID：`sha256:c75bd28a5dbd045f43a0df9e6052b4fe26c06bfe911d90773b8ac805faf79b78`。仅有的数据卷挂载目标为 `/data/knowledge`，来源 `/var/lib/docker/volumes/tdai-panel-data/_data`。本次只读取挂载元信息，没有读取该卷内容。

容器内 `/app/panel/web/dist/index.html` SHA256：`40f980a4b3523a7099397005d70b4e9882d1aadb53af95924814857a9c14bdae`。当前根页面响应未设置 CSP 或 X-Frame-Options；这是本次响应事实，不是对所有接口或未来部署的保证。

本地源码目录不是独立 Git checkout：`git -C tdbam rev-parse --show-toplevel` 返回其父工作区，`tdbam/` 整目录在该父仓中为 untracked。父仓 HEAD `af3e2552391eab6e7cee406d786377afa36d766d` **不能用作官方源码版本**。附录改用逐文件 SHA；尚未证明本地源码与当前容器的所有编译产物完全一致。

## 3. 官方 UI 的完整页面与路由

权威路由是 [routes/index.tsx](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/routes/index.tsx#L20>)。实现是 `createHashRouter`，不是文件顶注释里的 BrowserRouter。HTTP 路径保持 `/`，前端用 `#/...` 导航；刷新和深链容易保留。

| URL fragment | 页面与必须保留的功能域 |
|---|---|
| `#/` | 工作台、Task 看板、任务/参与关系、外部 Task 来源导入 |
| `#/wiki` | Wiki 团队/Agent 资产、导入/上传、处理状态、页面/原始文档/搜索、预览、绑定、可见范围 |
| `#/code` | Code Graph 团队/Agent 资产、仓库来源、分支、SSH/source 配置、建图/同步、探索/搜索、绑定 |
| `#/skills` | 团队/Agent Skill、正文与资源文件、导入/导出、版本、编辑、fork 到 Agent、可见范围 |
| `#/memory` | Chat Memory 团队/Agent 资产、L0/L1/L2/L3、时间/分页/检索、导入、编辑、共享/借入/解绑 |
| `#/analytics` | 使用与成本、成员/资产/模型下钻；必须沿用原角色、功能开关、ClickHouse 可用性判定 |
| `#/team/members` | 团队成员及角色操作 |
| `#/team/agents` | Agent、提示词、资源绑定、默认 Agent 模板、Session 默认配置 |
| `#/team/api-keys` | API Key 管理 |
| `#/guide` | 官方使用说明与引导 |

官方还有全局语言切换、设置、我的资料、登出、团队切换、侧栏分组、多标签页及首次使用引导。完整复用应保留 [ConsoleLayout](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/ConsoleLayout.tsx#L192>)、[菜单定义](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/constants/menu.tsx#L44>) 和所有路由，不以新首页替换/隐藏这些入口。

“保留全部功能”指保留官方已实现功能及原权限/配置条件，不能把当前关闭的可观测开关偷偷开启，也不能把官方本来不公开的接口补成伪功能。当前 [base.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/api/base.ts#L22>) 的 `PANEL_CAPABILITIES.assets=false` 是通用旧资产 API 能力标记，不代表 Wiki/Skill/Code/Memory 页面都不可用。

## 4. 官方认证与权限真实契约

### 4.1 当前 user_key 登录

[panelSession.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/panelSession.ts#L18>) 实际将 `PanelSession` 存入 **localStorage**，key 为 `tdai-panel.session`，字段包括 `authMethod`、`instanceId`、`instanceName`、`userKey`、`user`。部分文件仍写 sessionStorage/无 Cookie，已过时，应以实现为准。

请求链如下：

1. `GET /api/v1/meta/instances` 获取公开实例列表，不返回实例 `api_key`。
2. `GET /api/v1/auth/methods` 获取登录方式。
3. 官方登录页有 `POST /api/v1/auth/user-key/preview`、`POST /api/v1/auth/user-key/login`，body 含 `instance_id`、用户提供的 `user_key`，login 还可含 `username`。**login 可能首次注册用户，不是只读验证**，本次未调用。
4. 恢复旧凭证会调用 `POST /api/v1/meta/auth/verify`：header 只有 `X-Tdai-Service-Id`，`user_key` 在 body。返回信封 `code:0,data:{valid,user}`。
5. 已登录业务请求带 `X-Tdai-Service-Id:<instanceId>`、`X-Tdai-User-Key:<userKey>`；浏览器只应得到用户自己的凭证，不能获得实例注册表中的 gateway API key。

恢复时向服务端验活与异步竞态处理在 [LoginGate.resumeSession](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/components/LoginGate.tsx#L95>)；跨 tab 登录/登出同步在 [auth store](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/stores/auth.ts#L74>)。

8436 与 8125 的 localStorage 属于不同 origin，不会自动共享登录。保留官方登录页，让用户在新应用正常登录；不读浏览器存储，不把旧服务密钥注入 JS/HTML，不把现应用服务端 user-key 文件自动发给前端。

### 4.2 IdP/WOA 会话不能删

源码支持 WOA 登录/authorize/callback、pending preview/complete/dismiss/resume、session 查询和 logout，见 [auth routes](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/routes/auth.ts#L47>)。`GET /api/v1/auth/session` 负责恢复 IdP 会话；浏览器的 `userKey` 是空字符串，真实用户 key 在服务端会话中。

Cookie 默认名 `tdai_idp_session`，`Path=/; HttpOnly; SameSite=Lax`，默认 28800 秒，HTTPS 情形可带 Secure，见 [cookies.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/auth/cookies.ts#L10>) 与 [配置](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/config/panel-config.ts#L183>)。会话存在 [MemorySessionStore](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/auth/session-store.ts#L31>) 内存中，重启会失效。

[validatePanelMetaHeaders](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/middleware/validate-panel-headers.ts#L34>) 优先用户 header key，否则用 Cookie 查当前实例会话；实例 ID 缺失返回 `MISSING_INSTANCE_ID`，无 key/会话返回 `MISSING_USER_KEY`。透明代理必须保留 Cookie、所有 Set-Cookie、业务头、状态码及重定向。默认 Cookie 不含 Domain，且 Cookie 不按端口隔离；同为 127.0.0.1 的不同端口可能共享 Cookie，但 localStorage 仍不共享，不能把二者混为一谈。localhost 与 127.0.0.1 也不能混用。

未来启用 WOA 时，配置中的外部 app/callback 地址可能仍指向 8125；需要按实际配置验证回跳，不应声称仅代理即可保证跨 origin 回跳。当前 WOA 未启用，本研究没有修改相关配置或读身份存储、session-secret。

### 4.3 原权限须原样保留

- `system_admin` 来自服务端 `user.user_type`，不是用户名或应用自造管理员开关；见 [useCurrentRole](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/services/useCurrentRole.ts#L20>)。
- 非全局管理员角色依据当前团队成员关系；团队 owner/admin 与全局 system_admin 是不同维度。
- 官方管理页可让全局/团队管理员看到全团队 Agent，普通成员管理页只显示自己 owner 的 Agent，见 [TeamManagementPanel](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/components/team/TeamManagementPanel.tsx#L83>)。
- Wiki/Code/Skill/Memory 的固定资产 Agent 选择列表当前过滤为 owner=self；团队资源范围仍保留。不要因为新增项目栏而把所有团队资产都过滤掉。
- 资源页实际 [ResourcePage](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/pages/ResourcePage/index.tsx#L10>) 对 admin/member 都正常渲染。仓库仍有旧 [RouteGuards](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/components/RouteGuards.tsx#L11>) 写“admin 不可看资源”，但它没有挂进当前路由，不能照旧注释重建限制。
- 可观测入口要求 admin、面板开关开启且 CH 未确认不可用；reviewer 的成员入口受限。原官方能力判断应继续使用。
- 服务端继续验证用户、团队成员关系、资源 owner/可见性/ACL；前端菜单只是显示条件，不是授权依据。知识绑定实现示例见 [allocate-routes](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/routes/knowledge/allocate-routes.ts#L54>)。

## 5. 前端 API 与官方 BFF 代理表

官方 [buildPanelApp](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/app.ts#L21>) 先注册 API，再服务 `UI_DIST_DIR`，最后为非 API 路径回退首页。所有官方业务前缀 `/api/v1` 都应整体代理到 8125，不要只挑当前自造 UI 用到的几个接口。

| 浏览器接口族 | 方法及功能 | 既有后端行为 |
|---|---|---|
| `/api/v1/meta/instances` | GET 公开实例/能力 | 从实例注册表投影，不返回服务端 key |
| `/api/v1/auth/*` | GET/POST 按原路由 | 用户登录/IdP/会话，不改写成 Memory Desk 的 `{ok}` 信封 |
| `/api/v1/meta/{action}` | POST | 白名单 action → Gateway `/v3/meta/{action}`；列表分页通常 `limit/offset` |
| `/api/v1/skill/{action}` | POST | → Gateway `/v3/skill/{action}`；身份字段在 body，分页为 `pagination:{limit,offset}` |
| `/api/v1/chat-memory/*` | POST | Panel 聚合/治理逻辑 → Core 数据面/元数据 |
| `/api/v1/knowledge/*` | POST | Panel 权限、metadata 与 Knowledge Service 编排，不是直连 8424 的简单换前缀 |
| `/api/v1/agent-overview/bootstrap` | POST | Agent 及挂载计数聚合 |
| `/api/v1/agent/delete-cascade` | POST | 先归档相关 Skill 等，再 archive Agent；不可用裸删除替代 |
| `/api/v1/task/*` | POST，具体以注册为准 | Task 聚合及外部来源 providers/list/import 等 |
| `/api/v1/analytics/*` | GET/POST | → Gateway `/v3/analytics/*`，保留能力与权限条件 |

官方业务通常返回 `{code,message,request_id,data}`；Memory Desk 本地扩展返回 `{ok,...}`。代理不得把两种信封互相包装。未知官方 API 的真实 4xx/5xx 必须保留，不能 SPA fallback 成 200 HTML。

### 5.1 项目选择最低需要的官方元数据接口

以下是接口契约示例，不是本次已执行的请求。请求均为 POST，认证头按 §4；ID 仅为占位符。

```json
POST /api/v1/meta/team/list
{"user_id":"<current_user_id>","limit":100,"offset":0}

POST /api/v1/meta/agent/list
{"team_id":"<team_id>","owner_user_id":"<current_user_id>","status":"active","limit":100,"offset":0}

POST /api/v1/meta/agent/get
{"agent_id":"<agent_id>"}
```

官方 [agentsApi](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/api/agents.ts#L36>)、`useTeams/useAgents` 已具备分页和共享缓存，项目栏优先复用，不另建第二套官方目录层。Agent 创建/编辑及资源配置继续用官方页面。

### 5.2 资源绑定的关键区别，不能简化成统一 ACL

[meta-actions](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/api/meta-actions.ts#L92>) 明确公开 `/api/v1/meta/agent-fixed-asset/*` 返回 501 `NOT_IN_SCOPE`。前端有历史 helper 不代表接口已开放。

- **Skill**：真正挂载使用 [skillApi.forkToAgent](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/api/skills.ts#L229>)，读取源内容及资源，创建 `owner_agent_id=目标 Agent` 的独立副本；不是只写 `acl/grant`。原 fork 对单资源读取失败会跳过，是官方现存行为，本研究未改。
- **Wiki/Code**：`POST /api/v1/knowledge/allocate` body `{team_id,knowledge_id,agent_id}`；`unbind` body `{knowledge_id,agent_id}`；`agent-fixed` body `{agent_id}`。Panel 先验证资源/Agent/team，再分页读取、追加/删除、全量 set 绑定，保留其他资产。
- **Chat Memory**：使用 [chatMemoryApi](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/api/chat-memory.ts#L65>) 的 `team-assets`、`agent-fixed`、`my-agents`、`layer`、`search`、`create`、`import`、`patch-scope`、`allocate`、`unbind`、`set-agent-fixed`、`layer-update` 等业务接口。例如 allocate body `{team_id,block_id,agent_id}`；分层读取 body `{block_id,layer,limit,offset,...}`。
- 官方还有代码仓/文档来源、上传/原始文件、wiki page/raw、版本、成员、API key 等接口。整体保留官方客户端、BFF和资源组件即可覆盖，不应以“项目CRUD完成”代替。

## 6. “项目”、官方选择状态和 DSH session mapping

### 6.1 当前不存在一个官方 Project 实体或 Project Mapping API

在本地官方源码与 Memory Desk 的 ts/tsx/mjs/js 中检索 `headerMenu/headermenu/projectMapping/project-mapping/session-authentication` 未发现同名模块。官方具体顶栏就是 `GlobalHeader + TeamSwitcher`。未发现官方“project mapping”路由；不能凭命名杜撰接口。

现应用 [backend.readCatalog](<D:/养猪/软件编写调试/memory-desk/backend.mjs#L177>) 把当前业务用户 owner 的活跃 Agent 映射为 `memories`/“项目”，可加本地 `projectAliases` 显示名；`project.id === agent_id`，`project.teamId === team_id`。新项目接口也实际创建 private Agent，不是另建官方 Project 表。

最小数据关系：

```text
项目显示项 → (instance_id, team_id, agent_id, owner_user_id)
DSH根对话 → 本地 binding(sessionId, agentId, teamId, userId, generation)
DSH团队成员 → 同一项目 + 独立sessionId/generation/ledger + parentBindingId
官方资源 → 继续归属/绑定到原来的team/Agent，不迁移
```

现有后端请求固定 `X-Tdai-Service-Id:default`，binding 未保存 instanceId，见 [backend.request](<D:/养猪/软件编写调试/memory-desk/backend.mjs#L96>)。当前 live 只有 default，短期可显式限定 DSH 项目连接为该已配实例；官方 UI 仍保留自己的全部实例选择。若后续声称支持任意实例项目，必须同步扩展本地凭据、binding、目录/授权和ledger身份，不能只在下拉加一项。

### 6.2 官方 UI 状态并非一个全局 activeAgent

- 全局团队 ID：localStorage `tdai-memory.activeTeam.v1`；[writeActiveTeamId](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/services/backendStore.ts#L263>) 写入并发本地事件，Zustand store 接收更新。
- [TeamSwitcher.pick](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/GlobalHeader/TeamSwitcher.tsx#L56>) 只切团队；按团队缓存无需全站 invalidate。
- [Chat Memory hook](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/pages/ChatMemoryPage/hooks/useChatMemory.ts#L59>)：局部 `scopeTab`、`agentFilter`，默认 fixed，Agent 无效时选择本人第一个 Agent。
- [Skills hook](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/pages/SkillsPage/hooks/useSkillsPanel.ts#L27>)：局部 `tab`、`selectedAgent`，按本人 Agent 过滤。
- [Wiki hook](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/pages/WikiPage/hooks/useWikiSources.ts#L50>)、[Code hook](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/pages/CodePage/hooks/useCodeSources.ts#L73>)：局部 `agentFilter` 与固定资产 ID 集合。

因此只改顶栏文案不会让全部页面切到项目。最小同步补丁是在现有官方 Zustand 体系加一个只保存项目元组的 UI store（按 instance/user/team 限定），选项目时先切团队，等待目录校验后将四个资源 hook 的本人 Agent 选择设为该 Agent；保留原团队/固定资产 tab 和原下拉可用。无效/无权限/归档时清除项目选择；退出登录清缓存；不能把上一个用户的 Agent 带入新登录。

全局 UI 项目选择只是浏览范围，不是修改 DSH 会话授权。只有用户点击“接入此对话”或已授权的 agent self-selection，才调用现有 binding API。团队切换时应清除/重新校验不属于该团队的项目；不要默默改变已连接会话的历史项目。

### 6.3 官方 user-session-default 不等于 DSH 每会话绑定

官方已有 [userSessionDefaultApi](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/api/user-session-default.ts#L62>)：

```json
POST /api/v1/meta/user-session-default/get
{"user_id":"<current_user_id>"}

POST /api/v1/meta/user-session-default/set
{"user_id":"<current_user_id>","team_id":"<team_id>","agent_id":"<agent_id>","task_id":"default"}

POST /api/v1/meta/user-session-default/delete
{"user_id":"<current_user_id>"}
```

必须本人改本人；`task_id` 必填，“不关联 Task”用字面量 `default`；get 未配置可能经 BFF 返回 `{}`，应按内容判空。它是 **MemoryProxy 新 Session 的账户默认值**，不是本地 `sessionId→project` 绑定，不应每次切项目就写入。官方 Proxy 还有 header preset 选择，受真实可见团队/Agent校验，见 [preset.ts](<D:/养猪/软件编写调试/tdbam/MemoryProxy/src/session/preset.ts#L85>)。本次没有读取正在运行 Proxy 的秘密配置，未验证其实际默认路由。

Core `/v3/session/add` 是对话记录写入端点，不是 UI 项目映射，见 [v3-session-router](<D:/养猪/软件编写调试/tdbam/MemoryCore/src/gateway/v3-session-router.ts#L1>)。不能把它拿来绑定项目。

### 6.4 现有 Memory Desk session authentication 与 mapping 可直接复用

[server](<D:/养猪/软件编写调试/memory-desk/server.mjs#L63>) 已有独立本地 UI session：

| API | 现有认证与作用 |
|---|---|
| GET `/api/bootstrap` | 返回 sanitized settings、connector、sessions、bindings 和 csrf；设置 HttpOnly `memory_desk` Cookie，SameSite=Strict |
| GET `/api/state` | 要求该 Cookie；返回当前连接/成员快照，不返回csrf |
| POST `/api/catalog` | Cookie + `x-memory-csrf`；返回后台当前业务用户及项目/团队目录 |
| POST `/api/bindings` | 同上；body `{sessionId,agentId,teamId}`，校验 connector在线、已报告eligible会话、Agent归属与团队，创建新generation |
| POST `/api/bindings/disconnect` | 同上；body `{id}`；撤销后续同步，不删除远端记忆 |
| POST `/bridge/projects` | 私有 connector Bearer；禁止带浏览器 Origin；`{sessionId,action:list/status/connect/disconnect,projectId?}` |
| POST `/bridge/poll` | 私有 Bearer；上报真实 sessions/statuses，返回有效bindings |
| POST `/bridge/memory` | 私有 Bearer +有效bindingId/generation；数据同步/检索 |

本地 bootstrap 是回环应用的浏览器防跨站会话，不是腾讯用户登录。两者应并存，不应让“官方已登录”自动成为任意本地写权限。反之，不能要求官方 `/api/v1/*` 带 `x-memory-csrf`，否则所有原官方客户端都会失败。

接入前至少核对官方当前 `session.user.user_id` 与 `/api/catalog.user.id`、实例 default 及Agent/team一致；现应用后台可能预配了另一个业务用户，不能显示 A 的官方数据却把 DSH 接到 B。不要从前端把官方 key 自动覆盖到现应用设置中，也不要因 UI 项目选择静默切换后台凭据。

成员继承和状态见 [store](<D:/养猪/软件编写调试/memory-desk/store.mjs#L51>)：`parentSessionId/memberName` 来自connector真实团队关系，autoJoinMembers为同一项目创建独立binding；显式撤销成员不自动再接回；父连接断开递归撤销继承连接；不同项目不能直接覆盖旧活跃binding，需先断开。状态应分别显示online、工具注册、已确认片段、pending、lastSync、recallOk，不能仅凭心跳显示“已成功记忆”。

现 [connector](<D:/养猪/软件编写调试/memory-desk/connector/index.mjs#L97>) 已注册 `memory_project` 与检索工具并按真实 membership 跟随主对话；本研究仅核对源码，没有安装、重配或启停插件。

## 7. 现有 HeaderMenu 的具体最小落点

| 落点 | 最小用途 |
|---|---|
| [GlobalHeader/index.tsx:58](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/GlobalHeader/index.tsx#L58>) | `TeamSwitcher` 后追加项目选择；右侧追加DSH连接/成员状态入口；保留官方语言/设置/资料/登出 |
| [TeamSwitcher.tsx:56](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/GlobalHeader/TeamSwitcher.tsx#L56>) | 保留团队选择语义；项目选择调用同一个writeActiveTeamId，不复制团队CRUD |
| [ConsoleLayout.tsx:200](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/ConsoleLayout.tsx#L200>) | 已统一渲染全局Header，通常无需改页面路由或侧栏 |
| [stores/auth.ts:41](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/stores/auth.ts#L41>) | 原logout/401清理时同时清UI项目选择，不隐式撤销已运行DSH binding |
| 四个资源hook（见§6.2） | 接入小型selectedProject来源，保留原局部筛选/团队资产tab与API |
| [memory-desk/server.mjs:67](<D:/养猪/软件编写调试/memory-desk/server.mjs#L67>) | 在通用`/api/`分支之前插入`/api/v1/*`透明代理；改静态资源服务指向完整官方dist |
| [memory-desk/backend.mjs:374](<D:/养猪/软件编写调试/memory-desk/backend.mjs#L374>) | 复用现binding权限与代次逻辑；如需身份一致性门控，仅在此作小幅校验扩展 |

建议新增文件限定为：项目栏组件、DSH接入/成员面板、一个官方UI项目store、一个本地extension API client。沿用React18/Zustand/Tea，不引入新的应用框架或状态管理库。新建项目可直接引导到官方Agent创建流程，或调用同一个官方agentsApi；不能再做只有项目CRUD却没有资源配置的另一套界面。

## 8. 两条复用方案的可行性与边界

| 候选 | 可保留完整官方功能 | 项目栏联动 | 改动/局限 |
|---|---|---|---|
| A：8436同源透明代理8125完整页面 | 可以；保留HTML/assets/logo/API和hash | 原封不动的官方bundle不认识新项目状态 | 零官方源码改动可显示完整官方UI；若外围栏+iframe，需增加专用文档入口、保留根绝对assets/API，并调整本应用frame CSP；官方页内Agent与外围栏仍需明确区分或加正式桥接，不能DOM模拟 |
| B：官方React完整源码只加小补丁，8436服务其dist，API仍代理8125 | 可以；所有官方路由、页面、组件、请求都保留 | 可在现有store/hooks内直接同步，最连贯 | 需要一次前端构建；不必改/重启官方8125，不必改数据卷或另启Panel后端 |
| C：修改官方React并直接替换8125服务的静态dist | 技术可行，数据仍在原服务/卷 | 同B | 对当前镜像静态目录直接覆盖是临时容器层变更，重建会丢失；正式需要镜像/挂载发布且改变原服务；超出本次只读边界，当前不执行 |

A如果只做HTTP透明代理就已经能返回完整UI，但不能凭此声称“项目栏+页内状态已集成”。本任务的完整目标更适合B。A的iframe讨论仅针对独立Memory Desk应用，不是把页面塞进DSH插件UI。

## 9. 8436反向代理与静态资源必须处理的细节

建议按顺序路由：

```text
1. /bridge/*                        → 保留现有私有connector认证
2. /api/v1/*                        → 原请求透明代理 http://127.0.0.1:8125
3. /api/bootstrap /api/state 等本地API → 保留现Cookie/CSRF及原handler
4. /assets/* /logo.png 等官方产物      → 完整官方dist，正确MIME/缓存
5. / 与非API前端路径                 → 官方dist/index.html
6. 未知API                          → 原有真实错误，不返回HTML
```

- 现 [server](<D:/养猪/软件编写调试/memory-desk/server.mjs#L76>) 只有5个静态白名单项，不能服务官方完整assets；需要安全的dist静态文件解析，保留路径越界检查。
- 现 `/api/*` 要求本地cookie/CSRF且只接受POST，必须让官方 `/api/v1/*` 在它之前分流；官方auth/instances有GET，不能全部套本地POST限制。
- 现本地JSON body上限512KB；Wiki文本/富文档默认512KB/10MB且可配置，base64还会膨胀。官方代理应透传原始body，不经过此本地JSON解析器。
- 现 [backend.request](<D:/养猪/软件编写调试/memory-desk/backend.mjs#L96>) 的10秒超时、2MiB返回上限、JSON信封转换只适合现应用有限API，不适合作为官方BFF通用代理。代理应流式转发响应、保留原超时/取消/状态/错误，避免破坏导出、资源、长处理/轮询。
- 保留`X-Tdai-*`、Cookie、多个Set-Cookie及Location；剔除hop-by-hop头，不能写死全局业务用户key，也不能把实例服务端key返回浏览器。
- 官方生产资源与logo使用根绝对路径。若部署在子路径，单独改Vite `base`仍不够，源码里`/api/v1`、`/logo.png`也是根绝对路径。B在8436根目录提供UI最省改动。
- 现 [server CSP](<D:/养猪/软件编写调试/memory-desk/server.mjs#L26>) `style-src 'self'`、`img-src 'self'`、`frame-ancestors 'none'`等是为自造静态页设的；Tea动态样式、文档/图像预览、导出blob、图可视化等需按真实官方页面资源行为核对并作最窄调整。不能未经真实浏览器验证就原样套用并宣布功能齐全。
- 不因代理而放宽私有bridge给浏览器，不关闭现本地Host/Origin校验，不新增公网监听。

## 10. 构建与部署结构、命令

### 10.1 官方结构

- [MemoryPanel/package.json](<D:/养猪/软件编写调试/tdbam/MemoryPanel/package.json#L9>)：Node>=22，`build=tsc`，`start=node dist/index.js`，`dev=tsx watch src/index.ts`。
- [web/package.json](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/package.json#L6>)：React18/Vite6/TS，`build=tsc && vite build`，输出`web/dist`。
- [vite.config](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/vite.config.ts#L18>)：开发默认5173，`/api/v1`和`/health`代理`VITE_TMC_BACKEND_URL`（默认8123），`/v3`代理`VITE_SKILL_GATEWAY_URL`（默认8420）；生产构建不内置dev代理，需要8436提供真正反代。
- [panel-config](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/config/panel-config.ts#L250>)：原生Panel默认`PORT=8123`、`HOST=0.0.0.0`、`UI_DIST_DIR=./web/dist`，不能把默认8123误作当前8125。
- [combined Dockerfile](<D:/养猪/软件编写调试/tdbam/deploy/panel-knowledge-combined/Dockerfile#L23>)：UI builder→Panel builder→Knowledge builder→runtime，复制官方完整dist；runtime暴露8125/8424。
- [start-combined.sh](<D:/养猪/软件编写调试/tdbam/deploy/panel-knowledge-combined/start-combined.sh#L126>) 给Panel设置PORT/UI_DIST_DIR/实例注册表/KS地址；默认会做Knowledge LLM binding同步，可能写官方元数据。因此本目标没有必要另起一个官方Panel进程。

### 10.2 授权实施后的最小命令，当前均未执行

选择B时，先在独立应用工作目录保存官方web完整源码及必要license，保留官方相对资源与package-lock；补丁只覆盖§7列出的落点。下面假设未来放在`memory-desk/official-web`（当前尚未创建），构建机已有锁定依赖：

Windows PowerShell：

```powershell
Set-Location 'D:\养猪\软件编写调试\memory-desk\official-web'
npm run build
# 将生成的完整dist交给8436静态服务配置，不覆盖8125容器文件。
Set-Location 'D:\养猪\软件编写调试\memory-desk'
node server.mjs --data-dir .\data --port 8436
```

Linux：

```sh
cd /path/to/memory-desk/official-web
npm run build
cd /path/to/memory-desk
node server.mjs --data-dir /path/to/private/memory-desk-data --port 8436
```

这些启动命令是下一轮发布说明，不应在当前8436已运行时重复启动；实际替换应用版本需单独授权发布窗口。本次没有停止任何服务。

当前本地官方Panel/web均无`node_modules`或`dist`，所以**没有可直接离线执行的本地React构建环境**；本研究没有安装依赖、运行构建或测试。将来开发/CI需要按官方lock准备依赖；`npm ci`属于未来明确授权的构建步骤，不是本次执行动作。可由构建机产出完整dist，Windows/Linux终端分发同一静态产物，运行期无需安装React依赖。

如果决定维护官方combined镜像，原配方命令在Linux/WSL构建环境为：

```sh
cd /path/to/tdbam/deploy/panel-knowledge-combined
KEEP_CTX=1 IMAGE_NAME=team-memory-panel-knowledge IMAGE_TAG=<new-version> ./build.sh
```

[build.sh](<D:/养猪/软件编写调试/tdbam/deploy/panel-knowledge-combined/build.sh#L27>) 用rsync准备context，依赖Docker/rsync，默认构建Linux/amd64，Dockerfile内部会安装依赖。脚本默认会清旧context，不能在未核实路径时直接运行；本次未运行。B只复用静态前端时不必重建整个combined镜像。

独立Windows/Linux应用与“独立存储引擎”应分清：应用可以是本地Node进程+浏览器，与DSH UI无关；完整腾讯功能仍依赖现有Core/Hub/Proxy。若以后要一包离线新装，打包既有服务镜像/启动器即可，当前不引入Electron/Tauri或新的后端框架。Linux本机服务的容器地址应由既有BFF解析，不能将`memory-core`直接暴露给终端浏览器。

## 11. 保持原服务与数据的实施顺序

1. 冻结并记录官方源码文件SHA、当前容器镜像ID和公开首页构建入口；为后续补丁准备独立副本，保留当前服务运行。
2. 先让新8436实现完整官方dist静态服务和全部`/api/v1/*`反代；复用官方登录。此阶段用真实浏览器逐路由与8125对照，不先重画页面。
3. 在原GlobalHeader追加项目选择/DSH入口，复用原团队/Agent目录；新增项目UI store，把四个资源页Agent选择做最小同步，保留团队资源与原下拉。
4. 接入现`/api/bootstrap/state/catalog/bindings`与connector状态；验证腾讯UI用户与现后台用户/instance一致后才允许“接入”。保持原bridge私有认证、generation、ledger及成员继承。
5. Windows/Linux分发官方完整静态产物及现Node运行逻辑；仅升级8436应用，不改8125/8424/8420/8096配置，不重新导入历史，不换数据卷。UI与Backend都继续访问原实例/Agent/资产ID。
6. 在明确授权的发布与验证窗口，用真实浏览器核对全部功能；若要测试写操作，另行使用可控测试资产/清理方案，不能在本次研究里做真实绑定/删除/导入。

直接修改官方React再构建能保持数据：静态UI本身不是业务数据库，API继续走当前BFF即可。直接修改当前容器里的dist虽然也不自动迁移数据，却会改变原服务且难以持久版本化；因此B比覆盖8125更符合本次独立应用和保留原服务边界。

## 12. 后续验收的具体门槛与本次验证限度

后续应在真实浏览器打开8436，逐项对照同身份8125：

- 全部官方路由、菜单、设置、语言、资料、登录/重登/退出以及hash刷新深链；有权限的页面不能被新项目栏隐藏。
- Chat Memory四层、分页/时间窗/搜索/原始内容；Skill正文、文件、版本、导入/导出、fork；Wiki/Code真实预览、来源配置、处理状态、资源绑定与解除。
- Agent编辑、默认模板、用户Session默认、团队成员与API keys的原权限行为；analytics维持配置开关。
- 同一项目跨资源页Agent一致；切团队、快速切项目、Agent归档、401、换用户无旧数据串入；原团队公共资源始终可访问。
- DSH根对话与成员的真实sessionId、父关系、独立ledger、连接/断开/重连、pending与recall状态；官方UI项目选择不能单独授权后台写入。
- API正反例保持原状态码/信封；上传大小/导出MIME/Cookie/Set-Cookie/重定向/CSP均不被代理破坏；Windows与Linux用相同静态版本。

**本次已验证的是本地源码契约、公开HTTP入口、容器端口/镜像/挂载元信息及关键文件SHA。没有真实浏览器控制工具，没有做DOM模拟、mock截图或视觉验收；没有读取用户密钥、配置秘密、浏览器localStorage、业务数据库或数据卷；没有安装依赖、构建、修改业务代码或原服务。认证后的业务操作及源码与镜像完全一致性仍未验证。**

## 附录：关键文件 SHA256

| 文件 | SHA256 |
|---|---|
| [routes/index.tsx](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/routes/index.tsx>) | `35c138604576b5f88c37d5f6c01054d114856e3a6e93bc724ef38e21b913309c` |
| [GlobalHeader/index.tsx](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/layouts/GlobalHeader/index.tsx>) | `5f3f0819c7170ecacc106c06560108122895fbd4b417bdc4b70f32a3d2b5d087` |
| [panelSession.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/src/lib/panelSession.ts>) | `37cf190139e35a1bceeeae489c6431b8ab95898531c0d80d7f0d3abd95896425` |
| [Panel app.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/app.ts>) | `c5d50f0db020a855301c3c639e30bfd0867a367c22a1d661d13de34e50aa457e` |
| [validate-panel-headers.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/middleware/validate-panel-headers.ts>) | `26bd4c0c6e093aba9ba7135f412148718879795bc56c560123884847c9a3d80d` |
| [auth routes](<D:/养猪/软件编写调试/tdbam/MemoryPanel/src/panel/http/routes/auth.ts>) | `1808aabc1ef0a660429bce49411438a93e4f4f6a760aa071585e1356ceb3f262` |
| [vite.config.ts](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/vite.config.ts>) | `a4c05c16b36a18eaa189828d4b87326eea90fff6852721b0460675c4fe40a0c1` |
| [web/package.json](<D:/养猪/软件编写调试/tdbam/MemoryPanel/web/package.json>) | `d417f7ed256ae98f2013af97a3b4785e95b93a819bd5c33e9d34f4e031c13fad` |
| [combined Dockerfile](<D:/养猪/软件编写调试/tdbam/deploy/panel-knowledge-combined/Dockerfile>) | `20792effd2d86fe59ec83941f7dad742dc46ebc76c9f56a147cae89a4b3f533b` |
| [Memory Desk server](<D:/养猪/软件编写调试/memory-desk/server.mjs>) | `668e0d99f52782710cde1ba989e4dd2d9d7d48e75108188a04be13b62e9816aa` |
| [Memory Desk backend](<D:/养猪/软件编写调试/memory-desk/backend.mjs>) | `55f72ef283233efe55838105538030c58788040697fc274346cdcd0907aaff01` |
| [Memory Desk store](<D:/养猪/软件编写调试/memory-desk/store.mjs>) | `aa3a3f72eeb2f993e52de051c3558e79fe66a5859f03a079ce28fba4c9a7d88d` |
| [connector/index.mjs](<D:/养猪/软件编写调试/memory-desk/connector/index.mjs>) | `a62457848cbefbc2adeb00587d1050e6cf36f393e655089d44143f13a7071e2a` |
