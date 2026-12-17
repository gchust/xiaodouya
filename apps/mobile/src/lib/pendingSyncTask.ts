import { BackgroundSyncNative } from '../../modules/background-sync';
import { markPendingSyncTask } from '../data/pendingSync';
import { hasSendable } from '../data/pendingSyncPolicy';
import { getCoreServices } from '../data/services';
import { refreshWidgets } from '../widgets/controller';
import { DEFAULT_API_URL } from './config';
import { readStoredSession } from './storedSession';

/**
 * WorkManager 起的后台补传（PendingSync.kt）。界面在不在都可能跑：在的话引擎本来就在跑，
 * 这里等于“手动同步”一次，卡住的请求放弃重发；不在的话只同步一轮。
 * 出错时不报结果，原生那边默认还有没传的，会再来。
 */
export async function runPendingSync(): Promise<void> {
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
  } finally {
    markPendingSyncTask(false);
  }
}
