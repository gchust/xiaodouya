package expo.modules.backgroundsync

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/** 在 Application.onCreate 里装好，比任何 fetch 都早；小工具和后台任务冷启动时也走这里。 */
class BackgroundSyncPackage : Package {
  override fun createApplicationLifecycleListeners(
    context: Context,
  ): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) {
          HttpTimeouts.install()
        }
      },
    )
}
