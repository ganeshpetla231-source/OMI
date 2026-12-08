@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  where winget >nul 2>nul
  if errorlevel 1 (
    echo Node.js is missing and winget is unavailable. Install Node.js LTS from https://nodejs.org/.
    exit /b 1
  )
  winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
  if errorlevel 1 exit /b 1
)

where ollama >nul 2>nul
if errorlevel 1 (
  where winget >nul 2>nul
  if errorlevel 1 (
    echo Ollama is missing and winget is unavailable. Install Ollama from https://ollama.com/download.
    exit /b 1
  )
  winget install --id Ollama.Ollama --exact --accept-package-agreements --accept-source-agreements
  if errorlevel 1 exit /b 1
)

where python >nul 2>nul
if errorlevel 1 (
  where winget >nul 2>nul
  if errorlevel 1 (
    echo Python is missing and winget is unavailable. Install Python 3.13 from https://www.python.org/downloads/.
    exit /b 1
  )
  winget install --id Python.Python.3.13 --exact --accept-package-agreements --accept-source-agreements
  if errorlevel 1 exit /b 1
)

if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  if errorlevel 1 exit /b 1
)

node --version
if errorlevel 1 exit /b 1
call npm --version
if errorlevel 1 exit /b 1
python --version
if errorlevel 1 exit /b 1

call npm install
if errorlevel 1 exit /b 1

powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\setup-assets.ps1"
if errorlevel 1 exit /b 1

echo.
echo Setup completed. Run start.bat to build and start OMI.
exit /b 0
