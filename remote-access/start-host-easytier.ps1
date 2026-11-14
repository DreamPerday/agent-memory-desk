#Requires -Version 5.1
<#
.SYNOPSIS
  Start EasyTier on the memory-desk HOST machine and expose the loopback MCP
  port on the overlay network only.

.DESCRIPTION
  This is the host half of the remote-access topology described in
  docs/easytier.md. It:

    1. reads the EasyTier network name and secret from the environment
       (or from -NetworkName / -from a password prompt) and never writes,
       echoes, or logs them;
    2. proves the MCP server is actually bound to LOOPBACK ONLY on the chosen
       port, and that data/mcp-token exists and is non-empty;
    3. starts easytier-core bound to an explicit hostname/IPv4 on the overlay,
       with no wildcard port-forward, and with its RPC portal kept on loopback;
    4. prints the exact easytier-cli commands to verify the overlay and the
       mapped port.

  What this script never does:
    * it does not listen on 0.0.0.0 for the app, the panel, or a forward;
    * it does not pass the app port through EasyTier's --port-forward, because
      that option binds a HOST address and forwards to an OVERLAY address --
      the reverse direction. Reachability is provided by creating a TUN device
      (that is what gives a virtual IPv4) as the docs require;
    * it does not start, stop, or reconfigure memory-desk itself.

  Requires administrator rights: creating the TUN device needs elevation.

.PARAMETER NetworkName
  EasyTier network name. Defaults to $env:EASYTIER_NETWORK_NAME.

.PARAMETER NetworkSecret
  EasyTier network secret. Prefer $env:EASYTIER_NETWORK_SECRET. If you must
  type it, omit this parameter and the script prompts with hidden input, so
  the value never reaches shell history or the process list.

.PARAMETER OverlayIpv4
  This host's overlay IPv4, a literal address (e.g. 10.144.144.1).
  Defaults to $env:EASYTIER_HOST_OVERLAY_IPV4.

.PARAMETER McpPort
  The memory-desk MCP port; must already be listening on loopback only.

.PARAMETER Peers
  Peer/shared-node URLs, comma separated, e.g.
  'tcp://203.0.113.10:11010,udp://203.0.113.11:11011'. Defaults to
  $env:EASYTIER_PEERS.

.PARAMETER ExeDir
  Folder holding the unpacked EasyTier binaries. Defaults to PATH.

.PARAMETER MappedListener
  Optional manual public address of this node's listener, e.g.
  'tcp://198.51.100.7:11010'. A wildcard value is refused.

.PARAMETER DryRun
  Validate everything and print the redacted plan without starting anything.

.EXAMPLE
  $env:EASYTIER_NETWORK_NAME  = 'md-home-7f3a'
  $env:EASYTIER_NETWORK_SECRET = '<from your password manager>'
  $env:EASYTIER_PEERS = 'tcp://203.0.113.10:11010'
  powershell -ExecutionPolicy Bypass -File .\remote-access\start-host-easytier.ps1 `
      -OverlayIpv4 10.144.144.1 -McpPort 8770
#>
[CmdletBinding()]
param(
  [string]$NetworkName,
  [string]$NetworkSecret,
  [string]$OverlayIpv4,
  [int]$McpPort = 8770,
  [string]$Peers,
  [string]$ExeDir,
  [string]$MappedListener,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

Write-Step 'memory-desk remote access: HOST side EasyTier startup'

# ---------------------------------------------------------------- 1. inputs
if (-not $NetworkName) { $NetworkName = Get-EnvAny @('EASYTIER_NETWORK_NAME', 'ET_NETWORK_NAME') }
if ([string]::IsNullOrWhiteSpace($NetworkName)) {
  Write-Fail -Reason 'EASYTIER_NETWORK_NAME is not set and -NetworkName was not given.' `
    -Hint 'Set it in this shell only (do not commit it):  $env:EASYTIER_NETWORK_NAME = ''<your network name>'''
}
if ($NetworkName -notmatch '^[A-Za-z0-9._-]{3,63}$') {
  Write-Fail -Reason 'The EasyTier network name must be 3-63 characters of A-Z a-z 0-9 . _ -' `
    -Hint 'A distinctive, non-guessable name avoids clashes with other EasyTier users; the secret is what actually authenticates.'
}

if (-not $NetworkSecret) { $NetworkSecret = Get-EnvAny @('EASYTIER_NETWORK_SECRET', 'ET_NETWORK_SECRET') }
if ([string]::IsNullOrWhiteSpace($NetworkSecret)) {
  $secure = Read-Host -AsSecureString 'EasyTier network secret (hidden input, never stored)'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $NetworkSecret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  if ([string]::IsNullOrWhiteSpace($NetworkSecret)) {
    Write-Fail -Reason 'No network secret supplied.' -Hint 'Set $env:EASYTIER_NETWORK_SECRET or answer the prompt.'
  }
}
if ($NetworkSecret.Length -lt 16) {
  Write-Fail -Reason ('The EasyTier network secret is only ' + $NetworkSecret.Length + ' characters.') `
    -Hint 'Use a generated secret of at least 16 (ideally 32+) characters. It is the only shared credential protecting the overlay.'
}
Write-Step ('Network secret: supplied, ' + $NetworkSecret.Length + ' characters (value never printed)')

