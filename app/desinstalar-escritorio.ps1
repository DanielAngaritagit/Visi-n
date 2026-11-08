# Desinstala VISIÓN para escritorio (lo copia el instalador como desinstalar.ps1 junto a la app).
# Tus datos (sesión, Whisper, motor) quedan en %LOCALAPPDATA%\Vision; bórralos a mano si ya no los quieres.
$destino = "$env:LOCALAPPDATA\Programs\Vision"
Get-Process vision -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'VISIÓN' -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Vision' -Recurse -ErrorAction SilentlyContinue
foreach ($lnk in (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Visión.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'Visión.lnk')) {
  Remove-Item $lnk -ErrorAction SilentlyContinue
}
# El script se está ejecutando desde la carpeta: se borra al terminar, desde otro proceso
Start-Process cmd.exe -ArgumentList "/c timeout /t 2 >nul & rmdir /s /q `"$destino`"" -WindowStyle Hidden
'VISIÓN se desinstaló.'
