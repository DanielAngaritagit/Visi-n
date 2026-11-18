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

  static Future<void> guardarHistorial(String usuario, String asistente, String origen) async {
    if (!Sesion.activa) return;
    await http
        .post(Uri.parse('$nubeUrl/api/historial'),
            headers: Sesion.cabeceras,
            body: jsonEncode({
              'items': [
                {'rol': 'user', 'texto': usuario},
                {'rol': 'assistant', 'texto': asistente, 'origen': origen}
              ]
            }))
        .catchError((_) => http.Response('', 500));
  }

  /// Primer video de YouTube para una búsqueda: {id, title} (para ponerlo en el celular)
  static Future<Map<String, dynamic>> youtube(String q) async {
    final r = await http.get(Uri.parse('$nubeUrl/api/youtube?q=${Uri.encodeQueryComponent(q)}'), headers: Sesion.cabeceras)
        .timeout(const Duration(seconds: 20));
    final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
    if (r.statusCode != 200) throw Exception(j['error'] ?? 'No encontré resultados en YouTube.');
    return j;
  }

  /// Tu nombre de los Ajustes de Visión («Daniel»), para saludarte igual que en el PC; null si no hay
  static Future<String?> nombrePreferido() async {
    if (!Sesion.activa) return null;
    try {
      final r = await http.get(Uri.parse('$nubeUrl/api/ajustes'), headers: Sesion.cabeceras).timeout(const Duration(seconds: 60));
      final n = '${(jsonDecode(utf8.decode(r.bodyBytes)) as Map)['name'] ?? ''}'.trim();
      return r.statusCode == 200 && n.isNotEmpty ? n : null;
    } catch (_) {
      return null;
    }
  }

  /// Dónde estás ahora (para el clima del resumen), o null si no hay permiso, el GPS está apagado o tarda.
  /// Si la posición actual tarda más de 8 s, sirve la última conocida.
  static Future<Position?> _dondeEstoy() async {
    if (!Platform.isAndroid) return null;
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

  /// Gmail y Drive, solo lectura: {dice, url?}
  static Future<Map<String, dynamic>> correo(String texto) => _post('/api/correo', {'texto': texto});
  /// Noticias solo de tus temas: {dice}
  static Future<Map<String, dynamic>> noticias(String texto) => _post('/api/noticias', {'texto': texto});
  static Future<Map<String, dynamic>> _post(String ruta, Map<String, dynamic> datos) async {
    if (!Sesion.activa) return {'dice': 'Inicia sesión con Google (menú ⋮) para usar esto.'};
    final r = await http.post(Uri.parse('$nubeUrl$ruta'), headers: Sesion.cabeceras, body: jsonEncode(datos)).timeout(const Duration(seconds: 60));
    return jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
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
        .timeout(const Duration(seconds: 60)); // Render gratis puede tardar en despertar
    return jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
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

  /// «¿Qué es esto?» con una foto: la mira Gemini (gratis, multimodal). Devuelve el texto para leer en voz alta.
  static Future<String> mirar(List<int> jpeg, String pregunta) async {
    if (!Sesion.activa) return 'Inicia sesión con Google (menú ⋮) para que pueda mirar fotos.';
    final ahora = DateFormat("EEEE d 'de' MMMM 'de' y, h:mm a", 'es').format(DateTime.now());
    final sistema = 'Eres VISIÓN, el asistente de Daniel, y estás mirando una foto que te mandó desde el celular. Responde en '
        'español; empieza con 1 o 2 frases que respondan lo que pregunta (se leen en voz alta) y después, solo si hace falta, el '
        'detalle. Si hay texto en otro idioma y pide traducir, tradúcelo completo. Si son cuentas, facturas o precios, haz las '
        'cuentas y muéstralas (pesos colombianos si no se ve otra moneda). Si es un error de software, explica la causa y cómo '
        'arreglarlo. Si no se distingue bien algo, dilo en vez de inventar. Fecha y hora: $ahora.';
    final cuerpo = jsonEncode({
      'model': 'gemini-3.8-flash',
      'body': {
        'systemInstruction': {'parts': [{'text': sistema}]},
        'contents': [
          {
            'role': 'user',
            'parts': [
              {'inline_data': {'mime_type': 'image/jpeg', 'data': base64Encode(jpeg)}},
              {'text': pregunta},
            ]
          }
        ],
        // Sin búsqueda en Google: para mirar una foto no hace falta y agrega varios segundos
      }
    });
    // Si la conexión se corta (Render reiniciándose tras una actualización, o la señal del celular), se reintenta
    late http.Response r;
    for (var intento = 1;; intento++) {
      try {
        r = await http.post(Uri.parse('$nubeUrl/api/gemini'), headers: Sesion.cabeceras, body: cuerpo)
            .timeout(const Duration(seconds: 100)); // Render gratis puede estar despertando y Gemini tarda con fotos
        if (r.statusCode != 502 && r.statusCode != 503) break; // 502/503: Render aún no está listo
      } on TimeoutException {
        throw Exception('La nube tardó demasiado en mirar la foto. Vuelve a intentarlo.');
      } catch (_) {
        if (intento >= 3) throw Exception('No pude enviar la foto: se cortó la conexión con la nube. Revisa tu señal y vuelve a intentarlo.');
      }
      if (intento >= 3) break;
      await Future.delayed(Duration(seconds: 4 * intento));
    }
    // El error puede venir como {error: {message}} (Google) o {error: "texto"} (Visión)
    Map j;
    try {
      j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
    } catch (_) {
      throw Exception('La nube respondió algo inesperado (${r.statusCode}). Vuelve a intentarlo.');
    }
    if (r.statusCode != 200) {
      final e = j['error'];
      throw Exception(e is Map ? '${e['message'] ?? 'Gemini no pudo mirar la foto.'}' : '${e ?? 'Gemini no pudo mirar la foto (${r.statusCode}).'}');
    }
    final partes = (j['candidates']?[0]?['content']?['parts'] as List?) ?? [];
    final t = partes.map((p) => p['text'] ?? '').join().trim();
    return t.isEmpty ? 'No logré ver nada claro en la foto. ¿La tomas otra vez?' : t;
  }

  /// Con el PC apagado: «anota que…» queda en espera (el agente lo escribe en tu cerebro al volver) y las
  /// preguntas las responde Gemini con la copia del Segundo Cerebro en Neon. Devuelve (respuesta, origen).
  static Future<(String, String)> preguntarCerebro(String texto, String normalizado) async {
    if (_anotar.hasMatch(normalizado)) {
      final nota = texto.trim().replaceFirst(
          RegExp(r'^.*?\b(anota|apunta|guarda|recuerda|recuérdame|recuerdame|apúntame|apuntame|anótame|anotame)\b(\s+(que|esto|en mi cerebro|lo siguiente)\b)?[:,]?\s*', caseSensitive: false), '');
      final r = await http.post(Uri.parse('$nubeUrl/api/cerebro/pendiente'), headers: Sesion.cabeceras, body: jsonEncode({'texto': nota.isEmpty ? texto : nota}));
      if (r.statusCode != 200) throw Exception('No pude guardar la anotación.');
      return ('Anotado: «${nota.isEmpty ? texto : nota}». Tu PC está apagado; quedará en tu cerebro (Visión/Capturas) en cuanto lo enciendas.', 'Cerebro · en espera');
    }
    // Claude en la nube (modo conversación, con tu suscripción); si no está configurado o falla, Gemini
    try {
      final r = await http
          .post(Uri.parse('$nubeUrl/api/claude'), headers: Sesion.cabeceras, body: jsonEncode({'texto': texto}))
          .timeout(const Duration(seconds: 170)); // Render puede estar despertando y Claude busca en la web
      final j = jsonDecode(utf8.decode(r.bodyBytes)) as Map;
      if (r.statusCode == 200 && '${j['dice'] ?? ''}'.trim().isNotEmpty) {
        return ('${j['dice']}', 'Claude · nube${(j['notas'] ?? 0) > 0 ? ' · ${j['notas']} notas' : ''}');
      }
    } catch (_) {}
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
    return (respuesta.isEmpty ? '…' : respuesta, 'Gemini · copia del cerebro (${notas.length} nota${notas.length == 1 ? '' : 's'})');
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
