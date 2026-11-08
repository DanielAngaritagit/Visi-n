#include "flutter_window.h"

#include <optional>

#include "flutter/generated_plugin_registrant.h"

namespace {

// Tecla Copilot: el teclado la envía como Win + Shift + F23 y Windows la reserva (sin Copilot abre
// Configuración), así que un atajo normal nunca llega. Este gancho la ve antes que Windows, se la queda
// y avisa a Visión; las demás teclas pasan intactas.
constexpr UINT kMensajeCopilot = WM_APP + 78;
HWND ventana_copilot = nullptr;
HHOOK gancho_copilot = nullptr;

LRESULT CALLBACK GanchoTeclado(int codigo, WPARAM wparam, LPARAM lparam) {
  const auto* tecla = reinterpret_cast<KBDLLHOOKSTRUCT*>(lparam);
  if (codigo == HC_ACTION && tecla->vkCode == VK_F23 &&
      ((GetAsyncKeyState(VK_LWIN) | GetAsyncKeyState(VK_RWIN)) & 0x8000)) {
    if (wparam == WM_KEYDOWN || wparam == WM_SYSKEYDOWN) {
      // Una tecla «vacía» para que al soltar Win no se abra el menú Inicio
      INPUT vacia[2] = {};
      vacia[0].type = vacia[1].type = INPUT_KEYBOARD;
      vacia[0].ki.wVk = vacia[1].ki.wVk = 0xFF;
      vacia[1].ki.dwFlags = KEYEVENTF_KEYUP;
      SendInput(2, vacia, sizeof(INPUT));
      PostMessage(ventana_copilot, kMensajeCopilot, 0, 0);
    }
    return 1;
  }
  return CallNextHookEx(gancho_copilot, codigo, wparam, lparam);
}

}  // namespace

FlutterWindow::FlutterWindow(const flutter::DartProject& project)
    : project_(project) {}

FlutterWindow::~FlutterWindow() {}

bool FlutterWindow::OnCreate() {
  if (!Win32Window::OnCreate()) {
    return false;
  }

  RECT frame = GetClientArea();

  // The size here must match the window dimensions to avoid unnecessary surface
  // creation / destruction in the startup path.
  flutter_controller_ = std::make_unique<flutter::FlutterViewController>(
      frame.right - frame.left, frame.bottom - frame.top, project_);
  // Ensure that basic setup of the controller was successful.
  if (!flutter_controller_->engine() || !flutter_controller_->view()) {
    return false;
  }
  RegisterPlugins(flutter_controller_->engine());
  voz_ = std::make_unique<VozWindows>(flutter_controller_->engine()->messenger(), GetHandle());
  ventana_copilot = GetHandle();
  gancho_copilot = SetWindowsHookExW(WH_KEYBOARD_LL, GanchoTeclado, GetModuleHandle(nullptr), 0);
  SetChildContent(flutter_controller_->view()->GetNativeWindow());

  // Con --oculto (inicio de Windows) la ventana no aparece: Visión espera en la bandeja
  if (!wcsstr(::GetCommandLineW(), L"--oculto")) {
    flutter_controller_->engine()->SetNextFrameCallback([&]() {
      this->Show();
    });
  }

  // Flutter can complete the first frame before the "show window" callback is
  // registered. The following call ensures a frame is pending to ensure the
  // window is shown. It is a no-op if the first frame hasn't completed yet.
  flutter_controller_->ForceRedraw();

  return true;
}

void FlutterWindow::OnDestroy() {
  if (gancho_copilot) UnhookWindowsHookEx(gancho_copilot);
  gancho_copilot = nullptr;
  voz_ = nullptr;
  if (flutter_controller_) {
    flutter_controller_ = nullptr;
  }

  Win32Window::OnDestroy();
}

LRESULT
FlutterWindow::MessageHandler(HWND hwnd, UINT const message,
                              WPARAM const wparam,
                              LPARAM const lparam) noexcept {
  // Give Flutter, including plugins, an opportunity to handle window messages.
  if (flutter_controller_) {
    std::optional<LRESULT> result =
        flutter_controller_->HandleTopLevelWindowProc(hwnd, message, wparam,
                                                      lparam);
    if (result) {
      return *result;
    }
  }

  switch (message) {
    case kMensajeVoz:  // resultados del reconocedor de voz, ya en el hilo de la ventana
      if (voz_) voz_->Despachar();
      return 0;
    case kMensajeCopilot:  // se presionó la tecla Copilot: Visión aparece y escucha
      if (voz_) voz_->Avisar("atajo");
      return 0;
    case WM_FONTCHANGE:
      flutter_controller_->engine()->ReloadSystemFonts();
      break;
  }

  return Win32Window::MessageHandler(hwnd, message, wparam, lparam);
}
