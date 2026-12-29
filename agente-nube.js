// Enlace del puente con Visión en la nube (Render). Abre una conexión SALIENTE por WebSocket (en tu casa no
// se abre ningún puerto), se identifica con el token y ejecuta en el puente local lo que pidas desde el
// celular u otro equipo, devolviendo la respuesta en vivo.
// Configuración: %LOCALAPPDATA%\Vision\nube.json → { "url": "wss://…/agente", "token": "…" }
// Si el archivo no existe, Visión sigue funcionando solo en este PC.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Lo único que se acepta desde la nube (misma lista que en el servidor)
const ALLOWED = new Set([
  'GET /ping', 'GET /status', 'GET /games', 'GET /rutinas', 'GET /sonando',
  'POST /launch', 'POST /close', 'POST /rutina', 'POST /sistema', 'POST /musica-abrir', 'POST /musica-jugar', 'POST /buscar', 'POST /play', 'POST /media', 'POST /fans',
  'POST /chat', 'POST /log', 'POST /warm', 'POST /reset', 'POST /restart'
]);
// …y las portadas propias de la biblioteca (solo un nombre de imagen, sin carpetas)
const PORTADA_RX = /^GET \/portada\/[^/\\?]+\.(jpe?g|png|webp)$/i;
const CONFIG = process.env.VISION_NUBE || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Vision', 'nube.json');

