@echo off
rem Hace que el motor de Vision arranque solo con Windows (sin ventana). Se ejecuta una sola vez.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-inicio-automatico.ps1"
pause
