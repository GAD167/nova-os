@echo off
setlocal EnableDelayedExpansion
set "ROOT=%~dp0"
set "COMP=%ROOT%companion-win"
set "HEALTH_URL=http://127.0.0.1:8765/health"

REM Pick companion venv Python if available, else system py/python
if exist "%COMP%\.venv\Scripts\python.exe" (
  set "PY=%COMP%\.venv\Scripts\python.exe"
) else (
  set "PY=py -3.11"
)

REM Start companion-win server only if not already responding
curl -sf "%HEALTH_URL%" >nul 2>&1
if errorlevel 1 (
  echo [NOVA] Starting local companion server on 127.0.0.1:8765...
  start "NOVA Companion" /min cmd /c "cd /d "%COMP%" && %PY% server.py >> nova-companion.log 2>&1"
)

REM Wait up to ~20s for /health to return 200
set /a TRIES=0
:WAIT_HEALTH
curl -sf "%HEALTH_URL%" >nul 2>&1
if not errorlevel 1 goto LAUNCH_APP
set /a TRIES+=1
if %TRIES% GEQ 20 (
  echo [NOVA] Warning: companion server did not respond yet. Opening browser anyway...
  goto LAUNCH_APP
)
timeout /t 1 /nobreak >nul
goto WAIT_HEALTH

:LAUNCH_APP
REM Launch Edge or Chrome in frameless standalone desktop app mode
set "APP_URL=http://127.0.0.1:8765"
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%APP_URL% --window-size=1280,820
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=%APP_URL% --window-size=1280,820
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%APP_URL% --window-size=1280,820
) else (
  start "" "%APP_URL%"
)
endlocal
