# Bring up the three Tencent services (tdai-*) that Memory Desk depends on.
#
# Design notes, all learned from this machine:
#   * Idempotent: existing network / volumes / containers are left alone, only gaps filled.
#   * Mount sources must be FILES. A directory at that path makes runc fail with
#     "error mounting ... to rootfs" and the container exits 127.
#   * TDAI_GATEWAY_API_KEY must stay empty: a non-empty value makes the panel and the
#     proxy fail with 401 because neither sends a matching bearer.
#   * Containers address each other by network alias (memory-core), never 127.0.0.1.
#   * PURE ASCII ON PURPOSE. Windows PowerShell 5.1 decodes a BOM-less script with the
#     ANSI code page; non-ASCII literals turn into mojibake and break the parser.
#
# Usage:
#   1. Copy docker-services.env.example to docker-services.env and fill the required keys
#   2. powershell -ExecutionPolicy Bypass -File remote-access\docker-services-setup.ps1
#   3. Add -WhatIf to print the docker commands without running them

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  # Empty by default: $PSScriptRoot is not populated inside a param() block in Windows
  # PowerShell 5.1, so the real defaults are resolved in the body.
  [string]$EnvFile,
  [string]$Network = 'tdai-memory-stack',
  [string]$RuntimeDir
)

$ErrorActionPreference = 'Stop'

$RemoteAccessDir = $PSScriptRoot
if (-not $RemoteAccessDir) { $RemoteAccessDir = Split-Path -Parent $MyInvocation.MyCommand.Path }
$RepoRoot = Split-Path $RemoteAccessDir -Parent
$DataRoot = Split-Path $RepoRoot -Parent
if (-not $EnvFile)    { $EnvFile = Join-Path $RepoRoot 'docker-services.env' }
if (-not $RuntimeDir) { $RuntimeDir = Join-Path $DataRoot 'tdbam-runtime' }

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "    $Message" -ForegroundColor Green }
function Write-Note([string]$Message) { Write-Host "    $Message" -ForegroundColor Yellow }

function Read-EnvFile([string]$Path) {
  if (-not (Test-Path $Path)) {
    throw "Config file not found: $Path. Copy docker-services.env.example and fill it in."
  }
  $map = @{}
  foreach ($line in Get-Content $Path) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    if ($i -lt 1) { continue }
    $map[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim()
  }
  return $map
}

function Require-Key($Map, [string]$Name) {
  if (-not $Map.ContainsKey($Name) -or -not $Map[$Name]) {
    throw "Config file is missing a required value: $Name"
  }
  return $Map[$Name]
}

function Test-Port([int]$Port) {
  $client = $null
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(600)) { return $false }
    $client.EndConnect($iar)
    return [bool]$client.Connected
  } catch { return $false }
  finally { if ($client) { try { $client.Close() } catch { } } }
}

function Invoke-Docker([string[]]$DockerArgs) {
  if ($PSCmdlet.ShouldProcess(('docker ' + ($DockerArgs -join ' ')), 'run')) {
    & docker @DockerArgs
    if ($LASTEXITCODE -ne 0) { throw "docker $($DockerArgs -join ' ') failed with exit $LASTEXITCODE" }
  }
}

# --- 0. Docker reachable -----------------------------------------------------
Write-Step 'Checking Docker'
& docker version --format '{{.Server.Version}}' 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Docker engine is not reachable. Start Docker Desktop and rerun.' }
Write-Ok ('engine ' + (& docker version --format '{{.Server.Version}}'))

# --- 0a. Registry reachability ----------------------------------------------
# The three tdai-* images are the official Tencent open-source releases, published on
# Docker Hub. Pulling them is the normal path; a failure here is a network condition, not
# a missing grant, so it is checked up front and reported with the measured workaround.
Write-Step 'Checking Docker Hub reachability'
$hubReachable = $false
try {
  $tcp = New-Object System.Net.Sockets.TcpClient
  $iar = $tcp.BeginConnect('registry-1.docker.io', 443, $null, $null)
  if ($iar.AsyncWaitHandle.WaitOne(5000)) { $tcp.EndConnect($iar); $hubReachable = [bool]$tcp.Connected }
  $tcp.Close()
} catch { $hubReachable = $false }

