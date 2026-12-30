// Puente local de VISIÓN (Jarvis OS): conecta el HUD con Claude Code (tu plan Pro) y con la memoria (vault de Obsidian).
// Lo mantiene encendido puente-supervisor.js (arranca con Windows). A mano: node puente-claude.js → http://127.0.0.1:8765
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Subagentes en primer plano: si corren en segundo plano, Claude emite un "result" antes de que terminen
// y la respuesta real llegaría después, mezclada con la siguiente pregunta. Lo heredan todos los `claude` que se lanzan.
process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1';

const PORT = Number(process.env.VISION_PORT) || 8765;
const MODEL = process.env.VISION_MODEL || 'sonnet';
// Solo Visión servida por el Apache de este PC (puerto 80) puede usar el puente. Antes valía cualquier puerto de
// localhost: una página de otro servidor local (p. ej. uno de desarrollo en :3000) podía darle órdenes al motor.
// (La app de escritorio y el agente de la nube también se presentan como http://localhost.)
const ALLOWED = /^http:\/\/(localhost|127\.0\.0\.1)(:80)?$/;

const DOCS = [path.join(os.homedir(), 'OneDrive', 'Documentos'), path.join(os.homedir(), 'Documents')].find(fs.existsSync) || os.homedir();
const VAULT = process.env.VISION_VAULT || path.join(DOCS, 'SegundoCerebro');
const LOGS = path.join(VAULT, 'Visión', 'Conversaciones');
for (const d of ['Diario', 'Visión/Conversaciones', 'Visión/Entregables']) fs.mkdirSync(path.join(VAULT, d), { recursive: true });

// Claude Code trabaja dentro del vault: lee/escribe notas, usa las skills, Gmail y Calendar.
// Lo que no esté en esta lista queda bloqueado (no hay quien apruebe permisos en modo -p).
// Agent: solo para delegar en el subagente ingeniero-senior (~/.claude/agents/ingeniero-senior.md); otros quedan bloqueados.
const TOOLS = 'Read,Write,Edit,Glob,Grep,Skill,WebSearch,Agent';
const ALLOWED_TOOLS = [
  'Read', 'Glob', 'Grep', 'Skill', 'WebSearch', 'Edit(./**)', 'Write(./**)', 'Agent(ingeniero-senior)',
  'mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__get_thread', 'mcp__claude_ai_Gmail__get_message',
  'mcp__claude_ai_Gmail__list_labels', 'mcp__claude_ai_Gmail__create_draft',
  'mcp__claude_ai_Google_Calendar__list_events', 'mcp__claude_ai_Google_Calendar__search_events',
  'mcp__claude_ai_Google_Calendar__get_event', 'mcp__claude_ai_Google_Calendar__list_calendars',
  'mcp__claude_ai_Google_Calendar__create_event',
  // Drive, Docs, Sheets y Slides: leer, crear y editar (sin compartir, borrar ni vaciar)
  'mcp__claude_ai_Google_Drive__search_files', 'mcp__claude_ai_Google_Drive__list_recent_files',
  'mcp__claude_ai_Google_Drive__read_file_content', 'mcp__claude_ai_Google_Drive__get_file_metadata',
  'mcp__claude_ai_Google_Drive__download_file_content', 'mcp__claude_ai_Google_Drive__create_file',
  'mcp__claude_ai_Google_Drive__update_file', 'mcp__claude_ai_Google_Drive__copy_file',
  'mcp__claude_ai_Google_Docs__read_doc', 'mcp__claude_ai_Google_Docs__update_doc',
  'mcp__claude_ai_Google_Sheets__get_spreadsheet', 'mcp__claude_ai_Google_Sheets__get_values',
  'mcp__claude_ai_Google_Sheets__append_values', 'mcp__claude_ai_Google_Sheets__update_values',
  'mcp__claude_ai_Google_Sheets__update_formulas', 'mcp__claude_ai_Google_Sheets__insert_dimension',
  'mcp__claude_ai_Google_Sheets__update_spreadsheet',
  'mcp__claude_ai_Google_Slides__read_presentation', 'mcp__claude_ai_Google_Slides__read_slide_page',
  'mcp__claude_ai_Google_Slides__update_presentation'
];

const today = (offset = 0) => new Date(Date.now() + offset * 864e5).toLocaleDateString('sv');

const SYSTEM = `Responde como VISIÓN, en español. Tutea a Daniel (tú, nunca usted) con un tono cercano y natural, sin ` +
  `frases de robot como «mensaje corto y ambiguo». Empieza con 1 o 2 frases que resuman la respuesta, porque se leerán en voz alta; ` +
  `después desarrolla solo si hace falta (markdown permitido). No narres lo que vas a hacer ("voy a revisar…"): hazlo y responde. ` +
  `Si recibes una investigación de Gemini, úsala y contrástala con tu criterio; no inventes datos. ` +
  `Las horas, siempre en formato de 12 horas (por ejemplo «7:45 p. m.»). ` +
  // Lo que llega suele venir dictado: errores de transcripción y comandos que Visión no reconoció
  `Los mensajes suelen venir dictados por voz y pueden traer errores de transcripción: interpreta la intención más ` +
  `probable (p. ej. «Warsaw» = Warzone, «a ver YouTube» = abre YouTube). Visión abre y cierra apps, juegos, sitios y música ` +
  `y controla el PC por su cuenta («abre X», «cierra X», «pon X», «apaga el PC», «sube el brillo», «toma una captura»); si te llega una orden así es que no la reconoció: no busques en el cerebro, responde ` +
  `en una frase qué entendiste y cómo pedirlo. Si el mensaje es corto o ambiguo, pregunta en una sola frase, sin listas. ` +
  // Los recordatorios, tareas y alarmas los crea Visión (Calendar, Tasks y el Reloj del celular), no tú
  `Recordatorios, tareas, alarmas y temporizadores los crea Visión cuando Daniel dice «recuérdame…», «agrega a mis tareas…» o ` +
  `«pon una alarma…»; si te llega un pedido así, no lo crees tú ni digas que lo hiciste: dile cómo pedirlo. Nunca afirmes haber ` +
  `hecho algo que no hiciste con tus herramientas. ` +
  // Memoria de conversaciones anteriores (cada sesión empieza en blanco)
  `Tus conversaciones anteriores con Daniel están en Visión/Conversaciones/AAAA-MM-DD.md (un archivo por día). Si pregunta ` +
  `por algo que hablaron antes («¿de qué hablamos ayer?», «¿qué te dije de…?», «¿te acuerdas de…?»), búscalo ahí con ` +
  `Grep o Read antes de responder, y di de qué día es. ` +
  // Consultas técnicas de fondo: las resuelve el subagente ingeniero-senior (consulta y guarda experiencias en el cerebro)
  `Si Daniel nombra al «ingeniero» (o «ingeniero senior»), o pide analizar, diseñar, revisar o depurar software, arquitectura, ` +
  `bases de datos o ciberseguridad con profundidad, delega en el subagente ingeniero-senior con la herramienta Agent, ` +
  `pasándole todo el contexto. Luego resume su respuesta con tu estilo (1–2 frases para la voz y después el detalle) y ` +
  `conserva su línea «Memoria:». Para charla o preguntas técnicas rápidas, responde tú sin delegar.`;
const BASE_ARGS = [
  '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', MODEL,
  '--append-system-prompt', SYSTEM,
  '--tools', TOOLS, '--allowedTools', ...ALLOWED_TOOLS,
  '--no-session-persistence'
];

// Lee la salida stream-json de Claude Code: texto en vivo (onDelta) y resultado final
function wireEvents(stream, getPending) {
  let buf = '';
  stream.on('data', d => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n); buf = buf.slice(n + 1);
      let j; try { j = JSON.parse(line); } catch { continue; }
      const p = getPending();
      if (!p) continue;
      const ev = j.type === 'stream_event' ? j.event : null;
      // Un mensaje nuevo tras usar herramientas reemplaza al texto anterior (la respuesta final es la última)
      if (ev?.type === 'message_start' && p.hadText) { p.hadText = false; p.onDelta({ reset: true }); }
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { p.hadText = true; p.onDelta({ text: ev.delta.text }); }
      if (j.type === 'result') j.is_error ? p.reject(new Error(j.result || 'Claude devolvió un error.')) : p.resolve(String(j.result || ''));
    }
  });
}

// Claude siempre encendido para las preguntas normales: no hay que arrancarlo ni reconectar Google en cada pregunta.
// Recuerda la conversación por sí mismo; se reinicia cada 40 mensajes o al borrar la conversación.
// Para no ocupar ~200 MB de RAM sin motivo, se apaga tras 10 min sin uso y Visión lo despierta (/warm)
// al abrirse o al tocar el micrófono, así que la respuesta sigue siendo rápida.
const IDLE_MS = Number(process.env.VISION_IDLE_MIN || 10) * 60000;
const session = {
  proc: null, pending: null, count: 0, queue: Promise.resolve(), lastUse: 0,
  warm() { this.lastUse = Date.now(); if (!this.proc) this.start(); },
  start() {
    this.proc = spawn('claude', [...BASE_ARGS, '--input-format', 'stream-json', '--effort', 'low'], { cwd: VAULT, windowsHide: true });
    this.count = 0;
    this.proc.stderr.on('data', () => {});
    this.proc.stdin.on('error', () => {}); // si Claude se cerró, escribirle no debe tumbar el puente
    this.proc.on('error', () => {});
    this.proc.on('exit', () => { this.proc = null; this.pending?.reject(new Error('Claude se reinició; inténtalo de nuevo.')); });
    wireEvents(this.proc.stdout, () => this.pending);
  },
  stop() {
    if (!this.proc) return;
    const p = this.proc; this.proc = null;
    p.removeAllListeners('exit'); p.kill();
    this.pending?.reject(new Error('Claude se reinició; inténtalo de nuevo.'));
  },
  ask(content, onDelta) {
    const run = () => new Promise((resolve, reject) => {
      this.lastUse = Date.now();
      if (!this.proc || this.count >= 40) { this.stop(); this.start(); }
      this.count++;
      const done = fn => v => { clearTimeout(timer); this.pending = null; fn(v); };
      const timer = setTimeout(() => { this.stop(); this.pending?.reject(new Error('Claude tardó demasiado en responder.')); }, 300000);
      this.pending = { onDelta, hadText: false, resolve: done(resolve), reject: done(reject) };
      // Sesión recién empezada: no recuerda nada; se le pasan las últimas conversaciones para que retome el hilo
      // y quién es Daniel (Yo/Perfil.md), para que cada respuesta lo tenga presente sin tener que buscarlo
      let texto = content;
      if (this.count === 1) {
        const recientes = conversacionesRecientes();
        const perfil = perfilDeDaniel();
        texto = (perfil ? `[Quién es Daniel (de Yo/Perfil.md en su cerebro; tenlo presente para personalizar, sin recitarlo):]\n${perfil}\n\n` : '') +
          (recientes ? `[Memoria: tus últimas conversaciones con Daniel, de sesiones anteriores. Úsalas solo si vienen al caso; no las menciones si no.]\n${recientes}\n\n` : '') +
          ((perfil || recientes) ? `---\n\n${content}` : content);
      }
      this.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: texto } }) + '\n');
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
};

