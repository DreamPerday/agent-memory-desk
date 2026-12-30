# Agent Memory Desk 鈥?reuse on another computer

Private copy of a locally deployed TencentDB Agent Memory (Memory Desk) with a read-only MCP bridge for ChatGPT/Codex, Claude Code and DSH CLI, plus optional EasyTier access from other computers.

Repository: https://github.com/DreamPerday/agent-memory-desk (private)

## What is here

| Path | Purpose |
|---|---|
| `server.mjs`, `backend.mjs`, `store.mjs`, `official-*.mjs` | Memory Desk app: official Memory Hub UI on `127.0.0.1:8436` |
| `official-panel/` | Official Tencent front-end source (fork of upstream commit `42d4cde`) |
| `mcp-server.mjs` | Read-only MCP server: stdio for local clients, `--http PORT` for remote |
| `full-connector/` | DSH plugin that syncs conversations and exposes project memory tools |
| `remote-access/` | Local client registration and EasyTier host/client scripts |
| `auto-wiki*.mjs` | Automatic project Wiki (L2/L3 snapshots -> official Wiki generation) |
| `verification/` | Evidence files, live checks, release records |

## First run on a new computer

1. Install Node.js 24, then pull the three Tencent services — they are official open-source images published on Docker Hub as `agentmemory/memory-core`, `agentmemory/memory-hub` and `agentmemory/memory-proxy`. Do not improvise the container parameters: follow [remote-access/docs/docker-services.md](remote-access/docs/docker-services.md), or run `pwsh -File remote-access/docker-services-setup.ps1` after filling `docker-services.env`. Only an empty data directory is versioned; credentials and databases stay local.
2. Start the app: `node server.mjs --data-dir ./data --port 8436`, open `http://127.0.0.1:8436`, log in and connect the project.
3. Register the read-only MCP server locally: `node remote-access/register-local.mjs`.
4. For other computers, follow `remote-access/docs/easytier.md` and `remote-access/docs/local-clients.md`.
5. Handing the environment to somebody else: give their machine's agent **`docs/ai-setup-prompt.md`** — one block to paste, six phases with acceptance checks. Then read `docs/handoff-to-someone-else.md`. Two paths are machine-specific and must be regenerated:
   `node remote-access/make-ascii-launcher.mjs --project-dir <theirs>` and
   `node remote-access/set-plugin-path.mjs --project-dir <theirs>`.

## Security boundaries

- Read-only MCP: 14 read tools (including list_projects, which returns each project name and an L3 excerpt), no writes, no tenant/agent/URL parameters; project identity comes from local bindings.
- HTTP MCP binds `127.0.0.1` only, requires a Bearer token from `data/mcp-token`, rejects foreign `Host` and any `Origin`.
- Never publish port 8436: its login shortcut swaps the browser alias for the real business credential.
- `data/`, tokens, databases and dependency caches are git-ignored.

## Verification status

- MCP: 101/101 simulated tests pass; live stdio and HTTP reads returned the L3 profile and 14 scene entries; tenant injection and write tools are rejected.
- Auto Wiki: verified on a synthetic project (11 pages, then incremental version 3 to 7 with a new page).
- Remote access: a public relay server was installed and runs as a systemd service; the host PC and a second PC both peer with it; the host's overlay port forwarding is live and `http://10.144.144.1:8770/health` returns 200. See [`remote-access/docs/easytier.md`](remote-access/docs/easytier.md) for the verified topology and the three commands that prove a client can call the tools.
- Not verified here: a tool call issued by the AI client on the second computer (that machine was not operated from this repo's host), tool invocation inside the ChatGPT desktop app, and Claude Code (not installed).

## 操作手册索引

| 文档 | 内容 |
|---|---|
| [remote-access/docs/local-clients.md](remote-access/docs/local-clients.md) | 本机客户端接入（Codex / Claude Code / DSH）、每对话选项目与 `create`、Windows ASCII 启动器、Multica 注意事项 |
| [remote-access/docs/easytier.md](remote-access/docs/easytier.md) | 异地接入实测拓扑：中继服务器、主机与客户端 TOML、三种客户端远程注册、自检三步 |
| [remote-access/docs/import-history.md](remote-access/docs/import-history.md) | 把本地历史导入新 agent：为什么写场景会失败、`core_write` 实测步骤与限制 |
| [remote-access/README.md](remote-access/README.md) | 异地接入总览；Windows 常驻与自愈（Docker 自启 + `MemoryDeskKeepAlive`） |
| [remote-access/docs/tokens.md](remote-access/docs/tokens.md) | 三种 Bearer 令牌（bridge-token / mcp-token / 官方 user key）的来源、位置、获取与轮换 |
| [remote-access/embed-server/README.md](remote-access/embed-server/README.md) | **本地 embedding 服务**：为什么需要、CPU 实测数据、安装与接入、向量回填的两个陷阱 |
| [docs/knowledge-assets.md](docs/knowledge-assets.md) | **知识库资产分配**：三层存储（hub / core 实体 / 元数据）、正确新建顺序、绑定的全量替换陷阱 |
| [docs/easytier.md](docs/easytier.md) | 早期中文组网方案（历史参考；实测版本以上表 easytier.md 为准） |
| [docs/ai-setup-prompt.md](docs/ai-setup-prompt.md) | **给新机器 AI 的提示词**：整段复制粘贴，六个阶段带验收，六条铁律防误操作 |
| [docs/handoff-to-someone-else.md](docs/handoff-to-someone-else.md) | **给别人配一套**：哪些能带、哪些必须由对方生成、镜像怎么来、三处路径怎么改 |
| [docs/new-machine-setup.md](docs/new-machine-setup.md) | **新机器从零到可用**：6 个阶段，每步都有命令与可核对的验收标准 |
| [remote-access/docs/docker-services.md](remote-access/docs/docker-services.md) | **腾讯三个容器的完整定义**：镜像、端口、卷、环境变量、重建步骤、已知坑 |
| [docs/session-binding-recovery.md](docs/session-binding-recovery.md) | **会话绑定卡住**：waiting / CAPACITY / UNKNOWN 的真实根因、重新锚定步骤、团队边界 |
| [docs/recovery-playbook.md](docs/recovery-playbook.md) | **配置丢失后的恢复手册**：令牌重建、user-key 提取、面板构建、git 代理、embedding 服务、验收清单 |
| [FEATURES.md](FEATURES.md) | 功能清单与当前启用状态 |
| [README-APP.md](README-APP.md) | 应用本身的运行与配置 |