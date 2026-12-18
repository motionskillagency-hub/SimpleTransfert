@echo off
setlocal
set "VERSION=%~1"
if "%VERSION%"=="" set "VERSION=0.1.2"
echo Build SimpleTransfert %VERSION% en cours...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0release.ps1" "%VERSION%"
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (echo Echec du build, code %CODE%.) else (echo Build termine.)
pause
endlocal & exit /b %CODE%
