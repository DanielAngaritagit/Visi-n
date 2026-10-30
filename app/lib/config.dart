// Configuración de Visión (app nativa).
// El ID y el secreto del cliente OAuth de escritorio llegan al compilar (--dart-define) desde
// %LOCALAPPDATA%\Vision\google-escritorio.json, para que no queden en el repositorio.
const nubeUrl = 'https://vision-rs2t.onrender.com';
const motorUrl = 'http://127.0.0.1:8765';

const googleDesktopClientId = String.fromEnvironment('GOOGLE_DESKTOP_CLIENT_ID');
const googleDesktopClientSecret = String.fromEnvironment('GOOGLE_DESKTOP_CLIENT_SECRET');
// Android inicia sesión con el ID del cliente web (el cliente Android de Google Cloud valida el paquete y la firma)
const googleWebClientId = '1091267555355-1u9psfjbca62u9h5nrqdg7nm8f5g4hlb.apps.googleusercontent.com';
