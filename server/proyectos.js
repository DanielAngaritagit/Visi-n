// «¿Cómo va SICA?» (o cualquier proyecto con nota en Proyectos/ del cerebro): último cambio en GitHub, si la
// última corrida de GitHub Actions pasó, issues abiertos, si la demo responde y los pendientes del cerebro.
// «¿Cómo van mis proyectos?»: hace cuánto se tocó cada uno. Sin IA. Lee repo: y demo: del frontmatter de la nota.
const db = require('./db');
const env = require('./env');

const DIA = 864e5;
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();
const limpiar = s => String(s).replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a).replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim().replace(/[.;:,]+$/, '');
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const unir = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}` : l[0] || '');
const hace = fecha => {
  const d = Math.floor((Date.now() - new Date(fecha).getTime()) / DIA);
  return d <= 0 ? 'hoy' : d === 1 ? 'ayer' : d < 60 ? `hace ${d} días` : `hace ${Math.round(d / 30)} meses`;
};

// «¿Cómo va SICA?», «¿cómo vamos con NexusCol?», «estado del proyecto SICA», «¿cómo van mis proyectos?»
const PROYECTO_RX = /^(como va|como vamos con|en que va|estado (del proyecto|de)) (el proyecto |mi proyecto )?(?!(el |la |mi )?(dolar|clima|tiempo|dia|semana|mes|partido|trafico|cosa|todo)\b)(?<nombre>.{2,60}?)( vision)?$/;
const TODOS_RX = /^(como van|estado de) (mis|los) proyectos( vision)?$/;

function frontmatter(texto, clave) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(texto)?.[1] || '';
  return new RegExp(`^${clave}:\\s*(.+?)\\s*$`, 'm').exec(fm)?.[1]?.replace(/^['"]|['"]$/g, '') || null;
}

async function notasDeProyectos() {
  const rutas = [...(await db.notesManifest()).keys()].filter(r => r.startsWith('Proyectos/') && r.endsWith('.md'));
  return rutas.map(ruta => ({ ruta, nombre: ruta.slice(10, -3) }));
}

// La nota cuyo nombre más se parece a lo que dijiste («sica», «gestion escolar», «nexus col»)
function elegir(notas, dicho) {
  const d = norm(dicho), dJunto = d.replace(/ /g, '');
  const puntos = n => {
    const nn = norm(n.nombre), junto = nn.replace(/ /g, '');
    if (nn === d || junto === dJunto) return 3;
    if (junto.includes(dJunto) || dJunto.includes(junto)) return 2;
    return d.split(' ').filter(w => w.length > 2 && nn.split(' ').includes(w)).length ? 1 : 0;
  };
  return notas.map(n => ({ n, p: puntos(n) })).filter(x => x.p).sort((a, b) => b.p - a.p)[0]?.n || null;
}

const repoDe = url => /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url || ''))?.slice(1, 3).join('/') || null;

// Sin token GitHub da 60 consultas por hora por IP, y la IP de Render la comparten muchos servicios: se usa
// GITHUB_TOKEN si existe (5000 por hora) y cada repositorio se guarda 15 minutos
const cacheGithub = new Map(); // repo → {at, datos}
async function leerGithub(repo, url) {
  const pedir = conToken => fetch(`https://api.github.com/repos/${repo}${url}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'vision', ...(conToken ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}) },
    signal: AbortSignal.timeout(10000)
  });
  let r = await pedir(!!env.GITHUB_TOKEN);
  // Un token vencido o sin permiso para ese repositorio: los públicos se leen sin token
  if (env.GITHUB_TOKEN && (r.status === 401 || r.status === 403) && r.headers.get('x-ratelimit-remaining') !== '0') {
    console.error(`GitHub rechazó GITHUB_TOKEN para ${repo} (${r.status}); pruebo sin token.`);
    r = await pedir(false);
  }
  if (r.ok) return r.json();
  if (r.status === 404) throw new Error('GitHub no encuentra el repositorio (¿es privado o cambió de nombre?)');
  if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
    const min = Math.max(1, Math.ceil((Number(r.headers.get('x-ratelimit-reset')) * 1000 - Date.now()) / 60000));
    throw new Error(`GitHub llegó a su límite de consultas${env.GITHUB_TOKEN ? '' : ' sin token'}; vuelve a preguntar en ${min} minuto${min === 1 ? '' : 's'}`);
  }
  const detalle = await r.json().then(j => j.message, () => '');
  console.error(`GitHub ${r.status} en ${repo}${url}: ${detalle}`);
  throw new Error(`GitHub respondió ${r.status}${detalle ? ` (${detalle.slice(0, 80)})` : ''}`);
}

async function github(repo) {
  const guardado = cacheGithub.get(repo);
  if (guardado && Date.now() - guardado.at < 15 * 60000) return guardado.datos;
  const [info, commits, runs] = await Promise.all([leerGithub(repo, ''), leerGithub(repo, '/commits?per_page=1'), leerGithub(repo, '/actions/runs?per_page=1').catch(() => ({}))]);
  const c = commits[0], run = runs.workflow_runs?.[0];
  const datos = {
    cuando: c?.commit?.committer?.date || info.pushed_at,
    mensaje: c?.commit?.message?.split('\n')[0].slice(0, 100) || null,
    // open_issues_count incluye pull requests abiertos
    issues: info.open_issues_count || 0,
    ci: run ? { ok: run.conclusion === 'success', estado: run.status === 'completed' ? run.conclusion : 'en curso', nombre: run.name } : null
  };
  cacheGithub.set(repo, { at: Date.now(), datos });
  return datos;
}

