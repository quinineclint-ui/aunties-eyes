@echo off
title Auntie's Eyes - Automatic Installer
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/quinineclint-ui/aunties-eyes/main/setup-online.ps1 | iex"
if %errorlevel% neq 0 (
  echo.
  echo Automatic install encountered an issue. See the message above.
  pause
)
