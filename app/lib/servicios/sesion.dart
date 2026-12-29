// Inicio de sesión con Google. Escritorio: flujo oficial para apps instaladas (navegador + dirección local
// temporal + PKCE). Android: selector de cuentas nativo. La sesión de Visión queda en el almacén seguro.
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:http/http.dart' as http;
import 'package:url_launcher/url_launcher.dart';

import '../config.dart';

class Sesion {
  static const _almacen = FlutterSecureStorage();
  static String? token;
  static String? email;
  static String? nombre; // tu nombre en Google, para saludarte

  static bool get activa => token != null;
  static Map<String, String> get cabeceras => {
        'Content-Type': 'application/json',
        if (token != null) 'Authorization': 'Bearer $token',
      };

  static Future<void> cargar() async {
    token = await _almacen.read(key: 'token');
    email = await _almacen.read(key: 'email');
    nombre = await _almacen.read(key: 'nombre');
  }

  static String _aleatorio(int bytes) {
    final r = Random.secure();
    return base64UrlEncode(List.generate(bytes, (_) => r.nextInt(256))).replaceAll('=', '');
  }

  static Future<void> iniciar() async {
    if (Platform.isAndroid) return _iniciarAndroid();
    if (googleDesktopClientId.isEmpty) {
      throw Exception('Esta copia de Visión se compiló sin el cliente de Google. Usa scripts\\compilar-escritorio.ps1.');
    }
    // 1. Google devuelve el código a una dirección local temporal
    final servidor = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final redirect = 'http://127.0.0.1:${servidor.port}';
    final verificador = _aleatorio(48);
    final desafio = base64UrlEncode(sha256.convert(ascii.encode(verificador)).bytes).replaceAll('=', '');
    final estado = _aleatorio(16);
    final url = Uri.https('accounts.google.com', '/o/oauth2/v2/auth', {
      'client_id': googleDesktopClientId,
      'redirect_uri': redirect,
      'response_type': 'code',
      'scope': 'openid email profile',
      'code_challenge': desafio,
      'code_challenge_method': 'S256',
      'state': estado,
      'prompt': 'select_account',
    });
    await launchUrl(url, mode: LaunchMode.externalApplication);

    late final String codigo;
    try {
      final peticion = await servidor.first.timeout(const Duration(minutes: 3));
      final q = peticion.uri.queryParameters;
      final ok = q['state'] == estado && q['code'] != null;
      peticion.response
        ..headers.contentType = ContentType.html
        ..write('<!doctype html><meta charset="utf-8"><body style="background:#07050a;color:#ede6f7;font-family:sans-serif;'
            'display:grid;place-items:center;height:100vh;margin:0"><h2>${ok ? 'Listo: ya puedes volver a VISIÓN.' : 'No se pudo iniciar sesión.'}</h2>');
      await peticion.response.close();
      if (!ok) throw Exception(q['error'] ?? 'Google no confirmó el inicio de sesión.');
      codigo = q['code']!;
    } finally {
      await servidor.close(force: true);
    }

    // 2. El código se cambia por el ID token de Google…
    final r = await http.post(Uri.parse('https://oauth2.googleapis.com/token'), body: {
      'code': codigo,
      'client_id': googleDesktopClientId,
      'client_secret': googleDesktopClientSecret,
      'code_verifier': verificador,
      'redirect_uri': redirect,
      'grant_type': 'authorization_code',
    });
    final idToken = (jsonDecode(r.body) as Map)['id_token'];
    if (r.statusCode != 200 || idToken == null) throw Exception('Google rechazó el inicio de sesión.');
    await _entrar(idToken as String);
  }

  // Android: el selector de cuentas de Google del propio celular (sin navegador). El ID token sale para el
  // cliente web (serverClientId), que la nube ya acepta; Google valida la app con el cliente Android de
  // Google Cloud (paquete + huella SHA-1 de la firma de Visión).
  static bool _googleListo = false;
  static Future<void> _iniciarAndroid() async {
    if (!_googleListo) {
      await GoogleSignIn.instance.initialize(serverClientId: googleWebClientId);
      _googleListo = true;
    }
    final cuenta = await GoogleSignIn.instance.authenticate();
    final idToken = cuenta.authentication.idToken;
    if (idToken == null) throw Exception('Google no entregó la identificación de tu cuenta.');
    await _entrar(idToken);
  }

  // 3. …y Visión en la nube verifica el ID token y entrega la sesión de la app
  static Future<void> _entrar(String idToken) async {
    final s = await http.post(Uri.parse('$nubeUrl/api/sesion'),
        headers: {'Content-Type': 'application/json'}, body: jsonEncode({'credential': idToken, 'app': true}));
    final j = jsonDecode(s.body) as Map;
    if (s.statusCode != 200) throw Exception(j['error'] ?? 'Visión no aceptó el inicio de sesión.');
    token = j['token'];
    email = j['email'];
    // El nombre viene en el mismo ID token (recién entregado por Google por HTTPS; solo se usa para saludar)
    try {
      final datos = jsonDecode(utf8.decode(base64Url.decode(base64Url.normalize(idToken.split('.')[1])))) as Map;
      nombre = datos['given_name'] as String?;
    } catch (_) {}
    await _almacen.write(key: 'token', value: token);
    await _almacen.write(key: 'email', value: email);
    await _almacen.write(key: 'nombre', value: nombre);
  }

  /// Tu nombre preferido (de los Ajustes de Visión) en vez del de Google; se recuerda para el próximo saludo
  static Future<void> usarNombre(String n) async {
    nombre = n;
    await _almacen.write(key: 'nombre', value: n);
  }

  /// La nube ya no reconoce la sesión (venció o se cerró desde otro lado): se olvida aquí sin llamar a la
  /// nube, para que el menú ofrezca «Iniciar sesión» de una vez
  static Future<void> vencio() async {
    token = null;
    email = null;
    await _almacen.delete(key: 'token');
    await _almacen.delete(key: 'email');
  }

  static Future<void> cerrar() async {
    if (token != null) {
      await http.delete(Uri.parse('$nubeUrl/api/sesion'), headers: cabeceras).catchError((_) => http.Response('', 500));
    }
    if (Platform.isAndroid && _googleListo) await GoogleSignIn.instance.signOut().catchError((_) {});
    token = null;
    email = null;
    nombre = null;
    await _almacen.deleteAll();
  }
}
