// Google Calendar y Google Tasks de tu cuenta: recordatorios y tareas por voz.
// Se conecta una sola vez (Google pide permiso para Tasks y Calendar); el permiso duradero (refresh token)
// se guarda CIFRADO en la base de datos con una clave derivada de AGENT_TOKEN, que solo vive en Render:
// quien viera la base de datos no podría usarlo. Visión solo crea eventos y tareas: nunca borra.
// Las frases («mañana a las 8», «en 20 minutos») las interpreta Gemini con la fecha y hora de Colombia.
const crypto = require('crypto');
const env = require('./env');
const db = require('./db');
const servicios = require('./servicios');

const ZONA = 'America/Bogota';
const SCOPES = 'openid email https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/calendar.events ' +
  'https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/contacts.readonly ' +
  // Solo lectura: tus correos (resumen del día, «¿me llegó algo de…?») y el nombre/fecha de tus archivos de Drive
  'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.metadata.readonly';
const estados = new Map(); // state → {email, expira}: la vuelta de Google debe ser de quien la pidió
const accesos = new Map(); // email → {token, expira}: el permiso corto (1 h) se reutiliza

const disponible = () => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.AGENT_TOKEN);
const redirectUri = base => `${base}/api/google/callback`;

/* ---------- Cifrado del permiso duradero (AES-256-GCM) ---------- */
const clave = () => crypto.createHash('sha256').update('vision-google:' + env.AGENT_TOKEN).digest();
function cifrar(texto) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const datos = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), datos]).toString('base64');
}
function descifrar(b64) {
  const b = Buffer.from(b64, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', clave(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/* ---------- Conectar (una vez) ---------- */
// app: la pidió la app del celular (al volver se muestra «ya puedes volver a Visión» en vez de la web)
function urlConexion(email, base, { app = false } = {}) {
  const state = crypto.randomBytes(24).toString('base64url');
  estados.set(state, { email, app, expira: Date.now() + 10 * 60000 });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(base), response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', login_hint: email, state
  });
}

// La cuenta sale del state (creado con tu sesión iniciada, aleatorio y de un solo uso): no hace falta sesión aquí.
// Devuelve {aviso (null o «faltó marcar…»), app}; los errores llevan .app para mostrarlos en el lugar correcto.
async function callback(q, base) {
  const e = estados.get(String(q.state || ''));
  estados.delete(String(q.state || ''));
  try {
    if (!e || e.expira < Date.now()) throw new Error('La conexión caducó; vuelve a decir «conecta Google».');
    return { aviso: await completar(q, e.email, base), app: e.app };
  } catch (err) {
    err.app = e?.app;
    throw err;
  }
}

async function completar({ code, error }, email, base) {
  if (error) throw new Error(error === 'access_denied' ? 'No diste el permiso.' : error);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(base), grant_type: 'authorization_code' }),
    signal: AbortSignal.timeout(15000)
  });
  const t = await r.json();
  if (!r.ok || !t.refresh_token) throw new Error(t.error_description || 'Google no entregó el permiso duradero.');
  // La cuenta que dio el permiso debe ser la tuya (el id_token viene directo de Google por HTTPS)
  const cuenta = JSON.parse(Buffer.from(String(t.id_token).split('.')[1], 'base64url').toString()).email;
  if (String(cuenta).toLowerCase() !== email) throw new Error(`Diste el permiso con otra cuenta (${cuenta}).`);
  const faltan = ['tasks', 'calendar.events'].filter(s => !String(t.scope).includes(s));
  if (faltan.length) throw new Error('Faltó marcar el permiso de ' + faltan.join(' y ') + '.');
  await db.saveGoogleToken(email, cifrar(t.refresh_token));
  accesos.set(email, { token: t.access_token, expira: Date.now() + (t.expires_in - 60) * 1000 });
  // Google muestra casillas por permiso: si quedó alguna sin marcar, lo demás funciona, pero se avisa
  const opcionales = { youtube: 'YouTube («me gusta» y playlists)', 'contacts.readonly': 'Contactos',
    'gmail.readonly': 'Gmail (leer tus correos)', 'drive.metadata.readonly': 'Drive (buscar tus archivos)' };
  const sinMarcar = Object.entries(opcionales).filter(([s]) => !String(t.scope).split(' ').some(x => x.endsWith('/' + s))).map(([, n]) => n);
  if (sinMarcar.length) return `Conecté Calendar y Tasks, pero no marcaste: ${sinMarcar.join(' y ')}. Di «conecta Google» otra vez y marca todas las casillas.`;
  return null;
}

