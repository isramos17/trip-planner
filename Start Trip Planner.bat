@echo off
title Trip Planner
cd /d "%~dp0"
if not exist "server\main.js" (
  echo.
  echo   Please extract the whole zip file first, then start this file from the extracted folder.
  echo.
  pause
  exit /b 1
)
set NODE_NO_WARNINGS=1
if exist "runtime\node.exe" (
  "runtime\node.exe" "server\main.js" --open
) else (
  node "server\main.js" --open
)
if errorlevel 1 pause
