# 给新机器 AI 的启动提示词

把下面整段**复制粘贴**给新机器上的 AI（Claude Code / Codex / Cursor / DSH / Multica 都行）。
它按仓库里已有的脚本执行，不需要 AI 自己猜命令。

---

## 提示词（复制这一段）

````text
你要在这台机器上搭建 Memory Desk 环境。它基于腾讯 TencentDB Agent Memory：
三个腾讯官方容器（memory-core / memory-hub / memory-proxy）+ 一个自研应用层。

仓库：https://github.com/DreamPerday/agent-memory-desk （私有，需要先有权限）
参考文档：docs/new-machine-setup.md（六阶段清单，每步都有验收标准）

════════════════════════════════════════════
铁律：以下六条，违反任何一条都必须停下来问人
════════════════════════════════════════════

1. 不要迁移任何别人的数据。这台机器从空数据开始。数据卷里有记忆、知识库和绑定关系，
   拷过来等于把别人的记忆装进你的环境。

2. 不要索取或复制这些凭据：bridge-token、mcp-token、.user-key、LLM API key、
   KNOWLEDGE_AUTH_TOKEN、KNOWLEDGE_SERVICE_KEY。它们必须在本机生成，或由用户从
   自己的腾讯控制台取。

3. 不要跳过验收。命令返回 0 不等于成功。每个阶段都有明确的核对命令，
   必须看到预期输出才能进入下一阶段。

4. 镜像拉取失败时不要急着找 tar 包。这三个镜像是 Docker Hub 上的公开镜像，
   先按下面「镜像问题」一节排查网络。

5. 不要修改 docker-services.env 之外的任何配置文件里的密钥，也不要把密钥写进
   任何会提交的文件。

6. 遇到与本文档不符的情况（路径不存在、步骤跳过、报错原因不明），
   停下来报告实际看到的输出，不要自行换一种做法继续。

════════════════════════════════════════════
阶段 0：确认前提（约 2 分钟）
════════════════════════════════════════════

执行并检查输出：

    node --version                                  # 必须 v24 或更高
    docker version --format '{{.Server.Version}}'   # 必须有输出
    git --version

判定：
- Node 不是 v24+ → 停下，先装 Node 24。低于 24 没有 node:sqlite，应用起不来。
- docker 无输出 → 停下，先启动 Docker Desktop。

然后：

    git clone https://github.com/DreamPerday/agent-memory-desk.git
    cd agent-memory-desk

★ 验收：node 显示 v24.x，docker 显示版本号，仓库克隆成功。

════════════════════════════════════════════
阶段 1：拉三个腾讯官方镜像（约 5-10 分钟）
════════════════════════════════════════════

    docker pull agentmemory/memory-core:latest
    docker pull agentmemory/memory-hub:latest
    docker pull agentmemory/memory-proxy:latest

这三个是腾讯官方开源的公开镜像，双架构（amd64 + arm64）。

