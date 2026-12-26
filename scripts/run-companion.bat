@echo off
set ELECTRON_RUN_AS_NODE=
if exist "%~dp0..\dist\nexus\NEXUS.exe" (
  start "" "%~dp0..\dist\nexus\NEXUS.exe"
) else if exist "%~dp0..\dist\nus-companion\NEXUS.exe" (
  start "" "%~dp0..\dist\nus-companion\NEXUS.exe"
) else (
  start "" "%~dp0..\dist\nus-companion\Nus Companion.exe"
)
