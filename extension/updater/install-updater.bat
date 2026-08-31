@echo off
REM 더블클릭으로 원클릭 업데이트를 등록합니다 (PC당 1회).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-updater.ps1"
echo.
pause
