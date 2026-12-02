# 给别人配一套：哪些是他的，哪些不必带

这份文档解决一个具体问题：**你想把自己的 Memory Desk 环境交给别人用，但不想把自己的记忆、密钥、路径带过去。**

结论先说：**代码和文档可以完全复用；数据、凭据、绝对路径必须由对方自己生成。**

## 一、四个层，分别怎么处理

| 层 | 内容 | 处理方式 |
|---|---|---|
| **代码** | `server.mjs`、`store.mjs`、`backend.mjs`、`mcp-server.mjs`、`full-connector/`、`official-panel/` | **直接复用**，`git clone` 即可 |
| **腾讯服务** | 三个 `tdai-*` 容器 | **对方重建**，用 `remote-access/docker-services-setup.ps1` |
| **数据** | 记忆、知识库、向量、绑定关系 | **不带**。对方从空开始，否则等于把你的记忆给别人 |
| **凭据** | bridge-token、mcp-token、user-key、LLM key、KNOWLEDGE_* | **不带**。全部由对方生成或从自己的腾讯控制台取 |

## 二、对方需要准备什么

按顺序，每项都要有：

1. **Docker Desktop** —— 三个腾讯服务的运行环境
2. **Node.js 24+** —— 低于 24 时 `node:sqlite` 不可用，应用起不来
3. **Python 3.10+** —— 只有想开语义检索（embedding）时才需要
4. **腾讯 Agent Memory 的账号与 team** —— 记忆存在对方自己的腾讯账号下
5. **上游 LLM 的 base URL / key / 模型名** —— 给 hub 做 L1/L3 抽取
6. **三个 `agentmemory/*` 镜像** —— 见下文「镜像怎么来」

第 6 项是最容易卡住的，因为仓库里没有能重建它们的 Dockerfile。

## 三、镜像怎么来（必须二选一）

**方案 A：有私有 registry**

```powershell
docker pull <registry>/agentmemory/memory-core:latest
docker tag  <registry>/agentmemory/memory-core:latest agentmemory/memory-core:latest
# hub、proxy 同理
```

**方案 B：从一台已装好的机器导出**（推荐，最可靠）

给镜像那台机器：

```powershell
docker save agentmemory/memory-core:latest  -o memory-core.tar
docker save agentmemory/memory-hub:latest   -o memory-hub.tar
docker save agentmemory/memory-proxy:latest -o memory-proxy.tar
```

对方机器：

```powershell
docker load -i memory-core.tar
docker load -i memory-hub.tar
docker load -i memory-proxy.tar
docker images | Select-String agentmemory   # 三个都要在
```

注意：**镜像导出不包含数据**。对方 load 完是三个空服务，这正是我们要的效果。

## 四、对方要执行的步骤

完整清单在 [docs/new-machine-setup.md](new-machine-setup.md)，这里只给最短路径：

```powershell
# 1. 拿代码
git clone https://github.com/DreamPerday/agent-memory-desk.git
cd agent-memory-desk

# 2. 填服务配置（5 个必填项，各自的密钥）
Copy-Item docker-services.env.example docker-services.env
notepad docker-services.env

# 3. 一键起三个腾讯服务
powershell -ExecutionPolicy Bypass -File remote-access\docker-services-setup.ps1

# 4. 起应用（首次会自动生成两个令牌）
node server.mjs --data-dir data --port 8436

# 5. 打开面板，用自己的腾讯账号登录并连接一个项目
Start-Process http://127.0.0.1:8436
```

**第 4 步的 `data/` 是空的**，所以 `bridge-token`、`mcp-token`、`memory-desk.sqlite` 全部自动新建。对方第一次运行就得到一套干净环境。

## 五、必须由对方改的三处路径

仓库里有两类文件写死了「我这台机器的路径」，别人用必须先改。两个脚本都支持 `--dry-run` 先看再改。

### 1. ASCII 启动器（stdio 客户端用）

```powershell
# 先看会生成什么
node remote-access\make-ascii-launcher.mjs --project-dir "<他的项目父目录>" --dry-run

# 确认后生成
node remote-access\make-ascii-launcher.mjs --project-dir "<他的项目父目录>" --out C:\md-mcp\start.mjs
```

