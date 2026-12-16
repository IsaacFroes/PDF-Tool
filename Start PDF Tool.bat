@echo off
rem Opens the PDF Tool that build.cmd built, without installing it.
if exist "%~dp0build\PDF Tool\PDF Tool.exe" (
    start "" "%~dp0build\PDF Tool\PDF Tool.exe" %*
) else (
    echo PDF Tool hasn't been built yet. Run build.cmd first.
    pause
)
