# 三种 Bearer 令牌：来源、位置、用途

Memory Desk 里有三个**互不通用**的 Bearer 凭据。用错的那个只会得到 `401`，看起来像“令牌失效”，其实是拿错了。

| 令牌 | 位置 | 形态 | 谁生成 | 用途 |
|---|---|---|---|---|
| `bridge-token` | `data/bridge-token` | 64 位小写 hex | 应用首次启动时自动生成 | 本机内部桥接：`POST /bridge/*`（含 `bridge/official`、`bridge/catalog`、连接器轮询） |
| `mcp-token` | `data/mcp-token` | 64 位小写 hex | 只读 MCP 以 `--http` 首次运行时自动生成 | 只读 MCP 的 HTTP 端点 `127.0.0.1:8770`（异地电脑经 EasyTier 接入） |
| 官方 user key | 见 `settings.userKeyFile`（本机为 `tdbam-runtime/.user-key`） | `sk-…`（约 39 字符） | 你自己在 Memory Desk 面板登录腾讯账号后写入 | 直接调用腾讯 MemoryCore `8420` / 面板 `8125` 的业务接口 |

## bridge-token

生成逻辑在 `store.mjs`：读取 `data/bridge-token`，不存在则 `randomBytes(32).toString('hex')` 并以 0600 写入。格式不合规（非 64 hex）会直接拒绝启动。

```powershell
Get-Content D:\养猪\软件编写调试\memory-desk\data\bridge-token
```

用于本机脚本、导入历史、读项目目录：

```powershell
$bt = (Get-Content D:\养猪\软件编写调试\memory-desk\data\bridge-token -Raw).Trim()
curl.exe -s -X POST http://127.0.0.1:8436/bridge/catalog -H "Authorization: Bearer $bt" -H "content-type: application/json" -d '{}'
```

## mcp-token

生成逻辑在 `mcp-server.mjs` 的 `initToken`：32 字节随机 → 64 位 hex，0600，`flag: 'wx'` 拒绝覆盖已有文件。HTTP 模式启动时若无此文件则自动创建。

```powershell
Get-Content D:\养猪\软件编写调试\memory-desk\data\mcp-token
```

用于异地电脑（经 EasyTier 或 SSH 隧道）：

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<上一步读到的值>'
curl.exe -s -H "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN" http://10.144.144.1:8770/health
```

不要把它写进脚本、仓库或聊天记录；放到环境变量或密码管理器里。

## 官方 user key

这不是本机生成的随机值，而是**你的腾讯业务凭据**。来源是在 Memory Desk 面板登录后，由面板写入 `settings.userKeyFile` 指向的文件。若该文件丢失，重新在面板登录即可重新写入。

它只用于直接访问 `8420` / `8125` 的官方接口；日常接入不需要它。

## 轮换

| 令牌 | 轮换方式 |
|---|---|
| `bridge-token` | 删除 `data/bridge-token` 后重启应用，会自动生成新值；所有使用旧值的本机脚本需同步更新 |
| `mcp-token` | 删除 `data/mcp-token` 后重启只读 MCP（`--http`），会自动生成新值；异地电脑需重新设置 `MEMORY_DESK_MCP_TOKEN` |
| 官方 user key | 在腾讯侧重置后于面板重新登录 |

## 常见误区

- **不能互相替代。** 用 `bridge-token` 调 `8770` 会 401；用 `mcp-token` 调 `/bridge/*` 也会 401。
- **只读 MCP 不提供任何写操作**，所以它只有 `mcp-token` 一种凭据，且不接触官方 user key —— 官方凭据始终由本机应用持有。
- **令牌文件权限是 0600**；如果被复制到别处或提交进仓库，视为泄露，立即轮换。
- `401` 不一定代表令牌错：`/bridge/*` 在缺少 `Authorization` 或值不匹配时都返回 401；而 `8770` 的 `401` 也包含“没带令牌”和“令牌不对”两种情况。先确认用的是哪一类令牌。
