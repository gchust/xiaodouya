import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LocalDb, RecordStore, type StoredRecord } from '../src/data/store';

/**
 * 小工具什么时候重画（`scheduleWidgetRefresh`）。React Native 在 App 不在前台、又没有后台任务时
 * 不走 JS 定时器，这里用假定时器模拟：不推进时间，定时器就永远不触发。
 */

const env = vi.hoisted(() => ({
  appState: 'active' as string,
  drawn: [] as string[],
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: {
    get currentState() {
      return env.appState;
    },
  },
}));
vi.mock('react-native-android-widget', () => ({
  requestWidgetUpdate: async ({ widgetName }: { widgetName: string }) => {
    env.drawn.push(widgetName);
  },
}));
// 后台补传要原生模块（modules/background-sync），这里不测它。
vi.mock('../src/data/pendingSync', () => ({ schedulePendingSync: () => {} }));
vi.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000000' }));
vi.mock('../src/widgets/views', () => ({
  widgetNames: ['FeedWidget', 'SleepWidget'],
  renderWidgetFor: () => null,
  buttonOf: () => 'feed',
}));
vi.mock('../src/widgets/avatarCache', () => ({
  readWidgetAvatar: async () => null,
  updateWidgetAvatar: async () => false,
}));
vi.mock('../src/lib/storedSession', () => ({
  readStoredSession: async () => ({ token: null, serverUrl: null, me: null }),
}));
vi.mock('../src/lib/locale', () => ({
  applyLocale: () => 'zh',
  applyClockStyle: () => '24h',
}));
vi.mock('../src/lib/config', () => ({ DEFAULT_API_URL: '', IS_E2E: false }));

class MemoryDb implements LocalDb {
  records = new Map<string, StoredRecord>();
  meta = new Map<string, string>();
  async loadAll() {
    return [...this.records.values()];
  }
  async put(r: StoredRecord) {
    this.records.set(r.id, r);
  }
  async putMany(rs: StoredRecord[]) {
    for (const r of rs) this.records.set(r.id, r);
  }
  async getCursor() {
    return 0;
  }
  async getMeta(key: string) {
    return this.meta.get(key) ?? null;
  }
  async setMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
  async deleteCollections() {}
  async clear() {
    this.records.clear();
  }
}

vi.mock('../src/data/services', async () => {
  const db = new MemoryDb();
  const store = new RecordStore(db);
  await store.load();
  const core = { db, store };
  return { getCoreServices: async () => core };
});

/** 只让 Promise 往下走，不推进假定时器。 */
async function settle() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

// 每条用例都重新加载一遍 controller（连着整个 App 的模块），机器忙的时候光加载就超过默认的 5 秒，
// 用例还没开始断言就超时了（2026-12-15，负载 50 以上时反复出现）。断言用的是假定时器，不受这个时限影响。
vi.setConfig({ testTimeout: 30_000 });

async function loadController() {
  vi.resetModules();
  return import('../src/widgets/controller');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  env.appState = 'active';
  env.drawn = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduleWidgetRefresh', () => {
  it('App 在前台时合并短时间内的多次变化，只画一次', async () => {
    const { scheduleWidgetRefresh } = await loadController();
    scheduleWidgetRefresh();
    scheduleWidgetRefresh();
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(env.drawn).toEqual(['FeedWidget', 'SleepWidget']);
  });

  it('App 不在前台时（JS 定时器停着）马上画，不等定时器', async () => {
    const { scheduleWidgetRefresh } = await loadController();
    env.appState = 'background';
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual(['FeedWidget', 'SleepWidget']);
  });

  it('在 App 里记完马上回桌面：还在等的那次重画在离开前台时就做掉', async () => {
    const { scheduleWidgetRefresh } = await loadController();
    // 记录写入，开始等合并。
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual([]);
    // 没等到就回了桌面，AppState 的监听又调了一次。
    env.appState = 'background';
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual(['FeedWidget', 'SleepWidget']);
  });

  it('不在前台时一连串的变化合并成一次（排着的那次开始时才读数据）', async () => {
    const { scheduleWidgetRefresh } = await loadController();
    env.appState = 'background';
    scheduleWidgetRefresh();
    scheduleWidgetRefresh();
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual(['FeedWidget', 'SleepWidget']);
    // 画完之后的新变化还要再画。
    scheduleWidgetRefresh();
    await settle();
    expect(env.drawn).toEqual(['FeedWidget', 'SleepWidget', 'FeedWidget', 'SleepWidget']);
  });
});
