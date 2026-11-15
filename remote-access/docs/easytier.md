# EasyTier remote access (read-only MCP) — the setup that was actually run

This is the topology that was built and verified, not a proposal. Replacements for
site-specific values are marked `<...>`; never commit the real secret or token.

## Verified topology

```
your PC (host)                      relay (public cloud)          other PC (client)
 TUN et_8_wgmd                       10.144.144.10/24              10.144.144.2/24
 10.144.144.1/24                     tcp/udp :11010                codex / claude / dsh
 127.0.0.1:8436  panel  (NOT shared)                              
 127.0.0.1:8770  MCP    (shared)      
 port_forward 10.144.144.1:8770 -> 127.0.0.1:8770
```

What was observed: three nodes in `easytier-cli peer` (relay `.10`, host `.1` at ~20 ms,
client `.2` at ~29 ms); the host listened on both `127.0.0.1:8770` and
`10.144.144.1:8770`; `GET http://10.144.144.1:8770/health` with the Bearer token
returned `200 {"ok":true,...}`. The panel port 8436 was never published.

## 1. Relay node on the public server (Linux)

Run once: [`server-install-easytier.sh`](../server-install-easytier.sh) then
[`server-setup-relay.sh`](../server-setup-relay.sh).

- The installer pins a fixed release (`v2.4.5`) and downloads through
  `https://ghfast.top/` because the server cannot reach github.com directly
  (`curl (56) unexpected eof`). Verify the archive yourself if you re-run it.
- The setup script generates the network secret, stores it in `/etc/easytier/secret`
  (mode 0600) and installs `easytier-relay.service` with `Restart=always`.
- The secret is printed **once** by the setup script. Copy it out of band; it is not
  recoverable from the repo.

Check the relay:

```bash
systemctl status easytier-relay --no-pager
ss -lntu | grep 11010
easytier-cli -p 127.0.0.1:15888 peer
```

**Cloud firewall matters more than the server firewall.** `ufw` was inactive and the
`iptables` INPUT policy was `ACCEPT`, yet the server could not connect to its own
public IP on 11010 — the cloud security group was dropping it. Allow **inbound TCP
11010 and UDP 11010** in the provider console. Only after that did the host reach the
relay.

## 2. Host configuration (EasyTier desktop app)

```toml
instance_name = "easytier_zy"
instance_id = "<keep the generated id>"
ipv4 = "10.144.144.1/24"
dhcp = false
listeners = ["tcp://0.0.0.0:11010", "udp://0.0.0.0:11010"]

[network_identity]
network_name = "<network>"
network_secret = "<secret from the relay setup>"

[[peer]]
uri = "tcp://<relay-public-ip>:11010"

[[port_forward]]
bind_addr = "10.144.144.1:8770"
dst_addr = "127.0.0.1:8770"
proto = "tcp"

[flags]
dev_name = "et_8_wgmd"
private_mode = true
```

Two mistakes worth avoiding, both of which were made here first:

- `uri = "tcp://0.0.0.0:11010"` points the node at itself. EasyTier reports
  `failed to parse peer uri` when the host is empty (`tcp://:11010`), and silently
  wastes attempts when it is `0.0.0.0`.
- `network_secret = ""` leaves the network open to anyone who guesses the name.

Only the host needs `[[port_forward]]`. The direction is **ingress overlay → loopback
target**: `bind_addr` is the address peers dial, `dst_addr` is where the MCP server
actually listens. Reversing them loops traffic back into the overlay.

## 3. Client configuration (every other computer)

```toml
instance_name = "easytier_zy"
ipv4 = "10.144.144.2/24"       # .3, .4 ... must be unique
dhcp = false
listeners = ["tcp://0.0.0.0:11010", "udp://0.0.0.0:11010"]

[network_identity]
network_name = "<network>"
network_secret = "<secret from the relay setup>"

[[peer]]
uri = "tcp://<relay-public-ip>:11010"

[flags]
private_mode = true
```

Differences from the host: omit `instance_id` (let it generate), use a different
`ipv4`, and drop `[[port_forward]]` entirely.

## 4. Point a client at the memory tools