> **为什么需要它**：`codex mcp add` 这类工具写 MCP 配置时会把非 ASCII 路径变成乱码，
> 导致「命令找不到」。启动器放在纯 ASCII 路径（如 `C:\md-mcp\`），内部再 import 真实路径，
> Node 自己按 UTF-8 处理，问题消失。
>
> **注意**：输出**路径**必须是 ASCII；输出**内容**含中文路径是正常且必要的。

### 2. DSH 插件描述文件

`full-connector/cordis.patch.yml` 和 `connector/cordis.patch.yml` 里的 `settingsFile` 是绝对路径。

```powershell
node remote-access\set-plugin-path.mjs --project-dir "<他的项目父目录>" --dry-run
node remote-access\set-plugin-path.mjs --project-dir "<他的项目父目录>"
```

### 3. keep-alive 脚本

`remote-access/keep-alive.ps1` 里有一个 Node 路径常量指向 DSH 的运行时。对方没装 DSH 时，
换成自己的 `node.exe` 路径；不打算常驻就整段不用。

## 六、对方的客户端怎么接

三条路，按对方用什么客户端选：

| 客户端 | 配置 |
|---|---|
| **Codex CLI / Desktop** | `%USERPROFILE%\.codex\config.toml` 加 `[mcp_servers.tencent-memory]`，command 指向 `<node.exe>`，args 指向生成的启动器 |
| **Multica** | 设置 → MCP 服务器，加一条 stdio，命令同上 |
| **DSH** | 把 `full-connector` 装进 profile，提供 `memory_project` 工具 |

三者都支持**按会话选项目**：未指定时 `list_projects` 能看到全部，`use_project` 切换，
不想要记忆就 opt-out。

## 七、验收：怎么确认对方那套是真的能用

在对方机器上逐条跑，**不要跳过**：

```powershell
# 服务四端口
8420,8096,8125,8424 | ForEach-Object { "$_ = " + (Test-NetConnection 127.0.0.1 -Port $_ -InformationLevel Quiet) }

# core 能力
Invoke-RestMethod http://127.0.0.1:8420/health | Select-Object status,stores

# proxy 真的在注入（不是纯转发）
docker logs tdai-proxy 2>&1 | Select-String 'sessionInit|injection'

# 应用鉴权 + 项目
$t = (Get-Content data/bridge-token -Raw).Trim()
Invoke-RestMethod http://127.0.0.1:8436/bridge/catalog -Method Post `
  -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body '{}'
```

全部通过后，再在客户端里让它 `list_projects` 并 `core_read`，应该看到**对方自己项目的**内容
（而不是你的）—— 这是最后一道确认：数据确实没有跟着代码跑过去。

## 八、一张对照表：什么能带，什么不能

| 项目 | 能带吗 | 说明 |
|---|---|---|
| `server.mjs` 等代码 | ✅ | `git clone` |
| `Dockerfile`（应用自己的） | ✅ | 用于容器化 app，非腾讯服务 |
| `remote-access/` 脚本与文档 | ✅ | 含一键脚本 |
| `embed-server/` 源码 | ✅ | 模型由对方自己下载 |
| `docs/` | ✅ | 全部可读 |
| `verification/` | ⚠️ | 是本机运行证据，含 team/agent id，仅供参考 |
| `data/` 整个目录 | ❌ | 含令牌、绑定、会话记录 |
| `.user-key` | ❌ | 对方从自己腾讯控制台取 |
| `docker-services.env` | ❌ | 已在 `.gitignore` 中 |
| `tdbam-runtime/` | ❌ | 本机运行目录（venv、模型、配置） |
| 任何 `*-token` 文件 | ❌ | 首次运行自动生成 |

## 九、给对方的一句话版本

> 克隆仓库，填 `docker-services.env` 里 5 个必填项，跑 `docker-services-setup.ps1`，
> 然后 `node server.mjs --data-dir data --port 8436`，打开 `http://127.0.0.1:8436`
> 用你自己的腾讯账号登录连接项目。记忆从空开始，跟提供者无关。
