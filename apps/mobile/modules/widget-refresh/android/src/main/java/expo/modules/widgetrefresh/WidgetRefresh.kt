package expo.modules.widgetrefresh

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * 没有远程推送（F-47），家人的记录只有这台手机同步了才到小工具上。小工具自己的定时刷新
 * （`updatePeriodMillis`）最短 30 分钟，靠的是系统给停着的 App 发广播，不少厂商的系统会拦掉，
 * 实际上就成了“打开 App 才更新”。这里再用 WorkManager 排一个 15 分钟（系统允许的最短间隔）的周期任务，
 * 走 JobScheduler，系统也会把它和别的任务攒在一起跑。
 *
 * 任务本身不跑 JS：给桌面上的一个小工具发一次更新，后面就是系统定时刷新的那条路
 * （`handleWidgetTick`：距离上次同步够久就同步一轮，再重画全部小工具）。JS 只有一份运行环境、
 * 数据库只有一个写入者的约定（见 widgets/taskHandler.tsx）因此不变。只发给一个：
 * 发给全部的话每个小工具各起一个后台任务，各自同步、各自把全部重画一遍。
 */
object WidgetRefresh {
  private const val WORK_NAME = "xiaodouya.widget-refresh"
  private const val INTERVAL_MINUTES = 15L

  /** 这个 App 在桌面上的任意一个小工具。 */
  fun anyWidget(context: Context): Pair<ComponentName, Int>? {
    val manager = runCatching { AppWidgetManager.getInstance(context) }.getOrNull() ?: return null
    for (info in manager.installedProviders) {
      if (info.provider.packageName != context.packageName) continue
      val ids = manager.getAppWidgetIds(info.provider)
      if (ids.isNotEmpty()) return info.provider to ids[0]
    }
    return null
  }

  /** 没放小工具的人不该为它多一个周期任务。 */
  fun schedule(context: Context) {
    val work = WorkManager.getInstance(context)
    if (anyWidget(context) == null) {
      work.cancelUniqueWork(WORK_NAME)
      return
    }
    val request =
      PeriodicWorkRequestBuilder<WidgetRefreshWorker>(INTERVAL_MINUTES, TimeUnit.MINUTES).build()
    // KEEP：每次打开 App、每次点小工具都会调到这里，不能把还没到点的那次一直往后推。
    work.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
  }

  fun cancel(context: Context) {
    WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
  }
}

class WidgetRefreshWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val target = WidgetRefresh.anyWidget(applicationContext)
    if (target == null) {
      // 小工具都移走了。下次放上去时，小工具的后台任务会重新排上。
      WidgetRefresh.cancel(applicationContext)
      return Result.success()
    }
    val (provider, widgetId) = target
    applicationContext.sendBroadcast(
      Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
        .setComponent(provider)
        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, intArrayOf(widgetId)),
    )
    return Result.success()
  }
}
