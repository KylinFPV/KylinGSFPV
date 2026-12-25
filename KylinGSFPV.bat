@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0"
title KylinGSFPV

if not exist "package.json" goto :bad_project
if /i "%~1"=="--shortcut" goto :make_shortcut

rem Prefer a compatible Node.js on PATH. An optional override is supported.
call :check_node
if not errorlevel 1 goto :node_ready
if defined KYLIN_NODE_HOME (
    call :try_node "%KYLIN_NODE_HOME%"
    if not errorlevel 1 goto :node_ready
)
for /f "delims=" %%I in ('where node.exe 2^>nul') do (
    call :try_node "%%~dpI"
    if not errorlevel 1 goto :node_ready
)
for %%D in ("%ProgramFiles%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do (
    call :try_node "%%~D"
    if not errorlevel 1 goto :node_ready
)
echo ERROR: Node.js 22.12 or later is required.
echo Install Node.js, or set KYLIN_NODE_HOME to a compatible Node.js folder.
echo https://nodejs.org/
goto :failed

:node_ready
echo KylinGSFPV - starting from "%CD%"
where corepack.cmd >nul 2>&1
if not errorlevel 1 (
    set "PM=corepack"
    goto :pm_ready
)
where pnpm >nul 2>&1
if not errorlevel 1 (
    set "PM=pnpm"
    goto :pm_ready
)
rem Some recent Node versions no longer bundle Corepack. Reuse another
rem compatible installed Node runtime that provides it, if available.
if defined KYLIN_NODE_HOME (
    call :try_corepack "%KYLIN_NODE_HOME%"
    if not errorlevel 1 goto :pm_ready
)
for %%D in ("%ProgramFiles%\nodejs" "%LOCALAPPDATA%\Programs\nodejs") do (
    call :try_corepack "%%~D"
    if not errorlevel 1 goto :pm_ready
)
echo ERROR: pnpm 11.5.0 or Corepack is required.
echo Install pnpm or use a Node.js installation with Corepack.
goto :failed

:pm_ready
node --version
call :run_pnpm --version
if errorlevel 1 goto :failed
if /i "%~1"=="--check" (
    echo Launcher prerequisites check passed.
    exit /b 0
)

echo Checking locked dependencies...
call :run_pnpm install --frozen-lockfile --prefer-offline
if errorlevel 1 goto :failed

echo.
echo Open http://127.0.0.1:5190/fly/ in your browser.
echo Keep this window open while using KylinGSFPV. Press Ctrl+C to stop.
if /i "%~1"=="--no-open" (
    call :run_pnpm --filter @gsfpv/fly dev --host 127.0.0.1 --port 5190 --strictPort
) else (
    call :run_pnpm --filter @gsfpv/fly dev --host 127.0.0.1 --port 5190 --strictPort --open /fly/
)
if errorlevel 1 goto :failed
exit /b 0

:make_shortcut
if not exist "apps\fly\public\icon.ico" (
    echo ERROR: KgFPV icon not found. Keep the project files together.
    exit /b 1
)
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $root=(Get-Location).Path; $app=Join-Path $root 'KylinGSFPV.bat'; $icon=Join-Path $root 'apps\fly\public\icon.ico'; $ws=New-Object -ComObject WScript.Shell; $link=$ws.CreateShortcut((Join-Path $root 'KylinGSFPV.lnk')); $link.TargetPath=$app; $link.WorkingDirectory=$root; $link.IconLocation=$icon+',0'; $link.Description='Launch KylinGSFPV (KgFPV)'; $link.Save()"
if errorlevel 1 exit /b 1
echo Created KylinGSFPV.lnk with KgFPV icon.
exit /b 0

:check_node
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=12)?0:1)" >nul 2>&1
exit /b %errorlevel%

:try_node
if not exist "%~1\node.exe" exit /b 1
"%~1\node.exe" -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=12)?0:1)" >nul 2>&1
if errorlevel 1 exit /b 1
set "PATH=%~1;%PATH%"
exit /b 0

:try_corepack
if not exist "%~1\corepack.cmd" exit /b 1
call :try_node "%~1"
if errorlevel 1 exit /b 1
set "PM=corepack"
exit /b 0

:run_pnpm
if /i "%PM%"=="corepack" goto :corepack_call
call pnpm %*
exit /b %errorlevel%

:corepack_call
call corepack.cmd pnpm %*
exit /b %errorlevel%

:bad_project
echo ERROR: Please keep this launcher in the KylinGSFPV source folder.
:failed
echo KylinGSFPV could not start. See the message above.
if /i "%~1"=="--check" exit /b 1
pause
exit /b 1
