// Inicio de sesión: Google confirma quién eres y Visión solo deja entrar a ALLOWED_EMAIL.
// La sesión es un token aleatorio en una cookie HttpOnly; en la base solo se guarda su huella SHA-256.
const crypto = require('crypto');
const env = require('./env');
const db = require('./db');

const COOKIE = 'vision_sesion';
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

// Verifica el ID token de «Acceder con Google» con el propio Google (firma, vencimiento y emisor)
async function verifyGoogle(credential) {
  if (!env.GOOGLE_CLIENT_ID || !env.ALLOWED_EMAIL) throw new Error('El inicio de sesión no está configurado en el servidor.');
  if (typeof credential !== 'string' || credential.length > 4096) throw new Error('Credencial no válida.');
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential), { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Google no validó el inicio de sesión.');
  const t = await r.json();
  // Web y Android usan el ID web; la app de escritorio, el suyo
  const audiences = [env.GOOGLE_CLIENT_ID, env.GOOGLE_DESKTOP_CLIENT_ID].filter(Boolean);
  if (!audiences.includes(t.aud)) throw new Error('El inicio de sesión no es para esta aplicación.');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) throw new Error('Emisor no válido.');
  if (Number(t.exp) * 1000 < Date.now()) throw new Error('El inicio de sesión venció; inténtalo de nuevo.');
  if (t.email_verified !== 'true' && t.email_verified !== true) throw new Error('Tu correo de Google no está verificado.');
  const email = String(t.email || '').toLowerCase();
  if (email !== env.ALLOWED_EMAIL) throw new Error('Esta cuenta no tiene acceso a Visión.');
  return email;
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// El navegador guarda la sesión en una cookie; las apps nativas reciben el token y lo mandan como
// «Authorization: Bearer …» (lo guardan en el almacenamiento seguro del sistema)
async function login(credential, userAgent) {
  const email = await verifyGoogle(credential);
  const token = crypto.randomBytes(32).toString('base64url');
  await db.createSession(sha256(token), email, String(userAgent || '').slice(0, 200), env.SESSION_DAYS);
  // La cookie dura un año: quien decide si la sesión sigue vigente es la base, que se renueva con el uso
  return { email, token, setCookie: cookie(token, 365 * 86400) };
}

function requestToken(req) {
  const bearer = String(req.headers.authorization || '').match(/^Bearer\s+([\w-]{20,100})$/);
  return bearer ? bearer[1] : parseCookies(req.headers.cookie)[COOKIE];
}

async function currentEmail(req) {
  const token = requestToken(req);
  if (!token || token.length > 100) return null;
  return db.sessionEmail(sha256(token), env.SESSION_DAYS);
}

async function logout(req) {
  const token = requestToken(req);
  if (token) await db.deleteSession(sha256(token));
  return cookie('', 0);
}

module.exports = { login, logout, currentEmail };
