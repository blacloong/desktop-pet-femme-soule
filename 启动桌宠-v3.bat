@echo off
rem Desktop Pet v3 dev launcher (ASCII only: cmd chokes on UTF-8 inside .bat files)
setlocal
set "HERE=%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "EXE=%HERE%node_modules\electron\dist\electron.exe"
set "UD=%HERE%\.profile"

if not exist "%EXE%" (
  echo [ERROR] Electron runtime not found:
  echo   %EXE%
  pause
  exit /b 1
)

if not exist "%UD%" mkdir "%UD%"
start "" "%EXE%" --no-sandbox --user-data-dir="%UD%" "%HERE%."
exit /b 0
