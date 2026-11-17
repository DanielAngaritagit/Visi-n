// Biblioteca de juegos del PC (como en la web): portadas, buscador y secciones JUEGOS / LAUNCHERS.
// Tocar una portada lo abre en el PC; mantenerla presionada da más opciones (administrador, cerrar).
// Devuelve la orden para Visión («abre X en el pc»…), así se ve y se oye en la conversación como si la dijeras.
import 'dart:io';

import 'package:flutter/material.dart';

import '../config.dart';
import '../servicios/comandos.dart';
import '../servicios/sesion.dart';
import 'tema.dart';

// Los mismos launchers que separa la web
final _launcher = RegExp(r'^(steam|xbox|rockstar games launcher|minecraft launcher|prism launcher|epic games( launcher)?|ea app|ubisoft connect|battle\.net|gog galaxy)$',
    caseSensitive: false);

String _plano(String s) => s.toLowerCase()
    .replaceAll(RegExp('[áàä]'), 'a').replaceAll(RegExp('[éèë]'), 'e').replaceAll(RegExp('[íìï]'), 'i')
    .replaceAll(RegExp('[óòö]'), 'o').replaceAll(RegExp('[úùü]'), 'u');

class Biblioteca extends StatefulWidget {
  const Biblioteca({super.key});
  @override
  State<Biblioteca> createState() => _BibliotecaState();
}

class _BibliotecaState extends State<Biblioteca> {
  final _buscar = TextEditingController();
  bool _cargando = false;

  @override
  void initState() {
    super.initState();
    // Lista y portadas al día (juegos nuevos, portadas que agregaste); si ya había, se muestran mientras tanto
    _recargar();
  }

  @override
  void dispose() {
    _buscar.dispose();
    super.dispose();
  }

  Future<void> _recargar() async {
    setState(() => _cargando = true);
    await Comandos.cargarJuegos();
    if (mounted) setState(() => _cargando = false);
  }

  void _jugar(Map<String, dynamic> g) => Navigator.pop(context, 'abre ${g['name']} en el pc');

  void _opciones(Map<String, dynamic> g) {
    showModalBottomSheet(
      context: context,
      backgroundColor: Tema.panel2,
      showDragHandle: true,
      builder: (_) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: Text('${g['name']}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: Tema.texto), textAlign: TextAlign.center),
          ),
          ListTile(
            leading: const Icon(Icons.play_arrow_rounded, color: Tema.acento),
            title: const Text('Jugar en el PC'),
            onTap: () { Navigator.pop(context); _jugar(g); },
          ),
          ListTile(
            leading: const Icon(Icons.admin_panel_settings_outlined, color: Tema.tenue),
            title: const Text('Abrir como administrador'),
            subtitle: const Text('Tendrás que aceptar el aviso en el PC', style: TextStyle(color: Tema.apagado)),
            onTap: () { Navigator.pop(context); Navigator.pop(context, 'abre ${g['name']} como administrador en el pc'); },
          ),
          ListTile(
            leading: const Icon(Icons.close_rounded, color: Tema.tenue),
            title: const Text('Cerrar en el PC'),
            onTap: () { Navigator.pop(context); Navigator.pop(context, 'cierra ${g['name']} en el pc'); },
          ),
          const SizedBox(height: 8),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final todos = Comandos.juegos.where((g) => g['tipo'] != 'programa').toList();
    final q = _plano(_buscar.text.trim());
    final visibles = todos.where((g) => q.isEmpty || _plano('${g['name']}').contains(q)).toList();
    final juegos = visibles.where((g) => !_launcher.hasMatch('${g['name']}')).toList();
    final launchers = visibles.where((g) => _launcher.hasMatch('${g['name']}')).toList();
    final total = todos.where((g) => !_launcher.hasMatch('${g['name']}')).length;
    // Columnas según el ancho: ~3 en un celular, más en tablet o acostado
    final ancho = MediaQuery.sizeOf(context).width;
    final extent = ancho < 360 ? 110.0 : ancho < 600 ? 130.0 : 160.0;

    Widget seccion(String titulo, List<Map<String, dynamic>> lista) => SliverMainAxisGroup(slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
            sliver: SliverToBoxAdapter(
              child: Text(titulo, style: const TextStyle(color: Tema.tenue, letterSpacing: 3, fontSize: 12, fontWeight: FontWeight.bold)),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            sliver: SliverGrid.builder(
              gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
                  maxCrossAxisExtent: extent, childAspectRatio: 2 / 3.55, crossAxisSpacing: 12, mainAxisSpacing: 14),
              itemCount: lista.length,
              itemBuilder: (_, i) => _Tarjeta(lista[i], alTocar: _jugar, alMantener: _opciones),
            ),
          ),
        ]);

