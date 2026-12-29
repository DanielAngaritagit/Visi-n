// Visión en la nube: historial en Neon y central de dispositivos (ver y recibir órdenes de tus otros
// Visión: celular, web…). Todo con la sesión de la app (Authorization: Bearer).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:intl/intl.dart';
import 'package:web_socket_channel/io.dart';

import '../config.dart';
import 'sesion.dart';

class Dispositivo {
  final String id, nombre, tipo;
  Dispositivo(this.id, this.nombre, this.tipo);
}

class Nube {
  static IOWebSocketChannel? _canal;
  static String? miId;
  static final dispositivos = StreamController<List<Dispositivo>>.broadcast();
  /// Órdenes que llegan de otro dispositivo: {accion, texto?, url?} y quién la mandó
  static final ordenes = StreamController<(Map<String, dynamic> orden, String de)>.broadcast();
  static bool _activo = false;

  /// Guarda el intercambio en Neon (lo usan tus otros dispositivos y Claude en la nube). null si quedó guardado.
  static Future<String?> guardarHistorial(String usuario, String asistente, String origen) async {
    if (!Sesion.activa) return null;
    try {
      final r = await http
          .post(Uri.parse('$nubeUrl/api/historial'),
              headers: Sesion.cabeceras,
              body: jsonEncode({
                'items': [
                  {'rol': 'user', 'texto': usuario},
                  {'rol': 'assistant', 'texto': asistente, 'origen': origen}
                ]
              }))
          .timeout(const Duration(seconds: 60));
      if (r.statusCode == 200) return null;
      return r.statusCode == 401 ? 'tu sesión venció: vuelve a iniciar sesión (menú ⋮)' : 'la nube respondió ${r.statusCode}';
    } on TimeoutException {
      return 'la nube tardó demasiado';
    } catch (_) {
      return 'sin conexión';
    }
  }

