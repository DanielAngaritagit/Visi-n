// Claude en la nube, para cuando el PC está apagado: el mismo Claude Code de tu PC (con tu suscripción, vía
// CLAUDE_CODE_OAUTH_TOKEN, que se crea con «claude setup-token»), en modo conversación (no para programar).
// Seguridad: corre en una carpeta vacía, con un entorno que solo trae ese token (nunca DATABASE_URL, AGENT_TOKEN
// ni las otras claves) y sin herramientas salvo buscar en la web: no puede leer archivos ni ejecutar nada.
// Memoria: tu perfil, las notas del cerebro relacionadas (copia en Neon) y la conversación reciente.
// Render gratis tiene 512 MB: se responde una pregunta a la vez (Claude Code ocupa ~250 MB mientras piensa).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');

const TOKEN = (process.env.CLAUDE_CODE_OAUTH_TOKEN || '').trim();
const MODELO = (process.env.CLAUDE_MODEL || 'sonnet').trim();
// El ejecutable nativo del paquete de la plataforma (claude-code-linux-x64 en Render): no depende de que npm haya
// corrido el script de instalación del paquete principal
const BIN = (() => {
  const base = path.join(__dirname, '..', 'node_modules', '@anthropic-ai');
  const plat = `claude-code-${process.platform}-${process.arch}`;
  for (const dir of [plat, `${plat}-musl`]) for (const f of ['claude', 'claude.exe']) {
    const p = path.join(base, dir, f);
    if (fs.existsSync(p)) return p;
  }
  return path.join(__dirname, '..', 'node_modules', '.bin', 'claude');
})();
const CASA = path.join(os.tmpdir(), 'vision-claude'); // HOME y carpeta de trabajo de Claude (vacías)

const disponible = () => !!TOKEN && fs.existsSync(BIN);

const ESTILO = `Eres VISIÓN, el asistente personal de Daniel (estilo JARVIS), y le hablas desde su celular mientras su PC ` +
  `está apagado. Esto es conversación, no programación: háblale como un asistente cercano y con criterio, en español, ` +
  `natural y breve, tuteándolo (tú, nunca usted). Empieza con 1 o 2 frases que respondan (se leen en voz alta) y desarrolla solo si hace falta, sin ` +
  `tablas ni bloques de código. Sus temas: música (rock y trap argentino: Duki, C.R.O, Khea, Neo Pistea, YSY A), videojuegos ` +
  `(Among Us, Warzone, Minecraft…), cine de ciencia ficción (Marvel, DC), su día, estudios, empleo y finanzas. Para noticias ` +
  `o recomendaciones quédate en esos temas. Si pide programar o revisar código, ayuda en corto y dile que con el PC encendido ` +
  `el ingeniero lo hace a fondo. Las horas, en formato de 12 horas. Usa las notas de su Segundo Cerebro que vienen abajo ` +
  `(di de qué nota sale un dato); si algo no está, dilo y no lo inventes. No puedes editar notas ni crear recordatorios: si ` +
  `lo pide, dile que diga «anota que…» o «recuérdame…». Tampoco anotas gastos: si te cuenta que gastó algo, dile que lo diga ` +
  `así: «gasté 18 mil en almuerzo». Puedes buscar en la web para datos actuales.`;

// Conversación de las últimas 6 horas (de cualquier dispositivo), para entender preguntas de seguimiento
async function reciente(email) {
  const limite = Date.now() - 6 * 3600000;
  const items = (await db.getHistory(email, 14).catch(() => [])).filter(m => new Date(m.creada).getTime() > limite);
  const corto = (t, n) => (String(t).length > n ? String(t).slice(0, n) + '…' : String(t));
  return items.map(m => `${m.rol === 'user' ? 'Daniel' : 'Visión'}: ${corto(m.texto, 600)}`).join('\n');
}

function ejecutar(prompt, { profundo = false } = {}) {
  fs.mkdirSync(CASA, { recursive: true });
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'json', '--model', MODELO, '--append-system-prompt', ESTILO,
      '--tools', 'WebSearch', '--allowedTools', 'WebSearch', '--strict-mcp-config', '--no-session-persistence',
      ...(profundo ? [] : ['--effort', 'low'])];
    const hijo = spawn(BIN, args, {
      cwd: CASA,
      // Solo lo imprescindible: ninguna clave de Visión llega a Claude
      env: { PATH: process.env.PATH, HOME: CASA, USERPROFILE: CASA, TMPDIR: os.tmpdir(), LANG: 'es_CO.UTF-8',
        CLAUDE_CODE_OAUTH_TOKEN: TOKEN, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      windowsHide: true
    });
    let out = '', err = '';
    const reloj = setTimeout(() => { hijo.kill(); reject(new Error('Claude tardó demasiado en responder.')); }, 150000);
    hijo.stdout.on('data', d => { out += d; });
    hijo.stderr.on('data', d => { err += d; });
    hijo.stdin.on('error', () => {});
    hijo.on('error', e => { clearTimeout(reloj); reject(new Error('No pude iniciar Claude en la nube: ' + e.message)); });
    hijo.on('close', () => {
      clearTimeout(reloj);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(/auth|token|login|401/i.test(j.result || '') ? 'El token de Claude en Render no es válido o venció (créalo de nuevo con «claude setup-token»).' : j.result || 'Claude devolvió un error.'));
        resolve(String(j.result || '').trim());
      } catch { reject(new Error((err || 'Respuesta vacía de Claude.').trim().slice(0, 300))); }
    });
    hijo.stdin.end(prompt);
  });
}

