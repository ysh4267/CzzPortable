@echo off
REM Double-click to register the one-click updater (run once per PC).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-updater.ps1"
echo.
pause
