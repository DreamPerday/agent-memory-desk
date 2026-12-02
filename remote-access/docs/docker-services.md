# 腾讯三个服务（tdai-*）的容器定义与重建步骤

这是新机器上**最容易卡住的一步**：Memory Desk 自己的代码在仓库里，但它依赖的三个腾讯容器不在。
没有这一页，新机器的 AI 只会看到 README 里一句「Install the official Tencent services」，然后无从下手。

本页把本机实际跑着的配置逐项记录下来，只把密钥留成占位符。

## 三个容器的真实参数

| 项目 | tdai-memory-core | tdai-memory-hub | tdai-proxy |
|---|---|---|---|
| 镜像 | `agentmemory/memory-core:latest` | `agentmemory/memory-hub:latest` | `agentmemory/memory-proxy:latest` |
| 端口（都只绑 127.0.0.1） | 8420 | 8125 + 8424 | 8096 |
| 网络别名 | `memory-core` | `memory-hub` | `proxy` |
| 数据卷 | `tdai-memory-core-data` → `/data/tdai-memory` | `tdai-panel-data` → `/data/knowledge` | `tdai-proxy-state` → `/data/proxy-state` |
| 额外文件挂载 | `tdbam-runtime/.memory-core-config/tdai-gateway.yaml` → `/data/config/tdai-gateway.yaml` | 无 | `tdbam-runtime/.proxy-config/config.yaml` → `/data/config.yaml` |
| 重启策略 | `unless-stopped` | `unless-stopped` | `unless-stopped` |

网络：`tdai-memory-stack`（bridge，172.18.0.0/16）。**容器之间用别名互相访问**，所以
core 的地址在 hub 眼里是 `http://memory-core:8420`，绝不能写成 `127.0.0.1`。

## 镜像从哪来

**三个镜像都是腾讯官方开源的，直接 `docker pull`。** 这是官方路径，不是变通。

依据在镜像内部 —— `agentmemory/memory-hub` 的 `/app/README.md` 原文写着：

> 镜像发布在 Docker Hub：`agentmemory/memory-hub`（推荐拉取 `latest`）

同一份 README 还给出了源码树布局（`memory-tencentdb/` 下的 `MemoryPanel/`、
`MemoryKnowledge/`、`deploy/panel-knowledge-combined/`）和官方发布 tag 约定
（`1.0.0-beta.N` 钉死版本、`beta` 浮动、`latest` 留给正式稳定版）。
这些是公开开源项目的常规做法。

### 1.1 拉取

```powershell
docker pull agentmemory/memory-core:latest
docker pull agentmemory/memory-hub:latest
docker pull agentmemory/memory-proxy:latest

docker images | Select-String agentmemory     # 三个都在，就可以跳到第 1 步
```

### 1.2 拉不动怎么办：先分辨是网络还是凭据

镜像既然是公开的，拉取失败几乎都是**网络**问题。

```powershell
Test-NetConnection registry-1.docker.io -Port 443 -InformationLevel Quiet
#   True  -> 网络通；失败就是别的原因，看下面的报错原文
#   False -> 网络层就不通，配镜像加速器
```

国内网络下 Docker Hub 不通是常见情况。在 **Docker Desktop → Settings → Docker Engine**
里加一个加速器：

```json
{
  "registry-mirrors": ["https://docker.1ms.run"]
}
```

保存后 Docker 自动重启，再重试 `docker pull`。

### 实测：这些镜像确实能拉到

本机反复探测过（每个仓库 3 次，带 `library/hello-world` 作为对照）：

```
通过 docker.1ms.run：
  agentmemory/memory-proxy   200  2 platforms   3/3 次
  agentmemory/memory-core    200  2 platforms   3/3 次
  agentmemory/memory-hub     200  2 platforms   3/3 次
  library/hello-world        200 20 platforms   3/3 次   ← 对照组
```

**三个镜像都是公开的，可以直接拉。** 每个都是双架构（amd64 + arm64）。

> 第一次探测时 `memory-core` 和 `memory-hub` 报超时。重复探测后三次全 200 ——
> 那是网络抖动，不是镜像的问题。这里记下来，免得别人遇到同样的抖动后误判。

### 加速器怎么选（含一个坑）

