@echo off
title Auntie's Eyes - Start
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action start
if %errorlevel% neq 0 (
  echo.
  echo Setup encountered an issue. See the message above.
  pause
)
