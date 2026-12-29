// Avisos sin que preguntes (notificación al celular). Lo despierta GitHub Actions cada ~3 horas de día:
// - Juegos gratis nuevos (GamerPower: Epic, Steam y GOG).
// - Juegos que pediste vigilar cuando bajan de precio (CheapShark: precios en dólares de varias tiendas).
// - Fallos de GitHub Actions en tus repositorios (solo si hay GITHUB_TOKEN) y de despliegues en Render (solo si hay
//   RENDER_API_KEY). Sin esas claves esa parte simplemente no corre.
// También responde por voz: «¿qué juegos gratis hay?», «avísame cuando Hollow Knight baje de precio»,
// «¿qué juegos estás vigilando?», «deja de vigilar Hollow Knight», «¿Silksong está en oferta?».
// Lo ya avisado se guarda en tus Ajustes de la nube (vigilancia), para no repetir.
const db = require('./db');
const env = require('./env');

const UA = { 'User-Agent': 'VISION-asistente-personal/1.0 (uso personal)' };
const getJson = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} respondió ${r.status}`);
  return r.json();
};
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,;:"«»]/g, ' ').replace(/\s+/g, ' ').trim();
const clave = s => norm(s).replace(/[^a-z0-9]/g, '');
const usd = n => `US$${Number(n).toFixed(2).replace(/\.00$/, '')}`;
const fechaCorta = s => {
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', timeZone: 'UTC' });
};

// Sin catch: si Neon no responde, es mejor fallar que tomar «sin ajustes» y luego guardar alertas vacías encima de las reales
async function ajustes(email) { return db.getSettings(email); }
async function guardar(email, cambios) { await db.mergeSettings(email, cambios); }

/* ---------- Juegos gratis (GamerPower) ---------- */
async function gratisAhora() {
  const lista = await getJson('https://www.gamerpower.com/api/filter?platform=epic-games-store.steam.gog&type=game');
  if (!Array.isArray(lista)) return []; // sin regalos activos responde un objeto con un mensaje
  return lista.filter(g => g.status === 'Active').map(g => ({
    id: String(g.id),
    titulo: String(g.title).replace(/\s*\((Epic Games|Steam|GOG)\)\s*/i, ' ').replace(/\s*Giveaway\s*$/i, '').replace(/\s+(Steam |GOG )?Key$/i, '').trim(),
    tienda: /epic/i.test(g.platforms) ? 'Epic Games' : /steam/i.test(g.platforms) ? 'Steam' : /gog/i.test(g.platforms) ? 'GOG' : 'PC',
    hasta: g.end_date && g.end_date !== 'N/A' ? fechaCorta(g.end_date) : null,
    vale: g.worth && g.worth !== 'N/A' ? g.worth : null,
    url: g.open_giveaway_url
  }));
}
const unoGratis = g => `${g.titulo} en ${g.tienda}${g.hasta ? ` (hasta el ${g.hasta})` : ''}`;

async function decirGratis() {
  const lista = await gratisAhora();
  if (!lista.length) return { dice: 'Ahora mismo no hay juegos gratis para quedarse en Epic, Steam ni GOG. Te aviso cuando salga uno.' };
  return {
    dice: `Hay ${lista.length === 1 ? 'un juego gratis' : `${lista.length} juegos gratis`} para quedártelo${lista.length === 1 ? '' : 's'}: ` +
      `${lista.slice(0, 6).map(unoGratis).join('; ')}${lista.length > 6 ? '; y más' : ''}.`,
    juegos: lista
  };
}

/* ---------- Precios (CheapShark) ---------- */
let tiendas = null; // storeID → nombre
async function nombreTienda(id) {
  if (!tiendas) {
    try { tiendas = Object.fromEntries((await getJson('https://www.cheapshark.com/api/1.0/stores')).map(t => [t.storeID, t.storeName])); }
    catch { return 'una tienda'; }
  }
  return tiendas[id] || 'una tienda';
}

// El juego que más se parece a lo dicho: el de nombre igual, si no el que empieza igual, si no el primero
async function buscarJuego(titulo) {
  const lista = await getJson(`https://www.cheapshark.com/api/1.0/games?limit=8&title=${encodeURIComponent(titulo)}`);
  if (!lista.length) return null;
  const k = clave(titulo);
  return lista.find(g => clave(g.external) === k) || lista.find(g => clave(g.external).startsWith(k)) || lista[0];
}

