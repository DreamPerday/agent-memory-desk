# Local client access: read-only MCP

Status: implemented and verified against the live local Agent Memory. Clients can read; they cannot write.

## Verified on this computer

- Codex/ChatGPT: `codex mcp list` shows `tencent-memory` enabled, and a full handshake through the
  registered command returned 14 read-only tools, the L3 profile (3895 chars) and 14 L2 scene entries.
- Tenant-shaped arguments (`agent_id`, `team_id`, `user_id`, `session_id`, URL, binding, operation) and
  write tools are rejected before any upstream call.
- HTTP mode: `/health` and `/mcp` require a Bearer token (401 without), browser `Origin` is refused (403),
  a valid token returns 200 with 14 read-only tools. The credential is `data/mcp-token`; see [tokens.md](tokens.md) for all three credential kinds, where each comes from, and how to rotate them.

## Windows: use an ASCII launcher path

`codex mcp add` mangled the non-ASCII project path `D:\鍏荤尓\杞欢缂栧啓璋冭瘯\memory-desk` into mojibake
(`D:\閸忚崵灏揬鏉炴缂傛牕鍟撶拫鍐槸\...`), so the configured command did not exist and the server never started.
The fix is to keep the registered path ASCII-only:

1. Copy [`ascii-launcher.example.mjs`](../ascii-launcher.example.mjs) to an ASCII folder such as
   `C:\md-mcp\start.mjs` and set `DATA_DIR` / `SERVER` to the real (possibly non-ASCII) paths.
2. Register the launcher instead of the real server:

   ```powershell
   codex mcp remove tencent-memory
   codex mcp add tencent-memory -- <node.exe> C:\md-mcp\start.mjs
   ```

3. Verify with the launcher, not the source file:

   ```powershell
   echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | <node.exe> C:\md-mcp\start.mjs
   ```

A directory junction to the project does **not** work as a substitute; the launcher does.

## What each client needs

| Client | How |
|---|---|
| ChatGPT / Codex | `node remote-access/register-local.mjs`, then restart the app; on Windows prefer the ASCII launcher above |
| Claude Code | `claude mcp add --scope user tencent-memory -- <node> <launcher-or-server>`, then restart |
| DSH Desktop profile | `@deepseek-ai/dsh-mcp-client` row (`transport: stdio`) in `~/.dsh/profiles/desktop/cordis.patch.yml` |
| DSH **headless** (what Multica launches) | same row, but in `~/.dsh/profiles/headless/cordis.patch.yml` |
| Another computer | Use **HTTP**, not stdio: publish only the MCP port over EasyTier and register `http://10.144.144.1:8770/mcp`. Codex, Claude Code and DSH recipes are in [`easytier.md`](easytier.md) 搂4 |

## Orchestrators such as Multica do not need special support

Multica is a launcher, not a memory integration point: it starts the CLIs, and the CLIs load their own
configuration. Concretely, on this machine Multica's DSH bridge runs `dsh --profile headless --json`, so
the row must exist in the **headless** profile 鈥?adding it only to `desktop` has no effect there.
Codex inherits `~/.codex/config.toml`, so one registration covers both a hand-started session and a
Multica-started one.

Validate a profile edit without starting a model turn:

```powershell
dsh.cmd --profile headless --dump-config | Select-String 'tencent-memory'
```

## Selecting a project

**A conversation, not a DSH project, owns the binding.** Several conversations opened in the same DSH
project may bind different Tencent agents; each one keeps its own choice. Inside a conversation the
`memory_project` tool is the entry point:

| action | effect |
|---|---|
| `status` | show the project this conversation is currently bound to |
| `list` | show every project you own, with `name` and an L3 `summary` excerpt |
| `connect` | bind this conversation to an existing project (`projectId` from `list`) |
| `create` | create a **new** Tencent agent (`name`, optional `teamId`) and bind this conversation to it in one step |
| `disconnect` | drop this conversation's binding; remote memory is never deleted |

`create` is a real write against the Tencent service: it creates an agent (and its
`chat_memory-<team>-<agent>` store) owned by you, private by default, then binds the conversation.
`teamId` may be omitted when you belong to exactly one team; with several teams it is required.

The read-only MCP bridge (`list_projects`) returns one row per **project** with:

| field | meaning |
|---|---|
| `projectId` | the project's agent id |
| `name` | project name as shown in the panel |
| `summary` | first ~240 characters of that project's L3 core memory |
| `hasMemory` | whether the project has core memory at all |
| `updatedAt` | when that core memory was last updated |
| `connected` | whether this computer has an enabled binding for it |
| `bindingId` | the binding to pass as `--project` when `connected` is true |

This is what answers "which project should this conversation bind to?" instead of guessing from an
opaque id. Two limits are intentional:

- Only projects **owned by the authenticated user** are listed (`assertMemory` enforces ownership).
- A project with `connected: false` cannot be read here; connect it in the Memory Desk panel first,
  then it gains a `bindingId`.

Exactly one enabled project is chosen automatically. With several connected projects, pass
`--project bind-<uuid>` in the launcher or the client args; otherwise every read returns
`PROJECT_AMBIGUOUS`. A model cannot switch projects: tenant, agent, session and binding fields are
rejected by design, and `list_projects` only reads.

### After changing the connector

`memory_project` lives in the DSH plugin (`full-connector/index.mjs`), so editing it requires a DSH
restart before the new action appears. The Memory Desk app (`server.mjs`) must also be restarted for
`/bridge/projects` changes; verify with `--dump-config` for profile edits and a direct
`POST /bridge/projects` for server edits.

## Choosing the project per device (remote)

One endpoint can serve **different projects to different devices**. The choice is carried by the
transport, never by tool arguments, so a model can still only decide *what* to do, not *which
project* to touch. Two spellings exist because not every client can send custom headers:

| Spelling | Works with | Example |
|---|---|---|
| Project in the URL path | every client (it is just a URL) | `http://10.144.144.1:8770/mcp/bind-<uuid>` |
| `x-memory-project` header | clients that support custom headers (Claude Code, DSH) | `x-memory-project: agt-<id>` |

`codex mcp add` has no header option, so Codex must use the URL form:

```powershell
codex mcp add tencent-memory-remote --url http://10.144.144.1:8770/mcp/bind-<uuid> --bearer-token-env-var MEMORY_DESK_MCP_TOKEN
```

Rules enforced by the server:

- The value may be a **binding id** (`bind-…`) or an **agent id** (`agt-…`), but it must match a
  binding that is **enabled on this computer**. Anything else returns `PROJECT_NOT_FOUND`, so a
  client can never reach a project this machine has not connected.
- A malformed value (traversal, spaces, wrong shape) returns `400` before any work is done.
- URL and header must agree; a conflict returns `400` instead of silently picking one.
- No value at all falls back to `--project`, then to the single connected project, then
  `PROJECT_AMBIGUOUS`.

So for two devices: give one `/mcp/bind-<A>` and the other `/mcp/bind-<B>`. They share the token but
read different projects. Verified on this host: the same token read 1263 chars of one project's L3
through one path and 3907 chars of another project's L3 through the other path.