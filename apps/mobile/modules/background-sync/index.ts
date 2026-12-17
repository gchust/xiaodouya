import { requireOptionalNativeModule } from 'expo-modules-core';

interface NativeBackgroundSync {
  /** 排一次后台补传：有网时跑，30 秒后起，失败了指数退避。已经排着的换成这一次。 */
  schedule(): void;
  /** 都传上去了，取消排着的那次。 */
  cancel(): void;
  /** 后台补传任务里同步完一轮后调用：还有没传的就让 WorkManager 过一阵再来。 */
  report(stillPending: boolean): void;
}

/** iOS 上没有这个模块（`platforms` 只写了 android），调用方拿到 null 就什么都不做。 */
export const BackgroundSyncNative =
  requireOptionalNativeModule<NativeBackgroundSync>('BackgroundSync');

/** 和 PendingSync.kt 的 `TASK` 一致。 */
export const PENDING_SYNC_TASK = 'XiaodouyaPendingSync';
