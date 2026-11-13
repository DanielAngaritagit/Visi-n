// Las apps del celular (Android): la lista para reconocerlas por voz y abrirlas
// (android/app/src/main/kotlin/.../MainActivity.kt, canal «vision/android»).
import 'package:flutter/services.dart';

class Celular {
  static const _canal = MethodChannel('vision/android');
  /// [{name, id (paquete), tipo: 'app'}], con la misma forma que los juegos del PC para buscarlas igual
  static List<Map<String, dynamic>> apps = [];

  static Future<void> cargarApps() async {
    try {
      final lista = await _canal.invokeListMethod<Map>('apps') ?? [];
      apps = [for (final a in lista) {'name': '${a['name']}', 'id': '${a['id']}', 'tipo': 'app'}];
    } catch (_) {}
  }

  static Future<bool> abrir(String paquete) async => await _canal.invokeMethod<bool>('abrir', paquete) ?? false;

  /// Alarma o temporizador en el Reloj del celular (el del Redmi), sin abrirlo: {hora, minuto, texto} o {segundos, texto}
  static Future<bool> alarma(Map datos) async => await _canal.invokeMethod<bool>('alarma', datos) ?? false;
  static Future<bool> temporizador(Map datos) async => await _canal.invokeMethod<bool>('temporizador', datos) ?? false;
}
