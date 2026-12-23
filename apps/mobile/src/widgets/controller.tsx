import {
  buildWidgetView,
  type DiaperKind,
  describeEvent,
  type EventData,
  effectiveUnits,
  type Prefs,
  type Role,
  startOfLocalDay,
  t,
  type WidgetAction,
  type WidgetPlan,
  type WidgetPrefs,
  type WidgetSession,
  type WidgetView,
  widgetAvatarKey,
  widgetBabyId,
  withDiaperDetail,
} from '@xiaodouya/shared';
import * as Crypto from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import {
  requestWidgetUpdate,
  type WidgetInfo,
  type WidgetTaskHandlerProps,
} from 'react-native-android-widget';
import { schedulePendingSync } from '../data/pendingSync';
import { shouldSyncOnWidgetTick } from '../data/pendingSyncPolicy';
import { type CoreServices, getCoreServices } from '../data/services';
import { LAST_SYNC_KEY, ROLE_KEY } from '../data/syncEngine';
import { DEFAULT_API_URL } from '../lib/config';
import { applyClockStyle, applyLocale } from '../lib/locale';
import { readStoredSession } from '../lib/storedSession';
import { runWidgetAction } from './actions';
import { readWidgetAvatar, updateWidgetAvatar } from './avatarCache';
import { createWidgetFeedback } from './feedback';
import { createPendingTaps, idsWithPending } from './pending';
import { readWidgetPrefs } from './prefs';
import { createQueue } from './queue';
import {
  buttonOf,
  type RecordButton,
  renderWidgetFor,
  type ShownWidgetView,
  type WidgetFeedback,
  type WidgetIds,
  type WidgetName,
  type WidgetSize,
  widgetNames,
} from './views';

const REFRESH_DEBOUNCE_MS = 800;
/**
 * “已记录”停留多久。这段时间被点的按钮换成“修改或撤销”，不会再记一条。5 秒够看清楚、
 * 够发现点错了去撤销；更长的话真的要接着记下一次时还得等。超过之后再点就是新的一条。
 */
const FEEDBACK_MS = 5_000;
/**
 * 刚记好尿尿后，按钮换成尿量停留多久。要看清四个选项再点一个，5 秒不够；
 * 也不能更长：这段时间快捷记录上点不到喂奶和睡眠，后台任务的上限也只有 30 秒。
 */
const WEE_AMOUNT_MS = 10_000;
/** 后台任务的上限是 30 秒，同步不能占满。 */
const SYNC_LIMIT_MS = 15_000;

const feedback = createWidgetFeedback(FEEDBACK_MS);
const pending = createPendingTaps();
/**
 * 最近一次算出来的显示。点击时先用它画“记录中…”，不用等读数据库；进程刚被拉起时没有，
 * 只能等数据读出来（这时大部分时间花在系统启动进程上，JS 这边帮不上）。
 */
let lastView: ShownWidgetView | null = null;
/** 写入、读数据、重画都排队，几个点击任务同时跑时画出来的也是一致的，见 `queue.ts`。 */
const queue = createQueue();

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function readSession(core: CoreServices) {
  const { token, serverUrl, me } = await readStoredSession();
  // 可能是系统在 App 没开时拉起的，这时还没有 AppProvider 定下语言。
  applyLocale((me?.prefs as Prefs | undefined)?.locale);
  applyClockStyle();
  // 同步时发现角色变了会先写到本地，比缓存的账号信息新。任何一边说不能看，就不能看。
  const syncedRole = (await core.db.getMeta(ROLE_KEY)) as Role | null;
  const role = syncedRole === 'viewer' ? 'viewer' : (me?.role ?? null);
  const session: WidgetSession = {
    signedIn: Boolean(token && me),
    hasFamily: Boolean(me?.family),
    role,
    label: me?.label ?? me?.user?.displayName ?? '',
  };
  return { session, token, serverUrl, prefs: me?.prefs as Prefs | undefined };
}

