@echo off
title Auntie's Eyes - Update
cd /d "%~dp0"
if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action update
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action update -ZipPath "%~1"
)
if %errorlevel% neq 0 (
  echo.
  echo Update encountered an issue. See the message above.
  pause
)
