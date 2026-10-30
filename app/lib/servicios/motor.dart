// Motor de Visión en este PC (el puente con Claude Code, tu cerebro, juegos, ventiladores y multimedia).
// La app de escritorio le habla directo, igual que la versión web en localhost.
import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import '../config.dart';

class Motor {
  // El puente solo acepta peticiones de Visión en este equipo
  static const _cabeceras = {'Content-Type': 'application/json', 'Origin': 'http://localhost'};

  static Future<Map<String, dynamic>?> estado() async {
    try {
      final r = await http.get(Uri.parse('$motorUrl/status'), headers: _cabeceras).timeout(const Duration(seconds: 4));
      return r.statusCode == 200 ? jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic> : null;
    } catch (_) {
      return null;
    }
  }

  static Future<List<Map<String, dynamic>>> juegos() async {
    final r = await http.get(Uri.parse('$motorUrl/games'), headers: _cabeceras).timeout(const Duration(seconds: 30));
    if (r.statusCode != 200) throw Exception('El motor no respondió.');
    return (jsonDecode(utf8.decode(r.bodyBytes)) as List).cast<Map<String, dynamic>>();
  }

  static Future<Map<String, dynamic>> post(String ruta, [Map<String, dynamic> datos = const {}]) async {
    final r = await http
        .post(Uri.parse('$motorUrl$ruta'), headers: _cabeceras, body: jsonEncode(datos))
        .timeout(const Duration(seconds: 60));
    final cuerpo = utf8.decode(r.bodyBytes);
    final j = cuerpo.isEmpty ? <String, dynamic>{} : jsonDecode(cuerpo);
    if (r.statusCode != 200) throw Exception(j is Map ? (j['error'] ?? 'Error del motor') : 'Error del motor');
    return j is Map<String, dynamic> ? j : {};
  }

  /// Claude en vivo: emite el texto acumulado a medida que llega; `null` si empieza un mensaje nuevo.
  static Stream<String?> chat(String mensaje, {bool profundo = false}) async* {
    final peticion = http.Request('POST', Uri.parse('$motorUrl/chat'))
      ..headers.addAll(_cabeceras)
      ..body = jsonEncode({'message': mensaje, 'deep': profundo});
    final cliente = http.Client();
    try {
      final r = await cliente.send(peticion).timeout(const Duration(seconds: 15));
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
