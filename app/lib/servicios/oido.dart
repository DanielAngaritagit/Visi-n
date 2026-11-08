// Voz de entrada en Windows (windows/runner/voz_windows.cpp):
// - dictado: se graba tu frase y la transcribe Whisper en este PC (sin internet; respeta la directiva de
//   privacidad que bloquea el dictado en línea de Microsoft)
// - «Hola Visión»: reconocedor de Windows solo con esas frases (también sin internet)
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';

import 'comandos.dart';

class Oido {
  static const _canal = MethodChannel('vision/voz');
  static const _eventos = EventChannel('vision/voz/eventos');
  static Stream<Map<String, dynamic>>? _flujo;

  /// {tipo: parcial, texto} mientras dictas · {tipo: despertar} · {tipo: despertador_detenido} · {tipo: error, codigo}
  static Stream<Map<String, dynamic>> get eventos =>
      _flujo ??= _eventos.receiveBroadcastStream().map((e) => Map<String, dynamic>.from(e as Map)).asBroadcastStream();

  static final _whisper = '${Platform.environment['LOCALAPPDATA']}\\Vision\\whisper';

  /// Escucha una frase y la devuelve como texto ('' si no dijiste nada): graba hasta que te callas y la
  /// transcribe Whisper («small», búsqueda simple: ~0,5 s por frase con el procesador; con la tarjeta
  /// NVIDIA no es más rápido en frases cortas y la primera vez tarda ~20 s en cargar CUDA)
  static Future<String> dictar({void Function()? transcribiendo}) async {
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
      '--prompt', 'Hola Visión. Abre YouTube, YouTube Music, Warzone, ventiladores, Claude. $nombres.',
    ], stdoutEncoding: utf8); // Whisper escribe en UTF-8 (sin esto: «Â¿QuÃ© hora es?»)
    File(wav).delete().ignore();
    var texto = '${r.stdout}'.replaceAll(RegExp(r'\s+'), ' ').trim();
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

  static Future<void> detener() => _canal.invokeMethod('detener');
  static Future<void> despertador(bool activar) => _canal.invokeMethod('despertador', activar);

  /// Explica un error del reconocedor y, si se arregla en Configuración, abre la página exacta
  static String explicar(Object error) {
    final codigo = error is PlatformException ? error.code : '';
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
