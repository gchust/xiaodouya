package expo.modules.backgroundsync

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class BackgroundSyncModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React 上下文还没准备好" }

  override fun definition() = ModuleDefinition {
    Name("BackgroundSync")

    /** 有记录没传上去：排一次后台补传。 */
    Function("schedule") { PendingSync.schedule(context) }

    /** 都传上去了（或者退出了登录）：取消排着的那次。 */
    Function("cancel") { PendingSync.cancel(context) }

    /** 后台任务同步完一轮后告诉 WorkManager 还要不要再来。 */
    Function("report") { stillPending: Boolean -> PendingSync.stillPending = stillPending }
  }
}
