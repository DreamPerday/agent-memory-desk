# Shared helpers for the memory-desk / EasyTier remote-access scripts.
# Dot-source this file; it defines functions only and runs nothing on load.
#
# Safety rules enforced here:
#   * Only the bytes "true"/"false" are ever written to a Boolean parameter,
#     so 'false' is never interpreted as a value by switch-typed parameters.
#   * Network credentials are never echoed. Only a length is reported.
#   * Every failure path throws a plain-language reason.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# Official EasyTier project and release locations. Nothing here is downloaded
# automatically: the operator downloads, verifies, and unpacks by hand.
$script:EasyTierRepo = 'https://github.com/EasyTier/EasyTier'
$script:EasyTierReleases = 'https://github.com/EasyTier/EasyTier/releases'
$script:EasyTierDocs = 'https://easytier.cn/guide/download.html'
$script:EasyTierCliDocs = 'https://easytier.cn/guide/installation.html'

function Write-Step {
  param([Parameter(Mandatory)][string]$Message)
  Write-Host ("[easytier] " + $Message)
}

function Write-Fail {
  # Prints a single, explicit reason and terminates the script with exit code 1.
  param([Parameter(Mandatory)][string]$Reason, [string]$Hint)
  [Console]::Error.WriteLine("[easytier] FAILED: " + $Reason)
  if ($Hint) { [Console]::Error.WriteLine("[easytier] hint:   " + $Hint) }
  exit 1
}

function Get-EasyTierTool {
  # Locate easytier-core / easytier-cli. -ExeDir wins, then PATH.
  # Returns the resolved path, or $null when not found.
  param(
    [Parameter(Mandatory)][ValidateSet('easytier-core', 'easytier-cli')][string]$Name,
    [string]$ExeDir
  )
  $fileName = $Name + '.exe'
  if ($ExeDir) {
    $candidate = Join-Path $ExeDir $fileName
    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
      return (Resolve-Path -LiteralPath $candidate).ProviderPath
    }
    return $null
  }
  $cmd = Get-Command $fileName -CommandType Application -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Assert-EasyTierTools {
  # Fails fast with download instructions when the CLIs are missing.
  param([string]$ExeDir)
  $core = Get-EasyTierTool -Name 'easytier-core' -ExeDir $ExeDir
  $cli = Get-EasyTierTool -Name 'easytier-cli' -ExeDir $ExeDir
  if (-not $core) {
    Write-Fail -Reason ("easytier-core not found" + $(if ($ExeDir) { " in " + $ExeDir } else { ' on PATH' }) + '.') `
      -Hint ("Download the official CLI archive from " + $script:EasyTierReleases + " (index: " + $script:EasyTierDocs + "). " +
        'Verify the SHA-256 against the release notes, unpack, then re-run with -ExeDir <unpacked folder>. ' +
        'This script never downloads or installs binaries by itself.')
  }
  if (-not $cli) {
    Write-Fail -Reason ("easytier-cli not found" + $(if ($ExeDir) { " in " + $ExeDir } else { ' on PATH' }) + '.') `
      -Hint 'The official CLI archive ships easytier-core, easytier-cli, easytier-web and easytier-web-embed together; unpack all four.'
  }
  return [pscustomobject]@{ Core = $core; Cli = $cli }
}

function Assert-EnvNonEmpty {
  # Reads a required value from the environment. Never prints the value.
  param(
    [Parameter(Mandatory)][string]$Name,
    [string]$Explain
  )
  $value = [Environment]::GetEnvironmentVariable($Name)
  if ([string]::IsNullOrWhiteSpace($value)) {
    Write-Fail -Reason ($Name + ' is not set (or is empty) in this shell.') -Hint $Explain
  }
  return $value
}

function Get-EnvAny {
  # Resolve a setting from the first environment variable that is non-empty.
  # Accepts several names so both naming conventions work. Never prints it.
  param([Parameter(Mandatory)][string[]]$Names)
  foreach ($n in $Names) {
    if ([string]::IsNullOrWhiteSpace($n)) { continue }
    $v = [Environment]::GetEnvironmentVariable($n)
    if (-not [string]::IsNullOrWhiteSpace($v)) { return $v }
  }
  return ''
}

function Assert-Ipv4Literal {
  # EasyTier's port-forward and -i options need a literal IPv4, never a hostname.
  param([Parameter(Mandatory)][string]$Value, [Parameter(Mandatory)][string]$Label)
  $parsed = $null
  $octets = $Value.Split('.')
  $ok = $octets.Count -eq 4
  if ($ok) {
    foreach ($o in $octets) {
      $n = 0
      if (-not [int]::TryParse($o, [ref]$n) -or $n -lt 0 -or $n -gt 255 -or $o -match '^\s|\s$' -or $o -match '^0\d') { $ok = $false; break }
    }
  }
  if (-not $ok) { Write-Fail -Reason ($Label + ' must be a literal IPv4 address, e.g. 10.144.144.1. Got an invalid value.') }
  return $Value
}

