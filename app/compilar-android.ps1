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
# Número de versión que siempre sube (cantidad de commits): así el celular reconoce cada APK como actualización
$build = [int](git -C $PSScriptRoot rev-list --count HEAD) + 100
flutter build apk --release --build-number=$build `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_ID=$($google.client_id)" `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_SECRET=$($google.client_secret)"
$apk = "$PSScriptRoot\build\app\outputs\flutter-apk\app-release.apk"
if ($env:OneDrive -and (Test-Path $env:OneDrive)) {
  Copy-Item $apk "$env:OneDrive\VISION.apk" -Force
  Write-Host "Listo: $apk (copiado a $env:OneDrive\VISION.apk)"
} else {
  Write-Host "Listo: $apk"
}

# Firebase App Distribution: sube la versión y la app «App Tester» del celular avisa para actualizar con un toque.
# Requiere una sola vez: npm install -g firebase-tools; firebase login; y en la consola de Firebase, App
# Distribution → Testers y grupos → grupo con alias «yo» con tu correo. Con -SinFirebase no se sube.
if ($args -notcontains '-SinFirebase' -and (Get-Command firebase -ErrorAction SilentlyContinue) -and (Test-Path $firebase)) {
  $appId = ((Get-Content $firebase -Raw | ConvertFrom-Json).client | Select-Object -First 1).client_info.mobilesdk_app_id
  $notas = (git -C $PSScriptRoot log -1 --format=%s) + " (versión $build)"
  firebase appdistribution:distribute $apk --app $appId --groups yo --release-notes $notas
  if ($LASTEXITCODE -eq 0) { Write-Host "Subida a Firebase App Distribution: el celular avisará la actualización." }
  else { Write-Host "No se pudo subir a Firebase (¿falta «firebase login» o el grupo «yo»?). El APK de OneDrive sí está listo." }
}
