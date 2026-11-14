# Memory Desk 2.0.2 · 项目记忆管家

当前便携发行修订为 r2：沿用2.0.2运行组件，移除了跨平台契约测试对TypeScript开发包的依赖。首包保留留档，交付使用r2归档。

这是 TencentDB Agent Memory 官方 Memory Hub 的独立入口，支持 Windows/Linux。保留官方界面、L0/L1/L2/L3、Skills、Wiki、CodeGraph、资产绑定、权限、提示词、统计与原有登录方式；增加 DSH 项目选择和真实团队成员跟随。腾讯继续执行存储、检索、提取和版本管理，DSH 的对话模型上游与默认模型保持原配置。

本版取代此前范围不足的 1.1.0。旧版只归档聊天原文并搜索 L0，不能作为完整核心版本。历史包与证据继续留档。

## 本机使用

打开 **http://127.0.0.1:8436**。首页是官方 Memory Hub。选择“使用本机已配置账号”可复用本机账号；浏览器取得的是临时别名，真实业务密钥保留在后端。原有账号/IdP 登录仍可用。

顶部“DSH 项目接入”用于创建或选择项目、连接对话、查看实际团队成员和各管线状态。一个项目对应一个腾讯 Agent 及其已绑定资产。DSH 真实团队成员跟随 Lead，不为每名队友再建腾讯 Agent；普通一次性子代理不自动取得授权。新 DSH 对话也能用 `memory_project` 选择项目。断开保留历史，并撤销后续访问；Lead 断开会级联其自动接入成员。

现有“养猪研发”继续使用原“脚本训练”命名空间，历史不搬家。接入后完成的新轮次归档到官方 L0；安全的用户/模型/工具调用与结果进入官方 Skill 增量管线。推理、附件、系统提示、继承历史和压缩派生消息不作为新原文重传。官方调度器负责 L1/L2/L3 和 Skill 提取。

## Windows 与 Linux

Windows 双击 [Start Memory Desk.cmd](<D:/养猪/软件编写调试/memory-desk/Start Memory Desk.cmd>)，保持服务窗口运行。优先使用 PATH 中的 Node24，也支持本机 DSH 附带的 Node24。已有服务时打开现有页面。

Linux 安装 Node.js 24 后在解包目录执行：

```sh
sh start-linux.sh
# 浏览器打开 http://127.0.0.1:8436
```

通用启动命令：

```sh
node server.mjs --data-dir ./data --port 8436
```

Linux 可用 `MEMORY_DESK_DATA_DIR`、`MEMORY_DESK_PORT` 配置数据位置和端口；Windows 启动脚本也接受 `-Port`。服务仅监听回环地址。远程访问通过 SSH 隧道或受控 HTTPS 网关。请保留数据目录，尤其是未知投递状态与同步账本。

发行包包含应用、完整官方前端源码/构建、完整版连接器、许可证和测试，不携带 Node、Docker、腾讯服务镜像、本机数据库、profile 或密钥。**它是便携应用包，不是全离线安装器。** 首次部署需先运行官方 MemoryCore/MemoryHub/MemoryProxy；本机既有端口为 8420/8125/8424/8096。官方可选外部服务仍按其自身配置启用。

## DSH 配对

在目的机器的解包目录执行：

```sh
node prepare-connector.mjs
```

按命令输出，通过 DSH 插件管理器安装 **full-connector** 文件夹。它会生成该机器的绝对数据路径；不要照抄另一台机器的配对配置。组件包为 `@local/dsh-project-memory-full@2.0.2`，无安装脚本。旧采集组件 `dsh-project-memory-team-connect` 与更早 GPT 组件应保持关闭，防止重复采集。

`connector` 目录仅保留旧账本读取/迁移回归材料，不是本版安装目标。升级后的实际加载入口、在线状态和工具调用都需核对；包管理器报安装成功本身不能证明业务成功。

可用工具：

- `memory_project`：查看/选择/断开当前项目。
- `tencent_memory_search`：合并项目原文、原子记忆及显式借入来源，保留来源归属。
- `tencent_memory`：官方 L0/L1/L2/L3 查询与请求的维护；读借入来源使用 `source_asset_id`。
- `tencent_skill`：官方 Skills、固定版本、资源文件、更新/版本以及请求的提取。
- `tencent_knowledge`：已绑定 Wiki/CodeGraph 的目录、搜索、读取与探索。

