// Gmail y Drive, solo lectura, desde la nube (funciona con el PC apagado):
// «¿tengo correos nuevos?», «¿me llegó algo de la UCC?», «¿qué dice el último correo de Diana?»,
// «busca el CV en mi Drive», «abre mi CV de Drive», «¿qué documentos edité ayer?».
// También arma la parte de correos del resumen del día. Nunca envía, borra ni marca nada.
const google = require('./google');

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const ZONA = 'America/Bogota';
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¿?¡!.,;:"«»]/g, ' ').replace(/\s+/g, ' ').trim();
const sinArticulo = s => String(s).replace(/^(el|la|los|las|un|una) /, '').trim();
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// Remitente legible: «Diana Toscano <diana@…>» → «Diana Toscano»
const quien = de => String(de || '').replace(/<[^>]+>/, '').replace(/"/g, '').trim() || String(de || '').replace(/[<>]/g, '');
const cuando = ms => {
  const d = new Date(Number(ms));
  const hoy = new Date().toLocaleDateString('sv', { timeZone: ZONA });
  const dia = d.toLocaleDateString('sv', { timeZone: ZONA });
  const hora = d.toLocaleTimeString('es-CO', { timeZone: ZONA, hour: 'numeric', minute: '2-digit', hour12: true });
  return dia === hoy ? `hoy a las ${hora}` : d.toLocaleDateString('es-CO', { timeZone: ZONA, weekday: 'long', day: 'numeric', month: 'long' });
};

async function buscarCorreos(email, q, max = 5) {
  const lista = await google.leer(email, `${GMAIL}/messages?maxResults=${max}&q=${encodeURIComponent(q)}`);
  const ids = (lista.messages || []).map(m => m.id);
  const total = lista.resultSizeEstimate || ids.length;
  const correos = await Promise.all(ids.map(id => google.leer(email,
    `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`)));
  return {
    total,
    correos: correos.map(m => {
      const h = n => m.payload?.headers?.find(x => x.name.toLowerCase() === n)?.value || '';
      return { id: m.id, de: quien(h('from')), asunto: h('subject') || '(sin asunto)', fecha: m.internalDate, resumen: m.snippet || '' };
    })
  };
}

// El texto de un correo (la parte de texto plano; si no hay, el HTML sin etiquetas)
async function textoDe(email, id) {
  const m = await google.leer(email, `${GMAIL}/messages/${id}?format=full`);
  const partes = [];
  (function recorrer(p) { if (!p) return; partes.push(p); (p.parts || []).forEach(recorrer); })(m.payload);
  const dec = p => Buffer.from(String(p.body?.data || ''), 'base64url').toString('utf8');
  const plano = partes.find(p => p.mimeType === 'text/plain' && p.body?.data);
  const html = partes.find(p => p.mimeType === 'text/html' && p.body?.data);
  const t = plano ? dec(plano) : html ? dec(html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ') : m.snippet || '';
  // Sin las citas de correos anteriores («El lunes… escribió:», líneas con «>»)
  return t.split(/\n(?:El .{5,80} escribió:|On .{5,80} wrote:)/)[0].split('\n').filter(l => !l.trim().startsWith('>')).join(' ').replace(/\s+/g, ' ').trim();
}

const unoCorto = c => `${c.de}: «${c.asunto}» (${cuando(c.fecha)})`;

/* ---------- Resumen del día ---------- */
async function paraResumen(email) {
  const { total, correos } = await buscarCorreos(email, 'is:unread in:inbox category:primary newer_than:2d', 3);
  if (!correos.length) return 'No tienes correos importantes sin leer.';
  return `Tienes ${plural(total, 'correo sin leer', 'correos sin leer')} en principal; ${total === 1 ? 'es de' : 'el más reciente es de'} ${correos[0].de}: «${correos[0].asunto}».`;
}

/* ---------- Drive ---------- */
async function buscarArchivos(email, { nombre, desde } = {}, max = 5) {
  const filtros = ['trashed = false', "mimeType != 'application/vnd.google-apps.folder'"];
  if (nombre) filtros.push(`name contains '${nombre.replace(/\\/g, '').replace(/'/g, "\\'")}'`); // (solo nombres: el permiso no deja ver el contenido)
  if (desde) filtros.push(`modifiedTime > '${desde}'`, "'me' in owners");
  const j = await google.leer(email, `${DRIVE}?pageSize=${max}&orderBy=modifiedTime desc&fields=files(name,webViewLink,modifiedTime)&q=${encodeURIComponent(filtros.join(' and '))}`);
  return j.files || [];
}
const archivoCorto = f => `${f.name} (${cuando(Date.parse(f.modifiedTime))})`;

/* ---------- Lo que dices ---------- */
const ORDEN_RX = /\b(correos?|emails?|e mails?|gmail|bandeja de entrada|me (llego|ha llegado|escribio|escribieron|mandaron|enviaron)|(en|de|del) (mi )?drive|que (documentos?|archivos?) (edite|modifique|toque))\b/;

async function orden(email, texto) {
  const s = norm(texto).replace(/^(oye |hola )?vision /, '');
  let m;

  // Drive
  if ((m = /\b(?:documentos?|archivos?) (?:que )?(?:edite|modifique|toque)\s*(hoy|ayer|esta semana|ultimamente)?/.exec(s))) {
    const dias = m[1] === 'esta semana' ? 7 : m[1] === 'ayer' ? 2 : m[1] === 'hoy' ? 1 : 7;
    const desde = new Date(Date.now() - dias * 864e5).toISOString();
    const f = await buscarArchivos(email, { desde });
    return { dice: f.length ? `Lo último que editaste en Drive: ${f.map(archivoCorto).join('; ')}.` : 'No editaste archivos de Drive en esos días.' };
  }
  if (/\b(en|de|del) (mi )?drive\b/.test(s)) {
    const abrir = /^(abre|abreme|muestrame|ensename)\b/.test(s);
    const nombre = s.replace(/\b(en|de|del) (mi )?drive\b/, ' ')
      .replace(/^(busca(me)?|buscar|encuentra(me)?|abre(me)?|muestrame|ensename|donde esta|tienes)\s+/, '')
      .replace(/^(el|la|los|las|mi|mis) (archivo|documento|hoja|presentacion|pdf)?\s*(de |del |llamad[oa] )?/, '').replace(/^(el|la|mi) /, '').trim();
    if (!nombre) return { dice: '¿Qué archivo busco en tu Drive? Por ejemplo: «busca el CV en mi Drive».' };
    const f = await buscarArchivos(email, { nombre });
    if (!f.length) return { dice: `No encontré «${nombre}» en tu Drive.` };
    if (abrir) return { dice: `Abriendo ${f[0].name}.`, url: f[0].webViewLink };
    return { dice: `En tu Drive encontré ${plural(f.length, 'archivo', 'archivos')}: ${f.map(archivoCorto).join('; ')}. Di «abre ${nombre} de mi Drive» para abrir el primero.` };
  }

  // Gmail: «¿qué dice el último correo de X?»
  if ((m = /\b(?:que dice|leeme|lee|de que trata|resume(?:me)?) (?:el )?(?:ultimo )?(?:correo|email|mensaje|mail) de(?:l| la)? (.+)$/.exec(s))) {
    const de = sinArticulo(m[1]);
    const { correos } = await buscarCorreos(email, `from:(${de})`, 1);
    if (!correos.length) return { dice: `No encontré correos de ${de}.` };
    const c = correos[0];
    const t = await textoDe(email, c.id).catch(() => c.resumen);
    return { dice: `El último correo de ${c.de} (${cuando(c.fecha)}) dice «${c.asunto}»: ${t.length > 700 ? t.slice(0, 700) + '…' : t}` };
  }
  // «¿me llegó algo de X?», «correos de X»
  if ((m = /\b(?:me (?:llego|ha llegado|escribio|escribieron|mandaron|enviaron)(?: algo| un correo| correo| algun correo)?|correos?|emails?|mails?) (?:de|del|de la) (.+?)(?: hoy| esta semana)?$/.exec(s)) &&
      !/^(hoy|esta semana|ayer)$/.test(m[1])) {
    const de = sinArticulo(m[1]);
    const { total, correos } = await buscarCorreos(email, `from:(${de}) newer_than:30d`, 3);
    if (!correos.length) return { dice: `No te ha llegado nada de ${de} en el último mes.` };
    return { dice: `Sí: ${plural(total, 'correo', 'correos')} de ${de} este mes. ${correos.map(unoCorto).join('; ')}.` };
  }
  // «¿tengo correos nuevos?», «revisa mi correo»
  const { total, correos } = await buscarCorreos(email, 'is:unread in:inbox category:primary', 5);
  if (!correos.length) return { dice: 'No tienes correos sin leer en principal. Bandeja limpia.' };
  return { dice: `Tienes ${plural(total, 'correo sin leer', 'correos sin leer')} en principal: ${correos.map(unoCorto).join('; ')}${total > correos.length ? '; y más' : ''}.` };
}

module.exports = { ORDEN_RX, orden, paraResumen };
