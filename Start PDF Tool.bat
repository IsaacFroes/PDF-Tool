@echo off
title PDF Tool
cd /d "%~dp0"

where python >nul 2>&1
if %errorlevel%==0 (
    python server.py %*
    goto :end
)

where py >nul 2>&1
if %errorlevel%==0 (
    py -3 server.py %*
    goto :end
)

echo Python 3 was not found.
echo Install it from https://www.python.org/downloads/ and run this file again.

:end
pause
