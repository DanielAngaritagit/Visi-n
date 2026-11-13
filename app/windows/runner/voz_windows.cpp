#include "voz_windows.h"

#include <flutter/event_stream_handler_functions.h>
#include <flutter/standard_method_codec.h>
#include <unknwn.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Globalization.h>
#include <winrt/Windows.Media.SpeechRecognition.h>

#include <mmsystem.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <fstream>
#include <string>
#include <thread>

using namespace winrt;
using namespace winrt::Windows::Media::SpeechRecognition;
using flutter::EncodableMap;
using flutter::EncodableValue;
using Resultado = flutter::MethodResult<EncodableValue>;

struct VozWindows::Estado {
  SpeechRecognizer dictado{nullptr};
  SpeechRecognizer despertador{nullptr};
  Windows::Foundation::IAsyncOperation<SpeechRecognitionResult> operacion{nullptr};
  bool despertadorActivo = false;
  std::atomic<bool> grabando{false}, cortarGrabacion{false};
};

namespace {

// Errores del reconocedor → códigos que la app entiende (y explica al usuario)
std::string CodigoError(hresult codigo) {
  switch (static_cast<uint32_t>(codigo)) {
    case 0x80045509: return "privacidad";  // «Reconocimiento de voz en línea» desactivado
    case 0x80070005: return "microfono";   // sin permiso de micrófono para apps de escritorio
    case 0x8004503A: return "idioma";      // falta el paquete de voz en español
    default: return "voz";
  }
}

fire_and_forget IniciarDictado(std::shared_ptr<VozWindows::Estado> e, std::function<void(EncodableMap)> evento,
                               std::function<void(std::function<void()>)> publicar,
                               std::shared_ptr<Resultado> resultado);
}  // namespace

VozWindows::VozWindows(flutter::BinaryMessenger* messenger, HWND ventana)
    : ventana_(ventana), estado_(std::make_shared<Estado>()) {
  canal_ = std::make_unique<flutter::MethodChannel<EncodableValue>>(messenger, "vision/voz",
                                                                    &flutter::StandardMethodCodec::GetInstance());
  canal_->SetMethodCallHandler([this](const flutter::MethodCall<EncodableValue>& llamada,
                                      std::unique_ptr<Resultado> resultado) {
    const auto& metodo = llamada.method_name();
    if (metodo == "grabar") {
      Grabar(std::shared_ptr<Resultado>(resultado.release()));
    } else if (metodo == "dictar") {
      Dictar(std::shared_ptr<Resultado>(resultado.release()));
    } else if (metodo == "detener") {
      if (estado_->operacion) estado_->operacion.Cancel();
      estado_->cortarGrabacion = true;  // la grabación termina y entrega lo que ya dijiste
      resultado->Success();
    } else if (metodo == "reproducir") {
      const auto* ruta = std::get_if<std::string>(llamada.arguments());
      Reproducir(ruta ? *ruta : "", std::shared_ptr<Resultado>(resultado.release()));
    } else if (metodo == "parar") {
      PlaySoundW(nullptr, nullptr, 0);  // corta lo que esté sonando; su «reproducir» termina enseguida
      resultado->Success();
    } else if (metodo == "despertador") {
      const auto* activar = std::get_if<bool>(llamada.arguments());
      Despertador(activar && *activar);
      resultado->Success();
    } else {
      resultado->NotImplemented();
    }
  });

  eventos_ = std::make_unique<flutter::EventChannel<EncodableValue>>(messenger, "vision/voz/eventos",
                                                                     &flutter::StandardMethodCodec::GetInstance());
  eventos_->SetStreamHandler(std::make_unique<flutter::StreamHandlerFunctions<EncodableValue>>(
      [this](const EncodableValue*, std::unique_ptr<flutter::EventSink<EncodableValue>>&& sink) {
        sink_ = std::move(sink);
        return nullptr;
      },
      [this](const EncodableValue*) {
        sink_.reset();
        return nullptr;
      }));
}

VozWindows::~VozWindows() {
  try {
    if (estado_->operacion) estado_->operacion.Cancel();
    if (estado_->despertadorActivo) estado_->despertador.ContinuousRecognitionSession().CancelAsync();
  } catch (...) {
  }
}

