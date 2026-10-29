// Enlace con el agente del PC. El puente de Visión en tu PC se conecta aquí por WebSocket (conexión
// saliente: en tu casa no se abre ningún puerto) y se identifica con AGENT_TOKEN. Lo que pidas desde el
// navegador en /api/pc/* se reenvía por ese enlace al puente, y la respuesta vuelve en vivo (p. ej. Claude).
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const env = require('./env');

// Lo único que la nube puede pedirle al PC (abrir enlaces se hace en el propio dispositivo)
const ALLOWED = new Set([
  'GET /ping', 'GET /status', 'GET /games',
  'POST /launch', 'POST /play', 'POST /media', 'POST /fans',
  'POST /chat', 'POST /log', 'POST /warm', 'POST /reset', 'POST /restart'
]);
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
        return ws.send(JSON.stringify({ type: 'ok' }));
      }
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'head') p.head(m.status, m.contentType);
      else if (m.type === 'chunk') p.chunk(String(m.data));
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

// Latido para que el proxy de Render no cierre el enlace por inactividad
setInterval(() => { if (agent) try { agent.ping(); } catch {} }, 25000).unref();

function forward(res, method, path, body) {
  const fail = (status, error) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...HEADERS }); res.end(JSON.stringify({ error })); };
  if (!ALLOWED.has(`${method} ${path}`)) return fail(404, 'No existe.');
  if (!agent || agent.readyState !== 1) return fail(503, 'Tu PC no está conectado: Claude, tu cerebro, los juegos y los ventiladores vuelven cuando lo enciendas.');

  const id = crypto.randomUUID();
  return new Promise(resolve => {
    let started = false;
    const finish = () => { clearTimeout(timeout); pending.delete(id); resolve(); };
    const p = {
      head(status, type) {
        if (started) return;
        started = true;
        res.writeHead(status || 200, { 'Content-Type': type || 'application/json; charset=utf-8', ...HEADERS });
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

module.exports = { handleUpgrade, forward, status: () => (agent ? agentInfo : null) };