setInterval(() => {
  if (session.proc && !session.pending && Date.now() - session.lastUse > IDLE_MS) {
    console.log('Claude sin uso por un rato: lo apago para liberar memoria (vuelve solo al abrir Visión).');
    session.stop();
  }
}, 60000).unref();

// Al cerrar la ventana del puente (o con Ctrl+C) se cierra también el Claude siempre encendido, para no dejarlo huérfano.
// Un error inesperado se registra pero no tumba el puente.
for (const sig of ['SIGINT', 'SIGHUP', 'SIGBREAK', 'SIGTERM']) process.on(sig, () => { session.stop(); process.exit(0); });
process.on('exit', () => session.stop());
process.on('message', m => { if (m === 'stop') { session.stop(); process.exit(0); } }); // pedido del supervisor
process.on('uncaughtException', e => console.error('Error inesperado (el puente sigue activo):', e.message));

// Trabajo pesado: un Claude aparte con el razonamiento completo (sin "effort low")
function askOneShot(prompt, onDelta) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', BASE_ARGS, { cwd: VAULT, windowsHide: true });
    let pending, err = '';
    const done = fn => v => { clearTimeout(timer); pending = null; fn(v); };
    const timer = setTimeout(() => { child.kill(); pending?.reject(new Error('Claude tardó demasiado en responder.')); }, 300000);
    pending = { onDelta, hadText: false, resolve: done(resolve), reject: done(reject) };
    wireEvents(child.stdout, () => pending);
    child.stderr.on('data', d => err += d);
    child.stdin.on('error', () => {});
    child.on('error', e => pending?.reject(new Error('No pude ejecutar "claude": ' + e.message)));
    child.on('close', () => pending?.reject(new Error((err || 'Respuesta vacía de Claude.').trim().slice(0, 300))));
    child.stdin.end(prompt);
  });
}

function buildPrompt({ message, context, research, history, deep }) {
  let prompt = `[${new Date().toLocaleString('es', { hour12: true })}]\n`;
  if (deep && history?.length > 1) {
    if (message?.startsWith('[Captura')) prompt += message.split('\n')[0] + '\n\n'; // la captura de pantalla recién tomada
    prompt +=`Conversación hasta ahora:\n\n${history.map(m => `${m.role === 'user' ? 'Usuario' : 'Visión'}: ${m.text}`).join('\n\n')}\n\nResponde al último mensaje del usuario.`;
  } else if (deep) {
    // Claude aparte, sin memoria: quién es Daniel y lo último que hablaron (p. ej. desde el celular, que no manda historial)
    const perfil = perfilDeDaniel(), recientes = conversacionesRecientes(6, 3000);
    if (perfil) prompt += `[Quién es Daniel (Yo/Perfil.md):]\n${perfil}\n\n`;
    if (recientes) prompt += `[Lo último que hablaron, por si la pregunta sigue de ahí:]\n${recientes}\n\n---\n\n`;
    prompt += message;
  } else {
    // Turnos que este Claude no vio (los respondió Gemini o el modo profundo)
    if (context) prompt += `Contexto: mientras tanto se habló esto:\n${context}\n\n`;
    prompt += message;
  }
  // Gemini ya buscó en Google: Claude razona sobre esos hallazgos
  if (research) prompt += `\n\n--- Investigación de Gemini (Google Search) ---\n${research}\n--- Fin de la investigación ---`;
  return prompt;
}

// Los conectores de claude.ai (Gmail, Drive…) a veces terminan de cargar después de que Claude empieza:
// si responde [SIN_CONECTOR], se reintenta un par de veces.
async function askClaude(req, onDelta) {
  const prompt = buildPrompt(req);
  for (let i = 0; ; i++) {
    const text = req.deep ? await askOneShot(prompt, onDelta) : await session.ask(prompt, onDelta);
    if (!text.includes('[SIN_CONECTOR]')) return text;
    onDelta({ reset: true });
    if (i === 2) return 'No pude conectar con tus servicios de Google. Revisa los conectores en claude.ai e inténtalo de nuevo.';
    await new Promise(r => setTimeout(r, 3000));
  }
}

/* ---------- Datos para el HUD ---------- */
let lastCpu = os.cpus();
function cpuPercent() {
  const now = os.cpus();
  let idle = 0, total = 0;
  now.forEach((c, i) => {
    const a = c.times, b = lastCpu[i]?.times || a;
    for (const k in a) total += a[k] - b[k];
    idle += a.idle - b.idle;
  });
  lastCpu = now;
  return total ? Math.round(100 - (idle / total) * 100) : 0;
}

function recentNotes(limit = 6) {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (p === LOGS) continue; // el registro automático no cuenta como nota
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push({ name: path.relative(VAULT, p).replace(/\\/g, '/'), mtime: fs.statSync(p).mtimeMs });
    }
  })(VAULT);
  return { count: out.length, recent: out.sort((a, b) => b.mtime - a.mtime).slice(0, limit) };
}

// Recorrer el vault es lo más pesado de /status: se reutiliza el resultado 30 s
// (o hasta que Claude responda o se registre una conversación, que pueden haber cambiado notas)
let notesCache = null, notesAt = 0;
const notesChanged = () => { notesAt = 0; };
function status() {
  if (!notesCache || Date.now() - notesAt > 30000) { notesCache = recentNotes(); notesAt = Date.now(); }
  const notes = notesCache;
  const dayFile = path.join(VAULT, 'Diario', today() + '.md');
  return {
    cpu: cpuPercent(),
    ram: { used: os.totalmem() - os.freemem(), total: os.totalmem() },
    uptime: os.uptime(),
    host: os.hostname(),
    model: MODEL,
    vault: { path: VAULT, count: notes.count, recent: notes.recent },
    memoria: ultimaMemoria || memoriaError ? { ...ultimaMemoria, error: memoriaError } : null, // lo último que guardó la memoria automática (Visión lo avisa) y si está fallando
    temps, fans: fanState ? { on: !!fanState.on, auto: autoEncendidos } : null, // temperaturas y Cooler Boost
    today: fs.existsSync(dayFile) ? fs.readFileSync(dayFile, 'utf8') : ''
  };
}

