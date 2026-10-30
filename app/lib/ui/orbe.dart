// Orbe de partículas de Visión (esfera de Fibonacci que gira, con vecinos enlazados).
// Igual que la web optimizada: partículas y líneas por lotes de profundidad, sin crear objetos por cuadro,
// 30 cuadros/s en reposo y 60 al escuchar, pensar o hablar.
import 'dart:math';
import 'dart:typed_data';
import 'dart:ui';

import 'package:flutter/material.dart' hide Image;
import 'package:flutter/scheduler.dart';

import 'tema.dart';

class Orbe extends StatefulWidget {
  final Estado estado;
  const Orbe({super.key, required this.estado});
  @override
  State<Orbe> createState() => _OrbeState();
}

class _Esfera {
  final int n;
  final Float32List x, y, z, j, ph;
  final List<int> enlaces = [];
  _Esfera(this.n)
      : x = Float32List(n), y = Float32List(n), z = Float32List(n), j = Float32List(n), ph = Float32List(n) {
    final r = Random(7);
    for (var i = 0; i < n; i++) {
      final yy = 1 - (i / (n - 1)) * 2, rad = sqrt(1 - yy * yy), th = i * 2.39996;
      x[i] = cos(th) * rad; y[i] = yy; z[i] = sin(th) * rad;
      j[i] = 0.72 + r.nextDouble() * 0.34; ph[i] = r.nextDouble() * pi * 2;
    }
    final maxD = 0.03 * (460 / n);
    for (var i = 0; i < n; i++) {
      var d1 = 9.0, k1 = -1, d2 = 9.0, k2 = -1;
      for (var k = i + 1; k < n; k++) {
        final d = pow(x[i] - x[k], 2) + pow(y[i] - y[k], 2) + pow(z[i] - z[k], 2);
        if (d < d1) { d2 = d1; k2 = k1; d1 = d.toDouble(); k1 = k; } else if (d < d2) { d2 = d.toDouble(); k2 = k; }
      }
      if (k1 >= 0 && d1 < maxD) enlaces..add(i)..add(k1);
      if (k2 >= 0 && d2 < maxD) enlaces..add(i)..add(k2);
    }
  }
}

class _OrbeState extends State<Orbe> with SingleTickerProviderStateMixin {
  static final _esfera = _Esfera(460);
  late final Ticker _ticker;
  final _repintar = ValueNotifier<int>(0);
  Duration _ultimo = Duration.zero;
  double _rot = 0, _nivel = 0, _ruido = 0, _t = 0;
  final _rnd = Random();

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_cuadro)..start();
  }

  void _cuadro(Duration t) {
    final activo = widget.estado != Estado.reposo;
    if ((t - _ultimo).inMilliseconds < (activo ? 15 : 32)) return; // 60 activo, 30 en reposo
    final dt = min((t - _ultimo).inMicroseconds / 16700, 4.0);
    _ultimo = t;
    _t = t.inMicroseconds / 1000;
    var objetivo = 0.0;
    if (widget.estado == Estado.hablando || widget.estado == Estado.escuchando) {
      _ruido += (_rnd.nextDouble() - _ruido) * 0.2;
      objetivo = 0.25 + _ruido * 0.5;
    }
    _nivel += (objetivo - _nivel) * min(1, 0.15 * dt);
    _rot += (widget.estado == Estado.pensando ? 0.02 : 0.004 + _nivel * 0.01) * dt;
    _repintar.value++;
  }

  @override
  void dispose() {
    _ticker.dispose();
    _repintar.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(
        child: CustomPaint(painter: _Pintor(this, _repintar), size: Size.infinite),
      );
}

class _Pintor extends CustomPainter {
  final _OrbeState s;
  _Pintor(this.s, Listenable repintar) : super(repaint: repintar);

  static final _sx = Float32List(460), _sy = Float32List(460);
  static final _lote = Uint8List(460);

  @override
  void paint(Canvas canvas, Size size) {
    final e = _OrbeState._esfera, color = s.widget.estado.color;
    final cx = size.width / 2, cy = size.height / 2, base = min(size.width, size.height) * 0.33;
    final R = base * (1 + s._nivel * 0.22 + sin(s._t / 900) * 0.02);
    canvas.drawCircle(Offset(cx, cy), base * 1.5,
        Paint()..shader = RadialGradient(colors: [color.withValues(alpha: 0.22 + s._nivel * 0.25), color.withValues(alpha: 0)])
            .createShader(Rect.fromCircle(center: Offset(cx, cy), radius: base * 1.5)));
    final ca = cos(s._rot), sa = sin(s._rot);
    const cbx = 0.92106, sbx = 0.38942;
    final jitter = s.widget.estado == Estado.pensando ? 0.08 : 0.03 + s._nivel * 0.12, tp = s._t / 700;
    for (var i = 0; i < e.n; i++) {
      final k = e.j[i] + sin(tp + e.ph[i]) * jitter;
      final x = e.x[i] * k, y = e.y[i] * k, z = e.z[i] * k;
      final x1 = x * ca + z * sa, z1 = -x * sa + z * ca;
      final y2 = y * cbx - z1 * sbx, z2 = y * sbx + z1 * cbx;
      final p = R * 1.7 / (2.4 - z2);
      _sx[i] = cx + x1 * p; _sy[i] = cy + y2 * p;
      _lote[i] = min(3, ((z2 + 1) * 2).floor());
    }
    final pincel = Paint()..blendMode = BlendMode.plus..strokeWidth = 0.6;
    for (var b = 0; b < 4; b++) {
      final mid = (b + 0.5) * 0.5;
      // Líneas de este lote de profundidad, en un solo trazo
      final lineas = Path();
      for (var l = 0; l < e.enlaces.length; l += 2) {
        final a = e.enlaces[l], c = e.enlaces[l + 1];
        if (_lote[a] != b) continue;
        lineas..moveTo(_sx[a], _sy[a])..lineTo(_sx[c], _sy[c]);
      }
      canvas.drawPath(lineas, pincel..style = PaintingStyle.stroke..color = color.withValues(alpha: 0.06 + mid * 0.07));
      // Partículas de este lote, en un solo relleno
      final r = 0.5 + mid * 0.75, puntos = Path();
      for (var i = 0; i < e.n; i++) {
        if (_lote[i] == b) puntos.addOval(Rect.fromCircle(center: Offset(_sx[i], _sy[i]), radius: r));
      }
      canvas.drawPath(puntos, pincel..style = PaintingStyle.fill..color = color.withValues(alpha: 0.3 + mid * 0.32));
    }
    canvas.drawCircle(Offset(cx, cy), 2.5 + s._nivel * 4, Paint()..color = const Color(0xFFF5E6FF).withValues(alpha: 0.55 + s._nivel * 0.4));
  }

  @override
  bool shouldRepaint(covariant CustomPainter old) => false;
}
