@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 or later, then run this file again.
  pause
  exit /b 1
)
node "%~dp0server.mjs"
pause