if ($hubReachable) {
  Write-Ok 'registry-1.docker.io reachable'
} else {
  Write-Note 'registry-1.docker.io is NOT reachable from this machine.'
  Write-Note 'These are public images, so this is the network, not a permission problem.'
  Write-Note 'Configure a mirror in Docker Desktop -> Settings -> Docker Engine:'
  Write-Note '  { "registry-mirrors": ["https://docker.1ms.run"] }'
  Write-Note 'Docker restarts itself after saving; then rerun this script.'
  Write-Note ''
  Write-Note 'Measured on 2026-12-02 (3 attempts each, with a control image):'
  Write-Note '  docker.1ms.run          serves all three agentmemory/* images (200, 2 platforms)'
  Write-Note '  docker.m.daocloud.io    returns 403 DENIED for agentmemory/* (do not use it here)'
  Write-Note '  xuanyuan.me / dockerproxy.net / the 163, baidu and ustc mirrors: unusable'
  Write-Note ''
  Write-Note 'To test any mirror yourself, always pull a control image first:'
  Write-Note '  docker pull hello-world                     # must succeed, else the mirror is broken'
  Write-Note '  docker pull agentmemory/memory-core:latest   # fails only here => namespace restriction'
  Write-Note 'If no mirror works, docs/docker-services.md section 1.3 lists the fallbacks.'
}

