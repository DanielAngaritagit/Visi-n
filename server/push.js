// Notificaciones push al celular con Firebase Cloud Messaging (API HTTP v1), aunque la app esté cerrada.
// La nube firma su propio permiso con la cuenta de servicio de Firebase (FIREBASE_SERVICE_ACCOUNT, solo en
// Render) y lo reutiliza ~55 min. Cada celular registra su token al iniciar sesión; los que Firebase da por
// muertos (app desinstalada) se borran solos.
const crypto = require('crypto');
const env = require('./env');
const db = require('./db');

let cuenta = null;
try { if (env.FIREBASE_SERVICE_ACCOUNT) cuenta = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); }
catch { console.error('FIREBASE_SERVICE_ACCOUNT no es un JSON válido: pega el archivo completo de la cuenta de servicio.'); }

const disponible = () => !!(cuenta?.private_key && cuenta?.client_email && cuenta?.project_id);
let acceso = null; // {token, expira}

async function permiso() {
  if (acceso && acceso.expira > Date.now()) return acceso.token;
  const ahora = Math.floor(Date.now() / 1000);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sinFirma = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: cuenta.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600
  })}`;
  const firma = crypto.createSign('RSA-SHA256').update(sinFirma).sign(cuenta.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${sinFirma}.${firma}` }),
    signal: AbortSignal.timeout(15000)
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Firebase rechazó la cuenta de servicio: ' + (j.error_description || j.error));
  acceso = { token: j.access_token, expira: Date.now() + (j.expires_in - 300) * 1000 };
  return acceso.token;
}

// Por qué no llegó la última notificación (para decírtelo en vez de un «no pude» genérico)
let ultimoMotivo = '';
const motivo = () => ultimoMotivo;

// Envía a todos los celulares de la cuenta. datos: solo texto (FCM lo exige así). Devuelve a cuántos llegó.
async function enviar(email, { titulo, texto, datos = {} }) {
  ultimoMotivo = '';
  if (!disponible()) { ultimoMotivo = 'A la nube le falta la llave de Firebase (FIREBASE_SERVICE_ACCOUNT en Render), o no es un JSON válido.'; return 0; }
  const tokens = await db.pushTokens(email);
  if (!tokens.length) { ultimoMotivo = 'Tu celular no está registrado para notificaciones: abre la app de Visión en el celular, con tu sesión iniciada, y acepta el permiso de notificaciones.'; return 0; }
  let enviados = 0;
  for (const token of tokens) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${cuenta.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await permiso(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        token,
        notification: { title: titulo, body: texto },
        data: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, String(v)])),
        android: { priority: 'high', notification: { sound: 'default' } }
      } }),
      signal: AbortSignal.timeout(15000)
    }).catch(() => null);
    if (r?.ok) { enviados++; continue; }
    const j = await r?.json().catch(() => ({}));
    // La app se desinstaló o el token cambió: se borra para no insistir
    if (r && (r.status === 404 || j?.error?.details?.some?.(d => d.errorCode === 'UNREGISTERED'))) {
      await db.deletePushToken(token);
      ultimoMotivo = 'El registro de tu celular había caducado (¿reinstalaste la app?): ábrela una vez para que se registre de nuevo.';
    } else {
      console.error('Push no enviado:', j?.error?.message || r?.status);
      ultimoMotivo = 'Firebase no aceptó la notificación: ' + (j?.error?.message || `error ${r?.status ?? 'de conexión'}`);
    }
  }
  if (enviados) ultimoMotivo = '';
  return enviados;
}

module.exports = { disponible, enviar, motivo };
