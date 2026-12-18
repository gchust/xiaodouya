package expo.modules.backgroundsync

import android.content.Context
import androidx.concurrent.futures.CallbackToFutureAdapter
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import com.google.common.util.concurrent.ListenableFuture
import java.util.concurrent.TimeUnit

/**
 * 还有记录没传上去时，App 不在前台也要补传。原来失败后的重试靠 JS 定时器，App 一退到后台就停了
 * （见 PITFALLS“App 不在前台时 JS 定时器不走”）：半夜记完锁屏、这一次恰好没传上去，
 * 就要等下次打开 App，家人那边一直看不到。
 *
 * 交给 WorkManager：有网时才跑，失败了按指数退避再来，App 被划掉、手机重启后也还在。
 * 跑的时候起一个 Headless JS 任务（`PendingSync.TASK`，在 index.ts 注册），由 JS 同步一轮，
 * 再告诉这里还有没有没传的（`report`），有就 `retry`。JS 只有一份运行环境、数据库只有一个写入者的约定不变。
 */
object PendingSync {
  const val TASK = "XiaodouyaPendingSync"
  private const val WORK_NAME = "xiaodouya.pending-sync"
  private const val FIRST_DELAY_SECONDS = 30L
  private const val BACKOFF_SECONDS = 60L
  /** 连这么多次都不行就先不排了，下次记录或打开 App 时会重新排上。退避到后面一次要隔好几个小时。 */
  const val MAX_ATTEMPTS = 12
  /** 任务开始时当成还有没传的：JS 没来得及说（超时、出错）就再试。 */
  @Volatile var stillPending = true

  /** REPLACE：已经在退避里等了很久的那次，换成 30 秒后就跑。 */
  fun schedule(context: Context) {
    val request =
      OneTimeWorkRequestBuilder<PendingSyncWorker>()
        .setConstraints(
          Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build(),
        )
        .setInitialDelay(FIRST_DELAY_SECONDS, TimeUnit.SECONDS)
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
        .build()
    WorkManager.getInstance(context)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, request)
  }

  fun cancel(context: Context) {
    WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
  }
}

class PendingSyncWorker(context: Context, params: WorkerParameters) :
  ListenableWorker(context, params), HeadlessJsTaskEventListener {
  private var taskId = -1
  private var completer: CallbackToFutureAdapter.Completer<Result>? = null
  private var reactContext: ReactContext? = null

  override fun startWork(): ListenableFuture<Result> =
    CallbackToFutureAdapter.getFuture { completer ->
      this.completer = completer
      PendingSync.stillPending = true
      UiThreadUtil.runOnUiThread { startReact() }
      "xiaodouya.pending-sync"
    }

  /** 和 react-native-android-widget 的 HeadlessJsTaskWorker 一样：进程是冷启动的话先把 React 起起来。 */
  private fun startReact() {
    val host = (applicationContext as? ReactApplication)?.reactHost
    if (host == null) {
      completer?.set(Result.failure())
      return
    }
    val current = host.currentReactContext
    if (current != null) {
      startTask(current)
      return
    }
    host.addReactInstanceEventListener(
      object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          startTask(context)
        }
      },
    )
    host.start()
  }

  private fun startTask(context: ReactContext) {
    UiThreadUtil.runOnUiThread {
      val tasks = HeadlessJsTaskContext.getInstance(context)
      reactContext = context
      tasks.addTaskEventListener(this)
      try {
        taskId =
          tasks.startTask(
            HeadlessJsTaskConfig(PendingSync.TASK, Arguments.createMap(), TASK_TIMEOUT_MS, true),
          )
      } catch (_: IllegalStateException) {
        tasks.removeTaskEventListener(this)
        completer?.set(Result.retry())
      }
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) {}

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (taskId != this.taskId) return
    cleanUp()
    val retry = PendingSync.stillPending && runAttemptCount < PendingSync.MAX_ATTEMPTS
    completer?.set(if (retry) Result.retry() else Result.success())
  }

  override fun onStopped() {
    super.onStopped()
    cleanUp()
  }

  private fun cleanUp() {
    val context = reactContext ?: return
    UiThreadUtil.runOnUiThread {
      HeadlessJsTaskContext.getInstance(context).removeTaskEventListener(this)
    }
  }

  private companion object {
    /** JS 那边同步一轮最多约 45 秒（`SyncEngine` 的请求时限），再留点余量。 */
    const val TASK_TIMEOUT_MS = 90_000L
  }
}