| 地址 | 对 `agentmemory/*` 的结果 |
|---|---|
| `https://docker.1ms.run` | ✅ 实测 200，可拉 |
| `https://docker.m.daocloud.io` | ❌ `403 DENIED`，**不要用** |
| `https://docker.xuanyuan.me` | ⚠️ 清单 307 重定向，未验证可拉 |
| `https://dockerproxy.net` | ⚠️ 清单 404，不能拉 |
| `hub-mirror.c.163.com` / `mirror.baidubce.com` / `docker.mirrors.ustc.edu.cn` | ❌ 域名已不存在 |
| `dockerhub.icu` | ❌ 超时 |

**daocloud 那个坑要特别注意**：它对 `library/*` 正常返回 200，但对 `agentmemory/*`
返回 `403 DENIED`。这个 403 看起来像“镜像不存在或没权限”，实际是加速器自身的命名空间
限制，会让人白跑一趟去查镜像是否公开。

### 怎么自己验证一个加速器

**必须带对照组**，否则判断不了失败原因：

```powershell
# 1. 对照组：必然公开的小镜像。这一步不通 = 加速器本身不可用
docker pull hello-world

# 2. 目标镜像
docker pull agentmemory/memory-core:latest

# 3. 判定
#    1 成功、2 失败 -> 加速器限制了这个命名空间，换加速器
#    1 失败         -> 加速器不可用，换加速器
#    两个都成功      -> 可以继续
```

只看第 2 步的失败信息会误判：`403` 和 `not found` 在加速器后面含义完全不同。

**私有镜像才需要 `docker login`**；这三个是公开的，不需要账号。

> 一键脚本 `docker-services-setup.ps1` 启动时会先检查能否连上 Docker Hub，不通就直接把
> 上面的加速器配置和排查顺序打印出来，不会等到 `docker run` 才失败。

### 1.3 三条兜底路线（网络彻底不通时才用）

按省力程度排序，都不如直接 pull：

| 路线 | 适用 | 代价 |
|---|---|---|
| 镜像加速器 / 换网络 | 只是 Docker Hub 被墙 | 无 |
| 从已装好的机器 `docker save` | 完全断网 | 三个 tar 共约 2.4 GB |
| 从镜像里取源码自己 build | 只有 core/proxy 可行 | 需要构建环境 |

#### 兜底 A：整镜像迁移

给出方：

```powershell
docker save agentmemory/memory-core:latest  -o memory-core.tar
docker save agentmemory/memory-hub:latest   -o memory-hub.tar
docker save agentmemory/memory-proxy:latest -o memory-proxy.tar
```

接收方：

```powershell
docker load -i memory-core.tar
docker load -i memory-hub.tar
docker load -i memory-proxy.tar
```

**镜像导出不含数据**：load 完是三个空服务，这正是新环境需要的。

**版本要对齐**：三个镜像来自同一批次（本机 `Created` 为 2026-10-26）。
只换其中一个容易因协议不匹配起不来，要换就三个一起换。

#### 兜底 B：从镜像取源码自己构建

只有 core 和 proxy 可行，hub 不行 —— 逐个 `docker run` 检查过：

| 镜像 | 自带内容 | 能否自行构建 |
|---|---|---|
| `memory-core` | `/app/src` 完整源码、`Dockerfile`、`package-lock.json` | ✅ |
| `memory-proxy` | `/app/src` 完整源码、`package-lock.json`，**无 Dockerfile** | ✅（需自备，见下） |
| `memory-hub` | 只有 `/app/knowledge/dist`、`/app/panel/dist`（编译产物） | ❌ |

在一台已装好的机器上：

```powershell
docker cp agentmemory/memory-core:/app  .\src\memory-core
docker cp agentmemory/memory-proxy:/app .\src\memory-proxy
foreach ($d in '.\src\memory-core', '.\src\memory-proxy') {
  Remove-Item "$d\node_modules" -Recurse -Force -ErrorAction SilentlyContinue
}
Compress-Archive .\src\memory-core  memory-core-src.zip
Compress-Archive .\src\memory-proxy memory-proxy-src.zip
```

接收方：

```powershell
Expand-Archive memory-core-src.zip -DestinationPath .\memory-core
cd .\memory-core
docker build -t agentmemory/memory-core:latest .
```

