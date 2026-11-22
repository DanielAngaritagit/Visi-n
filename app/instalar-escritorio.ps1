# Instala VISIÓN para escritorio en este PC (sin administrador, solo para tu usuario).
# 1) Copia la app compilada a %LOCALAPPDATA%\Programs\Vision (si ya estaba, la actualiza).
# 2) Crea los accesos «Visión» en el escritorio y en el menú Inicio.
# 3) La deja arrancando con Windows, escondida en la bandeja (lista para la tecla Copilot).
# 4) La registra en Configuración > Aplicaciones para poder desinstalarla desde ahí.
# Uso: powershell -ExecutionPolicy Bypass -File instalar-escritorio.ps1
# Antes hay que compilarla con compilar-escritorio.ps1.
$ErrorActionPreference = 'Stop'
$origen = "$PSScriptRoot\build\windows\x64\runner\Release"
$destino = "$env:LOCALAPPDATA\Programs\Vision"
$exe = "$destino\vision.exe"
if (-not (Test-Path "$origen\vision.exe")) { throw "Primero compila la app con compilar-escritorio.ps1" }

# Cierra la que esté abierta (también la de la bandeja) para poder reemplazar los archivos
Get-Process vision -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800
# (sin los .lib y .exp: son de la compilación, la app no los usa)
robocopy $origen $destino /MIR /XF *.lib *.exp /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "No se pudo copiar la app (robocopy $LASTEXITCODE)" }
Copy-Item "$PSScriptRoot\..\vision-icono.ico" "$destino\vision.ico" -Force
Copy-Item "$PSScriptRoot\desinstalar-escritorio.ps1" "$destino\desinstalar.ps1" -Force

# Accesos directos. El «Visión» del escritorio abría la versión web en Chrome: se conserva como «Visión web»
$ws = New-Object -ComObject WScript.Shell
$escritorio = [Environment]::GetFolderPath('Desktop')
$viejo = Join-Path $escritorio 'Visión.lnk'
if ((Test-Path $viejo) -and $ws.CreateShortcut($viejo).TargetPath -notlike '*vision.exe') {
  Move-Item $viejo (Join-Path $escritorio 'Visión web.lnk') -Force
}
foreach ($lnk in (Join-Path $escritorio 'Visión.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'Visión.lnk')) {
  $a = $ws.CreateShortcut($lnk)
  $a.TargetPath = $exe
  $a.WorkingDirectory = $destino
  $a.IconLocation = "$destino\vision.ico,0"
  $a.Description = 'VISIÓN, tu asistente'
  $a.Save()
}

# Arranque con Windows: el mismo valor que escribe la opción «Abrir con Windows» de la app
Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'VISIÓN' -Value "$exe --oculto"

# Entrada en Configuración > Aplicaciones > Aplicaciones instaladas
$clave = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Vision'
New-Item $clave -Force | Out-Null
$version = (Select-String "$PSScriptRoot\pubspec.yaml" -Pattern '^version:\s*([\d.]+)').Matches[0].Groups[1].Value
@{
  DisplayName = 'VISIÓN'; DisplayVersion = $version; Publisher = 'Daniel Angarita'
  DisplayIcon = "$destino\vision.ico"; InstallLocation = $destino
  UninstallString = "powershell.exe -ExecutionPolicy Bypass -File `"$destino\desinstalar.ps1`""
}.GetEnumerator() | ForEach-Object { Set-ItemProperty $clave -Name $_.Key -Value $_.Value }
Set-ItemProperty $clave -Name NoModify -Value 1 -Type DWord
Set-ItemProperty $clave -Name NoRepair -Value 1 -Type DWord

Start-Process $exe
'Listo: VISIÓN quedó instalada. Ábrela con el acceso del escritorio, la tecla Copilot o Ctrl + Alt + V.'
