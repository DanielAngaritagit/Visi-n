// Voz de entrada.
// Windows (windows/runner/voz_windows.cpp):
// - dictado: se graba tu frase y la transcribe Whisper en este PC (sin internet; respeta la directiva de
//   privacidad que bloquea el dictado en línea de Microsoft)
// - «Hola Visión»: reconocedor de Windows solo con esas frases (también sin internet)
// Android: el reconocedor de voz de Google del celular (speech_to_text).
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:speech_to_text/speech_to_text.dart';
import 'package:url_launcher/url_launcher.dart';

import 'comandos.dart';

class Oido {
  static const _canal = MethodChannel('vision/voz');
  static const _eventos = EventChannel('vision/voz/eventos');
  static Stream<Map<String, dynamic>>? _flujo;
  static final _eventosAndroid = StreamController<Map<String, dynamic>>.broadcast();

  /// {tipo: parcial, texto} mientras dictas · {tipo: despertar} · {tipo: despertador_detenido} · {tipo: error, codigo}
  static Stream<Map<String, dynamic>> get eventos => Platform.isAndroid
      ? _eventosAndroid.stream
      : _flujo ??= _eventos.receiveBroadcastStream().map((e) => Map<String, dynamic>.from(e as Map)).asBroadcastStream();

  /// «Hola Visión» sin tocar nada (por ahora solo en el escritorio)
  static bool get tieneDespertador => Platform.isWindows;

  static final _whisper = '${Platform.environment['LOCALAPPDATA']}\\Vision\\whisper';

  /// Escucha una frase y la devuelve como texto ('' si no dijiste nada): graba hasta que te callas y la
  /// transcribe Whisper («small», búsqueda simple: ~0,5 s por frase con el procesador; con la tarjeta
  /// NVIDIA no es más rápido en frases cortas y la primera vez tarda ~20 s en cargar CUDA)
  static Future<String> dictar({void Function()? transcribiendo}) async {
    if (Platform.isAndroid) return _dictarAndroid(transcribiendo);
    final cli = File('$_whisper\\whisper-cli.exe'), modelo = File('$_whisper\\ggml-small-q5_1.bin');
    if (!cli.existsSync() || !modelo.existsSync()) {
      throw PlatformException(code: 'whisper', message: 'Falta Whisper en %LOCALAPPDATA%\\Vision\\whisper.');
    }
    final wav = await _canal.invokeMethod<String>('grabar') ?? '';
    if (wav.isEmpty) return '';
    transcribiendo?.call();
    // Pista de vocabulario: así escribe bien tus juegos y programas («Tenkaichi», «pgAdmin»…)
    final nombres = [..._vocabulario(), ...Comandos.juegos.map((g) => '${g['name']}').take(30)].join(', ');
    // Whisper procesa por defecto una ventana de 30 s; ajustarla al largo real del audio (50 por segundo,
    // más margen) la hace ~3 veces más rápida con la misma precisión
    final segundos = (File(wav).lengthSync() - 44) / 32000;
    final ventana = min(1500, (segundos * 50).ceil() + 64);
    final r = await Process.run(cli.path, [
      '-m', modelo.path, '-l', 'es', '-f', wav, '-nt', '-np', '--audio-ctx', '$ventana',
      '-t', '${min(8, Platform.numberOfProcessors)}', '--beam-size', '1', '--best-of', '1',
      '--prompt', 'Hola Visión. Abre YouTube, YouTube Music, Warzone, GTA 5, ventiladores, Claude. $nombres.',
    ], stdoutEncoding: utf8); // Whisper escribe en UTF-8 (sin esto: «Â¿QuÃ© hora es?»)
    File(wav).delete().ignore();
    return limpiarDictado('${r.stdout}');
  }

