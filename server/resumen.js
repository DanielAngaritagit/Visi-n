// Resumen del día («Buenos días, Visión»): clima de donde estés (Bucaramanga si no se sabe), eventos de hoy (Calendar), tareas pendientes
// (Tasks), el dólar (TRM oficial) y el pendiente más urgente del cerebro. Lo arma la nube sin usar IA (rápido y
// sin cuota). Cada parte es independiente: si una falla, el resumen sale sin ella.
// Todos los días a las 7:00 a. m. GitHub Actions despierta a Render y llega como notificación al celular.
const db = require('./db');
const google = require('./google');
const noticias = require('./noticias');
const correo = require('./correo');
const gastos = require('./gastos');

const CIUDAD = { nombre: 'Bucaramanga', lat: 7.1193, lon: -73.1227 };
const ZONA = 'America/Bogota';
const colombia = (ms = Date.now()) => new Date(ms - 5 * 3600000); // sus campos UTC son la hora de Colombia
const hora12 = d => d.toLocaleTimeString('es-CO', { timeZone: ZONA, hour: 'numeric', minute: '2-digit', hour12: true });
const conTope = (p, ms = 12000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('tardó demasiado')), ms))]);

// Códigos del clima de la OMM que usa Open-Meteo → cómo está el cielo ahora
function cielo(c) {
  if (c === 0) return 'está despejado';
  if (c <= 2) return 'está parcialmente nublado';
  if (c === 3) return 'está nublado';
  if (c <= 48) return 'hay niebla';
  if (c <= 57) return 'está lloviznando';
  if (c <= 67) return 'está lloviendo';
  if (c <= 77) return 'está nevando';
  if (c <= 82) return 'hay chubascos';
  return 'hay tormenta';
}

// Nombre del lugar para unas coordenadas (OpenStreetMap, gratis y sin clave; se guarda para no repetir la consulta)
const lugares = new Map();
async function nombreDelLugar(lat, lon) {
  const clave = `${lat.toFixed(2)},${lon.toFixed(2)}`; // ~1 km
  if (lugares.has(clave)) return lugares.get(clave);
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=12&accept-language=es&lat=${lat}&lon=${lon}`, {
    headers: { 'User-Agent': 'VISION-asistente-personal/1.0 (uso personal)' }, signal: AbortSignal.timeout(8000)
  });
  const a = (await r.json()).address || {};
  const nombre = a.city || a.town || a.village || a.municipality || a.suburb || a.county || a.state || null;
  if (nombre) lugares.set(clave, nombre);
  return nombre;
}

// Dónde estás: la ubicación que manda el dispositivo al pedir el resumen (y se recuerda para el de las 7 a. m.);
// si no llega ninguna, la última guardada; si nunca hubo, Bucaramanga
async function ubicacion(email, lat, lon) {
  const valida = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180;
  if (valida(lat, lon)) {
    const nombre = await nombreDelLugar(lat, lon).catch(() => null) || 'donde estás';
    const u = { lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000, nombre }; // ~100 m: suficiente para el clima
    await db.mergeSettings(email, { ubicacion: u }).catch(e => console.error('Resumen: no guardé la ubicación:', e.message));
    return u;
  }
  const guardada = (await db.getSettings(email).catch(() => ({}))).ubicacion;
  return guardada && valida(guardada.lat, guardada.lon) ? guardada : CIUDAD;
}

async function clima({ lat, lon, nombre } = CIUDAD) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=${encodeURIComponent(ZONA)}` +
    '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1';
  const j = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
  const ahora = Math.round(j.current.temperature_2m), max = Math.round(j.daily.temperature_2m_max[0]), min = Math.round(j.daily.temperature_2m_min[0]);
  const lluvia = j.daily.precipitation_probability_max[0];
  return `${nombre === 'donde estás' ? 'Donde estás' : `En ${nombre}`} hay ${ahora} °C y ${cielo(j.current.weather_code)}; hoy entre ${min} y ${max} °C` +
    (lluvia >= 20 ? `, con ${lluvia} % de probabilidad de lluvia${lluvia >= 60 ? ': lleva paraguas' : ''}.` : ', sin lluvia a la vista.');
}

async function eventos(email) {
  const hoy = colombia().toISOString().slice(0, 10);
  const j = await google.leer(email, 'https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=8' +
    `&timeMin=${encodeURIComponent(`${hoy}T00:00:00-05:00`)}&timeMax=${encodeURIComponent(`${hoy}T23:59:59-05:00`)}`);
  const lista = (j.items || []).filter(e => e.status !== 'cancelled');
  if (!lista.length) return 'No tienes eventos en el calendario hoy.';
  const uno = e => e.start?.dateTime ? `a las ${hora12(new Date(e.start.dateTime))} ${e.summary || 'un evento'}` : `${e.summary || 'un evento'} (todo el día)`;
  return `Tienes ${lista.length === 1 ? 'un evento' : `${lista.length} eventos`} hoy: ${lista.slice(0, 4).map(uno).join('; ')}${lista.length > 4 ? ', y más' : ''}.`;
}

