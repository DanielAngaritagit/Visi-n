// Voz de Visión: lee las respuestas en voz alta con las voces de Windows (Sabina en español).
// Las frases se encolan y se leen en orden; con Claude se empieza a hablar en cuanto llega la primera
// frase (Locutor), sin esperar la respuesta completa. En respuestas largas solo se lee el resumen inicial.
import 'package:flutter_tts/flutter_tts.dart';

class Voz {
  static final _tts = FlutterTts();
  static bool hablando = false;
  static void Function(bool)? alCambiar;
  static final _cola = <String>[];
  static bool _leyendo = false;
  static int _turno = 0; // cambia al callar: descarta lo que quedaba en la cola

  static Future<void> iniciar() async {
    await _tts.setLanguage('es-MX');
    await _tts.setSpeechRate(0.5);
    await _tts.awaitSpeakCompletion(true);
    // Prefiere una voz en español instalada en Windows
    final voces = (await _tts.getVoices as List?)?.cast<Map>() ?? [];
    final es = voces.where((v) => '${v['locale']}'.toLowerCase().startsWith('es')).toList();
    if (es.isNotEmpty) await _tts.setVoice({'name': '${es.first['name']}', 'locale': '${es.first['locale']}'});
  }

  static void _cambio(bool h) {
    if (hablando == h) return;
    hablando = h;
    alCambiar?.call(h);
  }

  static String _limpio(String t) =>
      t.replaceAll(RegExp(r'[*_#`>\[\]|]'), '').replaceAll(RegExp(r'https?://\S+'), 'el enlace').trim();

  /// Agrega una frase a la cola de lectura
  static void encolar(String frase) {
    final t = _limpio(frase);
    if (t.isEmpty) return;
    _cola.add(t);
    _leer();
  }

  static Future<void> _leer() async {
    if (_leyendo) return;
    _leyendo = true;
    final turno = _turno;
    _cambio(true);
    while (_cola.isNotEmpty && turno == _turno) {
      await _tts.speak(_cola.removeAt(0));
    }
    _leyendo = false;
    if (turno == _turno) _cambio(false);
  }

  /// Dice un texto completo (comandos): corta lo anterior y lee solo el resumen si es largo
  static Future<void> decir(String texto) async {
    await callar();
    encolar(resumenHablado(texto));
  }

  // En Windows, stop() de flutter_tts cierra su reproductor para siempre y el siguiente speak() tumba la
  // app (acceso a memoria inválido). Para interrumpir se usa pause(), que lo deja usable.
  static Future<void> callar() async {
    _turno++;
    _cola.clear();
    _leyendo = false;
    if (hablando) await _tts.pause();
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

/// Lee una respuesta de Claude mientras llega: frase a frase, solo el resumen inicial (se detiene en el
/// primer párrafo largo, en listas o títulos, en bloques de código o a los ~450 caracteres)
class Locutor {
  int _dicho = 0, _total = 0;
  bool _parado = false;

  void reiniciar() => _dicho = 0;

  void alimentar(String texto, {bool fin = false}) {
    while (!_parado) {
      final resto = texto.substring(_dicho.clamp(0, texto.length));
      final m = RegExp(r'^[\s\S]*?(?:[.!?…](?=\s)|\n)').firstMatch(resto);
      final frase = m?.group(0) ?? (fin && resto.trim().isNotEmpty ? resto : null);
      if (frase == null) return;
      final detalle = (RegExp(r'^\s*\n').hasMatch(resto) && _total >= 40) || RegExp(r'^\s*([-*#•]|\d+[.)])\s').hasMatch(resto);
      if (frase.contains('```') || (_total > 0 && (_total + frase.length > 450 || detalle))) {
        _parado = true;
        return;
      }
      _dicho += frase.length;
      if (frase.trim().isNotEmpty) {
        Voz.encolar(frase);
        _total += frase.length;
      }
    }
  }

  void terminar(String texto) {
    alimentar(texto, fin: true);
    if (_parado && texto.replaceAll(RegExp(r'```[\s\S]*?```'), '').length > _dicho + 60) {
      Voz.encolar('Te dejo el detalle completo en pantalla.');
    }
  }
}