# ------------------------------------------------------- tooling (before use)
$tools = Assert-EasyTierTools -ExeDir $ExeDir
Write-Step ('easytier-core: ' + $tools.Core)

if (-not $OverlayIpv4) { $OverlayIpv4 = Get-EnvAny @('EASYTIER_HOST_OVERLAY_IPV4', 'ET_HOST_OVERLAY_IPV4') }
if ([string]::IsNullOrWhiteSpace($OverlayIpv4)) {
  Write-Fail -Reason 'EASYTIER_HOST_OVERLAY_IPV4 is not set and -OverlayIpv4 was not given.' `
    -Hint 'Pick a literal address inside the overlay subnet your peers use, e.g. 10.144.144.1'
}
$OverlayIpv4 = Assert-Ipv4Literal -Value $OverlayIpv4 -Label '-OverlayIpv4'
if ($OverlayIpv4 -match '^127\.') {
  Write-Fail -Reason 'The overlay IPv4 must not be a loopback address.' -Hint 'Use an address in the overlay range, e.g. 10.144.144.1'
}
$McpPort = Assert-TcpPort -Port $McpPort -Label '-McpPort'
if ($McpPort -eq 8436) {
  Write-Fail -Reason '-McpPort 8436 is the Memory Desk panel and must never be published to the overlay.' `
    -Hint 'Publish only the read-only MCP port, normally 8770.'
}

if (-not $Peers) { $Peers = Get-EnvAny @('EASYTIER_PEERS', 'ET_PEERS') }
$peerList = @()
if ([string]::IsNullOrWhiteSpace($Peers)) {
  Write-Step 'No peer node configured. Starting as a standalone host; peers can join later once a reachable node address is set (EASYTIER_PEERS, e.g. tcp://<public-node>:11010).'
} else {
  foreach ($p in ($Peers -split ',')) {
    $t = $p.Trim()
    if (-not $t) { continue }
    # Host part must not be empty: tcp://:11010 is what EasyTier rejects with
    # "failed to parse peer uri".
    if ($t -match '^(?i)(tcp|udp|ws|wss|wg|quic|faketcp)://:') {
      Write-Fail -Reason ('Peer "' + $t + '" has no host; only a port was given.') `
        -Hint 'Write the node address before the port, e.g. tcp://203.0.113.10:11010'
    }
    if ($t -notmatch '^(?i)(tcp|udp|ws|wss|wg|quic|faketcp)://[A-Za-z0-9.\-\[\]]+(?::\d{1,5})?/?$') {
      Write-Fail -Reason ('Peer "' + $t + '" is not a valid EasyTier peer URL.') `
        -Hint 'Expected protocol://host:port such as tcp://203.0.113.10:11010'
    }
    $peerList += $t
  }
}
$MappedListener = Assert-LoopbackMappedListener -MappedListener $MappedListener

# ---------------------------------------- 2. the app must be up + loopback-only
# Checked before the token file on purpose: whether the MCP server creates its
# own token on first run or expects one to exist, a running listener is the
# precondition either way, and its absence is the clearer failure to report.
Write-Step ('Checking that port ' + $McpPort + ' is listening on loopback only...')
$netstat = @()
try { $netstat = @(netstat -ano -p TCP 2>$null) } catch { $netstat = @() }
$listener = Test-LoopbackListener -NetstatLines $netstat -Port $McpPort
if (-not $listener.Listening) {
  Write-Fail -Reason ('Nothing is listening on TCP ' + $McpPort + '.') `
    -Hint ('Start the memory-desk MCP server first (it binds 127.0.0.1:' + $McpPort + ' and normally creates data/mcp-token on first run). The overlay must never be opened before the service it fronts.')
}
if (-not $listener.LoopbackOnly) {
  Write-Fail -Reason ('TCP ' + $McpPort + ' is listening on a non-loopback address: ' + ($listener.Addresses -join ', ')) `
    -Hint 'The MCP server contract is loopback-only. Exposing an app that already listens on 0.0.0.0 would publish it to every network this PC joins. Fix the bind address first.'
}
Write-Step ('OK: ' + $McpPort + ' is loopback-only (' + (@($listener.Addresses | Select-Object -Unique) -join ', ') + ')')

