param([int]$Port=8436)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $MyInvocation.MyCommand.Path
$nodeCommand=Get-Command node -ErrorAction SilentlyContinue
$nodePath=if($nodeCommand){$nodeCommand.Source}else{Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-plugin-desktop-primary-runtime\dependencies\node\bin\node.exe'}
if(-not (Test-Path -LiteralPath $nodePath)){Write-Host 'Please install Node.js 24 LTS, then open Start Memory Desk.cmd again.';Read-Host 'Press Enter';exit 1}
$major=& $nodePath -p 'process.versions.node.split(".")[0]'
if([int]$major -lt 24){throw 'Node.js 24 or newer is required.'}
$url='http://127.0.0.1:'+$Port
$running=$false
try{$r=Invoke-RestMethod -Uri ($url+'/health') -TimeoutSec 2 -Proxy $null;$running=$r.application -eq 'Memory Desk'}catch{}
Start-Process $url
if($running){Write-Host ('Memory Desk is already running: '+$url);exit 0}
& $nodePath (Join-Path $taskRoot 'server.mjs') --port $Port --data-dir (Join-Path $taskRoot 'data')
exit $LASTEXITCODE