void VozWindows::Publicar(std::function<void()> tarea) {
  {
    std::lock_guard<std::mutex> lock(cola_mutex_);
    cola_.push_back(std::move(tarea));
  }
  PostMessage(ventana_, kMensajeVoz, 0, 0);
}

void VozWindows::Despachar() {
  std::vector<std::function<void()>> tareas;
  {
    std::lock_guard<std::mutex> lock(cola_mutex_);
    tareas.swap(cola_);
  }
  for (auto& t : tareas) t();
}

void VozWindows::Evento(EncodableMap datos) {
  if (sink_) sink_->Success(EncodableValue(datos));
}

void VozWindows::Dictar(std::shared_ptr<Resultado> resultado) {
  IniciarDictado(
      estado_, [this](EncodableMap datos) { Publicar([this, datos] { Evento(datos); }); },
      [this](std::function<void()> t) { Publicar(std::move(t)); }, resultado);
}

namespace {

fire_and_forget IniciarDictado(std::shared_ptr<VozWindows::Estado> e, std::function<void(EncodableMap)> evento,
                               std::function<void(std::function<void()>)> publicar,
                               std::shared_ptr<Resultado> resultado) {
  try {
    co_await resume_background();
    if (!e->dictado) {
      e->dictado = SpeechRecognizer(Windows::Globalization::Language(L"es-MX"));
      e->dictado.Constraints().Append(
          SpeechRecognitionTopicConstraint(SpeechRecognitionScenario::Dictation, L"dictado"));
      auto compilacion = co_await e->dictado.CompileConstraintsAsync();
      if (compilacion.Status() != SpeechRecognitionResultStatus::Success) {
        e->dictado = nullptr;
        publicar([resultado] { resultado->Error("voz", "No pude preparar el dictado en español."); });
        co_return;
      }
      e->dictado.Timeouts().InitialSilenceTimeout(std::chrono::seconds(6));
      e->dictado.Timeouts().EndSilenceTimeout(std::chrono::milliseconds(1100));
      // Lo que va entendiendo, en vivo
      e->dictado.HypothesisGenerated([evento](auto&&, SpeechRecognitionHypothesisGeneratedEventArgs const& a) {
        evento(EncodableMap{{EncodableValue("tipo"), EncodableValue("parcial")},
                            {EncodableValue("texto"), EncodableValue(to_string(a.Hypothesis().Text()))}});
      });
    }
    e->operacion = e->dictado.RecognizeAsync();
    auto r = co_await e->operacion;
    e->operacion = nullptr;
    auto texto = to_string(r.Text());
    auto estado = r.Status();
    publicar([resultado, texto, estado] {
      if (estado == SpeechRecognitionResultStatus::Success) {
        resultado->Success(EncodableValue(texto));
      } else if (estado == SpeechRecognitionResultStatus::TimeoutExceeded ||
                 estado == SpeechRecognitionResultStatus::UserCanceled) {
        resultado->Success(EncodableValue(std::string()));
      } else {
        resultado->Error("voz", "El reconocedor de Windows no pudo entenderte.");
      }
    });
  } catch (hresult_canceled const&) {
    e->operacion = nullptr;
    publicar([resultado] { resultado->Success(EncodableValue(std::string())); });
  } catch (hresult_error const& error) {
    e->operacion = nullptr;
    auto codigo = CodigoError(error.code());
    auto mensaje = to_string(error.message());
    publicar([resultado, codigo, mensaje] { resultado->Error(codigo, mensaje); });
  }
}

fire_and_forget CambiarDespertador(std::shared_ptr<VozWindows::Estado> e, bool activar,
                                   std::function<void(EncodableMap)> evento) {
  try {
    co_await resume_background();
    if (!activar) {
      if (e->despertadorActivo) {
        e->despertadorActivo = false;
        co_await e->despertador.ContinuousRecognitionSession().CancelAsync();
      }
      co_return;
    }
    if (e->despertadorActivo) co_return;
    if (!e->despertador) {
      // Solo estas frases: el reconocedor no necesita internet ni transcribe nada más
      e->despertador = SpeechRecognizer(Windows::Globalization::Language(L"es-MX"));
      auto frases = single_threaded_vector<hstring>({L"hola visión", L"oye visión", L"hola vision", L"oye vision"});
      e->despertador.Constraints().Append(SpeechRecognitionListConstraint(frases, L"despertar"));
      // Para interrumpirla mientras habla. Sin «para» suelto: Visión lo dice a menudo («para que…»)
      auto callar = single_threaded_vector<hstring>({L"cállate", L"cállate visión", L"silencio", L"basta", L"basta visión",
                                                      L"detente", L"visión detente", L"visión para", L"para visión", L"ya visión"});
      e->despertador.Constraints().Append(SpeechRecognitionListConstraint(callar, L"callar"));
      auto compilacion = co_await e->despertador.CompileConstraintsAsync();
      if (compilacion.Status() != SpeechRecognitionResultStatus::Success) {
        e->despertador = nullptr;
        co_return;
      }
      e->despertador.ContinuousRecognitionSession().AutoStopSilenceTimeout(std::chrono::hours(24));
      e->despertador.ContinuousRecognitionSession().ResultGenerated(
          [evento](auto&&, SpeechContinuousRecognitionResultGeneratedEventArgs const& a) {
            auto confianza = a.Result().Confidence();
            if (confianza == SpeechRecognitionConfidence::High || confianza == SpeechRecognitionConfidence::Medium) {
              // «despertar» o «callar», según qué lista de frases reconoció
              auto tipo = a.Result().Constraint() ? to_string(a.Result().Constraint().Tag()) : std::string("despertar");
              evento(EncodableMap{{EncodableValue("tipo"), EncodableValue(tipo)}});
            }
          });
      // Si Windows corta la sesión (p. ej. otro programa usa el micrófono), se avisa para reactivarla
      e->despertador.ContinuousRecognitionSession().Completed(
          [e, evento](auto&&, SpeechContinuousRecognitionCompletedEventArgs const&) {
            if (e->despertadorActivo) {
              e->despertadorActivo = false;
              evento(EncodableMap{{EncodableValue("tipo"), EncodableValue("despertador_detenido")}});
            }
          });
    }
    co_await e->despertador.ContinuousRecognitionSession().StartAsync();
    e->despertadorActivo = true;
  } catch (hresult_error const& error) {
    e->despertadorActivo = false;
    evento(EncodableMap{{EncodableValue("tipo"), EncodableValue("error")},
                        {EncodableValue("codigo"), EncodableValue(CodigoError(error.code()))}});
  }
}

}  // namespace

