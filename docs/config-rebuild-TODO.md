> **状态：已恢复并验证（2026-11-24 23:45–次日 00:06）。** 下面是故障记录与重建依据，
> 供下次再丢时直接照做。

# MemoryCore / MemoryProxy 的配置要点

## 故障现象

- Memory Desk（`127.0.0.1:8436`）仍在线，但 `/bridge/official` 返回 `TRANSPORT_ERROR`。
- 上游容器起不来：
  - `tdai-memory-core` `Exited (127)`
  - `tdai-proxy` `Exited (127)`
  - `tdai-memory-hub` 曾自行恢复（`Up (healthy)`）

## 根因

两个 bind-mount 的**源路径从文件变成了空目录**：

```
tdai-memory-core: D:\养猪\软件编写调试\tdbam-runtime\.memory-core-config\tdai-gateway.yaml
tdai-proxy:      D:\养猪\软件编写调试\tdbam-runtime\.proxy-config\config.yaml
```

Docker 不允许把目录挂到容器内的文件路径上，于是 `runc` 在 init 阶段拒绝创建容器：

```
error mounting ".../tdai-gateway.yaml" to rootfs at "/data/config/tdai-gateway.yaml"
```

`Exited (127)` 是这次挂载失败的表现，不是容器内命令缺失。

**时间线证据（Windows 系统日志）：**

```
2026-11-24 23:24:51  服务 Docker Desktop Service 意外停止（1 次）
2026-11-24 23:24:51  服务已安装在系统中
2026-11-24 23:25:06  Hyper-V VmSwitch 为 WSL 创建 NIC（网络重建）
2026-11-24 23:25:16  NIC 配置完成
2026-11-24 23:25:17  两个挂载源已显示为目录
```

两个路径变成目录的时刻与 Docker Desktop 服务崩溃、WSL 网络重建完全重合。Docker
本身不会在宿主机上创建目录，因此**尚不能证明是哪个进程做的**；能确认的只有时间
相关性。若再次发生，优先检查当时运行过的清理/同步脚本。

## 数据完好

| 数据 | 位置 | 状态 |
|---|---|---|
| L0–L3 记忆、向量库 | 数据卷 `tdai-memory-core-data`（`vectors.db` 69 MB） | 完好 |
| 面板数据、知识库 | 数据卷 `tdai-panel-data` | 完好 |
| Proxy 状态 | 数据卷 `tdai-proxy-state` | 完好 |
| 团队 / 代理 / 绑定关系 | `memory-desk\data\memory-desk.sqlite` | 完好（22 条启用绑定） |

不需要重建记忆，只需让上游容器重新启动。

## 恢复步骤（已验证）

1. **删掉两个空目录**（确认它们为空，不是真文件）：

   ```powershell
   Remove-Item 'D:\养猪\软件编写调试\tdbam-runtime\.memory-core-config\tdai-gateway.yaml' -Force
   Remove-Item 'D:\养猪\软件编写调试\tdbam-runtime\.proxy-config\config.yaml' -Force
   ```

2. **写回 core 的最小配置**：复制 `remote-access/templates/tdai-gateway.minimal.yaml`。
   `server.apiKey` 必须留空——容器里 `TDAI_GATEWAY_API_KEY` 为空，填了会让面板和
   proxy 双双 401。

3. **写回 proxy 配置**：以 `remote-access/templates/proxy-config.template.yaml` 为骨架，
   把 `${LLM_BASE_URL}` / `${LLM_API_KEY}` 换成 memory-hub 容器环境里的真实值：

   ```powershell
   docker inspect tdai-memory-hub --format '{{range .Config.Env}}{{println .}}{{end}}'
   ```

   `tdai.endpoint` 与 `skill.endpoint` 必须写 `http://memory-core:8420`；在 proxy
   容器内 `127.0.0.1` 指的是 proxy 自己。

4. **启动容器**：

   ```powershell
   docker start tdai-memory-core
   docker start tdai-proxy
   ```

5. **确认三块配置段都在**。启动日志里必须看到：

   ```
   sessionInit : enabled
   injection   : skill,knowledge,tdai-memory
   tdai        : http://memory-core:8420
   ```

   若显示 `injection: disabled`，说明配置文件里少了 `injection:` 段——proxy 会退化成
   纯 LLM 转发，不再注入记忆。

## 验证方式

| 检查 | 命令 | 期望 |
|---|---|---|
| Core 端口 | `Test-NetConnection 127.0.0.1 -Port 8420` | True |
| Proxy 端口 | `Test-NetConnection 127.0.0.1 -Port 8096` | True |
| 容器健康 | `docker ps` | 三个都 `Up (healthy)` |
| 记忆可读 | `/bridge/catalog` | `ok=true`，项目数正确 |
| 绑定健康 | `node C:\md-mcp\read-all-bindings.mjs` | 「可读」数量不为 0 |

## 已知遗留

- `creditReport: FAIL: fetch failed`：计费服务不可达，不影响记忆读写。
- 部分绑定的 `status.error` 为 `UNKNOWN` / `SKILL_UNKNOWN`：属于同步侧错误码，
  在 proxy 恢复后应随下一轮同步重算；观察确认即可。
