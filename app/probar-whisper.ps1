# Graba tu voz diciendo tres frases y compara cómo las entiende cada Whisper (modelo y procesador/tarjeta).
# Uso: powershell -ExecutionPolicy Bypass -File probar-whisper.ps1
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$base = "$env:LOCALAPPDATA\Vision"
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public class Mci { [DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern int mciSendString(string c, StringBuilder r, int n, IntPtr h); }
'@
function Mci($c) { [void][Mci]::mciSendString($c, $null, 0, [IntPtr]::Zero) }

$frases = 'Cuéntame un chiste', 'Pon música de Feid en YouTube Music', 'Enciende los ventiladores y abre Warzone'
$wavs = @()
for ($i = 0; $i -lt $frases.Count; $i++) {
  Read-Host "`nFrase $($i + 1): «$($frases[$i])». Presiona Enter y dila como hablas normalmente (5 s)"
  $wav = "$env:TEMP\vision-prueba-$i.wav"
  Mci 'open new type waveaudio alias rec'
  Mci 'set rec bitspersample 16 samplespersec 16000 channels 1'
  Mci 'record rec'; Write-Host '  Grabando...'; Start-Sleep 5
  Mci 'stop rec'; Mci "save rec `"$wav`""; Mci 'close rec'
  $wavs += $wav
}

$prompt = 'Hola Visión. YouTube Music, ventiladores, Claude, Warzone, Minecraft.'
$pruebas = [ordered]@{
  'small · procesador'       = @("$base\whisper\whisper-cli.exe", "$base\whisper\ggml-small-q5_1.bin")
  'turbo · procesador'       = @("$base\whisper\whisper-cli.exe", "$base\whisper\ggml-large-v3-turbo-q5_0.bin")
  'turbo · tarjeta NVIDIA'   = @("$base\whisper-cuda\Release\whisper-cli.exe", "$base\whisper\ggml-large-v3-turbo-q5_0.bin")
}
Write-Host "`nPreparando la tarjeta NVIDIA (la primera vez tarda)..."
& $pruebas['turbo · tarjeta NVIDIA'][0] -m $pruebas['turbo · tarjeta NVIDIA'][1] -l es -f $wavs[0] -nt -np 2>$null | Out-Null

foreach ($nombre in $pruebas.Keys) {
  Write-Host "`n== $nombre"
  foreach ($wav in $wavs) {
    $ctx = [math]::Min(1500, [math]::Ceiling(((Get-Item $wav).Length - 44) / 32000 * 50) + 64)
    $t = Measure-Command {
      $texto = & $pruebas[$nombre][0] -m $pruebas[$nombre][1] -l es -f $wav -nt -np --audio-ctx $ctx -t 8 --beam-size 1 --best-of 1 --prompt $prompt 2>$null
    }
    '  {0:N2} s  «{1}»' -f $t.TotalSeconds, (($texto -join ' ').Trim())
  }
}
$wavs | Remove-Item -ErrorAction SilentlyContinue
Read-Host "`nListo. Copia estos resultados a Claude y presiona Enter"
