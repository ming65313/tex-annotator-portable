@echo off
setlocal
set "PYTHONUTF8=1"
cd /d "%~dp0"
for %%I in ("%~dp0..") do set "ROOT_DIR=%%~fI"

set "PYW_EXE="
if exist "%~dp0runtime\python\pythonw.exe" (
    set "PYW_EXE=%~dp0runtime\python\pythonw.exe"
) else (
    where pythonw >nul 2>nul
    if not errorlevel 1 set "PYW_EXE=pythonw"
)

if not "%PYW_EXE%"=="" (
    start "" "%PYW_EXE%" "%~dp0server.py" --root "%ROOT_DIR%" --port 8765
    exit /b 0
)

set "PY_EXE="
if exist "%~dp0runtime\python\python.exe" (
    set "PY_EXE=%~dp0runtime\python\python.exe"
) else (
    where python >nul 2>nul
    if not errorlevel 1 set "PY_EXE=python"
)

if "%PY_EXE%"=="" (
    echo [ERROR] Python runtime not found.
    pause
    exit /b 1
)

start "" /min "%PY_EXE%" "%~dp0server.py" --root "%ROOT_DIR%" --port 8765
exit /b 0
