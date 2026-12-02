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

镜像标签是 `agentmemory/*`。**先试镜像源，拉不到再迁移** —— 这是首选路径，
因为三个镜像里有两个自带完整源码，根本不需要别人传 tar。

### 1.1 先试直接拉取

```powershell
docker pull agentmemory/memory-core:latest
docker pull agentmemory/memory-hub:latest
docker pull agentmemory/memory-proxy:latest
docker images | Select-String agentmemory     # 三个都在就跳过本节剩余部分
```

能否拉到取决于两件事，都要先确认：

```powershell
# 网络：Docker Hub 是否可达（本机实测为 False，所以本机拉不了，不代表你那里不行）
Test-NetConnection registry-1.docker.io -Port 443 -InformationLevel Quiet

# 凭据：如果镜像是私有的，先登录
docker login
```

### 1.2 拉不到：从镜像里取源码自己构建

**这是本节最重要的事实，实测得出：**

| 镜像 | 自带内容 | 能否自行构建 |
|---|---|---|
| `memory-core` | `/app/src` 完整源码、`Dockerfile`、`package-lock.json`<br>包名 `@tencentdb-agent-memory/memory-tencentdb-v2@1.0.2-beta.1` | ✅ 可以 |
| `memory-proxy` | `/app/src` 完整源码、`package-lock.json`<br>包名 `context-proxy@0.1.0` | ✅ 可以（需自备 Dockerfile，见下） |
| `memory-hub` | 只有 `/app/knowledge/dist` 与 `/app/panel/dist`（**已编译产物，无源码**）<br>包名 `@tencentdb-agent-memory/knowledge-service@0.1.0`、`team-memory-control@0.1.0` | ❌ 只能整镜像迁移 |

所以最省事的组合是：

- **core 和 proxy**：让对方从一台已装好的机器导出源码，自己 `docker build`
- **hub**：只能 `docker save` / `docker load`（它没有源码）

导源码（在一台已装好的机器上）：

```powershell
# core：镜像里就带 Dockerfile，直接可用
docker cp agentmemory/memory-core:/app  .\src\memory-core

# proxy：带源码但没有 Dockerfile，对方要自己写一个（模板见 1.3）
docker cp agentmemory/memory-proxy:/app .\src\memory-proxy
```

打包时**排除 node_modules**（它在镜像里是装好的，但几十万文件，压出来反而更大）：

```powershell
# 用 tar 更省事，能直接排除
docker cp agentmemory/memory-core:/app .\src\memory-core
Remove-Item .\src\memory-core\node_modules -Recurse -Force
Compress-Archive .\src\memory-core  memory-core-src.zip
```

### 1.3 proxy 的 Dockerfile（镜像里没有，这是可用的模板）

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production
EXPOSE 8096
ENTRYPOINT ["/usr/bin/tini","--","node","--import","tsx/esm","src/index.ts"]
```

`tini` 需要额外安装（`apt-get install -y tini`）；不装就去掉 ENTRYPOINT 里的
`/usr/bin/tini --`，直接用 `node`。

### 1.4 拉不到也导不出：整镜像迁移

三个镜像合计约 2.4 GB（core 1.34 + hub 2.03 + proxy 1.04），GitHub 放不下，
走网盘或直传。见第 0 步。

**版本要对齐**：三个镜像来自同一批次（本机 `Created` 为 2026-10-26）。
只换其中一个容易因协议不匹配起不来，迁移时三个一起换。

## 第 0 步（可选）：从已有机器导入镜像

在一台**已经跑着**的机器上：

```powershell
docker save agentmemory/memory-core:latest  -o memory-core.tar
docker save agentmemory/memory-hub:latest   -o memory-hub.tar
docker save agentmemory/memory-proxy:latest -o memory-proxy.tar
```

拷到新机器后：

```powershell
docker load -i memory-core.tar
docker load -i memory-hub.tar
docker load -i memory-proxy.tar
```

数据也一样迁移（会丢历史就别做，见文末「迁移还是重建」）。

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
