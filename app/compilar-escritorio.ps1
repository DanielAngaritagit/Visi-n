# Compila VISIÓN para Windows. El cliente OAuth de escritorio se lee de
# %LOCALAPPDATA%\Vision\google-escritorio.json (fuera del repo) y entra al programa con --dart-define.
# Resultado: build\windows\x64\runner\Release\vision.exe (la carpeta Release completa es la app).
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
# Flutter y nuget.exe (lo usa flutter_tts para C++/WinRT)
$env:Path = "C:\src\flutter\bin;$env:LOCALAPPDATA\Microsoft\WinGet\Links;" + $env:Path
$google = Get-Content "$env:LOCALAPPDATA\Vision\google-escritorio.json" -Raw | ConvertFrom-Json
flutter build windows --release `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_ID=$($google.client_id)" `
  "--dart-define=GOOGLE_DESKTOP_CLIENT_SECRET=$($google.client_secret)"
Write-Host "Listo: $PSScriptRoot\build\windows\x64\runner\Release\vision.exe"