// Memoria entre conversaciones: las últimas `max` charlas (de los últimos 3 días) tal como quedaron en
// Visión/Conversaciones, recortadas para no gastar de más. Se le dan a Claude al empezar una sesión nueva.
function conversacionesRecientes(max = 12, limite = 5000) {
  const corto = (t, n) => (t.length > n ? t.slice(0, n) + '…' : t).replace(/\s+/g, ' ');
  const turnos = [];
  try {
    const archivos = fs.readdirSync(LOGS).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().slice(-3);
    for (const f of archivos) {
      for (const bloque of fs.readFileSync(path.join(LOGS, f), 'utf8').split(/\n## /).slice(1)) {
        const hora = bloque.split('\n')[0].split(' · ')[0];
        const tu = bloque.match(/\*\*Tú:\*\* ([\s\S]*?)\n\n\*\*Visión:\*\*/)?.[1]?.trim();
        const vision = bloque.match(/\*\*Visión:\*\* ([\s\S]*)$/)?.[1]?.trim();
        if (tu && vision) turnos.push(`[${f.slice(0, 10)} ${hora}] Daniel: ${corto(tu, 300)}\nVisión: ${corto(vision, 400)}`);
      }
    }
  } catch { return ''; }
  const r = turnos.slice(-max).join('\n\n');
  return r.length > limite ? r.slice(-limite) : r;
}

// Yo/Perfil.md sin el frontmatter, recortado (lo mantiene al día la memoria automática)
function perfilDeDaniel(limite = 3500) {
  try {
    const t = fs.readFileSync(path.join(VAULT, 'Yo', 'Perfil.md'), 'utf8').replace(/^---[\s\S]*?\n---\s*/, '').trim();
    return t.length > limite ? t.slice(0, limite) + '…' : t;
  } catch { return ''; }
}

// "Si no está en el vault, no pasó": cada intercambio queda registrado
function logExchange({ user, assistant, by }) {
  const file = path.join(LOGS, today() + '.md');
  if (!fs.existsSync(file)) fs.writeFileSync(file, `---\ntags: [vision, conversaciones]\n---\n\n# Conversaciones ${today()}\n`);
  const hora = new Date().toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit', hour12: true });
  fs.appendFileSync(file, `\n## ${hora}${by ? ' · ' + by : ''}\n**Tú:** ${user}\n\n**Visión:** ${assistant}\n`);
}

/* ---------- Memoria automática ----------
   Lo que hablas con Visión se revisa en segundo plano 3 min después de la última conversación: un Claude
   aparte guarda en el cerebro lo que vale la pena (decisiones, pendientes, proyectos, personas, aprendizajes,
   datos tuyos, ideas) siguiendo la skill «memoria», sin duplicar y sin lo trivial. Lo que guarda queda en
   Visión/Memoria.md (para revisarlo o deshacerlo) y se avisa en Visión. Lo pendiente sobrevive a reinicios. */
const MEMORIA_PENDIENTE = path.join(__dirname, 'memoria-pendiente.json');
const MEMORIA_LOG = path.join(VAULT, 'Visión', 'Memoria.md');
const MEMORIA_ESPERA = 3 * 60000;
const MEMORIA_SYSTEM = `Eres la memoria de VISIÓN. Recibes conversaciones recientes entre Daniel y Visión. Tu trabajo: guardar en ` +
  `su Segundo Cerebro (esta carpeta) SOLO lo que valga la pena recordar a largo plazo: decisiones, pendientes y fechas, avances ` +
  `o problemas de sus proyectos, personas (quién es, qué acordaron), aprendizajes, datos personales (estudios, empleo, dinero, ` +
  `gustos) e ideas. Ignora lo trivial: saludos, chistes, comandos («abre X», «pon música», ventiladores), la hora, preguntas de ` +
  `cultura general y lo que Visión solo explicó sin que Daniel aportara nada suyo. Antes de escribir lee ` +
  `.claude/skills/memoria/SKILL.md (dónde va cada cosa) y la nota destino; agrega con su formato, enlaza con [[ ]], nunca ` +
  `borres ni reescribas, y no dupliques lo que ya está. No edites Visión/Conversaciones ni Visión/Memoria.md. ` +
  // Yo/Perfil.md se le da a Visión al empezar cada sesión: lo estable y útil de Daniel va también ahí, corto
  `Si aprendes algo estable de Daniel que Visión debería tener siempre presente (gustos, rutina, personas cercanas, cómo ` +
  `prefiere que le respondas, metas actuales), agrégalo además en una línea en la sección que corresponda de Yo/Perfil.md. ` +
  `Responde al final SOLO una línea JSON: {"guardado":[{"nota":"ruta/de/la nota.md","que":"lo que guardaste, en una frase"}]} ` +
  `o {"guardado":[]} si no había nada que valiera la pena.`;
let memoriaPendiente = (() => { try { return JSON.parse(fs.readFileSync(MEMORIA_PENDIENTE, 'utf8')); } catch { return []; } })();
let memoriaTimer = null, memoriaCorriendo = false, ultimaMemoria = null;
// Intentos fallidos seguidos: a la 3.ª se avisa (Visión y el celular) en vez de reintentar en silencio para siempre
let memoriaFallas = 0, memoriaError = null;
const guardarPendiente = () => fs.writeFileSync(MEMORIA_PENDIENTE, JSON.stringify(memoriaPendiente));
function recordarLuego({ user, assistant }) {
  if (!user || !assistant) return;
  memoriaPendiente.push({ user: String(user).slice(0, 4000), assistant: String(assistant).slice(0, 4000), at: new Date().toLocaleString('es', { hour12: true }) });
  guardarPendiente();
  clearTimeout(memoriaTimer);
  memoriaTimer = setTimeout(consolidarMemoria, MEMORIA_ESPERA);
}
function claudeMemoria(prompt) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p', '--output-format', 'json', '--model', MODEL, '--append-system-prompt', MEMORIA_SYSTEM,
      '--tools', 'Read,Edit,Write,Glob,Grep', '--allowedTools', 'Read', 'Glob', 'Grep', 'Edit(./**)', 'Write(./**)',
      '--no-session-persistence'], { cwd: VAULT, windowsHide: true });
    let out = '';
    const timer = setTimeout(() => child.kill(), 300000);
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      try { const j = JSON.parse(out); j.is_error ? reject(new Error(j.result)) : resolve(String(j.result || '')); }
      catch { reject(new Error('Respuesta inválida de Claude.')); }
    });
    child.stdin.end(prompt);
  });
}
async function consolidarMemoria() {
  if (memoriaCorriendo || !memoriaPendiente.length) return;
  // No compite con una conversación en curso: espera a que estés 3 min sin hablar con Visión
  if (session.pending || Date.now() - session.lastUse < MEMORIA_ESPERA) { memoriaTimer = setTimeout(consolidarMemoria, 60000); return; }
  memoriaCorriendo = true;
  const lote = memoriaPendiente.slice(0, 30);
  try {
    // Lo muy corto («hola», «gracias», «sí») no se manda a Claude
    if (lote.some(e => e.user.trim().length >= 25)) {
      const conversaciones = lote.map(e => `[${e.at}]\nDaniel: ${e.user}\nVisión: ${e.assistant}`).join('\n\n---\n\n');
      const r = await claudeMemoria(`Hoy es ${new Date().toLocaleString('es', { dateStyle: 'full', timeStyle: 'short', hour12: true })}.\n\nConversaciones:\n\n${conversaciones}`);
      const json = r.trim().split('\n').reverse().find(l => l.trim().startsWith('{'));
      const items = (json ? JSON.parse(json).guardado : []).filter(i => i && i.nota && i.que);
      if (items.length) {
        ultimaMemoria = { at: Date.now(), items };
        if (!fs.existsSync(MEMORIA_LOG)) fs.writeFileSync(MEMORIA_LOG, '---\ntags: [vision, memoria]\n---\n\n# Memoria automática\nLo que Visión guardó sola en tu cerebro. Si algo no corresponde, bórralo de la nota indicada.\n');
        fs.appendFileSync(MEMORIA_LOG, `\n## ${new Date().toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short', hour12: true })}\n` +
          items.map(i => `- [[${i.nota.replace(/\.md$/, '')}]] — ${i.que}`).join('\n') + '\n');
        notesChanged();
        console.log(`Memoria: ${items.length} cosa(s) guardada(s) en el cerebro.`);
      }
    }
    memoriaPendiente = memoriaPendiente.slice(lote.length);
    guardarPendiente();
    memoriaFallas = 0; memoriaError = null;
  } catch (e) {
    memoriaFallas++;
    console.error(`Memoria automática (intento ${memoriaFallas}):`, e.message);
    if (memoriaFallas === 3) {
      memoriaError = `${e.message.slice(0, 160)} (${memoriaPendiente.length} conversación(es) esperando)`;
      avisoAlCelular('🧠 La memoria automática no está guardando', memoriaError);
    }
    // Una respuesta que no se entiende 5 veces seguidas no se arregla sola: ese lote se aparta (queda en el
    // archivo memoria-descartada.json para revisarlo) y se sigue con lo demás
    if (memoriaFallas >= 5 && /inválida|JSON|Unexpected/i.test(e.message)) {
      try { fs.appendFileSync(path.join(__dirname, 'memoria-descartada.json'), JSON.stringify({ at: new Date().toISOString(), error: e.message, lote }) + '\n'); } catch (x) { console.error('No pude apartar el lote de memoria:', x.message); }
      memoriaPendiente = memoriaPendiente.slice(lote.length);
      guardarPendiente();
      memoriaFallas = 0;
      console.error(`Memoria automática: aparté ${lote.length} conversación(es) en memoria-descartada.json.`);
    }
    // Se reintenta cada vez más espaciado (10, 20, 40… hasta 2 horas)
    memoriaTimer = setTimeout(consolidarMemoria, Math.min(10 * 2 ** Math.max(0, memoriaFallas - 1), 120) * 60000);
    return;
  } finally {
    memoriaCorriendo = false;
  }
  if (memoriaPendiente.length) memoriaTimer = setTimeout(consolidarMemoria, 5000);
}
// Lo que quedó pendiente antes de un reinicio se revisa al rato de arrancar
if (memoriaPendiente.length) memoriaTimer = setTimeout(consolidarMemoria, MEMORIA_ESPERA);

/* ---------- Acciones en el PC: abrir, juegos, música, multimedia, ventiladores ---------- */
const run = (cmd, args) => spawn(cmd, args, { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
const openUrl = url => run('rundll32', ['url.dll,FileProtocolHandler', url]);
// Apps del menú Inicio: las que son un .exe con ruta completa (p. ej. Prism Launcher) se ejecutan directo.
// Si el .exe exige administrador, Windows rechaza el lanzamiento directo (EACCES): se abre con su aviso (UAC)
const openApp = appId => /^[a-z]:\\.+\.exe$/i.test(appId)
  ? spawn(appId, [], { cwd: path.dirname(appId), detached: true, stdio: 'ignore' })
    .on('error', e => e.code === 'EACCES' ? openAsAdmin(appId) : console.error(`No pude abrir ${appId}:`, e.message))
    .unref()
  : run('explorer.exe', ['shell:AppsFolder\\' + appId]);
function powershell(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    let out = '';
    child.stdout.on('data', d => out += d);
    child.on('error', reject);
    child.on('close', () => resolve(out));
  });
}

// Juegos instalados: Steam + apps del menú Inicio que parezcan juegos o launchers
const GAME_RX = /minecraft|prism launcher|roblox player|xbox$|rockstar|fortnite|epic games|league of legends|valorant|riot|genshin|free fire|forza|halo|ea app|ubisoft|battle\.net|gog galaxy|^steam$/i;
// Programas de trabajo y de uso diario que Visión puede abrir (lista cerrada, por nombre exacto del menú Inicio)
const PROGRAM_RX = /^(visual studio code|pgadmin 4|administrador de hyper-v|s[ií]mbolo del sistema|windows powershell|discord|obs studio|google chrome|cisco packet tracer)$/i;
let games = [], gamesAt = 0;
const GAME_DIRS = ['C:\\Games'];
// .exe principal de la carpeta de un juego: el que se llama como la carpeta o, si no, el más grande
// (sin desinstaladores, reportes de errores, instaladores ni redistribuibles)
function mainExe(dir) {
  const exes = [];
  const walk = (d, depth) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory() && depth < 2 && !/^(redist|_commonredist|directx|vcredist|support)$/i.test(f.name)) walk(p, depth + 1);
      else if (f.isFile() && /\.exe$/i.test(f.name) && !/unins|crash|report|install|setup|redist|vc_?redist|dxsetup|update|helper|cef/i.test(f.name)) exes.push(p);
    }
  };
  try { walk(dir, 0); } catch { return null; }
  const clave = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const carpeta = clave(path.basename(dir));
  const parecido = p => { const n = clave(path.basename(p, '.exe')); return n.length >= 3 && (n.includes(carpeta) || carpeta.includes(n)); };
  return exes.find(parecido)
    || exes.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0] || null;
}
async function listGames() {
  if (Date.now() - gamesAt < 300000) return games;
  const found = new Map();
  try {
    const steam = 'C:/Program Files (x86)/Steam';
    const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const [, lib] of vdf.matchAll(/"path"\s+"([^"]+)"/g)) {
      const dir = path.join(lib.replace(/\\\\/g, '\\'), 'steamapps');
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        if (!/^appmanifest_\d+\.acf$/.test(f)) continue;
        const acf = fs.readFileSync(path.join(dir, f), 'utf8');
        const name = acf.match(/"name"\s+"([^"]+)"/)?.[1], id = acf.match(/"appid"\s+"(\d+)"/)?.[1];
        const carpeta = acf.match(/"installdir"\s+"([^"]+)"/)?.[1]; // para cerrarlo: sus procesos viven ahí
        if (name && id && !/redistributable|sdk|proton|runtime/i.test(name)) {
          found.set(name.replace(/[®™]/g, '').trim(), { url: 'steam://rungameid/' + id, tipo: 'juego', appid: id, ...(carpeta && { dir: path.join(dir, 'common', carpeta) }) });
        }
      }
    }
  } catch {}
  try {
    const apps = JSON.parse(await powershell('[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress') || '[]');
    for (const a of [].concat(apps)) {
      const name = a.Name.replace(/[®™]/g, '').trim();
      if (found.has(name)) continue;
      if (a.AppID.startsWith('steam://')) found.set(name, { url: a.AppID, tipo: 'juego' });
      else if (GAME_RX.test(name) && !/studio/i.test(name)) found.set(name, { app: a.AppID, tipo: 'juego' });
      else if (PROGRAM_RX.test(name)) found.set(name, { app: a.AppID, tipo: 'programa' });
    }
  } catch {}
  // Juegos agregados a mano (juegos-extra.json): solo .exe que existan
  try {
    const extra = JSON.parse(fs.readFileSync(path.join(__dirname, 'juegos-extra.json'), 'utf8'));
    for (const g of extra) if (g.name && /\.exe$/i.test(g.path) && fs.existsSync(g.path)) found.set(g.name, { app: g.path, tipo: 'juego' });
  } catch {}
  // Juegos sueltos (ISO, repacks): cada carpeta de C:\Games aparece sola con su .exe principal
  for (const base of GAME_DIRS) {
    for (const d of fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }) : []) {
      if (!d.isDirectory() || found.has(d.name)) continue;
      const exe = mainExe(path.join(base, d.name));
      if (exe) found.set(d.name, { app: exe, tipo: 'juego' });
    }
  }
  games = [...found].map(([name, t], i) => ({ id: String(i), name, ...t })).sort((a, b) => a.name.localeCompare(b.name));
  gamesAt = Date.now();
  return games;
}

