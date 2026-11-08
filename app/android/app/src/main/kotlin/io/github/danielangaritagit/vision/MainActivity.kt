package io.github.danielangaritagit.vision

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// Canal «vision/android»: las apps instaladas en el celular («abre WhatsApp», «abre Among Us»…)
//   apps  → [{name, id}] de las apps que se pueden abrir (las del cajón de aplicaciones)
//   abrir → abre una app por su paquete; true si se pudo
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
                "abrir" -> {
                    val intento = (llamada.arguments as? String)?.let { packageManager.getLaunchIntentForPackage(it) }
                    if (intento != null) startActivity(intento.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    resultado.success(intento != null)
                }
                else -> resultado.notImplemented()
            }
        }
    }
}
