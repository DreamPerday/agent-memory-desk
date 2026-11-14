#Requires -Version 5.1
<#
.SYNOPSIS
  Detect (and verify) an EasyTier CLI installation. Never installs anything.

.DESCRIPTION
  Checks that easytier-core and easytier-cli are usable, prints their versions,
  and prints the official download location plus the integrity checks the
  operator must perform by hand. If the tools are missing or unusable the
  script fails with a single explicit reason (exit code 1).

  This script deliberately does NOT download, unpack, or install EasyTier:
  pulling an unknown binary from a mirror and running it would be an
  unreviewed code-execution path. Install from the official release archives.

.PARAMETER ExeDir
  Folder holding the unpacked EasyTier CLI binaries. When omitted, PATH is used.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\remote-access\install-easytier.ps1 -ExeDir 'C:\Tools\easytier-windows-x86_64-v2.6.4'
#>
[CmdletBinding()]
param(
  [string]$ExeDir
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_common.ps1')

Write-Step 'memory-desk remote access: EasyTier installation check (read-only)'

function Show-DownloadInstructions {
  param([Parameter(Mandatory)][string]$Why)
  Write-Host ''
  Write-Host ('  ' + $Why)
  Write-Host ''
  Write-Host '  Official download pages:'
  Write-Host ('    * Release assets : ' + $script:EasyTierReleases)
  Write-Host ('    * Download index : ' + $script:EasyTierDocs)
  Write-Host ('    * CLI install doc: ' + $script:EasyTierCliDocs)
  Write-Host ''
  Write-Host '  Steps (do these yourself; this script performs none of them):'
  Write-Host '    1. Download the Windows CLI archive for this CPU architecture, e.g.'
  Write-Host '         easytier-windows-x86_64-v<version>.zip'
  Write-Host '       from the official GitHub release page only.'
  Write-Host '    2. Verify integrity BEFORE running anything:'
  Write-Host '         - prefer a release that publishes a SHA-256 or signature;'
  Write-Host '         - otherwise compare against the digest published with that release;'
  Write-Host '         - refuse the file if no official digest is published for it.'
  Write-Host '       PowerShell: Get-FileHash -Algorithm SHA256 .\easytier-windows-x86_64-v<version>.zip'
  Write-Host '    3. Unpack to a folder you control, e.g. C:\Tools\easytier\ .'
  Write-Host '       The archive contains easytier-core, easytier-cli, easytier-web'
  Write-Host '       and easytier-web-embed. Only core+cli are needed here.'
  Write-Host '    4. Re-run this check:'
  Write-Host '         -ExeDir C:\Tools\easytier'
  Write-Host ''
  Write-Host '  Do not use unofficial "one-click" mirrors, and do not run an'
  Write-Host '  archive whose digest you have not checked.'
}

$tools = $null
$core = Get-EasyTierTool -Name 'easytier-core' -ExeDir $ExeDir
$cli = Get-EasyTierTool -Name 'easytier-cli' -ExeDir $ExeDir

if (-not $core -or -not $cli) {
  $missing = @()
  if (-not $core) { $missing += 'easytier-core' }
  if (-not $cli) { $missing += 'easytier-cli' }
  $where = if ($ExeDir) { 'in ' + $ExeDir } else { 'on PATH' }
  Show-DownloadInstructions -Why ('Missing ' + ($missing -join ' and ') + ' ' + $where + '.')
  Write-Fail -Reason ('EasyTier CLI not installed: ' + ($missing -join ', ')) `
    -Hint 'Follow the official download and SHA-256 verification steps printed above, then re-run this script.'
}

$tools = [pscustomobject]@{ Core = $core; Cli = $cli }
Write-Step ('easytier-core : ' + $tools.Core)
Write-Step ('easytier-cli  : ' + $tools.Cli)

# Version probes: prove the binaries actually execute on this machine.
# Exit code 0 alone is not proof, so the output must also look like a version.
$coreVersion = Invoke-Captured -FilePath $tools.Core -Arguments @('--version')
if ($coreVersion.ExitCode -ne 0 -or -not (Test-VersionOutput -Lines $coreVersion.Lines)) {
  Write-Fail -Reason ('easytier-core at ' + $tools.Core + ' did not report a version (exit ' + $coreVersion.ExitCode + ').') `
    -Hint 'Possibly the wrong CPU architecture, a blocked/quarantined file, a launcher shim instead of the real binary, or a truncated download. Re-download and re-verify the SHA-256.'
}
$cliVersion = Invoke-Captured -FilePath $tools.Cli -Arguments @('--version')
if ($cliVersion.ExitCode -ne 0 -or -not (Test-VersionOutput -Lines $cliVersion.Lines)) {
  Write-Fail -Reason ('easytier-cli at ' + $tools.Cli + ' did not report a version (exit ' + $cliVersion.ExitCode + ').') `
    -Hint 'Re-download the official archive and re-verify its SHA-256.'
}

Write-Step ('version (core): ' + ($coreVersion.Lines -join ' ').Trim())
Write-Step ('version (cli) : ' + ($cliVersion.Lines -join ' ').Trim())

# A running core owns a local RPC portal; easytier-cli needs it for live checks.
Write-Step 'Checking whether an EasyTier instance is already running (local RPC portal)...'
$peerProbe = Invoke-Captured -FilePath $tools.Cli -Arguments @('peer')
if ($peerProbe.ExitCode -eq 0) {
  Write-Step 'An EasyTier instance is reachable; the core is already running.'
} else {
  Write-Host ''
  Write-Host '  Note: no running EasyTier instance answered easytier-cli.'
  Write-Host '  That is expected before you start one. After starting the host or'
  Write-Host '  client script, "easytier-cli peer" / "route" / "node" must succeed.'
}

Write-Host ''
Write-Step 'OK: EasyTier CLI present, executable, and reported a version.'
Write-Step 'Next: run start-host-easytier.ps1 on the host, or join-client-easytier.ps1 on the remote PC.'
exit 0
