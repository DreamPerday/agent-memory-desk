# 配置丢失后的恢复手册

这份文档记录 2026-11-20 那次"配置文件被删"的完整恢复过程，目的是下次不必重新推理。**按顺序做，每步都有验证命令。**

## 先分清哪些能自动恢复

| 资产 | 是否在 GitHub | 丢失后怎么办 |
|---|---|---|
| 代码（`*.mjs`、`official-panel/src`、`full-connector`） | ✅ 在 | `git clone` 即可 |
| `data/bridge-token` | ❌ 不入库 | 重新生成（见第 1 步） |
| `data/mcp-token` | ❌ 不入库 | 重新生成（见第 1 步） |
| `data/connector.json` | ❌ 在 `data/` 内被忽略 | 按模板重建（见第 2 步） |
| `data/memory-desk.sqlite` | ❌ 不入库 | **只能靠备份**，里面是全部绑定关系 |
| `tdbam-runtime/.user-key` | ❌ 不入库 | 从 DSH 凭据库提取或面板重新登录（见第 3 步） |
| `official-panel/dist` | ❌ 构建产物 | 重新构建（见第 4 步） |
| `~/.gitconfig` 的代理 | ❌ 本机配置 | 重新配置（见第 5 步） |
| `~/.codex/config.toml` | ❌ 本机配置 | 按第 6 步重建 |
| `tdbam-runtime/dsh-*-bundle` | ❌ 自建、无备份 | **不可恢复**，但功能已由 `full-connector` 覆盖，见第 7 步 |

## 第 1 步：重建两个令牌

```powershell
node -e "
const {randomBytes}=require('node:crypto');
const {writeFileSync,chmodSync}=require('node:fs');
const dir='D:/养猪/软件编写调试/memory-desk/data';
for(const name of ['bridge-token','mcp-token']){
  writeFileSync(dir+'/'+name, randomBytes(32).toString('hex')+'\n', {mode:0o600});
  try{chmodSync(dir+'/'+name,0o600)}catch{}
}"
```

- `bridge-token`：服务端与所有本机客户端共用（`/bridge/*`）
- `mcp-token`：只读 HTTP 端点（8770）专用

**两者用途不同，不要合并。** 一个常见错误是让 `connector.json` 指向 `mcp-token`，结果所有客户端 401。

## 第 2 步：重建 connector.json

```json
{
  "serverURL": "http://127.0.0.1:8436",
  "tokenFile": "D:\\养猪\\软件编写调试\\memory-desk\\data\\bridge-token",
  "ledgerDir": "D:\\养猪\\软件编写调试\\memory-desk\\data\\ledgers"
}
```

要点：`tokenFile` 必须指向 **bridge-token**。`ledgerDir` 需要存在（`New-Item -ItemType Directory`）。

`proxyProject` / `proxyOwnedProviders` 只在用官方代理转发时需要；缺失不影响读取，但代理路由会退回原生模型。

## 第 3 步：恢复上游凭据 user-key

`settings.userKeyFile` 指向 `D:\养猪\软件编写调试\tdbam-runtime\.user-key`。

优先从本机 DSH 凭据库取（不打印明文）：

```powershell
node -e "
const fs=require('node:fs');
const t=fs.readFileSync('C:/Users/Administrator/.dsh/.credentials.yaml','utf8');
const m=t.match(/TDAI_MEMORY_PROXY_USER_KEY:\s*(\S+)/);
if(!m){console.log('NOT FOUND');process.exit(1);}
const key=m[1].replace(/^['\x22]|['\x22]$/g,'');
fs.mkdirSync('D:/养猪/软件编写调试/tdbam-runtime',{recursive:true});
fs.writeFileSync('D:/养猪/软件编写调试/tdbam-runtime/.user-key', key, {mode:0o600});
console.log('written, len='+key.length);"
```

取不到就在 Memory Desk 面板（`http://127.0.0.1:8436`）重新登录腾讯账号，由面板写入。

验证：`/bridge/catalog` 不再返回 `CREDENTIAL_ERROR`。

## 第 4 步：重建官方面板

`official-panel/dist` 是 vite 构建产物，仓库不含它。

```powershell
cd D:\养猪\软件编写调试\memory-desk\official-panel
# 需要一个可用的 pnpm；DSH runtime-commands 里的那个是 Electron 包装器，不能直接用
& "<pnpm.cmd>" install
& "<node.exe>" node_modules\vite\bin\vite.js build
```

要点：

- pnpm 11 要求 `pnpm-workspace.yaml` 里声明 `allowBuilds: {esbuild: true}`（旧版是 package.json 的 `pnpm.onlyBuiltDependencies`，**pnpm 11 已不读它**）
- esbuild 的 postinstall 需要 `node` 在 PATH 中，否则会报 `'node' is not recognized`
- 若 `pnpm run build` 被依赖检查卡住，直接用 `<node> node_modules\vite\bin\vite.js build` 绕过
- 构建成功后 `/` 返回约 470 字节的 dist 页面；若返回 12850 字节则是内置 `public/` 兜底

