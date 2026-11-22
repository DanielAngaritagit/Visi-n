// Voz de Visión: lee las respuestas en voz alta. Con Piper (voz neuronal, sin internet, en
// %LOCALAPPDATA%\Vision\piper) suena natural; si no está o falla, usa las voces de Windows.
// Las frases se encolan y se leen en orden; con Claude se empieza a hablar en cuanto llega la primera
// frase (Locutor), sin esperar la respuesta completa. En respuestas largas solo se lee el resumen inicial.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_tts/flutter_tts.dart';

class Voz {
  static final _tts = FlutterTts();
  static const _canal = MethodChannel('vision/voz'); // reproducir / parar (windows/runner/voz_windows.cpp)
  static bool hablando = false;
  static void Function(bool)? alCambiar;
  static final _cola = <_Frase>[];
  static bool _leyendo = false, _conTts = false;
  static int _turno = 0; // cambia al callar: descarta lo que quedaba en la cola

  static Future<void> iniciar() async {
    // Español latino aunque no se encuentre una voz concreta (Google en Android lo trae como es-US)
    await _tts.setLanguage(Platform.isAndroid ? 'es-US' : 'es-MX');
    await _tts.setSpeechRate(0.5);
    await _tts.awaitSpeakCompletion(true);
    final voz = vozNeutra((await _tts.getVoices as List?)?.cast<Map>() ?? []);
    if (voz != null) await _tts.setVoice({'name': '${voz['name']}', 'locale': '${voz['locale']}'});
    await _Piper.iniciar();
  }

  /// La voz del sistema con el acento más neutro: español de EE. UU., latinoamericano o de México (nunca la
  /// primera de la lista, que podía ser de España). Femenina si se conoce, instalada y sin internet.
  static Map? vozNeutra(List<Map> voces) {
    const femeninas = ['es-us-x-sfb-local', 'es-us-language', 'sabina'];
    const acentos = ['es-us', 'es-419', 'es-mx'];
    int puesto(Map v) {
      final nombre = '${v['name']}'.toLowerCase();
      final acento = acentos.indexOf('${v['locale']}'.toLowerCase().replaceAll('_', '-'));
      if (acento < 0 || '${v['features']}'.contains('notInstalled')) return -1;
      final conocida = femeninas.indexWhere(nombre.contains);
      return (v['network_required'] == '1' ? 100 : 0) + (conocida < 0 ? 10 + acento : conocida);
    }

    Map? mejor;
    for (final v in voces) {
      final p = puesto(v);
      if (p >= 0 && (mejor == null || p < puesto(mejor))) mejor = v;
    }
    return mejor;
  }

  /// Cierra Piper al salir de Visión
  static void cerrar() => _Piper.cerrar();

  static void _cambio(bool h) {
    if (hablando == h) return;
    hablando = h;
    alCambiar?.call(h);
  }

  static String _limpio(String t) =>
      t.replaceAll(RegExp(r'[*_#`>\[\]|]'), '').replaceAll(RegExp(r'https?://\S+'), 'el enlace').trim();

  /// Agrega una frase a la cola de lectura (Piper empieza a generarla ya, mientras suena la anterior)
  static void encolar(String frase) {
    final t = _limpio(frase);
    if (t.isEmpty) return;
    _cola.add(_Frase(t, _Piper.sintetizar(t)));
    _leer();
  }

  static Future<void> _leer() async {
    if (_leyendo) return;
    _leyendo = true;
    final turno = _turno;
    _cambio(true);
    while (_cola.isNotEmpty && turno == _turno) {
      final f = _cola.removeAt(0);
      final wav = await f.wav;
      if (turno != _turno) {
        _borrar(wav);
        break;
      }
      if (wav != null) {
        await _canal.invokeMethod('reproducir', wav);
        _borrar(wav);
      } else {
        _conTts = true;
        await _tts.speak(f.texto);
      }
    }
    if (turno == _turno) {
      _leyendo = false;
      _cambio(false);
    }
  }

  static void _borrar(String? wav) {
    if (wav != null) File(wav).delete().ignore();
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
    for (final f in _cola) {
      f.wav.then(_borrar);
    }
    _cola.clear();
    _leyendo = false;
    if (hablando) {
      if (Platform.isWindows) await _canal.invokeMethod('parar');
      // En Android stop() funciona bien (el problema de stop() es solo del plugin en Windows)
      if (_conTts) await (Platform.isAndroid ? _tts.stop() : _tts.pause());
    }
    _conTts = false;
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

class _Frase {
  _Frase(this.texto, this.wav);
  final String texto;
  final Future<String?> wav; // null: se lee con la voz de Windows
}

/// Piper queda abierto con la voz cargada: recibe una frase por línea y responde con la ruta del WAV
class _Piper {
  static final _dir = '${Platform.environment['LOCALAPPDATA']}\\Vision\\piper';
  // Voz elegida en voz.txt (p. ej. «es_MX-ald-medium»); si no, la primera instalada de esta lista
  static const _preferidas = ['es_MX-claude-high', 'es_MX-ald-medium', 'es_AR-daniela-high'];
  // Las mexicanas (acento neutro) hablan pausado: un poco más ágiles (menos es más rápido; 1 = como vienen)
  static const _ritmoNeutras = '0.88';
  static Process? _proceso;
  static final _esperando = <Completer<String?>>[];

  static Future<void> iniciar() async {
    if (!Platform.isWindows) return;
    final exe = File('$_dir\\piper.exe');
    if (!exe.existsSync()) return;
    final elegida = File('$_dir\\voz.txt');
    final nombres = [if (elegida.existsSync()) elegida.readAsStringSync().trim(), ..._preferidas];
    final modelo = nombres.map((n) => '$_dir\\$n.onnx').where((m) => File(m).existsSync()).firstOrNull;
    if (modelo == null) return;
    final salida = Directory('${Directory.systemTemp.path}\\vision-voz')..createSync(recursive: true);
    try {
      final p = await Process.start(
          exe.path,
          ['-m', modelo, '--output_dir', salida.path, '--sentence_silence', '0.1',
            if (modelo.contains('es_MX')) ...['--length_scale', _ritmoNeutras]],
          workingDirectory: _dir);
      p.stdin.encoding = utf8; // tildes y eñes
      p.stdout.transform(utf8.decoder).transform(const LineSplitter()).listen((linea) {
        if (linea.trim().toLowerCase().endsWith('.wav') && _esperando.isNotEmpty) _esperando.removeAt(0).complete(linea.trim());
      });
      p.stderr.drain<void>();
      p.exitCode.then((_) {
        // Si Piper se cae, lo pendiente y lo que venga se lee con la voz de Windows
        _proceso = null;
        for (final c in _esperando) {
          c.complete(null);
        }
        _esperando.clear();
      });
      _proceso = p;
    } catch (_) {}
  }

  static Future<String?> sintetizar(String texto) {
    final p = _proceso;
    if (p == null) return Future.value(null);
    final c = Completer<String?>();
    _esperando.add(c);
    p.stdin.writeln(texto.replaceAll(RegExp(r'\s+'), ' '));
    // Trabado: se cierra (si no, los WAV siguientes llegarían desfasados) y sigue la voz de Windows
    return c.future.timeout(const Duration(seconds: 20), onTimeout: () {
      cerrar();
      return null;
    });
  }

  static void cerrar() => _proceso?.kill();
}
