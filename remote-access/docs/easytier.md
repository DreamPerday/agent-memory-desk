# EasyTier remote access (read-only MCP)

Goal: any remote computer that joins your EasyTier network can read this computer's
Agent Memory through the read-only MCP endpoint, while the Memory Desk panel stays
private on `127.0.0.1:8436`.

## Topology

```
remote client ──EasyTier virtual network── host (this PC)
   codex / claude / dsh                        127.0.0.1:8436  Memory Desk panel (NOT shared)
                                              127.0.0.1:8770  read-only MCP  (shared)
   EasyTier subnet forwards <host-vip>:8770 ──┘
```

## Host steps

1. Install EasyTier (`easytier-core` and `easytier-cli`) and verify with
   `easytier-core --version`.
2. Start the MCP endpoint on loopback only:

   ```powershell
   node mcp-server.mjs --data-dir <repo>\data --project bind-<uuid> --http 8770
   ```

   The first run creates `data/mcp-token` (64 hex, mode 0600).
3. Join the EasyTier network:

   ```powershell
   $env:ET_NETWORK_NAME = '<network>'
   $env:ET_NETWORK_SECRET = '<secret>'   # environment only, never committed
   ./remote-access/host-start.ps1 -McpPort 8770
   ```

   The script starts EasyTier with a subnet proxy so peers can reach the host's
   loopback port. Inspect the resulting virtual IP with `easytier-cli node`.
4. Share the host virtual IP and port with the remote computer; copy the token
   out of band (password manager or a secure channel), never through chat logs.

## Remote steps

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<token>'
Invoke-RestMethod http://<host-vip>:8770/health
codex mcp add tencent-memory-remote --url http://<host-vip>:8770/mcp --bearer-token-env-var MEMORY_DESK_MCP_TOKEN
```

Claude Code:

```powershell
claude mcp add --transport http tencent-memory-remote http://<host-vip>:8770/mcp --header "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN"
```

DSH CLI: add an `@deepseek-ai/dsh-mcp-client` row with `transport: http`, `url`, and an
authorization header, or use the stdio variant over an SSH session.

## Fallback: SSH tunnel (no EasyTier)

```powershell
ssh -N -L 8770:127.0.0.1:8770 <user>@<host>
```

Then use `http://127.0.0.1:8770/mcp` on the remote computer.

## Access control

- Only `POST /mcp` and `GET /health` exist; both require the Bearer token.
- Requests carrying `Origin` are rejected, so browsers cannot reach it.
- The token grants read access to every connected project on the host. Rotate by
  deleting `data/mcp-token` and restarting the MCP endpoint.
- Do not publish port 8436. Its local-login proxy exchanges the real business
  credential for a temporary alias; exposing it exposes the whole tenant.

## Troubleshooting

| Symptom | Check |
|---|---|
| `401 Unauthorized` | Token mismatch; compare `data/mcp-token` on the host with `MEMORY_DESK_MCP_TOKEN` |
| Connection refused | MCP endpoint not running, or EasyTier subnet proxy not publishing 8770 |
| `PROJECT_AMBIGUOUS` | Start with `--project bind-<uuid>` |
| `PROJECT_INACTIVE` / `PROJECT_REVOKED` | Memory Desk not running, or the binding was disconnected |

## Verified and unverified

Verified locally: stdio tool calls read the live L3 profile and 14 scene entries, and
reject tenant injection and write tools. Not yet executed: two real computers over
EasyTier, HTTP transport against a second machine, and client-side tool invocation
inside the ChatGPT app or DSH CLI.
