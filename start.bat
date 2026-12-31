@echo off
REM ============================================================================
REM  PLC Schema Editor V2 - All-in-one launcher (Blackbox Factories)
REM  Single entry point: run, build, test, docs, desktop app, install.
REM ============================================================================

setlocal enabledelayedexpansion
cd /d "%~dp0"

REM --- Verify Node.js once ---
node --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js is not installed or not on PATH.
    echo Install Node.js 18+ from https://nodejs.org and try again.
    echo.
    pause
    exit /b 1
)

:menu
cls
echo ============================================
echo    PLC Schema Editor V2
echo    Blackbox Factories
echo ============================================
for /f "delims=" %%v in ('node --version') do echo    Node.js %%v
echo --------------------------------------------
echo   [1] Start app          (web :5173 + API :3042)
echo   [2] Start web only      (:5173)
echo   [3] Desktop app (Electron)
echo   [4] Build for production
echo   [5] Run tests
echo   [6] Lint
echo   [7] Generate documentation
echo   [8] Install / update dependencies
echo   [9] Start on the network  (other PCs, sign-in required, :5175)
echo   [0] Exit
echo ============================================
set "choice="
set /p choice=" Select an option: "

if "%choice%"=="1" goto run_all
if "%choice%"=="2" goto run_web
if "%choice%"=="3" goto run_electron
if "%choice%"=="4" goto build
if "%choice%"=="5" goto test
if "%choice%"=="6" goto lint
if "%choice%"=="7" goto docs
if "%choice%"=="8" goto install
if "%choice%"=="9" goto run_lan
if "%choice%"=="0" goto end
echo Invalid option.
timeout /t 1 >nul
goto menu

REM --- Ensure dependencies exist before running tasks that need them ---
:ensure_deps
if not exist "node_modules" (
    echo Installing app dependencies, first run, please wait...
    call npm install
    if errorlevel 1 echo npm install failed & pause & exit /b 1
)
if not exist "server\node_modules" if exist "server\package.json" (
    echo Installing server dependencies...
    pushd server
    call npm install
    popd
)
exit /b 0

:run_all
call :ensure_deps
echo.
echo Starting web (http://localhost:5173) + API (http://localhost:3042)...
echo Press Ctrl+C to stop, then close this window.
start "" cmd /c "timeout /t 4 >nul & start http://localhost:5173"
call npm run dev:all
goto after

:run_lan
call :ensure_deps
set "secure="
echo HTTPS uses a certificate the app makes itself; browsers warn about it once.
set /p secure="Use HTTPS? [y/N] "
if /i "%secure%"=="y" (call npm run lan -- --https) else (call npm run lan)
goto after

:run_web
call :ensure_deps
start "" cmd /c "timeout /t 4 >nul & start http://localhost:5173"
call npm run dev
goto after

:run_electron
call :ensure_deps
call npm run electron:dev
goto after

:build
call :ensure_deps
call npm run build
goto after

:test
call :ensure_deps
call npm test
goto after

:lint
call :ensure_deps
call npm run lint
goto after

:docs
call :ensure_deps
call npm run docs
goto after

:install
echo Installing root dependencies...
call npm install
if exist "server\package.json" (echo Installing server dependencies... & pushd server & call npm install & popd)
goto after

:after
echo.
echo --- Task finished. Press any key to return to the menu. ---
pause >nul
goto menu

:end
endlocal
