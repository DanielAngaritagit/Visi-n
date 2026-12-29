// Gastos e ingresos por voz, guardados en la nube (funciona con el PC apagado):
// «gasté 18 mil en almuerzo», «pagué 45.000 de internet», «me pagaron 200 mil de la landing»,
// «¿cuánto llevo este mes?», «¿cuánto gasté hoy?», «¿en qué gasto más?», «¿cuánto gasté en comida?»,
// «mis gastos de hoy», «borra el último gasto». El presupuesto mensual sigue en Gastos.xlsx (Yo/Finanzas).
const db = require('./db');

const ZONA = 'America/Bogota';
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!;:"«»]/g, ' ').replace(/\s+/g, ' ').trim();
const pesos = n => `${Math.round(n).toLocaleString('es-CO')} pesos`;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// Categorías por palabras clave (lo primero que coincida). Lo demás va a «otros».
const CATEGORIAS = [
  ['comida', /\b(almuerzo|almorzar|desayuno|cena|comida|comer|restaurante|corrientazo|domicilio|rappi|didi food|hamburguesa|pizza|empanada|arepa|perro|salchipapa|pollo|helado|cafe|tinto|onces|merienda|snack|mecato|gaseosa|jugo|panaderia|pan)\b/],
  ['mercado', /\b(mercado|supermercado|d1|ara|exito|olimpica|jumbo|tienda|viveres)\b/],
  ['transporte', /\b(bus|buseta|metrolinea|taxi|uber|didi|indriver|pasaje|transporte|gasolina|tanqueo|moto|parqueadero|peaje|soat|mototaxi)\b/],
  ['videojuegos', /\b(juegos?|videojuegos?|steam|xbox|game pass|playstation|psn|nintendo|epic|robux|roblox|pase de batalla|battle pass|cod points|v ?bucks|skins?|minecraft|warzone)\b/],
  ['suscripciones', /\b(netflix|disney|hbo|max|prime|spotify|youtube premium|youtube|suscripcion|membresia|gimnasio|gym|claude|chatgpt|gemini|copilot|ia)\b/],
  ['servicios', /\b(internet|luz|agua|gas|energia|celular|plan|recarga|datos|arriendo|servicios)\b/],
  ['familia', /\b(mama|papa|familia|hermano|hermana|regalo)\b/],
  ['salud', /\b(drogueria|medicina|medicamento|pastillas|doctor|medico|cita|odontologo|eps)\b/],
  ['salidas', /\b(cine|cerveza|trago|fiesta|bar|discoteca|concierto|salida|paseo|boleta)\b/],
  ['ropa', /\b(ropa|camisa|camiseta|pantalon|zapatos|tenis|gorra|chaqueta|buzo)\b/],
  ['tecnologia', /\b(mouse|teclado|audifonos|cargador|cable|celular nuevo|memoria|disco|computador|pc|monitor|control|hosting|dominio)\b/],
  ['estudio', /\b(curso|universidad|matricula|libro|fotocopias|sena|certificado|udemy|platzi)\b/]
];
const categoriaDe = texto => (CATEGORIAS.find(([, rx]) => rx.test(norm(texto))) || ['otros'])[0];
// Cómo se dice cada categoría (con tildes)
const NOMBRE = { tecnologia: 'tecnología' };
const nom = c => NOMBRE[c] || c;

// «18 mil», «18.000», «18,500», «$18500», «1 millón», «1.5 millones», «mil quinientos», «20k» → número
const PALABRAS = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900 };
function leerMonto(texto) {
  const s = norm(texto).replace(/\$/g, ' ');
  // Número con separadores de miles («18.000», «1,250,000») o decimal corto («1.5 millones»)
  let m = /(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d{1,2})?)\s*(millones|millon|mil|k|lucas?|barras?)?(?:\s+(\d{1,3})(?!\d))?/.exec(s);
  if (m) {
    const crudo = m[1];
    let n = /[.,]\d{3}(\b|$)/.test(crudo) ? Number(crudo.replace(/[.,]/g, '')) : Number(crudo.replace(',', '.'));
    const mult = { millones: 1e6, millon: 1e6, mil: 1e3, k: 1e3, luca: 1e3, lucas: 1e3, barra: 1e3, barras: 1e3 }[m[2]] || 1;
    n *= mult;
    if (mult === 1e3 && m[3]) n += Number(m[3]); // «18 mil 500»
    return n > 0 ? { monto: n, resto: s.replace(m[0], ' ') } : null;
  }
  // En palabras: «mil quinientos», «dos mil», «quinientos»
  m = /\b((?:(?:un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cuarenta|cincuenta|cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos)\s+)*(?:mil|millon|millones)(?:\s+(?:cien|ciento|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos))?)\b/.exec(s);
  if (m) {
    const ps = m[1].split(/\s+/);
    let total = 0, actual = 0;
    for (const p of ps) {
      if (p === 'mil') { total += (actual || 1) * 1000; actual = 0; }
      else if (p === 'millon' || p === 'millones') { total += (actual || 1) * 1e6; actual = 0; }
      else actual += PALABRAS[p] || 0;
    }
    total += actual;
    return total > 0 ? { monto: total, resto: s.replace(m[0], ' ') } : null;
  }
  return null;
}

