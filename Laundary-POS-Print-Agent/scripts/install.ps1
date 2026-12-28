# Installs the Fold Fox Print Agent for the current Windows user:
#  - checks Node.js is installed
#  - adds a hidden auto-start entry to the user's Startup folder (no admin needed)
#  - starts the agent now and checks it responds
$ErrorActionPreference = 'Stop'
$agentDir = Split-Path -Parent $PSScriptRoot

Write-Host ''
Write-Host 'Fold Fox Print Agent - installer' -ForegroundColor Cyan
Write-Host "Folder: $agentDir"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host ''
  Write-Host 'Node.js is not installed.' -ForegroundColor Red
  Write-Host 'Install the LTS version from https://nodejs.org, then run this installer again.'
  exit 1
}
Write-Host "Node.js: $(& node --version)"

# Auto-start at logon via a Startup-folder shortcut
$startup = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startup 'Fold Fox Print Agent.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = "$env:WINDIR\System32\wscript.exe"
$shortcut.Arguments = '"' + (Join-Path $PSScriptRoot 'start-hidden.vbs') + '"'
$shortcut.WorkingDirectory = $agentDir
$shortcut.Description = 'Fold Fox Print Agent (receipt printing)'
$shortcut.Save()
Write-Host "Auto-start shortcut created: $shortcutPath"

# Restart if already running
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -like '*agent.js*' -and $_.CommandLine -like "*$agentDir*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Start-Process -FilePath "$env:WINDIR\System32\wscript.exe" -ArgumentList ('"' + (Join-Path $PSScriptRoot 'start-hidden.vbs') + '"')
Start-Sleep -Seconds 2

$port = 9311
$configPath = Join-Path $agentDir 'config.json'
if (Test-Path $configPath) {
  $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
  if ($cfg.port) { $port = $cfg.port }
}

try {
  $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 5
  Write-Host ''
  Write-Host "Agent is running on http://127.0.0.1:$port (v$($health.version))" -ForegroundColor Green
  Write-Host 'Printers found:'
  (Invoke-RestMethod -Uri "http://127.0.0.1:$port/printers" -TimeoutSec 15).printers |
    ForEach-Object { Write-Host ("  - " + $_.name + $(if ($_.isDefault) { '  (default)' } else { '' })) }
  Write-Host ''
  Write-Host 'Next: open the POS > Printer Settings, select the LQ-310 and click "Test print".'
} catch {
  Write-Host ''
  Write-Host 'The agent did not respond. Check agent.log in the agent folder.' -ForegroundColor Red
  exit 1
}
