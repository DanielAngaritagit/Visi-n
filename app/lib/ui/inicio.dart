// Pantalla principal de Visión (escritorio y celular): estado del motor (tu PC) y de la nube, el orbe, la
// conversación (respuestas de Claude en vivo) y la barra para escribir. Recibe órdenes de tus otros dispositivos.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:launch_at_startup/launch_at_startup.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:window_manager/window_manager.dart';

import '../servicios/celular.dart';
import '../servicios/comandos.dart';
import '../servicios/motor.dart';
import '../servicios/nube.dart';
import '../servicios/oido.dart';
import '../servicios/push.dart';
import '../servicios/sesion.dart';
import '../servicios/voz.dart';
import 'biblioteca.dart';
import 'orbe.dart';
import 'tema.dart';

class Mensaje {
  final bool mio;
  String texto;
  String? etiqueta;
  bool sistema;
  final Uint8List? imagen; // la foto que mandaste («¿qué es esto?»)
  Mensaje(this.texto, {this.mio = false, this.etiqueta, this.sistema = false, this.imagen});
}

class Inicio extends StatefulWidget {
  const Inicio({super.key});
  /// Lo llaman la tecla Copilot y el ícono de la bandeja: muestra Visión lista para escribir/escuchar
  static void Function()? activar;
  @override
  State<Inicio> createState() => _InicioState();
}

class _InicioState extends State<Inicio> with WidgetsBindingObserver {
  // A la vista o en segundo plano: la nube lo usa para decidir entre orden directa o notificación
  @override
  void didChangeAppLifecycleState(AppLifecycleState estado) => Nube.estado(estado == AppLifecycleState.resumed);