  /// Arregla lo que Whisper suele hacer mal: la frase repetida varias veces («abre GTA 5 abre GTA 5…»), frases que
  /// inventa con ruido o silencio y «Abrige T5» en vez de «abre GTA 5»
  static String limpiarDictado(String crudo) {
    var texto = crudo.replaceAll(RegExp(r'\s+'), ' ').trim();
    final repetida = RegExp(r'^(.{4,}?)(?:[\s,.;]+\1)+[.!?]?$', caseSensitive: false).firstMatch(texto);
    if (repetida != null) texto = repetida[1]!;
    texto = texto.replaceFirst(RegExp(r'^(?:abr[ie][gj]e|abre ?[gj]e)\s+(?:g? ?t ?e? ?a? ?)?(5|v|cinco)\b', caseSensitive: false), 'abre GTA 5');
    // Frases que Whisper «inventa» con ruido o silencio
    if (RegExp(r'^(gracias por ver|subt[ií]tulos|amara\.org|¡?suscr[ií]bete|\[.*\]|\(.*\))', caseSensitive: false).hasMatch(texto)) texto = '';
    return texto;
  }
  /// Tus palabras (artistas, nombres, apodos) en %LOCALAPPDATA%\Vision\vocabulario.txt, una por línea:
  /// así Whisper escribe «Feid» y no «Fred». Las líneas con # son comentarios.
  static List<String> _vocabulario() {
    final f = File('${Platform.environment['LOCALAPPDATA']}\\Vision\\vocabulario.txt');
    if (!f.existsSync()) {
      f.writeAsStringSync('# Palabras que Visión debe reconocer bien: artistas, nombres, apodos… una por línea.\n'
          '# Los cambios se notan en la siguiente frase que digas.\nFeid\n');
    }
    return f.readAsLinesSync().map((l) => l.trim()).where((l) => l.isNotEmpty && !l.startsWith('#')).take(40).toList();
  }

  // Android: reconocedor de Google. Termina solo cuando te callas (~2 s) y devuelve lo último que entendió.
  static final _stt = SpeechToText();
  static String? _idioma;
  static Completer<String>? _fin;
  static String _oido = '';
  static void Function()? _transcribiendo; // initialize guarda sus avisos solo la primera vez: leen este campo

  static Future<String> _dictarAndroid(void Function()? transcribiendo) async {
    _transcribiendo = transcribiendo;
    final listo = await _stt.initialize(
      onStatus: (s) {
        if (s == SpeechToText.doneStatus || s == SpeechToText.notListeningStatus) {
          _transcribiendo?.call();
          if (_fin?.isCompleted == false) _fin!.complete(_oido);
        }
      },
      // «no te entendí» o silencio: termina con lo que haya (normalmente nada)
      onError: (_) { if (_fin?.isCompleted == false) _fin!.complete(_oido); },
    );
    if (!listo) throw PlatformException(code: 'microfono', message: 'Sin permiso de micrófono o sin reconocedor de voz.');
    // Español: el del sistema si ya es español; si no, el primero en español que tenga el celular
    _idioma ??= await () async {
      final sistema = await _stt.systemLocale();
      if (sistema != null && sistema.localeId.startsWith('es')) return sistema.localeId;
      return (await _stt.locales()).where((l) => l.localeId.startsWith('es')).firstOrNull?.localeId;
    }();
    _oido = '';
    _fin = Completer<String>();
    await _stt.listen(
      onResult: (r) {
        _oido = r.recognizedWords;
        _eventosAndroid.add({'tipo': 'parcial', 'texto': _oido});
        if (r.finalResult && _fin?.isCompleted == false) _fin!.complete(_oido);
      },
      listenOptions: SpeechListenOptions(
        localeId: _idioma,
        partialResults: true,
        cancelOnError: true,
        pauseFor: const Duration(seconds: 2),
        listenFor: const Duration(seconds: 30),
        // Vocabulario (Android 13 o más nuevo): tus apps, juegos y palabras de Visión
        contextualPhrases: ['Hola Visión', 'YouTube Music', 'Warzone', 'ventiladores',
          ...Comandos.juegos.map((g) => '${g['name']}').take(20)],
      ),
    );
    return _fin!.future;
  }

  static Future<void> detener() => Platform.isAndroid ? _stt.stop() : _canal.invokeMethod('detener');
  static Future<void> despertador(bool activar) async {
    if (tieneDespertador) await _canal.invokeMethod('despertador', activar);
  }

  /// Explica un error del reconocedor y, si se arregla en Configuración, abre la página exacta
  static String explicar(Object error) {
    final codigo = error is PlatformException ? error.code : '';
    if (Platform.isAndroid) {
      return codigo == 'microfono'
          ? 'Necesito el micrófono para escucharte: permítelo cuando Android lo pida (o en Ajustes › Apps › VISIÓN › Permisos).'
          : 'No pude usar el reconocedor de voz: ${error is PlatformException ? error.message : error}';
    }
    switch (codigo) {
      case 'whisper':
        return 'Falta Whisper (el reconocedor sin internet) en %LOCALAPPDATA%\\Vision\\whisper. Avísame y lo instalo.';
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
