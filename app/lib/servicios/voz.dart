// Voz de Visión: lee las respuestas en voz alta con las voces de Windows (Sabina en español).
// En respuestas largas solo lee el resumen inicial, igual que la versión web.
import 'package:flutter_tts/flutter_tts.dart';

class Voz {
  static final _tts = FlutterTts();
  static bool hablando = false;
  static void Function(bool)? alCambiar;

  static Future<void> iniciar() async {
    await _tts.setLanguage('es-MX');
    await _tts.setSpeechRate(0.5);
    await _tts.awaitSpeakCompletion(true);
    // Prefiere una voz en español instalada en Windows
    final voces = (await _tts.getVoices as List?)?.cast<Map>() ?? [];
    final es = voces.where((v) => '${v['locale']}'.toLowerCase().startsWith('es')).toList();
    if (es.isNotEmpty) await _tts.setVoice({'name': '${es.first['name']}', 'locale': '${es.first['locale']}'});
    _tts.setStartHandler(() => _cambio(true));
    _tts.setCompletionHandler(() => _cambio(false));
    _tts.setCancelHandler(() => _cambio(false));
    _tts.setErrorHandler((_) => _cambio(false));
  }

  static void _cambio(bool h) {
    hablando = h;
    alCambiar?.call(h);
  }

  static Future<void> decir(String texto) async {
    final limpio = resumenHablado(texto).replaceAll(RegExp(r'[*_#`>\[\]|]'), '').replaceAll(RegExp(r'https?://\S+'), 'el enlace').trim();
    if (limpio.isEmpty) return;
    await callar();
    await _tts.speak(limpio);
  }

  // En Windows, stop() de flutter_tts cierra su reproductor para siempre y el siguiente speak() tumba la
  // app (acceso a memoria inválido). Para interrumpir se usa pause(), que lo deja usable.
  static Future<void> callar() async {
    if (!hablando) return;
    await _tts.pause();
    _cambio(false);
  }

  /// Solo el resumen inicial de una respuesta larga (sin bloques de código)
  static String resumenHablado(String t) {
    t = t.replaceAll(RegExp(r'```[\s\S]*?```'), '');
    if (t.length <= 450) return t;
    final primero = t.split(RegExp(r'\n\s*\n')).first;
    var corte = primero.length <= 450 ? primero : primero.substring(0, 450).replaceFirst(RegExp(r'[^.!?]*$'), '');
    if (corte.isEmpty) corte = primero.substring(0, 450);
    return '$corte Te dejo el detalle completo en pantalla.';
  }
}