  final _entrada = TextEditingController();
  final _foco = FocusNode();
  final _scroll = ScrollController();
  final _mensajes = <Mensaje>[];
  Estado _estado = Estado.reposo;
  bool _motor = false, _ocupado = false, _profundo = false, _alArrancar = false, _escuchando = false, _despertador = false;
  String _host = '';
  Uint8List? _foto; // foto lista para preguntar por ella
  List<Dispositivo> _dispositivos = [];
  final _subs = <StreamSubscription>[];
  Timer? _reloj;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    Inicio.activar = _activar;
    Comandos.abrirBiblioteca = _abrirBiblioteca;
    Voz.alCambiar = (h) => setState(() => _estado = h ? Estado.hablando : (_ocupado ? Estado.pensando : Estado.reposo));
    _subs.add(Nube.dispositivos.stream.listen((l) => setState(() => _dispositivos = l)));
    _subs.add(Nube.ordenes.stream.listen(_orden));
    _subs.add(Oido.eventos.listen(_eventoVoz));
    // Escritorio: avisos del motor (mantener X en el control abre o cierra la biblioteca de la app, no la de la web)
    if (!_celular) _subs.add(Motor.eventos().listen(_eventoMotor));
    _revisarMotor();
    // En el celular el estado del PC llega por la nube: se consulta con menos frecuencia
    _reloj = Timer.periodic(Duration(seconds: _celular ? 30 : 15), (_) => _revisarMotor());
    Nube.conectar(_celular ? 'android' : 'escritorio');
    // El nombre de tus Ajustes («Daniel») para los próximos saludos, igual en el celular y en el PC
    // Si la sesión venció se dice claro (y el menú ofrece «Iniciar sesión»), en vez de errores 401 sueltos
    final revision = Nube.revisarSesion().then((r) async {
      final (vigente, n) = r;
      if (!vigente) {
        Nube.desconectar();
        await Sesion.vencio();
        if (mounted) {
          setState(() => _dispositivos = []);
          _sistema('🔑 Tu sesión en la nube venció. Toca ⋮ › Iniciar sesión para volver a conectar tus dispositivos y las notificaciones.');
        }
      } else if (n != null && n != Sesion.nombre) {
        Sesion.usarNombre(n);
      }
    });
    if (_celular) {
      Celular.cargarApps();
      // Después de revisar la sesión: con la sesión vencida no hay a quién registrar (ya se avisó arriba)
      revision.then((_) => Push.iniciar(_notificacion, avisar: (p) { if (mounted) _sistema('🔔 $p'); }))
          .then((problema) { if (problema != null && mounted) _sistema('🔔 $problema'); });
    } else {
      launchAtStartup.isEnabled().then((v) => setState(() => _alArrancar = v));
      try {
        if (_ajustes.existsSync() && (jsonDecode(_ajustes.readAsStringSync()) as Map)['despertador'] == true) {
          _cambiarDespertador(true, avisar: false);
        }
      } catch (_) {}
    }
    final hola = 'Hola${Sesion.nombre != null ? ', ${Sesion.nombre}' : ''}.';
    _sistema(switch ((Sesion.activa, _celular)) {
      (true, false) => '$hola Escríbeme, di «Hola Visión» o pulsa la tecla Copilot.',
      (false, false) => 'Hola. Funciono con el motor de este PC; inicia sesión (arriba a la derecha) para conectar tus otros dispositivos.',
      (true, true) => '$hola Toca el micrófono o escríbeme. Abro tus apps, pongo música y llego a tu PC.',
      (false, true) => 'Hola. Inicia sesión con Google (menú ⋮ arriba a la derecha) para conectarte con tu PC y tu cerebro.',
    });
  }

  static final _celular = Platform.isAndroid;

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    for (final s in _subs) s.cancel();
    _reloj?.cancel();
    super.dispose();
  }

  Future<void> _revisarMotor() async {
    final e = await Motor.estado();
    if (!mounted) return;
    final antes = _motor;
    setState(() { _motor = e != null; _host = e?['host'] ?? ''; });
    if (_motor && Comandos.juegos.isEmpty) Comandos.cargarJuegos();
    if (_motor && !antes) _despertarClaude();
  }

  // Claude se apaga tras 10 min sin uso para liberar memoria; se despierta al abrir Visión y al empezar a
  // hablar, así arranca mientras dictas en vez de después
  DateTime _ultimoDespertar = DateTime(2000);
  void _despertarClaude() {
    if (!_motor || DateTime.now().difference(_ultimoDespertar).inSeconds < 30) return;
    _ultimoDespertar = DateTime.now();
    Motor.post('/warm').catchError((_) => <String, dynamic>{});
  }

  /// Tecla Copilot, «Hola Visión» o la bandeja: Visión aparece y empieza a escuchar
  Future<void> _activar() async {
    _despertarClaude();
    if (!_celular) {
      await windowManager.show();
      await windowManager.focus();
      _foco.requestFocus();
    }
    if (!_ocupado && !_escuchando) _escuchar();
  }

  void _eventoVoz(Map<String, dynamic> e) {
    switch (e['tipo']) {
      case 'parcial':
        if (_escuchando) setState(() => _entrada.text = e['texto'] ?? '');
      case 'hablando':
        if (_escuchando) setState(() => _entrada.text = 'Te escucho…');
      case 'despertar' || 'atajo': // «Hola Visión» o la tecla Copilot
        _activar();
      case 'callar': // «cállate», «silencio», «basta»… mientras habla
        if (Voz.hablando) Voz.callar();
      case 'despertador_detenido':
        // Windows cortó la escucha (p. ej. otro programa tomó el micrófono): se reactiva
        if (_despertador && !_escuchando) Future.delayed(const Duration(seconds: 2), () => Oido.despertador(true));
      case 'error':
        setState(() => _despertador = false);
        _sistema(Oido.explicar(Exception(e['codigo'])));
    }
  }

  /// Dictado: escucha una frase (lo que vas diciendo aparece en el campo) y la envía al terminar
  Future<void> _escuchar() async {
    if (_escuchando) { await Oido.detener(); return; }
    _despertarClaude();
    await Voz.callar();
    if (_despertador) await Oido.despertador(false); // el micrófono para el dictado
    setState(() { _escuchando = true; _estado = Estado.escuchando; _entrada.clear(); });
    try {
      for (var intento = 0; intento < 2; intento++) {
        var desde = DateTime.now();
        final texto = await Oido.dictar(transcribiendo: () {
          desde = DateTime.now();
          setState(() { _escuchando = false; _estado = Estado.pensando; });
        });
        final oido = DateTime.now().difference(desde).inMilliseconds / 1000;
        setState(() { _escuchando = false; _estado = Estado.reposo; });
        if (texto.trim().isEmpty) return;
        if (!_soloSaludo(texto)) { await _enviar(texto, 'voz a texto ${oido.toStringAsFixed(1)} s'); return; }
        if (intento > 0) return;
        // Solo dijiste «Hola Visión»: contesta y vuelve a escuchar, sin mandárselo a Claude
        await Voz.decir('Dime.');
        while (Voz.hablando) { await Future.delayed(const Duration(milliseconds: 100)); }
        setState(() { _escuchando = true; _estado = Estado.escuchando; });
      }
    } catch (e) {
      setState(() { _escuchando = false; _estado = Estado.reposo; });
      _sistema(Oido.explicar(e));
    } finally {
      if (_despertador) Oido.despertador(true);
    }
  }

  bool _soloSaludo(String t) =>
      stripWake(norm(t).replaceAll(RegExp(r'[¿?¡!.,:;]'), ' ').replaceAll(RegExp(r'\s+'), ' ').trim()).isEmpty;

  // «Escuchar «Hola Visión»» se recuerda entre aperturas (%LOCALAPPDATA%\Vision\ajustes.json)
  static final _ajustes = File('${Platform.environment['LOCALAPPDATA']}\\Vision\\ajustes.json');

  Future<void> _cambiarDespertador(bool v, {bool avisar = true}) async {
    setState(() => _despertador = v);
    await Oido.despertador(v);
    try {
      _ajustes.writeAsStringSync(jsonEncode({'despertador': v}));
    } catch (_) {}
    if (avisar) {
      _sistema(v
          ? 'Te escucho: di «Hola Visión» cuando me necesites, o «cállate» para interrumpirme (sin internet).'
          : 'Dejé de escuchar «Hola Visión».');
    }
  }

  void _sistema(String t) => _agregar(Mensaje(t, sistema: true));
  // Si el historial deja de guardarse en la nube se avisa una vez (no en cada mensaje), y otra vez si vuelve a fallar
  bool _historialAvisado = false;
  void _falloHistorial(String? problema) {
    if (problema == null) {
      _historialAvisado = false;
    } else if (!_historialAvisado && mounted) {
      _historialAvisado = true;
      _sistema('⚠️ No pude guardar la conversación en la nube ($problema). Tus otros dispositivos no la verán.');
    }
  }
  void _agregar(Mensaje m) {
    setState(() => _mensajes.add(m));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
    });
  }

  // Notificaciones push: alarmas o temporizadores pedidos desde el PC (al tocarlas se ponen en el Reloj) y
  // avisos («🌡️ El PC se calentó»). Si llegan con la app abierta, se muestran en la conversación.
  void _notificacion(Map<String, dynamic> d, bool alAbrir) {
    final accion = d['accion'];
    // El resumen de las 7 a. m.: al tocarlo, Visión lo lee completo
    if (accion == 'resumen') {
      alAbrir ? _enviar('buenos días') : _sistema('${d['titulo']} — ${d['texto_aviso']}'); // con la app abierta, en la conversación
      return;
    }
    // La revisión semanal del domingo: al tocarla, Visión la lee completa
    if (accion == 'semana') {
      alAbrir ? _enviar('revisión semanal') : _sistema('${d['titulo']} — ${d['texto_aviso']}');
      return;
    }
    // Vigilancia: juegos gratis nuevos (al tocarla, Visión dice cuáles hay) y rebajas o fallos (abre el enlace)
    if (accion == 'gratis' && alAbrir) {
      _enviar('qué juegos gratis hay');
      return;
    }
    final enlace = '${d['url'] ?? ''}';
    if (accion == 'url' && alAbrir && enlace.startsWith('https://')) {
      launchUrl(Uri.parse(enlace), mode: LaunchMode.externalApplication);
      return;
    }
    if (accion == 'alarma' || accion == 'temporizador') {
      final datos = {
        'texto': d['texto'] ?? 'Visión',
        if (accion == 'alarma') ...{'hora': int.tryParse('${d['hora']}') ?? 0, 'minuto': int.tryParse('${d['minuto']}') ?? 0},
        if (accion == 'temporizador') 'segundos': int.tryParse('${d['segundos']}') ?? 60,
      };
      (accion == 'alarma' ? Celular.alarma(datos) : Celular.temporizador(datos))
          .then((ok) => _sistema(ok ? '⏰ ${d['titulo']}: listo en tu reloj.' : 'No pude usar el reloj del celular.'));
      return;
    }
    final titulo = '${d['titulo'] ?? ''}', texto = '${d['texto_aviso'] ?? ''}';
    if (titulo.isNotEmpty || texto.isNotEmpty) _sistema([titulo, texto].where((x) => x.isNotEmpty).join(' — '));
  }

  // Órdenes que llegan de tus otros dispositivos por la central
  void _orden((Map<String, dynamic>, String) o) {
    final (orden, de) = o;
    final texto = orden['texto'] as String?;
    switch (orden['accion']) {
      case 'decir':
        if (texto != null) { _agregar(Mensaje(texto, etiqueta: 'desde $de')); Voz.decir(texto); }
      case 'mostrar' || 'notificar':
        if (texto != null) { _agregar(Mensaje(texto, etiqueta: 'desde $de')); _activar(); }
      case 'abrir':
        final url = orden['url'] as String?;
        if (url != null) {
          launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
          _sistema('$de abrió $url en este ${_celular ? 'celular' : 'PC'}.');
        }
      case 'escuchar':
        _activar();
      case 'alarma' || 'temporizador': // pedidas desde el PC: van al Reloj de este celular
        if (_celular) {
          (orden['accion'] == 'alarma' ? Celular.alarma(orden) : Celular.temporizador(orden))
              .then((ok) => _sistema(ok ? '⏰ $de puso ${orden['accion'] == 'alarma' ? 'una alarma' : 'un temporizador'} en tu reloj.' : 'No pude usar el reloj del celular.'));
        }
    }
  }

  Future<void> _eventoMotor(Map<String, dynamic> d) async {
    if (!mounted) return;
    if (d['tipo'] == 'biblioteca') {
      if (_bibliotecaAbierta) {
        Navigator.of(context).popUntil((r) => r.isFirst);
        return;
      }
      await windowManager.show(); // estaba en la bandeja o detrás de un juego
      await windowManager.focus();
      _abrirBiblioteca();
    } else if (d['tipo'] == 'aviso' && '${d['texto'] ?? ''}'.isNotEmpty) {
      final texto = '${d['texto']}';
      _sistema(texto);
      Voz.decir(texto.replaceFirst(RegExp(r'^\S+\s'), '')); // sin el emoji del comienzo
    }
  }

  // Biblioteca de juegos: lo que elijas allí llega como una orden normal («abre X en el pc»)
  bool _bibliotecaAbierta = false;
  Future<void> _abrirBiblioteca() async {
    if (_bibliotecaAbierta) return;
    _bibliotecaAbierta = true;
    final orden = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => const Biblioteca()));
    _bibliotecaAbierta = false;
    if (orden != null && mounted) {
      // Si Visión aún termina de responder («Tu biblioteca…»), se espera un momento
      for (var i = 0; _ocupado && i < 20; i++) { await Future.delayed(const Duration(milliseconds: 250)); }
      _enviar(orden, '🎮 Biblioteca');
    }
  }

  static final _pesado = RegExp(r'\b(analiza|analisis|compara|comparativa|redacta|escribe|elabora|disena|programa|codigo|script|plan|'
      r'estrategia|informe|ensayo|paso a paso|a fondo|en profundidad|detallad[oa]|en detalle|pros y contras|ventajas y desventajas|'
      r'optimiza|corrige|depura|investiga|investigacion)\b');

  // Fotos grandes (o capturas de varias pantallas): a máximo 1280 px de ancho, para que suban rápido y quepan
  // en el límite de la nube. Las que ya son pequeñas pasan tal cual.
  Future<Uint8List> _reducir(Uint8List bytes) async {
    final img = (await (await ui.instantiateImageCodec(bytes)).getNextFrame()).image;
    final ancho = img.width;
    img.dispose();
    if (ancho <= 1600 && bytes.length <= 3 * 1024 * 1024) return bytes;
    final chica = (await (await ui.instantiateImageCodec(bytes, targetWidth: ancho > 1280 ? 1280 : ancho)).getNextFrame()).image;
    final png = await chica.toByteData(format: ui.ImageByteFormat.png);
    chica.dispose();
    if (png == null) throw Exception('no pude reducir la imagen');
    return png.buffer.asUint8List();
  }

  // Escritorio: captura de la pantalla (Visión se esconde un momento para no salir en ella) o una imagen del PC
  Future<void> _elegirFotoPC() async {
    final opcion = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Tema.panel2,
      showDragHandle: true,
      builder: (c) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(leading: const Icon(Icons.screenshot_monitor_outlined, color: Tema.acento), title: const Text('Captura de la pantalla'),
              subtitle: const Text('Me escondo un momento y miro lo que tienes abierto'), onTap: () => Navigator.pop(c, 'pantalla')),
          ListTile(leading: const Icon(Icons.image_outlined, color: Tema.tenue), title: const Text('Elegir una imagen del PC'),
              onTap: () => Navigator.pop(c, 'archivo')),
          const SizedBox(height: 8),
        ]),
      ),
    );
    if (opcion == null) return;
    try {
      Uint8List bytes;
      if (opcion == 'pantalla') {
        await windowManager.hide();
        await Future.delayed(const Duration(milliseconds: 400)); // que la ventana alcance a desaparecer
        try {
          bytes = await Motor.capturaPantalla();
        } finally {
          await windowManager.show();
          await windowManager.focus();
        }
      } else {
        final f = await ImagePicker().pickImage(source: ImageSource.gallery);
        if (f == null) return;
        bytes = await f.readAsBytes();
      }
      bytes = await _reducir(bytes);
      setState(() => _foto = bytes);
      _sistema('${opcion == 'pantalla' ? '🖥️ Captura lista' : '🖼️ Imagen lista'}. Pregúntame por ella (escribe o di «Hola Visión»), o toca enviar y te digo qué veo.');
    } catch (e) {
      final causa = '$e'.replaceFirst('Exception: ', '');
      _sistema(opcion == 'pantalla'
          ? 'No pude tomar la captura: ${causa.contains('Connection') || causa.contains('SocketException') ? 'el motor de Visión no está encendido' : causa}.'
          : 'No pude abrir la imagen: $causa');
    }
  }

  // Cámara o galería; la foto queda lista y se manda con lo siguiente que escribas o digas
  Future<void> _elegirFoto() async {
    if (!_celular) return _elegirFotoPC();
    final origen = await showModalBottomSheet<ImageSource>(
      context: context,
      backgroundColor: Tema.panel2,
      showDragHandle: true,
      builder: (c) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(leading: const Icon(Icons.photo_camera_outlined, color: Tema.acento), title: const Text('Tomar foto'),
              onTap: () => Navigator.pop(c, ImageSource.camera)),
          ListTile(leading: const Icon(Icons.photo_library_outlined, color: Tema.tenue), title: const Text('Elegir de la galería'),
              onTap: () => Navigator.pop(c, ImageSource.gallery)),
          const SizedBox(height: 8),
        ]),
      ),
    );
    if (origen == null) return;
    try {
      // Reducida (~1280 px, JPEG): todavía se lee bien el texto y sube y se procesa más rápido
      final f = await ImagePicker().pickImage(source: origen, maxWidth: 1280, maxHeight: 1280, imageQuality: 72);
      if (f == null) return;
      final bytes = await f.readAsBytes();
      setState(() => _foto = bytes);
      _sistema('📷 Foto lista. Pregúntame por ella (escribe o toca el micrófono), o toca enviar y te digo qué veo.');
    } catch (e) {
      _sistema('No pude abrir la ${origen == ImageSource.camera ? 'cámara' : 'galería'}: ${'$e'.replaceFirst('Exception: ', '')}');
    }
  }

  Future<void> _preguntarPorFoto(Uint8List foto, String texto, String? etiqueta) async {
    _agregar(Mensaje(texto.isEmpty ? '📷' : texto, mio: true, etiqueta: etiqueta, imagen: foto));
    setState(() { _foto = null; _ocupado = true; _estado = Estado.pensando; });
    final inicio = DateTime.now();
    final burbuja = Mensaje('👀 Mirando la foto…');
    _agregar(burbuja); // para que se note que está trabajando
    try {
      final (respuesta, quien) = await Nube.mirar(foto, texto.isEmpty ? '¿Qué ves en esta imagen? Dime lo importante.' : texto);
      final segundos = DateTime.now().difference(inicio).inMilliseconds / 1000;
      setState(() {
        burbuja.texto = respuesta;
        burbuja.etiqueta = '$quien · foto · ${segundos.toStringAsFixed(1)} s';
      });
      Voz.decir(respuesta);
      Nube.guardarHistorial('📷 ${texto.isEmpty ? '(foto)' : texto}', respuesta, '$quien · foto').then(_falloHistorial);
    } catch (e) {
      setState(() => _mensajes.remove(burbuja));
      _sistema('$e'.replaceFirst('Exception: ', ''));
    } finally {
      setState(() { _ocupado = false; if (!Voz.hablando) _estado = Estado.reposo; });
    }
  }

  Future<void> _enviar([String? t, String? etiqueta]) async {
    final texto = (t ?? _entrada.text).trim();
    if ((texto.isEmpty && _foto == null) || _ocupado) return;
    _entrada.clear();
    await Voz.callar();
    if (_foto != null) return _preguntarPorFoto(_foto!, texto, etiqueta);
    _agregar(Mensaje(texto, mio: true, etiqueta: etiqueta));
    setState(() { _ocupado = true; _estado = Estado.pensando; });
    final inicio = DateTime.now();
    try {
      // 1. Comandos (juegos, programas, ventiladores, música…)
      final respuesta = await Comandos.resolver(texto);
      if (respuesta != null) {
        if (respuesta.isNotEmpty) { _agregar(Mensaje(respuesta)); Voz.decir(respuesta); }
        return;
      }
      // 2. Con el PC apagado (o sin motor): Gemini con la copia de tu cerebro en la nube
      if (!_motor) {
        if (!Sesion.activa) {
          throw Exception(_celular
              ? 'Inicia sesión con Google (menú ⋮) para hablar con Claude en tu PC.'
              : 'El motor de este PC no responde. Arranca solo con Windows; si acabas de encender el equipo, espera unos segundos.');
        }
        final (respuesta, origen) = await Nube.preguntarCerebro(texto, norm(texto));
        final segundos = DateTime.now().difference(inicio).inMilliseconds / 1000;
        _agregar(Mensaje(respuesta, etiqueta: '$origen · ${segundos.toStringAsFixed(1)} s'));
        Voz.decir(respuesta);
        Nube.guardarHistorial(texto, respuesta, origen).then(_falloHistorial);
        return;
      }
      // 3. Claude en vivo por el motor de tu PC
      final burbuja = Mensaje('…');
      _agregar(burbuja);
      var final_ = '';
      double? primera;
      final locutor = Locutor(); // empieza a hablar con la primera frase, sin esperar el resto
      // Lo que pide pensar (analizar, planear, programar…) o es largo usa el razonamiento completo, como en la web
      final profundo = _profundo || texto.length > 240 || _pesado.hasMatch(norm(texto));
      await for (final parte in Motor.chat(texto, profundo: profundo)) {
        if (parte == null) { locutor.reiniciar(); setState(() => burbuja.texto = '…'); continue; }
        if (parte.startsWith('\u0000')) { final_ = parte.substring(1); continue; }
        primera ??= DateTime.now().difference(inicio).inMilliseconds / 1000;
        locutor.alimentar(parte);
        setState(() => burbuja.texto = parte);
        if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
      }
      final segundos = DateTime.now().difference(inicio).inMilliseconds / 1000;
      final origen = 'Claude Code${profundo ? ' · profundo' : ''}';
      setState(() {
        burbuja.texto = final_;
        burbuja.etiqueta = '$origen · ${primera != null ? 'primera frase ${primera.toStringAsFixed(1)} s · ' : ''}total ${segundos.toStringAsFixed(1)} s';
      });
      locutor.terminar(final_);
      Motor.registrar(texto, final_, origen);
      Nube.guardarHistorial(texto, final_, origen).then(_falloHistorial);
    } catch (e) {
      _sistema('$e'.replaceFirst('Exception: ', ''));
    } finally {
      setState(() { _ocupado = false; if (!Voz.hablando) _estado = Estado.reposo; });
    }
  }

  Future<void> _sesion() async {
    if (Sesion.activa) {
      Nube.desconectar();
      await Sesion.cerrar();
      setState(() => _dispositivos = []);
      _sistema(_celular ? 'Sesión cerrada.' : 'Sesión cerrada. Sigo funcionando con el motor de este PC.');
      _revisarMotor();
      return;
    }
    _sistema(_celular ? 'Elige tu cuenta de Google…' : 'Abrí tu navegador para iniciar sesión con Google…');
    try {
      await Sesion.iniciar();
      if (!_celular) await _activar();
      Nube.conectar(_celular ? 'android' : 'escritorio');
      // Ahora que hay sesión, la nube ya sabe a qué celular avisar
      if (_celular) Push.registrar().then((problema) { if (problema != null && mounted) _sistema('🔔 $problema'); });
      _revisarMotor();
      _sistema('Sesión iniciada: ${Sesion.email}. Ya estás conectado con tus otros dispositivos.');
      setState(() {});
    } catch (e) {
      _sistema('No se pudo iniciar sesión: ${'$e'.replaceFirst('Exception: ', '')}');
    }
  }

  Future<void> _arranque(bool v) async {
    v ? await launchAtStartup.enable() : await launchAtStartup.disable();
    setState(() => _alArrancar = v);
  }

  Widget _luz(bool on, String texto) => Row(mainAxisSize: MainAxisSize.min, children: [
        Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, color: on ? Tema.ok : Tema.acento,
            boxShadow: on ? [const BoxShadow(color: Tema.ok, blurRadius: 6)] : null)),
        const SizedBox(width: 6),
        // Flexible: en una ventana angosta baja de línea en vez de montarse sobre los botones
        Flexible(child: Text(texto, style: const TextStyle(color: Tema.tenue, fontSize: 12))),
      ]);

  @override
  Widget build(BuildContext context) {
    final otros = _dispositivos.where((d) => d.id != Nube.miId).toList();
    final angosta = MediaQuery.sizeOf(context).width < 480;
    return Scaffold(
      body: SafeArea(
        // En una ventana ancha o maximizada el contenido queda centrado, sin estirarse de borde a borde
        child: Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 1000), child: Column(children: [
          // Barra superior: estado y menú
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 8, 4),
            child: Row(children: [
              Text('V.I.S.I.Ó.N', style: TextStyle(letterSpacing: angosta ? 1.5 : 4, fontWeight: FontWeight.bold, color: Tema.texto)),
              SizedBox(width: angosta ? 10 : 16),
              // Si no cabe (celular), el estado baja a una segunda línea
              Expanded(
                child: Wrap(spacing: 14, runSpacing: 4, children: [
                  _luz(_motor, _celular ? (_motor ? 'PC · $_host' : 'PC apagado') : (_motor ? 'Motor · $_host' : 'Motor apagado')),
                  _luz(Sesion.activa && _dispositivos.isNotEmpty,
                      !Sesion.activa ? 'Sin sesión' : _dispositivos.isEmpty ? 'Nube desconectada' : 'Nube · ${otros.length} dispositivo${otros.length == 1 ? '' : 's'} más'),
                ]),
              ),
              IconButton(
                tooltip: 'Biblioteca de juegos',
                onPressed: _abrirBiblioteca,
                icon: Icon(Icons.sports_esports_outlined, color: _motor ? Tema.texto : Tema.apagado),
              ),
              PopupMenuButton<String>(
                icon: const Icon(Icons.more_vert, color: Tema.tenue),
                color: Tema.panel2,
                onSelected: (v) => switch (v) {
                  'sesion' => _sesion(),
                  'arranque' => _arranque(!_alArrancar),
                  'despertador' => _cambiarDespertador(!_despertador),
                  _ => null
                },
                itemBuilder: (_) => [
                  if (Oido.tieneDespertador)
                    CheckedPopupMenuItem(value: 'despertador', checked: _despertador, child: const Text('Escuchar «Hola Visión»')),
                  PopupMenuItem(value: 'sesion', child: Text(Sesion.activa ? 'Cerrar sesión (${Sesion.email})' : 'Iniciar sesión con Google')),
                  if (!_celular) CheckedPopupMenuItem(value: 'arranque', checked: _alArrancar, child: const Text('Abrir con Windows')),
                  if (otros.isNotEmpty) const PopupMenuDivider(),
                  for (final d in otros) PopupMenuItem(enabled: false, child: Text('● ${d.nombre} (${d.tipo})', style: const TextStyle(color: Tema.tenue))),
                ],
              ),
            ]),
          ),
          // Orbe y estado
          // Más bajo en pantallas cortas (celular acostado, teclado abierto), para dejar sitio a la conversación
          // Tocar el orbe mientras habla la interrumpe
          GestureDetector(
            onTap: () { if (Voz.hablando) Voz.callar(); },
            child: SizedBox(height: (MediaQuery.sizeOf(context).height * 0.26).clamp(110.0, 210.0), child: Orbe(estado: _estado)),
          ),
          Text(_estado.etiqueta.toUpperCase(), style: const TextStyle(color: Tema.acento, letterSpacing: 3, fontSize: 12)),
          const SizedBox(height: 8),
          // Conversación
          Expanded(
            child: ListView.builder(
              controller: _scroll,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              itemCount: _mensajes.length,
              itemBuilder: (_, i) => _Burbuja(_mensajes[i]),
            ),
          ),
          // Foto lista para preguntar por ella
          if (_foto != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
              child: Container(
                padding: const EdgeInsets.all(6),
                decoration: BoxDecoration(color: Tema.panel2, border: Border.all(color: Tema.linea), borderRadius: BorderRadius.circular(10)),
                child: Row(children: [
                  ClipRRect(borderRadius: BorderRadius.circular(6), child: Image.memory(_foto!, width: 48, height: 48, fit: BoxFit.cover)),
                  const SizedBox(width: 10),
                  const Expanded(child: Text('Foto lista: pregúntame por ella', style: TextStyle(color: Tema.tenue, fontSize: 13))),
                  IconButton(tooltip: 'Quitar la foto', onPressed: () => setState(() => _foto = null), icon: const Icon(Icons.close_rounded, color: Tema.tenue)),
                ]),
              ),
            ),
          // Entrada
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 16, 14),
            child: Row(children: [
              IconButton(
                  tooltip: _celular ? 'Mostrarme una foto' : 'Mostrarme la pantalla o una imagen',
                  onPressed: _ocupado ? null : _elegirFoto,
                  icon: Icon(Icons.photo_camera_outlined, color: _foto != null ? Tema.acento : Tema.tenue),
                ),
              IconButton(
                tooltip: _escuchando ? 'Escuchando… (toca para cortar)' : _celular ? 'Hablar' : 'Hablar (o la tecla Copilot)',
                onPressed: _ocupado ? null : _escuchar,
                icon: Icon(_escuchando ? Icons.mic : Icons.mic_none, color: _escuchando ? Tema.acento : Tema.tenue),
              ),
              IconButton(
                tooltip: _profundo ? 'Modo profundo: razonamiento completo' : 'Modo automático',
                onPressed: () => setState(() => _profundo = !_profundo),
                icon: Icon(Icons.psychology_outlined, color: _profundo ? Tema.acento : Tema.tenue),
              ),
              Expanded(
                child: TextField(
                  controller: _entrada,
                  focusNode: _foco,
                  autofocus: !_celular, // en el celular el teclado taparía media pantalla al abrir
                  onSubmitted: (_) => _enviar(),
                  onChanged: (t) { if (t.length == 1) _despertarClaude(); }, // Claude arranca mientras escribes
                  decoration: const InputDecoration(hintText: 'Escribe un comando o una pregunta…'),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filled(
                style: IconButton.styleFrom(backgroundColor: Tema.acentoFuerte),
                onPressed: _ocupado ? null : _enviar,
                icon: const Icon(Icons.send_rounded, color: Colors.white),
              ),
            ]),
          ),
        ]))),
      ),
    );
  }
}

class _Burbuja extends StatelessWidget {
  final Mensaje m;
  const _Burbuja(this.m);
  @override
  Widget build(BuildContext context) {
    if (m.sistema) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Text(m.texto, textAlign: TextAlign.center, style: const TextStyle(color: Tema.tenue, fontSize: 12.5)),
      );
    }
    return Align(
      alignment: m.mio ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 5),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        constraints: const BoxConstraints(maxWidth: 620),
        decoration: BoxDecoration(
          color: m.mio ? const Color(0x21FF4D6D) : Tema.panel2,
          border: Border.all(color: m.mio ? const Color(0x80FF4D6D) : Tema.linea),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (m.imagen != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: ClipRRect(borderRadius: BorderRadius.circular(8),
                  child: ConstrainedBox(constraints: const BoxConstraints(maxHeight: 220), child: Image.memory(m.imagen!, fit: BoxFit.contain))),
            ),
          SelectableText(m.texto),
          if (m.etiqueta != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(m.etiqueta!.toUpperCase(), style: const TextStyle(color: Tema.acento, fontSize: 10, letterSpacing: 2)),
            ),
        ]),
      ),
    );
  }
}
