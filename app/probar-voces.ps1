# Escucha las voces de Piper instaladas y elige la de Visión.
# Uso: powershell -ExecutionPolicy Bypass -File probar-voces.ps1
$dir = "$env:LOCALAPPDATA\Vision\piper"
$OutputEncoding = New-Object Text.UTF8Encoding $false  # Piper lee UTF-8 (si no, las tildes llegan como «?»)
$frase = 'Hola Daniel. Ya encendí los ventiladores y puse tu música en YouTube Music. ¿Necesitas algo más?'
$voces = Get-ChildItem $dir -Filter *.onnx | ForEach-Object { $_.BaseName }
$i = 0
foreach ($v in $voces) {
  $i++
  $wav = "$env:TEMP\vision-voz-$v.wav"
  $t = Measure-Command { $frase | & "$dir\piper.exe" -m "$dir\$v.onnx" -f $wav 2>$null }
  '{0}) {1}  (generada en {2:N1} s)' -f $i, $v, $t.TotalSeconds
  (New-Object Media.SoundPlayer $wav).PlaySync()
  Remove-Item $wav -ErrorAction SilentlyContinue
}
$n = Read-Host "`n¿Cuál quieres para Visión? (1-$i, Enter = dejarla como está)"
if ($n -match '^\d+$' -and [int]$n -ge 1 -and [int]$n -le $i) {
  [IO.File]::WriteAllText("$dir\voz.txt", $voces[[int]$n - 1])
  "Listo: Visión usará $($voces[[int]$n - 1]). Ciérrala desde la bandeja (Salir) y vuelve a abrirla."
}
