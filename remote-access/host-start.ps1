# Start the read-only MCP endpoint and join EasyTier on the host computer.
# Network name and secret come from parameters or environment variables; nothing is written to disk.
param(
  [string]$NetworkName = $env:ET_NETWORK_NAME,
  [string]$NetworkSecret = $env:ET_NETWORK_SECRET,
  [string]$Peer = $env:ET_PEER,
  [int]$McpPort = 8770,
  [string]$DataDir = (Join-Path (Split-Path $PSScriptRoot -Parent) 'data'),
  [string]$ProjectId = $env:MEMORY_DESK_PROJECT,
  [switch]$Check
)
$ErrorActionPreference = 'Stop'
function Die($message) { Write-Host "ERROR: $message" -ForegroundColor Red; exit 2 }

if (-not $NetworkName) { Die 'Missing EasyTier network name: set $env:ET_NETWORK_NAME or pass -NetworkName.' }
if (-not $NetworkSecret) { Die 'Missing EasyTier network secret: set $env:ET_NETWORK_SECRET or pass -NetworkSecret.' }

$coreCmd = Get-Command easytier-core -ErrorAction SilentlyContinue
$cliCmd = Get-Command easytier-cli -ErrorAction SilentlyContinue
if (-not $coreCmd) { Die 'easytier-core not found. Install EasyTier and re-run; this script does not download binaries.' }

$tokenFile = Join-Path $DataDir 'mcp-token'
if (-not (Test-Path $tokenFile)) { Die "Missing $tokenFile. Start the MCP endpoint once (node mcp-server.mjs --http $McpPort) so it creates the token." }
$tokenText = Get-Content $tokenFile -Raw
if ($tokenText -notmatch '^[a-f0-9]{64}\s*$') { Die 'mcp-token is malformed; delete it and restart the MCP endpoint.' }
Remove-Variable tokenText

$repo = Split-Path $PSScriptRoot -Parent
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Die 'Node.js 24 not found on PATH.' }
$node = $nodeCmd.Source
$core = $coreCmd.Source
$mcpArgs = @((Join-Path $repo 'mcp-server.mjs'), '--data-dir', $DataDir, '--http', "$McpPort")
if ($ProjectId) { $mcpArgs += @('--project', $ProjectId) }
$etArgs = @('-n', $NetworkName, '--proxy-networks', "127.0.0.1:$McpPort/32")
if ($Peer) { $etArgs += @('-p', $Peer) }

if ($Check) {
  [ordered]@{
    mcpCommand = "$node $($mcpArgs -join ' ')"
    easytierCommand = "$core $($etArgs -join ' ')"
    healthCheck = "http://127.0.0.1:$McpPort/health"
    notes = @('Token stays in environment variables and is never printed.',
              'Never publish 127.0.0.1:8436 (Memory Desk panel) on the virtual network.')
  } | ConvertTo-Json -Depth 4
  exit 0
}

Write-Host 'Starting read-only MCP endpoint ...'
$mcp = Start-Process -FilePath $node -ArgumentList $mcpArgs -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2
try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$McpPort/health" -TimeoutSec 5
  if (-not $health.ok) { throw 'health not ok' }
} catch {
  Stop-Process -Id $mcp.Id -Force -ErrorAction SilentlyContinue
  Die "MCP endpoint did not become healthy: $($_.Exception.Message)"
}

Write-Host 'Joining EasyTier network and publishing only the MCP port ...'
$env:ET_NETWORK_SECRET = $NetworkSecret
$et = Start-Process -FilePath $core -ArgumentList $etArgs -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 3
if ($et.HasExited) {
  Stop-Process -Id $mcp.Id -Force -ErrorAction SilentlyContinue
  Die "easytier-core exited with code $($et.ExitCode). Check the network name/secret and peer."
}

Write-Host ''
Write-Host "Started: MCP endpoint PID $($mcp.Id) on 127.0.0.1:$McpPort; easytier-core PID $($et.Id)"
if ($cliCmd) { Write-Host 'Virtual peers:'; & $cliCmd.Source node 2>$null | Select-Object -First 20 }
Write-Host ''
Write-Host 'Remote computers: set MEMORY_DESK_MCP_TOKEN from the host token file, then run client-codex.ps1.'
exit 0