# --- 0b. Images: verify before touching containers --------------------------
# The three services cannot be built from this repository. core and proxy ship their own
# source inside the image, hub does not, so the remedy differs per image. Report it here
# rather than letting `docker run` fail with a message that hides the cause.
Write-Step 'Checking images'
# These are the official Tencent open-source images, published on Docker Hub (stated in
# the hub image's own /app/README.md). Pulling is the normal path; a failure is almost
# always the network, not a missing grant. The hints below reflect what each image ships,
# so a fallback can be chosen without guessing.
$imageHints = @{
  'agentmemory/memory-core:latest'  = 'official image -> docker pull; fallback: it ships /app/src + Dockerfile, so it can also be built'
  'agentmemory/memory-hub:latest'   = 'official image -> docker pull; fallback: it ships only dist/, so transfer the image as a tar'
  'agentmemory/memory-proxy:latest' = 'official image -> docker pull; fallback: it ships /app/src, build with the Dockerfile in docs/handoff-to-someone-else.md'
}
$missingImages = @()
foreach ($img in $imageHints.Keys) {
  & docker image inspect $img 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) {
    Write-Ok "present: $img"
  } else {
    $missingImages += $img
    Write-Note "MISSING: $img"
    Write-Note "         $($imageHints[$img])"
  }
}
if ($missingImages.Count -gt 0) {
  Write-Host ''
  Write-Host 'Trying to pull the missing images...' -ForegroundColor Cyan
  foreach ($img in $missingImages) {
    if ($PSCmdlet.ShouldProcess($img, 'docker pull')) {
      & docker pull $img
      if ($LASTEXITCODE -ne 0) {
        Write-Note "pull failed: $img"
      } else {
        Write-Ok "pulled: $img"
      }
    }
  }
  & docker image inspect $missingImages[0] 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw @'
Images are still missing after a pull attempt.
These are the official agentmemory/* images from Docker Hub, so this is almost certainly
the network: check Test-NetConnection registry-1.docker.io -Port 443, and if it is False,
configure a registry mirror in Docker Desktop -> Settings -> Docker Engine. Measured working
mirror (2026-12-02, verified against all three images): https://docker.1ms.run
Fallbacks (source build for core/proxy, tar transfer for hub) are in
remote-access/docs/docker-services.md section 1.3.
'@
  }
}

# --- 1. Configuration -------------------------------------------------------
Write-Step "Reading $EnvFile"
$cfg = Read-EnvFile $EnvFile
$llmBase  = Require-Key $cfg 'LLM_BASE_URL'
$llmKey   = Require-Key $cfg 'LLM_API_KEY'
$llmModel = Require-Key $cfg 'LLM_MODEL'
$knowledgeAuth = Require-Key $cfg 'KNOWLEDGE_AUTH_TOKEN'
$knowledgeKey  = Require-Key $cfg 'KNOWLEDGE_SERVICE_KEY'
if ($knowledgeAuth.Length -ne 55 -or $knowledgeKey.Length -ne 55) {
  Write-Note 'KNOWLEDGE_AUTH_TOKEN / KNOWLEDGE_SERVICE_KEY are not 55 chars; this machine uses 55.'
}
$llmMaxTokens = $cfg['LLM_MAX_TOKENS']
if (-not $llmMaxTokens) { $llmMaxTokens = '4096' }
Write-Ok "LLM=$llmModel base=$llmBase"

# --- 2. Mount sources: must be files, never directories ----------------------
Write-Step 'Preparing mount sources (must be files)'
$coreCfgDir  = Join-Path $RuntimeDir '.memory-core-config'
$proxyCfgDir = Join-Path $RuntimeDir '.proxy-config'
foreach ($d in @($coreCfgDir, $proxyCfgDir)) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
}
$coreCfg  = Join-Path $coreCfgDir 'tdai-gateway.yaml'
$proxyCfg = Join-Path $proxyCfgDir 'config.yaml'

$templates = @(
  @{ Target = $coreCfg;  Template = 'tdai-gateway.minimal.yaml' },
  @{ Target = $proxyCfg; Template = 'proxy-config.template.yaml' }
)
foreach ($item in $templates) {
  $target = $item.Target
  $template = Join-Path (Join-Path $RemoteAccessDir 'templates') $item.Template
  if ((Test-Path $target) -and (Test-Path $target -PathType Container)) {
    $children = @(Get-ChildItem $target -Force -ErrorAction SilentlyContinue)
    if ($children.Count -gt 0) { throw "$target is a non-empty directory; inspect it by hand." }
    Remove-Item $target -Force
    Write-Note "removed stray directory at $target"
  }
  if (-not (Test-Path $target)) {
    Copy-Item $template $target
    Write-Ok ("created " + (Split-Path $target -Leaf))
  } else {
    Write-Ok ((Split-Path $target -Leaf) + ' already exists, kept as is')
  }
}

# The proxy template carries placeholders; leaving them in place stops proxy from booting.
$proxyText = Get-Content $proxyCfg -Raw
if ($proxyText.Contains('${LLM_API_KEY}') -or $proxyText.Contains('${LLM_BASE_URL}')) {
  $proxyText = $proxyText.Replace('${LLM_API_KEY}', $llmKey).Replace('${LLM_BASE_URL}', $llmBase)
  if ($PSCmdlet.ShouldProcess($proxyCfg, 'write resolved LLM credentials')) {
    Set-Content -Path $proxyCfg -Value $proxyText -NoNewline -Encoding UTF8
  }
  Write-Ok 'proxy config resolved with the LLM endpoint and key'
} else {
  Write-Ok 'proxy config already carries concrete values, not rewritten'
}

# --- 3. Network -------------------------------------------------------------
Write-Step "Network $Network"
$existingNet = & docker network ls --filter "name=^$Network$" --format '{{.Name}}'
if ($existingNet -eq $Network) {
  Write-Ok 'already exists'
} else {
  Invoke-Docker @('network', 'create', $Network, '--subnet', '172.18.0.0/16')
  Write-Ok 'created'
}

# --- 4. core ----------------------------------------------------------------
Write-Step 'tdai-memory-core (8420)'
$hasCore = (& docker ps -a --filter 'name=^tdai-memory-core$' --format '{{.Names}}') -eq 'tdai-memory-core'
if ($hasCore) {
  Write-Ok 'container exists, kept (docker rm -f tdai-memory-core to rebuild)'
} else {
  Invoke-Docker @(
    'run','-d','--name','tdai-memory-core',
    '--network',$Network,'--network-alias','memory-core',
    '--restart','unless-stopped',
    '-p','127.0.0.1:8420:8420',
    '-e','TDAI_GATEWAY_PORT=8420',
    '-e','TDAI_GATEWAY_HOST=0.0.0.0',
    '-e','TDAI_GATEWAY_API_KEY=',
    '-e','TDAI_DATA_DIR=/data/tdai-memory',
    '-e','STORE_MODE=sqlite',
    '-e','TDAI_GATEWAY_CONFIG=/data/config/tdai-gateway.yaml',
    '-e','NODE_OPTIONS=--max-old-space-size=1536',
    '-v','tdai-memory-core-data:/data/tdai-memory',
    '-v',"${coreCfg}:/data/config/tdai-gateway.yaml:ro",
    'agentmemory/memory-core:latest'
  )
  Write-Ok 'started'
}

# --- 5. hub -----------------------------------------------------------------
Write-Step 'tdai-memory-hub (8125 / 8424)'
$hasHub = (& docker ps -a --filter 'name=^tdai-memory-hub$' --format '{{.Names}}') -eq 'tdai-memory-hub'
if ($hasHub) {
  Write-Ok 'container exists, kept'
} else {
  Invoke-Docker @(
    'run','-d','--name','tdai-memory-hub',
    '--network',$Network,'--network-alias','memory-hub',
    '--restart','unless-stopped',
    '-p','127.0.0.1:8125:8125','-p','127.0.0.1:8424:8424',
    '-e','PANEL_PORT=8125','-e','KNOWLEDGE_PORT=8424',
    '-e','REMOTE_INSTANCE_ID=default','-e','REMOTE_INSTANCE_NAME=default',
    '-e','REMOTE_INSTANCE_URL=http://memory-core:8420',
    '-e','REMOTE_INSTANCE_PROXY_URL=http://127.0.0.1:8096',
    '-e','KNOWLEDGE_PUBLIC_BASE_URL=http://host.docker.internal:8424/v3',
    '-e','KNOWLEDGE_DATA_DIR=/data/knowledge',
    '-e','KNOWLEDGE_DB_PATH=/data/knowledge/knowledge.db',
    '-e',"KNOWLEDGE_AUTH_TOKEN=$knowledgeAuth",
    '-e',"KNOWLEDGE_SERVICE_KEY=$knowledgeKey",
    '-e','KNOWLEDGE_LLM_BINDING_SYNC=0',
    '-e','LLM_MODE=custom','-e','LLM_PROVIDER=custom','-e','LLM_PROTOCOL=openai',
    '-e',"LLM_BASE_URL=$llmBase",
    '-e',"LLM_API_KEY=$llmKey",
    '-e',"LLM_MODEL=$llmModel",
    '-e',"LLM_MAX_TOKENS=$llmMaxTokens",
    '-e','LLM_TIMEOUT_MS=1200000',
    '-v','tdai-panel-data:/data/knowledge',
    'agentmemory/memory-hub:latest'
  )
  Write-Ok 'started'
}

# --- 6. proxy ---------------------------------------------------------------
Write-Step 'tdai-proxy (8096)'
$hasProxy = (& docker ps -a --filter 'name=^tdai-proxy$' --format '{{.Names}}') -eq 'tdai-proxy'
if ($hasProxy) {
  Write-Ok 'container exists, kept'
} else {
  Invoke-Docker @(
    'run','-d','--name','tdai-proxy',
    '--network',$Network,'--network-alias','proxy',
    '--restart','unless-stopped',
    '-p','127.0.0.1:8096:8096',
    '-e','PROXY_DATA_DIR=/data/proxy-state',
    '-e','PROXY_DB_PATH=/data/tdai-memory-proxy/proxy.db',
    '-e','NODE_OPTIONS=--max-old-space-size=1536',
    '-v','tdai-proxy-state:/data/proxy-state',
    '-v',"${proxyCfg}:/data/config.yaml:ro",
    'agentmemory/memory-proxy:latest'
  )
  Write-Ok 'started'
}

# --- 7. Wait for ports ------------------------------------------------------
Write-Step 'Waiting for endpoints (up to 90s)'
$deadline = (Get-Date).AddSeconds(90)
foreach ($port in 8420, 8096, 8125, 8424) {
  while ((Get-Date) -lt $deadline -and -not (Test-Port $port)) { Start-Sleep -Milliseconds 700 }
  if (Test-Port $port) { Write-Ok "port $port ready" } else { Write-Note "port $port NOT ready" }
}

# --- 8. Acceptance ----------------------------------------------------------
Write-Step 'Acceptance'
$allUp = $true
foreach ($c in 'tdai-memory-core', 'tdai-memory-hub', 'tdai-proxy') {
  $line = (& docker ps --filter "name=^$c$" --format '{{.Names}} | {{.Status}}')
  if (-not $line) { $allUp = $false; Write-Note "$c is not running" } else { Write-Ok $line }
}

try {
  $health = Invoke-RestMethod 'http://127.0.0.1:8420/health' -TimeoutSec 15
  Write-Ok ("core status={0} vectorStore={1} embeddingService={2}" -f `
    $health.status, $health.stores.vectorStore, $health.stores.embeddingService)
} catch {
  $allUp = $false
  Write-Note "core /health failed: $($_.Exception.Message)"
}

try {
  $proxyLog = (& docker logs tdai-proxy 2>&1 | Select-String 'sessionInit|injection' | Select-Object -Last 1)
  if ($proxyLog -and $proxyLog.Line -match 'injection":"disabled') {
    Write-Note 'proxy started with injection disabled: its config.yaml is missing the injection section'
  } elseif ($proxyLog) {
    Write-Ok 'proxy reports injection enabled'
  }
} catch { }

Write-Host ''
if ($allUp) {
  Write-Host 'Done. Next steps:' -ForegroundColor Green
  Write-Host '  node server.mjs --data-dir data --port 8436' -ForegroundColor Gray
  Write-Host '  then open http://127.0.0.1:8436, log in and connect a project' -ForegroundColor Gray
  Write-Host '  semantic search: remote-access/embed-server/README.md' -ForegroundColor Gray
  Write-Host '  full checklist:  docs/new-machine-setup.md' -ForegroundColor Gray
} else {
  Write-Host 'Some steps failed. See the yellow notes above and docs/docker-services.md (Known pitfalls).' -ForegroundColor Yellow
  exit 1
}
