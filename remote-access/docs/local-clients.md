# Local client access: read-only MCP

Status: implemented and verified against the live local Agent Memory. Clients can read; they cannot write.

## Verified on this computer

- Codex/ChatGPT: `codex mcp list` shows `tencent-memory` enabled, and a full handshake through the
  registered command returned 13 read-only tools, the L3 profile (3895 chars) and 14 L2 scene entries.
- Tenant-shaped arguments (`agent_id`, `team_id`, `user_id`, `session_id`, URL, binding, operation) and
  write tools are rejected before any upstream call.
- HTTP mode: `/health` and `/mcp` require a Bearer token (401 without), browser `Origin` is refused (403),
  a valid token returns 200 with 13 read-only tools.

## Windows: use an ASCII launcher path

`codex mcp add` mangled the non-ASCII project path `D:\养猪\软件编写调试\memory-desk` into mojibake
(`D:\鍏荤尓\杞欢缂栧啓璋冭瘯\...`), so the configured command did not exist and the server never started.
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
| Another computer | Use **HTTP**, not stdio: publish only the MCP port over EasyTier and register `http://10.144.144.1:8770/mcp`. Codex, Claude Code and DSH recipes are in [`easytier.md`](easytier.md) §4 |

## Orchestrators such as Multica do not need special support

Multica is a launcher, not a memory integration point: it starts the CLIs, and the CLIs load their own
configuration. Concretely, on this machine Multica's DSH bridge runs `dsh --profile headless --json`, so
the row must exist in the **headless** profile — adding it only to `desktop` has no effect there.
Codex inherits `~/.codex/config.toml`, so one registration covers both a hand-started session and a
Multica-started one.

Validate a profile edit without starting a model turn:

```powershell
dsh.cmd --profile headless --dump-config | Select-String 'tencent-memory'
```

## Selecting a project

Exactly one enabled project is chosen automatically. With several connected projects, pass
`--project bind-<uuid>` in the launcher or the client args; otherwise every read returns
`PROJECT_AMBIGUOUS`. A model cannot switch projects: tenant, agent, session and binding fields are
rejected by design.
