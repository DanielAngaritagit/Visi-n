# Compila VISIÓN para Android (APK firmado con la llave de %LOCALAPPDATA%\Vision\firma-android).
# El cliente OAuth se lee de %LOCALAPPDATA%\Vision\google-escritorio.json (fuera del repo), como en el escritorio.
# Resultado: build\app\outputs\flutter-apk\app-release.apk, también copiado como VISION.apk a OneDrive
# para instalarlo en el celular desde la app de OneDrive (sin tiendas).
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$env:Path = "C:\src\flutter\bin;" + $env:Path
$google = Get-Content "$env:LOCALAPPDATA\Vision\google-escritorio.json" -Raw | ConvertFrom-Json
# Firebase (notificaciones push): su configuración vive fuera del repositorio
$firebase = "$env:LOCALAPPDATA\Vision\google-services.json"
if (Test-Path $firebase) { Copy-Item $firebase "$PSScriptRoot\android\app\google-services.json" -Force }
flutter build apk --release `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_ID=$($google.client_id)" `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_SECRET=$($google.client_secret)"
$apk = "$PSScriptRoot\build\app\outputs\flutter-apk\app-release.apk"
if ($env:OneDrive -and (Test-Path $env:OneDrive)) {
  Copy-Item $apk "$env:OneDrive\VISION.apk" -Force
  Write-Host "Listo: $apk (copiado a $env:OneDrive\VISION.apk)"
} else {
  Write-Host "Listo: $apk"
}
