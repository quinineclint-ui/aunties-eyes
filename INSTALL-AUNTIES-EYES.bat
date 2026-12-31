@echo off
title Auntie's Eyes Installer
cd /d "%~dp0"
if exist "%~dp0setup-windows.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action install
) else (
  echo Downloading latest Auntie's Eyes installer...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/quinineclint-ui/aunties-eyes/main/setup-online.ps1' -OutFile (Join-Path $env:TEMP 'aunties-eyes-online.ps1') -UseBasicParsing"
  if %errorlevel% neq 0 (
    echo.
    echo Could not download the installer. Check your internet connection and try again.
    pause
    exit /b 1
  )
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TEMP%\aunties-eyes-online.ps1"
)
if %errorlevel% neq 0 (
  echo.
  echo Setup encountered an issue. See the message above.
  pause
)