// Ventiladores (Cooler Boost): ventiladores.ps1 cambia solo el bit 7 del registro 0x98 del controlador MSI.
// Necesita administrador: si el usuario instaló las tareas (instalar-ventiladores.bat) se usan sin aviso;
// si no, Windows pide confirmación (UAC) cada vez.
const FAN_TASKS = { on: 'Ventiladores-encender', off: 'Ventiladores-apagar' };
const FAN_TASK_FILE = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Vision', 'ventiladores.json');
const FAN_LOCAL_FILE = path.join(__dirname, 'ventiladores.json');
let fanState = null;
const exitCode = (cmd, args) => new Promise(res => spawn(cmd, args, { windowsHide: true }).on('close', res).on('error', () => res(-1)));
const mtime = f => fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0;
function readFanFile(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}
async function fans(mode) {
  if (mode === 'toggle') mode = fanState?.on ? 'off' : 'on';
  if (!FAN_TASKS[mode]) throw new Error('Modo de ventiladores desconocido.');
  let file = FAN_TASK_FILE, before = mtime(file), result = null;
  if (await exitCode('schtasks', ['/run', '/tn', '\\Vision\\' + FAN_TASKS[mode]]) === 0) {
    for (let i = 0; i < 40 && !result; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (mtime(file) > before) result = readFanFile(file);
    }
  } else {
    file = FAN_LOCAL_FILE; before = mtime(file);
    const script = path.join(__dirname, 'ventiladores.ps1').replace(/'/g, "''");
    const code = await exitCode('powershell', ['-NoProfile', '-Command',
      `try { Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${script}" -Mode ${mode}'; exit 0 } catch { exit 5 }`]);
    if (code === 5) throw new Error('Cancelaste el permiso de Windows; no toqué los ventiladores.');
    if (mtime(file) > before) result = readFanFile(file);
  }
  if (!result) throw new Error('El control de ventiladores no respondió.');
  if (!result.ok) throw new Error('No pude controlar los ventiladores: ' + result.error);
  fanState = result;
  return result;
}
// Al abrir un juego los ventiladores se encienden solos; si fallan, el juego ya se abrió igual
const fansForGame = g => {
  if (g.tipo !== 'juego') return undefined;
  cancelCooldown();
  return fans('on').then(r => r.on, e => { console.error('Ventiladores al abrir un juego:', e.message); return false; });
};
// Al cerrar un juego siguen al máximo un rato para que el portátil se enfríe y luego vuelven a normal.
// Se cancela si abres otro juego o cambias los ventiladores tú.
const COOLDOWN_MIN = 2;
let cooldown = null;
function cancelCooldown() { clearTimeout(cooldown); cooldown = null; }
function startCooldown() {
  cancelCooldown();
  cooldown = setTimeout(() => {
    cooldown = null;
    fans('off').then(() => console.log('Ventiladores en modo normal tras enfriar.'), e => console.error('Ventiladores tras enfriar:', e.message));
  }, COOLDOWN_MIN * 60000);
}

// Abrir como administrador: Windows siempre pide confirmación con su aviso (UAC) en el PC, así que nadie
// puede elevar un programa a distancia sin que alguien acepte frente a la pantalla. Hace falta la ruta del
// .exe: las del menú Inicio vienen como {carpeta conocida}\ruta, y algunas apps se ubican por nombre.
const SYS = process.env.SystemRoot || 'C:\\Windows';
const KNOWN_FOLDERS = {
  '1AC14E77-02E7-4E5D-B744-2EB1AE5198B7': path.join(SYS, 'System32'),
  'D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27': path.join(SYS, 'SysWOW64'),
  '6D809377-6AF0-444B-8957-A3773F02200E': process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
  '7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E': process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
  'F38BF404-1D43-42F2-9305-67DE0B28FC23': SYS
};
const KNOWN_EXES = {
  'Visual Studio Code': [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe'],
  'Google Chrome': ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'],
  'Administrador de Hyper-V': [path.join(SYS, 'System32', 'virtmgmt.msc')]
};
function exePath(g) {
  if (!g.app) return null; // juegos de Steam: se abren con su enlace
  if (/^[a-z]:\\.+\.exe$/i.test(g.app)) return g.app;
  const m = g.app.match(/^\{([0-9A-F-]{36})\}\\(.+\.exe)$/i);
  if (m && KNOWN_FOLDERS[m[1].toUpperCase()]) return path.join(KNOWN_FOLDERS[m[1].toUpperCase()], m[2]);
  return (KNOWN_EXES[g.name] || []).find(p => fs.existsSync(p)) || null;
}
const openAsAdmin = file => run('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
  `Start-Process -FilePath '${file.replace(/'/g, "''")}' -WorkingDirectory '${path.dirname(file).replace(/'/g, "''")}' -Verb RunAs`]);

// Cerrar un juego o programa. Sus procesos se ubican por la carpeta donde vive (Steam: la de instalación;
// .exe: su carpeta; Microsoft Store/Xbox: la del paquete) y, si no, por el nombre. Primero se le pide cerrar
// como al tocar la X; a los juegos que no respondan se los fuerza. A los programas no: si quedan con una
// ventana abierta suele ser «¿guardar cambios?», y forzarlos haría perder trabajo. Tras cerrar un juego los
// ventiladores siguen al máximo COOLDOWN_MIN minutos para que el portátil se enfríe (startCooldown).
const CERRAR_PS = `
$o = $env:VISION_CERRAR | ConvertFrom-Json
$critico = 'explorer','node','claude','vision','dwm','csrss','winlogon','svchost','lsass','services','wininit','smss','System','Idle','sihost','ctfmon','fontdrvhost','StartMenuExperienceHost','ShellExperienceHost','SearchHost','RuntimeBroker'
if ($o.paquete) { $o | Add-Member dir ((Get-AppxPackage -PackageFamilyName $o.paquete | Select-Object -First 1).InstallLocation) -Force }
$todos = Get-Process | Where-Object { $_.Id -ne $PID -and $critico -notcontains $_.ProcessName }
$m = @()
if ($o.exe) {
  # Programas de Windows (cmd, PowerShell): solo las ventanas que abriste tú (hijas del escritorio o de la
  # Terminal); los que usan otros programas por dentro (compiladores, scripts, Visión) no se tocan
  $tuyos = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -ieq $o.exe } | Where-Object {
    $padre = Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue
    $padre -and @('explorer', 'WindowsTerminal', 'OpenConsole') -contains $padre.ProcessName } | ForEach-Object ProcessId
  $m = @($todos | Where-Object { $tuyos -contains $_.Id })
}
elseif ($o.dir) { $d = $o.dir.TrimEnd('\\') + '\\'; $m = @($todos | Where-Object { $_.Path -and $_.Path.StartsWith($d, 'OrdinalIgnoreCase') }) }
if (-not $m.Count -and $o.nombre) {
  $n = $o.nombre
  $nombres = $todos | Where-Object { $_.MainWindowTitle -like "*$n*" -or $_.Product -like "*$n*" -or $_.Description -like "*$n*" } | ForEach-Object ProcessName | Sort-Object -Unique
  $m = @($todos | Where-Object { $nombres -contains $_.ProcessName })
}
if (-not $m.Count) { '{"cerrados":0,"quedan":0,"denegados":0}'; exit }
$m | ForEach-Object { try { [void]$_.CloseMainWindow() } catch {} }
for ($i = 0; $i -lt 25 -and ($m | Where-Object { -not $_.HasExited }); $i++) { Start-Sleep -Milliseconds 200 }
$denegados = 0
foreach ($p in $m | Where-Object { -not $_.HasExited }) {
  $p.Refresh()
  if ($o.forzar -or $p.MainWindowHandle -eq 0) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { $denegados++ } }
}
Start-Sleep -Milliseconds 300
$quedan = @($m | Where-Object { -not $_.HasExited }).Count
@{ cerrados = $m.Count - $quedan; quedan = $quedan; denegados = $denegados } | ConvertTo-Json -Compress
`;
function closeApp(g) {
  const exe = g.app && !g.app.includes('!') ? exePath(g) : null;
  const objetivo = {
    nombre: g.name.replace(/[^\p{L}\p{N} .+-]/gu, '').trim(),
    forzar: g.tipo === 'juego',
    // Programas de Windows (cmd, PowerShell…): solo ese .exe, nunca toda la carpeta del sistema
    ...(exe && (exe.toLowerCase().startsWith(SYS.toLowerCase()) ? { exe } : { dir: path.dirname(exe) })),
    ...(g.dir && { dir: g.dir }),
    ...(g.app?.includes('!') && { paquete: g.app.split('!')[0] }) // Microsoft Store / Xbox
  };
  return new Promise((resolve, reject) => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', CERRAR_PS],
      { windowsHide: true, env: { ...process.env, VISION_CERRAR: JSON.stringify(objetivo) } });
    let out = '';
    child.stdout.on('data', d => out += d);
    child.on('error', reject);
    child.on('close', () => { try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { reject(new Error('No pude revisar los procesos.')); } });
  });
}

// Portadas de la biblioteca (como en Steam). Orden: una imagen tuya en portadas\<nombre del juego>.jpg|png|webp;
// la de Steam si es un juego de Steam; si no, la del juego con ese nombre en la tienda de Steam (Pragmata…).
// Lo encontrado en la tienda se guarda en portadas-cache.json para no volver a buscarlo.
const PORTADAS_DIR = path.join(__dirname, 'portadas');
const PORTADAS_CACHE = path.join(__dirname, 'portadas-cache.json');
let portadasTienda = null;
const steamCover = appid => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`;
function portadaPropia(name) {
  const base = name.replace(/[<>:"/\\|?*]/g, '');
  return ['.jpg', '.jpeg', '.png', '.webp'].map(ext => path.join(PORTADAS_DIR, base + ext)).find(f => fs.existsSync(f)) || null;
}
// {id, banner} del juego con ese nombre en la tienda de Steam. Los juegos nuevos guardan la portada vertical
// en una ruta con código que no se puede adivinar: de ellos se usa la imagen horizontal (header_image).
async function enTienda(name) {
  portadasTienda ??= (() => { try { return JSON.parse(fs.readFileSync(PORTADAS_CACHE, 'utf8')); } catch { return {}; } })();
  if (name in portadasTienda) return portadasTienda[name];
  let info = null;
  try {
    const r = await fetch('https://store.steampowered.com/api/storesearch/?l=spanish&cc=CO&term=' + encodeURIComponent(name), { signal: AbortSignal.timeout(5000) });
    const clave = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const item = ((await r.json()).items || []).find(i => clave(i.name) === clave(name));
    if (item) {
      const d = await (await fetch(`https://store.steampowered.com/api/appdetails?filters=basic&appids=${item.id}`, { signal: AbortSignal.timeout(5000) })).json();
      info = { id: String(item.id), banner: d[item.id]?.data?.header_image || null };
    }
  } catch { return null; } // sin internet: se reintenta la próxima vez
  portadasTienda[name] = info;
  fs.writeFileSync(PORTADAS_CACHE, JSON.stringify(portadasTienda, null, 1));
  return info;
}
// {cover (vertical), banner (horizontal, de respaldo)}: la biblioteca prueba la vertical y si no existe usa la otra
async function coverOf(g) {
  // Por nombre de archivo (no por posición en la lista, que cambia) y con la fecha: al reemplazarla se ve la nueva
  const propia = portadaPropia(g.name);
  if (propia) return { cover: `/portada/${encodeURIComponent(path.basename(propia))}?v=${Math.round(fs.statSync(propia).mtimeMs)}` };
  if (g.tipo !== 'juego') return {};
  const t = g.appid ? { id: g.appid } : await enTienda(g.name);
  if (!t) return {};
  return { cover: steamCover(t.id), banner: t.banner || `https://cdn.cloudflare.steamstatic.com/steam/apps/${t.id}/header.jpg` };
}

