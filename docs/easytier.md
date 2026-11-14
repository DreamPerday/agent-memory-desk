# 异地接入 EasyTier 组网 + 只读 MCP

本文件说明如何让**异地电脑**通过 EasyTier 组网访问本机 memory-desk 的**只读 MCP 服务**。
涉及目录：`remote-access/`（脚本）与本文件（文档）。

> 状态声明：本文的**参数名与语义**已对照 EasyTier 官方文档核实；**端到端链路尚未在真实异地环境验证**，
> 未验证点集中列在最后一节，请先读那一节再动手。`mcp-server.mjs` 当前**尚未出现在仓库中**，
> 本文对其 CLI 的假设同样列在未验证点里。
>
> **契约未定项（务必先确认）**：本仓库里存在两套不一致的约定 —— 本文件与 `remote-access/*easytier*` 脚本
> 按「端口 <MCP端口>、`/mcp`、令牌需事先存在、环境变量 `EASYTIER_*`」编写；而
> `remote-access/README.md`、`register-local.mjs`、`host-start.ps1`、`client-*.ps1`
> 按「端口 8770、`/mcp` + `/health`、令牌由服务首次运行自动创建且为 64 位 hex、环境变量 `ET_*`」编写。
> 二者**尚未合并**。正式使用前请先确定唯一契约，并据此统一本文件与脚本；下文端口一律写作
> `<MCP端口>` 时表示「以最终契约为准」。脚本已同时接受 `EASYTIER_*` 与 `ET_*` 两套变量名以缓解这一点。

---

## 1. 拓扑

```
                       公网 / 各自 NAT（可能有 NAT4-NAT4）
  ┌──────────────┐                                   ┌───────────────────────────┐
  │  异地电脑     │                                   │  本机（Host）              │
  │  (Client)    │                                   │                           │
  │              │    EasyTier 虚拟网（加密，私有）     │                           │
  │ easytier-core│◄─────────────────────────────────►│ easytier-core             │
  │ 虚拟IP        │      共享节点/静态对端提供发现        │ 虚拟IP 10.144.144.1        │
  │ 10.144.144.2 │                                   │  TUN 设备                  │
  │  TUN 设备     │                                   │      │                    │
  └──────┬───────┘                                   └──────┼────────────────────┘
         │                                                   │ 本机回环访问
         │  HTTP + Bearer                                    ▼
         └────────────► http://10.144.144.1:<MCP端口>/mcp ──►  mcp-server.mjs
                                                           127.0.0.1:<MCP端口>（只读）
                                                           令牌：data/mcp-token

  Memory Desk 面板 127.0.0.1:8436  ← 永远不进入组网，不暴露到虚拟网
  官方面板 127.0.0.1:8125         ← 同上
```

角色说明：

- **Host**：运行 memory-desk 与 `mcp-server.mjs` 的电脑（当前为本机）。
- **Client**：异地电脑，只通过组网访问 MCP，不接触面板。
- EasyTier **不区分客户端/服务端**，两端都跑 `easytier-core`，靠相同的网络名 + 网络密码加入同一虚拟网。
- 两端之间如果没有公网 IP，需要一个**共享节点（shared node）或至少一个静态可达对端**提供发现与中转。

### 为什么用 TUN 设备，而不是 `--port-forward`

EasyTier 的 `--port-forward` 语义是：**在宿主机上监听一个地址，把流量转发进虚拟网**。
也就是说它的 `bind_addr` 是**宿主机**地址，`dst_addr` 是**虚拟网**地址 —— 这是
「本机 → 虚拟网」方向，**不是**我们需要的「虚拟网 → 本机回环」方向。
把它用在 Host 上只会让 Host 去访问别人，无法让别人访问 Host 的 `127.0.0.1:<MCP端口>`。

因此本方案用 `--ipv4 <地址>` 创建 TUN 设备，让 Host 在虚拟网上获得一个**虚拟 IPv4**；
`mcp-server.mjs` 仍只绑回环，但内核会把发往该虚拟 IP 上对应端口的流量交给回环上的服务
（这正是「端口映射到组网 IP」的实际含义）。

