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
const SCOPES = 'openid email https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/calendar.events';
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
function urlConexion(email, base) {
  const state = crypto.randomBytes(24).toString('base64url');
  estados.set(state, { email, expira: Date.now() + 10 * 60000 });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(base), response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', login_hint: email, state
  });
}

async function callback({ code, state, error }, email, base) {
  const e = estados.get(state);
  estados.delete(state);
  if (error) throw new Error(error === 'access_denied' ? 'No diste el permiso.' : error);
  if (!e || e.expira < Date.now() || e.email !== email) throw new Error('La conexión caducó o no es tuya; vuelve a intentarlo.');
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

async function google(email, url, cuerpo) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await acceso(email), 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(15000)
  });
  const j = await r.json();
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

/* ---------- Entender la frase ---------- */
const ahoraLocal = () => new Date().toLocaleString('es-CO', { timeZone: ZONA, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const isoLocal = (d = new Date()) => new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 16); // Colombia: UTC−5 todo el año

async function interpretar(texto) {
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
  const r = await servicios.gemini(process.env.GEMINI_MODEL || 'gemini-3.8-flash', {
    systemInstruction: { parts: [{ text: instruccion }] },
    contents: [{ role: 'user', parts: [{ text: texto }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 }
  });
  if (r.status !== 200) throw new Error(r.data?.error?.message || 'Gemini no pudo entender el recordatorio.');
  const salida = r.data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
  return JSON.parse(salida);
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
  if (p.tipo === 'alarma' && Number.isInteger(p.hora)) {
    const alarma = { accion: 'alarma', hora: p.hora, minuto: Number.isInteger(p.minuto) ? p.minuto : 0, texto: titulo };
    const dice = `Alarma a las ${HORA(alarma.hora, alarma.minuto)} en el reloj de tu celular.`;
    if (esCelular) return { dice, alarma };
    return (await enviarAlCelular(alarma)) ? { dice } : { dice: 'Tu celular no está conectado a Visión: abre la app en el celular y vuelve a pedírmelo.' };
  }
  if (p.tipo === 'temporizador' && p.segundos > 0) {
    const temporizador = { accion: 'temporizador', segundos: Math.min(Math.round(p.segundos), 86400), texto: titulo };
    const min = Math.round(temporizador.segundos / 60);
    const dice = `Temporizador de ${min >= 1 ? `${min} minuto${min === 1 ? '' : 's'}` : `${temporizador.segundos} segundos`} en tu celular.`;
    if (esCelular) return { dice, temporizador };
    return (await enviarAlCelular(temporizador)) ? { dice } : { dice: 'Tu celular no está conectado a Visión: abre la app en el celular y vuelve a pedírmelo.' };
  }
  return { dice: 'No entendí qué recordarte ni cuándo. Prueba «recuérdame mañana a las 8 la clase» o «pon una alarma a las 6».' };
}

module.exports = { disponible, urlConexion, callback, conectado, desconectar, manejar };
