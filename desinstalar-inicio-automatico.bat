@echo off
rem Deshace instalar-inicio-automatico: quita los accesos directos y apaga el motor de Vision
powershell -NoProfile -Command "Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'Visión (motor).lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Visión.lnk') -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'puente-supervisor' } | ForEach-Object { Stop-Process $_.ProcessId }; try { Invoke-WebRequest http://127.0.0.1:8765/restart -Method Post -Headers @{ Origin = 'http://localhost' } -UseBasicParsing | Out-Null } catch {}"
echo Inicio automatico de Vision desinstalado.
pause