/** 小工具给哪个宝宝记、显示谁（issue #106）：这台手机固定的那个，否则是 App 里的当前宝宝。 */
function widgetView(store: CoreServices['store'], prefs: WidgetPrefs) {
  const snapshot = store.getSnapshot();
  const babyId = widgetBabyId(prefs, snapshot.babies, snapshot.baby?.id ?? null);
  return { ...store.viewFor(babyId), multiBaby: snapshot.multiBaby };
}

async function widgetBaby(core: CoreServices): Promise<string | null> {
  const snapshot = core.store.getSnapshot();
  return widgetBabyId(await readWidgetPrefs(core.db), snapshot.babies, snapshot.baby?.id ?? null);
}

export async function loadWidgetView(core: CoreServices): Promise<ShownWidgetView> {
  const { session, prefs } = await readSession(core);
  const display = await readWidgetPrefs(core.db);
  const { baby, events, multiBaby } = widgetView(core.store, display);
  const now = Date.now();
  const syncedAt = Number((await core.db.getMeta(LAST_SYNC_KEY)) ?? 0);
  const view = buildWidgetView({
    session,
    baby: baby?.data ?? null,
    entries: events,
    units: effectiveUnits(prefs?.units, baby?.data.region),
    now,
    dayStart: startOfLocalDay(now),
    syncedAt: syncedAt > 0 ? syncedAt : null,
    // 称呼是这台手机设的，不分宝宝：有几个宝宝时用档案里的名字，免得写着大宝的称呼、记给二宝（issue #106）。
    label: multiBaby ? null : display.label,
  });
  if (view.kind !== 'ready') {
    lastView = view;
    return view;
  }
  // 只读本机已经准备好的文件，不联网；对不上现在的头像就不显示，见 avatarCache.ts。
  const key = widgetAvatarKey(display, baby?.data.avatar);
  const avatar = key ? await readWidgetAvatar(key) : null;
  lastView = avatar ? { ...view, avatar } : view;
  return lastView;
}

function isWidgetName(name: string): name is WidgetName {
  return (widgetNames as readonly string[]).includes(name);
}

/** 每次渲染都换一批新 id：下一次点击是新记录，而同一张画面上的连点仍然是同一条。 */
function newIds(): WidgetIds {
  return {
    feed: Crypto.randomUUID(),
    sleep: Crypto.randomUUID(),
    wee: Crypto.randomUUID(),
    poo: Crypto.randomUUID(),
    both: Crypto.randomUUID(),
  };
}

function sizeOf(info?: Pick<WidgetInfo, 'width' | 'height'>): WidgetSize | undefined {
  return info ? { width: info.width, height: info.height } : undefined;
}

function renderCurrent(name: WidgetName, view: WidgetView, info?: WidgetInfo) {
  const now = Date.now();
  const tap = pending.get(name, now);
  return renderWidgetFor(
    name,
    view,
    idsWithPending(newIds(), tap),
    feedback.get(name, now),
    sizeOf(info),
    tap ? buttonOf(tap) : undefined,
  );
}

/**
 * 清除“已记好”的临时提示：用户已经点开 App（比如从“修改或撤销”进来改时间）后，
 * 回到桌面时要立刻显示最新的“过了多久”，不能再停在旧的“已记好”钟点上。
 */
export function clearWidgetFeedback(): boolean {
  return feedback.clearAll();
}

/** 只能在队列里调用。 */
async function renderAll(core: CoreServices): Promise<void> {
  const view = await loadWidgetView(core);
  await Promise.all(
    widgetNames.map((widgetName) =>
      requestWidgetUpdate({
        widgetName,
        renderWidget: (info) => renderCurrent(widgetName, view, info),
      }),
    ),
  );
}

/**
 * 排进队列、还没开始画的那一次。它开始时才读数据，排队期间的变化都会画上，
 * 这时再要重画就等它，不用再排一次。
 */
let queuedRefresh: { done: Promise<void> } | null = null;

