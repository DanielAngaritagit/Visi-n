// VISIÓN nativa. Windows: ventana, ícono en la bandeja, tecla Copilot para abrirla y el motor de este PC.
// Android: la misma app en el celular, que llega a tu PC por la nube. Ambas conectadas con tus otros dispositivos.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:hotkey_manager/hotkey_manager.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:launch_at_startup/launch_at_startup.dart';
import 'package:tray_manager/tray_manager.dart' as bandeja;
import 'package:window_manager/window_manager.dart';

import 'servicios/sesion.dart';
import 'servicios/voz.dart';
import 'ui/inicio.dart';
import 'ui/tema.dart';

Future<void> main(List<String> args) async {
  // Al iniciar Windows arranca con --oculto: solo el ícono en la bandeja, lista para la tecla Copilot
  final oculto = args.contains('--oculto');
  WidgetsFlutterBinding.ensureInitialized();
  await initializeDateFormatting('es');
  await Sesion.cargar();
  await Voz.iniciar();
  if (Platform.isWindows) await _escritorio(oculto);
  runApp(const VisionApp());
}

// Ventana, bandeja, atajos y arranque con Windows (en Android no aplican)
Future<void> _escritorio(bool oculto) async {
  await windowManager.ensureInitialized();
  await windowManager.waitUntilReadyToShow(
    const WindowOptions(
      title: 'VISIÓN',
      size: Size(560, 820),
      minimumSize: Size(400, 560),
      center: true,
      backgroundColor: Tema.fondo,
    ),
    () async {
      await windowManager.setPreventClose(true); // cerrar = ocultar en la bandeja
      if (oculto) return;
      await windowManager.show();
      await windowManager.focus();
    },
  );

  // Abrir con Windows (se activa desde el menú de la app o al instalarla)
  launchAtStartup.setup(appName: 'VISIÓN', appPath: Platform.resolvedExecutable, args: ['--oculto']);

  // Ctrl + Alt + V (la tecla Copilot la atrapa el runner: windows/runner/flutter_window.cpp)
  await hotKeyManager.unregisterAll();
  try {
    await hotKeyManager.register(
      HotKey(key: PhysicalKeyboardKey.keyV, modifiers: [HotKeyModifier.control, HotKeyModifier.alt], scope: HotKeyScope.system),
      keyDownHandler: (_) => Inicio.activar?.call(),
    );
  } catch (_) {}

  _crearBandeja();
}

// Ícono en la bandeja: clic = abrir Visión; clic derecho = menú (Abrir / Salir)
// ignore: unused_element
bandeja.TrayIcon? _icono; // referencia viva para que el ícono no desaparezca
void _crearBandeja() {
  final icono = bandeja.TrayIcon.create();
  if (icono == null) return;
  icono.icon = bandeja.ImageAsset.fromAsset('assets/vision.ico');
  icono.setTooltip('VISIÓN');
  icono.addListener((e) { if (e is bandeja.TrayIconClickedEvent) Inicio.activar?.call(); });

  final menu = bandeja.Menu.create()!;
  final abrir = bandeja.MenuItem.createWithLabelAndType('Abrir Visión', bandeja.MenuItemType.normal)!;
  abrir.addListener((e) { if (e is bandeja.MenuItemClickedEvent) Inicio.activar?.call(); });
  final salir = bandeja.MenuItem.createWithLabelAndType('Salir', bandeja.MenuItemType.normal)!;
  salir.addListener((e) async {
    if (e is! bandeja.MenuItemClickedEvent) return;
    await hotKeyManager.unregisterAll();
    Voz.cerrar();
    icono.setVisible(false);
    await windowManager.setPreventClose(false);
    await windowManager.destroy();
  });
  menu.addItem(abrir);
  menu.addSeparator();
  menu.addItem(salir);
  icono.setContextMenu(menu);
  icono.setVisible(true);
  _icono = icono; // se conserva mientras la app viva
}

class VisionApp extends StatefulWidget {
  const VisionApp({super.key});
  @override
  State<VisionApp> createState() => _VisionAppState();
}

class _VisionAppState extends State<VisionApp> with WindowListener {
  @override
  void initState() {
    super.initState();
    if (Platform.isWindows) windowManager.addListener(this);
  }

  @override
  void dispose() {
    if (Platform.isWindows) windowManager.removeListener(this);
    super.dispose();
  }

  @override
  void onWindowClose() => windowManager.hide(); // sigue en la bandeja, lista para la tecla Copilot

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'VISIÓN',
        debugShowCheckedModeBanner: false,
        theme: Tema.datos,
        home: const Inicio(),
      );
}
