@echo off
rem Double-click to install or manage Seal MSB (needs Docker Desktop).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