proxy 的镜像里没带 Dockerfile，用这一份：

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

官方 README 记载源码树为 `memory-tencentdb/`（含 `MemoryPanel/`、`MemoryKnowledge/`、
`deploy/panel-knowledge-combined/`），本地构建入口是：

```bash
cd deploy/panel-knowledge-combined
IMAGE_TAG=1.0.0-beta.1 ./build.sh
```

这条路需要拿到上游源码仓库。**镜像内没有记录仓库 URL**，所以这一条只在你有上游访问权时成立 ——
不确定就先走 1.1 的 `docker pull`。

## 第 1 步：准备两个配置文件

这两个文件是**挂载源**，必须在容器启动前存在，而且必须是**文件**不是目录 ——
本机曾经因为它们在磁盘上变成空目录，导致容器以 `Exit 127` 起不来
（`runc` 不允许把目录挂到容器的文件路径上）。

```powershell
$runtime = 'D:\养猪\软件编写调试\tdbam-runtime'
New-Item -ItemType Directory -Force -Path "$runtime\.memory-core-config" | Out-Null
New-Item -ItemType Directory -Force -Path "$runtime\.proxy-config" | Out-Null

# core：最小配置即可，详细说明见 templates/tdai-gateway.minimal.yaml
Copy-Item remote-access\templates\tdai-gateway.minimal.yaml "$runtime\.memory-core-config\tdai-gateway.yaml"

# proxy：从模板按占位符填真实值
Copy-Item remote-access\templates\proxy-config.template.yaml "$runtime\.proxy-config\config.yaml"
```

`proxy` 的模板里有两个占位符必须换成真实值，来源是 hub 容器的环境变量：

- `${LLM_BASE_URL}` — 对应 hub 的 `LLM_BASE_URL`
- `${LLM_API_KEY}`  — 对应 hub 的 `LLM_API_KEY`

## 第 2 步：建网络

```powershell
docker network create tdai-memory-stack --subnet 172.18.0.0/16
```

（子网可选；不指定时 Docker 自己分配，容器间仍能用别名解析。本机用的是 172.18.0.0/16。）

## 第 3 步：起 core

```powershell
docker run -d --name tdai-memory-core `
  --network tdai-memory-stack --network-alias memory-core `
  --restart unless-stopped `
  -p 127.0.0.1:8420:8420 `
  -e TDAI_GATEWAY_PORT=8420 `
  -e TDAI_GATEWAY_HOST=0.0.0.0 `
  -e TDAI_GATEWAY_API_KEY= `
  -e TDAI_DATA_DIR=/data/tdai-memory `
  -e STORE_MODE=sqlite `
  -e TDAI_GATEWAY_CONFIG=/data/config/tdai-gateway.yaml `
  -e NODE_OPTIONS=--max-old-space-size=1536 `
  -v tdai-memory-core-data:/data/tdai-memory `
  -v "${runtime}\.memory-core-config\tdai-gateway.yaml:/data/config/tdai-gateway.yaml:ro" `
  agentmemory/memory-core:latest
```

`TDAI_GATEWAY_API_KEY` **必须留空**。填了非空值后，面板和 proxy 都没有对应 Bearer，会一律 401。

## 第 4 步：起 hub

```powershell
docker run -d --name tdai-memory-hub `
  --network tdai-memory-stack --network-alias memory-hub `
  --restart unless-stopped `
  -p 127.0.0.1:8125:8125 -p 127.0.0.1:8424:8424 `
  -e PANEL_PORT=8125 `
  -e KNOWLEDGE_PORT=8424 `
  -e REMOTE_INSTANCE_ID=default `
  -e REMOTE_INSTANCE_NAME=default `
  -e REMOTE_INSTANCE_URL=http://memory-core:8420 `
  -e REMOTE_INSTANCE_PROXY_URL=http://127.0.0.1:8096 `
  -e KNOWLEDGE_PUBLIC_BASE_URL=http://host.docker.internal:8424/v3 `
  -e KNOWLEDGE_DATA_DIR=/data/knowledge `
  -e KNOWLEDGE_DB_PATH=/data/knowledge/knowledge.db `
  -e KNOWLEDGE_AUTH_TOKEN=<55 字符，自行生成> `
  -e KNOWLEDGE_SERVICE_KEY=<55 字符，自行生成> `
  -e KNOWLEDGE_LLM_BINDING_SYNC=0 `
  -e LLM_MODE=custom -e LLM_PROVIDER=custom -e LLM_PROTOCOL=openai `
  -e LLM_BASE_URL=<上游 OpenAI 兼容地址> `
  -e LLM_API_KEY=<上游密钥> `
  -e LLM_MODEL=<模型名> `
  -e LLM_MAX_TOKENS=<数值> -e LLM_TIMEOUT_MS=1200000 `
  -v tdai-panel-data:/data/knowledge `
  agentmemory/memory-hub:latest
```

