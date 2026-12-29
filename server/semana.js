// Revisión semanal («revisión semanal», «¿cómo me fue esta semana?»): tareas hechas la semana pasada, lo que
// queda (vencido y para esta semana), los eventos de los próximos 7 días, los gastos de la semana contra la
// anterior y los pendientes del cerebro. Sin IA (rápido y sin cuota). Cada parte es independiente.
// Los domingos a las 7 p. m. GitHub Actions la pide: llega como notificación y queda como nota en el cerebro
// (Visión/Revisiones/Revisión AAAA-MM-DD.md, la escribe el PC cuando se conecta).
const db = require('./db');
const google = require('./google');

const ZONA = 'America/Bogota';
const DIA = 864e5;
const colombia = (ms = Date.now()) => new Date(ms - 5 * 3600000); // sus campos UTC son la hora de Colombia
const conTope = (p, ms = 15000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('tardó demasiado')), ms))]);
const pesos = n => `${Math.round(n).toLocaleString('es-CO')} pesos`;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const diaDe = d => d.toLocaleDateString('es-CO', { timeZone: ZONA, weekday: 'long', day: 'numeric' });
const hora12 = d => d.toLocaleTimeString('es-CO', { timeZone: ZONA, hour: 'numeric', minute: '2-digit', hour12: true });
const limpiar = s => String(s).replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a).replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
// Medianoche de Colombia de hoy (como instante real)
const hoy0 = () => new Date(Date.UTC(...(d => [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()])(colombia())) + 5 * 3600000);

async function tareas(email) {
  const base = 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?maxResults=100';
  const [abiertas, hechas] = await Promise.all([
    google.leer(email, `${base}&showCompleted=false`),
    // Las completadas desde el celular quedan «ocultas»: sin showHidden no aparecen
    google.leer(email, `${base}&showCompleted=true&showHidden=true&completedMin=${encodeURIComponent(new Date(Date.now() - 7 * DIA).toISOString())}`)
  ]);
  const lista = (abiertas.items || []).filter(t => t.title?.trim());
  const hoy = colombia().toISOString().slice(0, 10), fin = colombia(Date.now() + 7 * DIA).toISOString().slice(0, 10);
  return {
    hechas: (hechas.items || []).filter(t => t.status === 'completed' && t.title?.trim()).map(t => t.title.trim()),
    pendientes: lista.length,
    vencidas: lista.filter(t => t.due && t.due.slice(0, 10) < hoy).map(t => t.title.trim()),
    semana: lista.filter(t => t.due && t.due.slice(0, 10) >= hoy && t.due.slice(0, 10) <= fin)
      .sort((a, b) => a.due.localeCompare(b.due)).map(t => ({ titulo: t.title.trim(), dia: diaDe(new Date(t.due.slice(0, 10) + 'T12:00:00-05:00')) }))
  };
}

async function eventos(email) {
  const desde = hoy0(), hasta = new Date(desde.getTime() + 8 * DIA);
  const j = await google.leer(email, 'https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=40' +
    `&timeMin=${encodeURIComponent(desde.toISOString())}&timeMax=${encodeURIComponent(hasta.toISOString())}`);
  return (j.items || []).filter(e => e.status !== 'cancelled').map(e => {
    const cuando = e.start?.dateTime ? new Date(e.start.dateTime) : new Date(`${e.start?.date}T12:00:00-05:00`);
    return { titulo: (e.summary || 'Un evento').trim(), dia: diaDe(cuando), hora: e.start?.dateTime ? hora12(cuando) : null };
  });
}

async function gastos(email) {
  // Hasta ahora (el domingo a las 7 p. m. cuenta lo de ese día) contra los 7 días anteriores
  const fin = new Date(Date.now() + 60000), medio = new Date(Date.now() - 7 * DIA), inicio = new Date(Date.now() - 14 * DIA);
  const lista = (await db.movimientos(email, inicio, fin)).filter(x => x.tipo === 'gasto');
  if (!lista.length) throw new Error('sin dato');
  const estas = lista.filter(x => new Date(x.fecha) >= medio), antes = lista.filter(x => new Date(x.fecha) < medio);
  const suma = l => l.reduce((a, x) => a + Number(x.monto), 0);
  const porCat = {};
  for (const g of estas) porCat[g.categoria] = (porCat[g.categoria] || 0) + Number(g.monto);
  const top = Object.entries(porCat).sort((a, b) => b[1] - a[1])[0];
  return { total: suma(estas), antes: suma(antes), cuantos: estas.length, top: top && { categoria: top[0] === 'tecnologia' ? 'tecnología' : top[0], monto: top[1] } };
}

