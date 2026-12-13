@echo off
rem Dev launcher (ASCII only: cmd chokes on UTF-8 inside .bat files)
setlocal
set "HERE=%~dp0"
rem DSH/Electron hosts export this; it would turn electron.exe into plain node
set "ELECTRON_RUN_AS_NODE="
set "EXE=%HERE%node_modules\electron\dist\electron.exe"
set "UD=%HERE%\.profile"

if not exist "%EXE%" (
  echo [ERROR] Electron runtime not found:
  echo   %EXE%
  echo Run "pnpm install" first.
  pause
  exit /b 1
)

if not exist "%UD%" mkdir "%UD%"
rem --no-sandbox is required on Windows 11 build 26200 (Chromium sandbox fails to init)
start "" "%EXE%" --no-sandbox --user-data-dir="%UD%" "%HERE%."
exit /b 0
