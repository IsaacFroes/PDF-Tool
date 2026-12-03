@echo off
rem Double-click to build the installer and portable ZIP into the dist folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1" %*
pause
