$ErrorActionPreference = 'Stop'
$log = Join-Path $PSScriptRoot 'verification\restart-dsh.log'
"[$(Get-Date -Format o)] request restart" | Out-File -FilePath $log -Append -Encoding utf8
# Stop every DSH Desktop process for this user, then relaunch the installed app.
$procs = Get-Process | Where-Object { $_.ProcessName -eq 'DSH Desktop' }
foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { "[$(Get-Date -Format o)] stop $($p.Id) failed: $($_.Exception.Message)" | Out-File -FilePath $log -Append -Encoding utf8 } }
Start-Sleep -Seconds 4
$exe = 'D:\应用软件\DeepSeek Harness\DSH Desktop\DSH Desktop.exe'
if (-not (Test-Path -LiteralPath $exe)) { $exe = (Get-ChildItem 'D:\应用软件\DeepSeek Harness' -Filter '*.exe' -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*DSH*' } | Select-Object -First 1).FullName }
"[$(Get-Date -Format o)] relaunching $exe" | Out-File -FilePath $log -Append -Encoding utf8
if ($exe) { Start-Process -FilePath $exe }
"[$(Get-Date -Format o)] done" | Out-File -FilePath $log -Append -Encoding utf8
