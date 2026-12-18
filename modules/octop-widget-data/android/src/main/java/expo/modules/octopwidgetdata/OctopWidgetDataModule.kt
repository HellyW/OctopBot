package expo.modules.octopwidgetdata

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Writes the widget snapshot (see `src/core/widget-snapshot.ts`) to the
 * SharedPreferences the AppWidget provider reads, then broadcasts an
 * update so placed widgets re-render. The prefs name/key and the provider
 * class name must match `plugins/with-widgets.js`, which generates the
 * provider into the app module at prebuild time.
 */
class OctopWidgetDataModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("OctopWidgetData")

    AsyncFunction("setSnapshot") { json: String ->
      val ctx = context
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY, json)
        .apply()
      val manager = AppWidgetManager.getInstance(ctx)
      val provider = ComponentName(ctx, PROVIDER_CLASS)
      val ids = manager.getAppWidgetIds(provider)
      if (ids.isNotEmpty()) {
        val intent = Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE).apply {
          component = provider
          putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
        }
        ctx.sendBroadcast(intent)
      }
    }
  }

  companion object {
    const val PREFS = "octop_widget"
    const val KEY = "snapshot"
    const val PROVIDER_CLASS = "com.tencent.octopbot.widget.OctopWidgetProvider"
  }
}
