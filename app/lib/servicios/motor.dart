// Motor de Visión en tu PC (el puente con Claude Code, tu cerebro, juegos, ventiladores y multimedia).
// La app de escritorio le habla directo, igual que la versión web en localhost; el celular llega a él por
// la nube (/api/pc/*, con tu sesión), que lo reenvía por el enlace del agente del PC.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import '../config.dart';
import 'sesion.dart';

class Motor {
  static bool get remoto => Platform.isAndroid;
  static String get _base => remoto ? '$nubeUrl/api/pc' : motorUrl;
  // El puente solo acepta peticiones de Visión en el propio PC
  static Map<String, String> get _cabeceras =>
      remoto ? Sesion.cabeceras : const {'Content-Type': 'application/json', 'Origin': 'http://localhost'};

  static Future<Map<String, dynamic>?> estado() async {
    if (remoto && !Sesion.activa) return null;
    try {
      final r = await http.get(Uri.parse('$_base/status'), headers: _cabeceras).timeout(Duration(seconds: remoto ? 10 : 4));
      return r.statusCode == 200 ? jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic> : null;
    } catch (_) {
      return null;
    }
  }

  static Future<List<Map<String, dynamic>>> juegos() async {
    final r = await http.get(Uri.parse('$_base/games'), headers: _cabeceras).timeout(const Duration(seconds: 30));
    if (r.statusCode != 200) throw Exception('El motor no respondió.');
    return (jsonDecode(utf8.decode(r.bodyBytes)) as List).cast<Map<String, dynamic>>();
  }

  /// Lo que suena ahora en el PC: {titulo, artista} o null
  static Future<Map<String, dynamic>?> sonando() async {
    try {
      final r = await http.get(Uri.parse('$_base/sonando'), headers: _cabeceras).timeout(const Duration(seconds: 20));
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      return r.statusCode == 200 && j is Map<String, dynamic> ? j : null;
    } catch (_) {
      return null;
    }
  }

  /// Rutinas del PC (rutinas.json): [{nombre, frases}]
  static Future<List<Map<String, dynamic>>> rutinas() async {
    final r = await http.get(Uri.parse('$_base/rutinas'), headers: _cabeceras).timeout(const Duration(seconds: 20));
    if (r.statusCode != 200) return [];
    return (jsonDecode(utf8.decode(r.bodyBytes)) as List).cast<Map<String, dynamic>>();
  }

  /// Captura de la pantalla del PC (PNG) para el botón de foto de la app de Windows
  static Future<Uint8List> capturaPantalla() async {
    final j = await post('/captura-foto');
    final b64 = '${j['imagen'] ?? ''}';
    if (b64.isEmpty) throw Exception('El motor no devolvió la captura.');
    return base64Decode(b64);
  }

  /// Avisos del motor de este PC (solo escritorio): {tipo: 'biblioteca'} al mantener X en el control,
  /// {tipo: 'aviso', texto} (p. ej. los ventiladores por calor). Si el motor se apaga o se reinicia, se
  /// reconecta solo cada 10 s (que el motor esté apagado es normal: no es un error que haya que mostrar).
  static Stream<Map<String, dynamic>> eventos() {
    late final StreamController<Map<String, dynamic>> c;
    var activo = true;
    Future<void> escuchar() async {
      while (activo) {
        final cliente = http.Client();
        try {
          final r = await cliente.send(http.Request('GET', Uri.parse('$motorUrl/eventos'))..headers.addAll(_cabeceras));
          if (r.statusCode == 200) {
            await for (final linea in r.stream.transform(utf8.decoder).transform(const LineSplitter())) {
              if (!activo) break;
              if (!linea.startsWith('data: ')) continue; // «: latido» y líneas vacías
              final d = jsonDecode(linea.substring(6));
              if (d is Map<String, dynamic>) c.add(d);
            }
          }
        } catch (_) {
          // motor apagado o reiniciándose: se reintenta abajo
        } finally {
          cliente.close();
        }
        if (activo) await Future.delayed(const Duration(seconds: 10));
      }
    }

    c = StreamController<Map<String, dynamic>>(onListen: escuchar, onCancel: () => activo = false);
    return c.stream;
  }

  static Future<Map<String, dynamic>> post(String ruta, [Map<String, dynamic> datos = const {}]) async {
    final r = await http
        .post(Uri.parse('$_base$ruta'), headers: _cabeceras, body: jsonEncode(datos))
        .timeout(const Duration(seconds: 60));
    final cuerpo = utf8.decode(r.bodyBytes);
    final j = cuerpo.isEmpty ? <String, dynamic>{} : jsonDecode(cuerpo);
    if (r.statusCode != 200) throw Exception(j is Map ? (j['error'] ?? 'Error del motor') : 'Error del motor');
    return j is Map<String, dynamic> ? j : {};
  }

  /// Claude en vivo: emite el texto acumulado a medida que llega; `null` si empieza un mensaje nuevo.
  static Stream<String?> chat(String mensaje, {bool profundo = false}) async* {
    final peticion = http.Request('POST', Uri.parse('$_base/chat'))
      ..headers.addAll(_cabeceras)
      ..body = jsonEncode({'message': mensaje, 'deep': profundo});
    final cliente = http.Client();
    try {
      final r = await cliente.send(peticion).timeout(const Duration(seconds: 15));
      // La nube responde con un error JSON si el PC no está conectado
      if (r.statusCode != 200) {
        final j = jsonDecode(await r.stream.bytesToString()) as Map;
        throw Exception(j['error'] ?? 'Tu PC no respondió.');
      }
      var texto = '';
      await for (final linea in r.stream.transform(utf8.decoder).transform(const LineSplitter())) {
        if (linea.trim().isEmpty) continue;
        final o = jsonDecode(linea) as Map<String, dynamic>;
        if (o['error'] != null) throw Exception(o['error']);
        if (o['reset'] == true) {
          texto = '';
          yield null;
        } else if (o['done'] == true) {
          yield '\u0000${o['text'] ?? texto}'; // marca de respuesta final
        } else if (o['text'] != null) {
          texto += o['text'] as String;
          if (!texto.contains('[SIN_')) yield texto;
        }
      }
    } finally {
      cliente.close();
    }
  }

  static Future<void> registrar(String usuario, String asistente, String origen) =>
      post('/log', {'user': usuario, 'assistant': asistente, 'by': origen}).catchError((_) => <String, dynamic>{});
}