The token lives in the host's `data/mcp-token`. Move it to the other computer out of
band; never paste it into chat, a repository, or a shell history file.

Use the **HTTP** transport on a remote computer. The stdio registration used on the host
does not work there: there is no `mcp-server.mjs` and no `data/` directory on that
machine. DSH additionally scrubs child-process environment variables whose names match
`TOKEN|SECRET|KEY|PASSWORD`, so a stdio child cannot receive the token at all.

### Codex / ChatGPT (on the remote computer)

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<token from host data/mcp-token>'
codex mcp add tencent-memory-remote --url http://10.144.144.1:8770/mcp --bearer-token-env-var MEMORY_DESK_MCP_TOKEN
```

### Claude Code (on the remote computer)

```powershell
$env:MEMORY_DESK_MCP_TOKEN = '<token from host data/mcp-token>'
claude mcp add --transport http tencent-memory-remote http://10.144.144.1:8770/mcp `
  --header "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN"
```

Claude Code writes that header into `~/.claude.json` verbatim, so the token ends up in
plain text on the remote disk. If that is not acceptable, use an SSH tunnel instead and
point the client at `http://127.0.0.1:8770/mcp`, as described in the fallback section.

### DSH CLI (on the remote computer)

Add the row to the profile patch used by that CLI (`~/.dsh/profiles/<profile>/cordis.patch.yml`).
Keep the token in an environment variable and reference it, so the patch stores only the
variable name:

```yaml
- insert:
    - id: mcp-tencent-memory-remote
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: tencent-memory-remote
        transport: http
        url: 'http://10.144.144.1:8770/mcp'
        headers:
          Authorization: 'Bearer ${MEMORY_DESK_MCP_TOKEN}'
        toolCallTimeoutMs: 120000
```

Validate the composition before starting a model turn:

```powershell
dsh.cmd --profile <profile> --dump-config | Select-String 'tencent-memory-remote'
```

### Prove the tools are reachable — run this on the client

The network being up does not prove the client can call tools. Check in this order:

```powershell
# 1. transport + auth
curl.exe -s -H "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN" http://10.144.144.1:8770/health
# expect: {"ok":true,...}

# 2. tool catalogue (13 read-only tools)
curl.exe -s -X POST http://10.144.144.1:8770/mcp -H "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN" `
  -H "content-type: application/json" `
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# 3. a real read
curl.exe -s -X POST http://10.144.144.1:8770/mcp -H "Authorization: Bearer $env:MEMORY_DESK_MCP_TOKEN" `
  -H "content-type: application/json" `
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"core_read","arguments":{}}}'
# expect L3 profile text inside the result
```

If step 2 works but the client still shows no tools, the client has not reloaded its
MCP configuration — restart Codex/ChatGPT/DSH so it re-reads the configuration.

## 5. Security rules that must hold

- Publish **only** port 8770. Port 8436 hosts the Memory Desk panel, whose login
  shortcut exchanges the browser alias for the real business credential.
- The token protects every project connected on the host; rotate it by deleting
  `data/mcp-token` and restarting the MCP endpoint.
- `private_mode = true` plus a non-empty `network_secret` keeps strangers out of the
  overlay, but the security group opens 11010 to the internet. Narrow it to your
  egress IP once it is stable.
- The relay only forwards overlay traffic; it stores no memory content.

## 6. Verified vs not verified

Verified: relay service active and listening; three nodes peered (relay `.10`, host `.1`,
client `.2`); overlay port forwarding active on both `127.0.0.1:8770` and
`10.144.144.1:8770`; `health` returning 200 over the overlay; 101/101 MCP simulated
tests; live stdio and HTTP reads of the L3 profile (3895 chars, 14 scenes) through the
ASCII launcher used by the local clients.

Not verified: a tool call **issued by an AI client on the other computer**. That machine
was not operated from here, so this stays open until someone runs the step-4 checks on
it. The Claude Code and DSH rows in §4 are written from their documented syntax and have
not been executed — Claude Code is not installed anywhere in this setup, and the DSH
remote row has not been mounted on a second machine. Treat those two as untested
recipes, not as verified steps.
