// Comandos que Visión resuelve sin IA (la misma lógica que la versión web, adaptada al escritorio):
// juegos y programas (abrir, también como administrador, y cerrar), ventiladores, multimedia, música, sitios y la hora.
// Tolera errores de dictado («repruce», «red dead redención 2», «hola visión, …»).
import 'dart:io';
import 'dart:math';

import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import 'celular.dart';
import 'motor.dart';
import 'nube.dart';

String norm(String t) {
  const de = 'áàäâãéèëêíìïîóòöôõúùüûñÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑ';
  const a = 'aaaaaeeeeiiiiooooouuuunAAAAAEEEEIIIIOOOOOUUUUN';
  final b = StringBuffer();
  for (final c in t.split('')) {
    final i = de.indexOf(c);
    b.write(i >= 0 ? a[i] : c);
  }
  return b.toString().toLowerCase();
}

String stripWake(String s) {
  // [vbf]i[sc]i… cubre cómo Whisper a veces escribe «Visión»: «bision», «fision», «vicion», «visiña», «visi»…
  final rx = RegExp(r'^(hola|oye|hey|ey|ok|okay|bueno|a ver|por favor|porfa|[vbf]i[sc]i(?:on|na|o|n)?|jarvis)\b\s*');
  String prev;
  do {
    prev = s;
    s = s.replaceFirst(rx, '');
  } while (s != prev);
  return s.replaceFirst(RegExp(r'\s+(por favor|porfa|porfavor)$'), '');
}

List<String> _words(String s) =>
    norm(s).replaceAll(RegExp(r"['’®™]"), '').replaceAll(RegExp(r'[^a-z0-9ñ]+'), ' ').trim().split(' ').where((w) => w.isNotEmpty).toList();

int _lev(String a, String b) {
  final d = List.generate(a.length + 1, (i) => List.filled(b.length + 1, 0));
  for (var i = 0; i <= a.length; i++) d[i][0] = i;
  for (var j = 0; j <= b.length; j++) d[0][j] = j;
  for (var i = 1; i <= a.length; i++) {
    for (var j = 1; j <= b.length; j++) {
      d[i][j] = [d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1)].reduce(min);
    }
  }
  return d[a.length][b.length];
}

// Palabras de 1–2 letras («t», «4», «v») solo si son iguales: si no, «abre el T» abría pgAdmin 4
bool _similar(String a, String b) =>
    a == b ||
    (min(a.length, b.length) > 2 &&
        ((a.length >= 4 && b.length >= 4 && a.substring(0, 4) == b.substring(0, 4)) ||
            _lev(a, b) <= (max(a.length, b.length) >= 6 ? 2 : 1)));

/// Juego o programa del PC que mejor coincide con lo dicho (con nombres cortos y alias). Con `aliasesPc: false`
/// sirve para las apps del celular (allí «minecraft» es la app Minecraft, no «Minecraft for Windows»).
Map<String, dynamic>? buscarJuego(List<Map<String, dynamic>> juegos, String q, {bool aliasesPc = true}) {
  q = q.replaceFirst(RegExp(r'^(el |la )?juego (de |del )?'), '');
  if (aliasesPc) q = q
      .replaceFirst(RegExp(r'^.*\b(java|pris|prisma|prism)\b.*$'), 'prism launcher')
      .replaceFirst(RegExp(r'^.*\b(bedrock|minecraft (for |para )?windows)\b.*$'), 'minecraft for windows')
      .replaceFirst(RegExp(r'^minecraft$'), 'minecraft for windows')
      .replaceFirst(RegExp(r'^(vs ?code|visual( studio)?( code)?|code)$'), 'visual studio code')
      .replaceFirst(RegExp(r'^(pg ?admin( 4)?|pe ?ge ?admin)$'), 'pgadmin 4')
      .replaceFirst(RegExp(r'^(administrador de )?(hyper|hiper) ?-? ?v$'), 'administrador de hyper v')
      .replaceFirst(RegExp(r'^(cmd|consola|simbolo del sistema|command prompt)$'), 'simbolo del sistema')
      .replaceFirst(RegExp(r'^(power ?shell|terminal)$'), 'windows powershell')
      .replaceFirst(RegExp(r'^(obs|o b s)$'), 'obs studio')
      .replaceFirst(RegExp(r'^(chrome|google chrome|navegador)$'), 'google chrome')
      .replaceFirst(RegExp(r'^(cisco )?(packet|paquet|paquete) ?tracer$|^cisco$'), 'cisco packet tracer')
      // Warzone suele llegar como «warsaw», «warzon», «guarzon», «war zone»…
      .replaceFirst(RegExp(r'\b(cod|(?:gu|w)ar ?[sz][oa]\w*|black ops|bo[67]|modern warfare|mw[23])\b.*$'), 'call of duty')
      .replaceFirst(RegExp(r'\b(rdr2?|red dead 2)\b'), 'red dead redemption 2')
      // «GTA 5», «GTA V», «GTA cinco», «g t a»: Grand Theft Auto V (Whisper a veces escribe «T5»)
      .replaceFirst(RegExp(r'^(?:(?:g ?t ?a|ge ?te ?a|grand theft auto)\s*(?:5|v|cinco)?|t\s*(?:5|v))$'), 'grand theft auto v')
      .replaceFirst(RegExp(r'\b(dragon ?bol+|dragonball|dbz)\b'), 'dragon ball');
  final qw = _words(q);
  if (qw.isEmpty) return null;
  Map<String, dynamic>? mejor;
  var puntaje = 0.0;
  for (final g in juegos) {
    final gw = _words(g['name'] as String);
    final qHit = qw.where((x) => gw.any((w) => _similar(x, w))).length / qw.length;
    final gHit = gw.where((w) => qw.any((x) => _similar(x, w))).length / gw.length;
    final p = qHit * 0.6 + gHit * 0.4;
    if (qHit >= 0.5 && p > puntaje) {
      mejor = g;
      puntaje = p;
    }
  }
  return puntaje >= 0.6 ? mejor : null;
}

