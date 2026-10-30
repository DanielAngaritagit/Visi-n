// Voz de entrada en Windows: dictado y «Hola Visión» con el reconocedor del sistema (windows/runner/voz_windows.cpp)
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

class Oido {
  static const _canal = MethodChannel('vision/voz');
  static const _eventos = EventChannel('vision/voz/eventos');
  static Stream<Map<String, dynamic>>? _flujo;

  /// {tipo: parcial, texto} mientras dictas · {tipo: despertar} · {tipo: despertador_detenido} · {tipo: error, codigo}
  static Stream<Map<String, dynamic>> get eventos =>
      _flujo ??= _eventos.receiveBroadcastStream().map((e) => Map<String, dynamic>.from(e as Map)).asBroadcastStream();

  /// Escucha una frase y la devuelve ('' si no dijiste nada)
  static Future<String> dictar() async => await _canal.invokeMethod<String>('dictar') ?? '';
  static Future<void> detener() => _canal.invokeMethod('detener');
  static Future<void> despertador(bool activar) => _canal.invokeMethod('despertador', activar);

  /// Explica un error del reconocedor y, si se arregla en Configuración, abre la página exacta
  static String explicar(Object error) {
    final codigo = error is PlatformException ? error.code : '';
    switch (codigo) {
      case 'privacidad':
        launchUrl(Uri.parse('ms-settings:privacy-speech'));
        return 'Para dictar, activa «Reconocimiento de voz en línea» en la página de Windows que te abrí y vuelve a intentarlo. («Hola Visión» funciona sin eso.)';
      case 'microfono':
        launchUrl(Uri.parse('ms-settings:privacy-microphone'));
        return 'Windows no deja usar el micrófono: activa «Permitir que las aplicaciones de escritorio accedan al micrófono» en la página que te abrí.';
      case 'idioma':
        launchUrl(Uri.parse('ms-settings:speech'));
        return 'Falta la voz en español en Windows: agrégala en la página que te abrí.';
      default:
        return 'No pude usar el reconocedor de voz: ${error is PlatformException ? error.message : error}';
    }
  }
}