---

## 2. 端口

| 端口 | 绑定位置 | 用途 | 是否进入组网 |
| --- | --- | --- | --- |
| `<MCP端口>/tcp` | `127.0.0.1`（Host） | memory-desk 只读 MCP（`/mcp`，Bearer） | 是，经虚拟网 IP 访问 |
| `8436/tcp` | `127.0.0.1`（Host） | Memory Desk 面板 / API | **否**，永不暴露 |
| `8125/tcp` | `127.0.0.1`（Host） | 腾讯官方面板 | **否**，永不暴露 |
| `15888/tcp` | `127.0.0.1`（Host） | EasyTier 管理 RPC（`--rpc-portal`） | **否**，显式钉死回环 |
| `11010/tcp+udp` | EasyTier 监听器 | EasyTier 自身对端通信 | 不属于应用面 |
| 同上 `11011` | EasyTier 监听器 | wg / ws 辅助监听 | 不属于应用面 |

约定：

- **MCP 端口以最终契约为准**：本文件与 `remote-access/*easytier*` 脚本示例用 8437；
  另一套（`remote-access/README.md` 等）用 8770。两者都避开 8436 面板。
  脚本允许用 `-McpPort` / `--mcp-port` 覆盖，因此改端口不需要改代码。
- `--rpc-portal` **必须显式写成 `127.0.0.1:15888`**。EasyTier 默认值是 `0`（先试 15888），
  而写成 `0.0.0.0:15888` 会把管理面开到所有网卡，等同于把网络配置权交出去。
- 客户端只访问 `http://<Host 虚拟IP>:<MCP端口>/mcp`，不带任何其它路径。

---

## 3. 访问控制

按「最外层到最内层」共四道：

1. **EasyTier 网络密码**（`--network-secret`）：加入虚拟网的唯一共享凭据。
   - 用 32 位以上随机串；**只放环境变量或交互式隐藏输入，不写进任何文件**。
   - 加 `--private-mode true`：禁止本节点为其它网络的节点握手或中转。
2. **虚拟网 IP 白名单 / ACL**（推荐，比端口白名单更精确）：见下文 §5。
3. **Bearer 令牌**（`data/mcp-token`）：即使有人在虚拟网内，没有令牌也拿不到 MCP。
   - 客户端脚本在注册前会**主动发一个不带令牌的请求**，必须收到 `401/403` 才继续；
     若服务端不校验令牌（例如返回 200），脚本**失败退出**，不注册。
4. **服务只读 + 只绑回环**：`mcp-server.mjs` 只监听 `127.0.0.1`，只暴露查询类工具。

**明确不做的事**（脚本会拒绝）：

- 不把面板（8436 / 8125）放进组网；
- 不把应用端口用 `0.0.0.0` 监听；启动脚本会先用 `netstat` 检查，发现非回环监听**直接失败**；
- 不把 `--rpc-portal` 开到 `0.0.0.0`；
- 不接受把 `--mapped-listeners` 写成 `0.0.0.0` / `[::]`（会公开隧道端点，脚本直接拒绝）；
- 不自动下载、自动安装、自动启动服务、或改动系统防火墙。

---

## 4. 最小权限

| 对象 | 最小权限 |
| --- | --- |
| `data/mcp-token` | 仅 Host 当前用户可读；`data/` 已在 `.gitignore`（含 `mcp-token`），永不入库 |
| 网络密码 | 只在环境变量 / 密码管理器；不落盘、不进日志、不进工单 |
| EasyTier 进程 | Host 侧创建 TUN 需要**管理员/root**；Client 侧同理 |
| EasyTier RPC | 只监听 `127.0.0.1`，同机同用户才能管理 |
| MCP 服务 | 只读工具；只绑 `127.0.0.1`；只被 Host 回环与虚拟网 IP 访问 |
| 客户端 MCP 配置 | 只存「环境变量名」或「`${VAR}` 引用」，**绝不存令牌字面量** |

