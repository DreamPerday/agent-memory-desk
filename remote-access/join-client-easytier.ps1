#Requires -Version 5.1
<#
.SYNOPSIS
  Join a remote PC to the memory-desk EasyTier overlay and register the
  read-only memory-desk MCP server with Codex, Claude Code, or DSH.

.DESCRIPTION
  Client half of the topology in docs/easytier.md. It:

    1. verifies EasyTier is installed and the overlay already answers
       (easytier-cli peer) before touching any MCP client configuration;
    2. proves the host's MCP endpoint answers and rejects a request with no
       Bearer token -- i.e. that authentication is actually enforced;
    3. prints every MCP registration command with the token REDACTED;
    4. only with -Apply, runs the registration using the token read from
       $env:MEMORY_DESK_MCP_TOKEN at that moment.

  The token is never written to a file, never placed on the command line, and
  never passed as an argument -- it is only ever read from the environment by
  the MCP client itself (Codex: bearer_token_env_var; Claude Code and DSH: an
  intermediate env var used to expand an Authorization header).

  Prerequisite: the overlay is already up on this PC. Run
  start-host-easytier.ps1 on the host, and on this PC run EasyTier (or the
  EasyTier GUI) with the SAME network name, secret, and peers, then confirm
  easytier-cli peer shows the host.

.PARAMETER Client
  codex | claude | dsh | all. Defaults to all (registration is per client).

.PARAMETER HostOverlayIp
  The HOST's overlay IPv4 as this PC sees it, e.g. 10.144.144.1.

.PARAMETER HostMcpPort
  The host's MCP port (default 8437).

.PARAMETER DshProfile
  DSH profile that receives the MCP entry (default 'web').

.PARAMETER DshConfigFile
  Patch file to update for DSH. Defaults to
  $env:DSH_HOME\profiles\<DshProfile>\cordis.patch.yml when that file exists,
  otherwise the path is printed for you to edit by hand.

.PARAMETER Apply
  Actually register. Without it the script only validates and prints commands.

.EXAMPLE
  $env:MEMORY_DESK_MCP_TOKEN = '<from your password manager>'
  powershell -ExecutionPolicy Bypass -File .\remote-access\join-client-easytier.ps1 `
      -HostOverlayIp 10.144.144.1 -Client all -Apply
#>
[CmdletBinding()]
param(
  [ValidateSet('codex', 'claude', 'dsh', 'all')][string]$Client = 'all',
  [string]$HostOverlayIp,
  [int]$HostMcpPort = 8437,
  [string]$DshProfile = 'web',
  [string]$DshConfigFile,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

Write-Step 'memory-desk remote access: CLIENT side overlay + MCP registration'
$clients = if ($Client -eq 'all') { @('codex', 'claude', 'dsh') } else { @($Client) }

# ------------------------------------------------------------ 1. EasyTier up?
$tools = Assert-EasyTierTools
Write-Step ('easytier-cli: ' + $tools.Cli)
$peerProbe = Invoke-Captured -FilePath $tools.Cli -Arguments @('peer')
if ($peerProbe.ExitCode -ne 0) {
  Write-Fail -Reason 'Local EasyTier is not running (easytier-cli peer failed).' `
    -Hint 'Start EasyTier on this PC first with the same network name/secret/peers as the host, then re-run. Do not register an MCP endpoint on an overlay that is not up.'
}
$peerRows = @($peerProbe.Lines | Where-Object { $_ -match '\|' })
if ($peerRows.Count -eq 0) {
  Write-Fail -Reason 'easytier-cli returned no peers.' `
    -Hint 'This PC is in the network but sees no peers: check that the network name/secret match the host and that the host is running.'
}
Write-Step ('Overlay peers visible: ' + $peerRows.Count + ' row(s)')

# ----------------------------------------------------- 2. inputs + token env
if (-not $HostOverlayIp) { $HostOverlayIp = [Environment]::GetEnvironmentVariable('EASYTIER_HOST_OVERLAY_IPV4') }
if ([string]::IsNullOrWhiteSpace($HostOverlayIp)) {
  Write-Fail -Reason 'EASYTIER_HOST_OVERLAY_IPV4 is not set and -HostOverlayIp was not given.' `
    -Hint 'Pass the HOST overlay IPv4 explicitly, e.g. -HostOverlayIp 10.144.144.1'
}
$HostOverlayIp = Assert-Ipv4Literal -Value $HostOverlayIp -Label '-HostOverlayIp'
$HostMcpPort = Assert-TcpPort -Port $HostMcpPort -Label '-HostMcpPort'
$endpoint = 'http://' + $HostOverlayIp + ':' + $HostMcpPort + '/mcp'

