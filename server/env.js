// Variables de entorno. En Render se configuran en el panel; para probar en el PC se pueden poner en
// un archivo .env junto a package.json (está en .gitignore y nunca se sube). Ver .env.example.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', '.env');
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const env = {
  PORT: Number(process.env.PORT) || 3000,
  DATABASE_URL: process.env.DATABASE_URL || '',
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID || '',
  // Secreto del mismo cliente web: solo para conectar Google Calendar y Tasks (recordatorios y tareas)
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET || '',
  // Cuenta de servicio de Firebase (el JSON completo): notificaciones push al celular
  FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT || '',
  // Clave del aviso diario de GitHub Actions (resumen de las 7 a. m.): solo sirve para eso
  CRON_TOKEN: (process.env.CRON_TOKEN || '').trim(), // (sin espacios ni saltos de línea que se cuelen al pegarla)
  // Opcionales, para avisarte si algo falla: token de GitHub (solo lectura de Actions) y clave de la API de Render
  GITHUB_TOKEN: (process.env.GITHUB_TOKEN || '').trim(),
  RENDER_API_KEY: (process.env.RENDER_API_KEY || '').trim(),
  // ID del cliente OAuth «App de escritorio» (la app de Windows inicia sesión con él; Android usa el web)
  GOOGLE_DESKTOP_CLIENT_ID: process.env.GOOGLE_DESKTOP_CLIENT_ID || '',
  // Solo este correo puede entrar (en minúsculas)
  ALLOWED_EMAIL: (process.env.ALLOWED_EMAIL || '').trim().toLowerCase(),
  SESSION_DAYS: Number(process.env.SESSION_DAYS) || 30,
  // Clave de Gemini del servidor (opcional): así no hay que pegarla en cada dispositivo
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  // Contraseña compartida con el agente del PC (larga y aleatoria; sin ella la nube no acepta al PC)
  AGENT_TOKEN: process.env.AGENT_TOKEN || ''
};

if (env.AGENT_TOKEN && env.AGENT_TOKEN.length < 32) {
  console.error('AGENT_TOKEN es demasiado corto (mínimo 32 caracteres); el enlace con el PC queda desactivado.');
  env.AGENT_TOKEN = '';
}
if (!env.AGENT_TOKEN) console.warn('Sin AGENT_TOKEN: la nube no puede conectarse con tu PC (Claude, cerebro, juegos y ventiladores).');

if (env.GOOGLE_CLIENT_ID && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID)) {
  console.error('GOOGLE_CLIENT_ID no tiene el formato de un ID de cliente de Google; se ignora.');
  env.GOOGLE_CLIENT_ID = '';
}
if (!env.GOOGLE_CLIENT_ID || !env.ALLOWED_EMAIL) {
  console.warn('Falta GOOGLE_CLIENT_ID o ALLOWED_EMAIL: nadie podrá iniciar sesión hasta configurarlos.');
}

module.exports = env;
