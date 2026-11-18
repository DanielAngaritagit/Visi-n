// Servicios que la nube resuelve sola, sin el PC: Gemini (con la clave del servidor) y búsqueda en YouTube.
const env = require('./env');

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

// Gemini con GEMINI_API_KEY: la clave nunca llega al navegador. Se reenvían solo los campos que usa Visión.
async function gemini(model, body) {
  if (!env.GEMINI_API_KEY) return { status: 503, data: { error: { message: 'El servidor no tiene GEMINI_API_KEY configurada.' } } };
  if (!/^gemini-[\w.-]{1,60}$/.test(String(model))) return { status: 400, data: { error: { message: 'Modelo no válido.' } } };
  const clean = {};
  for (const k of ['contents', 'systemInstruction', 'tools', 'generationConfig']) if (body?.[k] !== undefined) clean[k] = body[k];
  // Con una foto Gemini puede tardar más: 75 s. Cualquier falla vuelve con el mismo formato de error de Google
  // ({error: {message}}), para que la app y la web digan qué pasó en vez de «Error del servidor»
  try {
    const r = await fetch(`${GEMINI}/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify(clean),
      signal: AbortSignal.timeout(75000)
    });
    const texto = await r.text();
    try { return { status: r.status, data: JSON.parse(texto) }; }
    catch { return { status: 502, data: { error: { message: `Gemini respondió algo inesperado (${r.status}).` } } }; }
  } catch (e) {
    console.error('Gemini:', e.message);
    const tarde = /timeout|abort/i.test(e.name + e.message);
    return { status: tarde ? 504 : 502, data: { error: { message: tarde ? 'Gemini tardó demasiado en responder. Vuelve a intentarlo.' : `No pude hablar con Gemini: ${e.message}` } } };
  }
}

async function geminiModels() {
  if (!env.GEMINI_API_KEY) return { status: 503, data: { error: { message: 'El servidor no tiene GEMINI_API_KEY configurada.' } } };
  const r = await fetch(`${GEMINI}/models?pageSize=200`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY }, signal: AbortSignal.timeout(10000) });
  return { status: r.status, data: await r.json() };
}

// Primer video de YouTube para una búsqueda (sin clave de API), para reproducirlo en el dispositivo que usas
async function youtubeFirst(q) {
  const r = await fetch('https://www.youtube.com/results?hl=es&search_query=' + encodeURIComponent(q), {
    headers: { 'Accept-Language': 'es-ES,es;q=0.9', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' },
    signal: AbortSignal.timeout(10000)
  });
  const m = (await r.text()).match(/"videoRenderer":\{"videoId":"([\w-]{11})"[\s\S]*?"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/);
  if (!m) return null;
  return { id: m[1], title: JSON.parse(`"${m[2]}"`) };
}

module.exports = { gemini, geminiModels, youtubeFirst };