令牌流转永远只有一条路：**Host `data/mcp-token` → 你的密码管理器 → 客户端的 `MEMORY_DESK_MCP_TOKEN` 环境变量**。
三个客户端的取法：

- **Codex**：`--bearer-token-env-var MEMORY_DESK_MCP_TOKEN`（`config.toml` 里存变量名，不存值）。
- **Claude Code**：`--header "Authorization: Bearer ${MEMORY_DESK_MCP_TOKEN}"`，由 Claude Code 自行展开；
  `--env MEMORY_DESK_MCP_TOKEN=<值>` 只是把变量透传给它做展开，值仍来自你的 shell 环境。
- **DSH**：`@deepseek-ai/dsh-mcp-client` 的 `headers` 用 `!!js` 在连接时读 `process.env`。

> 注意 DSH 的 stdio 子进程会清洗掉匹配 `TOKEN|SECRET|KEY|PASSWORD` 的环境变量名。
> 本方案走 **streamable-http**，由 DSH 自身发送请求头，不受该清洗影响；
> 若以后改 stdio 传令牌，会被清洗掉 —— 不要那样做。

---

## 5. 操作步骤

以下命令均在**仓库根目录**（`memory-desk/`）执行。先 `cd` 到该目录。

### 5.0 前置：令牌

Host 上确认 `data/mcp-token` 存在且格式正确：**恰好 64 位小写十六进制**（32 随机字节）。
`mcp-server.mjs` 首次以 `--http` 启动时会自动创建它（`mode 0600`）；若已有文件格式不对，
服务会以 `INVALID_MCP_TOKEN` 拒绝启动。脚本**只检查存在性与格式，绝不打印内容、绝不生成**。

### 5.1 两端都装 EasyTier（本仓库不代装）

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File .\remote-access\install-easytier.ps1 -ExeDir 'C:\Tools\easytier-windows-x86_64-v2.6.4'
```

```bash
# Linux
bash remote-access/install-easytier.sh --exe-dir "$HOME/tools/easytier"
```

脚本会：找到 `easytier-core` / `easytier-cli` → 跑 `--version` 证明能执行 → 打印版本 →
探测是否已有实例在跑。**缺失时只打印官方地址与校验要求后失败退出**，不会替你下载。

官方地址：

- Release（唯一可信下载点）：<https://github.com/EasyTier/EasyTier/releases>
- 下载索引：<https://easytier.cn/guide/download.html>
- 命令行安装说明：<https://easytier.cn/guide/installation.html>

校验要求（硬性）：

1. 只从官方 Release 页面下载，不用镜像站、不用「一键脚本」、不用来路不明的压缩包；
2. 下载后先算摘要并对上官方随该版本公布的摘要，**校验不过就别解压运行**：
   - PowerShell：`Get-FileHash -Algorithm SHA256 .\easytier-windows-x86_64-v<版本>.zip`
   - Linux：`sha256sum easytier-linux-x86_64-v<版本>.zip`
3. 官方若未为该构建公布摘要，则视为无法校验 → 不要使用该包。

> 上游还有个 `script/install.sh` 一键安装脚本（会装到 `/opt/easytier` 并注册 systemd 服务），
> 它需要 `sudo` 且会改系统服务，**本仓库脚本不调用它**。

### 5.2 Host：启动 EasyTier 并让虚拟网能到 MCP

先确保 `mcp-server.mjs` 已在 `127.0.0.1:<MCP端口>` 跑起来（`--http <MCP端口>`）。

在**管理员 PowerShell**里设置这三个**只存在于本 shell** 的变量：

```powershell
$env:EASYTIER_NETWORK_NAME   = '<网络名，3-63 位 A-Za-z0-9._->'
$env:EASYTIER_NETWORK_SECRET = '<32+ 位随机密码，从密码管理器粘>'
$env:EASYTIER_PEERS          = 'tcp://203.0.113.10:11010'   # 共享节点或静态对端
```

先**演练**（不启动任何东西，只校验并打印脱敏计划）：

```powershell
powershell -ExecutionPolicy Bypass -File .\remote-access\start-host-easytier.ps1 `
    -OverlayIpv4 10.144.144.1 -McpPort <MCP端口> -DryRun
```

