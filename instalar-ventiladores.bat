@echo off
rem Instala el control de ventiladores de Visión (pide permisos de administrador una sola vez)
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0instalar-ventiladores.ps1\"'"
echo Listo. Ya puedes decirle a Vision: "activa los ventiladores".
pause
