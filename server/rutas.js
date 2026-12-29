// Cómo llegar: «¿cómo llego a la UCC?», «¿cuánto me demoro a Cabecera caminando?», «¿qué tan lejos queda
// Girón?», «llévame al Parque del Agua». Distancia y tiempo desde donde estés (en carro, a pie o en bici) y,
// si pides que te lleve, abre la ruta en Google Maps (un enlace, sin API ni clave).
// Todo con OpenStreetMap, gratis y sin clave: Nominatim busca el lugar y el servidor de rutas de FOSSGIS
// (routing.openstreetmap.de) la calcula. Sus reglas: poco tráfico y un User-Agent que diga quién consulta.
const { ubicacion, CIUDAD } = require('./resumen');

const UA = { 'User-Agent': 'VISION-asistente-personal/1.0 (uso personal)' };
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,;:"«»]/g, ' ').replace(/\s+/g, ' ').trim();

// El destino va al final: «… a / al / hasta / para / hacia <lugar>»; el modo puede ir antes o después
const INICIO = '(como (llego|llegar|me voy|hago para llegar)|cuanto (me )?(demoro|tardo|me tardo|se demora|hay)|que tan (lejos|cerca) (esta|queda)|a que distancia (esta|queda)|llevame|abre la ruta|muestrame (como llegar|la ruta)|navega)';
const RUTAS_RX = new RegExp(`^(${INICIO}\\b.*\\b(a|al|a la|hasta|hacia)\\s+\\S|(que tan (lejos|cerca)|a que distancia) (esta|queda) \\S)`);
const MODOS = {
  pie: { perfil: 'foot', maps: 'walking', dice: 'a pie' },
  bici: { perfil: 'bike', maps: 'bicycling', dice: 'en bici' },
  carro: { perfil: 'car', maps: 'driving', dice: 'en carro' }
};

function entender(texto) {
  const s = norm(texto);
  const modo = /\b(a pie|caminando|caminar|andando)\b/.test(s) ? 'pie' : /\b(bici|bicicleta|cicla)\b/.test(s) ? 'bici' : 'carro';
  const abrir = /^(llevame|abre la ruta|muestrame|navega)\b/.test(s);
  // Lo que queda sin el comienzo, el modo («en bici»), «desde aquí» y la preposición («a / al / hasta…»)
  const destino = s.replace(new RegExp(`^${INICIO}\\s*`), '')
    .replace(/\b(en )?(carro|moto|taxi|uber|bus|a pie|caminando|caminar|andando|en bici|en bicicleta|bici|bicicleta|cicla)\b/g, ' ')
    .replace(/\b(desde aqui|de aqui|vision|por favor)\b/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(a la|al|a|hasta|hacia)\s+/, '').replace(/^(el|la|los|las)\s+/, '');
  return { modo, abrir, destino };
}

// Siglas que el mapa no conoce por sí solas
const ALIAS = { ucc: 'universidad cooperativa de colombia', uis: 'universidad industrial de santander', unab: 'universidad autonoma de bucaramanga', uts: 'unidades tecnologicas de santander', upb: 'universidad pontificia bolivariana', sena: 'sena' };
const distancia = (a, b) => { // en km, en línea recta
  const r = x => (x * Math.PI) / 180, dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  return 12742 * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2));
};
const ESPERA_NOMINATIM = () => new Promise(r => setTimeout(r, 1100)); // sus reglas: máximo 1 consulta por segundo