# ------------------------------------------------------------- 3. token file
# Contract verified against mcp-server.mjs:
#   * ensureMcpToken() CREATES data/mcp-token on its first HTTP run as 32
#     random bytes hex (exactly 64 lowercase hex chars), written mode 0600;
#   * an existing file whose content is not exactly that is rejected with
#     INVALID_MCP_TOKEN and the server refuses to start.
# So the token is never generated here. Only its shape is validated, and the
# value is never read into a variable that could be printed.
$tokenPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'data\mcp-token'
$token = Read-FirstToken -Path $tokenPath
if (-not $token.Exists) {
  Write-Fail -Reason ('Bearer token file not found: ' + $tokenPath) `
    -Hint ('mcp-server.mjs creates it on its first HTTP run. Start the MCP server once (node mcp-server.mjs --http <port>), then re-run this script. This script never creates or prints tokens.')
}
if (-not $token.IsHex64) {
  Write-Fail -Reason ('data/mcp-token is not exactly 64 lowercase hex characters (' + $token.Length + ' chars seen).') `
    -Hint 'mcp-server.mjs only accepts 32 random bytes as hex. Delete an invalid file and let the server recreate it. The value was not printed.'
}
Write-Step ('Bearer token file present and well-formed (64 hex chars, not printed): ' + $tokenPath)

# ------------------------------------------------------- 4. build the plan
# RPC portal explicitly on loopback: never 0.0.0.0, which would expose the
# management API to every interface.
$rpcPortal = '127.0.0.1:15888'
$coreArgs = @(
  '--network-name', $NetworkName,
  '--network-secret', $NetworkSecret,
  '--hostname', ('md-host-' + $env:COMPUTERNAME.ToLowerInvariant()),
  '--ipv4', $OverlayIpv4,
  '--rpc-portal', $rpcPortal,
  '--private-mode', 'true',
  '--tcp-whitelist', [string]$McpPort,
  '--file-log-level', 'info'
)
foreach ($p in $peerList) { $coreArgs += @('--peers', $p) }
if ($MappedListener) { $coreArgs += @('--mapped-listeners', $MappedListener) }

$safePlan = "easytier-core --network-name $NetworkName --network-secret [REDACTED] --hostname md-host-$($env:COMPUTERNAME.ToLowerInvariant()) " +
  "--ipv4 $OverlayIpv4 --rpc-portal $rpcPortal --private-mode true --tcp-whitelist $McpPort --file-log-level info " +
  (($peerList | ForEach-Object { "--peers $_" }) -join ' ') +
  $(if ($MappedListener) { " --mapped-listeners $MappedListener" } else { '' })

Write-Host ''
Write-Step 'Plan (secret redacted):'
Write-Host ('  ' + $safePlan)
Write-Host ''
Write-Host '  Notes on the flags above:'
Write-Host ('  * --ipv4 ' + $OverlayIpv4 + ' creates the TUN device; that is what makes')
Write-Host ('    ' + $McpPort + ' reachable at ' + $OverlayIpv4 + ':' + $McpPort + ' from other nodes.')
Write-Host '  * --rpc-portal is pinned to 127.0.0.1:15888 so the management RPC'
Write-Host '    API is never exposed on the overlay or on LAN interfaces.'
Write-Host '  * --private-mode true stops this node relaying for other networks.'
Write-Host ('  * --tcp-whitelist ' + $McpPort + ' narrows forwarded TCP to the MCP port;')
Write-Host '    see docs/easytier.md for the full ACL (recommended over the whitelist).'
Write-Host '  * The app port is NOT passed to --port-forward: that option binds a'
Write-Host '    host address and forwards to an overlay address (the opposite direction).'
Write-Host ''

if ($DryRun) {
  Write-Step 'Dry run: validation passed, nothing was started.'
  Write-Host ''
  Write-Host '  Start for real by re-running without -DryRun. Then verify with:'
  Write-Host ('    easytier-cli peer')
  Write-Host ('    easytier-cli route')
  Write-Host ('    easytier-cli node          # confirms Virtual IP = ' + $OverlayIpv4)
  exit 0
}

# ------------------------------------------------------------- 5. elevation
$isAdmin = $false
try {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  $isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { $isAdmin = $false }
if (-not $isAdmin) {
  Write-Fail -Reason 'This shell is not elevated; creating the TUN device requires administrator rights.' `
    -Hint 'Open an elevated PowerShell (Run as administrator) and re-run. Do not work around this by using --no-tun: that mode cannot give this host a virtual IPv4, so peers cannot reach the MCP port.'
}

# -------------------------------------------------------------- 6. run it
Write-Step 'Starting easytier-core (foreground). Press Ctrl+C to stop.'
Write-Step 'Verify from THIS window in a second elevated shell with easytier-cli.'
Write-Host ''

& $tools.Core @coreArgs
$code = $LASTEXITCODE
if ($code -ne 0) {
  Write-Fail -Reason ('easytier-core exited with code ' + $code + '.') `
    -Hint 'Common causes: TUN/adapter creation blocked, UDP blocked by firewall, a wrong network name or secret (peers never join), or the RPC portal port already in use. Check the log lines above; they never contain the secret.'
}
Write-Step 'easytier-core exited normally.'
exit 0
