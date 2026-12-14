@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist node_modules\vite\bin\vite.js (
  call npx.cmd --yes --package=node@22.13.0 --package=npm@10.9.2 -- npm ci
  if errorlevel 1 goto failed
)
call npx.cmd --yes node@22.13.0 node_modules\vite\bin\vite.js --open --port 5173 --strictPort
if not errorlevel 1 exit /b 0
:failed
echo Check Node.js, network access and port 5173.
pause
exit /b 1
