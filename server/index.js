// Servidor de Visión en la nube (Render): sirve la interfaz bajo /vision/, igual que Apache en el PC.
// Sin sesión se muestra la pantalla de acceso con Google; la interfaz y la API exigen sesión.
// La API habla JSON (/api/...) para que otra interfaz, como una futura app móvil, pueda usarla igual.
const http = require('http');
const fs = require('fs');
const path = require('path');
const env = require('./env');
const db = require('./db');
const auth = require('./auth');
const agente = require('./agente');
const dispositivos = require('./dispositivos');
const servicios = require('./servicios');
const google = require('./google');
const push = require('./push');
const resumen = require('./resumen');
const semana = require('./semana');
const proyectos = require('./proyectos');
const rutas = require('./rutas');
const vigilancia = require('./vigilancia');
const noticias = require('./noticias');
const claude = require('./claude');
const correo = require('./correo');
const gastos = require('./gastos');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

// Archivos públicos (lista cerrada): lo necesario para instalar la app y mostrar la pantalla de acceso
const PUBLIC = {
  'privacidad.html': 'text/html; charset=utf-8', // la exige Google para pedir permisos de Calendar y Tasks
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
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(self)' // ubicación: el clima del resumen del día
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

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    // Si se pasa del límite deja de guardar, pero termina de recibir: así se puede responder con un error claro
    // (cortar la conexión le llega al celular como «Connection reset by peer»)
    let body = '', grande = false;
    req.on('data', d => { if (grande) return; body += d; if (body.length > limit) { grande = true; body = ''; } });
    req.on('end', () => (grande ? reject(new Error('Petición demasiado grande.')) : resolve(body)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 64 * 1024) {
  const body = await readBody(req, limit);
  try { return body ? JSON.parse(body) : {}; } catch { throw new Error('JSON no válido.'); }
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

// «Recuérdame…», «agrega a mis tareas…», «pon una alarma…»: Calendar y Tasks desde la nube; alarmas y
// temporizadores al Reloj del celular (si lo pide el celular, lo pone él mismo)
async function recordatorio(email, texto, esCelular) {
  if (typeof texto !== 'string' || !texto.trim()) return { dice: '¿Qué te recuerdo?' };
  // Alarmas y temporizadores pedidos desde el PC: si la app del celular está abierta se ponen solos ('directo');
  // si no, llega una notificación que al tocarla los pone en el Reloj ('push')
  const enviarAlCelular = async o => {
    if (dispositivos.alCelular(email, o)) return 'directo';
    const hora = o.accion === 'alarma' ? `${o.hora % 12 || 12}:${String(o.minuto).padStart(2, '0')} ${o.hora < 12 ? 'a. m.' : 'p. m.'}` : '';
    const duracion = o.segundos >= 60 ? `${Math.round(o.segundos / 60)} min` : `${o.segundos} s`;
    const titulo = o.accion === 'alarma' ? `⏰ Alarma a las ${hora}` : `⏱️ Temporizador de ${duracion}`;
    return (await push.enviar(email, { titulo, texto: 'Toca para ponerla en el reloj.', datos: o })) ? 'push' : push.motivo();
  };
  try {
    return await google.manejar(email, texto.trim().slice(0, 1000), { esCelular, enviarAlCelular });
  } catch (e) {
    return { dice: e.message };
  }
}

// YouTube: «dale me gusta a…», «agrega … a mi playlist …», «pon mi playlist …», «crea una playlist…»
async function musica(email, { accion, cancion, playlist, nombre, videoId, titulo, exacto }) {
  const texto = v => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
  // videoId: la canción ya encontrada por tu PC (un id de YouTube tiene 11 caracteres)
  const id = typeof videoId === 'string' && /^[\w-]{11}$/.test(videoId) ? videoId : undefined;
  try {
    return await google.musica(email, { accion: texto(accion), cancion: texto(cancion), playlist: texto(playlist), nombre: texto(nombre), videoId: id, titulo: texto(titulo), exacto: exacto === true });
  } catch (e) {
    return { dice: e.message };
  }
}
// Contactos: «¿cuál es el número de Diana?», «llama a Diana», «escríbele a Diana por WhatsApp»
async function contacto(email, { nombre }) {
  if (typeof nombre !== 'string' || !nombre.trim()) return { dice: '¿De quién?' };
  try {
    const c = await google.contacto(email, nombre.trim().slice(0, 100));
    return c ? { contacto: c } : { dice: `No encontré a «${nombre}» en tus contactos.` };
  } catch (e) {
    return { dice: e.message };
  }
}

async function api(req, res, pathname) {
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'Origen no permitido.' });

  if (pathname === '/api/sesion' && req.method === 'POST') {
    if (tooMany(req)) return json(res, 429, { error: 'Demasiados intentos; espera un minuto.' });
    try {
      const { credential, app } = await readJson(req);
      const { email, token, setCookie } = await auth.login(credential, req.headers['user-agent']);
      // Apps nativas: el token va en la respuesta (no usan cookies); el navegador, solo cookie
      if (app === true) return json(res, 200, { email, token, dias: env.SESSION_DAYS });
      return json(res, 200, { email }, { 'Set-Cookie': setCookie });
    } catch (e) {
      return json(res, 401, { error: e.message });
    }
  }
  if (pathname === '/api/sesion' && req.method === 'DELETE') {
    return json(res, 200, { ok: true }, { 'Set-Cookie': await auth.logout(req) });
  }

  // Recordatorios pedidos desde la Visión local del PC: su motor no tiene sesión en la nube y se identifica
  // con el mismo AGENT_TOKEN del enlace (solo sirve para tu cuenta, ALLOWED_EMAIL)
  if (pathname === '/api/agente/recordatorio' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await recordatorio(env.ALLOWED_EMAIL, texto, false));
  }
  // Música de YouTube y contactos pedidos desde la Visión local (mismo token del agente)
  if ((pathname === '/api/agente/musica' || pathname === '/api/agente/contacto') && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const datos = await readJson(req, 8 * 1024);
    return json(res, 200, pathname.endsWith('musica') ? await musica(env.ALLOWED_EMAIL, datos) : await contacto(env.ALLOWED_EMAIL, datos));
  }
  // Resumen del día de las 7 a. m.: GitHub Actions despierta a Render y llega como notificación al celular.
  // CRON_TOKEN solo sirve para esto (aunque se filtrara, no da acceso a nada más)
  const cronOk = () => {
    const dado = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, '').trim());
    const esperado = Buffer.from(env.CRON_TOKEN);
    return env.CRON_TOKEN.length >= 32 && dado.length === esperado.length && crypto.timingSafeEqual(dado, esperado);
  };
  if (pathname === '/api/cron/resumen' && req.method === 'POST') {
    if (!cronOk()) return json(res, 401, { error: 'Token no válido.' });
    const r = await resumen.armar(env.ALLOWED_EMAIL);
    const enviados = await push.enviar(env.ALLOWED_EMAIL, { titulo: r.titulo, texto: r.corto || r.dice, datos: { accion: 'resumen' } });
    // 502 si no llegó a ningún celular: así GitHub Actions marca el flujo en rojo y te avisa por correo
    return json(res, enviados ? 200 : 502, { enviados, motivo: push.motivo() });
  }
  // Revisión semanal (domingos 7 p. m.): notificación al celular y nota en el cerebro (la escribe el PC al conectarse)
  if (pathname === '/api/cron/semana' && req.method === 'POST') {
    if (!cronOk()) return json(res, 401, { error: 'Token no válido.' });
    const r = await semana.armar(env.ALLOWED_EMAIL);
    let nota = true;
    await db.addPending(env.ALLOWED_EMAIL, r.nota, r.ruta).catch(e => { nota = false; console.error('Revisión semanal: no pude guardar la nota:', e.message); });
    if (nota) agente.sendPending().catch(e => console.error('No pude mandar los pendientes al PC:', e.message));
    const enviados = await push.enviar(env.ALLOWED_EMAIL, { titulo: r.titulo, texto: r.corto, datos: { accion: 'semana' } });
    // 502 si no llegó a ningún celular: GitHub Actions lo marca en rojo y te avisa por correo (si reintenta,
    // la nota se repite con la misma ruta y el PC solo la reescribe)
    return json(res, enviados ? 200 : 502, { enviados, nota, motivo: push.motivo() });
  }
  // Vigilancia (cada ~3 horas de día): juegos gratis nuevos, rebajas de los juegos que vigilas y fallos de GitHub/Render
  if (pathname === '/api/cron/vigilar' && req.method === 'POST') {
    if (!cronOk()) return json(res, 401, { error: 'Token no válido.' });
    const r = await vigilancia.revisar(env.ALLOWED_EMAIL, aviso => push.enviar(env.ALLOWED_EMAIL, aviso));
    return json(res, r.avisos.length && !r.enviados ? 502 : 200, { ...r, motivo: push.motivo() });
  }
  // «¿Qué juegos gratis hay?», «avísame cuando X baje de precio»… desde la Visión local (mismo token del agente)
  if (pathname === '/api/agente/juegos' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await vigilancia.orden(env.ALLOWED_EMAIL, String(texto || '').slice(0, 300)));
  }
  if (pathname === '/api/agente/noticias' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await noticias.orden(String(texto || '').slice(0, 300)));
  }
  if (pathname === '/api/agente/gastos' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await gastos.orden(env.ALLOWED_EMAIL, String(texto || '').slice(0, 300)).catch(e => ({ dice: 'No pude anotarlo: ' + e.message })));
  }
  if (pathname === '/api/agente/correo' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await correo.orden(env.ALLOWED_EMAIL, String(texto || '').slice(0, 300)).catch(e => ({ dice: e.message })));
  }
  if (pathname === '/api/agente/resumen' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { lat, lon } = await readJson(req, 1024).catch(() => ({}));
    return json(res, 200, await resumen.armar(env.ALLOWED_EMAIL, { lat, lon }));
  }
  if (pathname === '/api/agente/rutas' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto, lat, lon } = await readJson(req, 8 * 1024);
    return json(res, 200, (await rutas.orden(env.ALLOWED_EMAIL, String(texto || '').slice(0, 300), { lat, lon }).catch(e => ({ dice: `No pude calcular la ruta: ${e.message}` }))) ||
      { dice: 'Dime a dónde: «¿cómo llego a la UCC?».' });
  }
  if (pathname === '/api/agente/proyectos' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, (await proyectos.orden(String(texto || '').slice(0, 300))) || { dice: 'Dime el nombre del proyecto: «¿cómo va SICA?».' });
  }
  if (pathname === '/api/agente/semana' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { dice } = await semana.armar(env.ALLOWED_EMAIL);
    return json(res, 200, { dice });
  }
  // Avisos del PC al celular («🌡️ El PC se calentó…»), con el mismo token del agente
  if (pathname === '/api/agente/aviso' && req.method === 'POST') {
    if (!agente.tokenOk(String(req.headers.authorization || '').replace(/^Bearer /, ''))) return json(res, 401, { error: 'Token no válido.' });
    const { titulo, texto } = await readJson(req, 8 * 1024);
    if (typeof titulo !== 'string' || typeof texto !== 'string') return json(res, 400, { error: 'Falta el aviso.' });
    const enviados = await push.enviar(env.ALLOWED_EMAIL, { titulo: titulo.slice(0, 100), texto: texto.slice(0, 500) });
    return json(res, 200, { enviados, motivo: push.motivo() });
  }

  // Google Calendar y Tasks: conectar una vez, recordatorios y tareas por voz
  // Siempre https en la nube (el proxy de Render puede no indicarlo bien); http solo para probar en el PC.
  // Debe coincidir letra por letra con la URI registrada en el cliente web de Google.
  const host = String(req.headers.host || '');
  const base = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? `http://${host}` : `https://${host}`;
  // La vuelta de Google no necesita sesión: la identifica el «state» (aleatorio, de un solo uso, 10 min) que se
  // creó para tu cuenta con sesión iniciada, y además se comprueba que Google haya dado el permiso con ese correo.
  // Así funciona también desde el navegador del celular (que no tiene la sesión de la app).
  if (pathname === '/api/google/callback' && req.method === 'GET') {
    const q = Object.fromEntries(new URL(req.url, base).searchParams);
    let r;
    try { r = await google.callback(q, base); } catch (e) { r = { error: e.message, app: e.app }; }
    const mensaje = r.error || r.aviso || 'ok';
    if (!r.app) return send(res, 302, '', { Location: '/vision/?google=' + encodeURIComponent(mensaje) });
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const texto = mensaje === 'ok' ? '✅ Google conectado. Ya puedes volver a Visión.' : r.error ? `No pude conectar Google: ${esc(mensaje)}` : `⚠️ ${esc(mensaje)}`;
    return send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visión</title>` +
      `<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#07050a;color:#ede6f7;font:1.1rem system-ui,sans-serif;padding:1.5rem;text-align:center">` +
      `<p style="max-width:28rem;line-height:1.5">${texto}</p></body>`, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  }

  const email = await auth.currentEmail(req);
  if (!email) return json(res, 401, { error: 'Inicia sesión.' });
  if (pathname === '/api/google/estado' && req.method === 'GET') {
    return json(res, 200, { disponible: google.disponible(), conectado: await google.conectado(email) });
  }
  if (pathname === '/api/google/conectar' && req.method === 'GET') {
    if (!google.disponible()) return send(res, 503, 'Falta GOOGLE_CLIENT_SECRET en Render.', { 'Content-Type': 'text/plain; charset=utf-8' });
    return send(res, 302, '', { Location: google.urlConexion(email, base) });
  }
  // La app del celular: pide el enlace de Google con su sesión y lo abre en el navegador
  if (pathname === '/api/google/enlace' && req.method === 'POST') {
    if (!google.disponible()) return json(res, 503, { error: 'Falta GOOGLE_CLIENT_SECRET en Render.' });
    return json(res, 200, { url: google.urlConexion(email, base, { app: true }) });
  }
  if (pathname === '/api/google/desconectar' && req.method === 'POST') {
    await google.desconectar(email);
    return json(res, 200, { ok: true });
  }
  // «Prueba las notificaciones»: manda una de prueba y dice exactamente qué pasó
  if (pathname === '/api/push/prueba' && req.method === 'POST') {
    const n = await push.enviar(email, { titulo: '🔔 Prueba de Visión', texto: 'Si ves esto, las notificaciones funcionan.' });
    return json(res, 200, { dice: n ? `Te mandé una notificación de prueba a ${n === 1 ? 'tu celular' : `${n} celulares`}. ¿Te llegó?` : `No llegó. ${push.motivo()}` });
  }
  // Cada celular registra aquí su token de notificaciones push al iniciar sesión (y cuando Firebase lo cambia)
  if (pathname === '/api/push/registrar' && req.method === 'POST') {
    const { token } = await readJson(req, 8 * 1024);
    if (typeof token !== 'string' || !/^[\w:.-]{50,400}$/.test(token)) return json(res, 400, { error: 'Token no válido.' });
    await db.savePushToken(email, token);
    return json(res, 200, { ok: true, push: push.disponible() });
  }
  // «Buenos días, Visión»: el resumen del día
  // ?lat=&lon=: dónde estás al pedirlo (el clima sale de ahí)
  if (pathname === '/api/resumen' && req.method === 'GET') {
    const q = new URL(req.url, 'http://localhost').searchParams;
    return json(res, 200, await resumen.armar(email, { lat: q.get('lat'), lon: q.get('lon') }));
  }
  // «Revisión semanal», «¿cómo me fue esta semana?»
  if (pathname === '/api/semana' && req.method === 'GET') {
    const { dice, corto, titulo } = await semana.armar(email);
    return json(res, 200, { dice, corto, titulo });
  }
  // Claude con el PC apagado (modo conversación; si no está configurado, el cliente usa Gemini)
  if (pathname === '/api/claude' && req.method === 'POST') {
    const { texto, profundo } = await readJson(req, 16 * 1024);
    if (typeof texto !== 'string' || !texto.trim()) return json(res, 400, { error: 'Falta la pregunta.' });
    try {
      return json(res, 200, await claude.preguntar(email, texto.trim().slice(0, 4000), { profundo: profundo === true }));
    } catch (e) {
      return json(res, e.status || 502, { error: e.message });
    }
  }
  // Gastos e ingresos por voz: «gasté 18 mil en almuerzo», «¿cuánto llevo este mes?»…
  if (pathname === '/api/gastos' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await gastos.orden(email, String(texto || '').slice(0, 300)).catch(e => ({ dice: 'No pude anotarlo: ' + e.message })));
  }
  // Gmail y Drive (solo lectura): «¿tengo correos nuevos?», «busca el CV en mi Drive»…
  if (pathname === '/api/correo' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await correo.orden(email, String(texto || '').slice(0, 300)).catch(e => ({ dice: e.message })));
  }
  // Noticias solo de tus temas (trap argentino, rock, cine de ciencia ficción, videojuegos)
  if (pathname === '/api/noticias' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await noticias.orden(String(texto || '').slice(0, 300)));
  }
  // Cómo llegar: «¿cómo llego a la UCC?», «llévame al Parque del Agua» (OpenStreetMap; lat/lon: dónde estás)
  if (pathname === '/api/rutas' && req.method === 'POST') {
    const { texto, lat, lon } = await readJson(req, 8 * 1024);
    return json(res, 200, (await rutas.orden(email, String(texto || '').slice(0, 300), { lat, lon }).catch(e => ({ dice: `No pude calcular la ruta: ${e.message}` }))) ||
      { dice: 'Dime a dónde: «¿cómo llego a la UCC?».' });
  }
  // «¿Cómo va SICA?», «¿cómo van mis proyectos?» (GitHub, la demo y los pendientes del cerebro)
  if (pathname === '/api/proyectos' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, (await proyectos.orden(String(texto || '').slice(0, 300))) || { dice: 'Dime el nombre del proyecto: «¿cómo va SICA?».' });
  }
  if (pathname === '/api/juegos' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await vigilancia.orden(email, String(texto || '').slice(0, 300)));
  }
  if (pathname === '/api/musica' && req.method === 'POST') return json(res, 200, await musica(email, await readJson(req, 8 * 1024)));
  if (pathname === '/api/contacto' && req.method === 'POST') return json(res, 200, await contacto(email, await readJson(req, 8 * 1024)));
  if (pathname === '/api/recordatorio' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    return json(res, 200, await recordatorio(email, texto, req.headers['x-vision-dispositivo'] === 'android'));
  }

  if (pathname === '/api/yo' && req.method === 'GET') {
    return json(res, 200, { email, neon: db.usingNeon(), gemini: !!env.GEMINI_API_KEY, pc: agente.status(), cerebro: await db.brainStats() });
  }

  if (pathname === '/api/dispositivos' && req.method === 'GET') return json(res, 200, dispositivos.list(email));

  // Copia del Segundo Cerebro: notas relacionadas con una pregunta (para responder con el PC apagado)
  if (pathname === '/api/cerebro/contexto' && req.method === 'GET') {
    const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').slice(0, 500);
    return json(res, 200, { notas: q ? await db.brainContext(q) : [] });
  }
  // «Anota que…» con el PC apagado: queda en espera y el agente lo escribe en el cerebro al volver
  if (pathname === '/api/cerebro/pendiente' && req.method === 'POST') {
    const { texto } = await readJson(req, 8 * 1024);
    if (typeof texto !== 'string' || !texto.trim()) return json(res, 400, { error: 'Falta el texto.' });
    await db.addPending(email, texto.trim().slice(0, 4000));
    agente.sendPending().catch(e => console.error('No pude mandar los pendientes al PC:', e.message));
    // Ya quedó guardado: si el conteo falla, no se responde error (el usuario lo repetiría y quedaría doble)
    return json(res, 200, { ok: true, pendientes: await db.pendingList().then(l => l.length, () => null) });
  }

  // Lo que se hace en tu PC (Claude, cerebro, juegos, ventiladores…) viaja por el enlace con el agente
  if (pathname.startsWith('/api/pc/')) {
    const body = req.method === 'GET' ? undefined : await readBody(req, 400 * 1024);
    return agente.forward(res, req.method, pathname.slice('/api/pc'.length), body);
  }

  // «¿Qué es esto?» con una foto: la mira Claude en la nube; si no está o falla, Gemini
  if (pathname === '/api/mirar' && req.method === 'POST') {
    const { imagen, pregunta } = await readJson(req, 6 * 1024 * 1024);
    if (typeof imagen !== 'string' || !/^[A-Za-z0-9+/=]{100,}$/.test(imagen)) return json(res, 400, { error: 'Falta la foto.' });
    const p = (typeof pregunta === 'string' && pregunta.trim() ? pregunta.trim() : '¿Qué ves en esta imagen? Dime lo importante.').slice(0, 1000);
    try {
      return json(res, 200, { dice: await claude.mirar(imagen, p), origen: 'Claude' });
    } catch (e) {
      if (e.status !== 503) console.error('Claude (foto):', e.message);
      const r = await servicios.gemini('gemini-3.8-flash', {
        systemInstruction: { parts: [{ text: 'Eres VISIÓN, el asistente de Daniel. Mira la foto y responde en español, empezando con 1 o 2 frases (se leen en voz alta). Si algo no se distingue, dilo.' }] },
        contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'image/jpeg', data: imagen } }, { text: p }] }]
      });
      const t = (r.data?.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('').trim();
      if (r.status === 200 && t) return json(res, 200, { dice: t, origen: 'Gemini' });
      return json(res, 502, { error: r.data?.error?.message || e.message || 'No pude mirar la foto.' });
    }
  }
  if (pathname === '/api/gemini' && req.method === 'POST') {
    const { model, body } = await readJson(req, 6 * 1024 * 1024); // con espacio para una foto («¿qué es esto?»)
    const r = await servicios.gemini(model, body);
    return json(res, r.status, r.data);
  }
  if (pathname === '/api/gemini/modelos' && req.method === 'GET') {
    const r = await servicios.geminiModels();
    return json(res, r.status, r.data);
  }
  if (pathname === '/api/youtube' && req.method === 'GET') {
    const q = String(new URL(req.url, 'http://localhost').searchParams.get('q') || '').slice(0, 200);
    const v = q && await servicios.youtubeFirst(q);
    return v ? json(res, 200, v) : json(res, 404, { error: 'No encontré resultados en YouTube.' });
  }

  if (pathname === '/api/ajustes' && req.method === 'GET') return json(res, 200, await db.getSettings(email));
  if (pathname === '/api/ajustes' && req.method === 'PUT') {
    const body = await readJson(req, 8 * 1024);
    const clean = {};
    for (const [k, type] of Object.entries(SETTINGS_KEYS)) if (typeof body[k] === type) clean[k] = type === 'string' ? body[k].slice(0, 200) : body[k];
    await db.mergeSettings(email, clean); // sin borrar lo que no viene (p. ej. tu última ubicación)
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

// WebSocket: el agente del PC en /agente; tus dispositivos (escritorio, Android, web) en /dispositivos
server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/agente') agente.handleUpgrade(req, socket, head);
  else if (pathname === '/dispositivos') dispositivos.handleUpgrade(req, socket, head).catch(() => socket.destroy());
  else socket.destroy();
});

db.init()
  .then(() => {
    server.listen(env.PORT, () => console.log(`Visión en la nube escuchando en el puerto ${env.PORT}`));
    setInterval(() => db.purgeSessions().catch(() => {}), 6 * 3600 * 1000).unref();
  })
  .catch(e => { console.error('No pude preparar la base de datos:', e.message); process.exit(1); });

process.on('SIGTERM', () => server.close(() => process.exit(0)));
