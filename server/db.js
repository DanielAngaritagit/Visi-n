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
const mem = { sesiones: new Map(), ajustes: new Map(), conversaciones: [] };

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

async function sessionEmail(tokenHash) {
  if (!pool) {
    const s = mem.sesiones.get(tokenHash);
    return s && s.expira > new Date() ? s.email : null;
  }
  const r = await q('SELECT email FROM sesiones WHERE token_hash = $1 AND expira > now()', [tokenHash]);
  return r.rows[0]?.email || null;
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

async function addHistory(email, items) {
  if (!pool) { for (const it of items) mem.conversaciones.push({ email, ...it, creada: new Date() }); return; }
  for (const it of items) await q('INSERT INTO conversaciones (email, rol, texto, origen) VALUES ($1, $2, $3, $4)', [email, it.rol, it.texto, it.origen || null]);
}

async function getHistory(email, limit) {
  if (!pool) return mem.conversaciones.filter(c => c.email === email).slice(-limit).map(({ rol, texto, origen, creada }) => ({ rol, texto, origen, creada }));
  const r = await q('SELECT rol, texto, origen, creada FROM conversaciones WHERE email = $1 ORDER BY creada DESC, id DESC LIMIT $2', [email, limit]);
  return r.rows.reverse();
}

module.exports = { init, createSession, sessionEmail, deleteSession, purgeSessions, getSettings, saveSettings, addHistory, getHistory, usingNeon: () => !!pool };