// {titulo, precio (lo más barato ahora), normal, ahorro (%), tienda, minimo (histórico), url}
async function precioDe(gameID) {
  const j = await getJson(`https://www.cheapshark.com/api/1.0/games?id=${encodeURIComponent(gameID)}`);
  const deals = (j.deals || []).map(d => ({ ...d, p: Number(d.price) })).sort((a, b) => a.p - b.p);
  if (!deals.length) return null;
  const d = deals[0];
  return {
    titulo: j.info?.title || 'el juego', precio: d.p, normal: Number(d.retailPrice), ahorro: Math.round(Number(d.savings) || 0),
    tienda: await nombreTienda(d.storeID), minimo: j.cheapestPriceEver ? Number(j.cheapestPriceEver.price) : null,
    url: `https://www.cheapshark.com/redirect?dealID=${d.dealID}`
  };
}
const frasePrecio = p => `${p.titulo} está a ${usd(p.precio)} en ${p.tienda}` +
  (p.ahorro >= 5 ? `, con ${p.ahorro} % de descuento (normal ${usd(p.normal)})` : ', sin descuento') +
  (p.minimo != null ? `. Su precio más bajo ha sido ${usd(p.minimo)}` : '') + '.';

async function vigilarPrecio(email, titulo) {
  const g = await buscarJuego(titulo);
  if (!g) return { dice: `No encontré «${titulo}» en las tiendas que reviso (Steam, Epic, GOG, Humble y otras).` };
  const p = await precioDe(g.gameID);
  if (!p) return { dice: `Encontré ${g.external}, pero ahora no lo vende ninguna tienda que yo revise.` };
  const a = await ajustes(email);
  const alertas = (a.alertas_precio || []).filter(x => x.id !== g.gameID);
  alertas.push({ id: g.gameID, titulo: p.titulo, precio: p.precio });
  await guardar(email, { alertas_precio: alertas.slice(-30) });
  return { dice: `Listo, vigilo ${p.titulo}. ${frasePrecio(p)} Te aviso al celular cuando baje.` };
}

async function consultarPrecio(titulo) {
  const g = await buscarJuego(titulo);
  if (!g) return { dice: `No encontré «${titulo}» en las tiendas que reviso.` };
  const p = await precioDe(g.gameID);
  return { dice: p ? `${frasePrecio(p)} Si quieres, di «avísame cuando ${p.titulo} baje de precio».` : `${g.external} no está a la venta en las tiendas que reviso.` };
}

async function listaPrecios(email) {
  const alertas = (await ajustes(email)).alertas_precio || [];
  if (!alertas.length) return { dice: 'No estoy vigilando ningún precio. Di «avísame cuando (un juego) baje de precio».' };
  return { dice: `Vigilo ${alertas.length === 1 ? 'un juego' : `${alertas.length} juegos`}: ${alertas.map(x => `${x.titulo} (${usd(x.precio)})`).join('; ')}.` };
}

async function quitarPrecio(email, titulo) {
  const a = await ajustes(email);
  const alertas = a.alertas_precio || [];
  const k = clave(titulo);
  const quitar = alertas.find(x => clave(x.titulo) === k) || alertas.find(x => clave(x.titulo).includes(k) || k.includes(clave(x.titulo)));
  if (!quitar) return { dice: `No estaba vigilando «${titulo}».` };
  await guardar(email, { alertas_precio: alertas.filter(x => x !== quitar) });
  return { dice: `Listo, ya no vigilo ${quitar.titulo}.` };
}

