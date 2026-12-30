@echo off
title Stop Auntie's Eyes
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -Action stop
timeout /t 2 >nul
