// Paleta de Visión: negro violáceo + morado (estructura) + rojo (acento), igual que la web
import 'package:flutter/material.dart';

class Tema {
  static const fondo = Color(0xFF07050A);
  static const panel = Color(0xFF100C16);
  static const panel2 = Color(0xFF18111F);
  static const morado = Color(0xFF9D5CFF);
  static const linea = Color(0x339D5CFF);
  static const acento = Color(0xFFFF4D6D);
  static const acentoFuerte = Color(0xFFD81F45);
  static const ok = Color(0xFFB48CFF);
  static const texto = Color(0xFFEDE6F7);
  static const tenue = Color(0xFFA99CBD);
  static const apagado = Color(0xFF716585);

  static ThemeData get datos => ThemeData(
        brightness: Brightness.dark,
        scaffoldBackgroundColor: fondo,
        colorScheme: const ColorScheme.dark(primary: morado, secondary: acento, surface: panel),
        fontFamily: 'Consolas',
        textTheme: const TextTheme(bodyMedium: TextStyle(color: texto, fontSize: 14, height: 1.5)),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: panel2,
          hintStyle: const TextStyle(color: apagado),
          contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: linea)),
          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: linea)),
          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: morado)),
        ),
      );
}

/// Estados de Visión (colores del orbe: morado en reposo, rojo al escuchar, magenta al pensar, rosa al hablar)
enum Estado {
  reposo(Color(0xFF9D5CFF), 'Activo'),
  escuchando(Color(0xFFFF4D6D), 'Escuchando'),
  pensando(Color(0xFFD646FF), 'Procesando'),
  hablando(Color(0xFFFF5C96), 'Hablando');

  final Color color;
  final String etiqueta;
  const Estado(this.color, this.etiqueta);
}
