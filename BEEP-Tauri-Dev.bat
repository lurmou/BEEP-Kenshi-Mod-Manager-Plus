@echo off
cd /d "%~dp0"
npx --no-install tauri dev
if errorlevel 1 (
  echo.
  echo Tauri dev failed. The messages above show why.
  pause
)

