# Starts the Playlist Scope engine hidden, in phone mode, and restarts it if it stops.
# Run at logon by the scheduled task "Playlist Scope engine" (made by engine/install-autostart.ps1).
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314\python.exe'
if (-not (Test-Path $py)) { $py = 'python' }
$log = Join-Path $env:LOCALAPPDATA 'PlaylistScope\engine.log'
$env:PS_LAN = '1'
$env:PYTHONIOENCODING = 'utf-8'
while ($true) {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:8775/api/engine/health' | Out-Null; Start-Sleep 30; continue } catch {}
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
  Add-Content $log "---- start $(Get-Date -Format s)"
  $p = Start-Process -FilePath $py -ArgumentList '-u', 'engine\server.py' -WorkingDirectory $root -WindowStyle Hidden `
       -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err" -PassThru
  $p.WaitForExit()
  Get-Content "$log.out", "$log.err" -Tail 40 | Add-Content $log
  Start-Sleep 5
}
