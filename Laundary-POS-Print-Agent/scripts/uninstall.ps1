# Stops the Fold Fox Print Agent and removes its auto-start entry.
$ErrorActionPreference = 'Continue'
$agentDir = Split-Path -Parent $PSScriptRoot

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Startup')) 'Fold Fox Print Agent.lnk'
if (Test-Path $shortcutPath) {
  Remove-Item $shortcutPath -Force
  Write-Host 'Removed auto-start shortcut.'
}

Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like '*agent.js*' -and $_.CommandLine -like "*$agentDir*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "Stopped agent (PID $($_.ProcessId))." }

Write-Host 'Fold Fox Print Agent uninstalled. You can now delete this folder.'
