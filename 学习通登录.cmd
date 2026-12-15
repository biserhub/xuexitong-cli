@echo off
setlocal
cd /d "%~dp0"
node src/main.ts signin
set "result=%errorlevel%"
pause
exit /b %result%
