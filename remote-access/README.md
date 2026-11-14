# Other computers: read this Agent Memory over EasyTier

This folder lets another computer use the Agent Memory running here, through a read-only MCP endpoint. The Memory Desk panel stays private.

## Pieces

| File | Purpose |
|---|---|
| `../mcp-server.mjs` | Read-only MCP server (stdio locally, HTTP for remote) |
| `register-local.mjs` | Registers the stdio server with ChatGPT/Codex and Claude Code on this computer |
| `host-start.ps1` | Starts the MCP HTTP endpoint and joins EasyTier, publishing only that port |
| `client-codex.ps1` | Registers the remote endpoint with Codex on another computer |
| `client-claude-dsh.ps1` | Claude Code registration plus the DSH CLI patch row |
| `docs/local-clients.md` | Local client setup (ChatGPT/Codex, Claude Code, DSH CLI) |
| `docs/easytier.md` | Network design, access control, troubleshooting |

## Host

```powershell
node mcp-server.mjs --data-dir .\data --project bind-<uuid> --http 8770
$env:ET_NETWORK_NAME = '<network>'; $env:ET_NETWORK_SECRET = '<secret>'
.\remote-access\host-start.ps1 -McpPort 8770
```

`data/mcp-token` is created on first run (0600, 64 hex). Share it out of band.

## Remote

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<token>'
.\remote-access\client-codex.ps1 -HostVip <host-easytier-ip>
```

## Rules

- Publish only the MCP port. Never publish `127.0.0.1:8436`: its login shortcut swaps the browser alias for the real business credential.
- The tools are read-only. Writes, project creation, conversation binding and settings changes are not exposed.
- The token grants read access to every project connected on the host; delete `data/mcp-token` and restart the endpoint to rotate it.
- Tokens and network secrets live in environment variables only; never commit them.

## Status

Verified on this host: stdio and HTTP tool calls read the live L3 profile and 14 scene entries; tenant-shaped arguments and write tools are rejected; HTTP requires the Bearer token (401 without it). Not yet verified: a second physical computer over EasyTier, and tool invocation inside the ChatGPT app or DSH CLI.