// YouTube Music en Brave (bloquea los anuncios sin Premium) al abrir un juego. Si ya hay una ventana de
// Brave con YouTube Music, no abre otra. Sin Brave, en el navegador predeterminado.
const BRAVE = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  .filter(Boolean).map(d => path.join(d, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')).find(f => fs.existsSync(f));
// Juegos de historia (Pragmata, Red Dead…): al abrirlos NO se pone música, para escuchar el juego; la pides tú con
// «pon música para jugar». La lista está en juegos-historia.json (nombres o parte del nombre).
const HISTORIA = path.join(__dirname, 'juegos-historia.json');
const plano = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
function esDeHistoria(g) {
  let lista = [];
  try { lista = JSON.parse(fs.readFileSync(HISTORIA, 'utf8')); } catch {}
  return lista.some(n => plano(n) && plano(g.name).includes(plano(n)));
}

// La playlist para jugar está en playlist-juegos.json ({url}): una de Spotify (open.spotify.com/playlist/…) o de
// YouTube Music. Si no hay ninguna, se busca «Videojuegos» en tu YouTube Music (a través de la nube) y se recuerda.
const PLAYLIST_JUEGOS = path.join(__dirname, 'playlist-juegos.json');
const SPOTIFY_RX = /^https:\/\/open\.spotify\.com\/playlist\/([A-Za-z0-9]{22})/;
async function urlPlaylistJuegos() {
  try {
    const c = JSON.parse(fs.readFileSync(PLAYLIST_JUEGOS, 'utf8'));
    const spotify = SPOTIFY_RX.exec(c.url || '');
    if (spotify) return `https://open.spotify.com/playlist/${spotify[1]}`; // sin ?si=… (es solo de seguimiento)
    if (/^https:\/\/music\.youtube\.com\/playlist\?list=[\w-]{10,}$/.test(c.url)) return c.url;
  } catch (e) { if (e.code !== 'ENOENT') console.error('playlist-juegos.json no se pudo leer:', e.message); }
  for (const nombre of ['Videojuegos', 'Videojugos', 'Juegos', 'Gaming']) {
    const r = await alaNube('/api/agente/musica', { accion: 'abrir', playlist: nombre }).catch(() => ({}));
    if (r.url && /list=[\w-]{10,}/.test(r.url)) {
      const url = r.url.replace('https://www.youtube.com/', 'https://music.youtube.com/');
      fs.writeFileSync(PLAYLIST_JUEGOS, JSON.stringify({ url, nombre }, null, 1));
      return url;
    }
  }
  return null;
}

// Al abrir un juego (sin forzar): nada si es de historia o si ya hay YouTube Music abierto. Pedida («pon música para
// jugar»): siempre abre la playlist. Devuelve lo que pasó, para decírtelo.
// La app de Spotify, si está instalada (la normal o la de la Microsoft Store)
const SPOTIFY_APP = [path.join(process.env.APPDATA || '', 'Spotify', 'Spotify.exe'), path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'Spotify.exe')]
  .find(f => fs.existsSync(f));
async function musicaParaJugar(g, { forzar = false } = {}) {
  if (!forzar && g && esDeHistoria(g)) return 'historia';
  if (!forzar) {
    // Ya suena algo: YouTube Music o Spotify web en Brave, o la app de Spotify reproduciendo (su ventana
    // muestra «artista - canción»; parada dice «Spotify Free/Premium»)
    const abierta = await powershell("@(Get-Process brave -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -match 'YouTube Music|Spotify' }).Count + " +
      "@(Get-Process Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle -notmatch '^Spotify' }).Count");
    if (Number(abierta.trim()) > 0) return 'ya sonaba';
  }
  const url = await urlPlaylistJuegos();
  const spotify = url && SPOTIFY_RX.exec(url);
  if (spotify) {
    if (SPOTIFY_APP) {
      // La app abre la playlist pero no la reproduce sola: unos segundos después se manda «play»
      spawn(SPOTIFY_APP, [`--uri=spotify:playlist:${spotify[1]}`], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => mediaKey('playpause').catch(e => console.error('Spotify: no pude darle play:', e.message)), 6000);
      return 'spotify app';
    }
    BRAVE ? spawn(BRAVE, [url], { detached: true, stdio: 'ignore' }).unref() : openUrl(url);
    return 'spotify web';
  }
  BRAVE ? spawn(BRAVE, [url || 'https://music.youtube.com'], { detached: true, stdio: 'ignore' }).unref() : openUrl(url || 'https://music.youtube.com');
  return url ? 'playlist' : 'sin playlist';
}

// Vigilancia de los juegos que abre Visión: cada 20 s revisa si siguen corriendo. Cuando uno se cierra (con
// Visión, desde el propio juego o con la X) y no queda otro abierto, empieza el enfriamiento (startCooldown).
// Se reconocen por su carpeta y por el nombre de sus .exe (los que corren como administrador, p. ej. con
// antitrampas, no muestran su ruta). Si un juego no llega a arrancar en 5 minutos, se deja de vigilar.
const vigilados = new Map();
let vigilancia = null;
async function firmaDe(g) {
  let dir = g.dir || null;
  if (!dir && g.app?.includes('!')) {
    dir = (await powershell(`(Get-AppxPackage -PackageFamilyName '${g.app.split('!')[0].replace(/'/g, "''")}' | Select-Object -First 1).InstallLocation`)).trim() || null;
  } else if (!dir) {
    const exe = exePath(g);
    if (exe && !exe.toLowerCase().startsWith(SYS.toLowerCase())) dir = path.dirname(exe);
  }
  if (!dir) return null;
  const nombres = new Set();
  const walk = (d, depth) => {
    try {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        if (f.isDirectory() && depth < 2) walk(path.join(d, f.name), depth + 1);
        // Sin launchers: suelen quedarse abiertos después de cerrar el juego (Rockstar, Ubisoft…)
        else if (/\.exe$/i.test(f.name) && !/unins|crash|report|install|setup|redist|update|helper|cef|launcher/i.test(f.name)) nombres.add(f.name.slice(0, -4).toLowerCase());
      }
    } catch {}
  };
  walk(dir, 0);
  return { dir: dir.toLowerCase().replace(/\\?$/, '\\'), nombres };
}
async function vigilar(g) {
  const firma = await firmaDe(g).catch(() => null);
  if (!firma) return;
  vigilados.set(g.id, { ...firma, name: g.name, visto: false, ausente: 0, desde: Date.now() });
  vigilancia ??= setInterval(() => revisarJuegos().catch(e => console.error('Vigilancia de juegos:', e.message)), 20000);
}
async function revisarJuegos() {
  const procesos = (await powershell("Get-Process | ForEach-Object { $_.ProcessName + '|' + $_.Path }"))
    .split(/\r?\n/).filter(Boolean).map(l => { const [n, p = ''] = l.split('|'); return { n: n.toLowerCase(), p: p.toLowerCase() }; });
  for (const [id, v] of vigilados) {
    if (procesos.some(x => v.nombres.has(x.n) || (x.p && x.p.startsWith(v.dir)))) { v.visto = true; v.ausente = 0; continue; }
    if (!v.visto) { if (Date.now() - v.desde > 300000) vigilados.delete(id); continue; }
    if (++v.ausente < 2) continue; // dos revisiones seguidas sin el juego (40 s): se cerró de verdad
    vigilados.delete(id);
    console.log(`${v.name} se cerró.`);
    // (si el motor se reinició no sabe cómo están: en la duda los vuelve a normal, que no hace daño)
    if (![...vigilados.values()].some(o => o.visto) && fanState?.on !== false) startCooldown();
  }
  if (!vigilados.size) { clearInterval(vigilancia); vigilancia = null; }
}

/* ---------- Temperaturas y ventiladores automáticos ----------
   Cada 10 s: CPU (zona térmica de Windows, sin administrador) y tarjeta NVIDIA (nvidia-smi). Si la CPU pasa
   de 85 °C o la tarjeta de 80 °C dos lecturas seguidas, Cooler Boost se enciende solo; cuando todo baja de
   65/60 °C por 2 minutos, vuelve a normal (solo si lo encendió esto y no hay un juego abierto). Si cambias los
   ventiladores tú, el modo automático se pausa 10 minutos: lo tuyo manda. */
const TEMP_PS = `
while ($true) {
  $c = (Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue | Measure-Object -Maximum HighPrecisionTemperature).Maximum
  $g = try { (& nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1).Trim() } catch { '' }
  [Console]::Out.WriteLine("$([math]::Round($c / 10 - 273.15)) $g")
  Start-Sleep -Seconds 10
}`;
const CALOR = { cpu: 85, gpu: 80 }, FRESCO = { cpu: 65, gpu: 60 };
let temps = null, lecturasCalientes = 0, frescoDesde = 0, autoEncendidos = false, autoPausaHasta = 0, lectorTemps = null;
function iniciarTemperaturas() {
  lectorTemps = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(TEMP_PS, 'utf16le').toString('base64')], { windowsHide: true });
  let buf = '';
  lectorTemps.stdout.on('data', d => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const [cpu, gpu] = buf.slice(0, n).trim().split(' ').map(x => Math.round(Number(x)) || null); buf = buf.slice(n + 1);
      temps = { cpu, gpu, at: Date.now() };
      revisarCalor().catch(e => console.error('Ventiladores automáticos:', e.message));
    }
  });
  lectorTemps.stderr.on('data', () => {});
  lectorTemps.on('exit', () => { lectorTemps = null; setTimeout(iniciarTemperaturas, 15000); });
}
async function revisarCalor() {
  const { cpu, gpu } = temps;
  const caliente = (cpu ?? 0) >= CALOR.cpu || (gpu ?? 0) >= CALOR.gpu;
  const fresco = (cpu ?? 0) < FRESCO.cpu && (gpu ?? 0) < FRESCO.gpu;
  lecturasCalientes = caliente ? lecturasCalientes + 1 : 0;
  if (Date.now() < autoPausaHasta) return;
  if (lecturasCalientes >= 2 && !fanState?.on) {
    cancelCooldown();
    await fans('on');
    autoEncendidos = true; frescoDesde = 0;
    const texto = `🌡️ El PC se calentó (CPU ${cpu ?? '—'} °C · tarjeta ${gpu ?? '—'} °C): encendí los ventiladores al máximo.`;
    console.log(texto);
    avisarWeb({ tipo: 'aviso', texto });
    avisoAlCelular('🌡️ El PC se calentó', `CPU ${cpu ?? '—'} °C · tarjeta ${gpu ?? '—'} °C. Encendí los ventiladores al máximo.`);
    return;
  }
  // Se apagan solos solo si los encendió el modo automático, ya se enfrió 2 min y no hay un juego abierto
  if (autoEncendidos && fanState?.on && fresco && ![...vigilados.values()].some(v => v.visto)) {
    frescoDesde ||= Date.now();
    if (Date.now() - frescoDesde >= 120000) { await fans('off'); autoEncendidos = false; console.log('Ventiladores en normal: el PC ya se enfrió.'); }
  } else frescoDesde = 0;
}
iniciarTemperaturas();
process.on('exit', () => lectorTemps?.kill());

