@echo off
setlocal
cd /d "%~dp0"
title MotoLane - Setup

echo.
echo ==========================================
echo           MOTOLANE - SETUP
echo ==========================================
echo.

where py >nul 2>nul
if %errorlevel%==0 (
    set "PY=py -3"
) else (
    where python >nul 2>nul
    if %errorlevel%==0 (
        set "PY=python"
    ) else (
        echo Python 3.11 or newer is required.
        echo Install it from https://www.python.org/downloads/
        echo IMPORTANT: Enable "Add Python to PATH" during installation.
        pause
        exit /b 1
    )
)

echo [1/3] Creating virtual environment...
if not exist ".venv\Scripts\python.exe" (
    %PY% -m venv .venv
    if errorlevel 1 goto :error
) else (
    echo Existing virtual environment found.
)

echo.
echo [2/3] Installing Python packages...
".venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 goto :error
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :error

echo.
echo [3/3] Preparing demo data...
if exist "data\motolane.db" (
    echo Existing database found. Keeping it unchanged.
    echo If this is an older MotoLane database, back it up and follow
    echo the database reset instructions in README.md.
) else (
    ".venv\Scripts\python.exe" -m app.manage seed-demo
    if errorlevel 1 goto :error
)

echo.
echo ==========================================
echo SETUP FINISHED!
echo Double-click RUN.bat to launch MotoLane.
echo ==========================================
pause
exit /b 0

:error
echo.
echo SETUP FAILED. Read the error above.
pause
exit /b 1