const conectado = async email => disponible() && !!(await db.getGoogleToken(email));

async function desconectar(email) {
  const guardado = await db.getGoogleToken(email);
  if (guardado) {
    try { await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(descifrar(guardado)), { method: 'POST', signal: AbortSignal.timeout(10000) }); } catch {}
  }
  await db.deleteGoogleToken(email);
  accesos.delete(email);
}

async function acceso(email) {
  const a = accesos.get(email);
  if (a && a.expira > Date.now()) return a.token;
  const guardado = await db.getGoogleToken(email);
  if (!guardado) throw new Error('Primero conecta Google Calendar y Tasks: di «conecta Google» o usa Ajustes.');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ refresh_token: descifrar(guardado), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000)
  });
  const t = await r.json();
  if (!r.ok) {
    if (t.error === 'invalid_grant') { await db.deleteGoogleToken(email); throw new Error('Google retiró el permiso; vuelve a conectar Calendar y Tasks.'); }
    throw new Error('Google no respondió: ' + (t.error_description || t.error));
  }
  accesos.set(email, { token: t.access_token, expira: Date.now() + (t.expires_in - 60) * 1000 });
  return t.access_token;
}

// Petición a una API de Google con tu permiso. Sin cuerpo y GET para leer; con cuerpo (o POST) para crear.
async function google(email, url, cuerpo, metodo = cuerpo === undefined ? 'GET' : 'POST') {
  const r = await fetch(url, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + await acceso(email), ...(cuerpo !== undefined && { 'Content-Type': 'application/json' }) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(15000)
  });
  if (r.status === 204) return {}; // p. ej. «me gusta»: Google responde sin contenido
  const j = await r.json().catch(() => ({}));
  if (r.status === 403 && /insufficient|scope/i.test(j.error?.message || '')) {
    throw new Error('Me falta tu permiso para eso: di «conecta Google» y acepta todos los permisos.');
  }
  if (!r.ok) throw new Error(j.error?.message || 'Google rechazó la petición.');
  return j;
}

/* ---------- Crear (nunca borrar) ---------- */
// inicio: «AAAA-MM-DDTHH:mm» en hora de Colombia. Aviso emergente a esa hora.
function crearEvento(email, { titulo, inicio, minutos = 30 }) {
  const [f, h] = inicio.split('T'), fin = new Date(Date.parse(`${inicio}:00-05:00`) + minutos * 60000);
  const finLocal = new Date(fin.getTime() - 5 * 3600000).toISOString().slice(0, 16);
  return google(email, 'https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    summary: titulo, description: 'Creado por VISIÓN.',
    start: { dateTime: `${f}T${h}:00`, timeZone: ZONA }, end: { dateTime: `${finLocal}:00`, timeZone: ZONA },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] }
  });
}
// fecha: «AAAA-MM-DD» (Google Tasks solo guarda el día, no la hora)
function crearTarea(email, { titulo, notas, fecha }) {
  return google(email, 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', {
    title: titulo, notes: notas || undefined, due: fecha ? `${fecha}T00:00:00.000Z` : undefined
  });
}

/* ---------- YouTube / YouTube Music (mismas playlists y «me gusta») ----------
   Solo agrega, da «me gusta» y crea playlists (privadas). Quitar o borrar no está aquí: necesitaría tu confirmación. */
const YT = 'https://www.googleapis.com/youtube/v3';
const clave_ = s => normal(String(s)).replace(/[^a-z0-9ñ ]/g, '').trim();

