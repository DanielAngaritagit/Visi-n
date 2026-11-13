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

  /// alRecibir(datos, alAbrir): alAbrir = true si la abriste tocando la notificación; false si llegó con la app abierta
  static Future<void> iniciar(void Function(Map<String, dynamic> datos, bool alAbrir) alRecibir) async {
    if (!Platform.isAndroid || _listo) return;
    try {
      await Firebase.initializeApp();
    } catch (_) {
      return; // compilada sin Firebase
    }
    _listo = true;
    final fm = FirebaseMessaging.instance;
    await fm.requestPermission(); // Android 13+: pide permiso para mostrar notificaciones
    final inicial = await fm.getInitialMessage(); // la app estaba cerrada y se abrió tocando una notificación
    if (inicial != null) alRecibir(_datos(inicial), true);
    FirebaseMessaging.onMessageOpenedApp.listen((m) => alRecibir(_datos(m), true));
    FirebaseMessaging.onMessage.listen((m) => alRecibir(_datos(m), false));
    fm.onTokenRefresh.listen(Nube.registrarPush);
    await registrar();
  }

  /// Vuelve a registrar el token (p. ej. justo después de iniciar sesión)
  static Future<void> registrar() async {
    if (!_listo) return;
    final token = await FirebaseMessaging.instance.getToken();
    if (token != null) await Nube.registrarPush(token);
  }

  static Map<String, dynamic> _datos(RemoteMessage m) =>
      {...m.data, 'titulo': m.notification?.title ?? '', 'texto_aviso': m.notification?.body ?? ''};
}
