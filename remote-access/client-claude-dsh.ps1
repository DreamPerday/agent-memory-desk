# Register the remote read-only MCP server with Claude Code / DSH CLI.
# Claude Code: HTTP transport with an Authorization header. DSH CLI: printed patch row.
param(
  [Parameter(Mandatory = $true)][string]$HostVip,
  [int]$Port = 8770,
  [string]$Name = 'tencent-memory-remote',
  [string]$RepoPath = '',
  [switch]$DshOnly
)
$ErrorActionPreference = 'Stop'
function Die($message) { Write-Host "ERROR: $message" -ForegroundColor Red; exit 2 }

if (-not $env:MEMORY_DESK_MCP_TOKEN) { Die 'Set $env:MEMORY_DESK_MCP_TOKEN with the token from the host data/mcp-token.' }
$url = "http://${HostVip}:${Port}/mcp"

if (-not $DshOnly) {
  $claude = Get-Command claude -ErrorAction SilentlyContinue
  if (-not $claude) { Write-Host 'Claude Code not installed; skipping.' }
  else {
    try {
      $probe = Invoke-WebRequest -Uri "http://${HostVip}:${Port}/health" -Headers @{ Authorization = "Bearer $env:MEMORY_DESK_MCP_TOKEN" } -UseBasicParsing -TimeoutSec 10
      if ($probe.StatusCode -ne 200) { Die "Health check returned $($probe.StatusCode)." }
    } catch { Die "Cannot reach $url. $($_.Exception.Message)" }
    & $claude.Source mcp add --transport http $Name $url --header "Authorization: Bearer $($env:MEMORY_DESK_MCP_TOKEN)"
    if ($LASTEXITCODE -ne 0) { Die "claude mcp add failed (exit $LASTEXITCODE)." }
    Write-Host "Registered '$Name' in Claude Code."
  }
}

Write-Host ''
Write-Host 'DSH CLI row (add inside the insert list of your profile cordis.patch.yml):'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\path\to\node.exe' }
if (-not $RepoPath) { $RepoPath = 'C:\path\to\memory-desk' }
@"
    # Remote machine: first forward the overlay MCP port to local loopback, e.g.
    #   ssh -N -L $Port:127.0.0.1:$Port <user>@<host-overlay-ip>
    - id: mcp-tencent-memory-remote
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: $Name
        transport: http
        url: 'http://127.0.0.1:$Port/mcp'
        headers:
          Authorization: 'Bearer \${MEMORY_DESK_MCP_TOKEN}'
        toolCallTimeoutMs: 60000
"@ | Write-Host
Write-Host 'Set MEMORY_DESK_MCP_TOKEN in the DSH process environment; the patch stores only the variable reference.'
Write-Host 'Do not paste the token value into the patch file: DSH stdio children scrub TOKEN/SECRET/KEY variables, which is why the HTTP transport is used.'
