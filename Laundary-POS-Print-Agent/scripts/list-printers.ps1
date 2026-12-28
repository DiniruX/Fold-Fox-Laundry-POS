# Lists installed printers as JSON: [{ "Name": "...", "Default": true|false }]
$ErrorActionPreference = 'Stop'
$printers = @(Get-CimInstance -ClassName Win32_Printer | Select-Object Name, Default)
if ($printers.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $printers -Compress }
