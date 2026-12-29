// Datos de Visión en la nube: sesiones, ajustes e historial de conversaciones.
// Con DATABASE_URL usa Neon (PostgreSQL); sin ella guarda todo en memoria (solo para probar en el PC:
// se pierde al reiniciar). Las tablas se crean solas al arrancar.
const env = require('./env');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash text PRIMARY KEY,           -- huella SHA-256 del token; el token real solo vive en la cookie
  email      text NOT NULL,
  creada     timestamptz NOT NULL DEFAULT now(),
  expira     timestamptz NOT NULL,
  agente     text
);
CREATE TABLE IF NOT EXISTS ajustes (
  email       text PRIMARY KEY,
  datos       jsonb NOT NULL DEFAULT '{}',
  actualizado timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS conversaciones (
  id     bigserial PRIMARY KEY,
  email  text NOT NULL,
  rol    text NOT NULL CHECK (rol IN ('user', 'assistant')),
  texto  text NOT NULL,
  origen text,
  creada timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversaciones_email_creada ON conversaciones (email, creada DESC);

-- Copia del Segundo Cerebro (la sube el agente del PC) para responder con el PC apagado
CREATE TABLE IF NOT EXISTS notas (
  ruta      text PRIMARY KEY,           -- ruta dentro del vault, p. ej. «Proyectos/SICA.md»
  titulo    text NOT NULL,
  contenido text NOT NULL,
  mtime     bigint NOT NULL,            -- última modificación en el PC (ms)
  tsv       tsvector GENERATED ALWAYS AS (to_tsvector('spanish', titulo || ' ' || contenido)) STORED
);
CREATE INDEX IF NOT EXISTS notas_tsv ON notas USING gin (tsv);
-- Lo que se anota con el PC apagado; el agente lo escribe en el cerebro al volver
CREATE TABLE IF NOT EXISTS pendientes (
  id        bigserial PRIMARY KEY,
  email     text NOT NULL,
  texto     text NOT NULL,
  creada    timestamptz NOT NULL DEFAULT now(),
  aplicada  timestamptz
);
-- Celulares que reciben notificaciones push (token de Firebase Cloud Messaging)
CREATE TABLE IF NOT EXISTS push_tokens (
  token  text PRIMARY KEY,
  email  text NOT NULL,
  creado timestamptz NOT NULL DEFAULT now()
);
-- Permiso duradero de Google Calendar y Tasks, cifrado (la clave vive en Render, no aquí)
CREATE TABLE IF NOT EXISTS google_tokens (
  email       text PRIMARY KEY,
  cifrado     text NOT NULL,
  actualizado timestamptz NOT NULL DEFAULT now()
);
-- Gastos e ingresos por voz («gasté 18 mil en almuerzo», «me pagaron 200 mil»)
CREATE TABLE IF NOT EXISTS movimientos (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  tipo        text NOT NULL CHECK (tipo IN ('gasto', 'ingreso')),
  monto       numeric(14, 2) NOT NULL CHECK (monto > 0),
  categoria   text NOT NULL,
  descripcion text NOT NULL,
  fecha       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS movimientos_email_fecha ON movimientos (email, fecha);
-- Pendientes que son una nota entera (la revisión semanal): el PC la escribe en esa ruta del vault
ALTER TABLE pendientes ADD COLUMN IF NOT EXISTS ruta text;
`;

// Para diagnosticar una DATABASE_URL mal pegada sin mostrar la contraseña
function describeUrl(url) {
  const times = (url.match(/postgres(ql)?:\/\//g) || []).length;
  const masked = url.replace(/(:\/\/[^:/@]+:)[^@]*@/g, '$1****@');
  const notes = [];
  if (times !== 1) notes.push(`aparece ${times} veces «postgresql://»: hay ${times > 1 ? 'dos direcciones pegadas juntas' : 'que empezar con postgresql://'}`);
  if (/\s/.test(url)) notes.push('tiene espacios o saltos de línea');
  if (/^['"]|['"]$/.test(url)) notes.push('tiene comillas al inicio o al final (no van)');
  return `${masked} (${url.length} caracteres)${notes.length ? ' → ' + notes.join('; ') : ''}`;
}

let pool = null;
const mem = { sesiones: new Map(), ajustes: new Map(), conversaciones: [], notas: new Map(), pendientes: [], google: new Map(), push: new Map(), movimientos: [] };

async function init() {
  if (!env.DATABASE_URL) {
    console.warn('Sin DATABASE_URL: sesiones, ajustes e historial en memoria (solo para pruebas locales).');
    return;
  }
  const { Pool } = require('pg');
  // pg ya trata sslmode=require como verify-full (certificado verificado); se escribe explícito para que
  // quede claro y no aparezca el aviso de seguridad en cada arranque
  const connectionString = env.DATABASE_URL.replace(/sslmode=(require|prefer|verify-ca)\b/, 'sslmode=verify-full');
  // Neon suspende la base cuando no se usa: pocas conexiones y que se cierren solas
  pool = new Pool({ connectionString, max: 3, idleTimeoutMillis: 30000, connectionTimeoutMillis: 15000 });
  pool.on('error', e => console.error('Error de conexión con Neon:', e.message));
  try {
    await pool.query(SCHEMA);
  } catch (e) {
    if (e.code === 'ENOTFOUND') throw new Error(`no existe el servidor «${e.hostname}». Revisa que DATABASE_URL esté completa (las de Neon terminan en .neon.tech).\n  DATABASE_URL leída (sin contraseña): ${describeUrl(env.DATABASE_URL)}`);
    if (e.code === '28P01') throw new Error('Neon rechazó el usuario o la contraseña de DATABASE_URL.');
    throw e;
  }
  console.log('Conectado a Neon.');
}

const q = (sql, params) => pool.query(sql, params);

async function createSession(tokenHash, email, agent, days) {
  const expira = new Date(Date.now() + days * 864e5);
  if (!pool) return void mem.sesiones.set(tokenHash, { email, expira });
  await q('INSERT INTO sesiones (token_hash, email, expira, agente) VALUES ($1, $2, $3, $4)', [tokenHash, email, expira, agent]);
}

// La sesión se renueva sola mientras la uses: si le quedan menos de `dias - 1` días vuelve a durar `dias`
// (como mucho una escritura al día). Antes vencía a los 30 días aunque usaras Visión a diario.
async function sessionEmail(tokenHash, dias = 30) {
  if (!pool) {
    const s = mem.sesiones.get(tokenHash);
    if (!s || s.expira <= new Date()) return null;
    if (s.expira - Date.now() < (dias - 1) * 864e5) s.expira = new Date(Date.now() + dias * 864e5);
    return s.email;
  }
  const r = await q('SELECT email, expira FROM sesiones WHERE token_hash = $1 AND expira > now()', [tokenHash]);
  const s = r.rows[0];
  if (!s) return null;
  if (new Date(s.expira) - Date.now() < (dias - 1) * 864e5) {
    await q('UPDATE sesiones SET expira = $2 WHERE token_hash = $1', [tokenHash, new Date(Date.now() + dias * 864e5)])
      .catch(e => console.error('No pude renovar la sesión:', e.message));
  }
  return s.email;
}

async function deleteSession(tokenHash) {
  if (!pool) return void mem.sesiones.delete(tokenHash);
  await q('DELETE FROM sesiones WHERE token_hash = $1', [tokenHash]);
}

async function purgeSessions() {
  if (!pool) { for (const [k, s] of mem.sesiones) if (s.expira <= new Date()) mem.sesiones.delete(k); return; }
  await q('DELETE FROM sesiones WHERE expira <= now()');
}

async function getSettings(email) {
  if (!pool) return mem.ajustes.get(email) || {};
  const r = await q('SELECT datos FROM ajustes WHERE email = $1', [email]);
  return r.rows[0]?.datos || {};
}

async function saveSettings(email, datos) {
  if (!pool) return void mem.ajustes.set(email, datos);
  await q(`INSERT INTO ajustes (email, datos) VALUES ($1, $2)
           ON CONFLICT (email) DO UPDATE SET datos = EXCLUDED.datos, actualizado = now()`, [email, datos]);
}

// Cambia solo las claves dadas (la fusión la hace Postgres): aunque falle una lectura previa, no se borra el resto
async function mergeSettings(email, cambios) {
  if (!pool) return void mem.ajustes.set(email, { ...(mem.ajustes.get(email) || {}), ...cambios });
  await q(`INSERT INTO ajustes (email, datos) VALUES ($1, $2)
           ON CONFLICT (email) DO UPDATE SET datos = ajustes.datos || EXCLUDED.datos, actualizado = now()`, [email, cambios]);
}

async function addHistory(email, items) {
  if (!pool) { for (const it of items) mem.conversaciones.push({ email, ...it, creada: new Date() }); return; }
  for (const it of items) await q('INSERT INTO conversaciones (email, rol, texto, origen) VALUES ($1, $2, $3, $4)', [email, it.rol, it.texto, it.origen || null]);
}

async function getHistory(email, limit) {
  if (!pool) return mem.conversaciones.filter(c => c.email === email).slice(-limit).map(({ rol, texto, origen, creada }) => ({ rol, texto, origen, creada }));
  const r = await q('SELECT rol, texto, origen, creada FROM conversaciones WHERE email = $1 ORDER BY creada DESC, id DESC LIMIT $2', [email, limit]);
  return r.rows.reverse();
}

/* ---------- Copia del Segundo Cerebro ---------- */

// ruta → mtime de lo que ya está en la copia (para que el agente suba solo lo nuevo o modificado)
async function notesManifest() {
  if (!pool) return new Map([...mem.notas].map(([r, n]) => [r, n.mtime]));
  const r = await q('SELECT ruta, mtime FROM notas');
  return new Map(r.rows.map(n => [n.ruta, Number(n.mtime)]));
}

async function upsertNotes(items) {
  for (const n of items) {
    if (!pool) { mem.notas.set(n.ruta, n); continue; }
    await q(`INSERT INTO notas (ruta, titulo, contenido, mtime) VALUES ($1, $2, $3, $4)
             ON CONFLICT (ruta) DO UPDATE SET titulo = EXCLUDED.titulo, contenido = EXCLUDED.contenido, mtime = EXCLUDED.mtime`,
      [n.ruta, n.titulo, n.contenido, n.mtime]);
  }
}

async function deleteNotes(rutas) {
  if (!rutas.length) return;
  if (!pool) { rutas.forEach(r => mem.notas.delete(r)); return; }
  await q('DELETE FROM notas WHERE ruta = ANY($1)', [rutas]);
}

// Notas relacionadas con una pregunta: búsqueda de texto completo en español; si no hay coincidencias,
// cualquier palabra de la pregunta. Siempre incluye «00 Inicio.md», que enlaza todo lo importante.
async function brainContext(question, limit = 5) {
  const words = String(question).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9ñ]{4,}/g) || [];
  let rows;
  if (!pool) {
    rows = [...mem.notas.values()]
      .map(n => ({ ...n, score: words.filter(w => (n.titulo + ' ' + n.contenido).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(w)).length }))
      .filter(n => n.score).sort((a, b) => b.score - a.score).slice(0, limit);
  } else {
    rows = (await q(`SELECT ruta, titulo, contenido FROM notas, websearch_to_tsquery('spanish', $1) consulta
                     WHERE tsv @@ consulta ORDER BY ts_rank(tsv, consulta) DESC LIMIT $2`, [question, limit])).rows;
    if (!rows.length && words.length) {
      rows = (await q(`SELECT ruta, titulo, contenido FROM notas, to_tsquery('spanish', $1) consulta
                       WHERE tsv @@ consulta ORDER BY ts_rank(tsv, consulta) DESC LIMIT $2`, [words.join(' | '), limit])).rows;
    }
  }
  // Siempre: 00 Inicio (enlaza todo) y tu perfil (quién eres, para personalizar la respuesta)
  for (const ruta of ['Yo/Perfil.md', '00 Inicio.md']) {
    const n = pool ? (await q('SELECT ruta, titulo, contenido FROM notas WHERE ruta = $1', [ruta])).rows[0] : mem.notas.get(ruta);
    if (n && !rows.some(r => r.ruta === n.ruta)) rows.unshift(n);
  }

  // Como en Obsidian: se siguen los enlaces [[…]] de las líneas que mencionan algo de la pregunta,
  // incluso palabras cortas («CV» → «- [ ] [[Perfil]]: ajustes al CV» → Perfil.md)
  const plain = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const STOP = new Set(['mi', 'me', 'de', 'la', 'el', 'en', 'que', 'como', 'los', 'las', 'un', 'una', 'por', 'para', 'con', 'es', 'lo', 'se', 'su', 'tu', 'te', 'al', 'del', 'mis', 'ves', 'hay', 'cual', 'cuales', 'sobre']);
  const tokens = (plain(question).match(/[a-z0-9ñ]{2,}/g) || []).filter(t => !STOP.has(t));
  const linked = new Set();
  for (const n of rows) for (const line of n.contenido.split('\n')) {
    if (!tokens.some(t => new RegExp(`\\b${t}\\b`).test(plain(line)))) continue;
    for (const [, name] of line.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)) linked.add(name.trim() + '.md');
  }
  const missing = [...linked].filter(f => !rows.some(n => n.ruta === f || n.ruta.endsWith('/' + f)));
  if (missing.length) {
    const extra = pool
      ? (await q(`SELECT ruta, titulo, contenido FROM notas WHERE regexp_replace(ruta, '^.*/', '') = ANY($1)`, [missing])).rows
      : [...mem.notas.values()].filter(n => missing.includes(n.ruta.split('/').pop()));
    rows.push(...extra.slice(0, 4));
  }
  return rows.slice(0, limit + 6).map(({ ruta, titulo, contenido }) => ({ ruta, titulo, contenido: contenido.slice(0, 8000) }));
}

async function brainStats() {
  if (!pool) return { notas: mem.notas.size };
  const r = await q('SELECT count(*)::int AS notas FROM notas');
  return r.rows[0];
}

// ruta: si es una nota entera (p. ej. la revisión semanal), dónde la escribe el PC; sin ruta va a Capturas.md
async function addPending(email, texto, ruta = null) {
  if (!pool) { mem.pendientes.push({ id: mem.pendientes.length + 1, email, texto, ruta, creada: new Date(), aplicada: null }); return; }
  await q('INSERT INTO pendientes (email, texto, ruta) VALUES ($1, $2, $3)', [email, texto, ruta]);
}

async function pendingList() {
  if (!pool) return mem.pendientes.filter(p => !p.aplicada).map(({ id, texto, ruta, creada }) => ({ id, texto, ruta, creada }));
  return (await q('SELECT id, texto, ruta, creada FROM pendientes WHERE aplicada IS NULL ORDER BY id')).rows;
}

async function markApplied(ids) {
  if (!ids.length) return;
  if (!pool) { mem.pendientes.forEach(p => { if (ids.includes(p.id)) p.aplicada = new Date(); }); return; }
  await q('UPDATE pendientes SET aplicada = now() WHERE id = ANY($1)', [ids]);
}

/* ---------- Permiso de Google Calendar y Tasks (cifrado por google.js) ---------- */
async function getGoogleToken(email) {
  if (!pool) return mem.google.get(email) || null;
  return (await q('SELECT cifrado FROM google_tokens WHERE email = $1', [email])).rows[0]?.cifrado || null;
}
async function saveGoogleToken(email, cifrado) {
  if (!pool) return void mem.google.set(email, cifrado);
  await q(`INSERT INTO google_tokens (email, cifrado) VALUES ($1, $2)
           ON CONFLICT (email) DO UPDATE SET cifrado = EXCLUDED.cifrado, actualizado = now()`, [email, cifrado]);
}
async function deleteGoogleToken(email) {
  if (!pool) return void mem.google.delete(email);
  await q('DELETE FROM google_tokens WHERE email = $1', [email]);
}

// Una nota de la copia del cerebro (p. ej. «00 Inicio.md», con los pendientes globales)
async function getNote(ruta) {
  if (!pool) return mem.notas.get(ruta)?.contenido || null;
  return (await q('SELECT contenido FROM notas WHERE ruta = $1', [ruta])).rows[0]?.contenido || null;
}

/* ---------- Celulares para notificaciones push ---------- */
async function savePushToken(email, token) {
  if (!pool) return void mem.push.set(token, email);
  await q(`INSERT INTO push_tokens (token, email) VALUES ($1, $2) ON CONFLICT (token) DO UPDATE SET email = EXCLUDED.email, creado = now()`, [token, email]);
}
async function pushTokens(email) {
  if (!pool) return [...mem.push].filter(([, e]) => e === email).map(([t]) => t);
  return (await q('SELECT token FROM push_tokens WHERE email = $1', [email])).rows.map(r => r.token);
}
async function deletePushToken(token) {
  if (!pool) return void mem.push.delete(token);
  await q('DELETE FROM push_tokens WHERE token = $1', [token]);
}

/* ---------- Gastos e ingresos ---------- */
// fecha: opcional (p. ej. «ayer»); sin ella, ahora
async function addMovimiento(email, { tipo, monto, categoria, descripcion, fecha = new Date() }) {
  if (!pool) { const m = { id: mem.movimientos.length + 1, email, tipo, monto, categoria, descripcion, fecha }; mem.movimientos.push(m); return m; }
  return (await q('INSERT INTO movimientos (email, tipo, monto, categoria, descripcion, fecha) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [email, tipo, monto, categoria, descripcion, fecha])).rows[0];
}
// Entre dos fechas (Date), del más viejo al más nuevo
async function movimientos(email, desde, hasta = new Date(Date.now() + 864e5)) {
  if (!pool) return mem.movimientos.filter(m => m.email === email && m.fecha >= desde && m.fecha < hasta);
  return (await q('SELECT id, tipo, monto::float AS monto, categoria, descripcion, fecha FROM movimientos WHERE email = $1 AND fecha >= $2 AND fecha < $3 ORDER BY fecha',
    [email, desde, hasta])).rows;
}
// Borra solo el último que anotaste (por orden de anotación, no por fecha: «la cena de ayer» se anota hoy)
async function borrarUltimoMovimiento(email, tipo = null) {
  if (!pool) { const i = mem.movimientos.findLastIndex(m => m.email === email && (!tipo || m.tipo === tipo)); return i < 0 ? null : mem.movimientos.splice(i, 1)[0]; }
  return (await q(`DELETE FROM movimientos WHERE id = (SELECT id FROM movimientos WHERE email = $1 AND ($2::text IS NULL OR tipo = $2)
                   ORDER BY id DESC LIMIT 1) RETURNING *`, [email, tipo])).rows[0] || null;
}

module.exports = {
  addMovimiento, movimientos, borrarUltimoMovimiento, mergeSettings,
  savePushToken, pushTokens, deletePushToken, getNote,
  init, createSession, sessionEmail, deleteSession, purgeSessions, getSettings, saveSettings, addHistory, getHistory,
  notesManifest, upsertNotes, deleteNotes, brainContext, brainStats, addPending, pendingList, markApplied,
  getGoogleToken, saveGoogleToken, deleteGoogleToken,
  usingNeon: () => !!pool
};