const _sitios = {
  'google': 'https://www.google.com', 'facebook': 'https://www.facebook.com', 'instagram': 'https://www.instagram.com',
  'tiktok': 'https://www.tiktok.com', 'tik tok': 'https://www.tiktok.com', 'youtube': 'https://www.youtube.com',
  'youtube music': 'https://music.youtube.com', 'gmail': 'https://mail.google.com', 'correo': 'https://mail.google.com',
  'calendario': 'https://calendar.google.com', 'drive': 'https://drive.google.com', 'whatsapp': 'https://web.whatsapp.com',
  'maps': 'https://maps.google.com', 'mapas': 'https://maps.google.com', 'spotify': 'https://open.spotify.com',
  'netflix': 'https://www.netflix.com/browse', 'hbo': 'https://play.hbomax.com', 'hbo max': 'https://play.hbomax.com',
  'max': 'https://play.hbomax.com', 'disney': 'https://www.disneyplus.com', 'disney plus': 'https://www.disneyplus.com',
  'disney+': 'https://www.disneyplus.com', 'prime video': 'https://www.primevideo.com', 'twitch': 'https://www.twitch.tv',
  'chatgpt': 'https://chatgpt.com', 'chat gpt': 'https://chatgpt.com', 'claude': 'https://claude.ai', 'github': 'https://github.com',
};

String _enc(String q) => Uri.encodeComponent(q);
final _busquedaStreaming = <String, String Function(String)>{
  'netflix': (q) => 'https://www.netflix.com/search?q=${_enc(q)}',
  'hbo': (q) => 'https://play.hbomax.com/search?q=${_enc(q)}',
  'disney': (q) => 'https://www.disneyplus.com/search?q=${_enc(q)}',
  'prime': (q) => 'https://www.primevideo.com/search?phrase=${_enc(q)}',
};
String? _claveStreaming(String app) => switch (app) {
      'netflix' => 'netflix',
      'hbo' || 'hbo max' || 'max' => 'hbo',
      'disney' || 'disney+' || 'disney plus' => 'disney',
      'prime' || 'prime video' || 'amazon prime' || 'amazon prime video' => 'prime',
      _ => null,
    };

Future<void> _abrir(String url) => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);

class Comandos {
  static List<Map<String, dynamic>> juegos = [];
  static List<Map<String, dynamic>> rutinas = []; // «modo juego»… (rutinas.json del PC)
  static DateTime _juegosCargados = DateTime(2000);
  /// La pantalla de inicio abre la biblioteca de juegos con esto («modo juego», «mis juegos»…)
  static void Function()? abrirBiblioteca;
  static final _biblioteca = RegExp(r'^(?:activa |entra en |pon )?(?:el )?modo (juegos?|gamer|gaming|jugar)$|'
      r'^(hora de jugar|vamos a jugar|a jugar|mis juegos|(abre )?(la |mi )?biblioteca( de juegos)?)$');

  static Future<void> cargarJuegos() async {
    _juegosCargados = DateTime.now();
    try {
      juegos = await Motor.juegos();
      rutinas = await Motor.rutinas();
    } catch (_) {}
  }

