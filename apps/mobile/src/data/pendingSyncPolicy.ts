/** 后台补传的判断，不碰原生模块，测试里直接用。 */

interface Counts {
  pendingCount: number;
  waitingCount: number;
}

/** 还有能传的记录。在等家庭记录空间的不算：要等腾出空间，补传也传不上去（F-190）。 */
export function hasSendable(counts: Counts): boolean {
  return counts.pendingCount > counts.waitingCount;
}

/** 小工具的定时刷新多久同步一次家人的记录。 */
export const WIDGET_STALE_SYNC_MS = 10 * 60_000;

/**
 * 小工具定时刷新时要不要同步：离上次成功太久，或者还有没传上去的。
 * 原来只看前者，刚同步过一次、之后记的没传上去的话，要再等 10 分钟。
 */
export function shouldSyncOnWidgetTick(input: Counts & { syncedAt: number; now: number }): boolean {
  return hasSendable(input) || input.now - input.syncedAt >= WIDGET_STALE_SYNC_MS;
}
