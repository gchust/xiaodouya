import { BackgroundSyncNative } from '../../modules/background-sync';
import { hasSendable } from './pendingSyncPolicy';
import type { RecordStore } from './store';

/**
 * 正在跑的后台补传任务数：这时同步失败不用再排，WorkManager 按任务的结果退避。
 * 用计数：原生那边到时限会先结束上一个任务，它的 JS 可能还没跑完，下一个就开始了。
 */
let tasks = 0;

export function markPendingSyncTask(running: boolean): void {
  tasks = Math.max(0, tasks + (running ? 1 : -1));
}

/**
 * 还有没传上去的记录就排一次后台补传（见 modules/background-sync 的 PendingSync.kt）。
 * 一轮同步失败、App 退到后台、小工具记完没来得及传完时调用。
 */
export function schedulePendingSync(store: RecordStore): void {
  if (tasks > 0 || !BackgroundSyncNative) return;
  if (!hasSendable(store.getSnapshot())) return;
  try {
    BackgroundSyncNative.schedule();
  } catch {
    // 排不上也不影响前台：App 打开时照常同步。
  }
}

/** 都传上去了：排着的后台补传不用跑了，省得冷启动一次 JS 只为了说“没有要传的”。 */
export function cancelPendingSync(store?: RecordStore): void {
  if (tasks > 0 || !BackgroundSyncNative) return;
  if (store && hasSendable(store.getSnapshot())) return;
  try {
    BackgroundSyncNative.cancel();
  } catch {
    // 取消不了也没关系：任务跑起来发现没有要传的就结束。
  }
}