/** 重画桌面上所有小工具。没有放小工具时这里几乎没有开销。 */
export function refreshWidgets(core?: CoreServices): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  if (queuedRefresh) return queuedRefresh.done;
  const slot = { done: Promise.resolve() };
  queuedRefresh = slot;
  slot.done = (async () => {
    try {
      const services = core ?? (await getCoreServices());
      await queue(async () => {
        if (queuedRefresh === slot) queuedRefresh = null;
        await renderAll(services);
      });
    } catch {
      // 小工具刷新失败不能影响 App 本身，下一次写入或系统定时刷新会再试。
    } finally {
      if (queuedRefresh === slot) queuedRefresh = null;
    }
  })();
  return slot.done;
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function refreshWithAvatar(): void {
  void refreshWidgets();
  // 头像换了、删了或者开关变了：先照旧画，准备好头像文件后再画一次，不让下载拖慢记录的显示。
  void getCoreServices()
    .then(updateWidgetAvatar)
    .then((changed) => (changed ? refreshWidgets() : undefined))
    .catch(() => {});
}

/**
 * 在前台时合并短时间内的多次变化，同步一批记录时不用重画几百次。
 *
 * App 不在前台时 React Native 的 JS 定时器是停着的（没有后台任务在跑时），等下去要到下次打开 App
 * 才画：在 App 里记完马上回桌面，小工具就一直是旧的（见 PITFALLS）。所以这时马上画，
 * 靠 `refreshWidgets` 合并。
 */
export function scheduleWidgetRefresh(): void {
  if (Platform.OS !== 'android') return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  if (AppState.currentState !== 'active') {
    refreshWithAvatar();
    return;
  }
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refreshWithAvatar();
  }, REFRESH_DEBOUNCE_MS);
}

/** App 没开时也把数据推上去、把家人的记录拉下来。有界面时引擎本来就在跑，这里等于触发一轮。 */
async function syncInBackground(core: CoreServices): Promise<void> {
  const { token, serverUrl } = await readStoredSession();
  if (!token) return;
  core.api.token = token;
  core.api.baseUrl = serverUrl ?? DEFAULT_API_URL;
  await Promise.race([core.engine.syncOnce(), delay(SYNC_LIMIT_MS)]);
  // 15 秒没传完，后台任务就要结束了，之后 JS 定时器不走，引擎自己的重试也等不到：交给 WorkManager。
  schedulePendingSync(core.store);
}

const diaperTitle = (kind: DiaperKind) =>
  kind === 'wee'
    ? t().records.diaperWet
    : kind === 'poo'
      ? t().records.diaperDirty
      : t().records.diaperBoth;

/** “已记好 · …”后面的那几个字。写入之后再取，喂奶的奶量就是刚记下的这条。 */
function feedbackTitle(action: WidgetAction, view: WidgetView, data: EventData): string {
  // 尿布带上已经选的细节：`尿尿 · 两泡`。
  if (data.type === 'diaper') return withDiaperDetail(diaperTitle(data.kind), data);
  // 亲喂写的就是这条记录本身：`亲喂中 · 右侧`、`亲喂 左 12 分 · 右 8 分`，和时间线一样。
  if (action.type === 'breastStart' || action.type === 'breastEnd') {
    return describeEvent(data, Date.now(), view.kind === 'ready' ? view.units : undefined);
  }
  if (action.type === 'sleepStart') return t().widgetUi.fellAsleep;
  if (action.type === 'sleepEnd') return t().widgetUi.awake;
  // 刚记下的就是一键记的那条瓶喂，奶量和按钮上的一样。
  return view.kind === 'ready' && view.quickFeedAmount
    ? t().domain.events.feed(view.quickFeedAmount)
    : t().records.logged;
}

/**
 * 刚记好之后小工具上接着能做什么：尿尿可以直接选尿了多少；便便和都有的颜色、性状、照片
 * 选项太多，小工具上放不下够大的按钮，提示去 App 里补。选完尿量就没有下一步了。
 */
function feedbackFollowUp(action: WidgetAction): WidgetFeedback['followUp'] {
  if (action.type !== 'diaper') return undefined;
  return action.kind === 'wee' ? 'weeAmount' : 'details';
}

/** 变绿的是哪个按钮。选尿量改的是刚记的那条尿布：变绿的还是那个尿布按钮。 */
function feedbackButton(action: WidgetAction, data: EventData): RecordButton {
  if (data.type === 'diaper') return data.kind;
  return action.type === 'sleepStart' || action.type === 'sleepEnd' ? 'sleep' : 'feed';
}