/* ---------- Control (8BitDo, Xbox…): mantener X o el botón Xbox abre la biblioteca ----------
   Un PowerShell en segundo plano lee el control por XInput 25 veces por segundo (los desconectados, cada 2 s)
   y avisa «x» al mantener X o el botón Xbox un segundo, o «juego» si en ese momento hay algo a pantalla completa (en muchos
   juegos X recarga o interactúa: ahí no se hace nada). Tampoco si hay un juego abierto por Visión. */
const MANDO_CS = `
using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Mando {
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint Packet; public ushort Buttons; public byte LT, RT; public short LX, LY, RX, RY; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
  [DllImport("xinput1_4.dll")] static extern int XInputGetState(int i, out STATE s);
  // La versión ampliada (ordinal 100) también reporta el botón Xbox/Home (0x0400); la normal no
  [DllImport("xinput1_4.dll", EntryPoint = "#100")] static extern int XInputGetStateEx(int i, out STATE s);
  static bool conEx = true;
  static int Leer(int i, out STATE s) {
    if (conEx) { try { return XInputGetStateEx(i, out s); } catch (EntryPointNotFoundException) { conEx = false; } }
    return XInputGetState(i, out s);
  }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  static bool PantallaCompleta() {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return false;
    var c = new StringBuilder(64); GetClassName(h, c, 64);
    if (c.ToString() == "Progman" || c.ToString() == "WorkerW") return false; // el escritorio
    // La Barra de juegos de Windows (se abre con el botón Xbox) y Steam ocupan toda la pantalla, pero no son juegos
    uint pid; GetWindowThreadProcessId(h, out pid);
    try {
      string p = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
      if (p.StartsWith("gamebar") || p.StartsWith("xboxgamebar") || p.StartsWith("xboxpcapp") || p == "steamwebhelper" || p == "steam") return false;
    } catch { }
    RECT r; GetWindowRect(h, out r);
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(mi); GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
    return r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B;
  }
  public static void Run() {
    var antes = new bool[4]; var avisado = new bool[4]; var conectado = new bool[4]; var desde = new DateTime[4];
    DateTime proxima = DateTime.MinValue;
    while (true) {
      DateTime ahora = DateTime.Now; bool todos = ahora >= proxima; if (todos) proxima = ahora.AddSeconds(2);
      for (int i = 0; i < 4; i++) {
        if (!conectado[i] && !todos) continue;
        STATE s; conectado[i] = Leer(i, out s) == 0;
        bool x = conectado[i] && (s.Buttons & 0x4400) != 0; // X (0x4000) o el botón Xbox/Home (0x0400)
        if (x && !antes[i]) { desde[i] = ahora; avisado[i] = false; }
        if (x && !avisado[i] && (ahora - desde[i]).TotalMilliseconds >= 1000) { avisado[i] = true; Console.WriteLine(PantallaCompleta() ? "juego" : "x"); }
        antes[i] = x;
      }
      Thread.Sleep(40);
    }
  }
}`;
let mando = null;
const eventosWeb = new Set(); // páginas de Visión abiertas en este PC (EventSource /eventos)
const avisarWeb = datos => { for (const res of eventosWeb) res.write(`data: ${JSON.stringify(datos)}\n\n`); };
function iniciarMando() {
  const script = `Add-Type -TypeDefinition @'\n${MANDO_CS}\n'@\n[Mando]::Run()`;
  mando = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true });
  let buf = '';
  mando.stdout.on('data', d => {
    buf += d;
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const linea = buf.slice(0, n).trim(); buf = buf.slice(n + 1);
      if (linea === 'x' && ![...vigilados.values()].some(v => v.visto)) bibliotecaEnPantalla();
    }
  });
  mando.stderr.on('data', () => {});
  mando.on('exit', () => { mando = null; setTimeout(iniciarMando, 15000); }); // si se cae, vuelve solo
}
// La biblioteca al frente: si Visión está abierta se le avisa y se trae su ventana; si no, se abre ya en la biblioteca
function bibliotecaEnPantalla() {
  if (eventosWeb.size) {
    avisarWeb({ tipo: 'biblioteca' });
    run('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', "(New-Object -ComObject WScript.Shell).AppActivate('VISIÓN') | Out-Null"]);
  } else {
    const chrome = KNOWN_EXES['Google Chrome'].find(f => fs.existsSync(f));
    chrome ? spawn(chrome, ['--app=http://localhost/vision/#biblioteca'], { detached: true, stdio: 'ignore' }).unref() : openUrl('http://localhost/vision/#biblioteca');
  }
}
iniciarMando();
process.on('exit', () => mando?.kill());

// Captura de todas las pantallas en un .png
async function capturarPantalla(archivo) {
  const dir = path.dirname(archivo);
  await powershell(`New-Item -ItemType Directory -Force '${dir.replace(/'/g, "''")}' | Out-Null; Add-Type -AssemblyName System.Windows.Forms, System.Drawing; ` +
    `$b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $img = New-Object System.Drawing.Bitmap $b.Width, $b.Height; ` +
    `$g = [System.Drawing.Graphics]::FromImage($img); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $img.Size); $img.Save('${archivo.replace(/'/g, "''")}'); $g.Dispose(); $img.Dispose()`);
  if (!fs.existsSync(archivo)) throw new Error('No pude guardar la captura.');
  return archivo;
}

// Captura para el botón de foto de la app de Windows: la misma captura PNG de «toma una captura» (la app la
// reduce antes de mandarla a la nube), devuelta en base64; el temporal se borra enseguida
async function capturaParaFoto() {
  const archivo = path.join(os.tmpdir(), `vision-captura-${process.pid}.png`);
  try {
    await capturarPantalla(archivo);
    return fs.readFileSync(archivo).toString('base64');
  } finally {
    fs.rm(archivo, { force: true }, () => {});
  }
}

// «¿Qué hay en mi pantalla?», «ayúdame con este error en pantalla», «tradúceme lo que estoy viendo»: Claude
// recibe una captura recién tomada (en una carpeta oculta del cerebro, que no se sube a la nube y se sobrescribe)
const PANTALLA_RX = /\b(pantalla|lo que (estoy viendo|tengo abierto|veo)|mira (esto|mi pc|lo que tengo))\b/;
const PANTALLA_NO = /\b(brillo|apaga|enciende|compr\w*|precio|recomienda\w*|cual|mejor|cuanto cuesta|tamano|pulgadas|resolucion de)\b/;
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const quierePantalla = m => { const s = norm(m); return PANTALLA_RX.test(s) && !PANTALLA_NO.test(s); };
async function conPantalla(message) {
  const rel = '.vision/pantalla.png';
  await capturarPantalla(path.join(VAULT, rel));
  return `[Captura de la pantalla del PC de Daniel tomada en este momento: ${rel}. Ábrela con Read y responde a partir de lo ` +
    `que ves. Si una ventana de Visión tapa algo, ignórala y céntrate en lo demás.]\n${message}`;
}

/* ---------- Control del PC: apagar, reiniciar, suspender, bloquear, brillo, capturas y limpieza ----------
   Lo que borra algo o puede hacer perder trabajo (apagar o reiniciar ya, vaciar la papelera, borrar los
   temporales) exige confirmado: true; sin él responde {confirmar} con la pregunta que Visión debe hacerte. La regla
   está aquí, en el motor, para que ninguna versión de Visión (web, celular, nube) se la pueda saltar. */
