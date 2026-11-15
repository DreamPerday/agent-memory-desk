# Other computers: read this Agent Memory over EasyTier

This folder lets another computer use the Agent Memory running here, through a read-only MCP endpoint. The Memory Desk panel stays private.

**The exact setup that was built runs through a public relay server.** See
[`docs/easytier.md`](docs/easytier.md) for the verified topology, the host and client
TOML, and the three commands that prove a client can actually call the tools.

## Pieces

| File | Purpose |
|---|---|
| `../mcp-server.mjs` | Read-only MCP server (stdio locally, HTTP for remote) |
| `register-local.mjs` | Registers the stdio server with ChatGPT/Codex and Claude Code on this computer |
| `host-start.ps1` | Starts the MCP HTTP endpoint and joins EasyTier, publishing only that port |
| `client-codex.ps1` | Registers the remote endpoint with Codex on another computer |
| `client-claude-dsh.ps1` | Claude Code registration plus the DSH CLI patch row |
| `server-install-easytier.sh` | Installs EasyTier on a Linux relay server that cannot reach github.com |
| `server-setup-relay.sh` | Installs and starts the relay as a systemd service; generates the network secret |
| `docs/local-clients.md` | Local client setup (ChatGPT/Codex, Claude Code, DSH CLI) |
| `docs/easytier.md` | Verified topology, host/client config, proof steps, security rules |

## Relay (optional, needed when the host is behind symmetric NAT)

```bash
scp -i <key> server-install-easytier.sh server-setup-relay.sh root@<server>:/root/
ssh -i <key> root@<server> 'bash /root/server-install-easytier.sh'
ssh -i <key> root@<server> 'bash /root/server-setup-relay.sh'   # prints the secret once
```

Then allow inbound **TCP and UDP 11010** in the cloud security group. The server
firewall is usually not the blocker; the provider console is.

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

Verified: MCP 101/101 simulated tests; live stdio and HTTP reads of the L3 profile;
relay service active; host and client both peered with it; overlay port forwarding
live; `http://10.144.144.1:8770/health` returning 200.

Still open: a tool call issued by the AI client on the other computer — that machine
was not operated from here. Claude Code is not installed in this setup.


## Status

Verified on this host: stdio and HTTP tool calls read the live L3 profile and 14 scene entries; tenant-shaped arguments and write tools are rejected; HTTP requires the Bearer token (401 without it). Not yet verified: a second physical computer over EasyTier, and tool invocation inside the ChatGPT app or DSH CLI.

## Keep it running (Windows)

`CONNECTOR_FAILED` in a DSH conversation almost always means one of the two dependencies
is not running: Docker Desktop (the three Tencent containers) or the Memory Desk app on
8436. Two settings remove that failure mode:

1. **Docker Desktop starts at sign-in.** Enabled through the per-user Run key
   (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`) plus `AutoStart: true` in
   `%APPDATA%\Docker\settings-store.json`.
2. **A keep-alive task repairs the stack.** `keep-alive.ps1` starts whatever is missing
   and is registered as the scheduled task `MemoryDeskKeepAlive` (at logon, then every
   3 minutes). It checks the app on 8436 and the read-only MCP endpoint on 8770 with a
   direct TCP connect, starts the missing one, verifies the port came up, and appends a
   heartbeat to `data/supervisor.log`:

   ```
   2026-11-15T16:51:00 tick app=0 mcp=0
   2026-11-15T16:51:00 app 8436 not listening; starting server.mjs
   2026-11-15T16:51:01 app 8436 is up
   2026-11-15T16:51:02 mcp 8770 is up
   ```

Verify or repair manually:

```powershell
Get-ScheduledTaskInfo -TaskName 'MemoryDeskKeepAlive'   # LastTaskResult 0 means success
Start-ScheduledTask -TaskName 'MemoryDeskKeepAlive'     # run it now
Get-Content .\data\supervisor.log -Tail 10              # heartbeat and actions
```

### Which project the read-only endpoint serves

The MCP endpoint is single-project by design: the served project is fixed at start by
`--project <binding id>`. With more than one connected project and no `--project`, every
read returns `PROJECT_AMBIGUOUS`. A query parameter on the MCP URL cannot change it.

The keep-alive task therefore reads the pin from `data/mcp-project.txt` (one binding id,
no prefix). Write the binding you want, and every restart - manual or automatic - keeps
serving it:

```powershell
Set-Content D:\养猪\软件编写调试\memory-desk\data\mcp-project.txt -Value 'bind-<uuid>' -NoNewline
Start-ScheduledTask -TaskName 'MemoryDeskKeepAlive'
```

Remove or empty that file to start unbound again. To serve two projects at once, run a
second instance on another port with its own `--project` and register it as a separate
client entry; one endpoint never serves two projects.
To stop the automation:

```powershell
Unregister-ScheduledTask -TaskName 'MemoryDeskKeepAlive' -Confirm:$false
```

The script is pure ASCII and derives its paths from `$PSScriptRoot`; PowerShell 5.1
decodes a BOM-less script with the ANSI code page, so non-ASCII literals in it would be
misread. Verified here by killing both listeners: the task restored 8436 and 8770 within
25 seconds.