/** 刚记好的钟点：结束睡眠和结束亲喂写的是结束的时间。 */
function feedbackAt(data: EventData): number {
  if (data.type === 'sleep' && data.endAt) return data.endAt;
  if (data.type === 'feed' && data.method === 'breast' && data.endAt) return data.endAt;
  return data.at;
}

export async function handleWidgetClick(
  name: string,
  action: WidgetAction,
  props: Pick<WidgetTaskHandlerProps, 'renderWidget' | 'widgetInfo'>,
): Promise<void> {
  if (!isWidgetName(name)) {
    const core = await getCoreServices();
    const { session } = await readSession(core);
    await runWidgetAction(action, core.store, session, Date.now(), await widgetBaby(core));
    return;
  }
  pending.start(name, action, Date.now());
  // 先画“记录中…”再做别的：读登录信息、写数据库都要时间，这段时间画面不变就会被再点一下。
  // 紧接着还会画“已记好”：库原本画新图前就删掉上一张，桌面还在读时会整块空白，补丁改成保留上一张（见 PITFALLS）。
  if (lastView?.kind === 'ready') {
    props.renderWidget(renderCurrent(name, lastView, props.widgetInfo));
  }
  let core: CoreServices;
  let done: { plan: WidgetPlan; shown?: WidgetFeedback; shownMs: number };
  try {
    core = await getCoreServices();
    const { session } = await readSession(core);
    done = await queue(async () => {
      const result = await runWidgetAction(
        action,
        core.store,
        session,
        Date.now(),
        await widgetBaby(core),
      );
      pending.finish(name, action);
      const view = await loadWidgetView(core);
      if (result.kind !== 'write') {
        // 没有写入（重复点击、状态已经变了、没有权限）：只把显示更新成现在的真实状态。
        props.renderWidget(renderCurrent(name, view, props.widgetInfo));
        return { plan: result, shownMs: FEEDBACK_MS };
      }
      const followUp = feedbackFollowUp(action);
      const shown: WidgetFeedback = {
        eventId: result.id,
        title: feedbackTitle(action, view, result.data),
        at: feedbackAt(result.data),
        button: feedbackButton(action, result.data),
        ...(followUp ? { followUp } : {}),
      };
      const shownMs = followUp === 'weeAmount' ? WEE_AMOUNT_MS : FEEDBACK_MS;
      feedback.set(name, shown, Date.now(), shownMs);
      return { plan: result, shown, shownMs };
    });
  } catch (error) {
    // 没写成：放开按钮，下一次点击要能记上。重画交给 taskHandler。
    pending.finish(name, action);
    throw error;
  }
  const { shown, shownMs } = done;
  if (!shown) return;
  await refreshWidgets(core);
  // 提示到点就撤回，不等后台同步结束（弱网或离线时同步要等满 15 秒）；
  // 但仍然等两者都结束再退出后台任务，保证同步不会被系统提前收走。
  const clearAfterFeedback = delay(shownMs).then(() =>
    queue(async () => {
      if (feedback.clearIf(name, shown)) await renderAll(core);
    }).catch(() => {}),
  );
  await Promise.all([clearAfterFeedback, syncInBackground(core).catch(() => {})]);
}

export async function handleWidgetTick(
  name: string,
  props: Pick<WidgetTaskHandlerProps, 'renderWidget' | 'widgetInfo'>,
): Promise<void> {
  const core = await getCoreServices();
  if (isWidgetName(name)) {
    await queue(async () => {
      props.renderWidget(renderCurrent(name, await loadWidgetView(core), props.widgetInfo));
    });
  }
  const syncedAt = Number((await core.db.getMeta(LAST_SYNC_KEY)) ?? 0);
  const { pendingCount, waitingCount } = core.store.getSnapshot();
  if (!shouldSyncOnWidgetTick({ syncedAt, now: Date.now(), pendingCount, waitingCount })) return;
  await syncInBackground(core).catch(() => {});
  await refreshWidgets(core);
}