// Busca cerca de ti (~9 km, tu ciudad), luego más amplio (~50 km) y se queda con el resultado más cercano.
// En toda Colombia solo acepta ciudades y pueblos, o lugares a menos de 150 km: «estadio Alfonso López» no
// debe llevarte a otro con el mismo barrio al otro lado del país
const buscados = new Map();
async function buscar(lugar, origen) {
  const q = ALIAS[lugar] || lugar;
  const clave = `${q}|${origen.lat.toFixed(1)},${origen.lon.toFixed(1)}`;
  if (buscados.has(clave)) return buscados.get(clave);
  const pedir = async (radio, limite) => {
    const caja = radio ? `&viewbox=${origen.lon - radio},${origen.lat + radio},${origen.lon + radio},${origen.lat - radio}&bounded=1` : '';
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limite}&accept-language=es&countrycodes=co&q=${encodeURIComponent(q)}${caja}`,
      { headers: UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`OpenStreetMap respondió ${r.status}`);
    return (await r.json()).map(p => ({ lat: Number(p.lat), lon: Number(p.lon), tipo: p.addresstype, nombre: p.name || p.display_name.split(',')[0], zona: p.display_name.split(',').slice(1, 3).join(',').trim() }));
  };
  const masCerca = l => l.sort((a, b) => distancia(origen, a) - distancia(origen, b))[0] || null;
  let p = masCerca(await pedir(0.08, 5));
  if (!p) { await ESPERA_NOMINATIM(); p = masCerca(await pedir(0.45, 5)); }
  if (!p) {
    await ESPERA_NOMINATIM();
    p = (await pedir(0, 3)).find(x => /^(city|town|village|municipality|state|county|hamlet)$/.test(x.tipo) || distancia(origen, x) < 150) || null;
  }
  if (p) buscados.set(clave, p);
  return p;
}

async function ruta(desde, hasta, modo) {
  const url = `https://routing.openstreetmap.de/routed-${MODOS[modo].perfil}/route/v1/driving/${desde.lon},${desde.lat};${hasta.lon},${hasta.lat}?overview=false`;
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (j.code !== 'Ok' || !j.routes?.[0]) throw new Error(j.message || `el servidor de rutas respondió ${r.status}`);
  return { metros: j.routes[0].distance, segundos: j.routes[0].duration };
}

const km = m => (m < 1000 ? `${Math.round(m / 10) * 10} metros` : `${(m / 1000).toLocaleString('es-CO', { maximumFractionDigits: m < 10000 ? 1 : 0 })} km`);
const tiempo = s => {
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} minuto${min === 1 ? '' : 's'}`;
  const h = Math.floor(min / 60), r = min % 60;
  return `${h} hora${h === 1 ? '' : 's'}${r ? ` y ${r} minutos` : ''}`;
};

// «entre 4 y 7 minutos» (sin tráfico → con tráfico de ciudad)
const rango = s => {
  const a = Math.max(1, Math.round(s / 60)), b = Math.max(a + 1, Math.round((s * 1.7) / 60));
  return b < 60 ? `${a} y ${b} minutos` : `${tiempo(s)} y ${tiempo(s * 1.7)}`;
};

// Devuelve {dice, url?, abrir?} o null si la frase no es de rutas
async function orden(email, texto, { lat, lon } = {}) {
  if (!RUTAS_RX.test(norm(texto))) return null;
  const { modo, abrir, destino } = entender(texto);
  if (destino.length < 2) return { dice: 'Dime a dónde: «¿cómo llego a la UCC?» o «¿cuánto me demoro a Cabecera caminando?».' };
  const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const origen = await ubicacion(email, num(lat), num(lon));
  const sinUbicacion = origen === CIUDAD;
  const lugar = await buscar(destino, origen);
  if (!lugar) return { dice: `No encontré «${destino}» en el mapa. Prueba con el nombre completo o el barrio, por ejemplo «${destino} Bucaramanga».` };
  const r = await ruta(origen, lugar, modo).catch(e => { console.error('Rutas:', e.message); return null; });
  const url = `https://www.google.com/maps/dir/?api=1&destination=${lugar.lat},${lugar.lon}&travelmode=${MODOS[modo].maps}` +
    (sinUbicacion ? '' : `&origin=${origen.lat},${origen.lon}`);
  const donde = `${lugar.nombre}${lugar.zona ? ` (${lugar.zona})` : ''}`;
  const desde = sinUbicacion ? ' desde el centro de Bucaramanga (no tengo tu ubicación: dale permiso a Visión)' : '';
  if (!r) return { dice: `Encontré ${donde}, pero no pude calcular la ruta ahora.${abrir ? ' Te la abro en Google Maps.' : ' Di «llévame a …» y te la abro en Google Maps.'}`, url, abrir };
  return {
    // En carro el mapa calcula sin tráfico: en ciudad se da un rango (hasta ~70 % más)
    dice: `A ${donde} hay ${km(r.metros)}${desde}: ` +
      (modo === 'carro' && r.segundos < 3 * 3600 ? `entre ${rango(r.segundos)} en carro, según el tráfico.` : `unos ${tiempo(r.segundos)} ${MODOS[modo].dice}.`) +
      (abrir ? ' Te abro la ruta en Google Maps.' : ''),
    url, abrir
  };
}

module.exports = { RUTAS_RX, orden, entender };