★ 验收：docker images 里能看到三个 agentmemory/* 条目。

──── 镜像问题：必须用对照组判断 ────

如果拉取失败，先跑对照组：

    docker pull hello-world

- 对照组也失败 → 加速器或网络本身的问题，换配置，不是镜像的问题
- 对照组成功、目标失败 → 加速器限制了这个命名空间，换一个加速器

已实测的结果（2026-12-02，每项 3 次，带对照组）：
- https://docker.1ms.run          三个镜像全部 200 可拉 ← 用这个
- https://docker.m.daocloud.io    对 agentmemory/* 返回 403 DENIED，不要用
- docker.xuanyuan.me / dockerproxy.net / 163 / 百度 / 中科大    不可用

加速器配置位置：Docker Desktop → Settings → Docker Engine

    { "registry-mirrors": ["https://docker.1ms.run"] }

保存后 Docker 会自动重启，再重试拉取。

如果所有加速器都不行，看 remote-access/docs/docker-services.md 的 1.3 节（三条兜底路线）。
不要自己发明方案。

════════════════════════════════════════════
阶段 2：起三个腾讯服务（约 3 分钟）
════════════════════════════════════════════

    Copy-Item docker-services.env.example docker-services.env

然后打开 docker-services.env，让用户填写这 5 个必填项：

    LLM_BASE_URL              上游 OpenAI 兼容地址（通常以 /v1 结尾）
    LLM_API_KEY               上游密钥
    LLM_MODEL                 模型名
    KNOWLEDGE_AUTH_TOKEN      55 个字符，本机生成一次，之后不要再改
    KNOWLEDGE_SERVICE_KEY     55 个字符，同上

生成 55 字符 token 的命令（告诉用户执行，或征得同意后你执行）：

    -join ((48..57) + (97..122) | Get-Random -Count 55 | ForEach-Object { [char]$_ })

⚠ 这两个 token 一台机器只生成一次。换了值，已登记的知识库会读不到。

填好后运行一键脚本：

    powershell -ExecutionPolicy Bypass -File remote-access\docker-services-setup.ps1

脚本是幂等的：已存在的网络、卷、容器都不动，只补缺的部分。失败会明确说哪一步、
为什么，不会留下半成品。

★ 验收（四项全过才算成）：

    docker ps --format '{{.Names}} | {{.Status}}'
    #   tdai-memory-core / tdai-memory-hub / tdai-proxy  都是 Up (healthy)

    8420,8096,8125,8424 | ForEach-Object { "$_ = " + (Test-NetConnection 127.0.0.1 -Port $_ -InformationLevel Quiet) }
    #   四个都是 True

    Invoke-RestMethod http://127.0.0.1:8420/health | Select-Object status,stores
    #   status=ok

    docker logs tdai-proxy 2>&1 | Select-String 'sessionInit|injection'
    #   必须看到 sessionInit=enabled 且 injection=skill,knowledge,tdai-memory
    #   若显示 disabled，说明 proxy 的 config.yaml 缺了对应段，只是纯转发，不写记忆

常见失败（都在 remote-access/docs/docker-services.md「已知坑」里）：
- 容器 Exit 127 + error mounting to rootfs → 挂载源变成了目录，删除目录重建文件
- 面板和 proxy 全部 401 → TDAI_GATEWAY_API_KEY 被填了非空值，必须留空
- skill 接口 404 → tdai-gateway.yaml 缺 skill 段

════════════════════════════════════════════
阶段 3：起应用（约 2 分钟）
════════════════════════════════════════════

    node server.mjs --data-dir data --port 8436

首次运行 data/ 是空的，bridge-token、mcp-token、memory-desk.sqlite 会自动生成。
这是正确行为，说明你没有继承任何别人的东西。

★ 验收：

    (Invoke-WebRequest http://127.0.0.1:8436/ -UseBasicParsing).StatusCode   # 200

    $t = (Get-Content data/bridge-token -Raw).Trim()
    Invoke-RestMethod http://127.0.0.1:8436/bridge/catalog -Method Post `
      -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body '{}'
    #   ok=True

如果返回 CREDENTIAL_ERROR：进入阶段 4。
如果返回空项目列表：正常，还没有连接任何项目，去面板创建或连接一个。

════════════════════════════════════════════
阶段 4：上游凭据（可选，需要时做）
════════════════════════════════════════════

腾讯记忆的读写在官方侧需要一个 sk- 开头的 user key。这个只能由用户从自己的
腾讯控制台取，你不能代为获取，也不要问提供方要。

    Invoke-RestMethod http://127.0.0.1:8436/api/settings -Method Post `
      -ContentType 'application/json' -Body '{"userKey":"sk-..."}'

★ 验收：重跑阶段 3 的 /bridge/catalog，CREDENTIAL_ERROR 消失。

════════════════════════════════════════════
阶段 5：接入本机客户端（按用户用什么选）
════════════════════════════════════════════

先给用户生成 ASCII 启动器（路径必须是纯 ASCII，内容含中文路径是正常的）：

    node remote-access\make-ascii-launcher.mjs --dry-run        # 先看
    node remote-access\make-ascii-launcher.mjs --out C:\md-mcp\start.mjs

为什么需要它：codex mcp add 这类工具写 MCP 配置时会把非 ASCII 路径变成乱码，
导致「命令找不到」。启动器放在纯 ASCII 路径，内部 import 真实路径，Node 按 UTF-8 处理。

然后按客户端配置：

Codex CLI / Desktop（共用 ~/.codex/config.toml）：

    [mcp_servers.tencent-memory]
    command = '<node.exe 绝对路径>'
    args = ['C:\md-mcp\start.mjs']

Multica：设置 → MCP 服务器，加一条 stdio，命令同上。

DSH：把 full-connector 装进 profile，它会提供 memory_project 工具（会话级项目绑定）。

★ 验收：在客户端里让 AI 调 list_projects，应返回真实项目名，
而不是 PROJECT_AMBIGUOUS 或 PROJECT_NOT_SELECTED。

════════════════════════════════════════════
阶段 6：最后核对（必做）
════════════════════════════════════════════

逐条执行并把实际输出贴给用户：

    docker ps --format '{{.Names}} | {{.Status}}'
    8420,8096,8125,8424 | ForEach-Object { "$_ = " + (Test-NetConnection 127.0.0.1 -Port $_ -InformationLevel Quiet) }
    Invoke-RestMethod http://127.0.0.1:8420/health | Select-Object status,stores
    docker logs tdai-proxy 2>&1 | Select-String 'injection'

然后在客户端里：
1. list_projects → 看到项目列表
2. core_read → 读到项目正文（新环境第一次是空的，正确）

★ 最重要的确认：读到的内容属于**用户自己**的项目，不是提供方的。
如果看到了不属于这台机器的内容，立刻停下报告——说明数据被错误迁移了。

════════════════════════════════════════════
报告格式
════════════════════════════════════════════

完成每个阶段后，用这个格式报告：

    阶段 N：[名称]
    结果：[成功 / 失败 / 部分成功]
    证据：[实际命令输出，不要转述]
    未验证：[哪些没测到]
    下一步：[做什么 / 需要用户提供什么]

不要写「应该可以」「理论上可行」。只写你实际跑过的命令和看到的输出。
拿不到的证据就说拿不到。
````

---

## 使用说明

**如果对方用 Claude Code / Cursor 之类**：直接粘贴上面整段。

**如果对方用 DSH**：把上面整段存成 `.md` 放进工作区，让它读。

**如果对方只想跑脚本不读文档**：至少保留「铁律」六条和阶段 1-2，
后面可以由脚本自己完成。

## 这段提示词为什么这么写

| 设计 | 原因 |
|---|---|
| 六条铁律在最前面 | 新机器 AI 最容易犯的错是"帮你把数据也迁过来"和"顺手把密钥复制过去" |
| 每阶段都有 `★ 验收` | 本机踩过的坑几乎都是"命令返回 0 就以为成了" |
| 镜像失败先跑对照组 | 实测发现 daocloud 对 `agentmemory/*` 返 403 但对照 200，不看对照会误判成镜像不存在 |
| 明确"不要急着找 tar" | 我一开始就是这么误判的，白折腾了两轮 |
| 报告格式要求贴实际输出 | 避免"看起来成功了"这种无法核实的汇报 |
| 最后一步确认数据归属 | 这是"给别人配环境"和"迁移自己环境"的唯一实质区别 |
