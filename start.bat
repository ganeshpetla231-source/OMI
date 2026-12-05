@echo off
setlocal
cd /d "%~dp0"

if not exist "Backend\.env" (
  echo Missing Backend\.env. Create it from Backend\.env.example first.
  exit /b 1
)
if not exist "project\.env" (
  echo Missing project\.env. Run project\setup.bat first.
  exit /b 1
)

npm run dev
set "START_EXIT_CODE=%ERRORLEVEL%"
if not "%START_EXIT_CODE%"=="0" echo OMI did not start. Read the service error above and fix that service before retrying.
exit /b %START_EXIT_CODE%
