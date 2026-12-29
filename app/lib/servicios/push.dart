// Notificaciones push (Firebase Cloud Messaging), solo en Android: llegan aunque la app esté cerrada.
// El celular registra su token en la nube (al abrir, al iniciar sesión y cuando Firebase lo cambia).
// Tocar una notificación de alarma o temporizador abre Visión y la pone en el Reloj (Android no deja que una
// app cerrada abra el reloj por su cuenta). Sin google-services.json al compilar, simplemente no hay push.
import 'dart:io';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import 'nube.dart';

class Push {
  static bool _listo = false;

  /// alRecibir(datos, alAbrir): alAbrir = true si la abriste tocando la notificación; false si llegó con la app abierta.
  /// Devuelve null si quedó todo listo, o qué impide recibir notificaciones (para decírtelo).
  /// avisar: se llama si más adelante falla el registro (p. ej. Firebase renovó el token y la nube no lo aceptó)
  static Future<String?> iniciar(void Function(Map<String, dynamic> datos, bool alAbrir) alRecibir, {void Function(String problema)? avisar}) async {
    if (!Platform.isAndroid || _listo) return null;
    try {
      await Firebase.initializeApp();
    } catch (e) {
      return 'Las notificaciones no están activas: Firebase no arrancó ($e).';
    }
    _listo = true;
    final fm = FirebaseMessaging.instance;
    // Android 13+: pide permiso para mostrar notificaciones
    final permiso = await fm.requestPermission();
    if (permiso.authorizationStatus == AuthorizationStatus.denied) {
      return 'No me diste permiso para mostrar notificaciones: actívalo en Ajustes › Apps › VISIÓN › Notificaciones.';
    }
    final inicial = await fm.getInitialMessage(); // la app estaba cerrada y se abrió tocando una notificación
    if (inicial != null) alRecibir(_datos(inicial), true);
    FirebaseMessaging.onMessageOpenedApp.listen((m) => alRecibir(_datos(m), true));
    FirebaseMessaging.onMessage.listen((m) => alRecibir(_datos(m), false));
    // Si Firebase cambia el token y la nube no se entera, las notificaciones dejan de llegar sin ningún error
    fm.onTokenRefresh.listen((t) async {
      final problema = await Nube.registrarPush(t);
      if (problema != null) avisar?.call(problema);
    });
    return registrar();
  }

  /// Registra el token en la nube (al abrir y justo después de iniciar sesión). null si quedó registrado.
  static Future<String?> registrar() async {
    if (!_listo) return null;
    try {
      final token = await FirebaseMessaging.instance.getToken();
      if (token == null) return 'Firebase no entregó el registro de este celular para notificaciones.';
      return await Nube.registrarPush(token);
    } catch (e) {
      return 'No pude registrar este celular para notificaciones: $e';
    }
  }

  static Map<String, dynamic> _datos(RemoteMessage m) =>
      {...m.data, 'titulo': m.notification?.title ?? '', 'texto_aviso': m.notification?.body ?? ''};
}
