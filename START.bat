@echo off
cd /d "%~dp0"
docker compose up -d --build
echo.
echo Admin: http://localhost:18610/admin
pause
