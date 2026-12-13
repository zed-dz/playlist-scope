# Builds the web app OUTSIDE the project folder and installs it where the engine serves it.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1
param(
  [string]$BuildDir = "$env:LOCALAPPDATA\PlaylistScope\build",
  [string]$AppDir   = "$env:LOCALAPPDATA\PlaylistScope\app"
)
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot

New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
# Copy sources only (no node_modules, dist, engine, git).
robocopy $src $BuildDir /MIR /XD node_modules dist engine .git "Fetch Youtube" /XF "*.log" /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }

Push-Location $BuildDir
try {
  npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
  npx vite build --outDir dist
  if ($LASTEXITCODE -ne 0) { throw "vite build failed ($LASTEXITCODE)" }
} finally { Pop-Location }
if (-not (Test-Path "$BuildDir\dist\index.html")) { throw "Build produced no dist\index.html; the current app was left in place." }

# Swap in the new build, keep one previous copy, remove older ones.
Get-ChildItem -Directory -Path (Split-Path $AppDir) -Filter "$(Split-Path $AppDir -Leaf).old-*" -ErrorAction SilentlyContinue |
  Remove-Item -Recurse -Force
if (Test-Path $AppDir) { Rename-Item $AppDir "$AppDir.old-$(Get-Date -Format yyyyMMddHHmmss)" }
Copy-Item -Recurse "$BuildDir\dist" $AppDir
Write-Host "Installed to $AppDir. Reload http://127.0.0.1:8775"