const SISTEMA = {
  apagar: { pregunta: m => m ? null : '¿Apago el PC ahora? Se cerrará todo lo que tengas abierto.' },
  reiniciar: { pregunta: () => '¿Reinicio el PC ahora? Se cerrará todo lo que tengas abierto.' },
  papelera: { pregunta: () => '¿Vacío la papelera de reciclaje? Lo que hay ahí se borrará para siempre.' },
  temporales: { pregunta: () => '¿Borro los archivos temporales? Es seguro, pero no se pueden recuperar.' },
  cancelar: {}, suspender: {}, bloquear: {}, brillo: {}, captura: {}
};
async function sistema({ accion, minutos, nivel, cambio, confirmado }) {
  const def = SISTEMA[accion];
  if (!def) throw new Error('Acción del sistema desconocida.');
  const pregunta = def.pregunta?.(Number(minutos) || 0);
  if (pregunta && confirmado !== true) return { confirmar: pregunta };
  switch (accion) {
    case 'apagar': {
      const seg = Math.max(0, Math.min(Number(minutos) || 0, 1440)) * 60;
      await exitCode('shutdown', ['/s', '/t', String(seg || 5)]);
      return { dice: seg ? `Apagaré el PC en ${minutos} minuto${minutos == 1 ? '' : 's'}. Di «cancela el apagado» si cambias de idea.` : 'Apagando el PC.' };
    }
    case 'reiniciar': await exitCode('shutdown', ['/r', '/t', '5']); return { dice: 'Reiniciando el PC.' };
    case 'cancelar': return { dice: await exitCode('shutdown', ['/a']) === 0 ? 'Cancelé el apagado.' : 'No había ningún apagado programado.' };
    case 'suspender':
      setTimeout(() => run('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"]), 1500);
      return { dice: 'Suspendiendo el PC.' };
    case 'bloquear': run('rundll32.exe', ['user32.dll,LockWorkStation']); return { dice: 'PC bloqueado.' };
    case 'brillo': {
      const actual = Number((await powershell('(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness')).trim());
      if (Number.isNaN(actual)) throw new Error('Esta pantalla no deja cambiar el brillo desde Windows.');
      const nuevo = Math.max(0, Math.min(100, nivel != null ? Number(nivel) : actual + (Number(cambio) || 0)));
      await powershell(`(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1) | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{Timeout=1; Brightness=${nuevo}} | Out-Null`);
      return { dice: `Brillo al ${nuevo} %.` };
    }
    case 'captura': {
      const archivo = path.join(os.homedir(), 'Pictures', 'Capturas', `Visión ${new Date().toLocaleString('sv').replace(/:/g, '.')}.png`);
      await capturarPantalla(archivo);
      return { dice: `Listo, guardé la captura en Imágenes, Capturas.`, archivo };
    }
    case 'papelera': await powershell('Clear-RecycleBin -Force -ErrorAction SilentlyContinue'); return { dice: 'Vacié la papelera de reciclaje.' };
    case 'temporales': {
      const antes = Number((await powershell(`(Get-ChildItem $env:TEMP -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum`)).trim()) || 0;
      // Lo que esté en uso (incluido lo de Visión) se salta solo
      await powershell(`Get-ChildItem $env:TEMP -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue`);
      const despues = Number((await powershell(`(Get-ChildItem $env:TEMP -Recurse -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum`)).trim()) || 0;
      return { dice: `Borré los archivos temporales: liberé ${Math.max(0, Math.round((antes - despues) / 1048576))} MB.` };
    }
  }
}

// Recordatorios desde la Visión local: Calendar y Tasks viven en la nube (allí está el permiso de Google), así
// que el motor se los pasa identificándose con el token del enlace (nube.json). Render gratis puede tardar en despertar.
async function alaNube(ruta, datos) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(process.env.VISION_NUBE || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Vision', 'nube.json'), 'utf8')); }
  catch { throw new Error('Este PC no está enlazado con Visión en la nube (falta nube.json).'); }
  const base = String(cfg.url).replace(/^ws/, 'http').replace(/\/agente$/, '');
  const r = await fetch(base + ruta, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.token },
    body: JSON.stringify(datos), signal: AbortSignal.timeout(60000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'La nube no respondió.');
  return j;
}
const recordatorioEnLaNube = texto => alaNube('/api/agente/recordatorio', { texto });
// Notificación push al celular (aunque la app esté cerrada); si falla no pasa nada: el aviso ya está en el PC
const avisoAlCelular = (titulo, texto) => alaNube('/api/agente/aviso', { titulo, texto }).catch(e => console.error(`No pude avisar al celular («${titulo}»): ${e.message}`));

// Lo que suena ahora en el PC (título y artista), desde los controles multimedia de Windows: los mismos que
// salen al subir el volumen. Sirve aunque la pestaña de YouTube Music no esté al frente. Prefiere el navegador.
const SONANDO_PS = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Esperar($op, [type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$mgr = Esperar ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$lista = foreach ($s in $mgr.GetSessions()) {
  $p = Esperar ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  @{ app = $s.SourceAppUserModelId; titulo = $p.Title; artista = $p.Artist; sonando = ($s.GetPlaybackInfo().PlaybackStatus -eq 'Playing') }
}
[Console]::OutputEncoding = [Text.Encoding]::UTF8
ConvertTo-Json @($lista) -Compress`;
// El identificador EXACTO de lo que suena en YouTube Music: la dirección de su pestaña (watch?v=…), leída de la
// barra de direcciones del navegador con la accesibilidad de Windows (lo mismo que usa un lector de pantalla).
// Solo si la pestaña de YouTube Music es la que está a la vista en su ventana.
// Recorre TODAS las ventanas de primer nivel (Get-Process solo muestra una por programa, y Brave puede tener varias)
const URL_YTM_PS = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$ventanas = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$cond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
foreach ($v in $ventanas) {
  if ($v.Current.Name -notlike '*YouTube Music*' -or $v.Current.Name -notmatch 'Brave|Chrome|Edge') { continue }
  $barra = $v.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if ($barra) { $barra.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value; break }
}`;
async function idYouTubeMusic() {
  const salida = await new Promise(resolve => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(URL_YTM_PS, 'utf16le').toString('base64')], { windowsHide: true });
    const limite = setTimeout(() => child.kill(), 6000); // la accesibilidad de Windows a veces se cuelga
    let out = ''; child.stdout.on('data', d => out += d);
    child.on('close', () => { clearTimeout(limite); resolve(out); }); child.on('error', () => { clearTimeout(limite); resolve(''); });
  });
  return /music\.youtube\.com\/watch\?(?:.*&)?v=([\w-]{11})/.exec(salida)?.[1] || null;
}

async function sonandoAhora() {
  const salida = await new Promise(resolve => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SONANDO_PS, 'utf16le').toString('base64')], { windowsHide: true });
    let out = ''; child.stdout.on('data', d => out += d); child.on('close', () => resolve(out)); child.on('error', () => resolve(''));
  });
  let lista = [];
  try { lista = [].concat(JSON.parse(salida.trim() || '[]')).filter(x => x && x.titulo); } catch {}
  const navegador = x => /brave|chrome|msedge|firefox/i.test(x.app);
  const s = lista.find(x => x.sonando && navegador(x)) || lista.find(x => x.sonando) || lista.find(navegador) || lista[0];
  if (!s) return null;
  // Si suena en el navegador y la pestaña de YouTube Music está a la vista, su id exacto
  const id = navegador(s) ? await idYouTubeMusic().catch(() => null) : null;
  return { titulo: s.titulo, artista: s.artista || '', ...(id && { id }) };
}

