# Register the remote read-only MCP server with ChatGPT/Codex on another computer.
# Usage: .\client-codex.ps1 -HostVip <easy-tier-ip> [-Port 8770] [-Name tencent-memory-remote]
param(
  [Parameter(Mandatory = $true)][string]$HostVip,
  [int]$Port = 8770,
  [string]$Name = 'tencent-memory-remote',
  [string]$TokenEnv = 'MEMORY_DESK_MCP_TOKEN'
)
$ErrorActionPreference = 'Stop'
function Die($message) { Write-Host "ERROR: $message" -ForegroundColor Red; exit 2 }

if (-not $env:MEMORY_DESK_MCP_TOKEN) { Die "Set `$env:$TokenEnv with the token from the host data/mcp-token (never paste it into files)." }
$codex = Get-Command codex -ErrorAction SilentlyContinue
if (-not $codex) { Die 'codex CLI not found on PATH; install the Codex/ChatGPT client first.' }

$url = "http://${HostVip}:${Port}/mcp"
try {
  $probe = Invoke-WebRequest -Uri "http://${HostVip}:${Port}/health" -Headers @{ Authorization = "Bearer $env:MEMORY_DESK_MCP_TOKEN" } -UseBasicParsing -TimeoutSec 10
  if ($probe.StatusCode -ne 200) { Die "Health check returned $($probe.StatusCode)." }
  Write-Host "Reachable: $url"
} catch {
  Die "Cannot reach $url. Join the same EasyTier network and confirm the host published port $Port. $($_.Exception.Message)"
}

& $codex.Source mcp add $Name --url $url --bearer-token-env-var $TokenEnv
if ($LASTEXITCODE -ne 0) { Die "codex mcp add failed (exit $LASTEXITCODE). The server may already exist; try 'codex mcp remove $Name' first." }
Write-Host "Registered '$Name'. Restart the ChatGPT/Codex app, then ask it to use the tencent memory tools."
