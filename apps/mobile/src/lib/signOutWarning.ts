import { t } from '@xiaodouya/shared';

/**
 * 退出登录前要不要提醒、提醒什么。没有没传的内容时是 null。
 * 在等家庭记录空间的记录（见 RecordStore 的 `waitingCount`）联网也传不上去，不能照常建议“联网传完再退出”。
 */
export function signOutWarning({
  pendingCount,
  waitingCount,
  pendingFiles,
}: {
  pendingCount: number;
  waitingCount: number;
  pendingFiles: number;
}): string | null {
  if (pendingCount === 0 && pendingFiles === 0) return null;
  const text = t().family;
  if (waitingCount > 0 && waitingCount === pendingCount && pendingFiles === 0) {
    return text.pendingSpaceFullWarn(pendingCount);
  }
  const warn = text.pendingWarn(
    pendingCount ? text.pendingRecords(pendingCount) : '',
    pendingCount && pendingFiles ? text.pendingAnd : '',
    pendingFiles ? text.pendingFiles(pendingFiles) : '',
  );
  return waitingCount > 0 ? warn + text.pendingSomeWaiting(waitingCount) : warn;
}
