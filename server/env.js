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
  // Solo este correo puede entrar (en minúsculas)
  ALLOWED_EMAIL: (process.env.ALLOWED_EMAIL || '').trim().toLowerCase(),
  SESSION_DAYS: Number(process.env.SESSION_DAYS) || 30
};

if (env.GOOGLE_CLIENT_ID && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID)) {
  console.error('GOOGLE_CLIENT_ID no tiene el formato de un ID de cliente de Google; se ignora.');
  env.GOOGLE_CLIENT_ID = '';
}
if (!env.GOOGLE_CLIENT_ID || !env.ALLOWED_EMAIL) {
  console.warn('Falta GOOGLE_CLIENT_ID o ALLOWED_EMAIL: nadie podrá iniciar sesión hasta configurarlos.');
}

module.exports = env;