async function misPlaylists(email) {
  const j = await google(email, `${YT}/playlists?part=snippet&mine=true&maxResults=50`);
  return (j.items || []).map(p => ({ id: p.id, titulo: p.snippet.title }));
}
// La playlist que más se parece a lo que dijiste («gym» → «Gym 💪»)
async function buscarPlaylist(email, nombre) {
  const lista = await misPlaylists(email), n = clave_(nombre);
  return lista.find(p => clave_(p.titulo) === n) || lista.find(p => clave_(p.titulo).includes(n) || n.includes(clave_(p.titulo))) || null;
}
// Canción por su nombre: búsqueda oficial de la API (categoría Música; 100 de las 10 000 unidades diarias).
// Leer la página pública de YouTube desde Render suele fallar (YouTube bloquea servidores): queda de respaldo.
// YouTube Music reproduce la versión de audio de cada canción, publicada en el canal automático «Artista - Topic»,
// no el videoclip: esa es la que hay que buscar para que el «me gusta» y las playlists se vean en YouTube Music.
async function buscarCancion(email, nombre) {
  // Primero en la categoría Música; si no sale nada, en todo YouTube
  for (const categoria of ['&videoCategoryId=10', '']) {
    try {
      const j = await google(email, `${YT}/search?part=snippet&type=video${categoria}&maxResults=10&q=${encodeURIComponent(nombre)}`);
      const v = (j.items || []).find(i => / - Topic$/i.test(i.snippet.channelTitle)) || j.items?.[0];
      if (v) return { id: v.id.videoId, title: v.snippet.title.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"') };
    } catch (e) {
      if (/permiso/.test(e.message)) throw e;
      console.error('Búsqueda de YouTube (API):', e.message); // queda en los registros de Render
      break;
    }
  }
  // Respaldo: la página pública, también sin comas ni «y» (con listas de artistas YouTube a veces no encuentra nada)
  let v = null;
  for (const q of new Set([nombre, nombre.replace(/,|\s(y|&|feat\.?|ft\.?)\s/gi, ' ').replace(/\s+/g, ' ').trim()])) {
    v = await servicios.youtubeFirst(q).catch(() => null);
    if (v) break;
  }
  if (!v) throw new Error(`No encontré «${nombre}» en YouTube.`);
  return v; // {id, title}
}

// videoId/titulo: lo que encontró el PC, solo de respaldo (suele ser el videoclip, no la versión de YouTube Music)
// exacto: videoId es lo que suena ahora en YouTube Music (leído de su pestaña): se usa tal cual, sin buscar
async function musica(email, { accion, cancion, playlist, nombre, videoId, titulo, exacto }) {
  const encontrar = () => (exacto && videoId) ? Promise.resolve({ id: videoId, title: titulo || cancion }) : buscarCancion(email, cancion).catch(e => {
    if (videoId && !/permiso/.test(e.message)) return { id: videoId, title: titulo || cancion };
    throw e;
  });
  switch (accion) {
    case 'megusta': {
      const v = await encontrar();
      await google(email, `${YT}/videos/rate?id=${v.id}&rating=like`, undefined, 'POST');
      return { dice: `Le di «me gusta» a ${v.title}.` };
    }
    case 'agregar': {
      const p = await buscarPlaylist(email, playlist);
      if (!p) return { dice: `No tienes una playlist llamada «${playlist}». Di «crea una playlist llamada ${playlist}» y la creo.` };
      const v = await encontrar();
      await google(email, `${YT}/playlistItems?part=snippet`, { snippet: { playlistId: p.id, resourceId: { kind: 'youtube#video', videoId: v.id } } });
      return { dice: `Agregué ${v.title} a tu playlist ${p.titulo}.` };
    }
    case 'crear': {
      const p = await google(email, `${YT}/playlists?part=snippet,status`, { snippet: { title: String(nombre).slice(0, 150) }, status: { privacyStatus: 'private' } });
      return { dice: `Creé tu playlist «${p.snippet.title}» (privada).` };
    }
    case 'abrir': { // «pon mi playlist Gym»
      const p = await buscarPlaylist(email, playlist);
      if (!p) return { dice: `No encontré una playlist llamada «${playlist}».` };
      return { dice: `Poniendo tu playlist ${p.titulo}.`, url: `https://music.youtube.com/playlist?list=${p.id}` };
    }
    case 'megustas': // tus canciones con «me gusta» de YouTube Music
      return { dice: 'Poniendo tus canciones favoritas.', url: 'https://music.youtube.com/playlist?list=LM' };
    case 'listar': {
      const l = await misPlaylists(email);
      return { dice: l.length ? `Tienes ${l.length} playlist${l.length === 1 ? '' : 's'}: ${l.map(p => p.titulo).join(', ')}.` : 'Todavía no tienes playlists.' };
    }
  }
  return { dice: 'No entendí qué hacer con la música.' };
}

/* ---------- Contactos (solo lectura) ---------- */
let contactosListos = false;
async function contacto(email, nombre) {
  const url = q => `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(q)}&readMask=names,phoneNumbers,emailAddresses&pageSize=5`;
  // Google pide una búsqueda vacía antes de la primera, para preparar el índice de tus contactos
  if (!contactosListos) { await google(email, url('')).catch(() => {}); contactosListos = true; }
  const j = await google(email, url(nombre));
  const p = j.results?.[0]?.person;
  if (!p) return null;
  return {
    nombre: p.names?.[0]?.displayName || nombre,
    telefono: p.phoneNumbers?.[0]?.canonicalForm || p.phoneNumbers?.[0]?.value || null,
    correo: p.emailAddresses?.[0]?.value || null
  };
}

/* ---------- Entender la frase ---------- */
const ahoraLocal = () => new Date().toLocaleString('es-CO', { timeZone: ZONA, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const isoLocal = (d = new Date()) => new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 16); // Colombia: UTC−5 todo el año

/* Primero sin Gemini: las frases típicas se entienden aquí (más rápido y sin depender de que Gemini esté libre).
   «en 5 minutos», «en media hora», «a las 3», «mañana a las 8 de la noche», «el lunes», «alarma a las 6 y media»,
   «temporizador de 10 minutos», números en letras… Si algo no encaja, devuelve null y responde Gemini. */
const NUM = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11,
  doce: 12, trece: 13, catorce: 14, quince: 15, veinte: 20, veinticinco: 25, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, noventa: 90 };
const numero = w => /^\d+$/.test(w) ? Number(w) : NUM[w];
const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const normal = t => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,;«»"]/g, ' ').replace(/\s+/g, ' ').trim();
const relojColombia = (ms = Date.now()) => new Date(ms - 5 * 3600000); // sus campos UTC son la hora de Colombia

// El título se arma sin tildes ni mayúsculas; aquí se recuperan las palabras tal como las escribiste
// («llamar a diana» → «llamar a Diana», «clase de netacad» → «clase de NetAcad»)
function conTildes(titulo, original) {
  const orig = original.split(/\s+/).map(w => w.replace(/^[¿¡«"(]+|[?!.,;:»")]+$/g, '')).filter(Boolean);
  const buscadas = titulo.split(' ');
  for (let i = 0; i + buscadas.length <= orig.length; i++) {
    if (buscadas.every((w, j) => normal(orig[i + j]) === w)) return orig.slice(i, i + buscadas.length).join(' ');
  }
  return titulo;
}

