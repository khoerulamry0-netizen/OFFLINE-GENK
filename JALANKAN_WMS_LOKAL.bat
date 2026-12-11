@echo off
title TKS WMS - Local Development
cd /d "%~dp0"

echo ===================================================
echo   Memulai TKS WMS Development Server...
echo ===================================================
echo.

if not defined PORT set "PORT=3000"
start "" "http://127.0.0.1:%PORT%"
npm.cmd run dev

pause
