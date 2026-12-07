@echo off
setlocal
set "PYTHONUTF8=1"
cd /d "%~dp0"
set "PY_EXE=python"
if exist "%~dp0runtime\python\python.exe" set "PY_EXE=%~dp0runtime\python\python.exe"
"%PY_EXE%" "%~dp0scripts\context_menu.py" unregister
pause