// Los pendientes sin marcar de «📌 Pendientes globales» en 00 Inicio.md (copia del cerebro en la nube)
async function cerebro() {
  const inicio = await db.getNote('00 Inicio.md');
  const seccion = inicio?.split(/\n#+ .*Pendientes/i)[1]?.split(/\n#+ /)[0] || '';
  const lista = [...seccion.matchAll(/^\s*- \[ \] (.+)$/gm)].map(m => limpiar(m[1].split('→')[0])).filter(Boolean);
  if (!lista.length) throw new Error('sin pendientes');
  return lista;
}

const unir = l => (l.length > 1 ? `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}` : l[0] || '');

// Devuelve {dice (para leer en voz alta), corto (notificación), titulo, nota (markdown para el cerebro), ruta}
async function armar(email) {
  const nombre = (await db.getSettings(email).catch(() => ({}))).name?.trim() || 'Daniel';
  const conectado = await google.conectado(email).catch(e => { console.error('Revisión semanal: no pude saber si Google está conectado:', e.message); return false; });
  const sinGoogle = Promise.reject(new Error('sin Google'));
  sinGoogle.catch(() => {});
  const partes = await Promise.allSettled([
    conectado ? conTope(tareas(email)) : sinGoogle,
    conectado ? conTope(eventos(email)) : sinGoogle,
    conTope(gastos(email)),
    conTope(cerebro())
  ]);
  const [ta, ev, ga, ce] = partes.map(p => (p.status === 'fulfilled' ? p.value : null));
  const fallas = [];
  partes.forEach((p, i) => {
    if (p.status !== 'rejected') return;
    const m = p.reason?.message || String(p.reason);
    if (/sin (Google|pendientes|dato)/.test(m)) return;
    console.error('Revisión semanal:', m);
    fallas.push(`${['las tareas', 'el calendario', 'los gastos', 'el cerebro'][i]} (${m})`);
  });

  const frases = [], nota = [];
  const fecha = colombia().toISOString().slice(0, 10);
  nota.push('---', 'tags: [vision, revision-semanal]', `fecha: ${fecha}`, '---', '', `# Revisión semanal — ${new Date().toLocaleDateString('es-CO', { timeZone: ZONA, day: 'numeric', month: 'long', year: 'numeric' })}`, '');

  if (ta) {
    frases.push(ta.hechas.length ? `La semana pasada terminaste ${plural(ta.hechas.length, 'tarea', 'tareas')}${ta.hechas.length <= 3 ? `: ${unir(ta.hechas)}` : ''}.` : 'La semana pasada no marcaste tareas como hechas.');
    frases.push(ta.pendientes ? `Te ${ta.pendientes === 1 ? 'queda una tarea' : `quedan ${ta.pendientes} tareas`}` +
      (ta.vencidas.length ? `, ${ta.vencidas.length} vencida${ta.vencidas.length === 1 ? '' : 's'}` : '') +
      (ta.semana.length ? `; para esta semana: ${unir(ta.semana.slice(0, 3).map(t => `${t.titulo} (${t.dia})`))}${ta.semana.length > 3 ? ' y más' : ''}.` : '.') : 'No tienes tareas pendientes.');
    nota.push('## ✅ Tareas', '');
    if (ta.hechas.length) nota.push('**Hechas la semana pasada**', ...ta.hechas.map(t => `- [x] ${t}`), '');
    if (ta.vencidas.length) nota.push('**Vencidas**', ...ta.vencidas.map(t => `- [ ] ${t}`), '');
    if (ta.semana.length) nota.push('**Para esta semana**', ...ta.semana.map(t => `- [ ] ${t.titulo} — ${t.dia}`), '');
    nota.push(`Pendientes en total: ${ta.pendientes}.`, '');
  }
  if (ev) {
    frases.push(ev.length ? `En el calendario tienes ${plural(ev.length, 'evento', 'eventos')} los próximos 7 días: ${unir(ev.slice(0, 4).map(e => `${e.titulo} el ${e.dia}${e.hora ? ` a las ${e.hora}` : ''}`))}${ev.length > 4 ? ' y más' : ''}.` : 'No tienes eventos en el calendario los próximos 7 días.');
    nota.push('## 📅 Próximos 7 días', '', ...(ev.length ? ev.map(e => `- ${e.dia}${e.hora ? `, ${e.hora}` : ''} — ${e.titulo}`) : ['- Sin eventos.']), '');
  }
  if (ga) {
    const cambio = ga.antes ? Math.round(((ga.total - ga.antes) / ga.antes) * 100) : null;
    frases.push(`Gastaste ${pesos(ga.total)} en los últimos 7 días` +
      (cambio === null ? '' : cambio === 0 ? ', igual que la semana anterior' : `, ${Math.abs(cambio)} % ${cambio > 0 ? 'más' : 'menos'} que la semana anterior`) +
      (ga.top ? `; lo principal fue ${ga.top.categoria} (${pesos(ga.top.monto)}).` : '.'));
    nota.push('## 💸 Gastos', '', `- Últimos 7 días: ${pesos(ga.total)} en ${plural(ga.cuantos, 'gasto', 'gastos')}`, `- Semana anterior: ${pesos(ga.antes)}`,
      ...(ga.top ? [`- Lo principal: ${ga.top.categoria} (${pesos(ga.top.monto)})`] : []), '');
  }
  if (ce) {
    frases.push(`En el cerebro tienes ${plural(ce.length, 'pendiente global', 'pendientes globales')}; el primero: ${ce[0]}.`);
    nota.push('## 🧠 Pendientes del cerebro', '', ...ce.slice(0, 10).map(p => `- [ ] ${p}`), '', 'Ver [[00 Inicio]].', '');
  }
  if (!conectado) frases.push('Para ver tus tareas y tu agenda, di «conecta Google».');
  if (fallas.length) {
    frases.push(`No pude revisar ${unir(fallas.map(f => f.split(' (')[0]))}.`);
    nota.push('## ⚠️ Lo que no pude revisar', '', ...fallas.map(f => `- ${f}`), '');
  }

  const corto = [
    ta && `${plural(ta.hechas.length, 'tarea hecha', 'tareas hechas')}, ${ta.pendientes} pendiente${ta.pendientes === 1 ? '' : 's'}`,
    ev && plural(ev.length, 'evento esta semana', 'eventos esta semana'),
    ga && `gastaste ${pesos(ga.total)}`
  ].filter(Boolean).join(' · ') + (conectado ? '' : ' ⚠️ Google desconectado: di «conecta Google».');

  return {
    dice: `Revisión de la semana, ${nombre}. ${frases.join(' ')}`,
    corto: corto.trim() || 'Toca para ver tu revisión de la semana.',
    titulo: '🗓️ Tu revisión de la semana',
    nota: nota.join('\n'),
    ruta: `Visión/Revisiones/Revisión ${fecha}.md`
  };
}

module.exports = { armar };
