// Servidor de Visión en la nube (Render): sirve la interfaz bajo /vision/, igual que Apache en el PC.
// Fase 1: archivos estáticos y /healthz. Las siguientes fases agregan el inicio de sesión con Google,
// Neon (PostgreSQL) y el enlace con el agente del PC.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.join(__dirname, '..');

// Solo se sirven estos archivos (lista cerrada: nada del puente, scripts ni configuración personal)
const FILES = {
  'index.html': 'text/html; charset=utf-8',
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

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY });
    return res.end('ok');
  }
  if (pathname === '/' || pathname === '/vision') {
    res.writeHead(302, { Location: '/vision/', ...SECURITY });
    return res.end();
  }
  const name = pathname === '/vision/' ? 'index.html' : pathname.startsWith('/vision/') ? pathname.slice('/vision/'.length) : '';
  const type = FILES[name];
  if (!type || req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY });
    return res.end('No encontrado');
  }
  fs.readFile(path.join(ROOT, name), (err, data) => {
    if (err) { res.writeHead(500, SECURITY); return res.end(); }
    res.writeHead(200, {
      'Content-Type': type,
      // La interfaz y el service worker siempre se revalidan; los íconos se guardan un día
      'Cache-Control': name.endsWith('.png') || name.endsWith('.ico') ? 'public, max-age=86400' : 'no-cache',
      ...SECURITY
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

server.listen(PORT, () => console.log(`Visión en la nube escuchando en el puerto ${PORT}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
