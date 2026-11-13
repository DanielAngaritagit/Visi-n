// Central de dispositivos: cada Visión (escritorio, Android, web) se conecta por WebSocket a /dispositivos
// con tu sesión, se presenta (nombre y tipo), ve tus otros dispositivos y puede mandarles órdenes.
// Solo entre dispositivos de la misma cuenta y solo acciones de una lista cerrada.
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const auth = require('./auth');

const TYPES = new Set(['escritorio', 'android', 'web']);
// decir: lo dice en voz alta · mostrar: lo escribe en el chat · abrir: abre un enlace https
// escuchar: empieza a escuchar · notificar: notificación del sistema
const ACTIONS = new Set(['decir', 'mostrar', 'abrir', 'escuchar', 'notificar']);

const devices = new Map(); // id → { ws, email, nombre, tipo, desde }
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

const list = email => [...devices]
  .filter(([, d]) => d.email === email)
  .map(([id, d]) => ({ id, nombre: d.nombre, tipo: d.tipo, desde: d.desde }));

function broadcastList(email) {
  const msg = JSON.stringify({ type: 'dispositivos', lista: list(email) });
  for (const d of devices.values()) if (d.email === email && d.ws.readyState === 1) d.ws.send(msg);
}

async function handleUpgrade(req, socket, head) {
  // Desde el navegador (cookie) solo se acepta la propia Visión; las apps nativas usan «Bearer» y no mandan Origin
  const origin = req.headers.origin;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  if (origin && origin !== `${proto}://${req.headers.host}`) return socket.destroy();
  const email = await auth.currentEmail(req).catch(() => null);
  if (!email) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }

  wss.handleUpgrade(req, socket, head, ws => {
    const id = crypto.randomUUID();
    const dev = { ws, email, nombre: 'Dispositivo', tipo: 'web', desde: new Date().toISOString() };
    devices.set(id, dev);
    ws.send(JSON.stringify({ type: 'hola', id }));

    ws.on('message', raw => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'presentar') {
        dev.nombre = String(m.nombre || '').trim().slice(0, 60) || dev.nombre;
        if (TYPES.has(m.tipo)) dev.tipo = m.tipo;
        return broadcastList(email);
      }
      if (m.type === 'orden') {
        const o = m.orden || {};
        if (!ACTIONS.has(o.accion)) return ws.send(JSON.stringify({ type: 'error', error: 'Acción no permitida.' }));
        const orden = { accion: o.accion };
        if (typeof o.texto === 'string') orden.texto = o.texto.slice(0, 4000);
        if (typeof o.url === 'string' && /^https:\/\//.test(o.url)) orden.url = o.url.slice(0, 2000);
        if (orden.accion === 'abrir' && !orden.url) return ws.send(JSON.stringify({ type: 'error', error: 'Solo se pueden abrir enlaces https.' }));
        // Destino: un id concreto, un tipo («escritorio», «android», «web») o «todos» (nunca a sí mismo)
        const targets = [...devices].filter(([did, d]) => d.email === email && did !== id && (m.a === 'todos' || m.a === did || m.a === d.tipo));
        const msg = JSON.stringify({ type: 'orden', de: { id, nombre: dev.nombre, tipo: dev.tipo }, orden });
        for (const [, d] of targets) if (d.ws.readyState === 1) d.ws.send(msg);
        ws.send(JSON.stringify({ type: 'enviada', a: targets.length }));
      }
    });
    ws.on('close', () => { devices.delete(id); broadcastList(email); });
    ws.on('error', () => {});
    broadcastList(email);
  });
}

// La nube manda una orden a tus celulares (alarmas y temporizadores del Reloj); devuelve a cuántos llegó
function alCelular(email, orden) {
  const msg = JSON.stringify({ type: 'orden', de: { id: 'nube', nombre: 'Visión', tipo: 'web' }, orden });
  let n = 0;
  for (const d of devices.values()) if (d.email === email && d.tipo === 'android' && d.ws.readyState === 1) { d.ws.send(msg); n++; }
  return n;
}

// Latido para que el proxy de Render no cierre las conexiones inactivas
setInterval(() => { for (const d of devices.values()) try { d.ws.ping(); } catch {} }, 25000).unref();

module.exports = { handleUpgrade, list, alCelular };
