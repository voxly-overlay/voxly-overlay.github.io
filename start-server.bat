@echo off
setlocal EnableExtensions
chcp 65001 >nul
title RobloxChat Server

rem Always run relative to the folder containing this .bat file.
cd /d "%~dp0"

set "SERVER_DIR=%~dp0server"
set "RESTART_DELAY=5"
set "npm_config_update_notifier=false"

echo ============================================================
echo   RobloxChat Server   [manual / troubleshooting mode]
echo   Server folder: %SERVER_DIR%
echo ------------------------------------------------------------
echo   Normal launch: Voxly-Server-Admin.exe (desktop panel).
echo   Use this .bat only if the panel fails or you need raw
echo   node output in the console.
echo ============================================================
echo.

where node.exe >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH.
  echo Install Node.js LTS from https://nodejs.org and run this file again.
  echo.
  pause
  exit /b 1
)

where npm.cmd >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm.cmd was not found in PATH. Reinstall Node.js LTS.
  echo.
  pause
  exit /b 1
)

if not exist "%SERVER_DIR%\package.json" (
  echo [ERROR] Missing file: "%SERVER_DIR%\package.json"
  echo Check the RobloxChat project structure.
  echo.
  pause
  exit /b 1
)

if not exist "%SERVER_DIR%\node_modules" (
  echo [SETUP] Dependencies are not installed. Running npm install...
  echo.
  pushd "%SERVER_DIR%"
  call npm.cmd install
  set "INSTALL_CODE=%ERRORLEVEL%"
  popd
  if not "%INSTALL_CODE%"=="0" (
    echo.
    echo [ERROR] npm install failed. Exit code: %INSTALL_CODE%
    pause
    exit /b 1
  )
  echo.
)

:server_loop

rem Voxly-Server-Admin.exe owns the server and restarts it itself. A second
rem console copy only creates confusion, so stop early when the panel is up.
rem NOTE: use findstr, not find - Git/MSYS "find.exe" shadows the Windows one.
tasklist /FI "IMAGENAME eq Voxly-Server-Admin.exe" 2>nul | "%SystemRoot%\System32\findstr.exe" /I /C:"Voxly-Server-Admin.exe" >nul
if not errorlevel 1 (
  echo [INFO] Voxly-Server-Admin.exe is already running.
  echo        It keeps the server on port 3000 and restarts it on crash.
  echo.
  echo        Open the admin panel in that window or at:
  echo        http://localhost:3000/admin
  echo.
  echo        Nothing to do here. To use this .bat, close the panel first.
  echo.
  pause
  endlocal
  exit /b 0
)

rem Port 3000 may already be served by an instance started earlier (or by a
rem second copy of this .bat). Never kill it and never spin node into an
rem endless EADDRINUSE crash loop - just report it and exit cleanly.
set "PORT_BUSY="
for /f "tokens=*" %%L in ('netstat -aon ^| "%SystemRoot%\System32\findstr.exe" /C:":3000" ^| "%SystemRoot%\System32\findstr.exe" /C:"LISTENING"') do set "PORT_BUSY=%%L"
if not defined PORT_BUSY goto :start_node

echo [OK] Server already running on port 3000.
echo Admin panel: http://localhost:3000/admin
echo Chat client: http://localhost:3000
echo.
echo Close this window or press any key to exit.
pause >nul
endlocal
exit /b 0

:start_node
echo [%date% %time%] Starting server...
echo.

pushd "%SERVER_DIR%"
call npm.cmd start
set "EXIT_CODE=%ERRORLEVEL%"
popd

echo.
if "%EXIT_CODE%"=="0" (
  echo [%date% %time%] Server stopped normally.
  echo Auto-restart is not required.
  goto :done
)

echo [%date% %time%] Server crashed. Exit code: %EXIT_CODE%
echo Restarting in %RESTART_DELAY% seconds. Press Ctrl+C to exit.
set /a "PING_COUNT=RESTART_DELAY+1"
ping -n %PING_COUNT% 127.0.0.1 >nul 2>&1
goto :server_loop

:done
echo.
pause
endlocal
exit /b 0
