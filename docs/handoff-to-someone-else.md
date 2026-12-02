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

## 三、镜像怎么来：官方开源，直接 pull

三个 `agentmemory/memory-*` 是**腾讯官方开源的镜像**，发布在 Docker Hub。
不是私有交付物，也不需要谁给你传 tar。

依据是镜像自己的 README（`agentmemory/memory-hub` 里的 `/app/README.md`）：

> 镜像发布在 Docker Hub：`agentmemory/memory-hub`（推荐拉取 `latest`）

同一份 README 还记录了源码树结构、构建脚本和发布 tag 约定，是公开项目的常规形态。

### 3.1 三行命令

```powershell
docker pull agentmemory/memory-core:latest
docker pull agentmemory/memory-hub:latest
docker pull agentmemory/memory-proxy:latest

docker images | Select-String agentmemory     # 三个都在就可以继续
```

公开镜像**不需要 `docker login`**。

### 3.2 拉不动：基本是网络问题

```powershell
Test-NetConnection registry-1.docker.io -Port 443 -InformationLevel Quiet
```

`False` 就是 Docker Hub 在你的网络下不可达。配一个加速器即可
（**Docker Desktop → Settings → Docker Engine**，保存后 Docker 自动重启）：

```json
{
  "registry-mirrors": ["https://docker.1ms.run"]
}
```

#### 实测结论：镜像确实公开，能拉

本机反复探测（每仓库 3 次，带对照组）：

```
docker.1ms.run
  agentmemory/memory-proxy   200  2 platforms   3/3
  agentmemory/memory-core    200  2 platforms   3/3
  agentmemory/memory-hub     200  2 platforms   3/3
  library/hello-world        200 20 platforms   3/3   ← 对照
```

三个镜像都是公开的，双架构（amd64 + arm64），可以直接 `docker pull`。

（首次探测时 core/hub 报过超时，重复后全 200 —— 网络抖动，不是镜像问题。）

#### 加速器选择表

| 地址 | 对 `agentmemory/*` |
|---|---|
| `https://docker.1ms.run` | ✅ 实测可拉 |
| `https://docker.m.daocloud.io` | ❌ 403 DENIED，**有坑，别用** |
| `https://docker.xuanyuan.me` | ⚠️ 307 重定向，未验证 |
| `https://dockerproxy.net` | ⚠️ 404，不能拉 |
| `hub-mirror.c.163.com` / `mirror.baidubce.com` / `docker.mirrors.ustc.edu.cn` | ❌ 域名已不存在 |
| `dockerhub.icu` | ❌ 超时 |

**daocloud 的坑**：它对 `library/*` 返回 200，但对 `agentmemory/*` 返回 `403 DENIED`。
这个 403 会被误读成“镜像不存在”，实际是加速器的命名空间限制。

#### 自己验证一个加速器（必须带对照组）

```powershell
docker pull hello-world                  # 对照组：必然公开
docker pull agentmemory/memory-core:latest
```

- 对照成功、目标失败 → 加速器限制了这个命名空间，换一个
- 对照失败 → 加速器本身不可用，换一个
- 都成功 → 可以继续

只看目标的报错会误判，`403` 和 `not found` 在加速器后面含义完全不同。

### 3.3 三条兜底路线

网络彻底不通、加速器也不行时才用。按省力排序：

| 路线 | 能解决 | 代价 |
|---|---|---|
| 换网络 / 加速器 | 只是 Docker Hub 被墙 | 无 |
| 整镜像 `docker save` | 完全断网 | 三个 tar 约 2.4 GB |
| 从镜像取源码 build | 只有 core、proxy 可行 | 需要构建环境 |

#### 兜底 A：整镜像迁移

给出方：

```powershell
docker save agentmemory/memory-core:latest  -o memory-core.tar
docker save agentmemory/memory-hub:latest   -o memory-hub.tar
docker save agentmemory/memory-proxy:latest -o memory-proxy.tar
```

接收方：`docker load -i <每个文件>`，然后 `docker images | Select-String agentmemory` 确认。

**镜像导出不含数据**，load 完是三个空服务 —— 这正是新环境要的。
**版本要一起换**：三个镜像同批构建（本机 `Created` 为 2026-10-26），单换一个易因协议不匹配起不来。

#### 兜底 B：从镜像取源码自己 build

逐个 `docker run` 查过，三个镜像的构成不同：

| 镜像 | 自带内容 | 能否构建 |
|---|---|---|
| `memory-core` | `/app/src` 完整源码 + `Dockerfile` + lockfile | ✅ |
| `memory-proxy` | `/app/src` 完整源码 + lockfile，**无 Dockerfile** | ✅（自备见下） |
| `memory-hub` | 只有 `dist/`（编译产物） | ❌ 只能整镜像迁移 |

```powershell
docker cp agentmemory/memory-core:/app  .\src\memory-core
docker cp agentmemory/memory-proxy:/app .\src\memory-proxy
foreach ($d in '.\src\memory-core', '.\src\memory-proxy') {
  Remove-Item "$d\node_modules" -Recurse -Force -ErrorAction SilentlyContinue
}
Compress-Archive .\src\memory-core  memory-core-src.zip
Compress-Archive .\src\memory-proxy memory-proxy-src.zip
```

proxy 的 Dockerfile（镜像里没带）：

```dockerfile
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 8096
ENTRYPOINT ["/usr/bin/tini","--","node","--import","tsx/esm","src/index.ts"]
```

#### 兜底 C：从上游源码构建

官方 README 记载：源码树为 `memory-tencentdb/`（`MemoryPanel/`、`MemoryKnowledge/`、
`deploy/panel-knowledge-combined/`），本地构建：

```bash
cd deploy/panel-knowledge-combined
IMAGE_TAG=1.0.0-beta.1 ./build.sh
```

需要上游源码仓库访问权。**镜像内没有记录仓库 URL**，所以这条路只在你能拿到上游代码时成立。

---

### 3.4 你的改动范围（重要）

对方需要知道的边界：**这套环境里哪些是腾讯官方、哪些是定制。**

| 部分 | 来源 | 说明 |
|---|---|---|
| 三个 `agentmemory/*` 镜像 | **腾讯官方** | 直接用，不需要改 |
| `official-panel/` | 腾讯官方前端源码（fork） | 定制了 UI |
| `server.mjs` / `store.mjs` / `backend.mjs` | 自研 | Memory Desk 应用本体 |
| `mcp-server.mjs` | 自研 | 只读 MCP 端点 |
| `full-connector/` | 自研 | DSH 插件，会话级项目绑定 |
| `auto-wiki*.mjs` | 自研 | 自动 Wiki 生成 |

**定制集中在连接层，腾讯服务本身没改。** 所以对方拉官方镜像就能起服务，
定制部分从 GitHub 拿，两边不冲突。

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
