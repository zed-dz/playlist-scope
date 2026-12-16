@echo off
rem Playlist Scope launcher: starts the local engine (downloads, Whisper, Studio) and opens the app.
setlocal
cd /d "%~dp0"
set "URL=http://127.0.0.1:8775"

rem Already running? Just open the app.
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 '%URL%/api/engine/health' | Out-Null; exit 0 } catch { exit 1 }"
if %errorlevel%==0 goto open

set "PY=python"
if exist "%LOCALAPPDATA%\Programs\Python\Python314\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\Python314\python.exe"

rem Phone mode: phones on the same Wi-Fi can open the app with the secret link (Settings shows a QR code).
set "PS_LAN=1"
echo Starting the Playlist Scope engine...
start "Playlist Scope engine" /min "%PY%" -u engine\server.py

rem Wait up to 30 s for the engine to answer.
powershell -NoProfile -Command "for ($i=0; $i -lt 60; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%/api/engine/health' | Out-Null; exit 0 } catch { Start-Sleep -Milliseconds 500 } }; exit 1"
if not %errorlevel%==0 (
  echo The engine did not start. Open the "Playlist Scope engine" window to see the error.
  echo First time? Run:  "%PY%" -m pip install -r engine\requirements.txt
  pause
  exit /b 1
)

:open
start "" "%URL%"
endlocal
