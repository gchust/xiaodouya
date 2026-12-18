import { beforeEach, describe, expect, it, vi } from 'vitest';

const report = vi.fn();
const marks: boolean[] = [];
let core: () => Promise<unknown>;
const appState = { currentState: 'background' as string };

vi.mock('react-native', () => ({ AppState: appState }));
vi.mock('../modules/background-sync', () => ({ BackgroundSyncNative: { report } }));
vi.mock('../src/data/pendingSync', () => ({
  markPendingSyncTask: (inTask: boolean) => marks.push(inTask),
}));
vi.mock('../src/data/services', () => ({ getCoreServices: () => core() }));
vi.mock('../src/widgets/controller', () => ({ refreshWidgets: async () => {} }));
vi.mock('../src/lib/storedSession', () => ({
  readStoredSession: async () => ({ token: 'fake-token', serverUrl: null }),
}));

const { runPendingSync } = await import('../src/lib/pendingSyncTask');

describe('后台补传的 Headless JS 任务', () => {
  beforeEach(() => {
    report.mockClear();
    marks.length = 0;
    appState.currentState = 'background';
  });

  // RN 的 AppRegistry.startHeadlessTask：任务抛出普通错误时只打日志，不通知原生任务结束，
  // WorkManager 那边要干等到 90 秒超时才重试。
  it('出错也正常结束，不报结果（原生默认还有没传的，会再来）', async () => {
    core = async () => {
      throw new Error('数据库打不开');
    };
    await expect(runPendingSync()).resolves.toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    expect(marks).toEqual([true, false]);
  });

  it('传完了报还有没有能传的', async () => {
    core = async () => ({
      api: { token: null, baseUrl: '' },
      engine: { retryNow: async () => 'ok' },
      store: { getSnapshot: () => ({ pendingCount: 0, waitingCount: 0 }) },
    });
    await runPendingSync();
    expect(report).toHaveBeenCalledWith(false);
  });

  // 模拟器上断网时点“立即同步”，一分多钟没结果：一轮失败后排的补传 30 秒后在前台跑了，
  // 把正在传的请求当卡住的放弃重来，用户等的那一轮又多挂一个时限。前台的引擎自己会重试。
  it('App 在前台：不动引擎，直接结束（失败了、退到后台会再排）', async () => {
    appState.currentState = 'active';
    const retryNow = vi.fn(async () => 'ok');
    core = async () => ({
      api: { token: null, baseUrl: '' },
      engine: { retryNow },
      store: { getSnapshot: () => ({ pendingCount: 1, waitingCount: 0 }) },
    });
    await runPendingSync();
    expect(retryNow).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith(false);
  });
});
