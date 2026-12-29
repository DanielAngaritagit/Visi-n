// Enlace con el agente del PC. El puente de Visión en tu PC se conecta aquí por WebSocket (conexión
// saliente: en tu casa no se abre ningún puerto) y se identifica con AGENT_TOKEN. Lo que pidas desde el
// navegador en /api/pc/* se reenvía por ese enlace al puente, y la respuesta vuelve en vivo (p. ej. Claude).
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const env = require('./env');
const db = require('./db');

// Lo único que la nube puede pedirle al PC (abrir enlaces se hace en el propio dispositivo)
const ALLOWED = new Set([
  'GET /ping', 'GET /status', 'GET /games', 'GET /rutinas', 'GET /sonando',
  'POST /launch', 'POST /close', 'POST /rutina', 'POST /sistema', 'POST /musica-abrir', 'POST /musica-jugar', 'POST /buscar', 'POST /play', 'POST /media', 'POST /fans',
  'POST /chat', 'POST /log', 'POST /warm', 'POST /reset', 'POST /restart'
]);
// …y las portadas propias de la biblioteca (solo un nombre de imagen, sin carpetas)
const PORTADA_RX = /^GET \/portada\/[^/\\?]+\.(jpe?g|png|webp)$/i;
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

let agent = null, agentInfo = null;
const pending = new Map();
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

function tokenOk(token) {
  if (!env.AGENT_TOKEN || typeof token !== 'string') return false;
  const a = Buffer.from(token), b = Buffer.from(env.AGENT_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function handleUpgrade(req, socket, head) {
  if (!env.AGENT_TOKEN) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    let authed = false;
    const timer = setTimeout(() => ws.close(4001, 'sin identificación'), 5000);
    ws.on('message', raw => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!authed) {
        if (m.type !== 'hola' || !tokenOk(m.token)) return ws.close(4003, 'token no válido');
        authed = true;
        clearTimeout(timer);
        if (agent && agent !== ws) agent.close(4000, 'reemplazado por una conexión nueva');
        agent = ws;
        agentInfo = { host: String(m.host || '').slice(0, 60), desde: new Date().toISOString() };
        console.log(`PC conectado: ${agentInfo.host}`);
        ws.send(JSON.stringify({ type: 'ok' }));
        return sendPending();
      }
      // Copia del Segundo Cerebro y pendientes (mensajes que inicia el agente)
      if (m.type === 'manifiesto' || m.type === 'notas' || m.type === 'aplicados') return syncMessage(ws, m).catch(e => console.error('Sincronización del cerebro:', e.message));
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'head') p.head(m.status, m.contentType);
      else if (m.type === 'chunk') p.chunk(typeof m.b64 === 'string' ? Buffer.from(m.b64, 'base64') : String(m.data)); // b64: imagen
      else if (m.type === 'end') p.end();
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (agent !== ws) return;
      agent = null; agentInfo = null;
      console.log('PC desconectado.');
      for (const p of pending.values()) p.fail('Tu PC se desconectó.');
    });
    ws.on('error', () => {});
  });
}

// El agente manda la lista de sus notas (ruta + fecha); la nube le pide solo las nuevas o modificadas,
// borra de la copia las que ya no existen, y el agente confirma los pendientes que escribió.
async function syncMessage(ws, m) {
  if (m.type === 'manifiesto') {
    const local = new Map((Array.isArray(m.items) ? m.items : []).map(n => [String(n.ruta), Number(n.mtime)]));
    const copia = await db.notesManifest();
    const enviar = [...local].filter(([ruta, mtime]) => copia.get(ruta) !== mtime).map(([ruta]) => ruta);
    // Si de pronto «faltan» más de la mitad de las notas, es más probable un vault mal leído que un borrado real
    const borrar = [...copia.keys()].filter(ruta => !local.has(ruta));
    if (copia.size > 10 && borrar.length > copia.size / 2) console.error(`Cerebro: el PC dice que faltan ${borrar.length} de ${copia.size} notas; no borro nada de la copia.`);
    else await db.deleteNotes(borrar);
    if (enviar.length) ws.send(JSON.stringify({ type: 'enviar', rutas: enviar }));
  } else if (m.type === 'notas') {
    const items = (Array.isArray(m.items) ? m.items : [])
      .filter(n => typeof n.ruta === 'string' && n.ruta.endsWith('.md') && typeof n.contenido === 'string')
      .map(n => ({ ruta: n.ruta.slice(0, 500), titulo: String(n.titulo || n.ruta).slice(0, 300), contenido: n.contenido.slice(0, 200000), mtime: Number(n.mtime) || 0 }));
    await db.upsertNotes(items);
    if (items.length) console.log(`Cerebro: ${items.length} nota(s) actualizada(s) en la copia.`);
  } else if (m.type === 'aplicados') {
    // Los id son bigint en Neon (llegan como texto en JSON): se pasan como números
    await db.markApplied((Array.isArray(m.ids) ? m.ids : []).map(Number).filter(Number.isSafeInteger));
  }
}

// Pendientes anotados con el PC apagado: se mandan al agente en cuanto se conecta (o si ya lo está)
async function sendPending() {
  if (!agent || agent.readyState !== 1) return;
  const items = await db.pendingList().catch(e => { console.error('Pendientes del cerebro: no pude leerlos:', e.message); return []; });
  if (items.length) agent.send(JSON.stringify({ type: 'pendientes', items }));
}

// Latido para que el proxy de Render no cierre el enlace por inactividad
setInterval(() => { if (agent) try { agent.ping(); } catch {} }, 25000).unref();

function forward(res, method, path, body) {
  const fail = (status, error) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...HEADERS }); res.end(JSON.stringify({ error })); };
  if (!ALLOWED.has(`${method} ${path}`) && !PORTADA_RX.test(`${method} ${path}`)) return fail(404, 'No existe.');
  if (!agent || agent.readyState !== 1) return fail(503, 'Tu PC no está conectado: Claude, tu cerebro, los juegos y los ventiladores vuelven cuando lo enciendas.');

  const id = crypto.randomUUID();
  return new Promise(resolve => {
    let started = false;
    const finish = () => { clearTimeout(timeout); pending.delete(id); resolve(); };
    const p = {
      head(status, type) {
        if (started) return;
        started = true;
        // Las portadas llevan su fecha en la dirección (?v=): se pueden guardar una hora en el navegador
        const imagen = /^image\//.test(type || '');
        res.writeHead(status || 200, { 'Content-Type': type || 'application/json; charset=utf-8', ...HEADERS, ...(imagen && { 'Cache-Control': 'private, max-age=3600' }) });
      },
      chunk(data) { p.head(200); res.write(data); },
      end() { p.head(204); res.end(); finish(); },
      fail(error) { if (started) res.end(); else fail(502, error); finish(); }
    };
    const timeout = setTimeout(() => p.fail('Tu PC tardó demasiado en responder.'), path === '/chat' ? 310000 : 30000);
    pending.set(id, p);
    res.on('close', () => { if (pending.has(id)) finish(); }); // el navegador cerró antes de terminar
    agent.send(JSON.stringify({ type: 'req', id, method, path, body }));
  });
}

module.exports = { handleUpgrade, forward, sendPending, tokenOk, status: () => (agent ? agentInfo : null) };
