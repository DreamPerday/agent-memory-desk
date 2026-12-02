# 新机器从零到可用：按顺序执行并逐项验收

这份清单给**新机器上的 AI** 读：每一步都有可执行的命令和**可核对的验收标准**。
不要跳过验收——本机踩过的坑大多来自「命令返回了 0 就以为成了」。

全程假设：Windows + Docker Desktop + Node.js 24，仓库克隆到任意 ASCII 路径。

## 阶段 0：确认前提

```powershell
node --version          # 期望 v24.x；低于 24 则 node:sqlite 不可用，服务起不来
docker version --format '{{.Server.Version}}'   # 有输出即引擎在跑
git -C <repo> log --oneline -1
```

**验收**：三条都有输出。Node 低于 24 直接停，不要往下走。

## 阶段 1：起腾讯三个服务

按 `remote-access/docs/docker-services.md`，或直接用脚本：

```powershell
Copy-Item docker-services.env.example docker-services.env
# 编辑 docker-services.env，填 5 个必填项
pwsh -File remote-access/docker-services-setup.ps1
```

**验收**（四项全过才算成）：

```powershell
docker ps --format '{{.Names}} | {{.Status}}'
#   tdai-memory-core / tdai-memory-hub / tdai-proxy 都是 Up (healthy)

8420,8096,8125,8424 | ForEach-Object { "$_ = " + (Test-NetConnection 127.0.0.1 -Port $_ -InformationLevel Quiet) }
#   四个都是 True

Invoke-RestMethod http://127.0.0.1:8420/health | Select-Object status,stores
#   status=ok；stores.vectorStore=True

docker logs tdai-proxy 2>&1 | Select-String 'sessionInit|injection'
#   必须看到 sessionInit=enabled 且 injection=skill,knowledge,tdai-memory
#   若显示 disabled，说明 proxy 的 config.yaml 缺了对应段，只是纯转发
```

**常见失败**：`Exit 127` + `error mounting ... to rootfs` → 挂载源变成了目录，见 docker-services.md「已知坑」第 1 条。

## 阶段 2：起 Memory Desk 应用

```powershell
cd <repo>
node server.mjs --data-dir data --port 8436
```

**验收**：

```powershell
(Invoke-WebRequest http://127.0.0.1:8436/ -UseBasicParsing).StatusCode   # 200
```

首次运行时 `data/` 是空的，`connector.json` / `bridge-token` / `mcp-token` 会**自动生成**。
**记下 bridge-token**（`data/bridge-token`），后续所有鉴权都用它。

面板登录后连接一个项目，然后：

```powershell
$t = (Get-Content data/bridge-token -Raw).Trim()
Invoke-RestMethod http://127.0.0.1:8436/bridge/catalog -Method Post `
  -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body '{}'
#   期望 ok=True，projects 至少 1 个，且不返回 CREDENTIAL_ERROR
```

**`CREDENTIAL_ERROR` 的含义**：上游 user-key 没配好。见阶段 3。

## 阶段 3：上游凭据（user-key）

腾讯记忆的读写在官方侧需要一个 `sk-` 开头的 user key。

```powershell
# 写入（服务会把它存到 data/user-key，并记进 connector.json）
Invoke-RestMethod http://127.0.0.1:8436/api/settings -Method Post -ContentType 'application/json' `
  -Body '{"userKey":"sk-..."}'
```

**验收**：再跑一次阶段 2 的 `/bridge/catalog`，`CREDENTIAL_ERROR` 消失。

**这一步无法自动化**：key 只存在于你的腾讯控制台，任何脚本都不应把它写进仓库。

## 阶段 4：embedding（语义检索，可选但推荐）

没有它，检索退回关键词匹配，功能仍可用。

```powershell
$runtime = 'D:\养猪\软件编写调试\tdbam-runtime'   # 路径随机器改
python -m venv "$runtime\embed-venv"
& "$runtime\embed-venv\Scripts\python.exe" -m pip install onnxruntime tokenizers `
    huggingface-hub fastapi uvicorn -i https://pypi.tuna.tsinghua.edu.cn/simple --timeout 60
& "$runtime\embed-venv\Scripts\python.exe" "<repo>\remote-access\embed-server\fetch_model.py"
```