演练通过后去掉 `-DryRun` 真正启动。Linux 用：

```bash
sudo --preserve-env=EASYTIER_NETWORK_NAME,EASYTIER_NETWORK_SECRET,EASYTIER_PEERS \
  bash remote-access/start-host-easytier.sh --overlay-ipv4 10.144.144.1 --mcp-port <MCP端口> --dry-run
# 通过后去掉 --dry-run
```

脚本启动前会依次卡住这些点，任一不满足就**失败退出并只给一个原因**：

1. 网络名 / 密码 / 对端 / 虚拟 IP 是否合法（密码最短 16 位，且**只报长度**）；
2. `easytier-core` / `easytier-cli` 是否存在；
3. `data/mcp-token` 是否存在且够长；
4. **`<MCP端口>` 是否真的只绑在回环上**（`netstat` 检查；发现非回环地址立即失败）；
5. Host 是否管理员/root（TUN 需要）。

实际下发的等价参数（脚本里密码用 `[REDACTED]` 显示）：

```text
easytier-core
  --network-name <网络名>
  --network-secret <密码>              # 只走环境变量，不落盘
  --hostname md-host-<机器名>
  --ipv4 10.144.144.1                 # 创建 TUN，得到虚拟网 IPv4
  --rpc-portal 127.0.0.1:15888        # 管理面钉死回环
  --private-mode true                 # 不为其它网络中转
  --tcp-whitelist <MCP端口>                # 只放行 MCP 端口
  --file-log-level info
  --peers tcp://203.0.113.10:11010
  [--mapped-listeners <公网地址>]       # 可选；通配地址会被拒绝
```

### 5.3 Host：用 `easytier-cli` 核验

启动后**另开**一个管理员窗口：

```powershell
easytier-cli peer        # 应能看到对端节点及其虚拟 IP
easytier-cli route       # 应有到客户端虚拟 IP 的路由
easytier-cli node        # 确认 Virtual IP = 10.144.144.1；Listener 列表正常
```

本机还可以直接验证回环仍未被破坏：

```powershell
netstat -ano -p TCP | Select-String '127.0.0.1:<MCP端口>'
# 只应出现 127.0.0.1:<MCP端口>，不应出现 0.0.0.0:<MCP端口>
```

### 5.4 Client：加入同一虚拟网

Client 侧同样用 EasyTier 加入**相同网络名 + 相同密码 + 相同对端**（GUI 或命令行均可）。
命令行等价写法（Linux）：

```bash
./easytier-core -d --network-name <网络名> --network-secret <密码> --ipv4 10.144.144.2 \
  -p tcp://203.0.113.10:11010
```

加完先 `easytier-cli peer` 确认能看到 Host 的 `10.144.144.1`。

### 5.5 Client：注册 MCP

令牌只放环境变量：

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<从密码管理器粘>'
```

先演练（**默认不写入任何配置**）：

```powershell
powershell -ExecutionPolicy Bypass -File .\remote-access\join-client-easytier.ps1 `
    -HostOverlayIp 10.144.144.1 -HostMcpPort <MCP端口> -Client all
```

```bash
bash remote-access/join-client-easytier.sh --host-overlay-ip 10.144.144.1 --host-mcp-port <MCP端口>
```

演练会先做两件事，都过了才打印注册命令：

1. `easytier-cli peer` 必须有 peer —— 组网没通就不注册；
2. 向 `http://10.144.144.1:<MCP端口>/mcp` 发一个**不带令牌**的 `initialize`，
   必须返回 `401/403` —— 证明服务端真的在校验 Bearer。

确认无误后加 `-Apply`（PowerShell）/ `--apply`（bash）真正写入。

三种客户端的最终写法：

**Codex**

```bash
codex mcp add memory-desk --url http://10.144.144.1:<MCP端口>/mcp --bearer-token-env-var MEMORY_DESK_MCP_TOKEN
codex mcp list
```