// Render gratis se duerme: la primera visita puede tardar casi un minuto en despertar
async function demo(url) {
  const t = Date.now();
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60000) });
    return { ok: r.status < 500, codigo: r.status, segundos: Math.round((Date.now() - t) / 1000) };
  } catch (e) {
    return { ok: false, codigo: /timeout|abort/i.test(e.name + e.message) ? 'no respondió en un minuto' : e.message };
  }
}

function pendientes(nota, nombre, inicio) {
  const propios = [...nota.matchAll(/^\s*- \[ \] (.+)$/gm)].map(m => limpiar(m[1]));
  const seccion = inicio?.split(/\n#+ .*Pendientes/i)[1]?.split(/\n#+ /)[0] || '';
  const n = norm(nombre);
  const globales = [...seccion.matchAll(/^\s*- \[ \] (.+)$/gm)].map(m => m[1]).filter(p => norm(p).includes(n)).map(p => limpiar(p.split('→')[0]));
  return [...new Set([...propios, ...globales])];
}

async function estado(dicho) {
  const notas = await notasDeProyectos();
  const p = elegir(notas, dicho);
  if (!p) {
    return { dice: notas.length ? `No encontré «${dicho}» en tus proyectos. Tengo: ${unir(notas.map(n => n.nombre))}.` : 'No tengo notas de proyectos en la copia del cerebro (carpeta Proyectos).' };
  }
  const [nota, inicio] = await Promise.all([db.getNote(p.ruta), db.getNote('00 Inicio.md').catch(() => null)]);
  const repo = repoDe(frontmatter(nota, 'repo')), web = frontmatter(nota, 'demo'), fase = frontmatter(nota, 'estado');
  const [gh, de] = await Promise.allSettled([
    repo ? github(repo) : Promise.reject(new Error('sin repo')),
    /^https:\/\//.test(web || '') ? demo(web) : Promise.reject(new Error('sin demo'))
  ]);
  const frases = [`${p.nombre}${fase ? ` (${fase})` : ''}.`];
  if (gh.status === 'fulfilled') {
    const g = gh.value;
    frases.push(`El último cambio fue ${hace(g.cuando)}${g.mensaje ? `: «${g.mensaje}»` : ''}.`);
    if (g.ci) frases.push(g.ci.ok ? 'La última revisión automática pasó.' : `La última revisión automática ${g.ci.estado === 'en curso' ? 'sigue en curso' : `falló (${g.ci.nombre})`}.`);
    if (g.issues) frases.push(`Tiene ${plural(g.issues, 'issue o pull request abierto', 'issues o pull requests abiertos')}.`);
  } else if (repo) frases.push(`No pude revisar GitHub: ${gh.reason.message.replace(/^GitHub /, '')}.`);
  if (de.status === 'fulfilled') {
    const d = de.value;
    frases.push(d.ok ? `La demo responde${d.segundos > 15 ? ` (tardó ${d.segundos} s en despertar)` : ''}.` : `⚠️ La demo no responde: ${typeof d.codigo === 'number' ? `error ${d.codigo}` : d.codigo}.`);
  }
  const pe = pendientes(nota, p.nombre, inicio);
  frases.push(pe.length ? `Pendientes en el cerebro: ${unir(pe.slice(0, 3))}${pe.length > 3 ? ` y ${pe.length - 3} más` : ''}.` : 'No tiene pendientes anotados en el cerebro.');
  return { dice: frases.join(' ') };
}

async function todos() {
  const notas = await notasDeProyectos();
  if (!notas.length) return { dice: 'No tengo notas de proyectos en la copia del cerebro (carpeta Proyectos).' };
  const filas = await Promise.all(notas.map(async n => {
    const repo = repoDe(frontmatter(await db.getNote(n.ruta), 'repo'));
    if (!repo) return { n, txt: `${n.nombre}: sin repositorio anotado` };
    try { const g = await github(repo); return { n, cuando: g.cuando, txt: `${n.nombre}: último cambio ${hace(g.cuando)}${g.ci && !g.ci.ok && g.ci.estado !== 'en curso' ? ', con la revisión automática fallando' : ''}` }; }
    catch (e) { return { n, txt: `${n.nombre}: no pude revisar GitHub` }; }
  }));
  filas.sort((a, b) => String(b.cuando || '').localeCompare(String(a.cuando || '')));
  return { dice: `Tienes ${plural(notas.length, 'proyecto', 'proyectos')}. ${filas.map(f => f.txt).join('; ')}. Pregúntame «¿cómo va …?» para ver uno.` };
}

// Devuelve {dice} o null si la frase no es de proyectos
async function orden(texto) {
  const s = norm(texto);
  if (TODOS_RX.test(s)) return todos();
  const m = PROYECTO_RX.exec(s);
  return m ? estado(m.groups.nombre) : null;
}

module.exports = { PROYECTO_RX, TODOS_RX, orden };