  /// Primer video de YouTube para una búsqueda: {id, title} (para ponerlo en el celular)
  static Future<Map<String, dynamic>> youtube(String q) async {
    final r = await http.get(Uri.parse('$nubeUrl/api/youtube?q=${Uri.encodeQueryComponent(q)}'), headers: Sesion.cabeceras)
        .timeout(const Duration(seconds: 20));
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'No encontré resultados en YouTube.');
    return j;
  }

  /// Al abrir: ¿la nube reconoce la sesión? (false solo si respondió 401) y tu nombre de los Ajustes
  /// («Daniel»), para saludarte igual que en el PC. Sin conexión: (true, null), se sigue como si nada.
  static Future<(bool vigente, String? nombre)> revisarSesion() async {
    if (!Sesion.activa) return (true, null);
    try {
      final r = await http.get(Uri.parse('$nubeUrl/api/ajustes'), headers: Sesion.cabeceras).timeout(const Duration(seconds: 60));
      if (r.statusCode == 401) return (false, null);
      final n = '${(jsonDecode(utf8.decode(r.bodyBytes)) as Map)['name'] ?? ''}'.trim();
      return (true, r.statusCode == 200 && n.isNotEmpty ? n : null);
    } catch (_) {
      return (true, null);
    }
  }

  /// Dónde estás ahora (para el clima del resumen), o null si no hay permiso, el GPS está apagado o tarda.
  /// Si la posición actual tarda más de 8 s, sirve la última conocida.
  static Future<Position?> _dondeEstoy() async {
    // Android: GPS. Windows: la ubicación aproximada por el Wi-Fi (Configuración → Privacidad → Ubicación)
    if (!Platform.isAndroid && !Platform.isWindows) return null;
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return null;
      var permiso = await Geolocator.checkPermission();
      if (permiso == LocationPermission.denied) permiso = await Geolocator.requestPermission();
      if (permiso == LocationPermission.denied || permiso == LocationPermission.deniedForever) return null;
      return await Geolocator.getCurrentPosition(
              locationSettings: const LocationSettings(accuracy: LocationAccuracy.low, timeLimit: Duration(seconds: 8)))
          .catchError((_) => Geolocator.getLastKnownPosition().then((p) => p!));
    } catch (_) {
      return null;
    }
  }

  /// «Buenos días, Visión»: {dice} con clima, eventos de hoy, tareas, dólar y el pendiente más urgente
  static Future<String> resumen() async {
    if (!Sesion.activa) return 'Inicia sesión con Google (menú ⋮) para tu resumen del día.';
    final u = await _dondeEstoy();
    final r = await http
        .get(Uri.parse('$nubeUrl/api/resumen${u == null ? '' : '?lat=${u.latitude}&lon=${u.longitude}'}'), headers: Sesion.cabeceras)
        .timeout(const Duration(seconds: 70));
    return '${(jsonDecode(utf8.decode(r.bodyBytes)) as Map)['dice']}';
  }

  /// «Revisión semanal»: tareas, agenda de 7 días, gastos y pendientes del cerebro: {dice}
  static Future<String> semana() async {
    if (!Sesion.activa) return 'Inicia sesión con Google (menú ⋮) para tu revisión semanal.';
    final r = await http.get(Uri.parse('$nubeUrl/api/semana'), headers: Sesion.cabeceras).timeout(const Duration(seconds: 70));
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
    return '${j['dice'] ?? j['error'] ?? 'No pude armar la revisión.'}';
  }

  /// YouTube Music con tu cuenta ({accion, cancion?, playlist?, nombre?}) y tus contactos ({nombre}): {dice, url?, contacto?}
  static Future<Map<String, dynamic>> musica(Map<String, dynamic> datos) => _post('/api/musica', datos);
  static Future<Map<String, dynamic>> contacto(String nombre) => _post('/api/contacto', {'nombre': nombre});
  /// Juegos gratis y precios de juegos (la nube los vigila y avisa): {dice}
  static Future<Map<String, dynamic>> juegos(String texto) => _post('/api/juegos', {'texto': texto});
  /// Enlace para dar el permiso de Google (se abre en el navegador; vale 10 minutos y una sola vez)
  static Future<String> enlaceGoogle() async {
    if (!Sesion.activa) throw Exception('Inicia sesión con Google (menú ⋮) primero.');
    final r = await http.post(Uri.parse('$nubeUrl/api/google/enlace'), headers: Sesion.cabeceras).timeout(const Duration(seconds: 60));
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
    if (r.statusCode != 200 || '${j['url'] ?? ''}'.isEmpty) throw Exception(j['error'] ?? 'No pude preparar la conexión con Google.');
    return '${j['url']}';
  }

  /// Gastos e ingresos por voz: {dice}
  static Future<Map<String, dynamic>> gastos(String texto) => _post('/api/gastos', {'texto': texto});
  /// Cómo llegar desde donde estés: {dice, url?, abrir?} (abrir: «llévame a…» → Google Maps)
  static Future<Map<String, dynamic>> rutas(String texto) async {
    final u = await _dondeEstoy();
    return _post('/api/rutas', {'texto': texto, if (u != null) ...{'lat': u.latitude, 'lon': u.longitude}});
  }
  /// «¿Cómo va SICA?», «¿cómo van mis proyectos?»: {dice}
  static Future<Map<String, dynamic>> proyectos(String texto) => _post('/api/proyectos', {'texto': texto});
  /// Gmail y Drive, solo lectura: {dice, url?}
  static Future<Map<String, dynamic>> correo(String texto) => _post('/api/correo', {'texto': texto});
  /// Noticias solo de tus temas: {dice}
  static Future<Map<String, dynamic>> noticias(String texto) => _post('/api/noticias', {'texto': texto});
  static Future<Map<String, dynamic>> _post(String ruta, Map<String, dynamic> datos) async {
    if (!Sesion.activa) return {'dice': 'Inicia sesión con Google (menú ⋮) para usar esto.'};
    final http.Response r;
    try {
      r = await http.post(Uri.parse('$nubeUrl$ruta'), headers: Sesion.cabeceras, body: jsonEncode(datos)).timeout(const Duration(seconds: 60));
    } on TimeoutException {
      // La nube pudo hacerlo aunque no alcanzara a responder: repetirlo podría duplicarlo
      throw Exception('La nube tardó en responder (estaba despertando) y no sé si alcancé a hacerlo. Revisa antes de repetirlo.');
    }
    return _respuesta(r);
  }

  /// Una respuesta de la nube que no es 200 nunca se toma como éxito (antes la app decía «Listo.» sin guardar nada).
  static Map<String, dynamic> _respuesta(http.Response r) {
    Map<String, dynamic> j;
    try {
      j = jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
    } catch (_) {
      j = {};
    }
    if (r.statusCode == 401) throw Exception('Tu sesión venció: vuelve a iniciar sesión con Google (menú ⋮). No se guardó nada.');
    if (r.statusCode != 200) throw Exception('${j['error'] ?? 'La nube falló (error ${r.statusCode})'}. No se guardó nada.');
    return j;
  }

  /// Token de Firebase de este celular, para que la nube le mande notificaciones push
  /// null si quedó registrado; si no, el motivo (sin sesión no se registra: se hace al iniciarla)
  static Future<String?> registrarPush(String token) async {
    if (!Sesion.activa) return null;
    try {
      final r = await http
          .post(Uri.parse('$nubeUrl/api/push/registrar'), headers: Sesion.cabeceras, body: jsonEncode({'token': token}))
          .timeout(const Duration(seconds: 60));
      if (r.statusCode == 200) return null;
      if (r.statusCode == 401) return 'Tu sesión venció: toca ⋮ › Iniciar sesión para volver a recibir notificaciones.';
      return 'La nube no registró este celular para notificaciones (error ${r.statusCode}).';
    } catch (e) {
      return 'No pude registrar este celular para notificaciones: $e';
    }
  }

  /// «Recuérdame…» (Google Calendar), «agrega a mis tareas…» (Google Tasks), «pon una alarma…» / «temporizador…»
  /// (Reloj del celular). Devuelve {dice} y, si es una alarma o un temporizador para este celular, {alarma}/{temporizador}.
  static Future<Map<String, dynamic>> recordatorio(String texto) async {
    if (!Sesion.activa) return {'dice': 'Inicia sesión con Google (menú ⋮) para usar recordatorios y tareas.'};
    final r = await http
        .post(Uri.parse('$nubeUrl/api/recordatorio'),
            headers: {...Sesion.cabeceras, if (Platform.isAndroid) 'X-Vision-Dispositivo': 'android'}, body: jsonEncode({'texto': texto}))
        .timeout(const Duration(seconds: 60), onTimeout: () => throw Exception(
            'La nube tardó en responder y no sé si quedó creado: pregúntame «¿qué recordatorios tengo?» antes de repetirlo.')); // Render gratis puede tardar en despertar
    return _respuesta(r);
  }

  // «Anota que…»
  static final _anotar = RegExp(r'^(?:anota|apunta|guarda|recuerda|recuerdame|apuntame|anotame)\b(?:\s+(?:que|esto|en mi cerebro|lo siguiente)\b)?\s*');

  /// Los últimos turnos guardados en la nube (de las últimas 6 horas), en el formato de Gemini: user/model
  /// alternados y empezando por user. Si falla, sin historial (la pregunta se responde igual).
  static Future<List<Map<String, dynamic>>> _conversacionReciente({int max = 12}) async {
    try {
      final r = await http.get(Uri.parse('$nubeUrl/api/historial'), headers: Sesion.cabeceras).timeout(const Duration(seconds: 15));
      if (r.statusCode != 200) return [];
      final limite = DateTime.now().subtract(const Duration(hours: 6));
      final items = (jsonDecode(utf8.decode(r.bodyBytes)) as List).cast<Map>().where((m) {
        final f = DateTime.tryParse('${m['creada']}');
        return f != null && f.isAfter(limite) && '${m['texto'] ?? ''}'.trim().isNotEmpty;
      }).toList();
      final turnos = <Map<String, dynamic>>[];
      for (final m in items.skip(items.length > max ? items.length - max : 0)) {
        final rol = m['rol'] == 'user' ? 'user' : 'model';
        var t = '${m['texto']}'.trim();
        if (t.length > 800) t = '${t.substring(0, 800)}…';
        if (turnos.isNotEmpty && turnos.last['role'] == rol) {
          (turnos.last['parts'] as List).add({'text': t}); // dos seguidos del mismo: se juntan
        } else {
          turnos.add({'role': rol, 'parts': [{'text': t}]});
        }
      }
      while (turnos.isNotEmpty && turnos.first['role'] != 'user') { turnos.removeAt(0); }
      // Debe terminar en la respuesta de Visión (lo siguiente es tu pregunta)
      if (turnos.isNotEmpty && turnos.last['role'] == 'user') turnos.removeLast();
      return turnos;
    } catch (_) {
      return [];
    }
  }

  /// «¿Qué es esto?» con una foto: la mira Claude en la nube (o Gemini si Claude no está). Devuelve (texto, quién la miró).
  static Future<(String, String)> mirar(List<int> jpeg, String pregunta) async {
    if (!Sesion.activa) return ('Inicia sesión con Google (menú ⋮) para que pueda mirar fotos.', 'Visión');
    final cuerpo = jsonEncode({'imagen': base64Encode(jpeg), 'pregunta': pregunta});
    // Si la conexión se corta (Render reiniciándose tras una actualización, o la señal del celular), se reintenta
    late http.Response r;
    for (var intento = 1;; intento++) {
      try {
        r = await http.post(Uri.parse('$nubeUrl/api/mirar'), headers: Sesion.cabeceras, body: cuerpo)
            .timeout(const Duration(seconds: 150)); // Render gratis puede estar despertando
        if (r.statusCode != 503 || intento >= 3) break; // 503: Render aún no está listo
      } on TimeoutException {
        throw Exception('La nube tardó demasiado en mirar la foto. Vuelve a intentarlo.');
      } catch (_) {
        if (intento >= 3) throw Exception('No pude enviar la foto: se cortó la conexión con la nube. Revisa tu señal y vuelve a intentarlo.');
      }
      await Future.delayed(Duration(seconds: 4 * intento));
    }
    Map j;
    try {
      j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
    } catch (_) {
      throw Exception('La nube respondió algo inesperado (${r.statusCode}). Vuelve a intentarlo.');
    }
    if (r.statusCode != 200) {
      final e = j['error']; // texto de Visión o {message} de Google
      throw Exception(e is Map ? '${e['message'] ?? 'No pude mirar la foto.'}' : '${e ?? 'No pude mirar la foto (${r.statusCode}).'}');
    }
    final t = '${j['dice'] ?? ''}'.trim();
    return (t.isEmpty ? 'No logré ver nada claro en la foto. ¿La tomas otra vez?' : t, '${j['origen'] ?? 'Nube'}');
  }

  /// Con el PC apagado: «anota que…» queda en espera (el agente lo escribe en tu cerebro al volver) y las
  /// preguntas las responde Gemini con la copia del Segundo Cerebro en Neon. Devuelve (respuesta, origen).
  static Future<(String, String)> preguntarCerebro(String texto, String normalizado) async {
    if (_anotar.hasMatch(normalizado)) {
      final nota = texto.trim().replaceFirst(
          RegExp(r'^.*?\b(anota|apunta|guarda|recuerda|recuérdame|recuerdame|apúntame|apuntame|anótame|anotame)\b(\s+(que|esto|en mi cerebro|lo siguiente)\b)?[:,]?\s*', caseSensitive: false), '');
      final r = await http
          .post(Uri.parse('$nubeUrl/api/cerebro/pendiente'), headers: Sesion.cabeceras, body: jsonEncode({'texto': nota.isEmpty ? texto : nota}))
          .timeout(const Duration(seconds: 60), onTimeout: () => throw Exception('La nube tardó en responder y no sé si quedó anotado. Revisa Visión/Capturas antes de repetirlo.'));
      if (r.statusCode == 401) throw Exception('Tu sesión venció: vuelve a iniciar sesión con Google (menú ⋮). No anoté nada.');
      if (r.statusCode != 200) throw Exception('No pude guardar la anotación (error ${r.statusCode}).');
      return ('Anotado: «${nota.isEmpty ? texto : nota}». Tu PC está apagado; quedará en tu cerebro (Visión/Capturas) en cuanto lo enciendas.', 'Cerebro · en espera');
    }
    // Claude en la nube (modo conversación, con tu suscripción); si no está configurado o falla, Gemini
    // (y se dice por qué en la etiqueta: si vence el token de Claude, no debe pasar desapercibido)
    String fallaClaude;
    try {
      final r = await http
          .post(Uri.parse('$nubeUrl/api/claude'), headers: Sesion.cabeceras, body: jsonEncode({'texto': texto}))
          .timeout(const Duration(seconds: 170)); // Render puede estar despertando y Claude busca en la web
      final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
      if (r.statusCode == 200 && '${j['dice'] ?? ''}'.trim().isNotEmpty) {
        return ('${j['dice']}', 'Claude · nube${(j['notas'] ?? 0) > 0 ? ' · ${j['notas']} notas' : ''}');
      }
      fallaClaude = '${j['error'] ?? 'error ${r.statusCode}'}';
    } catch (e) {
      fallaClaude = e is TimeoutException ? 'tardó demasiado' : 'sin conexión';
    }
    final (c, previos) = await (
      http.get(Uri.parse('$nubeUrl/api/cerebro/contexto?q=${Uri.encodeQueryComponent(texto)}'), headers: Sesion.cabeceras)
          .timeout(const Duration(seconds: 20)),
      _conversacionReciente(),
    ).wait;
    final notas = c.statusCode == 200 ? (jsonDecode(utf8.decode(c.bodyBytes))['notas'] as List? ?? []) : [];
    final ahora = DateFormat("EEEE d 'de' MMMM 'de' y, h:mm a", 'es').format(DateTime.now());
    final sistema = 'Responde como VISIÓN, en español, breve: empieza con 1 o 2 frases que resuman (se leen en voz alta). '
        'Las horas en formato de 12 horas. Fecha y hora actual: $ahora. '
        'El PC de Daniel está apagado y respondes tú con una copia de su Segundo Cerebro (estas notas): analiza y aconseja '
        'a partir de ellas, di de qué nota sale cada dato y, si algo no está, dilo; para lo demás puedes buscar en Google. '
        'No puedes editar las notas (si te pide anotar algo, que diga «anota que…»). '
        'Tampoco puedes anotar gastos: si te cuenta que gastó algo, dile que lo diga así: «gasté 18 mil en almuerzo». '
        'Los mensajes anteriores son la conversación reciente con Daniel (en cualquiera de sus dispositivos): úsala para '
        'entender preguntas de seguimiento («¿y eso?», «¿cuánto cuesta?») y lo que ya hablaron.\n\n'
        '${notas.map((n) => '=== ${n['ruta']} ===\n${n['contenido']}').join('\n\n')}';
    final r = await http
        .post(Uri.parse('$nubeUrl/api/gemini'),
            headers: Sesion.cabeceras,
            body: jsonEncode({
              'model': 'gemini-3.8-flash',
              'body': {
                'systemInstruction': {'parts': [{'text': sistema}]},
                'contents': [
                  ...previos,
                  {'role': 'user', 'parts': [{'text': texto}]}
                ],
                'tools': [{'google_search': {}}],
              }
            }))
        .timeout(const Duration(seconds: 40));
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
    if (r.statusCode != 200) {
      final e = j['error']; // {message} de Google o texto de Visión
      throw Exception(e is Map ? '${e['message'] ?? 'Gemini no respondió.'}' : '${e ?? 'Gemini no respondió.'}');
    }
    final partes = (j['candidates']?[0]?['content']?['parts'] as List?) ?? [];
    final respuesta = partes.map((p) => p['text'] ?? '').join().trim();
    return (
      respuesta.isEmpty ? '…' : respuesta,
      'Gemini · copia del cerebro (${notas.length} nota${notas.length == 1 ? '' : 's'}) · Claude no respondió: $fallaClaude'
    );
  }

  /// Se conecta a la central y se reconecta solo si se cae (Render gratis puede tardar en despertar)
  static void conectar(String tipo) {
    if (_activo || !Sesion.activa) return;
    _activo = true;
    var espera = 2;
    Future<void> intento() async {
      if (!_activo || !Sesion.activa) return;
      try {
        final canal = IOWebSocketChannel.connect(Uri.parse('${nubeUrl.replaceFirst('https', 'wss')}/dispositivos'),
            headers: {'Authorization': 'Bearer ${Sesion.token}'}, pingInterval: const Duration(seconds: 25));
        await canal.ready;
        _canal = canal;
        espera = 2;
        canal.sink.add(jsonEncode({'type': 'presentar', 'nombre': Platform.isAndroid ? 'Celular' : Platform.localHostname, 'tipo': tipo, 'primerPlano': _primerPlano}));
        await for (final raw in canal.stream) {
          final m = jsonDecode(raw as String) as Map<String, dynamic>;
          switch (m['type']) {
            case 'hola':
              miId = m['id'];
            case 'dispositivos':
              dispositivos.add([for (final d in (m['lista'] as List)) Dispositivo(d['id'], d['nombre'], d['tipo'])]);
            case 'orden':
              ordenes.add((m['orden'] as Map<String, dynamic>, (m['de'] as Map)['nombre'] as String));
          }
        }
      } catch (_) {}
      _canal = null;
      dispositivos.add([]);
      if (_activo) Future.delayed(Duration(seconds: espera), intento);
      espera = (espera * 2).clamp(2, 60);
    }

    intento();
  }

  // ¿La app está a la vista? Con la app en segundo plano Android no la deja abrir el Reloj: la nube manda
  // entonces una notificación en vez de la orden directa
  static bool _primerPlano = true;
  static void estado(bool primerPlano) {
    _primerPlano = primerPlano;
    _canal?.sink.add(jsonEncode({'type': 'estado', 'primerPlano': primerPlano}));
  }

  static void desconectar() {
    _activo = false;
    _canal?.sink.close();
    _canal = null;
  }

  /// Manda una orden a otro dispositivo: a = id, tipo («android», «web», «escritorio») o «todos»
  static bool enviar(String a, Map<String, dynamic> orden) {
    if (_canal == null) return false;
    _canal!.sink.add(jsonEncode({'type': 'orden', 'a': a, 'orden': orden}));
    return true;
  }
}
