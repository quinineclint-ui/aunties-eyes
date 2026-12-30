@echo off
title Auntie's Eyes - Install Local Python AI Worker
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action setup-ai
if %errorlevel% neq 0 (
  echo.
  echo AI Worker setup encountered an issue. See the message above.
)
pause
