// Voz de entrada de VISIÓN en Windows. Canal «vision/voz»:
//   grabar      → graba tu frase del micrófono (16 kHz, mono) hasta que te callas y devuelve la ruta de un WAV
//                 ('' si no dijiste nada); la transcribe Whisper en el PC, sin internet
//   dictar      → dictado con el reconocedor de Windows (requiere «Reconocimiento de voz en línea»)
//   detener     → corta la grabación o el dictado en curso
//   despertador → true/false: escucha sin parar SOLO «Hola Visión» / «Oye Visión» (reconocedor de Windows, sin internet)
//   reproducir  → reproduce un WAV (la voz de Piper) y responde al terminar · parar → corta lo que suena
// Eventos «vision/voz/eventos»: {tipo: "parcial", texto}, {tipo: "despertar"}, {tipo: "callar"} («cállate»,
// «silencio»… mientras habla), {tipo: "hablando"}.
#ifndef RUNNER_VOZ_WINDOWS_H_
#define RUNNER_VOZ_WINDOWS_H_

#include <flutter/binary_messenger.h>
#include <flutter/encodable_value.h>
#include <flutter/event_channel.h>
#include <flutter/method_channel.h>
#include <windows.h>

#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

// Mensaje que lleva los resultados del reconocedor (que llegan en otro hilo) al hilo de la ventana
constexpr UINT kMensajeVoz = WM_APP + 77;

class VozWindows {
 public:
  VozWindows(flutter::BinaryMessenger* messenger, HWND ventana);
  ~VozWindows();
  // Ejecuta lo pendiente en el hilo de la ventana (lo llama FlutterWindow al recibir kMensajeVoz)
  void Despachar();
  // Envía {tipo} a la app por el canal de eventos (p. ej. "atajo" al presionar la tecla Copilot)
  void Avisar(const char* tipo) { Evento({{flutter::EncodableValue("tipo"), flutter::EncodableValue(tipo)}}); }
  struct Estado;  // objetos WinRT (en el .cpp, para no arrastrar sus encabezados)

 private:
  void Publicar(std::function<void()> tarea);
  void Evento(flutter::EncodableMap datos);
  void Dictar(std::shared_ptr<flutter::MethodResult<flutter::EncodableValue>> resultado);
  void Grabar(std::shared_ptr<flutter::MethodResult<flutter::EncodableValue>> resultado);
  void Despertador(bool activar);
  void Reproducir(const std::string& ruta, std::shared_ptr<flutter::MethodResult<flutter::EncodableValue>> resultado);

  HWND ventana_;
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> canal_;
  std::unique_ptr<flutter::EventChannel<flutter::EncodableValue>> eventos_;
  std::unique_ptr<flutter::EventSink<flutter::EncodableValue>> sink_;
  std::shared_ptr<Estado> estado_;
  std::mutex cola_mutex_;
  std::vector<std::function<void()>> cola_;
};

#endif  // RUNNER_VOZ_WINDOWS_H_