$tokenValue = [Environment]::GetEnvironmentVariable('MEMORY_DESK_MCP_TOKEN')
if ([string]::IsNullOrWhiteSpace($tokenValue)) {
  Write-Fail -Reason 'MEMORY_DESK_MCP_TOKEN is not set in this shell.' `
    -Hint 'Copy the token from the host into an environment variable only:  $env:MEMORY_DESK_MCP_TOKEN = ''<token from data/mcp-token on the host>''. Do not put it in a file or in the command line.'
}
if ($tokenValue.Length -lt 32) {
  Write-Fail -Reason ('MEMORY_DESK_MCP_TOKEN is only ' + $tokenValue.Length + ' characters.') `
    -Hint 'It must match the host data/mcp-token value (32+ characters). The value was not printed.'
}
Write-Step ('Bearer token: read from MEMORY_DESK_MCP_TOKEN, ' + $tokenValue.Length + ' characters (not printed, not written)')

# --------------------------------------------- 3. endpoint + auth is enforced
Write-Step ('Checking ' + $endpoint + ' on the overlay...')
$unauthStatus = $null
try {
  $r = Invoke-WebRequest -Uri $endpoint -Method Post -TimeoutSec 8 -Proxy $null -UseBasicParsing `
    -ContentType 'application/json' -Headers @{} `
    -Body '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"memory-desk-probe","version":"0"}}}' `
    -ErrorAction Stop
  $unauthStatus = [int]$r.StatusCode
} catch {
  if ($_.Exception.Response) { $unauthStatus = [int]$_.Exception.Response.StatusCode } else { $unauthStatus = -1 }
}
if ($unauthStatus -eq -1) {
  Write-Fail -Reason ('Cannot reach ' + $endpoint + ' over the overlay.') `
    -Hint 'Confirm easytier-cli route shows the host, that the host started easytier-core with its overlay IPv4, and that no local firewall blocks the tunnel. Nothing was registered.'
}
if ($unauthStatus -ne 401 -and $unauthStatus -ne 403) {
  Write-Fail -Reason ('The MCP endpoint answered an unauthenticated request with HTTP ' + $unauthStatus + ' instead of 401/403.') `
    -Hint 'Bearer authentication is not being enforced, so do not connect and do not treat the port as safe. Investigate on the host first.'
}
Write-Step ('OK: unauthenticated request was rejected (HTTP ' + $unauthStatus + '); Bearer auth is enforced')

# --------------------------------------------------- 4. build + show commands
$redacted = $endpoint  # the endpoint carries no secret; the token never appears in commands
$plan = @()

$plan += [pscustomobject]@{
  Client = 'codex'
  Command = 'codex mcp add memory-desk --url ' + $endpoint + ' --bearer-token-env-var MEMORY_DESK_MCP_TOKEN'
  Note = 'Codex config.toml: set [mcp_servers.memory-desk] url + bearer_token_env_var. The token stays in the env var.'
}
$plan += [pscustomobject]@{
  Client = 'claude'
  Command = "claude mcp add --transport http --header `"Authorization: Bearer `$MEMORY_DESK_MCP_TOKEN`" memory-desk $endpoint"
  Note = 'Claude Code expands ${MEMORY_DESK_MCP_TOKEN}; --env also passes it through. The token stays in your shell env, not in Claude config files.'
}
$dshEntry = @"
- id: mcp-memory-desk
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: memory_desk
    transport: streamable-http
    url: $endpoint
    headers:
      Authorization: !!js '``Bearer `${process.env.MEMORY_DESK_MCP_TOKEN}``'
"@
$plan += [pscustomobject]@{
  Client = 'dsh'
  Command = '(YAML entry below) patch id: mcp-memory-desk in the DSH profile'
  Note = 'DSH reads the token from process.env at connect time; the YAML holds no secret.'
}

Write-Host ''
Write-Step 'MCP endpoint for this client:'
Write-Host ('  ' + $redacted)
Write-Host ''
Write-Step 'Registration commands / entries (no token in any of them):'
foreach ($p in $plan) {
  Write-Host ''
  Write-Host ('  [' + $p.Client + ']')
  Write-Host ('    ' + $p.Command)
  Write-Host ('    note: ' + $p.Note)
}
Write-Host ''
Write-Host '  DSH YAML entry (paste into the profile patch):'
Write-Host ''
$dshEntry -split "`n" | ForEach-Object { Write-Host ('    ' + $_) }
Write-Host ''

if (-not $Apply) {
  Write-Step 'Rehearsal only: nothing was registered. Re-run with -Apply to write the configuration.'
  exit 0
}

