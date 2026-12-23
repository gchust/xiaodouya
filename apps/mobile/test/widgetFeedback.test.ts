import type { BabyData, EventData } from '@xiaodouya/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LocalDb, RecordStore, type StoredRecord } from '../src/data/store';
import { createWidgetFeedback } from '../src/widgets/feedback';
import type { WidgetFeedback } from '../src/widgets/views';

/**
 * 刚记好时的“已记好”提示（显示写死的钟点）不能卡住不回到“过了多久”：
 * 1. 到点（5 秒）就撤回，不等慢速或离线的后台同步结束；
 * 2. 打开 App（比如点“修改或撤销”进来改时间）后马上清掉，回桌面立刻显示改后的时长；
 * 3. 后台任务异常退出、定时器没跑时，按时间自动过期。
 */

interface RenderCall {
  name: string;
  shown: WidgetFeedback | undefined;
}

const env = vi.hoisted(() => ({
  appState: 'background' as string,
  renders: [] as RenderCall[],
  resolveSync: null as (() => void) | null,
  syncBlocking: false,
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
  requestWidgetUpdate: async ({
    widgetName,
    renderWidget,
  }: {
    widgetName: string;
    renderWidget: (info: { width: number; height: number }) => unknown;
  }) => {
    renderWidget({ width: 168, height: 168 });
    void widgetName;
  },
}));
// 后台补传要原生模块（modules/background-sync），这里不测它。
vi.mock('../src/data/pendingSync', () => ({ schedulePendingSync: () => {} }));
vi.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000000' }));
vi.mock('../src/widgets/views', () => ({
  widgetNames: ['FeedWidget'],
  renderWidgetFor: (
    name: string,
    _view: unknown,
    _ids: unknown,
    shown: WidgetFeedback | undefined,
  ) => {
    env.renders.push({ name, shown });
    return null;
  },
  buttonOf: () => 'feed',
}));
vi.mock('../src/widgets/avatarCache', () => ({
  readWidgetAvatar: async () => null,
  updateWidgetAvatar: async () => false,
}));
vi.mock('../src/lib/storedSession', () => ({
  readStoredSession: async () => ({
    token: 'tok',
    serverUrl: 'https://api.example.test',
    me: {
      user: { id: 'u1', displayName: '爸爸' },
      family: { id: 'f1', name: '测试家' },
      role: 'caregiver',
      label: '爸爸',
      prefs: {},
    },
  }),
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

const BABY_ID = '11111111-1111-4111-8111-111111111111';
const BASE_TIME = Date.UTC(2026, 11, 9, 4, 0, 0);

let activeCore: {
  db: MemoryDb;
  store: RecordStore;
  api: { token: string | null; baseUrl: string };
  engine: { syncOnce: () => Promise<void> };
};

vi.mock('../src/data/services', () => ({
  getCoreServices: async () => activeCore,
}));

async function setupCore() {
  const db = new MemoryDb();
  const store = new RecordStore(db, { now: () => Date.now() });
  await store.load();
  const baby: BabyData = { name: '测试豆', birthAt: BASE_TIME - 30 * 86_400_000 };
  const prevFeed: EventData = { type: 'feed', at: BASE_TIME - 3_600_000, ml: 120 };
  await store.write('baby', BABY_ID, baby);
  await store.write('event', 'prev-feed', prevFeed);
  activeCore = {
    db,
    store,
    api: { token: null, baseUrl: '' },
    engine: {
      syncOnce: () =>
        env.syncBlocking
          ? new Promise<void>((resolve) => {
              env.resolveSync = resolve;
            })
          : Promise.resolve(),
    },
  };
}

async function settle() {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

// 每条用例都重新加载一遍 controller（连着整个 App 的模块），机器忙的时候光加载就超过默认的 5 秒，
// 用例还没开始断言就超时了（2026-12-15，负载 50 以上时反复出现）。断言用的是假定时器，不受这个时限影响。
vi.setConfig({ testTimeout: 30_000 });

async function loadController() {
  vi.resetModules();
  return import('../src/widgets/controller');
}

const widgetProps = {
  renderWidget: () => {},
  widgetInfo: {
    widgetName: 'FeedWidget',
    widgetId: 1,
    width: 168,
    height: 168,
    screenInfo: {
      screenHeightDp: 800,
      screenWidthDp: 400,
      density: 2,
      densityDpi: 320,
      fontScale: 1,
    },
  },
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_TIME);
  env.appState = 'background';
  env.renders = [];
  env.resolveSync = null;
  env.syncBlocking = false;
  await setupCore();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('小工具“已记好”提示的撤回', () => {
  it('后台同步很慢时，5 秒一到就撤回“已记好”，不等同步结束', async () => {
    env.syncBlocking = true;
    const { handleWidgetClick } = await loadController();
    const click = handleWidgetClick('FeedWidget', { type: 'feed', id: 'feed-1' }, widgetProps);
    await settle();
    expect(env.renders.at(-1)?.shown?.eventId).toBe('feed-1');

    // 同步还没回来，5 秒到了就应该撤回，回到“过了多久”。
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(env.renders.at(-1)?.shown).toBeUndefined();

    // 放开同步，后台任务正常结束。
    env.resolveSync?.();
    await click;
  });

  it('从“修改或撤销”打开 App 改完时间马上回桌面，不再显示旧的“已记好”钟点', async () => {
    env.syncBlocking = true;
    const controller = await loadController();
    const click = controller.handleWidgetClick(
      'FeedWidget',
      { type: 'feed', id: 'feed-2' },
      widgetProps,
    );
    await settle();
    expect(env.renders.at(-1)?.shown?.eventId).toBe('feed-2');

    // 1.5 秒后用户点“修改或撤销”打开 App，清掉临时提示。
    await vi.advanceTimersByTimeAsync(1_500);
    expect(controller.clearWidgetFeedback()).toBe(true);
    expect(controller.clearWidgetFeedback()).toBe(false);

    // 改完时间立刻回桌面触发重画：此时 5 秒还没到、同步也还没完，画面已经是“过了多久”。
    env.renders = [];
    await controller.refreshWidgets();
    expect(env.renders.at(-1)?.shown).toBeUndefined();

    env.resolveSync?.();
    await vi.advanceTimersByTimeAsync(5_000);
    await click;
  });

  it('即使后台定时器没跑（任务被系统停掉），超过 5 秒后的重画也会自动去掉“已记好”', async () => {
    env.syncBlocking = true;
    const controller = await loadController();
    void controller.handleWidgetClick('FeedWidget', { type: 'feed', id: 'feed-3' }, widgetProps);
    await settle();
    expect(env.renders.at(-1)?.shown?.eventId).toBe('feed-3');

    // 只拨快系统时钟、不触发定时器（模拟后台任务被杀/超时后定时器停掉）。
    vi.setSystemTime(BASE_TIME + 6_000);
    env.renders = [];
    await controller.refreshWidgets();
    expect(env.renders.at(-1)?.shown).toBeUndefined();

    env.resolveSync?.();
  });
});

describe('记好尿尿后在小工具上选尿量', () => {
  const diapers = () =>
    activeCore.store
      .getSnapshot()
      .events.filter((e) => e.data.type === 'diaper')
      .map((e) => ({ id: e.id, ...e.data }));

  it('尿尿记好后按钮换成尿量，停 10 秒；不选的话到点自己换回去', async () => {
    const { handleWidgetClick } = await loadController();
    const click = handleWidgetClick(
      'FeedWidget',
      { type: 'diaper', id: 'wee-1', kind: 'wee' },
      widgetProps,
    );
    await settle();
    expect(env.renders.at(-1)?.shown).toMatchObject({
      eventId: 'wee-1',
      title: '尿尿',
      button: 'wee',
      followUp: 'weeAmount',
    });

    // 5 秒不够看清四个选项再点一个。
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(env.renders.at(-1)?.shown?.followUp).toBe('weeAmount');

    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(env.renders.at(-1)?.shown).toBeUndefined();
    await click;
    expect(diapers()).toMatchObject([{ id: 'wee-1', kind: 'wee' }]);
    expect(diapers()[0]).not.toHaveProperty('weeAmount');
  });

  it('选的尿量写在刚记的那条上，前一次提示的定时器到点时不能把新的提示清掉', async () => {
    const { handleWidgetClick } = await loadController();
    const first = handleWidgetClick(
      'FeedWidget',
      { type: 'diaper', id: 'wee-2', kind: 'wee' },
      widgetProps,
    );
    await settle();
    await vi.advanceTimersByTimeAsync(8_000);

    const second = handleWidgetClick(
      'FeedWidget',
      { type: 'diaperAmount', eventId: 'wee-2', amount: 'two' },
      widgetProps,
    );
    await settle();
    // 还是同一条记录，变绿的还是“尿尿”那个按钮，不再问一遍尿量。
    expect(diapers()).toMatchObject([{ id: 'wee-2', kind: 'wee', weeAmount: 'two' }]);
    const shown = env.renders.at(-1)?.shown;
    expect(shown).toMatchObject({ eventId: 'wee-2', title: '尿尿 · 两泡', button: 'wee' });
    expect(shown?.followUp).toBeUndefined();

    // 第 10 秒：记尿尿那次的定时器到点。这时“两泡”才显示了 2 秒，不能被它清掉。
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(env.renders.at(-1)?.shown?.title).toBe('尿尿 · 两泡');

    // 第 13 秒：“两泡”自己的 5 秒到了。
    await vi.advanceTimersByTimeAsync(3_000);
    await settle();
    expect(env.renders.at(-1)?.shown).toBeUndefined();
    await Promise.all([first, second]);
  });

  it('便便和都有不问尿量，提示去 App 里补细节，5 秒后换回去', async () => {
    const { handleWidgetClick } = await loadController();
    const click = handleWidgetClick(
      'FeedWidget',
      { type: 'diaper', id: 'poo-1', kind: 'poo' },
      widgetProps,
    );
    await settle();
    expect(env.renders.at(-1)?.shown).toMatchObject({
      eventId: 'poo-1',
      title: '便便',
      button: 'poo',
      followUp: 'details',
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(env.renders.at(-1)?.shown).toBeUndefined();
    await click;
  });

  it('那条尿尿已经撤销了：选尿量不写，也不把它变回来', async () => {
    const { handleWidgetClick } = await loadController();
    const first = handleWidgetClick(
      'FeedWidget',
      { type: 'diaper', id: 'wee-3', kind: 'wee' },
      widgetProps,
    );
    await settle();
    await activeCore.store.remove('wee-3');
    const second = handleWidgetClick(
      'FeedWidget',
      { type: 'diaperAmount', eventId: 'wee-3', amount: 'full' },
      widgetProps,
    );
    await settle();
    expect(diapers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);
  });
});

describe('createWidgetFeedback', () => {
  const first: WidgetFeedback = { eventId: 'e1', title: '喂奶 120ml', at: 1000, button: 'feed' };
  const second: WidgetFeedback = { eventId: 'e2', title: '尿尿', at: 2000, button: 'wee' };

  it('在有效期内保留，到点自动过期', () => {
    const store = createWidgetFeedback(5_000);
    store.set('FeedWidget', first, 100);
    expect(store.get('FeedWidget', 5_099)).toEqual(first);
    expect(store.get('FeedWidget', 5_100)).toBeUndefined();
  });

  it('可以单独给一条提示更长的时间（等着选尿量）', () => {
    const store = createWidgetFeedback(5_000);
    store.set('DiaperWidget', second, 0, 10_000);
    expect(store.get('DiaperWidget', 9_999)).toEqual(second);
    expect(store.get('DiaperWidget', 10_000)).toBeUndefined();
  });

  it('同一条记录的两次提示各清各的', () => {
    const store = createWidgetFeedback(5_000);
    const amount: WidgetFeedback = { ...second, title: '尿尿 · 两泡' };
    store.set('DiaperWidget', second, 0, 10_000);
    store.set('DiaperWidget', amount, 8_000);
    expect(store.clearIf('DiaperWidget', second)).toBe(false);
    expect(store.get('DiaperWidget', 10_000)).toEqual(amount);
    expect(store.clearIf('DiaperWidget', amount)).toBe(true);
  });

  it('clearIf 只清掉对应那一条，不误删后点的新提示', () => {
    const store = createWidgetFeedback(5_000);
    store.set('QuickWidget', first, 0);
    store.set('QuickWidget', second, 1_000);
    expect(store.clearIf('QuickWidget', first)).toBe(false);
    expect(store.get('QuickWidget', 2_000)).toEqual(second);
    expect(store.clearIf('QuickWidget', second)).toBe(true);
    expect(store.get('QuickWidget', 2_000)).toBeUndefined();
  });
});