  /// Respuesta del comando, o null si no es un comando (entonces responde la IA)
  static Future<String?> resolver(String texto, {bool reintento = false}) async {
    final crudo = norm(texto).replaceAll(RegExp(r'[¿?¡!.,:;]'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
    var s = stripWake(crudo)
        // Whisper a veces oye «con» en vez de «pon»: «con música de Feid»
        .replaceFirst(RegExp(r'^con (?=(la |el |un |una )?(musica|cancion|video|tema)\b)'), 'pon ')
        // …y escribe YouTube como «jotu», «yutu», «you tube», «yutube»…
        .replaceAll(RegExp(r'\b(jo|yu|llu|you) ?tu(b|be|bi)?\b'), 'youtube');
    // …y «a ver» en vez de «abre»: «a ver YouTube». Decir solo un sitio («YouTube») también lo abre
    if (_sitios.containsKey(s) ||
        (RegExp(r'\ba ver ').hasMatch(crudo) &&
            (buscarJuego(juegos, s) != null || (Platform.isAndroid && buscarJuego(Celular.apps, s, aliasesPc: false) != null)))) {
      s = 'abre $s';
    }
    final enPc = RegExp(r'\s+en (el |mi )?(pc|computador|computadora|portatil|laptop)$');

    // Confirmación pendiente («¿Vacío la papelera?»): «sí» la hace, «no» la cancela; cualquier otra cosa la olvida
    final pendiente = _confirmacion;
    _confirmacion = null;
    if (pendiente != null && DateTime.now().difference(pendiente.$2).inSeconds < 60) {
      if (RegExp(r'^(si|claro|confirmo|confirmado|hazlo|dale|adelante|ok|de acuerdo|si hazlo|si por favor)$').hasMatch(s)) {
        return _sistema({...pendiente.$1, 'confirmado': true});
      }
      if (RegExp(r'^(no|cancela|cancelalo|mejor no|no gracias|deja asi|olvidalo)$').hasMatch(s)) return 'Listo, no hice nada.';
    }

    // «Conecta Google»: el permiso de Calendar, Tasks, YouTube, Contactos, Gmail y Drive (vive en la nube y sirve
    // para todos tus dispositivos). Se abre el navegador del celular; al terminar, vuelves a Visión.
    if (RegExp(r'^(conecta(te|me)?|conectar(me|te)?|vincula(te|me)?|vincular|enlaza|autoriza) (a |con |mi |la )*(cuenta de )?'
            r'(google|gmail|google drive|drive|google calendar|calendar|calendario|google tasks|tareas de google)$')
        .hasMatch(s)) {
      final url = await Nube.enlaceGoogle();
      await _abrir(url);
      return 'Abrí Google en el navegador: elige tu cuenta y marca todas las casillas. Cuando diga «Google conectado», vuelve aquí.';
    }

    // «Revisión semanal»: tareas hechas y pendientes, agenda de 7 días, gastos y pendientes del cerebro
    if (RegExp(r'^(revision semanal|mi revision semanal|revision de (la|mi) semana|como me fue (esta|en la) semana|resumen de (la|mi) semana|resumen semanal|como va mi semana|que tengo (para )?esta semana)( vision)?$').hasMatch(s)) {
      return Nube.semana();
    }
    // «Buenos días, Visión»: clima, eventos de hoy, tareas, dólar y el pendiente más urgente
    if (RegExp(r'^(buenos dias|buen dia|resumen del dia|mi resumen del dia|como esta mi dia|que tengo (para )?hoy|que hay para hoy)( vision)?$').hasMatch(s)) {
      return Nube.resumen();
    }

    // Juegos gratis y precios («avísame cuando X baje de precio»): antes que los recordatorios, que también usan «avísame»
    // Gastos e ingresos: «gasté 18 mil en almuerzo», «me pagaron 200 mil», «¿cuánto llevo este mes?»
    if (_gastos.hasMatch(s)) return '${(await Nube.gastos(texto))['dice'] ?? 'La nube no confirmó nada: di «mis gastos de hoy» antes de repetirlo.'}';
    // Cómo llegar: «¿cómo llego a la UCC?», «llévame al Parque del Agua» (abre Google Maps)
    if (_rutas.hasMatch(s)) {
      final r = await Nube.rutas(texto);
      final url = '${r['url'] ?? ''}';
      if (r['abrir'] == true && url.startsWith('https://www.google.com/maps/')) await _abrir(url);
      return '${r['dice'] ?? 'No pude calcular la ruta.'}';
    }
    // «¿Cómo va SICA?», «¿cómo van mis proyectos?»: GitHub, la demo y los pendientes del cerebro
    if (_proyectos.hasMatch(s)) return '${(await Nube.proyectos(texto))['dice'] ?? 'No pude revisar el proyecto.'}';
    // Noticias: solo de tus temas (trap argentino, rock, cine de ciencia ficción, videojuegos)
    if (_noticias.hasMatch(s)) return '${(await Nube.noticias(texto))['dice'] ?? 'No encontré noticias.'}';
    if (_juegosNube.hasMatch(s)) return '${(await Nube.juegos(texto))['dice'] ?? 'Listo.'}';
    // Gmail y Drive (solo lectura): «¿tengo correos nuevos?», «abre mi CV de Drive»
    if (_correo.hasMatch(s) && !_recordatorio.hasMatch(s)) { // «recuérdame responder el correo de…» es un recordatorio
      final r = await Nube.correo(texto);
      final url = '${r['url'] ?? ''}';
      if (url.startsWith('https://')) await _abrir(url);
      return '${r['dice'] ?? r['error'] ?? 'Listo.'}';
    }

    // Recordatorios (Google Calendar), tareas (Google Tasks), alarmas y temporizadores (Reloj del celular)
    if (_recordatorio.hasMatch(s) && !_pregunta.hasMatch(s)) {
      final r = await Nube.recordatorio(texto);
      if (r['alarma'] is Map && !await Celular.alarma(r['alarma'])) return 'No pude crear la alarma: tu celular no tiene una app de reloj compatible.';
      if (r['temporizador'] is Map && !await Celular.temporizador(r['temporizador'])) return 'No pude crear el temporizador en el reloj del celular.';
      return '${r['dice'] ?? 'La nube no confirmó el recordatorio.'}';
    }

    // «Pon música para jugar», «reproduce la playlist videojuegos»: tu playlist de juegos en Brave, en el PC
    if (RegExp(r'^(pon|ponme|reproduce|abre|activa|dale)?( la| mi)? ?(musica|playlist|lista|canciones)( de| para)? '
            r'(videojuegos?|videojugos|jugar|juegos|gaming|gamer)$|^musica para jugar$')
        .hasMatch(s)) {
      return '${(await Motor.post('/musica-jugar'))['dice'] ?? 'Listo.'}';
    }

    // YouTube Music con tu cuenta y tus contactos de Google
    final mus = _ordenMusica(s);
    if (mus != null) return _musica(mus);
    final con = _ordenContacto(s);
    if (con != null) return _contacto(con.$1, con.$2);

    // Control del PC: apagar, reiniciar, suspender, bloquear, brillo, captura, papelera y temporales
    final orden = _ordenSistema(s);
    if (orden != null) return _sistema(orden);

    // Temperaturas del PC: «¿qué tan caliente está el PC?», «temperatura»…
    if (RegExp(r'\b(temperatura|que tan caliente|cuanto calor|esta caliente|se esta calentando)\b').hasMatch(s) &&
        !RegExp(r'\b(clima|ciudad|afuera|exterior|hoy en)\b').hasMatch(s)) {
      final e = await Motor.estado();
      final t = e?['temps'] as Map?;
      if (t == null) return e == null ? 'Tu PC no está conectado.' : 'Todavía no tengo la temperatura; pregúntame en unos segundos.';
      final max = [t['cpu'] ?? 0, t['gpu'] ?? 0].map((x) => (x as num).toInt()).reduce((a, b) => a > b ? a : b);
      final estado = max >= 85 ? 'Está muy caliente' : max >= 75 ? 'Está caliente, pero en rango' : 'Está fresco';
      return '$estado: la CPU está a ${t['cpu'] ?? '—'} °C y la tarjeta gráfica a ${t['gpu'] ?? '—'} °C. '
          'Ventiladores ${e?['fans']?['on'] == true ? 'al máximo' : 'en normal'}.';
    }

    // Rutinas: una frase hace varias cosas en el PC («modo juego»)
    final rutina = rutinas.where((r) => (r['frases'] as List).any((f) => norm('$f') == s)).firstOrNull;
    if (rutina != null) {
      final r = await Motor.post('/rutina', {'nombre': rutina['nombre']});
      final fallos = (r['fallos'] as List?) ?? [];
      return '${r['dice']}${fallos.isEmpty ? '' : ' (No pude con todo: ${fallos.join('; ')})'}';
    }

    // Biblioteca de juegos del PC (si una rutina usa la misma frase, gana la rutina)
    if (_biblioteca.hasMatch(s) && abrirBiblioteca != null) {
      abrirBiblioteca!();
      return 'Tu biblioteca. ¿A qué jugamos?';
    }

    // Celular: «abre X» abre la app del celular si la tiene (WhatsApp, Instagram, Among Us…); si no, sigue
    // abajo y se busca en tu PC. «abre X en el PC» va directo al PC.
    if (Platform.isAndroid) {
      final a = RegExp(r'^(?:abre|abrir|abreme|inicia|iniciar|lanza|juega|jugar|vamos a jugar|quiero jugar|ve a|entra a|entra en)\s+(?:a |al |el |la |mi )?(.+)$').firstMatch(s);
      if (a != null && !enPc.hasMatch(a[1]!)) {
        if (Celular.apps.isEmpty) await Celular.cargarApps();
        final app = buscarJuego(Celular.apps, a[1]!, aliasesPc: false);
        if (app != null && await Celular.abrir(app['id'] as String)) return 'Abriendo ${app['name']}.';
      }
    }
    final enTuPc = Platform.isAndroid ? ' en tu PC' : '';

    // Multimedia (lo que esté sonando en el PC)
    const media = {
      r'^(pausa|pausala|pausa la (musica|cancion|video)|para la musica|deten la musica|continua|reanuda|dale play|play|quita la pausa)$': 'playpause',
      r'^(siguiente|siguiente cancion|la siguiente|salta|saltala|otra cancion)$': 'next',
      r'^(anterior|cancion anterior|la anterior|regresa la cancion)$': 'prev',
      r'^(sube|subele) (el |al )?volumen$': 'volup',
      r'^(baja|bajale) (el |al )?volumen$': 'voldown',
      r'^(silencia|silencio total|mute|quita el sonido)$': 'mute',
    };
    for (final e in media.entries) {
      if (RegExp(e.key).hasMatch(s)) {
        await Motor.post('/media', {'key': e.value});
        return Platform.isAndroid ? 'Listo, en tu PC.' : '';
      }
    }

    // Ventiladores (Cooler Boost)
    final ventiladores = RegExp(r'\b(ventiladores?|cooler boost)\b').hasMatch(s);
    String? modoVent;
    if (s == 'ventiladores') {
      modoVent = 'toggle';
    } else if (ventiladores && RegExp(r'\b(apaga|apagalos|desactiva|quita|baja|bajale|normal|deten|para)\b').hasMatch(s)) {
      modoVent = 'off';
    } else if (ventiladores || RegExp(r'^modo (turbo|extremo)$').hasMatch(s)) {
      modoVent = 'on';
    }
    if (modoVent != null) {
      final r = await Motor.post('/fans', {'mode': modoVent});
      return r['on'] == true ? 'Ventiladores al máximo. Cooler Boost activado.' : 'Ventiladores en modo normal.';
    }

    // Cerrar juegos y programas del PC. Tras un juego los ventiladores siguen al máximo unos minutos (enfriar)
    final cierre = RegExp(r'^(?:cierra|cerrar|cierrame|termina|mata|sal de|salte de)\s+(?:el |la |a |al |mi )?(.+)$').firstMatch(s);
    if (cierre != null && !RegExp(r'^(la )?sesion$').hasMatch(cierre[1]!)) {
      final nombre = cierre[1]!.replaceFirst(enPc, '');
      final g = buscarJuego(juegos, nombre);
      if (g == null && !reintento && DateTime.now().difference(_juegosCargados).inSeconds > 30) {
        await cargarJuegos();
        return resolver(texto, reintento: true);
      }
      if (g != null) {
        final r = await Motor.post('/close', {'id': g['id']});
        final n = r['name'];
        if (r['cerrados'] == 0 && r['quedan'] == 0) return '$n no está abierto$enTuPc.';
        if ((r['quedan'] ?? 0) > 0) {
          return (r['denegados'] ?? 0) > 0
              ? 'No pude cerrar $n: está corriendo como administrador.'
              : '$n sigue abierto: parece que te pregunta algo, como guardar cambios.';
        }
        final enfriar = r['enfriar'] != null
            ? ' Los ventiladores siguen al máximo ${r['enfriar']} minutos para que se enfríe y luego vuelven a normal.'
            : '';
        return 'Cerré $n$enTuPc.$enfriar';
      }
      if (Platform.isAndroid && buscarJuego(Celular.apps, nombre, aliasesPc: false) != null) {
        return 'Android no deja que una app cierre otras: ciérrala desde las apps recientes.';
      }
    }

    // Juegos y programas del PC (también «como administrador»)
    var m = RegExp(r'^(?:abre|abrir|abreme|inicia|iniciar|lanza|juega|jugar|vamos a jugar|quiero jugar)\s+(?:a |al |el |la )?(.+)$').firstMatch(s);
    if (m != null && !_sitios.containsKey(m[1]) && !RegExp(r'^(obsidian|vault|memoria|mi memoria|cerebro|mi cerebro|segundo cerebro|mi segundo cerebro)$').hasMatch(m[1]!)) {
      final adminRx = RegExp(r'\s+(como|en modo|con permisos de|modo) (de )?admin(istrador)?\b');
      final admin = adminRx.hasMatch(m[1]!);
      final nombre = m[1]!.replaceFirst(adminRx, '').replaceFirst(enPc, '');
      final streaming = _streaming(nombre);
      if (streaming != null) return streaming;
      var g = buscarJuego(juegos, nombre);
      if (g == null && !reintento && DateTime.now().difference(_juegosCargados).inSeconds > 30) {
        await cargarJuegos();
        return resolver(texto, reintento: true);
      }
      if (g != null) {
        final r = await Motor.post('/launch', {'id': g['id'], if (admin) 'admin': true});
        if (admin) return 'Abriendo ${r['name']}$enTuPc como administrador. Acepta el aviso de Windows.';
        return g['tipo'] == 'programa'
            ? 'Abriendo ${r['name']}$enTuPc.'
            : 'Iniciando ${r['name']}$enTuPc. Que te diviertas.'
                '${r['historia'] == true ? ' Es de historia: no puse música. Si la quieres, di «pon música para jugar».' : ''}';
      }
    }

    // Música y videos (YouTube Music por defecto), o películas y series en su plataforma
    m = RegExp(r'^(?:quiero escuchar|quiero ver)\s+(.+)$').firstMatch(s);
    String? pedido = m?[1];
    if (pedido == null) {
      final partes = s.split(' ');
      const verbos = ['pon', 'ponme', 'reproduce', 'reproducir', 'reproduceme', 'toca', 'tocame', 'canta', 'cantame'];
      // Parecido solo con «reproduce» («repruce»…): con «canta» o «toca» atrapaba «cuéntame un chiste»
      if (partes.length > 1 && (verbos.contains(partes.first) || (partes.first.length >= 5 && verbos.any((v) => v.startsWith('reprodu') && _similar(partes.first, v))))) {
        pedido = partes.skip(1).join(' ');
      }
    }
    if (pedido == null && RegExp(r'\s+en youtube( music)?$').hasMatch(s) && !RegExp(r'^(busca|buscar|encuentra|abre|abrir)\b').hasMatch(s)) pedido = s;
    if (pedido != null && !RegExp(r'^(el )?modo ').hasMatch(pedido)) {
      final streaming = _streaming(pedido);
      if (streaming != null) return streaming;
      // En el celular suena en el celular, salvo «… en el PC»
      final alPc = !Platform.isAndroid || enPc.hasMatch(pedido);
      var q = pedido.replaceFirst(enPc, '');
      var musica = !RegExp(r'\bvideos?\b').hasMatch(q) && !s.startsWith('quiero ver');
      if (RegExp(r'\s+en youtube music$').hasMatch(q)) {
        q = q.replaceFirst(RegExp(r'\s+en youtube music$'), '');
        musica = true;
      } else if (RegExp(r'\s+en youtube$').hasMatch(q)) {
        q = q.replaceFirst(RegExp(r'\s+en youtube$'), '');
        musica = false;
      }
      q = q.replaceFirst(RegExp(r'^(un |el |los |la |las )?(videos?|cancion(es)?|musica|tema) (de |del |sobre )?'), '').trim();
      if (!alPc) {
        final v = await Nube.youtube(q);
        await _abrir(musica ? 'https://music.youtube.com/watch?v=${v['id']}' : 'https://www.youtube.com/watch?v=${v['id']}');
        return 'Reproduciendo ${v['title']} en ${musica ? 'YouTube Music' : 'YouTube'}.';
      }
      final v = await Motor.post('/play', {'q': q, 'music': musica});
      return 'Reproduciendo ${v['title']} en ${musica ? 'YouTube Music' : 'YouTube'}$enTuPc.';
    }

    // Sitios
    m = RegExp(r'^(?:abre|abrir|abreme|ve a|entra a|entra en|muestrame|lanza)\s+(?:el |la |mi )?(.+)$').firstMatch(s);
    if (m != null && RegExp(r'^(obsidian|vault|memoria|mi memoria|cerebro|mi cerebro|segundo cerebro|mi segundo cerebro)$').hasMatch(m[1]!)) {
      // En el celular se abre Obsidian sin ruta (la de la bóveda es la del PC)
      final ruta = Platform.isAndroid ? null : (await Motor.estado())?['vault']?['path'];
      await _abrir(ruta != null ? 'obsidian://open?path=${_enc(ruta)}' : 'obsidian://');
      return 'Abriendo tu cerebro en Obsidian.';
    }
    if (m != null && _sitios.containsKey(m[1])) {
      await _abrir(_sitios[m[1]]!);
      return 'Abriendo ${m[1]}.';
    }
    m = RegExp(r'^(?:busca|buscar|encuentra)\s+(.+?)\s+en\s+(google|youtube|tiktok)$').firstMatch(s);
    if (m != null) {
      final q = _enc(m[1]!);
      await _abrir(switch (m[2]) {
        'youtube' => 'https://www.youtube.com/results?search_query=$q',
        'tiktok' => 'https://www.tiktok.com/search?q=$q',
        _ => 'https://www.google.com/search?q=$q',
      });
      return 'Buscando «${m[1]}» en ${m[2]}.';
    }

    // Hora, fecha y control
    // («a. m.» ya termina en punto: no se agrega otro)
    if (RegExp(r'^(que hora es|dime la hora|la hora)$').hasMatch(s)) return 'Son las ${DateFormat('h:mm a', 'es').format(DateTime.now())}';
    if (RegExp(r'^(que dia es( hoy)?|que fecha es( hoy)?|la fecha)$').hasMatch(s)) {
      return 'Hoy es ${DateFormat("EEEE d 'de' MMMM 'de' y", 'es').format(DateTime.now())}.';
    }
    if (RegExp(r'^(reinicia|reiniciar|reinicie) (el )?(motor|puente|sistema)$').hasMatch(s)) {
      await Motor.post('/restart');
      return 'Reiniciando el motor. Vuelvo en unos segundos.';
    }
    return null;
  }

  // YouTube Music con tu cuenta (igual que la web). «esta canción» = la que suena en tu PC
  static final _esta = RegExp(r'^(esta|esto|esta rola|este tema|la actual|(esta |la )?cancion( actual| que (esta )?sonando| que suena( ahora)?)?|(la|lo) que (esta )?sonando( ahora)?|(la|lo) que suena( ahora)?)$');
  static Map<String, dynamic>? _ordenMusica(String s) {
    String cancion(String c) => _esta.hasMatch(c) ? 'esta' : c;
    if (RegExp(r'^(me gusta esta cancion|dale like|dale me gusta|me encanta esta cancion)$').hasMatch(s)) return {'accion': 'megusta', 'cancion': 'esta'};
    var m = RegExp(r'^(?:dale |ponle |pon )?(?:me gusta|like)(?: a)? (.+)$').firstMatch(s);
    if (m != null) return {'accion': 'megusta', 'cancion': cancion(m[1]!)};
    m = RegExp(r'^(?:agrega|agregala|anade|anadela|mete|metela|guarda|guardala|pon)(?: la cancion)? (.+?) (?:a|en) (?:mi |la )?(?:playlist|lista)(?: de)? (.+)$').firstMatch(s);
    if (m != null) return {'accion': 'agregar', 'cancion': cancion(m[1]!), 'playlist': m[2]};
    m = RegExp(r'^(?:crea|crear|haz|hazme)(?: una| la)? (?:playlist|lista)(?: nueva)?(?: llamada| que se llame| de nombre)? (.+)$').firstMatch(s);
    if (m != null) return {'accion': 'crear', 'nombre': m[1]![0].toUpperCase() + m[1]!.substring(1)};
    if (RegExp(r'^(?:pon|reproduce|ponme)(?: mis)? (?:me gusta|canciones que me gustan|favoritas|canciones favoritas)$').hasMatch(s)) return {'accion': 'megustas'};
    m = RegExp(r'^(?:pon|reproduce|abre|ponme)(?: mi| la)? (?:playlist|lista) (.+)$').firstMatch(s);
    if (m != null) return {'accion': 'abrir', 'playlist': m[1]};
    if (RegExp(r'^(?:que|cuales) (?:playlists|listas) tengo$').hasMatch(s)) return {'accion': 'listar'};
    return null;
  }

  static Future<String> _musica(Map<String, dynamic> d) async {
    if (d['cancion'] == 'esta') {
      final s = await Motor.sonando();
      if (s == null) return 'No hay nada sonando en tu PC. Dime el nombre de la canción.';
      // Título y el primer artista: con todos («DUKI, Salastkbron y Lucho SSJ») YouTube a veces no encuentra nada
      d['cancion'] = '${s['titulo']} ${'${s['artista'] ?? ''}'.split(RegExp(r',|\s(?:y|&|feat\.?|ft\.?)\s', caseSensitive: false)).first}'.trim();
      // Con la pestaña de YouTube Music a la vista, el PC sabe el id exacto de lo que suena: sin buscar
      if (s['id'] is String) {
        d..['videoId'] = s['id']..['exacto'] = true
          ..['titulo'] = '${s['artista'] ?? ''}'.isEmpty ? s['titulo'] : '${s['titulo']} de ${s['artista']}';
      }
    }
    // Con el PC conectado, la canción la busca el PC (desde la nube YouTube suele bloquear la búsqueda)
    if (d['cancion'] != null && d['exacto'] != true) {
      try {
        final v = await Motor.post('/buscar', {'q': d['cancion']});
        if (v['id'] is String) d..['videoId'] = v['id']..['titulo'] = v['title'];
      } catch (_) {}
    }
    final r = await Nube.musica(d);
    if (r['url'] is String) {
      final url = r['url'] as String;
      // En el PC suena en Brave (sin anuncios), igual que en la web; en el celular, en la app de YouTube Music
      var enBrave = false;
      if (!Platform.isAndroid) {
        try {
          await Motor.post('/musica-abrir', {'url': url});
          enBrave = true;
        } catch (_) {} // motor apagado: se abre en el navegador predeterminado
      }
      if (!enBrave) await _abrir(url);
    }
    return '${r['dice']}';
  }

  // Contactos (solo lectura): número, llamar (abre el marcador con el número listo) o WhatsApp
  static (String, String)? _ordenContacto(String s) {
    var m = RegExp(r'^(?:cual es |dame |dime |pasame )?(?:el )?(?:numero|telefono|celular|correo|email)(?: de telefono)? de (.+)$').firstMatch(s);
    if (m != null) return (m[1]!, 'info');
    m = RegExp(r'^(?:llama|llamale|llamar|marca|marcale)(?: a)? (.+)$').firstMatch(s);
    if (m != null) return (m[1]!, 'llamar');
    m = RegExp(r'^(?:escribele|escribe|mandale un mensaje|manda un mensaje|enviale un mensaje)(?: a)? (.+?) (?:por|en|al) whatsapp$').firstMatch(s) ??
        RegExp(r'^(?:abre )?(?:el )?(?:chat|whatsapp) de (.+)$').firstMatch(s);
    if (m != null) return (m[1]!, 'whatsapp');
    return null;
  }

  static Future<String> _contacto(String nombre, String que) async {
    final r = await Nube.contacto(nombre);
    final c = r['contacto'] as Map?;
    if (c == null) return '${r['dice']}';
    final tel = c['telefono'] as String?;
    if (tel == null && que != 'info') return '${c['nombre']} no tiene número de teléfono en tus contactos.';
    if (que == 'llamar') {
      if (!Platform.isAndroid) return 'El número de ${c['nombre']} es $tel. Para llamarle, pídemelo desde el celular.';
      await launchUrl(Uri.parse('tel:$tel'));
      return 'Llamando a ${c['nombre']}.';
    }
    if (que == 'whatsapp') {
      await _abrir('https://wa.me/${tel!.replaceAll(RegExp(r'\D'), '')}');
      return 'Abriendo el chat de ${c['nombre']} en WhatsApp.';
    }
    return [if (tel != null) 'El número de ${c['nombre']} es $tel.', if (c['correo'] != null) 'Su correo es ${c['correo']}.'].join(' ');
  }

  // Órdenes del sistema → {accion, …} para el motor (POST /sistema). Lo que borra o hace perder trabajo lo
  // confirma el motor: responde {confirmar} y Visión pregunta antes de hacerlo (igual que la web).
  static (Map<String, dynamic>, DateTime)? _confirmacion;
  // «Recuérdame…», «agrega a mis tareas…», «pon una alarma…», «temporizador de…» (igual que la web)
  static final _correo = RegExp(r'\b(correos?|emails?|e mails?|gmail|bandeja de entrada|me (llego|ha llegado|escribio|escribieron|mandaron|enviaron)|'
      r'(en|de|del) (mi )?drive|que (documentos?|archivos?) (edite|modifique|toque))\b');
  static final _gastos = RegExp(r'^(gaste|pague|compre|me gaste|me toco pagar|anota (un )?gasto( de)?|registra (un )?gasto( de)?|me pagaron|recibi|cobre|'
      r'me consignaron|me transfirieron|gane)\b.*(\d|\b(mil|millon|millones|quinientos|cien)\b)|\b(cuanto (llevo|he gastado|gaste|gastado|me he gastado)|'
      r'en que (gasto|he gastado|gaste|me gasto) mas|mis gastos|ultimo gasto|resumen de (mis )?gastos|mis ingresos|cuanto (me han pagado|me pagaron|he ganado|gane|he cobrado))\b');
  static final _rutas = RegExp(r'^((como (llego|llegar|me voy|hago para llegar)|cuanto (me )?(demoro|tardo|me tardo|se demora|hay)|que tan (lejos|cerca) (esta|queda)|a que distancia (esta|queda)|llevame|abre la ruta|muestrame (como llegar|la ruta)|navega)\b.*\b(a|al|a la|hasta|hacia)\s+\S|(que tan (lejos|cerca)|a que distancia) (esta|queda) \S)');
  static final _proyectos = RegExp(r'^(como (va|van)|como vamos con|en que va|estado (del proyecto|de)) (el proyecto |mi proyecto |mis proyectos|los proyectos)?(?!(el |la |mi )?(dolar|clima|tiempo|dia|semana|mes|partido|trafico|cosa|todo)\b)');
  static final _noticias =RegExp(r'\b(noticias|novedades|titulares|que hay de nuevo (de|en|sobre))\b');
  static final _juegosNube =RegExp(r'\b(juegos? gratis|regalan|regalando|en oferta|baje de precio|bajen de precio|tenga descuento|'
      r'vigila(r|ndo|s)? (el )?precio|alertas? de precio|deja de vigilar|ya no vigiles|estas vigilando|que vigilas|ofertas de)\b');
  static final _recordatorio =RegExp(r'\b(recordatorios?|recuerdame|recordame|acuerdame|recordarme|agendame|alarma|despiertame|despertador|temporizador|cuenta regresiva|mis tareas|nueva tarea|una tarea|a tareas|no me dejes olvidar|que no se me olvide)\b|^agenda\b|^avisame (en|a las|manana|el|cuando)\b|\b(anota|apunta|pon|agrega|anade) (en|a) (mi |el )?(calendario|agenda)\b');
  // Las preguntas («¿qué recordatorios tengo?») y lo de borrar van a Claude, que lee tu calendario
  static final _pregunta = RegExp(r'^(que|cuales|cuantos|cuantas|tengo|hay|muestrame|lista|dime|ver|revisa|lee|borra|elimina|quita|cancela)\b');
  static const _pc = r'(?:el |mi |la )?(?:pc|computador|computadora|equipo|portatil|laptop)';
  static Map<String, dynamic>? _ordenSistema(String s) {
    var m = RegExp('^(?:apaga|apagar|apagame) $_pc(?: en (\\d+|un|una|media) (minutos?|horas?))?\$').firstMatch(s);
    if (m != null) {
      final n = m[1] == null ? 0.0 : (const {'un': 1.0, 'una': 1.0, 'media': 0.5}[m[1]] ?? double.parse(m[1]!));
      return {'accion': 'apagar', 'minutos': ((m[2] ?? '').startsWith('hora') ? n * 60 : n).round()};
    }
    if (RegExp(r'^(cancela|cancelar|anula) (el )?apagado$').hasMatch(s)) return {'accion': 'cancelar'};
    if (RegExp('^(reinicia|reiniciar) $_pc\$').hasMatch(s)) return {'accion': 'reiniciar'};
    if (RegExp('^(suspende|suspender|pon a dormir|duerme) $_pc\$').hasMatch(s)) return {'accion': 'suspender'};
    if (RegExp('^(bloquea|bloquear) ($_pc|(la )?pantalla)\$').hasMatch(s)) return {'accion': 'bloquear'};
    if (RegExp(r'^(sube|subele|aumenta) (el )?brillo$').hasMatch(s)) return {'accion': 'brillo', 'cambio': 20};
    if (RegExp(r'^(baja|bajale|disminuye) (el )?brillo$').hasMatch(s)) return {'accion': 'brillo', 'cambio': -20};
    m = RegExp(r'^(?:pon )?(?:el )?brillo (?:al|a|en) (\d+)(?: por ciento)?$').firstMatch(s);
    if (m != null) return {'accion': 'brillo', 'nivel': int.parse(m[1]!)};
    if (RegExp(r'^((toma|haz|tomar|hacer|saca) (una )?captura( de pantalla)?|captura de pantalla)$').hasMatch(s)) return {'accion': 'captura'};
    if (RegExp(r'^(vacia|vaciar|limpia|borra) (la )?papelera( de reciclaje)?$').hasMatch(s)) return {'accion': 'papelera'};
    if (RegExp(r'^(borra|limpia|elimina|borrar|limpiar) (los )?(archivos )?temporales$').hasMatch(s)) return {'accion': 'temporales'};
    return null;
  }

  static Future<String> _sistema(Map<String, dynamic> datos) async {
    final r = await Motor.post('/sistema', datos);
    if (r['confirmar'] != null) {
      _confirmacion = (datos, DateTime.now());
      return '${r['confirmar']} Di «sí» para confirmar o «no» para cancelar.';
    }
    return '${r['dice']}';
  }

  /// «<título> en Netflix/HBO/Disney+/Prime»: en el escritorio se busca en el navegador
  static String? _streaming(String frase) {
    final m = RegExp(r'^(.+?)\s+en\s+(netflix|hbo max|hbo|max|disney plus|disney\+?|prime video|amazon prime video|amazon prime|prime)$').firstMatch(frase);
    if (m == null) return null;
    final clave = _claveStreaming(m[2]!)!;
    final titulo = m[1]!.replaceFirst(RegExp(r'^(la |el |los |las )?(pelicula|peli|serie|documental|anime|novela)s? (de |del )?'), '').trim();
    _abrir(_busquedaStreaming[clave]!(titulo));
    return 'Buscando «$titulo» en ${const {'netflix': 'Netflix', 'hbo': 'HBO Max', 'disney': 'Disney+', 'prime': 'Prime Video'}[clave]}.';
  }
}
