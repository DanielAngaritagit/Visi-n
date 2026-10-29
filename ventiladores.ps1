# Control de Cooler Boost (ventiladores al máximo) en MSI Katana 15 B13VEK, firmware 1585EMS1.
# Toca SOLO el bit 7 del registro 0x98 del controlador (EC), verificado: 0x06 = apagado, 0x86 = encendido.
# Se ejecuta con permisos de administrador desde las tareas \Vision\Ventiladores-* (ver instalar-ventiladores.ps1).
param([ValidateSet('on', 'off', 'status')][string]$Mode = 'status')
$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'ventiladores.json'
$REG = 0x98; $BIT = 0x80

function Packet([int]$addr, [int]$value) {
  $p = ([wmiclass]'root\WMI:Package_32').CreateInstance()
  $b = New-Object byte[] 32; $b[0] = $addr; $b[1] = $value; $p.Bytes = $b
  $p
}
function Read-Reg($w) {
  $r = $w.Get_Data((Packet $REG 0)).Data.Bytes
  if ($r[0] -ne 1) { throw 'El controlador no respondió a la lectura.' }
  [int]$r[1]
}

try {
  $w = Get-WmiObject -Namespace root\WMI -Class MSI_ACPI | Select-Object -First 1
  if (-not $w) { throw 'No encontré la interfaz MSI_ACPI.' }
  $val = Read-Reg $w
  if ($Mode -ne 'status') {
    $new = if ($Mode -eq 'on') { $val -bor $BIT } else { $val -band (0xFF -bxor $BIT) }
    if ($new -ne $val) {
      [void]$w.Set_Data((Packet $REG $new))
      $val = Read-Reg $w
      if ($val -ne $new) { throw ('El valor leído (0x{0:X2}) no coincide con el escrito (0x{1:X2}).' -f $val, $new) }
    }
  }
  $res = @{ ok = $true; on = [bool]($val -band $BIT); raw = ('0x{0:X2}' -f $val) }
} catch {
  $res = @{ ok = $false; error = "$_" }
}
$res.at = (Get-Date).ToString('o')
$res | ConvertTo-Json -Compress | Set-Content -Path $out -Encoding UTF8
