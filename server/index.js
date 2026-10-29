// Servidor de Visión en la nube (Render): sirve la interfaz bajo /vision/, igual que Apache en el PC.
// Sin sesión se muestra la pantalla de acceso con Google; la interfaz y la API exigen sesión.
// La API habla JSON (/api/...) para que otra interfaz, como una futura app móvil, pueda usarla igual.
const http = require('http');
const fs = require('fs');
const path = require('path');
const env = require('./env');
const db = require('./db');
const auth = require('./auth');

const ROOT = path.join(__dirname, '..');

// Archivos públicos (lista cerrada): lo necesario para instalar la app y mostrar la pantalla de acceso
const PUBLIC = {
  'sw.js': 'text/javascript; charset=utf-8',
  'manifest.json': 'application/manifest+json; charset=utf-8',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-maskable-512.png': 'image/png',
  'vision-icono.ico': 'image/x-icon'
};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()'
};
// Ajustes que se sincronizan entre dispositivos (las claves nunca se guardan aquí)
const SETTINGS_KEYS = { name: 'string', provider: 'string', voice: 'string', handsfree: 'boolean', geminiModel: 'string' };

const html = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const loginPage = () => html('acceso.html').replace('{{GOOGLE_CLIENT_ID}}', env.GOOGLE_CLIENT_ID);

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY, ...headers });
  res.end(body);
}
const json = (res, status, data, headers = {}) =>
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', d => { body += d; if (body.length > limit) { reject(new Error('Petición demasiado grande.')); req.destroy(); } });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('JSON no válido.')); } });
    req.on('error', reject);
  });
}

// Las peticiones que cambian algo deben venir de la propia Visión (además de la cookie SameSite=Lax)
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return origin === `${proto}://${req.headers.host}`;
}

// Límite simple de intentos de inicio de sesión por IP
const attempts = new Map();
function tooMany(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const now = Date.now(), list = (attempts.get(ip) || []).filter(t => now - t < 60000);
  list.push(now); attempts.set(ip, list);
  return list.length > 10;
}

async function api(req, res, pathname) {
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido.' });

  if (pathname === '/api/sesion' && req.method === 'POST') {
    if (tooMany(req)) return json(res, 429, { error: 'Demasiados intentos; espera un minuto.' });
    try {
      const { credential } = await readJson(req);
      const { email, setCookie } = await auth.login(credential, req.headers['user-agent']);
      return json(res, 200, { email }, { 'Set-Cookie': setCookie });
    } catch (e) {
      return json(res, 401, { error: e.message });
    }
  }
  if (pathname === '/api/sesion' && req.method === 'DELETE') {
    return json(res, 200, { ok: true }, { 'Set-Cookie': await auth.logout(req) });
  }

  const email = await auth.currentEmail(req);
  if (!email) return json(res, 401, { error: 'Inicia sesión.' });

  if (pathname === '/api/yo' && req.method === 'GET') return json(res, 200, { email, neon: db.usingNeon() });

  if (pathname === '/api/ajustes' && req.method === 'GET') return json(res, 200, await db.getSettings(email));
  if (pathname === '/api/ajustes' && req.method === 'PUT') {
    const body = await readJson(req, 8 * 1024);
    const clean = {};
    for (const [k, type] of Object.entries(SETTINGS_KEYS)) if (typeof body[k] === type) clean[k] = type === 'string' ? body[k].slice(0, 200) : body[k];
    await db.saveSettings(email, clean);
    return json(res, 200, clean);
  }

  if (pathname === '/api/historial' && req.method === 'GET') return json(res, 200, await db.getHistory(email, 100));
  if (pathname === '/api/historial' && req.method === 'POST') {
    const body = await readJson(req);
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 10)
      .filter(it => ['user', 'assistant'].includes(it.rol) && typeof it.texto === 'string' && it.texto.trim())
      .map(it => ({ rol: it.rol, texto: it.texto.slice(0, 20000), origen: typeof it.origen === 'string' ? it.origen.slice(0, 80) : null }));
    await db.addHistory(email, items);
    return json(res, 200, { guardados: items.length });
  }

  return json(res, 404, { error: 'No existe.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');

    if (pathname === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain; charset=utf-8' });
    if (pathname === '/' || pathname === '/vision') return send(res, 302, '', { Location: '/vision/' });
    if (pathname.startsWith('/api/')) return await api(req, res, pathname);

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, '');
    if (pathname === '/vision/') {
      const email = await auth.currentEmail(req);
      return send(res, 200, email ? html('index.html') : loginPage(), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    const name = pathname.startsWith('/vision/') ? pathname.slice('/vision/'.length) : '';
    const type = PUBLIC[name];
    if (!type) return send(res, 404, 'No encontrado', { 'Content-Type': 'text/plain; charset=utf-8' });
    send(res, 200, fs.readFileSync(path.join(ROOT, name)), {
      'Content-Type': type,
      'Cache-Control': name.endsWith('.png') || name.endsWith('.ico') ? 'public, max-age=86400' : 'no-cache'
    });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Error del servidor.' });
  }
});

db.init()
  .then(() => {
    server.listen(env.PORT, () => console.log(`Visión en la nube escuchando en el puerto ${env.PORT}`));
    setInterval(() => db.purgeSessions().catch(() => {}), 6 * 3600 * 1000).unref();
  })
  .catch(e => { console.error('No pude preparar la base de datos:', e.message); process.exit(1); });

process.on('SIGTERM', () => server.close(() => process.exit(0)));