/* ---------- Lo que dices («¿qué juegos gratis hay?», «avísame cuando X baje de precio»…) ---------- */
// Los clientes mandan aquí lo que pase este filtro; el resto va a la IA
const ORDEN_RX = /\b(juegos? gratis|regalan|regalando|en oferta|baje de precio|bajen de precio|tenga descuento|vigila(r|ndo|s)? (el )?precio|alertas? de precio|deja de vigilar|ya no vigiles|estas vigilando|que vigilas|ofertas de)\b/;
async function orden(email, texto) {
  const s = norm(texto).replace(/^(oye |hola )?vision /, '');
  let m;
  if (/\bjuegos? gratis\b|\bregala(n|ndo)\b/.test(s)) return decirGratis();
  if (/\b(estas vigilando|que vigilas|que juegos vigilas|mis alertas de precio|que alertas (de precio )?tengo)\b/.test(s)) return listaPrecios(email);
  if ((m = /\b(?:deja de vigilar|ya no vigiles|quita la alerta de|no me avises (?:mas )?(?:de|del precio de))\s+(?:el |la |a )?(?:precio de(?:l)? )?(.+)$/.exec(s))) return quitarPrecio(email, m[1]);
  if ((m = /\b(?:avisame|avisa|alertame|vigila|dime)\b.*?\b(?:cuando|si)\s+(?:el |la )?(.+?)\s+(?:baje de precio|baje|este en oferta|tenga descuento|salga en oferta)$/.exec(s)) ||
      (m = /\bvigila(?:r)? (?:el )?precio de(?:l)? (?:juego )?(.+)$/.exec(s)) ||
      (m = /\b(?:avisame|alertame) (?:de )?(?:las )?ofertas de(?:l)? (?:juego )?(.+)$/.exec(s))) return vigilarPrecio(email, m[1]);
  if ((m = /^(?:el |la )?(.+?) (?:esta|sigue) en oferta$/.exec(s)) || (m = /\b(?:hay )?ofertas de(?:l)? (?:juego )?(.+)$/.exec(s)) ||
      (m = /\bprecio de(?:l)? (?:juego )?(.+)$/.exec(s))) return consultarPrecio(m[1]);
  return { dice: 'Puedo decirte qué juegos gratis hay, vigilar el precio de un juego («avísame cuando X baje de precio») o decirte si está en oferta.' };
}

