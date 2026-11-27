# Keep the Memory Desk stack alive: Docker engine, the app on 8436, and the read-only
# MCP endpoint on 8770. Scheduled on logon and every 3 minutes.
#
# Idempotent: it only starts what is missing. Every run records a heartbeat line, so a
# silent no-op can never hide a failed check. Pure ASCII on purpose: PowerShell 5.1
# decodes a BOM-less script with the ANSI code page, so non-ASCII literals here would
# be misread. All paths are derived from $PSScriptRoot or declared ASCII constants.
$ErrorActionPreference = 'Continue'

$ProjectDir = Split-Path $PSScriptRoot -Parent
$DataDir = Join-Path $ProjectDir 'data'
$LogFile = Join-Path $DataDir 'supervisor.log'
# Runtime assets that live beside memory-desk but are not part of this repository
# (Python venv + ONNX model). Derived from $ProjectDir, never written as a literal:
# the parent directory name contains non-ASCII characters, and a literal here would
# break this file's ASCII-only rule below.
$RuntimeDir = Join-Path (Split-Path $ProjectDir -Parent) 'tdbam-runtime'
$Node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-plugin-desktop-primary-runtime\dependencies\node\bin\node.exe'
$DockerCli = 'D:\Docker\DockerDesktop\resources\bin\docker.exe'
$DockerApp = 'D:\Docker\DockerDesktop\Docker Desktop.exe'

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-ddTHH:mm:ss'), $Message
  try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch { }
}

function Test-Port([int]$Port) {
  # A direct TCP connect is more reliable than Get-NetTCPConnection here, whose view
  # depends on the state table and can miss a listener that just closed.
  $client = $null
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(500)) { return $false }
    $client.EndConnect($iar)
    return [bool]$client.Connected
  } catch { return $false }
  finally { if ($client) { try { $client.Close() } catch { } } }
}

function Start-Node([string]$Arguments) {
  Start-Process -FilePath $Node -ArgumentList $Arguments -WorkingDirectory $ProjectDir -WindowStyle Hidden | Out-Null
}

function Wait-Port([int]$Port) {
  for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Milliseconds 700
    if (Test-Port $Port) { return $true }
  }
  return $false
}

$appUp = Test-Port 8436
$mcpUp = Test-Port 8770
$embedUp = Test-Port 8780
Write-Log ('tick app=' + [int]$appUp + ' mcp=' + [int]$mcpUp + ' embed=' + [int]$embedUp)

# 1. Docker engine: the three Tencent containers need it before anything else works.
$engineUp = $false
try {
  if (Test-Path $DockerCli) {
    & $DockerCli ps --format '{{.Names}}' *> $null
    $engineUp = ($LASTEXITCODE -eq 0)
  }
} catch { $engineUp = $false }
if (-not $engineUp) {
  # Docker Desktop takes tens of seconds to bring the engine up. If the process is
  # already running, wait instead of launching a second instance, which would fight
  # the first one. A Desktop launched by Task Scheduler is independent of DSH, so
  # closing DSH no longer stops the containers.
  $desktop = Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue
  if ($desktop) {
    Write-Log ('docker engine not ready but Desktop is running (pid ' + (($desktop | Select-Object -First 1).Id) + '); waiting')
  } elseif (Test-Path $DockerApp) {
    Write-Log 'docker engine down; starting Docker Desktop'
    Start-Process -FilePath $DockerApp | Out-Null
  } else {
    Write-Log 'docker engine down and Docker Desktop not found'
  }
}

# 2. Memory Desk app on 8436: the connector and the panel depend on it.
if (-not $appUp) {
  Write-Log 'app 8436 not listening; starting server.mjs'
  Start-Node 'server.mjs --data-dir data --port 8436'
  if (Wait-Port 8436) { Write-Log 'app 8436 is up' } else { Write-Log 'app 8436 FAILED to bind' }
}

# 3. Read-only MCP endpoint on 8770: used by other computers over the overlay.
# The served project is pinned in data/mcp-project.txt (one binding id). Without that
# file the endpoint starts unbound and every read reports PROJECT_AMBIGUOUS once more
# than one project is connected, so a restart here must not silently drop it.
if (-not $mcpUp) {
  if (Test-Path $DataDir) {
    $projectFile = Join-Path $DataDir 'mcp-project.txt'
    $projectArg = ''
    if (Test-Path $projectFile) {
      $pinned = (Get-Content $projectFile -Raw).Trim()
      if ($pinned -match '^bind-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
        $projectArg = ' --project ' + $pinned
        Write-Log ('mcp 8770 pinned project: ' + $pinned)
      } else {
        Write-Log 'mcp-project.txt is not a valid binding id; starting unbound'
      }
    }
    Write-Log 'mcp 8770 not listening; starting mcp-server.mjs'
    Start-Node ('mcp-server.mjs --data-dir data --http 8770' + $projectArg)
    if (Wait-Port 8770) { Write-Log 'mcp 8770 is up' } else { Write-Log 'mcp 8770 FAILED to bind (check data/mcp-token)' }
  } else {
    Write-Log ('mcp 8770 not listening and data dir missing: ' + $DataDir)
  }
}

# 4. Embedding server on 8780: tdai-memory-core calls it for semantic recall.
# It is a plain Python process on the host, NOT a container, so Docker's restart policy
# does not cover it. Without it the core still serves FTS results, but query vectors
# fail and the hybrid leg silently degrades to keyword matching.
if (-not $embedUp) {
  $EmbedDir = Join-Path $RuntimeDir 'embed-server'
  $EmbedPy = Join-Path $RuntimeDir 'embed-venv\Scripts\python.exe'
  $EmbedScript = Join-Path $EmbedDir 'server.py'
  if ((Test-Path $EmbedPy) -and (Test-Path $EmbedScript)) {
    Write-Log 'embed 8780 not listening; starting server.py'
    Start-Process -FilePath $EmbedPy -ArgumentList ('"' + $EmbedScript + '"') -WorkingDirectory $EmbedDir -WindowStyle Hidden | Out-Null
    if (Wait-Port 8780) { Write-Log 'embed 8780 is up' } else { Write-Log 'embed 8780 FAILED to bind' }
  } else {
    Write-Log ('embed 8780 not listening and runtime missing: ' + $EmbedDir)
  }
}
