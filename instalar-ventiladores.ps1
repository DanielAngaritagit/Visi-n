# Instala el control de ventiladores de Visión (requiere administrador; se hace una sola vez).
# 1) Copia ventiladores.ps1 a C:\ProgramData\Vision, carpeta que solo administradores pueden modificar.
# 2) Crea tres tareas que lo ejecutan con privilegios elevados sin pedir UAC cada vez.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:ProgramData 'Vision'
New-Item -ItemType Directory -Force $dir | Out-Null

# Permisos: administradores y SYSTEM controlan todo; el resto de usuarios solo puede leer
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
foreach ($sid in 'S-1-5-32-544', 'S-1-5-18') {
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $sid), 'FullControl', $inherit, 'None', 'Allow')))
}
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-545'), 'ReadAndExecute', $inherit, 'None', 'Allow')))
Set-Acl -Path $dir -AclObject $acl
Copy-Item (Join-Path $PSScriptRoot 'ventiladores.ps1') (Join-Path $dir 'ventiladores.ps1') -Force

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
foreach ($t in @(@('encender', 'on'), @('apagar', 'off'), @('estado', 'status'))) {
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$dir\ventiladores.ps1`" -Mode $($t[1])"
  Register-ScheduledTask -TaskPath '\Vision\' -TaskName "Ventiladores-$($t[0])" -Action $action -Principal $principal -Settings $settings -Force | Out-Null
}
# Comprobación: la tarea «estado» lee Cooler Boost sin cambiar nada
Start-ScheduledTask -TaskPath '\Vision\' -TaskName 'Ventiladores-estado'
Start-Sleep 3
$estado = Get-Content (Join-Path $dir 'ventiladores.json') -Raw -ErrorAction SilentlyContinue
if ($estado -match '"ok":\s*true') { 'Control de ventiladores instalado. Visión ya puede encenderlos sin pedir permiso.' }
else { "Las tareas se crearon, pero la prueba no respondió como se esperaba: $estado" }
Read-Host 'Pulsa Enter para cerrar'