/* ---------- Copia del Segundo Cerebro en la nube ---------- */
// Se copian las notas .md del vault (salvo carpetas ocultas y el registro de conversaciones) para que
// Visión pueda responder con el PC apagado. Se compara por fecha: solo viaja lo nuevo o modificado.
const MAX_NOTE = 200 * 1024;
function vaultNotes(vault) {
  const out = [];
  (function walk(dir) {
    let entries = [];
    // Si no se puede leer la carpeta raíz (OneDrive aún sin montar), se lanza: una lista vacía haría que la nube
    // borrara toda la copia del cerebro. Una subcarpeta ilegible solo se salta.
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (dir === vault) throw e; return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name), ruta = path.relative(vault, p).replace(/\\/g, '/');
      if (e.isDirectory()) { if (ruta !== 'Visión/Conversaciones') walk(p); continue; }
      if (!e.name.endsWith('.md') || ruta === 'CLAUDE.md') continue; // CLAUDE.md son instrucciones para Claude, no notas
      const st = fs.statSync(p);
      if (st.size <= MAX_NOTE) out.push({ ruta, mtime: Math.round(st.mtimeMs), file: p });
    }
  })(vault);
  return out;
}
const noteTitle = (ruta, text) => (text.match(/^#\s+(.+)$/m)?.[1] || path.basename(ruta, '.md')).trim();

// «Anota que…» hecho con el PC apagado: se agrega a Visión/Capturas.md
function writePending(vault, items) {
  const file = path.join(vault, 'Visión', 'Capturas.md');
  if (!fs.existsSync(file)) fs.writeFileSync(file, '---\ntags: [vision, capturas]\n---\n\n# Capturas\n');
  const stamp = d => new Date(d).toLocaleString('sv').slice(0, 16);
  fs.appendFileSync(file, items.map(p => `- ${stamp(p.creada)} — ${String(p.texto).replace(/\s+/g, ' ').trim()} _(desde la nube)_\n`).join(''));
}

// Notas enteras que manda la nube (la revisión semanal): solo dentro de Visión/Revisiones, sin «..» ni rutas raras
const RUTA_NOTA = /^Visión\/Revisiones\/[\p{L}\p{N} _.-]{1,80}\.md$/u;
function writeNote(vault, ruta, texto) {
  if (!RUTA_NOTA.test(ruta) || ruta.includes('..')) throw new Error(`ruta no permitida: ${ruta}`);
  const file = path.join(vault, ...ruta.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(texto).endsWith('\n') ? String(texto) : String(texto) + '\n');
}

module.exports = function startCloudLink(localPort, log = console.log, vault = null) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^﻿/, '')); }
  catch (e) { if (e.code !== 'ENOENT') log('nube.json no es válido (' + e.message + '): Visión funciona solo en este PC.'); return; }
  // Siempre cifrado (wss://); ws:// solo se acepta hacia este mismo equipo, para pruebas
  if (!/^(wss:\/\/|ws:\/\/(localhost|127\.0\.0\.1)[:/])/.test(cfg.url || '') || !cfg.token) return log('nube.json incompleto: Visión funciona solo en este PC.');

  let ws, wait = 2000;
  function connect() {
    ws = new WebSocket(cfg.url);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hola', token: cfg.token, host: os.hostname() }));
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'ok') { wait = 2000; log('Conectado a Visión en la nube.'); sendManifest(); }
      else if (m.type === 'req') handle(m);
      else if (m.type === 'enviar') sendNotes(m.rutas);
      else if (m.type === 'pendientes') applyPending(m.items);
    };
    ws.onclose = e => {
      if (e.code === 4003) log('La nube rechazó el token de nube.json: revisa que sea igual al AGENT_TOKEN de Render.');
      setTimeout(connect, wait);
      wait = Math.min(wait * 2, 60000); // Render gratis tarda en despertar: reintentos cada vez más espaciados
    };
    ws.onerror = () => {};
  }

  // Copia del cerebro: lista de notas → la nube pide las que le faltan → se envían por lotes
  const sendRaw = o => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };
  function sendManifest() {
    if (!vault) return;
    let notas;
    try { notas = vaultNotes(vault); } catch (e) { return log('Cerebro: no pude leer el vault, no envío la lista: ' + e.message); }
    sendRaw({ type: 'manifiesto', items: notas.map(({ ruta, mtime }) => ({ ruta, mtime })) });
  }
  function sendNotes(rutas) {
    const wanted = new Set(rutas || []);
    let batch = [], size = 0;
    const flush = () => { if (batch.length) sendRaw({ type: 'notas', items: batch }); batch = []; size = 0; };
    let notas;
    try { notas = vaultNotes(vault); } catch (e) { return log('Cerebro: no pude leer el vault para enviar notas: ' + e.message); }
    for (const n of notas.filter(n => wanted.has(n.ruta))) {
      let contenido;
      try { contenido = fs.readFileSync(n.file, 'utf8'); } catch { continue; }
      if (size + contenido.length > 600 * 1024) flush(); // el servidor acepta mensajes de hasta 1 MB
      batch.push({ ruta: n.ruta, mtime: n.mtime, titulo: noteTitle(n.ruta, contenido), contenido });
      size += contenido.length;
    }
    flush();
    if (wanted.size) log(`Cerebro: ${wanted.size} nota(s) copiadas a la nube.`);
  }
  // Evita escribir dos veces el mismo pendiente si llega repetido. Se guarda en disco: si el PC se apaga justo
  // después de escribirlo y antes de que la nube reciba «aplicados», al reiniciar no se duplica en Capturas.md
  const APLICADOS = path.join(path.dirname(CONFIG), 'pendientes-aplicados.json');
  const applied = new Set((() => { try { return JSON.parse(fs.readFileSync(APLICADOS, 'utf8')).map(String); } catch (e) { if (e.code !== 'ENOENT') log('No pude leer pendientes-aplicados.json: ' + e.message); return []; } })());
  const guardarAplicados = () => {
    try { fs.writeFileSync(APLICADOS, JSON.stringify([...applied].slice(-500))); }
    catch (e) { log('No pude guardar pendientes-aplicados.json (podría repetirse una anotación): ' + e.message); }
  };
  function applyPending(items) {
    // Los ya escritos que la nube vuelve a mandar: se le confirman otra vez (se perdió el «aplicados»)
    const repetidos = (items || []).filter(p => applied.has(String(p.id)));
    if (repetidos.length) sendRaw({ type: 'aplicados', ids: repetidos.map(p => p.id) });
    const nuevos = (items || []).filter(p => !applied.has(String(p.id)));
    if (!vault || !nuevos.length) return;
    const notas = nuevos.filter(p => p.ruta), capturas = nuevos.filter(p => !p.ruta), hechos = [];
    for (const p of notas) {
      try { writeNote(vault, String(p.ruta), p.texto); hechos.push(p); log(`Cerebro: guardé «${p.ruta}» (desde la nube).`); }
      catch (e) { log(`No pude guardar la nota «${p.ruta}» de la nube: ${e.message}`); }
    }
    if (capturas.length) {
      try {
        writePending(vault, capturas);
        hechos.push(...capturas);
        log(`Cerebro: ${capturas.length} anotación(es) hecha(s) desde la nube guardada(s) en Visión/Capturas.md.`);
      } catch (e) { log('No pude guardar las anotaciones de la nube: ' + e.message); }
    }
    // Solo se confirman las que quedaron escritas: las demás la nube las vuelve a mandar en la próxima conexión
    if (hechos.length) {
      hechos.forEach(p => applied.add(String(p.id)));
      guardarAplicados();
      sendRaw({ type: 'aplicados', ids: hechos.map(p => p.id) });
    }
  }
  // Cambios en el vault (tuyos en Obsidian o de Claude): se vuelven a comparar a los pocos segundos
  if (vault) {
    let timer;
    try {
      fs.watch(vault, { recursive: true }, (ev, file) => {
        if (!file || !String(file).endsWith('.md') || /^\.|[\\/]\./.test(file) || /Conversaciones/.test(file)) return;
        clearTimeout(timer); timer = setTimeout(sendManifest, 5000);
      });
    } catch {}
    setInterval(sendManifest, 15 * 60000).unref(); // por si se pierde algún aviso de cambios
  }

  async function handle(m) {
    const send = o => { if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, ...o })); };
    const reply = (status, data) => { send({ type: 'head', status, contentType: 'application/json; charset=utf-8' }); send({ type: 'chunk', data: JSON.stringify(data) }); send({ type: 'end' }); };
    if (!ALLOWED.has(`${m.method} ${m.path}`) && !PORTADA_RX.test(`${m.method} ${m.path}`)) return reply(403, { error: 'Acción no permitida desde la nube.' });
    try {
      const r = await fetch(`http://127.0.0.1:${localPort}${m.path}`, {
        method: m.method,
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: m.method === 'GET' ? undefined : (m.body || '{}')
      });
      send({ type: 'head', status: r.status, contentType: r.headers.get('content-type') });
      // Imágenes (portadas de la biblioteca): el enlace solo lleva texto, así que van en base64 y en trozos
      if (/^image\//.test(r.headers.get('content-type') || '')) {
        const b64 = Buffer.from(await r.arrayBuffer()).toString('base64');
        for (let i = 0; i < b64.length; i += 256 * 1024) send({ type: 'chunk', b64: b64.slice(i, i + 256 * 1024) });
        return send({ type: 'end' });
      }
      const reader = r.body.getReader(), dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        send({ type: 'chunk', data: dec.decode(value, { stream: true }) });
      }
      send({ type: 'end' });
    } catch (e) {
      reply(502, { error: 'El puente del PC no respondió: ' + e.message });
    }
  }

  connect();
};