// Lo que se compró: «18 mil en almuerzo» → «almuerzo»
const descripcionDe = resto => resto.replace(/\b(pesos|de pesos|cop)\b/g, ' ')
  .replace(/^\s*(en|de|del|por|para|a|al|el|la|un|una|unos|unas)\s+/g, '').replace(/^\s*(en|de|del|por|para|a|al|el|la|un|una)\s+/g, '')
  .replace(/\b(hoy|ayer|esta manana|esta tarde|esta noche)\b/g, ' ').replace(/\s+/g, ' ').trim()
  .replace(/\s+(por|de|del|en|a|al|con|para)$/, '').trim();

/* ---------- Fechas en hora de Colombia ---------- */
const inicioDia = (dias = 0) => { const h = new Date().toLocaleDateString('sv', { timeZone: ZONA }); return new Date(Date.parse(`${h}T00:00:00-05:00`) - dias * 864e5); };
const inicioMes = () => { const h = new Date().toLocaleDateString('sv', { timeZone: ZONA }); return new Date(`${h.slice(0, 8)}01T00:00:00-05:00`); };
const inicioSemana = () => { const d = new Date(Date.now() - 5 * 3600000).getUTCDay(); return inicioDia((d + 6) % 7); }; // desde el lunes
function periodo(s) {
  if (/\bayer\b/.test(s)) return { desde: inicioDia(1), hasta: inicioDia(0), nombre: 'ayer' };
  if (/\bhoy\b/.test(s)) return { desde: inicioDia(0), nombre: 'hoy' };
  if (/\bsemana\b/.test(s)) return { desde: inicioSemana(), nombre: 'esta semana' };
  return { desde: inicioMes(), nombre: 'este mes' };
}

/* ---------- Lo que dices ---------- */
const MONTO = String.raw`(\d|\b(mil|millon|millones|quinientos|cien)\b)`;
const ORDEN_RX = new RegExp(String.raw`^(gaste|pague|compre|me gaste|me toco pagar|anota (un )?gasto( de)?|registra (un )?gasto( de)?|me pagaron|recibi|cobre|me consignaron|me transfirieron|gane)\b.*${MONTO}|` +
  String.raw`\b(cuanto (llevo|he gastado|gaste|gastado|me he gastado)|en que (gasto|he gastado|gaste|me gasto) mas|mis gastos|ultimo gasto|resumen de (mis )?gastos|mis ingresos|cuanto (me han pagado|me pagaron|he ganado|gane|he cobrado))\b`);