两个 `<55 字符>` 用下面命令生成（**一台机器生成一次即可，不要每次启动都换**，
换了之后已登记的知识库会读不到）：

```powershell
-join ((48..57) + (97..122) | Get-Random -Count 55 | ForEach-Object { [char]$_ })
```

## 第 5 步：起 proxy

```powershell
docker run -d --name tdai-proxy `
  --network tdai-memory-stack --network-alias proxy `
  --restart unless-stopped `
  -p 127.0.0.1:8096:8096 `
  -e PROXY_DATA_DIR=/data/proxy-state `
  -e PROXY_DB_PATH=/data/tdai-memory-proxy/proxy.db `
  -e NODE_OPTIONS=--max-old-space-size=1536 `
  -v tdai-proxy-state:/data/proxy-state `
  -v "${runtime}\.proxy-config\config.yaml:/data/config.yaml:ro" `
  agentmemory/memory-proxy:latest
```

## 第 6 步：验收

```powershell
# 三个都应该是 Up (healthy)
docker ps --format '{{.Names}} | {{.Status}}'

# 四个端口都通
8420, 8096, 8125, 8424 | ForEach-Object {
  "$_ = " + (Test-NetConnection 127.0.0.1 -Port $_ -InformationLevel Quiet)
}

# core 自报能力
Invoke-RestMethod http://127.0.0.1:8420/health | ConvertTo-Json -Depth 4
# 期望：status=ok，stores.vectorStore=true，services 里出现 timerScanner / pipelineWorker

# skill 模块已启用（关键：缺 skill 段时这里会 404）
(Invoke-RestMethod 'http://127.0.0.1:8420/v3/skill/list' -Method Post `
  -Headers @{'x-tdai-user-key'='<sk- key>'; 'x-tdai-service-id'='default'} `
  -ContentType 'application/json' -Body '{"team_id":"<team>","limit":3}').code
# 期望 0；若是 404 "Skill module not enabled"，说明 tdai-gateway.yaml 少了 skill 段
```

proxy 启动日志里必须能看到这三行，否则它只是「纯转发」，不做记忆注入：

```
sessionInit : enabled
injection   : skill,knowledge,tdai-memory
tdai        : http://memory-core:8420
```

## 迁移还是重建

| | 迁移（`docker save` + 卷拷贝） | 重建（按本页从零起） |
|---|---|---|
| 保留历史记忆 | ✅ | ❌ 从空开始 |
| 保留知识库 | ✅ | ❌ |
| 需要密钥 | 只需 hub 的 env 一致 | 需重新生成两个 55 字符 token |
| 风险 | 镜像/卷版本必须一致 | 容易漏 env |

**只想让新机器能读记忆** → 不必迁移数据，用 `remote-access/docs/easytier.md` 让新机器
通过只读 MCP 连到主机，本机继续持有全部数据。

**要让新机器独立跑一套** → 迁移镜像和数据卷，否则它读到的是一套空记忆。

## 已知坑（都在本机踩过）

1. **挂载源变成空目录** → 容器 `Exit 127`，报 `error mounting ... to rootfs`
2. **`TDAI_GATEWAY_API_KEY` 填了非空值** → 面板和 proxy 全部 401
3. **proxy 配置少了 `skill` / `llm` 段** → skill 模块 404，L1/L3 抽取静默停止
4. **容器内写 `127.0.0.1`** → 指向容器自己，必须用 `memory-core` 别名或 `host.docker.internal`
5. **`status: active`** → 资产接口的枚举里没有这个值，是 `approved`（见 `docs/knowledge-assets.md`）
