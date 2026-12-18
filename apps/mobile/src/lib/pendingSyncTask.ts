import { AppState } from 'react-native';
import { BackgroundSyncNative } from '../../modules/background-sync';
import { markPendingSyncTask } from '../data/pendingSync';
import { hasSendable } from '../data/pendingSyncPolicy';
import { getCoreServices } from '../data/services';
import { refreshWidgets } from '../widgets/controller';
import { DEFAULT_API_URL } from './config';
import { readStoredSession } from './storedSession';

/**
 * WorkManager 起的后台补传（PendingSync.kt）。界面在后台挂着时引擎在但定时器不走，这里等于
 * “手动同步”一次，卡住的请求放弃重发；界面不在的话只同步一轮。
 * 出错时不报结果，原生那边默认还有没传的，会再来。
 */
export async function runPendingSync(): Promise<void> {
  // 在前台时引擎自己有时限和重试。这时插一次手动同步会把正在传的请求当卡住的放弃，
  // 用户点“立即同步”等的那一轮又要多挂一个时限（模拟器上看到的）。之后失败或退到后台都会再排。
  if (AppState.currentState === 'active') {
    BackgroundSyncNative?.report(false);
    return;
  }
  markPendingSyncTask(true);
  try {
    const core = await getCoreServices();
    const { token, serverUrl } = await readStoredSession();
    if (!token) {
      // 退出了登录：没有可以传的地方，等重新登录后前台会传。
      BackgroundSyncNative?.report(false);
      return;
    }
    core.api.token = token;
    core.api.baseUrl = serverUrl ?? DEFAULT_API_URL;
    await core.engine.retryNow();
    BackgroundSyncNative?.report(hasSendable(core.store.getSnapshot()));
    await refreshWidgets(core).catch(() => {});
  } catch {
    // 不能往外抛：RN 对普通错误只打日志、不通知任务结束，WorkManager 要干等到 90 秒超时。
  } finally {
    markPendingSyncTask(false);
  }
}
