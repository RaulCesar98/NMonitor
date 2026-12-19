@echo off
rem Abre o NMonitor como administrador (pede confirmacao do Windows uma vez)
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
call npm start
pause