// Una foto («¿qué es esto?»): se le manda a Claude como imagen (entrada stream-json) y se lee el resultado final
// Tipo de imagen por sus primeros bytes (en base64): PNG «iVBOR», GIF «R0lG», WebP «UklGR»; si no, JPEG
const tipoImagen = b64 => (b64.startsWith('iVBOR') ? 'image/png' : b64.startsWith('R0lG') ? 'image/gif' : b64.startsWith('UklGR') ? 'image/webp' : 'image/jpeg');

function ejecutarConImagen(jpegBase64, pregunta, sistema) {
  fs.mkdirSync(CASA, { recursive: true });
  return new Promise((resolve, reject) => {
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', MODELO,
      '--append-system-prompt', sistema, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--effort', 'low'];
    const hijo = spawn(BIN, args, {
      cwd: CASA,
      env: { PATH: process.env.PATH, HOME: CASA, USERPROFILE: CASA, TMPDIR: os.tmpdir(), LANG: 'es_CO.UTF-8',
        CLAUDE_CODE_OAUTH_TOKEN: TOKEN, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      windowsHide: true
    });
    let buf = '', err = '', listo = false;
    const fin = (fn, v) => { if (listo) return; listo = true; clearTimeout(reloj); hijo.kill(); fn(v); };
    const reloj = setTimeout(() => fin(reject, new Error('Claude tardó demasiado mirando la foto.')), 90000);
    hijo.stdout.on('data', d => {
      buf += d;
      let n;
      while ((n = buf.indexOf('\n')) >= 0) {
        const linea = buf.slice(0, n); buf = buf.slice(n + 1);
        let j; try { j = JSON.parse(linea); } catch { continue; }
        if (j.type === 'result') j.is_error ? fin(reject, new Error(j.result || 'Claude no pudo mirar la foto.')) : fin(resolve, String(j.result || '').trim());
      }
    });
    hijo.stderr.on('data', d => { err += d; });
    hijo.stdin.on('error', () => {});
    hijo.on('error', e => fin(reject, new Error('No pude iniciar Claude en la nube: ' + e.message)));
    hijo.on('close', () => fin(reject, new Error((err || 'Claude no respondió.').trim().slice(0, 300))));
    hijo.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: [
      // El celular manda JPEG; la app de Windows puede mandar PNG (capturas de pantalla) o lo que elijas
      { type: 'image', source: { type: 'base64', media_type: tipoImagen(jpegBase64), data: jpegBase64 } },
      { type: 'text', text: pregunta }
    ] } }) + '\n');
  });
}

const OJOS = `Eres VISIÓN, el asistente personal de Daniel, y estás mirando una foto o captura de pantalla que te mandó (desde el celular o el PC). Responde en ` +
  `español: empieza con 1 o 2 frases que respondan lo que pregunta (se leen en voz alta) y después, solo si hace falta, el ` +
  `detalle, sin tablas. Si hay texto en otro idioma y pide traducir, tradúcelo completo. Si son cuentas, facturas o precios, haz ` +
  `las cuentas (pesos colombianos si no se ve otra moneda). Si es un error de software, explica la causa y cómo arreglarlo. Si ` +
  `algo no se distingue bien, dilo en vez de inventar.`;

async function mirar(jpegBase64, pregunta) {
  if (!disponible()) { const e = new Error('Claude no está configurado en la nube.'); e.status = 503; throw e; }
  const turno = cola.then(() => ejecutarConImagen(jpegBase64, pregunta, OJOS));
  cola = turno.catch(() => {});
  return (await turno) || 'No logré ver nada claro en la foto. ¿La tomas otra vez?';
}

// Una pregunta a la vez (por la memoria de Render)
let cola = Promise.resolve();
async function preguntar(email, texto, { profundo = false } = {}) {
  if (!disponible()) {
    const e = new Error(TOKEN ? 'Claude Code no está instalado en la nube.' : 'Falta CLAUDE_CODE_OAUTH_TOKEN en Render.');
    e.status = 503;
    throw e;
  }
  const [notas, previo] = await Promise.all([db.brainContext(texto).catch(() => []), reciente(email)]);
  const ahora = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota', dateStyle: 'full', timeStyle: 'short', hour12: true });
  const prompt = `[${ahora}]\n\n` +
    (notas.length ? `--- Notas de su Segundo Cerebro (copia en la nube) ---\n${notas.map(n => `=== ${n.ruta} ===\n${n.contenido.slice(0, 5000)}`).join('\n\n')}\n--- Fin de las notas ---\n\n` : '') +
    (previo ? `--- Lo que hablaron hace poco ---\n${previo}\n--- Fin ---\n\n` : '') +
    `Daniel: ${texto}`;
  const turno = cola.then(() => ejecutar(prompt, { profundo }));
  cola = turno.catch(() => {});
  return { dice: (await turno) || '…', notas: notas.length };
}

module.exports = { disponible, preguntar, mirar };