function Assert-TcpPort {
  param([Parameter(Mandatory)][int]$Port, [Parameter(Mandatory)][string]$Label)
  if ($Port -lt 1 -or $Port -gt 65535) { Write-Fail -Reason ($Label + ' must be an integer from 1 to 65535.') }
  return $Port
}

function Assert-LoopbackMappedListener {
  # Guard against the one configuration that would expose the app on every
  # interface: a TUN device mapped straight onto 0.0.0.0.
  param([AllowEmptyString()][string]$MappedListener)
  if (-not $MappedListener) { return '' }
  if ($MappedListener -match '^(?i)[a-z]+://(\[::\]|0\.0\.0\.0):\d+/?$') {
    Write-Fail -Reason ('-MappedListener ' + $MappedListener + ' publishes the tunnel endpoint on all interfaces.') `
      -Hint 'Bind the mapped listener to the specific upstream/WAN address instead. Public exposure of the tunnel is never done automatically.'
  }
  return $MappedListener
}

function Test-LoopbackListener {
  # Every IPv4 address this host would answer the app on must be loopback.
  param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$NetstatLines, [Parameter(Mandatory)][int]$Port)
  # netstat output columns: Proto  Local Address  Foreign Address  State  PID
  $pattern = ':' + [regex]::Escape([string]$Port) + '$'
  $hits = @()
  foreach ($line in $NetstatLines) {
    if (-not $line) { continue }
    $cols = ($line.Trim() -split '\s+')
    if ($cols.Count -lt 2) { continue }
    if ($cols[1] -match $pattern) { $hits += $cols[1] }
  }
  if ($hits.Count -eq 0) {
    return [pscustomobject]@{ Listening = $false; LoopbackOnly = $true; Addresses = @() }
  }
  $suffixLength = 1 + ([string]$Port).Length
  $bad = @()
  foreach ($addr in $hits) {
    $hostPart = $addr.Substring(0, $addr.Length - $suffixLength)
    $hostPart = $hostPart.Trim('[', ']')
    if ($hostPart -notin @('127.0.0.1', '127.0.0.2', '::1')) { $bad += $addr }
  }
  return [pscustomobject]@{ Listening = $true; LoopbackOnly = ($bad.Count -eq 0); Addresses = $hits }
}

function Read-FirstToken {
  # Inspects a token file WITHOUT returning its content. Only the length and
  # whether it matches the mcp-server.mjs format (exactly 64 lowercase hex
  # characters, i.e. 32 random bytes) leave this function, so the value can
  # never be printed or logged by a caller.
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    return [pscustomobject]@{ Exists = $false; Length = 0; IsHex64 = $false }
  }
  $bytes = [System.IO.File]::ReadAllBytes($Path)
  $text = [System.Text.Encoding]::UTF8.GetString($bytes).Trim()
  return [pscustomobject]@{
    Exists  = $true
    Length  = $text.Length
    IsHex64 = [bool]($text -cmatch '^[a-f0-9]{64}$')
  }
}

function Invoke-Captured {
  # Runs a native command, captures stdout, and returns { ExitCode; Lines }.
  # Callers must never print a captured block that could contain a secret.
  # $LASTEXITCODE is reset first so a stale value from an earlier call can
  # never be mistaken for this command's result.
  #
  # A non-zero ExitCode is a real verdict. ExitCode 0 is NOT proof of success:
  # if the executable never ran (e.g. a launcher shim or a blocked image),
  # PowerShell can report 0. Callers must therefore also check that the
  # expected output was actually produced.
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [string[]]$Arguments = @()
  )
  $global:LASTEXITCODE = 0
  # Swallow the native command's stderr into the captured buffer without
  # letting PowerShell raise it as a terminating error; the caller decides.
  $ErrorActionPreference = 'Continue'
  $out = & $FilePath @Arguments 2>&1
  $code = $LASTEXITCODE
  $lines = @()
  foreach ($item in @($out)) { $lines += [string]$item }
  return [pscustomobject]@{ ExitCode = $code; Lines = $lines }
}

function Test-VersionOutput {
  # True only when the captured output actually looks like a version report.
  # Guards against exit code 0 from a command that produced no real output.
  param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Lines)
  $text = (@($Lines) -join ' ')
  # Expect a version token, e.g. "easytier-core 2.6.4" or just "2.6.4".
  return ($text -match '(?i)(easytier|^\s*v?)\s*\d+\.\d+')
}