async function orden(email, texto) {
  const s = norm(texto).replace(/^(oye |hola )?vision /, '');

  // Borrar el último (solo cuando lo pides)
  if (/\b(borra|elimina|quita|anula|cancela)(lo)? (el )?ultimo (gasto|ingreso|movimiento)\b|\bme equivoque (en|con) el (ultimo )?(gasto|ingreso)\b/.test(s)) {
    const tipo = /\bingreso\b/.test(s) ? 'ingreso' : /\bgasto\b/.test(s) ? 'gasto' : null; // «movimiento»: el último de cualquiera
    const m = await db.borrarUltimoMovimiento(email, tipo);
    return { dice: m ? `Listo, borré ${m.tipo === 'ingreso' ? 'el ingreso' : 'el gasto'} de ${pesos(Number(m.monto))} (${m.descripcion}).` : 'No tienes nada anotado para borrar.' };
  }

  // Anotar
  const ingreso = /^(me pagaron|recibi|cobre|me consignaron|me transfirieron|gane)\b/.test(s);
  const verbo = /^(gaste|pague|compre|me gaste|me toco pagar|anota (un )?gasto( de)?|registra (un )?gasto( de)?|me pagaron|recibi|cobre|me consignaron|me transfirieron|gane)\b/.exec(s);
  if (verbo) {
    const m = leerMonto(s.slice(verbo[0].length));
    if (!m) return { dice: `¿De cuánto fue? Dime, por ejemplo: «gasté 18 mil en almuerzo».` };
    if (m.monto > 50e6) return { dice: `¿${pesos(m.monto)}? Me parece mucho; repítemelo para no anotar mal.` };
    const descripcion = descripcionDe(m.resto) || (ingreso ? 'ingreso' : 'gasto');
    const categoria = ingreso ? 'ingresos' : categoriaDe(descripcion);
    // «…la cena de ayer»: cuenta para ayer (al mediodía), no para hoy
    const deAyer = /\bayer\b/.test(s);
    const fecha = deAyer ? new Date(inicioDia(1).getTime() + 12 * 3600000) : new Date();
    await db.addMovimiento(email, { tipo: ingreso ? 'ingreso' : 'gasto', monto: m.monto, categoria, descripcion: descripcion.slice(0, 200), fecha });
    // El total del mes es un extra: si esa consulta falla, el gasto YA quedó anotado y así se dice
    const total = await db.movimientos(email, inicioMes())
      .then(mes => mes.filter(x => x.tipo === (ingreso ? 'ingreso' : 'gasto')).reduce((a, x) => a + Number(x.monto), 0))
      .catch(e => { console.error('Gastos: no pude sumar el mes:', e.message); return null; });
    const llevas = total == null ? '' : ` Este mes llevas ${pesos(total)} en ${ingreso ? 'ingresos' : 'gastos'}.`;
    return { dice: ingreso
      ? `Anotado: te pagaron ${pesos(m.monto)} (${descripcion}).${llevas}`
      : `Anotado${deAyer ? ' para ayer' : ''}: ${pesos(m.monto)} en ${descripcion} (${nom(categoria)}).${llevas}` };
  }

  // Consultas
  const p = periodo(s);
  const lista = await db.movimientos(email, p.desde, p.hasta);
  const gastos = lista.filter(x => x.tipo === 'gasto'), ingresos = lista.filter(x => x.tipo === 'ingreso');
  const suma = l => l.reduce((a, x) => a + Number(x.monto), 0);

  if (/\b(mis ingresos|cuanto (me han pagado|me pagaron|he ganado|gane|he cobrado))\b/.test(s)) {
    return { dice: ingresos.length ? `${p.nombre[0].toUpperCase() + p.nombre.slice(1)} te han pagado ${pesos(suma(ingresos))}: ${ingresos.slice(-5).map(x => `${pesos(Number(x.monto))} de ${x.descripcion}`).join('; ')}.` : `No tengo ingresos anotados ${p.nombre}.` };
  }
  if (!gastos.length) return { dice: `No tengo gastos anotados ${p.nombre}. Cuando gastes algo, dime «gasté 18 mil en almuerzo».` };

  const porCategoria = {};
  for (const g of gastos) porCategoria[g.categoria] = (porCategoria[g.categoria] || 0) + Number(g.monto);
  const ranking = Object.entries(porCategoria).sort((a, b) => b[1] - a[1]);
  const total = suma(gastos);

  // «¿Cuánto gasté en comida?»
  const cat = CATEGORIAS.find(([n, rx]) => new RegExp(`\\b(en|de) (la |el )?${n}\\b`).test(s) || (/\b(en|de) /.test(s) && rx.test(s.replace(/.*\b(en|de) /, ''))));
  if (cat && /\bcuanto\b/.test(s)) {
    const n = porCategoria[cat[0]] || 0;
    return { dice: n ? `${p.nombre[0].toUpperCase() + p.nombre.slice(1)} llevas ${pesos(n)} en ${nom(cat[0])}, el ${Math.round((n / total) * 100)} % de lo que has gastado.` : `No tengo gastos de ${nom(cat[0])} ${p.nombre}.` };
  }
  // «¿En qué gasto más?»
  if (/\ben que (gasto|he gastado|gaste|me gasto) mas\b/.test(s)) {
    return { dice: `${p.nombre[0].toUpperCase() + p.nombre.slice(1)} en lo que más gastas es ${nom(ranking[0][0])} (${pesos(ranking[0][1])}, el ${Math.round((ranking[0][1] / total) * 100)} %)` +
      (ranking.length > 1 ? `; luego ${ranking.slice(1, 4).map(([n, v]) => `${nom(n)} (${pesos(v)})`).join(', ')}.` : '.') };
  }
  // «Mis gastos de hoy»: la lista
  if (/\b(mis gastos|ultimo gasto)\b/.test(s) && p.nombre !== 'este mes') {
    return { dice: `${p.nombre[0].toUpperCase() + p.nombre.slice(1)} gastaste ${pesos(total)}: ${gastos.slice(-8).map(x => `${pesos(Number(x.monto))} en ${x.descripcion}`).join('; ')}.` };
  }
  // «¿Cuánto llevo?»: total y las categorías principales
  return { dice: `${p.nombre[0].toUpperCase() + p.nombre.slice(1)} llevas ${pesos(total)} en ${plural(gastos.length, 'gasto', 'gastos')}. ` +
    `Lo principal: ${ranking.slice(0, 3).map(([n, v]) => `${nom(n)} ${pesos(v)}`).join(', ')}.` +
    (ingresos.length ? ` Y te han pagado ${pesos(suma(ingresos))}.` : '') };
}

// Para el resumen del día: lo de ayer y el mes (solo si hay algo anotado)
async function paraResumen(email) {
  const mes = (await db.movimientos(email, inicioMes())).filter(x => x.tipo === 'gasto');
  if (!mes.length) throw new Error('sin dato');
  const ayer = (await db.movimientos(email, inicioDia(1), inicioDia(0))).filter(x => x.tipo === 'gasto');
  const suma = l => l.reduce((a, x) => a + Number(x.monto), 0);
  return (ayer.length ? `Ayer gastaste ${pesos(suma(ayer))}; ` : '') + `este mes llevas ${pesos(suma(mes))} en gastos.`;
}

module.exports = { ORDEN_RX, orden, paraResumen, leerMonto, categoriaDe };
