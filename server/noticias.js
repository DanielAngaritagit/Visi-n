// Noticias solo de lo que te gusta: trap argentino, rock, cine de ciencia ficción (Marvel, DC) y videojuegos.
// Fuente: búsquedas de Google Noticias por RSS (gratis, sin clave), de los últimos días y en español.
// «¿Qué noticias hay?», «noticias de videojuegos», «novedades de Duki»… y unos titulares en el resumen del día.
const UA = { 'User-Agent': 'VISION-asistente-personal/1.0 (uso personal)' };
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,;:"«»]/g, ' ').replace(/\s+/g, ' ').trim();

const TEMAS = [
  { id: 'trap', nombre: 'Trap argentino', rx: /\b(trap|duki|khea|kea|neo ?pistea|ysy ?a|cro|c r o|rap|urbano)\b/,
    q: '(Duki OR Khea OR "Neo Pistea" OR "YSY A" OR "C.R.O" trap OR "trap argentino")' },
  { id: 'rock', nombre: 'Rock', rx: /\b(rock|bandas?|metal)\b/, q: '(rock (banda OR disco OR gira OR álbum))' },
  { id: 'cine', nombre: 'Cine', rx: /\b(peliculas?|cine|marvel|dc|ciencia ficcion|superheroes?|series?)\b/,
    q: '(Marvel OR "DC Studios" OR "Universo DC" OR película "ciencia ficción")' },
  { id: 'juegos', nombre: 'Videojuegos', rx: /\b(videojuegos?|juegos?|gaming|gamer|warzone|minecraft|among us|call of duty|playstation|xbox|nintendo|steam)\b/,
    q: '(Warzone OR Minecraft OR "Among Us" OR videojuego lanzamiento OR "Call of Duty")' }
];

const cache = new Map(); // consulta → {at, items}
async function buscar(q, dias = 5) {
  const k = `${q}|${dias}`;
  const c = cache.get(k);
  if (c && Date.now() - c.at < 30 * 60000) return c.items;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:${dias}d`)}&hl=es-419&gl=CO&ceid=CO:es-419`;
  const xml = await (await fetch(url, { headers: UA, signal: AbortSignal.timeout(12000) })).text();
  const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const vistos = new Set();
  const items = [];
  for (const [, it] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const titulo = dec(it.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
    const fuente = dec(it.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '');
    const limpio = titulo.replace(new RegExp(`\\s+-\\s+${fuente.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '').trim();
    const firma = norm(limpio).slice(0, 40); // la misma noticia en varios medios
    if (!limpio || vistos.has(firma)) continue;
    vistos.add(firma);
    items.push({ titulo: limpio, fuente, url: dec(it.match(/<link>([\s\S]*?)<\/link>/)?.[1] || ''), fecha: new Date(it.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || 0) });
  }
  items.sort((a, b) => b.fecha - a.fecha);
  cache.set(k, { at: Date.now(), items });
  return items;
}

const frase = (n, items) => `${n}: ${items.map(i => `${i.titulo}${i.fuente ? ` (${i.fuente})` : ''}`).join('; ')}.`;

// Lo que dices → {dice}. Sin tema: 2 titulares de cada uno de tus temas
const ORDEN_RX = /\b(noticias|novedades|titulares|que hay de nuevo (de|en|sobre))\b/;
async function orden(texto) {
  const s = norm(texto);
  const elegidos = TEMAS.filter(t => t.rx.test(s));
  // «Noticias de Duki», «novedades de Spider-Man»: lo que vino después de «de/sobre» si no es uno de los temas
  const sobre = s.match(/\b(?:noticias|novedades|titulares|nuevo)\s+(?:de|del|sobre|en)\s+(?:la |el |los |las )?(.+)$/)?.[1];
  const general = !sobre || /^(hoy|lo mio|mis temas|mis gustos|lo que me gusta|musica|todo)$/.test(sobre);
  if (/\bmusica\b/.test(s)) elegidos.push(...TEMAS.filter(t => ['trap', 'rock'].includes(t.id) && !elegidos.includes(t)));

  // Un artista, juego o película concreto («Duki», «Warzone», «Spider-Man»), no una categoría
  const categoria = /^(el |la )?(trap( argentino)?|rock|metal|rap|musica|peliculas?|cine|series?|ciencia ficcion|superheroes|videojuegos?|juegos?|gaming)$/;
  if (sobre && !general && !categoria.test(sobre)) {
    const items = (await buscar(`"${sobre}"`, 7)).slice(0, 4);
    return { dice: items.length ? frase(`Lo último de ${sobre}`, items) : `No encontré noticias de «${sobre}» en la última semana.` };
  }
  const temas = elegidos.length ? elegidos : TEMAS;
  const porTema = await Promise.all(temas.map(t => buscar(t.q).then(i => [t, i.slice(0, temas.length === 1 ? 5 : 2)], () => [t, []])));
  const partes = porTema.filter(([, i]) => i.length).map(([t, i]) => frase(t.nombre, i));
  return { dice: partes.length ? partes.join(' ') : 'No encontré noticias nuevas de tus temas en estos días.' };
}

// Para el resumen del día: un titular de 3 de tus temas (rota cada día para no repetir siempre los mismos)
async function titulares() {
  const dia = Math.floor(Date.now() / 864e5);
  const temas = [0, 1, 2].map(i => TEMAS[(dia + i) % TEMAS.length]);
  const items = (await Promise.all(temas.map(t => buscar(t.q, 2).then(i => i[0] && `${t.nombre}: ${i[0].titulo}`, () => null)))).filter(Boolean);
  if (!items.length) throw new Error('sin dato');
  return `Titulares de lo tuyo. ${items.join('. ')}.`;
}

module.exports = { ORDEN_RX, orden, titulares };
