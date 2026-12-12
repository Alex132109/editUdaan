@echo off
setlocal
cd /d "%~dp0.."

rem LiveGrid auto-start launcher. Keeps the bridge (4700), editor (5173)
rem and preview proxy (4848) running in the background.
rem If the bridge port is already listening, do nothing.

if not exist "%LOCALAPPDATA%\LiveGrid" mkdir "%LOCALAPPDATA%\LiveGrid"
set LOG="%LOCALAPPDATA%\LiveGrid\server.log"

netstat -an | findstr /C:":4700 " | findstr /I "LISTENING" >nul
if not errorlevel 1 exit /b 0

if not exist node_modules (
  echo [%DATE% %TIME%] installing dependencies >> %LOG%
  call npm install --no-audit --no-fund >> %LOG% 2>&1
)

echo [%DATE% %TIME%] starting LiveGrid >> %LOG%
call npm run dev >> %LOG% 2>&1