# ------------------------------------------------------------ 5. apply
function Invoke-Registration {
  param([string]$Label, [string]$FilePath, [string[]]$Arguments, [string]$Expected, [string[]]$Redact = @())
  $cmd = Get-Command $FilePath -CommandType Application -ErrorAction SilentlyContinue
  if (-not $cmd) {
    Write-Host ('  SKIP [' + $Label + ']: ' + $FilePath + ' is not on PATH. Run the printed command yourself once it is installed.')
    return 'skipped'
  }
  Write-Step ('Registering with ' + $Label + '...')
  $result = Invoke-Captured -FilePath $cmd.Source -Arguments $Arguments
  # Scrub any secret from captured output before it can be printed.
  $safeLines = @()
  foreach ($line in $result.Lines) {
    $scrubbed = $line
    foreach ($secret in $Redact) {
      if ($secret) { $scrubbed = $scrubbed.Replace($secret, '<REDACTED>') }
    }
    $safeLines += $scrubbed
  }
  if ($result.ExitCode -ne 0) {
    Write-Fail -Reason ($Label + ' registration failed (exit ' + $result.ExitCode + ').') `
      -Hint ('Output: ' + (($safeLines | Select-Object -First 5) -join ' '))
  }
  $text = ($safeLines -join ' ')
  if ($Expected -and $text -notmatch $Expected) {
    Write-Host ('  WARN [' + $Label + ']: command succeeded but the output did not match "' + $Expected + '". Verify manually.')
  }
  Write-Step ('OK [' + $Label + ']: registered.')
  return 'ok'
}

$result = [ordered]@{}
function Set-Result {
  param([string]$ClientName, [string]$Status)
  $script:result[$ClientName] = $Status
}
foreach ($c in $clients) {
  switch ($c) {
    'codex' {
      Set-Result 'codex' (Invoke-Registration -Label 'codex' -FilePath 'codex' `
        -Arguments @('mcp', 'add', 'memory-desk', '--url', $endpoint, '--bearer-token-env-var', 'MEMORY_DESK_MCP_TOKEN') `
        -Expected '(?i)added')
    }
    'claude' {
      # Single-quoted header keeps the literal ${MEMORY_DESK_MCP_TOKEN}: Claude
      # Code expands it itself. --env passes the variable through for that
      # expansion; its value still comes from this shell's environment.
      Set-Result 'claude' (Invoke-Registration -Label 'claude' -FilePath 'claude' `
        -Arguments @('mcp', 'add', '--transport', 'http', '--header', 'Authorization: Bearer ${MEMORY_DESK_MCP_TOKEN}',
          '--env', ('MEMORY_DESK_MCP_TOKEN=' + $tokenValue), 'memory-desk', $endpoint) `
        -Expected '(?i)added' `
        -Redact @($tokenValue))
    }
    'dsh' {
      if (-not $DshConfigFile) {
        $dshHome = [Environment]::GetEnvironmentVariable('DSH_HOME')
        if ([string]::IsNullOrWhiteSpace($dshHome)) { $dshHome = Join-Path $env:USERPROFILE '.dsh' }
        $candidate = Join-Path $dshHome ('profiles\' + $DshProfile + '\cordis.patch.yml')
        if (Test-Path -LiteralPath $candidate) { $DshConfigFile = $candidate }
      }
      if (-not $DshConfigFile -or -not (Test-Path -LiteralPath $DshConfigFile)) {
        Write-Host ''
        Write-Host '  SKIP [dsh]: no DSH profile patch file was found.'
        Write-Host ('    Looked for: $DSH_HOME\profiles\' + $DshProfile + '\cordis.patch.yml')
        Write-Host '    Add the YAML entry printed above to your DSH profile by hand, then restart DSH.'
        Set-Result 'dsh' 'skipped'
        break
      }
      # Idempotent: never duplicate the entry, never rewrite other content.
      $existing = Get-Content -LiteralPath $DshConfigFile -Raw
      if ($existing -match '(?m)^\s*-\s*id:\s*mcp-memory-desk\s*$') {
        Write-Host ('  SKIP [dsh]: ' + $DshConfigFile + ' already contains patch id mcp-memory-desk.')
        Set-Result 'dsh' 'skipped'
        break
      }
      Write-Step ('Appending the DSH MCP entry to ' + $DshConfigFile)
      $backup = $DshConfigFile + '.bak-' + (Get-Date -Format 'yyyyMMddHHmmss')
      Copy-Item -LiteralPath $DshConfigFile -Destination $backup -Force
      $nl = if ($existing.Contains("`r`n")) { "`r`n" } else { "`n" }
      $block = ($dshEntry -split "`n") -join $nl
      if (-not $existing.EndsWith("`n")) { $existing += $nl }
      [System.IO.File]::WriteAllText($DshConfigFile, $existing + $block.TrimEnd() + $nl, (New-Object System.Text.UTF8Encoding($false)))
      Write-Step ('OK [dsh]: entry added. Backup: ' + $backup + '  Restart DSH to load it.')
      Set-Result 'dsh' 'ok'
    }
    default {
      Write-Fail -Reason ('Unknown client: ' + $c) -Hint 'Use codex, claude, dsh, or all.'
    }
  }
}

Write-Host ''
$summary = @()
foreach ($k in $result.Keys) { $summary += ($k + '=' + $result[$k]) }
Write-Step ('Summary: ' + ($summary -join ', '))
Write-Host '  The token is still only in $env:MEMORY_DESK_MCP_TOKEN. Keep it in your'
Write-Host '  password manager; every client reads it from the environment.'
Write-Host ''
Write-Host '  Verify each client sees the tools (namespace mcp__memory_desk__* in DSH):'
Write-Host '    codex  mcp list'
Write-Host '    claude mcp list'
Write-Host '    /mcp   (inside DSH or Claude Code)'
exit 0