## 第 5 步：恢复 git 代理

GitHub 直连被阻断时，本机通过 7897 端口代理访问：

```powershell
git config --global http.proxy  http://127.0.0.1:7897
git config --global https.proxy http://127.0.0.1:7897
```

验证：`Test-NetConnection github.com -Port 443` 可能仍为 False（直连不通），但 `git ls-remote --heads origin` 走代理应当成功。

> 判断网络是否正常看 **git 能否 fetch**，不要只看 443 直连——直连本来就被阻断。

## 第 6 步：重建 Codex 的 MCP 配置

`~/.codex/config.toml`：

```toml
[mcp_servers.tencent-memory]
command = '<node.exe 绝对路径>'
args = ['C:\md-mcp\start.mjs']

# 多个项目已连接时必须指定，否则 PROJECT_AMBIGUOUS
[mcp_servers.tencent-memory.env]
MEMORY_DESK_PROJECT = "agt-og77yp56g7"
```

`C:\md-mcp\start.mjs` 是 ASCII 路径启动器（`remote-access/ascii-launcher.example.mjs` 的实例），用途是绕开 `codex mcp add` 对中文路径的破坏。

## 第 7 步：关于丢失的 DSH bundle

`tdbam-runtime/dsh-memory-bundle`、`dsh-gpt-memory-bundle`、`dsh-gpt-memory-bundle-v1.0.1` 是早期自建插件，无备份、不在任何仓库。它们丢失后：

- DSH profile 里的 `@local/dsh-tencent-memory` 等变成悬空符号链接
- DSH 以 `failOnStartupError: false` 跳过，**不影响启动**
- `tencent_memory` / `tencent_skill` / `tencent_knowledge` 工具由 **`full-connector`** 提供，功能不变

验证：

```
tencent_memory describe   → 返回完整操作表
tencent_memory core_read  → 返回 L3 正文与场景索引
```

只要这两个能返回数据，就无需恢复旧 bundle。

## 第 8 步：恢复 embedding 服务（语义检索）

`tdai-memory-core` 的语义检索依赖一个 OpenAI 兼容的 embedding 端点。它不是容器，而是宿主机上的 Python 进程，**Docker 的 restart 策略管不到它**。

- 代码与说明：`remote-access/embed-server/`
- 模型：`Xenova/bge-small-zh-v1.5` ONNX，512 维，24 MB，CPU 推理
- 端口：8780

安装（一次）：

```powershell
$runtime = 'D:\养猪\软件编写调试\tdbam-runtime'
python -m venv "$runtime\embed-venv"
& "$runtime\embed-venv\Scripts\python.exe" -m pip install onnxruntime tokenizers `
    huggingface-hub fastapi uvicorn -i https://pypi.tuna.tsinghua.edu.cn/simple --timeout 60
& "$runtime\embed-venv\Scripts\python.exe" "<repo>\remote-access\embed-server\fetch_model.py"
```

启动由 `remote-access/keep-alive.ps1` 第 4 段负责（登录时 + 每 3 分钟）。心跳日志里 `embed=1` 表示在线。

接入配置（`tdai-gateway.yaml`）：

```yaml
embedding:
  enabled: true
  provider: custom
  baseUrl: http://host.docker.internal:8780/v1
  apiKey: local
  model: bge-small-zh-v1.5
  dimensions: 512
  sendDimensions: false     # bge-* 收到 dimensions 会返回 400
```

验证：`/health` → `embeddingService: true`；再执行一次
`remote-access/embed-server/backfill-vectors.cjs`（默认 dry-run），AI 与 L0 的
`pending` 都应为 0。

## 收尾验收清单

| 检查 | 命令 | 期望 |
|---|---|---|
| 服务在线 | `Test-NetConnection 127.0.0.1 -Port 8436/8770` | True |
| 鉴权通过 | 带 `bridge-token` POST `/bridge/catalog` | `ok:true` |
| 上游可用 | 同上 | 不返回 `CREDENTIAL_ERROR` |
| 记忆可读 | `tencent_memory core_read` | 返回 L3 正文 |
| 连接器在线 | `/api/bootstrap` 的 `connector.online` | true |
| 流水线推进 | binding 的 `status.pipelines` | 出现 `succeeded` |
| 面板可用 | GET `/` | 200，且为 dist 页面 |
| 语义检索 | `/health` 的 `embeddingService` | true |
| 向量覆盖 | `backfill-vectors.cjs` dry-run | `pending=0` |
| 自启完整 | `supervisor.log` 心跳 | `app=1 mcp=1 embed=1` |
| 仓库同步 | `git status` / `git ls-remote` | clean / 本地=远端 |
