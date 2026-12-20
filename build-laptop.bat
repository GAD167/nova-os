@echo off
setlocal
set "ROOT=%~dp0"
echo [NOVA] Building production PWA bundle in web\dist...
cd /d "%ROOT%web"
call npm run build
if errorlevel 1 (
  echo [NOVA] Build failed!
  exit /b 1
)
echo [NOVA] Production build ready in web\dist. Run start-nova.bat to launch.
endlocal
