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
  'GET /ping', 'GET /status', 'GET /games',
  'POST /launch', 'POST /play', 'POST /media', 'POST /fans',
  'POST /chat', 'POST /log', 'POST /warm', 'POST /reset', 'POST /restart'
]);
const CONFIG = process.env.VISION_NUBE || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Vision', 'nube.json');

module.exports = function startCloudLink(localPort, log = console.log) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^﻿/, '')); } catch { return; }
  // Siempre cifrado (wss://); ws:// solo se acepta hacia este mismo equipo, para pruebas
  if (!/^(wss:\/\/|ws:\/\/(localhost|127\.0\.0\.1)[:/])/.test(cfg.url || '') || !cfg.token) return log('nube.json incompleto: Visión funciona solo en este PC.');

  let ws, wait = 2000;
  function connect() {
    ws = new WebSocket(cfg.url);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hola', token: cfg.token, host: os.hostname() }));
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'ok') { wait = 2000; log('Conectado a Visión en la nube.'); }
      else if (m.type === 'req') handle(m);
    };
    ws.onclose = e => {
      if (e.code === 4003) log('La nube rechazó el token de nube.json: revisa que sea igual al AGENT_TOKEN de Render.');
      setTimeout(connect, wait);
      wait = Math.min(wait * 2, 60000); // Render gratis tarda en despertar: reintentos cada vez más espaciados
    };
    ws.onerror = () => {};
  }

  async function handle(m) {
    const send = o => { if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, ...o })); };
    const reply = (status, data) => { send({ type: 'head', status, contentType: 'application/json; charset=utf-8' }); send({ type: 'chunk', data: JSON.stringify(data) }); send({ type: 'end' }); };
    if (!ALLOWED.has(`${m.method} ${m.path}`)) return reply(403, { error: 'Acción no permitida desde la nube.' });
    try {
      const r = await fetch(`http://127.0.0.1:${localPort}${m.path}`, {
        method: m.method,
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: m.method === 'GET' ? undefined : (m.body || '{}')
      });
      send({ type: 'head', status: r.status, contentType: r.headers.get('content-type') });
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