async function tareas(email) {
  const j = await google.leer(email, 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=50');
  const lista = (j.items || []).filter(t => t.title?.trim());
  if (!lista.length) return 'No tienes tareas pendientes.';
  const hoy = colombia().toISOString().slice(0, 10);
  const vencidas = lista.filter(t => t.due && t.due.slice(0, 10) < hoy).length;
  const paraHoy = lista.filter(t => t.due?.slice(0, 10) === hoy);
  // Primero las de hoy, luego las vencidas, luego el resto
  const primera = paraHoy[0] || lista.filter(t => t.due).sort((a, b) => a.due.localeCompare(b.due))[0] || lista[0];
  return `Tienes ${lista.length} tarea${lista.length === 1 ? '' : 's'} pendiente${lista.length === 1 ? '' : 's'}` +
    (paraHoy.length ? `, ${paraHoy.length} para hoy` : '') + (vencidas ? ` y ${vencidas} vencida${vencidas === 1 ? '' : 's'}` : '') +
    `; la primera: ${primera.title.trim()}.`;
}

// La TRM cambia una vez al día y datos.gov.co tarda ~10 s: se guarda 6 horas
let trm = null; // {valor, at}
async function dolar() {
  if (!trm || Date.now() - trm.at > 6 * 3600000) {
    const j = await (await fetch('https://www.datos.gov.co/resource/32sa-8pi3.json?$limit=1&$order=vigenciadesde%20DESC', { signal: AbortSignal.timeout(25000) })).json();
    const valor = Math.round(Number(j[0]?.valor));
    if (!valor) throw new Error('la TRM llegó vacía');
    trm = { valor, at: Date.now() };
  }
  return `El dólar está a ${trm.valor.toLocaleString('es-CO')} pesos.`;
}

// El primer pendiente sin marcar de «📌 Pendientes globales» en 00 Inicio.md (copia del cerebro en la nube)
async function pendiente() {
  const inicio = await db.getNote('00 Inicio.md');
  const seccion = inicio?.split(/\n#+ .*Pendientes/i)[1]?.split(/\n#+ /)[0] || '';
  const p = /^\s*- \[ \] (.+)$/m.exec(seccion)?.[1];
  if (!p) throw new Error('sin pendientes');
  const limpio = p.split('→')[0].replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a).replace(/[*_`~]|[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '').replace(/\s+/g, ' ').trim();
  return `Tu pendiente más urgente: ${limpio}.`;
}

// Devuelve {dice: texto completo (para leer en voz alta), corto: versión para la notificación}
// lat/lon: dónde estás al pedirlo (opcional)
async function armar(email, { lat, lon } = {}) {
  // El nombre de tus Ajustes («Daniel»), no el de Google («Keiner Daniel»)
  const nombre = (await db.getSettings(email).catch(() => ({}))).name?.trim() || 'Daniel';
  const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v)); // (Number(null) sería 0)
  const lugar = await ubicacion(email, num(lat), num(lon));
  const ahora = colombia();
  const saludo = ahora.getUTCHours() < 12 ? 'Buenos días' : ahora.getUTCHours() < 19 ? 'Buenas tardes' : 'Buenas noches';
  const fecha = new Date().toLocaleDateString('es-CO', { timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long' });
  const conectado = await google.conectado(email).catch(e => { console.error('Resumen: no pude saber si Google está conectado:', e.message); return false; });
  const partes = await Promise.allSettled([
    conTope(clima(lugar)),
    conectado ? conTope(eventos(email)) : Promise.reject(new Error('sin Google')),
    conectado ? conTope(tareas(email)) : Promise.reject(new Error('sin Google')),
    conectado ? conTope(correo.paraResumen(email)) : Promise.reject(new Error('sin Google')),
    conTope(gastos.paraResumen(email)), // lo que gastaste ayer y en el mes (si anotas gastos)
    conTope(dolar(), 26000),
    conTope(pendiente()),
    conTope(noticias.titulares()) // solo de tus temas (trap, rock, cine, videojuegos)
  ]);
  const [cl, ev, ta, co, ga, do_, pe, no] = partes.map(p => (p.status === 'fulfilled' ? p.value : null));
  for (const p of partes) if (p.status === 'rejected' && !/sin (Google|pendientes|dato)|falta tu permiso/.test(p.reason?.message)) console.error('Resumen del día:', p.reason?.message);
  const cuerpo = [cl, ev, ta, co, ga, do_, pe, no].filter(Boolean);
  const dice = `${saludo}, ${nombre}. Hoy es ${fecha}. ${cuerpo.join(' ')}` + (conectado ? '' : ' (Para ver tu agenda y tus tareas, di «conecta Google».)');
  // Notificación: lo esencial (clima, cuántos eventos y tareas)
  const corto = [cl?.replace(/; hoy.*$/, '.'), ev?.split(':')[0] + (ev?.includes(':') ? '.' : ''), ta?.split(';')[0] + (ta ? '.' : '')].filter(x => x && !x.startsWith('undefined')).join(' ') +
    // En la notificación también: si Google se desconectó, el resumen pierde la agenda y nadie lo notaría
    (conectado ? '' : ' ⚠️ Google desconectado: di «conecta Google».');
  return { dice, corto, titulo: `☀️ ${saludo}, ${nombre}` };
}

module.exports = { armar, ubicacion, CIUDAD };