等价 `~/.codex/config.toml`：

```toml
[mcp_servers.memory-desk]
url = "http://10.144.144.1:<MCP端口>/mcp"
bearer_token_env_var = "MEMORY_DESK_MCP_TOKEN"
```

**Claude Code**

```bash
claude mcp add --transport http \
  --header "Authorization: Bearer ${MEMORY_DESK_MCP_TOKEN}" \
  --env MEMORY_DESK_MCP_TOKEN="$(printenv MEMORY_DESK_MCP_TOKEN)" \
  memory-desk http://10.144.144.1:<MCP端口>/mcp
claude mcp list
```

等价 `.mcp.json`（注意必须有 `"type": "http"`，只有 `url` 没有 `type` 会被当成 stdio 而失败）：

```json
{
  "mcpServers": {
    "memory-desk": {
      "type": "http",
      "url": "http://10.144.144.1:<MCP端口>/mcp",
      "headers": { "Authorization": "Bearer ${MEMORY_DESK_MCP_TOKEN}" }
    }
  }
}
```

**DSH**

DSH 没有 `dsh mcp add` 这种子命令；MCP 由插件条目装配。在该 profile 的
`$DSH_HOME/profiles/<profile>/cordis.patch.yml` 里加入（脚本会先备份再追加，已存在则跳过）：

```yaml
- id: mcp-memory-desk
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: memory_desk
    transport: streamable-http
    url: http://10.144.144.1:<MCP端口>/mcp
    headers:
      Authorization: !!js '`Bearer ${process.env.MEMORY_DESK_MCP_TOKEN}`'
```

重启 DSH 后工具会以 `mcp__memory_desk__<tool>` 形式出现。初始连接失败时 DSH 仍会启动，
只是不出现这些工具并记一条错误；查连接问题用 DSH 日志与 `/mcp`。

### 5.6 显式 ACL（推荐替代 `--tcp-whitelist`）

EasyTier 2.4.0+ 支持基于 IP 的 ACL，2.4.3+ 支持基于身份组的 ACL。
相比全局 `--tcp-whitelist`，ACL 能把「谁能访问 <MCP端口>」限定到具体源地址：

```toml
[[acl.acl_v1.chains]]
name = "md_inbound"
chain_type = 1          # 1 = 入站链（发给本机的流量）
enabled = true
default_action = 2      # 2 = 默认拒绝（白名单模式）

# 只允许批准过的客户端虚拟 IP 访问 MCP 端口
[[acl.acl_v1.chains.rules]]
name = "allow_client_to_mcp"
priority = 1000
action = 1              # 1 = 允许
protocol = 1            # 1 = TCP
source_ips = ["10.144.144.2/32"]
destination_ips = ["10.144.144.1/32"]
ports = ["<MCP端口>"]
enabled = true
```

用 `easytier-cli acl stats` 看命中情况。ACL 属于配置文件内容，**不含密码**，可以入库；
但仍不要把网络密码写进同一文件。

---

## 6. 故障排查

排查顺序固定为「组网 → 端口 → 认证 → 客户端」。每一步都能独立证伪。