function interpretarLocal(texto) {
  let s = normal(texto);
  const ahora = relojColombia();
  const iso = d => d.toISOString().slice(0, 16), quitar = rx => { s = s.replace(rx, ' ').replace(/\s+/g, ' ').trim(); };
  let tipo = /\b(alarma|despiertame|despertador)\b/.test(s) ? 'alarma'
    : /\b(temporizador|cuenta regresiva)\b/.test(s) ? 'temporizador'
    : /\b(mis tareas|nueva tarea|una tarea|a tareas|lista de tareas)\b/.test(s) ? 'tarea' : 'evento';

  // Plazo: «en 5 minutos», «en una hora», «en media hora», «de 10 minutos» (temporizador)
  let segundos = null, m;
  // (en temporizadores también sin preposición: «temporizador 10 minutos»)
  const plazo = new RegExp(`\\b(?:en|de|por|para|durante${tipo === 'temporizador' ? '|' : ''}) ?(media hora|un cuarto de hora|(\\d+|[a-z]+)(?: y (media|\\d+|[a-z]+))? (segundos?|minutos?|horas?))\\b`);
  if ((m = s.match(plazo))) {
    if (m[1] === 'media hora') segundos = 1800;
    else if (m[1] === 'un cuarto de hora') segundos = 900;
    else {
      const n = numero(m[2]); if (n == null) return null;
      const extra = m[3] === 'media' ? 0.5 : m[3] ? (numero(m[3]) ?? 0) / (m[4].startsWith('hora') ? 60 : 1) : 0;
      segundos = Math.round((n + extra) * (m[4].startsWith('seg') ? 1 : m[4].startsWith('min') ? 60 : 3600));
    }
    quitar(m[0]);
  }
  if (tipo === 'temporizador') return segundos ? { tipo, segundos, titulo: 'Temporizador' } : null;

  // Día: hoy, mañana, pasado mañana, el lunes…
  let dia = null; // días desde hoy
  if ((m = s.match(/\bpasado manana\b/))) { dia = 2; quitar(m[0]); }
  else if (/(?<!la )\bmanana\b/.test(s)) { dia = 1; quitar(/(?<!la )\bmanana\b/); } // «de la mañana» es la franja, no el día
  else if ((m = s.match(/\bhoy\b/))) { dia = 0; quitar(m[0]); }
  else if ((m = s.match(/\b(?:el |este |el proximo |proximo )?(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/))) {
    dia = (DIAS.indexOf(m[1]) - ahora.getUTCDay() + 7) % 7 || 7; quitar(m[0]);
  }

  // Hora: «a las 3», «a las 6 y media», «a las 7:45», «a las 8 de la noche», «a las 3 pm», «al mediodía»
  let hora = null, minuto = 0;
  if ((m = s.match(/\b(?:a las|a la|para las|tipo) (\d{1,2}|[a-z]+)(?::(\d{2})| y (media|cuarto|\d+|[a-z]+))?(?: (?:de la |en la |por la )?(manana|tarde|noche|madrugada)| (am|pm|a m|p m))?\b/))) {
    hora = numero(m[1]); if (hora == null || hora > 23) return null;
    minuto = m[2] ? Number(m[2]) : m[3] === 'media' ? 30 : m[3] === 'cuarto' ? 15 : m[3] ? (numero(m[3]) ?? 0) : 0;
    const franja = m[4] || (m[5] && (m[5].startsWith('p') ? 'tarde' : 'manana'));
    if (franja && hora < 12 && /tarde|noche/.test(franja)) hora += 12;
    if (franja === 'manana' && hora === 12) hora = 0;
    if (!franja && hora <= 12 && tipo !== 'alarma') {
      // Sin «de la tarde» (las alarmas quedan en la mañana): sin día, la próxima vez que llegue esa hora;
      // con día («el lunes a las 3»), de 1 a 6 es en la tarde
      const hoyMin = ahora.getUTCHours() * 60 + ahora.getUTCMinutes();
      if (dia == null ? (hora * 60 + minuto <= hoyMin && (hora + 12) * 60 + minuto > hoyMin && hora < 12) : (hora >= 1 && hora <= 6)) hora += 12;
    }
    quitar(m[0]);
  } else if ((m = s.match(/\bal mediodia\b/))) { hora = 12; quitar(m[0]); }
  else if ((m = s.match(/\b(?:en|por|de) la (manana|tarde|noche)\b/))) { hora = { manana: 8, tarde: 15, noche: 20 }[m[1]]; quitar(m[0]); }

  if (tipo === 'alarma') return hora != null ? { tipo, hora, minuto, titulo: 'Alarma' } : null;

  // Título: lo que queda sin las palabras de la orden
  quitar(/\b(hazme|haz|crea|creame|ponme|pon|agrega|agregame|anade|programa|programame|anota|apunta|recuerdame|recordame|acuerdame|recordarme|avisame|agendame|agenda|no me dejes olvidar|que no se me olvide|por favor|porfa)\b/g);
  quitar(/\b(un |el |una )?(recordatorio|aviso|evento|tarea|nueva tarea)\b/g);
  quitar(/\b(en|a) (mi |mis |el |la )?(calendario|agenda|lista de tareas|tareas)\b/g);
  let titulo = s.replace(/^((de|que|para|a|sobre|con|el|la|lo|un|una|unos|unas) )+/, '').replace(/( (de|que|para|a|en))+$/, '').trim();
  if (!titulo) return null;
  titulo = conTildes(titulo, texto);
  titulo = titulo.charAt(0).toUpperCase() + titulo.slice(1);

  if (tipo === 'tarea' || (segundos == null && hora == null)) {
    const fecha = dia != null ? iso(relojColombia(Date.now() + dia * 864e5)).slice(0, 10) : null;
    return { tipo: 'tarea', titulo, fecha };
  }
  if (segundos != null) return { tipo: 'evento', titulo, inicio: iso(relojColombia(Date.now() + segundos * 1000)) };
  const d = relojColombia(Date.now() + (dia ?? 0) * 864e5);
  d.setUTCHours(hora, minuto, 0, 0);
  if (dia == null && d.getTime() <= ahora.getTime()) d.setUTCDate(d.getUTCDate() + 1); // esa hora ya pasó hoy: mañana
  return { tipo: 'evento', titulo, inicio: iso(d) };
}

// Gemini a veces está saturado («high demand»): se reintenta y se prueba con otro modelo Flash
let modelosFlash = null;
async function geminiConReintentos(cuerpo) {
  modelosFlash ??= await servicios.geminiModels()
    .then(r => (r.data.models || []).map(x => x.name.replace('models/', '')).filter(n => /flash/.test(n) && !/image|tts|live|audio|embed/.test(n)))
    .catch(() => []);
  const modelos = [...new Set([process.env.GEMINI_MODEL || 'gemini-3.8-flash', ...modelosFlash])].slice(0, 4);
  let ultimo = null;
  // Tope total de 20 s entre todos los intentos: mejor decir «no entendí» que dejarte esperando
  const limite = Date.now() + 20000;
  const conTope = p => Promise.race([p, new Promise(res => setTimeout(() => res({ status: 0, data: { error: { message: 'Gemini tardó demasiado.' } } }), Math.max(0, limite - Date.now())))]);
  for (const modelo of modelos) {
    for (let intento = 0; intento < 2; intento++) {
      if (Date.now() >= limite) break;
      const r = await conTope(servicios.gemini(modelo, cuerpo).catch(e => ({ status: 0, data: { error: { message: e.message } } })));
      if (r.status === 200) return r.data;
      ultimo = r;
      if (![429, 500, 503, 0].includes(r.status)) break; // error que no se arregla reintentando
      await new Promise(res => setTimeout(res, 1200));
    }
  }
  console.error('Gemini no pudo interpretar un recordatorio:', ultimo?.data?.error?.message);
  throw new Error('Ahora mismo no pude entender la fecha y hora. Pruébalo así: «recuérdame en 10 minutos…» o «recuérdame mañana a las 8…».');
}

async function interpretar(texto) {
  const local = interpretarLocal(texto);
  if (local) return local;
  const instruccion = `Ahora es ${ahoraLocal()} (hora de Colombia; en formato ISO local: ${isoLocal()}).
Convierte la petición en JSON con esta forma exacta:
{"tipo":"evento|tarea|alarma|temporizador|otro","titulo":"texto corto, sin «recuérdame»","inicio":"AAAA-MM-DDTHH:mm o null","fecha":"AAAA-MM-DD o null","hora":0-23 o null,"minuto":0-59 o null,"segundos":número o null}
Reglas:
- «recuérdame …» o «agenda …» CON hora o plazo («a las 8», «en 20 minutos», «mañana a las 3 p. m.») → "evento" con "inicio".
- «recuérdame …» SIN hora, «agrega a mis tareas …», «tarea …», «pendiente …» → "tarea" ("fecha" solo si dice el día).
- «pon una alarma», «despiértame», «alarma a las …» → "alarma" con "hora" (0-23) y "minuto".
- «temporizador», «cuenta regresiva», «avísame en N minutos» sin nada que recordar → "temporizador" con "segundos".
- Si dice «mañana», «el lunes», etc., calcula la fecha real a partir de hoy. «En la mañana» sin hora = 8:00; «en la tarde» = 15:00; «en la noche» = 20:00.
- Si no es nada de esto → "otro".`;
  const data = await geminiConReintentos({
    systemInstruction: { parts: [{ text: instruccion }] },
    contents: [{ role: 'user', parts: [{ text: texto }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 }
  });
  const salida = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
  try { return JSON.parse(salida); } catch { return { tipo: 'otro' }; }
}

/* ---------- La orden completa ---------- */
const FECHA = d => new Date(`${d}T12:00:00-05:00`).toLocaleDateString('es-CO', { timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long' });
const HORA = (h, m) => new Date(Date.UTC(2000, 0, 1, h + 5, m)).toLocaleTimeString('es-CO', { timeZone: ZONA, hour: 'numeric', minute: '2-digit', hour12: true });
const cuando = inicio => {
  const [f, h] = inicio.split('T'), [hh, mm] = h.split(':').map(Number);
  const hoy = isoLocal().slice(0, 10), manana = isoLocal(new Date(Date.now() + 864e5)).slice(0, 10);
  return `${f === hoy ? 'hoy' : f === manana ? 'mañana' : 'el ' + FECHA(f)} a las ${HORA(hh, mm)}`;
};

// enviarAlCelular(orden) → cuántos celulares la recibieron (alarmas y temporizadores van al Reloj del Redmi)
async function manejar(email, texto, { enviarAlCelular, esCelular }) {
  const p = await interpretar(texto);
  const titulo = String(p.titulo || 'Recordatorio').slice(0, 300);
  if (p.tipo === 'evento' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(p.inicio || '')) {
    await crearEvento(email, { titulo, inicio: p.inicio });
    return { dice: `Listo: te recuerdo «${titulo}» ${cuando(p.inicio)}. Quedó en tu Google Calendar.` };
  }
  if (p.tipo === 'tarea') {
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(p.fecha || '') ? p.fecha : null;
    await crearTarea(email, { titulo, fecha });
    return { dice: `Agregué «${titulo}» a tus tareas de Google${fecha ? ` para el ${FECHA(fecha)}` : ''}.` };
  }
  // Alarmas y temporizadores: los pone el celular. Pedidos desde el PC, enviarAlCelular dice cómo llegaron
  // ('directo': la app estaba abierta y ya quedó; 'push': notificación que se toca para ponerla; 0: no llegó)
  // via: 'directo', 'push' o el motivo por el que no llegó (texto)
  const resultado = (dice, via) => via === 'directo' ? { dice }
    : via === 'push' ? { dice: `${dice} Te llegó una notificación al celular: tócala para ponerla en el reloj.` }
    : { dice: `No pude llegar a tu celular. ${via || 'Abre la app de Visión en el celular y vuelve a pedírmelo.'}` };
  if (p.tipo === 'alarma' && Number.isInteger(p.hora)) {
    const alarma = { accion: 'alarma', hora: p.hora, minuto: Number.isInteger(p.minuto) ? p.minuto : 0, texto: titulo };
    const dice = `Alarma a las ${HORA(alarma.hora, alarma.minuto)} en el reloj de tu celular.`;
    if (esCelular) return { dice, alarma };
    return resultado(dice, await enviarAlCelular(alarma));
  }
  if (p.tipo === 'temporizador' && p.segundos > 0) {
    const temporizador = { accion: 'temporizador', segundos: Math.min(Math.round(p.segundos), 86400), texto: titulo };
    const min = Math.round(temporizador.segundos / 60);
    const dice = `Temporizador de ${min >= 1 ? `${min} minuto${min === 1 ? '' : 's'}` : `${temporizador.segundos} segundos`} en tu celular.`;
    if (esCelular) return { dice, temporizador };
    return resultado(dice, await enviarAlCelular(temporizador));
  }
  return { dice: 'No entendí qué recordarte ni cuándo. Prueba «recuérdame mañana a las 8 la clase» o «pon una alarma a las 6».' };
}

// Solo lectura, para el resumen del día (eventos de hoy, tareas pendientes)
const leer = (email, url) => google(email, url);

module.exports = { disponible, urlConexion, callback, conectado, desconectar, manejar, musica, contacto, leer };