    return Scaffold(
      appBar: AppBar(
        backgroundColor: Tema.fondo,
        title: const Text('BIBLIOTECA', style: TextStyle(letterSpacing: 4, fontSize: 16, fontWeight: FontWeight.bold)),
        actions: [
          if (total > 0)
            Center(child: Padding(
              padding: const EdgeInsets.only(right: 8),
              child: Text('$total JUEGO${total == 1 ? '' : 'S'}', style: const TextStyle(color: Tema.tenue, fontSize: 12, letterSpacing: 2)),
            )),
          IconButton(tooltip: 'Actualizar', onPressed: _cargando ? null : _recargar, icon: const Icon(Icons.refresh_rounded)),
        ],
        bottom: _cargando ? const PreferredSize(preferredSize: Size.fromHeight(2), child: LinearProgressIndicator(minHeight: 2, color: Tema.acento)) : null,
      ),
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: TextField(
              controller: _buscar,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                hintText: 'Buscar juego…',
                prefixIcon: const Icon(Icons.search_rounded, color: Tema.tenue),
                suffixIcon: _buscar.text.isEmpty
                    ? null
                    : IconButton(tooltip: 'Borrar', icon: const Icon(Icons.close_rounded), onPressed: () => setState(_buscar.clear)),
              ),
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              color: Tema.acento,
              onRefresh: _recargar,
              child: juegos.isEmpty && launchers.isEmpty
                  ? ListView(children: [
                      Padding(
                        padding: const EdgeInsets.all(32),
                        child: Text(
                          _cargando
                              ? 'Cargando tu biblioteca…'
                              : todos.isNotEmpty
                                  ? 'Ningún juego coincide con «${_buscar.text}».'
                                  : 'No encontré juegos. Revisa que tu PC esté encendido y conectado.',
                          textAlign: TextAlign.center,
                          style: const TextStyle(color: Tema.tenue),
                        ),
                      ),
                    ])
                  : CustomScrollView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      slivers: [
                        if (juegos.isNotEmpty) seccion('JUEGOS', juegos),
                        if (launchers.isNotEmpty) seccion('LAUNCHERS', launchers),
                        const SliverToBoxAdapter(child: SizedBox(height: 24)),
                      ],
                    ),
            ),
          ),
        ]),
      ),
    );
  }
}

class _Tarjeta extends StatelessWidget {
  final Map<String, dynamic> g;
  final void Function(Map<String, dynamic>) alTocar, alMantener;
  const _Tarjeta(this.g, {required this.alTocar, required this.alMantener});

  @override
  Widget build(BuildContext context) {
    final nombre = '${g['name']}';
    return Semantics(
      button: true,
      label: 'Jugar $nombre',
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: () => alTocar(g),
        onLongPress: () => alMantener(g),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          AspectRatio(
            aspectRatio: 2 / 3,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: DecoratedBox(
                decoration: BoxDecoration(border: Border.all(color: Tema.linea), borderRadius: BorderRadius.circular(10)),
                child: _Portada(g),
              ),
            ),
          ),
          const SizedBox(height: 6),
          Text(nombre, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: Tema.texto, height: 1.2)),
        ]),
      ),
    );
  }
}

// Portada vertical; si no existe, la horizontal centrada sobre su propia versión ampliada y oscurecida;
// si tampoco, el nombre del juego sobre un degradado
class _Portada extends StatelessWidget {
  final Map<String, dynamic> g;
  const _Portada(this.g);

  // Las portadas propias (/portada/…) las sirve el motor: en el celular a través de la nube con tu sesión
  static (String, Map<String, String>?)? _fuente(String? u) {
    if (u == null || u.isEmpty) return null;
    if (!u.startsWith('/')) return (u, null);
    return Platform.isAndroid ? ('$nubeUrl/api/pc$u', {'Authorization': 'Bearer ${Sesion.token}'}) : ('$motorUrl$u', null);
  }

  Widget _nombre() => Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Tema.panel2, Color(0xFF2A1636)]),
        ),
        alignment: Alignment.center,
        padding: const EdgeInsets.all(10),
        child: Text('${g['name']}', textAlign: TextAlign.center, maxLines: 4, overflow: TextOverflow.ellipsis,
            style: const TextStyle(color: Tema.texto, fontWeight: FontWeight.bold, fontSize: 14)),
      );

  Widget _horizontal() {
    final b = _fuente(g['banner'] as String?);
    if (b == null) return _nombre();
    Widget img(BoxFit fit) => Image.network(b.$1, headers: b.$2, fit: fit, errorBuilder: (_, _, _) => const SizedBox());
    return Image.network(b.$1, headers: b.$2, fit: BoxFit.contain,
        errorBuilder: (_, _, _) => _nombre(),
        frameBuilder: (_, hijo, frame, _) => frame == null
            ? _nombre()
            : Stack(fit: StackFit.expand, children: [
                ColorFiltered(colorFilter: const ColorFilter.mode(Color(0x99000000), BlendMode.darken), child: img(BoxFit.cover)),
                hijo,
              ]));
  }

  @override
  Widget build(BuildContext context) {
    final c = _fuente(g['cover'] as String?);
    if (c == null) return _horizontal();
    return Image.network(c.$1, headers: c.$2, fit: BoxFit.cover,
        errorBuilder: (_, _, _) => _horizontal(),
        frameBuilder: (_, hijo, frame, sincrono) => frame == null && !sincrono ? _nombre() : hijo);
  }
}
