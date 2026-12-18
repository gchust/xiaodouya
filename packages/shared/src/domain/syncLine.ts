/**
 * “今天”页标题下面那一行同步状态说什么。原来只分“离线”和“正在同步”，没连上服务器、请求卡住、
 * 要更新 App 都写成“离线中 · 已安全保存在手机上”或者一直“正在同步”，记的人以为传上去了，
 * 家人那边却看不到（2026-12-17）。现在要说清楚：有几条只在这台手机上，为什么没传上去。
 */

/** 和 App 的 `SyncProblem` 一样。 */
export type SyncLineProblem = 'noNetwork' | 'network' | 'server' | 'upgrade' | 'client';

export interface SyncLineInput {
  status: 'idle' | 'syncing' | 'offline';
  problem: SyncLineProblem | null;
  /** 没传上去的条数，含在等记录空间的。 */
  pendingCount: number;
  /** 其中因为家庭的记录空间满了在等的（F-190）。 */
  waitingCount: number;
  lastSuccessAt: number | null;
  /** 用户点了“立即同步”、还在等结果。 */
  userRetrying?: boolean;
}

/**
 * 上次同步失败、正在退避重试。重试时状态是 syncing，但原因还留着（网络刚恢复、重新开始时引擎会清掉，那是新的尝试）：断网时每次重试要挂到
 * 时限（40 秒）才失败，按 syncing 显示的话这一行大部分时间写“正在同步”，没传上去只闪几秒，
 * 和修之前卡住时看起来一样（2026-12-18 模拟器上断两分钟看到的）。
 */
export function syncFailed(input: Pick<SyncLineInput, 'status' | 'problem'>): boolean {
  return input.status === 'offline' || (input.status === 'syncing' && input.problem !== null);
}

/** 用户能做什么不一样的几种原因。`client`（服务器不收这一批）对用户来说和没连上一样。 */
export type SyncLineReason = 'noNetwork' | 'network' | 'server' | 'upgrade';

export type SyncLine =
  | { kind: 'syncing'; count: number }
  /** 有记录只在这台手机上，家人看不到。 */
  | { kind: 'localOnly'; reason: SyncLineReason; count: number }
  /** 自己的都传了，但没连上，家人的新记录可能还没到。 */
  | { kind: 'notUpdated'; reason: SyncLineReason; lastSuccessAt: number | null }
  | { kind: 'waitingForSpace'; count: number };

export function syncLine(input: SyncLineInput): SyncLine | null {
  const { problem, pendingCount, waitingCount } = input;
  const sending = pendingCount - waitingCount;
  // 用户点了就要看到在传，不然点了像没反应；结果由 Toast 说。
  if (input.userRetrying && sending > 0) return { kind: 'syncing', count: sending };
  if (syncFailed(input)) {
    const reason: SyncLineReason =
      problem === 'noNetwork' || problem === 'server' || problem === 'upgrade'
        ? problem
        : 'network';
    return pendingCount > 0
      ? { kind: 'localOnly', reason, count: pendingCount }
      : { kind: 'notUpdated', reason, lastSuccessAt: input.lastSuccessAt };
  }
  // 刚记的一条在开始同步前的一瞬间也是 idle：不说“只在这台手机上”，免得每记一条都闪一下。
  // 真没传上去的话，这一轮失败后会变成 offline。
  if (sending > 0) return { kind: 'syncing', count: sending };
  // 没在传：说“正在同步”的话，这一行会一直挂着，像是卡住了。
  if (waitingCount > 0) return { kind: 'waitingForSpace', count: waitingCount };
  return null;
}

/**
 * 这一行能不能点了马上同步。正在同步和等记录空间时点了也没用；要更新 App 时再试也是被挡回来，
 * 点了说“稍后会自动再试”是骗人（更新的提示另有地方，见 `/v1/app/update`）。
 */
export function syncLineTappable(line: SyncLine): boolean {
  if (line.kind !== 'localOnly' && line.kind !== 'notUpdated') return false;
  return line.reason !== 'upgrade';
}