然后在 `tdai-gateway.yaml` 里加 `embedding` 段（见 `remote-access/embed-server/README.md`），重启 core。

**验收**：

```powershell
Invoke-RestMethod http://127.0.0.1:8420/health | Select-Object -ExpandProperty stores
#   embeddingService=True
```

**注意**：`fetch_model.py` 已把 HF 缓存重定向到项目目录并禁用 hf-xet，否则本机会因
`%USERPROFILE%\.cache` 不可写而整包失败。

## 阶段 5：本机客户端接入

### Codex CLI / Desktop

两者共用 `~/.codex/config.toml`：

```toml
[mcp_servers.tencent-memory]
command = '<node.exe 绝对路径>'
args = ['<repo>\remote-access\start-ask.mjs']

# 可选：钉死某个项目；不写则读 data/mcp-project.txt
# [mcp_servers.tencent-memory.env]
# MEMORY_DESK_PROJECT = "agt-..."
```

**验收**：

```powershell
codex mcp list | Select-String tencent     # 能看到条目
```

然后在 Codex 里开新对话，让它调 `list_projects`：应返回真实项目名。

### DSH

把 `full-connector` 装进 DSH profile（见 `full-connector/README.md`）。
它会提供 `memory_project` 工具，并**按会话**绑定项目。

**验收**：新对话里 `memory_project status` 返回 `ok:true` 且 `binding` 非空。

### Multica

设置 → MCP 服务器，加一条 stdio：

```
命令 : <node.exe 绝对路径>
参数 : <repo>\remote-access\start-ask.mjs
```

**验收**：在 Multica 对话里让它调 `list_projects`，应返回项目列表而不是 `PROJECT_AMBIGUOUS`。

## 阶段 6：无人值守（可选）

```powershell
# 把 keep-alive 注册成登录时 + 每 3 分钟
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "<repo>\remote-access\keep-alive.ps1"'
$t1 = New-ScheduledTaskTrigger -AtLogOn
$t2 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 3)
Register-ScheduledTask -TaskName 'MemoryDeskKeepAlive' -Action $action -Trigger $t1,$t2 -Force
```

**验收**：

```powershell
Get-Content data\supervisor.log -Tail 2
#   出现 tick app=1 mcp=1 embed=1
```

三个都是 1 才说明它真的在管三个服务。

## 全链路终验

```powershell
$t = (Get-Content data/bridge-token -Raw).Trim()
$body = @{connectorId='dsh-local';sessions=@();statuses=@()} | ConvertTo-Json
(Invoke-RestMethod http://127.0.0.1:8436/bridge/poll -Method Post `
  -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body $body).ok
#   True
```

再打开面板 `http://127.0.0.1:8436`，应能看到已连接的 project、L3 正文与场景索引。

## 各阶段失败时先看哪里

| 症状 | 先看 |
|---|---|
| 容器 Exit 127 | `docs/docker-services.md`「已知坑」第 1 条（挂载源是目录） |
| 面板和 proxy 全 401 | `TDAI_GATEWAY_API_KEY` 非空 |
| skill 接口 404 | `tdai-gateway.yaml` 缺 `skill` 段 |
| `/bridge/catalog` 返回 CREDENTIAL_ERROR | 阶段 3 的 user-key |
| 检索只有关键词命中 | 阶段 4 的 embedding 没启用 |
| `PROJECT_AMBIGUOUS` | 客户端没选项目，见阶段 5 |
| 记忆不自动抽取 | proxy 日志里 `injection` 是否为 disabled |
| 知识库报「资源不存在或已被删除」 | `docs/knowledge-assets.md`（三层存储） |