/* ---------- GitHub Actions y Render (opcionales) ---------- */
async function fallosGithub() {
  if (!env.GITHUB_TOKEN) return [];
  const h = { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' };
  const repos = await getJson('https://api.github.com/user/repos?sort=pushed&per_page=15&affiliation=owner', h);
  const recientes = repos.filter(r => Date.now() - new Date(r.pushed_at) < 30 * 864e5);
  const out = [];
  for (const r of recientes) {
    const runs = (await getJson(`https://api.github.com/repos/${r.full_name}/actions/runs?per_page=3`, h).catch(() => ({}))).workflow_runs || [];
    for (const run of runs) {
      if (run.conclusion === 'failure') out.push({ id: `gh:${run.id}`, titulo: `❌ Falló ${run.name} en ${r.name}`, texto: `GitHub Actions: «${run.display_title}». Toca para ver qué pasó.`, url: run.html_url });
    }
  }
  return out;
}

async function fallosRender() {
  if (!env.RENDER_API_KEY) return [];
  const h = { Authorization: `Bearer ${env.RENDER_API_KEY}`, Accept: 'application/json' };
  const servicios = (await getJson('https://api.render.com/v1/services?limit=20', h)).map(x => x.service).filter(Boolean);
  const out = [];
  for (const s of servicios) {
    const d = (await getJson(`https://api.render.com/v1/services/${s.id}/deploys?limit=1`, h).catch(() => []))[0]?.deploy;
    if (d && /failed|canceled/.test(d.status)) {
      out.push({ id: `render:${d.id}`, titulo: `❌ Falló el despliegue de ${s.name}`, texto: `Render: ${d.status.replace(/_/g, ' ')}${d.commit?.message ? ` («${d.commit.message.split('\n')[0].slice(0, 80)}»)` : ''}.`, url: s.dashboardUrl });
    }
  }
  return out;
}

/* ---------- La revisión periódica (cron) ---------- */
// enviar({titulo, texto, datos}) manda la notificación; devuelve lo que avisó, para el registro de GitHub Actions
async function revisar(email, enviar) {
  const a = await ajustes(email);
  const primera = !a.vigilancia; // la primera revisión solo anota lo que ya había (fallos viejos incluidos)
  const v = { gratis: null, fallas: [], ...(a.vigilancia || {}) };
  const avisos = [], errores = [];

  // 1. Juegos gratis nuevos (la primera vez solo se anotan los que ya había, para no llenarte de avisos)
  try {
    const lista = await gratisAhora();
    if (v.gratis) {
      const nuevos = lista.filter(g => !v.gratis.includes(g.id));
      if (nuevos.length === 1) avisos.push({ titulo: `🎁 Gratis: ${nuevos[0].titulo}`, texto: `En ${nuevos[0].tienda}${nuevos[0].hasta ? ` hasta el ${nuevos[0].hasta}` : ''}${nuevos[0].vale ? ` (vale ${nuevos[0].vale})` : ''}. Toca para ver los juegos gratis.`, datos: { accion: 'gratis' } });
      else if (nuevos.length > 1) avisos.push({ titulo: `🎁 ${nuevos.length} juegos gratis nuevos`, texto: nuevos.slice(0, 4).map(unoGratis).join('; '), datos: { accion: 'gratis' } });
    }
    v.gratis = [...new Set([...lista.map(g => g.id), ...(v.gratis || [])])].slice(0, 300);
  } catch (e) { errores.push(`gratis: ${e.message}`); }

  // 2. Precios: aviso si bajó desde la última vez; el precio de referencia siempre queda al día (si sube tras
  //    una oferta, la próxima rebaja también avisa)
  const alertas = a.alertas_precio || [];
  for (const x of alertas) {
    try {
      const p = await precioDe(x.id);
      if (!p) continue;
      if (p.precio < x.precio - 0.009) {
        avisos.push({ titulo: `💸 ${p.titulo} bajó a ${usd(p.precio)}`, texto: `En ${p.tienda}${p.ahorro >= 5 ? ` (-${p.ahorro} %)` : ''}; antes ${usd(x.precio)}.${p.minimo != null && p.precio <= p.minimo ? ' ¡Es su precio más bajo!' : ''}`, datos: { accion: 'url', url: p.url } });
      }
      x.precio = p.precio;
    } catch (e) { errores.push(`precio de ${x.titulo}: ${e.message}`); }
  }

  // 3. Fallos de GitHub Actions y Render (cada uno se avisa una sola vez)
  for (const fuente of [fallosGithub, fallosRender]) {
    try {
      for (const f of await fuente()) {
        if (v.fallas.includes(f.id)) continue;
        v.fallas.push(f.id);
        if (!primera) avisos.push({ titulo: f.titulo, texto: f.texto, datos: { accion: 'url', url: f.url } });
      }
    } catch (e) { errores.push(`${fuente.name}: ${e.message}`); }
  }
  v.fallas = v.fallas.slice(-200);

  // Más de 5 avisos: el resto va junto en uno solo (antes se descartaban y ya quedaban como vistos)
  if (avisos.length > 5) {
    const resto = avisos.splice(4);
    avisos.push({ titulo: `🔔 ${resto.length} avisos más`, texto: resto.map(x => x.titulo).join(' · ').slice(0, 480), datos: {} });
  }
  let enviados = 0;
  for (const aviso of avisos) enviados += await enviar(aviso);
  // Si ninguno llegó al celular, NO se marcan como vistos: se reintentan en la próxima revisión
  if (avisos.length && !enviados) {
    errores.push('ningún aviso llegó al celular: quedan para la próxima revisión');
    return { avisos: avisos.map(x => x.titulo), enviados, errores };
  }
  await guardar(email, { vigilancia: v, alertas_precio: alertas });
  return { avisos: avisos.map(x => x.titulo), enviados, errores };
}

module.exports = { ORDEN_RX, orden, revisar, decirGratis };
