package expo.modules.widgetrefresh

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WidgetRefreshModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React 上下文还没准备好" }

  override fun definition() = ModuleDefinition {
    Name("WidgetRefresh")

    AsyncFunction("schedule") { WidgetRefresh.schedule(context) }
  }
}
