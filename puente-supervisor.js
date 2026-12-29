// Supervisor del puente de VISIÓN: lo mantiene encendido en segundo plano (sin ventana) desde que inicia Windows,
// lo reinicia si se cae y también cuando cambian sus archivos (código, lista de juegos, script de ventiladores).
// Lo lanza el acceso directo «Visión (motor)» de la carpeta Inicio. Registro: %LOCALAPPDATA%\Vision\puente.log
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const DIR = __dirname;
const LOG_DIR = path.join(process.env.LOCALAPPDATA || DIR, 'Vision');
const LOG = path.join(LOG_DIR, 'puente.log');
fs.mkdirSync(LOG_DIR, { recursive: true });
try { if (fs.statSync(LOG).size > 1e6) fs.writeFileSync(LOG, ''); } catch {}
const log = s => fs.appendFileSync(LOG, `[${new Date().toLocaleString('es', { hour12: true })}] ${s}\n`);

let child = null, restarting = false, fails = 0, avisado = false;
const MOTOR = path.join(DIR, 'puente-claude.js');

// Aviso al celular (una vez por problema): sin esto, el motor podía estar caído un mes sin que nadie lo supiera
async function avisar(titulo, texto) {
  if (avisado) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(process.env.VISION_NUBE || path.join(LOG_DIR, 'nube.json'), 'utf8').replace(/^\uFEFF/, ''));
    const base = String(cfg.url).replace(/^ws/, 'http').replace(/\/agente$/, '');
    const r = await fetch(base + '/api/agente/aviso', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token },
      body: JSON.stringify({ titulo, texto }), signal: AbortSignal.timeout(90000) // Render gratis tarda en despertar
    });
    if (r.ok) avisado = true; else log(`No pude avisar al celular (respuesta ${r.status}).`);
  } catch (e) { log('No pude avisar al celular: ' + e.message); }
}

function start() {
  if (!fs.existsSync(MOTOR)) {
    log('FALTA puente-claude.js: el motor no puede arrancar. Si se borró sin querer: git checkout -- puente-claude.js');
    avisar('⚠️ Visión: falta el motor del PC', 'No encuentro puente-claude.js: Claude, juegos, ventiladores y la copia del cerebro no funcionan hasta restaurarlo.');
    return setTimeout(start, 10 * 60000);
  }
  const out = fs.openSync(LOG, 'a');
  const t0 = Date.now();
  child = spawn(process.execPath, [MOTOR], { cwd: DIR, windowsHide: true, stdio: ['ignore', out, out, 'ipc'] });
  child.on('message', m => { if (m === 'restart') { log('Reinicio pedido desde Visión.'); restarting = true; } });
  child.on('exit', code => {
    fs.closeSync(out);
    child = null;
    if (restarting) { restarting = false; fails = 0; return start(); }
    // Si se cae apenas arranca (p. ej. puerto ocupado), espera cada vez más antes de reintentar
    fails = Date.now() - t0 < 10000 ? fails + 1 : 0;
    if (fails === 5) avisar('⚠️ Visión: el motor del PC no arranca', `Se cerró 5 veces seguidas al iniciar (código ${code}). Detalle en %LOCALAPPDATA%\\Vision\\puente.log.`);
    if (fails === 0) avisado = false; // funcionó un rato: un problema nuevo se vuelve a avisar
    const wait = Math.min(60000, 2000 * 2 ** fails);
    log(`El puente se cerró (código ${code}); lo reinicio en ${wait / 1000} s.`);
    setTimeout(start, wait);
  });
}

// Reinicio ordenado: el puente cierra su Claude siempre encendido antes de salir
function restart(reason) {
  if (!child) return;
  log('Reinicio: ' + reason);
  restarting = true;
  const old = child;
  try { old.send('stop'); } catch { old.kill(); }
  // Si no se cerró solo en 5 s, se fuerza (solo esa copia, nunca la nueva)
  setTimeout(() => { if (old.exitCode === null && old.signalCode === null) old.kill(); }, 5000);
}

let pending;
const watched = ['puente-claude.js', 'agente-nube.js', 'juegos-extra.json', 'ventiladores.ps1'].map(f => path.join(DIR, f));
watched.push(path.join(LOG_DIR, 'nube.json')); // configuración del enlace con la nube
for (const f of watched) {
  // Vigila la carpeta (no el archivo): así también nota cuando un archivo que faltaba vuelve a aparecer
  try {
    fs.watch(path.dirname(f), (_, nombre) => {
      if (nombre !== path.basename(f)) return;
      clearTimeout(pending);
      pending = setTimeout(() => (child ? restart(nombre + ' cambió') : null), 1500);
    });
  } catch (e) { log(`No puedo vigilar ${path.basename(f)}: ${e.message}`); }
}

// Una sola copia del supervisor: este puerto hace de candado (si ya está ocupado, ya hay otro supervisor)
net.createServer().on('error', () => process.exit(0)).listen(8764, '127.0.0.1', () => { log('Supervisor iniciado.'); start(); });

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => { restarting = false; try { child?.send('stop'); } catch {} setTimeout(() => process.exit(0), 3000); });
