package io.github.danielangaritagit.vision

import android.content.Intent
import android.provider.AlarmClock
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// Canal «vision/android»: las apps instaladas en el celular («abre WhatsApp», «abre Among Us»…)
//   apps  → [{name, id}] de las apps que se pueden abrir (las del cajón de aplicaciones)
//   abrir → abre una app por su paquete; true si se pudo
//   alarma {hora, minuto, texto} · temporizador {segundos, texto} → en el Reloj del celular; true si se pudo
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "vision/android").setMethodCallHandler { llamada, resultado ->
            when (llamada.method) {
                "apps" -> {
                    val pm = packageManager
                    val cajon = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                    val apps = pm.queryIntentActivities(cajon, 0)
                        .filter { it.activityInfo.packageName != packageName }
                        .map { mapOf("name" to it.loadLabel(pm).toString(), "id" to it.activityInfo.packageName) }
                        .distinctBy { it["id"] }
                    resultado.success(apps)
                }
                // Alarmas y temporizadores en el Reloj del celular (en el Redmi, su app Reloj), sin abrirlo
                "alarma" -> {
                    val a = llamada.arguments as Map<*, *>
                    val intento = Intent(AlarmClock.ACTION_SET_ALARM)
                        .putExtra(AlarmClock.EXTRA_HOUR, (a["hora"] as Number).toInt())
                        .putExtra(AlarmClock.EXTRA_MINUTES, (a["minuto"] as Number).toInt())
                        .putExtra(AlarmClock.EXTRA_MESSAGE, (a["texto"] as? String) ?: "Visión")
                        .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    resultado.success(abrirReloj(intento))
                }
                "temporizador" -> {
                    val a = llamada.arguments as Map<*, *>
                    val intento = Intent(AlarmClock.ACTION_SET_TIMER)
                        .putExtra(AlarmClock.EXTRA_LENGTH, (a["segundos"] as Number).toInt())
                        .putExtra(AlarmClock.EXTRA_MESSAGE, (a["texto"] as? String) ?: "Visión")
                        .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                    resultado.success(abrirReloj(intento))
                }
                "abrir" -> {
                    val intento = (llamada.arguments as? String)?.let { packageManager.getLaunchIntentForPackage(it) }
                    if (intento != null) startActivity(intento.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    resultado.success(intento != null)
                }
                else -> resultado.notImplemented()
            }
        }
    }

    private fun abrirReloj(intento: Intent): Boolean = try {
        startActivity(intento.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
    } catch (e: Exception) { false } // sin app de reloj que lo acepte
}
