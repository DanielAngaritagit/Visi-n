# Hace que el motor de Visión arranque solo y sin ventana al iniciar Windows (no necesita administrador).
# 1) Crea «Visión (motor)» en la carpeta Inicio: ejecuta puente-supervisor.js oculto (conhost --headless).
# 2) Crea «Visión» en el escritorio: abre la interfaz en su propia ventana de Chrome.
# 3) Arranca el motor ahora mismo y borra iniciar-puente.bat, que ya no hace falta.
# Para deshacerlo: desinstalar-inicio-automatico.bat
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$node = (Get-Command node).Source
$ws = New-Object -ComObject WScript.Shell

$motor = Join-Path ([Environment]::GetFolderPath('Startup')) 'Visión (motor).lnk'
$m = $ws.CreateShortcut($motor)
$m.TargetPath = "$env:WINDIR\System32\conhost.exe"
$m.Arguments = "--headless `"$node`" `"$dir\puente-supervisor.js`""
$m.WorkingDirectory = $dir
$m.WindowStyle = 7
$m.Description = 'Motor de Visión (puente con Claude Code), sin ventana'
$m.IconLocation = "$dir\vision-icono.ico,0"
$m.Save()

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
$app = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Visión.lnk'))
if ($chrome) { $app.TargetPath = $chrome; $app.Arguments = '--app=http://localhost/vision/' }
else { $app.TargetPath = 'http://localhost/vision/' }
$app.IconLocation = "$dir\vision-icono.ico,0"
$app.Description = 'Abrir Visión'
$app.Save()

Start-Process $motor
$bat = Join-Path $dir 'iniciar-puente.bat'
if (Test-Path $bat) { Remove-Item $bat }

'Listo: el motor de Visión arranca solo con Windows. Abre Visión con el acceso «Visión» del escritorio.'
