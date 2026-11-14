Start-Sleep -Seconds 2
Get-Process -Name 'DSH Desktop' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 5
Start-Process -FilePath 'D:\应用软件\DeepSeek Harness\DSH Desktop\DSH Desktop.exe'
