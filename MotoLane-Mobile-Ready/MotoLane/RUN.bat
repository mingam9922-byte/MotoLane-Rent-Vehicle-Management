@echo off
setlocal
cd /d "%~dp0"
title MotoLane - Run

if not exist ".venv\Scripts\python.exe" (
    echo Please run SETUP.bat first.
    pause
    exit /b 1
)

echo.
echo Starting MotoLane...
echo On this PC:  http://127.0.0.1:8000
echo API docs:    http://127.0.0.1:8000/docs
echo.
echo ---- OPEN ON YOUR PHONE (same Wi-Fi as this PC) ----
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do echo   http://%%a:8000
echo (If a space shows after http:// just remove it.)
echo ----------------------------------------------------
echo.
echo Keep this window open while using the website.
echo Press CTRL+C here to stop MotoLane.
echo.

start "" cmd /c "timeout /t 3 >nul & start http://127.0.0.1:8000"

".venv\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8000

echo.
echo MotoLane has stopped.
pause