后三个工具用 `describe` 按需读取参数。项目 Skills 同时进入 DSH 原生 Skill 目录，可由原生 `skill` 加载。资源路径属于远端；通过资源读取工具访问，不视为本机路径或自动执行脚本。

借入聊天记忆仅支持当前项目明确绑定、权限允许的同团队直接来源，最多两个，与官方 Proxy 范围一致。每次只读操作重新验证绑定和 ACL，不递归借入，不允许对借入源写入。当前指令和授权始终优先于历史内容。

## 自动项目 Wiki

已连接项目在应用运行期间约每分钟检查一次，把项目自身的 L2 场景和 L3 画像的**变化**整理成素材，交给腾讯官方 Wiki 生成页面，并在完成后按需绑定给该项目。

- 每个项目只建一个专属 Wiki，名称为随机生成；只使用项目自身的 L2/L3，不借用其他来源，也不导入 L0 原文或推理内容。
- 素材按内容摘要识别变化，同名受控文件只更新不新增；某来源被删除时会写入明确的移除标记，不会悄悄留下旧结论。
- 每次自动操作前重新核对 Wiki 属性和权限；只读、增量，不覆盖你在 Wiki 中手工修改的其它素材。若受控素材被外部修改，会停止并提示核对。
- 生成过程使用腾讯官方的异步处理与配置模型，只接受官方状态和版本回执，官方返回 `ready` 且页面已生成后才标记完成；结果不明时不盲目重发。
- 需要确保权限边界：官方服务对 Wiki 素材写入的校验以团队为单位。为避免多人团队中的越权修改，自动功能在团队里只有你一位成员时才创建和写入；多人团队会显示限制说明。
- 在“DSH 项目接入”窗口可查看本项目自动 Wiki 的状态（尚未开始、生成中、已就绪、需要核对等）。

## 模型、状态与恢复

对话继续使用原 DSH provider/model；提取继续使用腾讯已配置的提取模型。已有 `deepseek-official` 代理仍写入其原配置空间，不会随项目选择静默改路由；连接器根据显式代理归属避免重复采集。代理原项目与所选项目不符时，在模型调用前明确拒绝。原生模型可正常连接所选项目。

Memory 和 Skill 各有独立 SQLite WAL/FULL 发件箱，记录原始坐标、摘要、回执而不把标记 JSON 塞入记忆正文。发送前落盘；Memory 结果不明时只查证、不盲目重发；Skill 无官方幂等/缓冲查询契约，未知结果停止该路等待核对。没有 exactly-once 承诺。不能通过删除账本、重置游标或接入边界强行重试。

“原文已接受”“已排队提取”“发现项目产物”是不同事实。在线、HTTP200、Skill 归档或已有旧画像不证明本轮提取完成；连接状态保守报告排队/未知，官方页面查看实际产物。凭据形态脱敏是启发式措施，不是完整秘密检测器。

## 验证与来源

```sh
node --test backend.test.mjs server.test.mjs official-core.test.mjs official-panel-proxy.test.mjs connector/engine.test.mjs connector/connector.test.mjs full-connector/full-sync.test.mjs full-connector/full-runtime.test.mjs full-connector/full-connector.test.mjs official-panel/tests/dsh-integration.test.mjs
python verify-release.py
# 在干净解包目录运行启动/配对验收：
node verification/smoke-release.mjs
```

已实测官方原文→L1/L2/L3、Skill 自动提取与资源版本往返；真实 DSH Lead/成员均能原生加载之前报错的 Skill，成员归档回执也已匹配到新生成 Skill 的官方 task ID。官网 UI 已做构建、HTTP/认证和资源服务核验；没有浏览器控制工具，未宣称人工点击/视觉验收。Wiki/CodeGraph 读取适配与隔离有离线测试，本机未提供可用的绑定知识内容作完整搜索验收。功能与证据边界详见 [FEATURES.md](<D:/养猪/软件编写调试/memory-desk/FEATURES.md>)。

官方前端来源 commit `42d4cde50c5a83182fced8c584f9ddb32a620615`。原 216 个文件全部保留，仅添加项目连接/本机登录入口及必要配置；对应许可证随发行包保留。此前错误诊断与撤回记录见 [更正记录](<D:/养猪/软件编写调试/memory-desk/verification/corrections-20261113.md>)。