// Grabación de una frase con detección de voz: mide el ruido del ambiente, empieza a contar cuando hablas
// por encima de él y corta tras ~0,7 s de silencio (o a los 7 s si no dijiste nada, o a los 25 s como máximo).
// Así Whisper nunca recibe silencio, que es cuando se «inventa» frases.
void VozWindows::Grabar(std::shared_ptr<Resultado> resultado) {
  if (estado_->grabando.exchange(true)) {
    resultado->Error("voz", "Ya estoy escuchando.");
    return;
  }
  estado_->cortarGrabacion = false;
  auto e = estado_;
  std::thread([this, e, resultado] {
    constexpr int kTasa = 16000, kBloque = 1600;  // bloques de 100 ms
    WAVEFORMATEX formato{WAVE_FORMAT_PCM, 1, kTasa, kTasa * 2, 2, 16, 0};
    HANDLE aviso = CreateEvent(nullptr, FALSE, FALSE, nullptr);
    HWAVEIN mic = nullptr;
    if (waveInOpen(&mic, WAVE_MAPPER, &formato, reinterpret_cast<DWORD_PTR>(aviso), 0, CALLBACK_EVENT) != MMSYSERR_NOERROR) {
      CloseHandle(aviso);
      e->grabando = false;
      Publicar([resultado] { resultado->Error("microfono", "No pude abrir el micrófono."); });
      return;
    }
    std::vector<std::vector<short>> memorias(4, std::vector<short>(kBloque));
    std::vector<WAVEHDR> cabeceras(4);
    for (int i = 0; i < 4; i++) {
      cabeceras[i] = WAVEHDR{reinterpret_cast<LPSTR>(memorias[i].data()), kBloque * 2};
      waveInPrepareHeader(mic, &cabeceras[i], sizeof(WAVEHDR));
      waveInAddBuffer(mic, &cabeceras[i], sizeof(WAVEHDR));
    }
    waveInStart(mic);

    std::vector<short> audio;
    double ruido = 0;
    int bloques = 0, silencio = 0;
    bool hablo = false;
    while (!e->cortarGrabacion) {
      WaitForSingleObject(aviso, 300);
      for (auto& c : cabeceras) {
        if (!(c.dwFlags & WHDR_DONE)) continue;
        auto* muestras = reinterpret_cast<short*>(c.lpData);
        size_t n = c.dwBytesRecorded / 2;
        double suma = 0;
        for (size_t k = 0; k < n; k++) suma += double(muestras[k]) * muestras[k];
        double rms = n ? std::sqrt(suma / n) : 0;
        audio.insert(audio.end(), muestras, muestras + n);
        bloques++;
        if (bloques <= 3) {
          ruido = std::max(ruido, rms);  // primeros 300 ms: ruido del ambiente
        } else {
          bool voz = rms > std::max(450.0, ruido * 2.5);
          if (voz) {
            if (!hablo) Publicar([this] { Evento(EncodableMap{{EncodableValue("tipo"), EncodableValue("hablando")}}); });
            hablo = true;
            silencio = 0;
          } else if (hablo) {
            silencio++;
          }
        }
        c.dwFlags &= ~WHDR_DONE;
        waveInAddBuffer(mic, &c, sizeof(WAVEHDR));
      }
      // Fin de frase: 0,7 s de silencio tras hablar; sin voz en 7 s, se rinde; 25 s como máximo
      if ((hablo && silencio >= 7) || (!hablo && bloques >= 70) || bloques >= 250) break;
    }
    waveInStop(mic);
    waveInReset(mic);
    for (auto& c : cabeceras) waveInUnprepareHeader(mic, &c, sizeof(WAVEHDR));
    waveInClose(mic);
    CloseHandle(aviso);

    std::string ruta;
    if (hablo) {
      // WAV de 16 kHz, 16 bits, mono (el formato que espera Whisper)
      wchar_t temp[MAX_PATH];
      GetTempPathW(MAX_PATH, temp);
      std::wstring archivo = std::wstring(temp) + L"vision-dictado.wav";
      std::ofstream f(archivo, std::ios::binary);
      uint32_t datos = static_cast<uint32_t>(audio.size() * 2), total = 36 + datos, fmt = 16, tasa = kTasa, bps = kTasa * 2;
      uint16_t pcm = 1, canales = 1, bloque = 2, bits = 16;
      f.write("RIFF", 4); f.write(reinterpret_cast<char*>(&total), 4); f.write("WAVEfmt ", 8);
      f.write(reinterpret_cast<char*>(&fmt), 4); f.write(reinterpret_cast<char*>(&pcm), 2); f.write(reinterpret_cast<char*>(&canales), 2);
      f.write(reinterpret_cast<char*>(&tasa), 4); f.write(reinterpret_cast<char*>(&bps), 4); f.write(reinterpret_cast<char*>(&bloque), 2);
      f.write(reinterpret_cast<char*>(&bits), 2); f.write("data", 4); f.write(reinterpret_cast<char*>(&datos), 4);
      f.write(reinterpret_cast<char*>(audio.data()), datos);
      f.close();
      ruta = to_string(archivo);
    }
    e->grabando = false;
    Publicar([resultado, ruta] { resultado->Success(EncodableValue(ruta)); });
  }).detach();
}

// Reproduce un WAV (la voz de Piper) y responde cuando termina de sonar (o cuando lo corta «parar»)
void VozWindows::Reproducir(const std::string& ruta, std::shared_ptr<Resultado> resultado) {
  std::thread([this, archivo = to_hstring(ruta), resultado] {
    PlaySoundW(archivo.c_str(), nullptr, SND_FILENAME | SND_SYNC | SND_NODEFAULT);
    Publicar([resultado] { resultado->Success(); });
  }).detach();
}

void VozWindows::Despertador(bool activar) {
  CambiarDespertador(estado_, activar, [this](EncodableMap datos) { Publicar([this, datos] { Evento(datos); }); });
}
