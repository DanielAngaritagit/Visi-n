// Verificación para CI (y para correr a mano: npm run check):
// sintaxis de todos los .js, del script de index.html, validez de los .json y que existan los íconos del manifest.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
let failed = 0;
const ok = msg => console.log('  ✓ ' + msg);
const bad = (msg, err) => { failed++; console.error('  ✗ ' + msg + (err ? '\n    ' + String(err.stderr || err.message).trim().split('\n').slice(0, 4).join('\n    ') : '')); };
const checkSyntax = (file, label = file) => {
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); ok('sintaxis ' + label); } catch (e) { bad('sintaxis ' + label, e); }
};

console.log('JavaScript');
for (const f of ['puente-claude.js', 'puente-supervisor.js', 'agente-nube.js', 'sw.js', 'server/index.js', 'server/env.js', 'server/db.js', 'server/auth.js', 'server/agente.js', 'server/servicios.js', 'server/dispositivos.js', 'scripts/check.js']) checkSyntax(path.join(root, f), f);

// El servidor y el agente deben aceptar exactamente las mismas acciones del PC
const allowed = f => (fs.readFileSync(path.join(root, f), 'utf8').match(/const ALLOWED = new Set\(\[([\s\S]*?)\]\)/) || [, ''])[1].replace(/\s+/g, ' ').trim();
allowed('server/agente.js') && allowed('server/agente.js') === allowed('agente-nube.js')
  ? ok('mismas acciones permitidas en server/agente.js y agente-nube.js') : bad('las acciones permitidas del servidor y del agente no coinciden');

const login = fs.readFileSync(path.join(root, 'acceso.html'), 'utf8');
login.includes('{{GOOGLE_CLIENT_ID}}') ? ok('acceso.html tiene el lugar para el ID de cliente') : bad('acceso.html perdió {{GOOGLE_CLIENT_ID}}');

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const inline = html.match(/<script>([\s\S]*)<\/script>/);
if (!inline) bad('index.html no tiene su <script>');
else {
  const tmp = path.join(os.tmpdir(), 'vision-index-check.js');
  fs.writeFileSync(tmp, inline[1]);
  checkSyntax(tmp, 'script de index.html');
}

console.log('JSON');
for (const f of ['manifest.json', 'package.json', 'juegos-extra.example.json']) {
  try { JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); ok(f); } catch (e) { bad(f, e); }
}

console.log('Manifest');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
for (const icon of manifest.icons) {
  const file = icon.src.split('?')[0];
  fs.existsSync(path.join(root, file)) ? ok('ícono ' + file) : bad('falta el ícono ' + file);
}

console.log(failed ? `\n${failed} problema(s).` : '\nTodo en orden.');
process.exit(failed ? 1 : 0);