| 现象 | 先看 | 常见原因 / 处理 |
| --- | --- | --- |
| `easytier-cli peer` 连不上 | 本地 core 是否在跑 | core 没启动、`--rpc-portal` 被改到别的端口、实例名冲突 |
| `peer` 有表但没有 Host | 网络名/密码是否两端一致 | 密码或网络名拼写不一致（最常见）；Host 没在跑 |
| `peer` 只有共享节点没有对方 | NAT 穿透失败 | 双方都在对称 NAT；换可达的共享节点，或让对方开 UDP 端口 |
| `route` 没有 Host 虚拟 IP | Host 是否带 `--ipv4` | Host 用了 `--no-tun`：无 TUN 就没有虚拟 IPv4，别人访问不到 → 必须去掉 |
| 能 ping 通但连不上 <MCP端口> | Host 回环服务是否在跑 | `mcp-server.mjs` 没起；或起在别的端口；或 `netstat` 显示 <MCP端口> 未监听 |
| 连 <MCP端口> 被拒但服务在跑 | 本机防火墙 | Windows 防火墙拦入站；放行 TUN 网卡上的 <MCP端口>（**只放该端口**） |
| 返回 `401` | 令牌是否与 `data/mcp-token` 一致 | 令牌抄错/带尾随空格；Claude Code 会警告头部隐藏空白 |
| 返回 `403` | ACL / 白名单 | `--tcp-whitelist` 或 ACL 没放行该源 IP / 该端口 |
| 客户端显示连接失败 | `claude mcp get` / `codex mcp list` / DSH 日志 | 先按 5.5 的演练步骤手工验证裸 HTTP 是否 401 |
| 面板被意外访问到 | `netstat` 看 8436 | 若出现 `0.0.0.0:8436` 说明应用本身绑错了，**先修应用**再谈组网 |

自查小抄：

```bash
easytier-cli peer && easytier-cli route && easytier-cli node
curl -i -X POST http://10.144.144.1:<MCP端口>/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
# 期望 401；拿到 200 说明令牌校验没生效，先停下
```

---

## 7. 未验证点与已知风险

**请把这些当作「尚未证明」，不要当成已工作的事实。**

### 7.1 未验证点

0. **仓库内存在两套未合并的契约（阻塞项）**：本文件与 `remote-access/*easytier*` 脚本按
   「8437 / `/mcp` / 令牌事先存在 / `EASYTIER_*`」；`remote-access/README.md`、`register-local.mjs`、
   `host-start.ps1`、`client-*.ps1` 按「8770 / `/mcp` + `/health` / 令牌首次运行自动创建、64 位 hex / `ET_*`」。
   在合并前，**文中端口与令牌创建方式都可能与实际不符**。合同时需要同时修改：
   `docs/easytier.md`、`remote-access/start-host-easytier.{ps1,sh}`、
   `remote-access/join-client-easytier.{ps1,sh}`（端口默认值、变量名、令牌策略）。
1. **`mcp-server.mjs` 契约已核对（2026-11-14）**：该文件已出现，脚本与本文已按实际实现对齐 ——

   | 项目 | 实测行为（`mcp-server.mjs`） |
   | --- | --- |
   | 启动参数 | `--http PORT`（也接受 `--http=PORT`），端口 1-65535 |
   | 绑定 | 只允许 `127.0.0.1`（非回环直接 `reject`） |
   | 端点 | `POST /mcp`；`GET /health`；其它路径 404 |
   | 令牌 | `data/mcp-token`，**首次 HTTP 运行时自动创建**：32 随机字节 → 64 位小写 hex，`mode 0600` |
   | 令牌不合法 | 已存在但不是 64 位 hex → `INVALID_MCP_TOKEN`，**服务拒绝启动** |
   | 认证 | 缺失/错误 → **401** + `www-authenticate: Bearer`；带 `Origin` → 403 |
   | 日志 | 不打印令牌（仅打印「就绪 URL」） |

   因此脚本的令牌校验已从「≥32 字符」收紧为「恰好 64 位小写 hex」，与 `ensureMcpToken` 一致。

   仍需注意：`/health` **同样要求 Bearer**（鉴权在路径判断之前），所以 `curl .../health` 不带令牌会得到 401 ——
   这是正确行为，不要据此判断服务异常。
2. **端到端链路未跑通**：需要两台真实机器 + 一个可达共享节点。当前仅完成脚本静态校验、
   参数级演练（`-DryRun` / `--dry-run`）、以及用本地假服务验证「401 才继续」这一分支。
3. **`easytier-cli` 子命令**：`peer` / `route` / `node` / `acl stats` 来自官方文档，未在本机对真实二进制执行过。
4. **Windows 下 TUN 与回环服务共存**：`--ipv4` 创建的虚拟网卡能否把发往 `10.144.144.1:<MCP端口>`
   的入站流量正常交给 `127.0.0.1:<MCP端口>` 的回环监听，依赖系统路由与 EasyTier 的实现细节，**未实测**。
