// Visión en la nube: historial en Neon y central de dispositivos (ver y recibir órdenes de tus otros
// Visión: celular, web…). Todo con la sesión de la app (Authorization: Bearer).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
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
        canal.sink.add(jsonEncode({'type': 'presentar', 'nombre': Platform.localHostname, 'tipo': tipo}));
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