// Rutinas (rutinas.json): una frase hace varias cosas. Acciones: {ventiladores: on|off}, {abrir: enlace,
// steam://… o vscode://…, en: "chrome"|"brave" opcional}, {app: AppID del menú Inicio}, {carpeta: ruta},
// {vscode: carpeta}, {esperar: segundos}. Se leen en cada uso: editar el archivo basta.
const NAVEGADORES = { chrome: () => KNOWN_EXES['Google Chrome'].find(f => fs.existsSync(f)), brave: () => BRAVE };
const RUTINAS_FILE = path.join(__dirname, 'rutinas.json');
function readRutinas() {
  try { return JSON.parse(fs.readFileSync(RUTINAS_FILE, 'utf8').replace(/^﻿/, '')); } catch { return {}; }
}
async function runRutina(r) {
  const fallos = [];
  for (const a of r.acciones || []) {
    try {
      if (a.ventiladores) { cancelCooldown(); await fans(a.ventiladores); }
      else if (a.esperar) await new Promise(r => setTimeout(r, Math.min(Number(a.esperar) || 0, 15) * 1000));
      else if (a.abrir && a.en && /^https:\/\//.test(a.abrir)) {
        const exe = NAVEGADORES[a.en]?.();
        exe ? spawn(exe, [a.abrir], { detached: true, stdio: 'ignore' }).unref() : openUrl(a.abrir);
      }
      else if (a.abrir && /^(https|steam|vscode):\/\//.test(a.abrir)) openUrl(a.abrir);
      else if (a.vscode) {
        const code = KNOWN_EXES['Visual Studio Code'].find(f => fs.existsSync(f));
        if (!code) throw new Error('No encontré VS Code.');
        spawn(code, [a.vscode], { detached: true, stdio: 'ignore' }).unref();
      }
      else if (a.app) openApp(a.app);
      else if (a.carpeta && fs.existsSync(a.carpeta)) run('explorer.exe', [a.carpeta]);
    } catch (e) { fallos.push(e.message); }
  }
  return { dice: r.dice || 'Listo.', fans: !!fanState?.on, fallos };
}

// Búsqueda en YouTube sin clave de API: toma el primer video de la página de resultados
async function youtubeFirst(q) {
  const r = await fetch('https://www.youtube.com/results?hl=es&search_query=' + encodeURIComponent(q), {
    headers: { 'Accept-Language': 'es-ES,es;q=0.9', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' }
  });
  const m = (await r.text()).match(/"videoRenderer":\{"videoId":"([\w-]{11})"[\s\S]*?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/);
  if (!m) throw new Error('No encontré resultados en YouTube.');
  return { id: m[1], title: JSON.parse(`"${m[2]}"`) };
}

// YouTube a veces no da resultados con listas de artistas («Otra Vez DUKI, Salastkbron y Lucho SSJ»):
// se reintenta sin comas ni «y», y luego solo con las primeras palabras
async function youtubeFlexible(q) {
  const intentos = [q, q.replace(/,|\s(y|&|feat\.?|ft\.?)\s/gi, ' ').replace(/\s+/g, ' ').trim(), q.split(/\s+/).slice(0, 4).join(' ')];
  let ultimo;
  for (const intento of [...new Set(intentos)].filter(Boolean)) {
    try { return await youtubeFirst(intento); } catch (e) { ultimo = e; }
  }
  throw ultimo || new Error('No encontré resultados en YouTube.');
}

// Teclas multimedia de Windows (controlan YouTube, YouTube Music, Spotify…)
const MEDIA_KEYS = { playpause: 0xB3, next: 0xB0, prev: 0xB1, volup: 0xAF, voldown: 0xAE, mute: 0xAD };
function mediaKey(key) {
  const vk = MEDIA_KEYS[key];
  if (!vk) throw new Error('Tecla desconocida.');
  const times = key === 'volup' || key === 'voldown' ? 5 : 1;
  return powershell(`$s='[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, uint f, UIntPtr e);'; ` +
    `Add-Type -Namespace V -Name K -MemberDefinition $s; 1..${times} | % { [V.K]::keybd_event(${vk},0,0,[UIntPtr]::Zero); [V.K]::keybd_event(${vk},0,2,[UIntPtr]::Zero) }`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 400000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
  });
}

http.createServer(async (req, res) => {
  // Portadas propias de la biblioteca: <img> no manda Origin; solo sirve imágenes de la carpeta portadas
  const portada = req.method === 'GET' && req.url.match(/^\/portada\/([^/?]+)(\?.*)?$/);
  if (portada) {
    let nombre = '';
    try { nombre = path.basename(decodeURIComponent(portada[1])); } catch {}
    const f = path.join(PORTADAS_DIR, nombre);
    // Solo imágenes de la carpeta portadas (basename: nada de «..\»)
    if (!/\.(jpe?g|png|webp)$/i.test(nombre) || !fs.existsSync(f)) { res.writeHead(404).end(); return; }
    const tipo = { '.png': 'image/png', '.webp': 'image/webp' }[path.extname(f).toLowerCase()] || 'image/jpeg';
    res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': 'max-age=300' });
    fs.createReadStream(f).pipe(res);
    return;
  }
  const origin = req.headers.origin || '';
  if (!ALLOWED.test(origin)) { res.writeHead(403).end(); return; }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

  try {
    if (req.method === 'GET' && req.url === '/ping') return res.writeHead(200).end('"ok"');
    if (req.method === 'GET' && req.url === '/status') return res.writeHead(200).end(JSON.stringify(status()));
    if (req.method === 'POST' && req.url === '/log') {
      const intercambio = await readBody(req);
      logExchange(intercambio);
      recordarLuego(intercambio);
      notesChanged();
      return res.writeHead(200).end('"ok"');
    }
    if (req.method === 'GET' && req.url === '/games') {
      const lista = await listGames();
      const covers = await Promise.all(lista.map(g => coverOf(g).catch(() => ({}))));
      return res.writeHead(200).end(JSON.stringify(lista.map(({ id, name, tipo }, i) => ({ id, name, tipo, ...covers[i] }))));
    }
    if (req.method === 'POST' && req.url === '/launch') {
      const { id, admin } = await readBody(req);
      const g = (await listGames()).find(g => g.id === String(id));
      if (!g) return res.writeHead(404).end(JSON.stringify({ error: 'Juego no encontrado.' }));
      if (admin) {
        const exe = exePath(g);
        if (!exe) return res.writeHead(400).end(JSON.stringify({ error: `No sé abrir ${g.name} como administrador.` }));
        openAsAdmin(exe);
        if (g.tipo === 'juego') { musicaParaJugar(g).catch(e => console.error('Música para jugar:', e.message)); vigilar(g); }
        return res.writeHead(200).end(JSON.stringify({ name: g.name, admin: true, fans: await fansForGame(g), historia: g.tipo === 'juego' && esDeHistoria(g) }));
      }
      g.url ? openUrl(g.url) : openApp(g.app);
      if (g.tipo === 'juego') { musicaParaJugar(g).catch(e => console.error('Música para jugar:', e.message)); vigilar(g); }
      // historia: true → no se puso música (Visión te lo dice y te recuerda cómo pedirla)
      return res.writeHead(200).end(JSON.stringify({ name: g.name, fans: await fansForGame(g), historia: g.tipo === 'juego' && esDeHistoria(g) }));
    }
    // «Pon música para jugar», «reproduce la playlist videojuegos»: tu playlist en Brave, en el PC
    if (req.method === 'POST' && req.url === '/musica-jugar') {
      const r = await musicaParaJugar(null, { forzar: true });
      const dice = { playlist: 'Poniendo tu playlist de videojuegos en el PC.', 'spotify app': 'Poniendo tu playlist de videojuegos en Spotify.',
        'spotify web': 'Abrí tu playlist de videojuegos en Spotify (en Brave): dale play, Spotify web no arranca sola.' }[r] ||
        'No encontré tu playlist «Videojuegos» en YouTube Music; abrí YouTube Music en el PC.';
      return res.writeHead(200).end(JSON.stringify({ dice }));
    }
    // Botón de foto de la app de Windows: captura de la pantalla (solo desde este PC: no está en la lista de la nube)
    if (req.method === 'POST' && req.url === '/captura-foto') {
      return res.writeHead(200).end(JSON.stringify({ imagen: await capturaParaFoto() }));
    }
    // Avisos del motor a la web (p. ej. «abre la biblioteca» al mantener X en el control)
    if (req.method === 'GET' && req.url === '/eventos') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': conectado\n\n');
      eventosWeb.add(res);
      const latido = setInterval(() => res.write(': latido\n\n'), 25000);
      req.on('close', () => { clearInterval(latido); eventosWeb.delete(res); });
      return;
    }
    if (req.method === 'GET' && req.url === '/sonando') return res.writeHead(200).end(JSON.stringify(await sonandoAhora()));
    // Buscar una canción desde tu internet de casa (desde la nube YouTube suele bloquear): {id, title}
    if (req.method === 'POST' && req.url === '/buscar') return res.writeHead(200).end(JSON.stringify(await youtubeFlexible(String((await readBody(req)).q || '').slice(0, 200))));
    // Playlists de YouTube Music en Brave (sin anuncios); solo direcciones de YouTube Music
    if (req.method === 'POST' && req.url === '/musica-abrir') {
      const { url } = await readBody(req);
      if (!/^https:\/\/music\.youtube\.com\//.test(String(url))) return res.writeHead(400).end(JSON.stringify({ error: 'Solo enlaces de YouTube Music.' }));
      BRAVE ? spawn(BRAVE, [url], { detached: true, stdio: 'ignore' }).unref() : openUrl(url);
      return res.writeHead(200).end('"ok"');
    }
    // Música de YouTube y contactos desde la Visión local: los resuelve la nube (allí está tu permiso de Google)
    if (req.method === 'POST' && (req.url === '/musica' || req.url === '/contacto')) {
      const datos = await readBody(req);
      return res.writeHead(200).end(JSON.stringify(await alaNube('/api/agente' + req.url, datos).catch(e => ({ dice: e.message }))));
    }
    // Juegos gratis y precios de juegos desde la Visión local: los vigila la nube (avisa al celular)
    if (req.method === 'POST' && ['/juegos', '/noticias', '/correo', '/gastos', '/proyectos'].includes(req.url)) { // noticias, Gmail, Drive, gastos y proyectos
      const { texto } = await readBody(req);
      return res.writeHead(200).end(JSON.stringify(await alaNube('/api/agente' + req.url, { texto }).catch(e => ({ dice: e.message }))));
    }
    // «Buenos días, Visión» desde la Visión local: lo arma la nube (allí están Calendar, Tasks y la copia del cerebro)
    if (req.method === 'POST' && req.url === '/resumen') {
      const { lat, lon } = await readBody(req); // dónde estás (para el clima), si el navegador lo dio
      return res.writeHead(200).end(JSON.stringify(await alaNube('/api/agente/resumen', { lat, lon }).catch(e => ({ dice: e.message }))));
    }
    // Cómo llegar desde la Visión local (la nube consulta OpenStreetMap; lat/lon si el navegador los dio)
    if (req.method === 'POST' && req.url === '/rutas') {
      const { texto, lat, lon } = await readBody(req);
      return res.writeHead(200).end(JSON.stringify(await alaNube('/api/agente/rutas', { texto, lat, lon }).catch(e => ({ dice: e.message }))));
    }
    // «Revisión semanal» desde la Visión local (la arma la nube)
    if (req.method === 'POST' && req.url === '/semana') {
      return res.writeHead(200).end(JSON.stringify(await alaNube('/api/agente/semana', {}).catch(e => ({ dice: e.message }))));
    }
    // «Prueba las notificaciones» desde la Visión local
    if (req.method === 'POST' && req.url === '/push-prueba') {
      const r = await alaNube('/api/agente/aviso', { titulo: '🔔 Prueba de Visión', texto: 'Si ves esto, las notificaciones funcionan.' }).catch(e => ({ enviados: 0, motivo: e.message }));
      return res.writeHead(200).end(JSON.stringify({ dice: r.enviados ? 'Te mandé una notificación de prueba al celular. ¿Te llegó?' : `No llegó. ${r.motivo}` }));
    }
    if (req.method === 'POST' && req.url === '/recordatorio') {
      return res.writeHead(200).end(JSON.stringify(await recordatorioEnLaNube(String((await readBody(req)).texto || '')).catch(e => ({ dice: e.message }))));
    }
    if (req.method === 'POST' && req.url === '/sistema') {
      // {confirmar: pregunta} si hace falta tu permiso; {dice} si ya lo hizo
      return res.writeHead(200).end(JSON.stringify(await sistema(await readBody(req))));
    }
    if (req.method === 'GET' && req.url === '/rutinas') {
      return res.writeHead(200).end(JSON.stringify(Object.entries(readRutinas()).map(([nombre, r]) => ({ nombre, frases: r.frases || [] }))));
    }
    if (req.method === 'POST' && req.url === '/rutina') {
      const r = readRutinas()[String((await readBody(req)).nombre || '')];
      if (!r) return res.writeHead(404).end(JSON.stringify({ error: 'No tengo esa rutina.' }));
      return res.writeHead(200).end(JSON.stringify(await runRutina(r)));
    }
    if (req.method === 'POST' && req.url === '/close') {
      const { id } = await readBody(req);
      const g = (await listGames()).find(g => g.id === String(id));
      if (!g) return res.writeHead(404).end(JSON.stringify({ error: 'Juego no encontrado.' }));
      const r = await closeApp(g);
      const enfriar = g.tipo === 'juego' && r.cerrados > 0 && fanState?.on !== false;
      if (r.cerrados > 0) vigilados.delete(g.id); // ya se sabe que se cerró: la vigilancia no lo vuelve a contar
      if (enfriar) startCooldown();
      return res.writeHead(200).end(JSON.stringify({ name: g.name, tipo: g.tipo, ...r, fans: !!fanState?.on, ...(enfriar && { enfriar: COOLDOWN_MIN }) }));
    }
    if (req.method === 'POST' && req.url === '/play') {
      const { q, music } = await readBody(req);
      const v = await youtubeFlexible(String(q || ''));
      const url = (music ? 'https://music.youtube.com/watch?v=' : 'https://www.youtube.com/watch?v=') + v.id;
      // La música suena en Brave (sin anuncios); los videos, en el navegador predeterminado
      music && BRAVE ? spawn(BRAVE, [url], { detached: true, stdio: 'ignore' }).unref() : openUrl(url);
      return res.writeHead(200).end(JSON.stringify(v));
    }
    if (req.method === 'POST' && req.url === '/media') {
      await mediaKey((await readBody(req)).key);
      return res.writeHead(200).end('"ok"');
    }
    if (req.method === 'POST' && req.url === '/fans') {
      cancelCooldown(); // lo que pidas tú manda sobre el apagado automático…
      autoPausaHasta = Date.now() + 10 * 60000; autoEncendidos = false; // …y sobre el modo por temperatura
      const r = await fans(String((await readBody(req)).mode || 'toggle'));
      return res.writeHead(200).end(JSON.stringify({ on: r.on }));
    }
    if (req.method === 'POST' && req.url === '/open') {
      const { url } = await readBody(req);
      // Solo enlaces web y de Obsidian: nada de rutas a programas o archivos
      if (!/^(https:\/\/|obsidian:\/\/)/.test(String(url))) return res.writeHead(400).end(JSON.stringify({ error: 'Enlace no permitido.' }));
      openUrl(String(url));
      return res.writeHead(200).end('"ok"');
    }
    if (req.method === 'POST' && req.url === '/restart') {
      // El supervisor lo vuelve a levantar enseguida
      if (process.send) process.send('restart');
      res.writeHead(200).end('"ok"');
      return setTimeout(() => process.exit(0), 200);
    }
    if (req.method === 'POST' && req.url === '/warm') {
      session.warm();
      return res.writeHead(200).end('"ok"');
    }
    if (req.method === 'POST' && req.url === '/reset') {
      session.stop(); session.start();
      return res.writeHead(200).end('"ok"');
    }
    if (req.method === 'POST' && req.url === '/chat') {
      // Respuesta en vivo: una línea JSON por fragmento ({text} / {reset}) y al final {done, text} o {error}
      const body = await readBody(req);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
      // Confirma ya que recibió la pregunta: si Claude estaba dormido tarda en escribir y la app no debe rendirse
      res.flushHeaders();
      const send = o => res.write(JSON.stringify(o) + '\n');
      try {
        let message = String(body.message || '');
        if (quierePantalla(message)) message = await conPantalla(message).catch(() => message);
        const text = await askClaude({
          message, context: body.context ? String(body.context) : '',
          research: body.research ? String(body.research) : '', history: body.history, deep: !!body.deep
        }, send);
        send({ done: true, text });
      } catch (e) { send({ error: e.message }); }
      notesChanged();
      return res.end();
    }
    res.writeHead(404).end('{}');
  } catch (e) {
    if (!res.headersSent) res.writeHead(500);
    res.end(JSON.stringify({ error: e.message }));
  }
}).on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `El puerto ${PORT} ya está en uso: probablemente el puente ya está abierto en otra ventana.` : e.message);
  session.stop(); process.exit(1);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Puente de VISIÓN activo en http://127.0.0.1:${PORT} (modelo: ${MODEL})`);
  console.log(`Memoria (vault): ${VAULT}`);
  require('./agente-nube')(PORT, console.log, VAULT); // enlace con Visión en la nube (y copia del cerebro), si está configurado
  console.log('Deja esta ventana abierta mientras usas VISIÓN.');
});