5. **服务器的 `Host` 头校验**：memory-desk 自身的 HTTP 层对 `Host` 有回环限制
   （见 `server.mjs` 的 `INVALID_HOST`）。若 `mcp-server.mjs` 复用同类校验，
   从 `10.144.144.1` 访问可能被判为非法 Host。**这是最可能踩到的坑**，见 7.2 风险 1。
6. **`--tcp-whitelist` 的精确语义**（它约束的是本机哪个平面的 TCP）未实测；
   因此把 ACL（§5.6）当作主手段，白名单只做补充。
7. **客户端版本差异**：`codex mcp add --bearer-token-env-var`、Claude Code 的
   `--header` + `${VAR}` 展开、DSH 的 `streamable-http` 写法分别取自各自官方文档/包内 README，
   但**未在安装了对应版本的三台机器上逐个点通**。
8. **`easytier-cli --version` 的输出格式**未固定，脚本只判断退出码，不解析版本号。

### 7.2 风险

1. **Host 头 / 回环校验冲突（高）**：以回环为设计前提的服务端，面对来自虚拟网 IP 的请求可能
   直接拒绝。若 `mcp-server.mjs` 有此限制，**推荐做法**是保持 MCP 只绑 `127.0.0.1`，
   在 Client 侧用 SSH/端口转发把远端 <MCP端口> 映射到本地回环后再连（那样所有校验都看到回环）。
   本仓库不为此改动服务端代码 —— 那属于另一个实现任务。
2. **网络密码是唯一共享凭据**：泄露即等于任何人可以加入虚拟网。加泄漏后**立刻更换密码并重启两端**。
   由于密码只在环境变量里，本方案不提供自动轮换。
3. **令牌长期有效**：`data/mcp-token` 没有过期机制。异地电脑丢失 ⇒ 换新令牌并重启 Host 的 MCP 服务。
4. **共享节点是信任第三方**：经第三方节点中转时，流量对节点不可读（默认加密），
   但元数据（谁和谁在通话、流量大小）对节点可见。有条件就自建共享节点。
5. **EasyTier 自身暴露面**：`easytier-core` 会监听 `11010/tcp+udp` 等端口供对端连接。
   这**不是**应用暴露面，但仍应只放行必要端口；`--rpc-portal` 必须在回环（脚本已强制）。
6. **管理员/root 常驻进程**：Host 侧 EasyTier 以提权身份长期运行。用专用账户或受限服务账户
   运行更稳；本仓库不注册系统服务（未获授权启停服务）。
7. **脚本未覆盖「关停」**：目前只有启动。停掉就是 `Ctrl+C` 或结束进程 —— 脚本刻意不做 `stop`，
   以免误杀你机器上其它 EasyTier 实例。

---

## 8. 文件清单

| 文件 | 作用 |
| --- | --- |
| `remote-access/install-easytier.ps1` | Windows：检测 `easytier-core` / `easytier-cli`，缺失时打印官方地址与校验要求并失败 |
| `remote-access/install-easytier.sh` | Linux：同上 |
| `remote-access/start-host-easytier.ps1` | Host（Windows）：校验 + 启动 EasyTier 并给出 `easytier-cli` 核验步骤 |
| `remote-access/start-host-easytier.sh` | Host（Linux）：同上 |
| `remote-access/join-client-easytier.ps1` | Client（Windows）：校验组网与 401 → 打印/写入 Codex、Claude Code、DSH 配置 |
| `remote-access/join-client-easytier.sh` | Client（Linux）：同上 |
| `remote-access/_common.ps1` / `_common.sh` | 共用校验函数（仅被 source，无副作用） |
| `remote-access/README.md` | 目录入口摘要 |
| `docs/easytier.md` | 本文件 |

所有脚本的共同约定：**失败即停**、只给一个能看懂的原因 + 一条下一步提示；
**不打印令牌与网络密码**（只报长度）；**不写任何凭据到文件**。
