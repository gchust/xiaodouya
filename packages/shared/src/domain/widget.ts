import { z } from 'zod';
import { t } from '../i18n';
import {
  type BabyData,
  type BreastSide,
  breastSides,
  canReadCollection,
  canWriteCollection,
  type DiaperKind,
  diaperKinds,
  type EventData,
  type FormulaData,
  type MediaRef,
  type Role,
  weeAmounts,
} from '../schemas';
import { dayNumber, startOfLocalDay } from './age';
import {
  breastFeedState,
  finishBreastFeed,
  isBreastFeed,
  nextBreastSide,
  startBreastFeed,
} from './breastfeeding';
import { formatClock } from './clock';
import { hasWee } from './diaper';
import { type DaySummary, summarizeDay } from './events';
import {
  estimateNextFeed,
  type FeedDefaults,
  FORGOTTEN_SLEEP_MS,
  feedMilkFields,
  feedsNewestFirst,
  lastFeedDefaults,
  sleepState,
} from './feeding';
import { formatVolume, type Units } from './units';

/**
 * 桌面小工具的判断逻辑。小工具点击时 App 可能根本没开，这里只负责决定“该写什么、该显示什么”，
 * 写入走和界面相同的 RecordStore，所以同步和撤销都不需要另一套实现。
 */

export interface WidgetEntry {
  id: string;
  data: EventData;
}

/** 从本机保存的登录信息得出。App 里的判断只是体验，服务端同步时还会再校验一次。 */
export interface WidgetSession {
  signedIn: boolean;
  hasFamily: boolean;
  role: Role | null;
  /** 记录人的称呼，和 App 里记录时写的一样。 */
  label: string;
}

export type WidgetBlockReason = 'signedOut' | 'noFamily' | 'noAccess' | 'noBaby';

export function widgetBlockMessage(reason: WidgetBlockReason): string {
  return t().domain.widget[reason];
}

function blockReason(session: WidgetSession, hasBaby: boolean): WidgetBlockReason | null {
  if (!session.signedIn) return 'signedOut';
  if (!session.hasFamily) return 'noFamily';
  if (
    !session.role ||
    !canReadCollection(session.role, 'event') ||
    !canWriteCollection(session.role, 'event')
  ) {
    return 'noAccess';
  }
  return hasBaby ? null : 'noBaby';
}

/** 点击要做的事。id 在渲染小工具时生成并带在点击数据里，重复点击和任务重试都落在同一条记录上。 */
const WidgetAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('feed'), id: z.string().min(1) }),
  z.object({ type: z.literal('sleepStart'), id: z.string().min(1) }),
  z.object({ type: z.literal('sleepEnd'), sleepId: z.string().min(1) }),
  z.object({ type: z.literal('diaper'), id: z.string().min(1), kind: z.enum(diaperKinds) }),
  /** 刚记好尿尿后选尿了多少：改的是那一条记录，不是新记一条。 */
  z.object({
    type: z.literal('diaperAmount'),
    eventId: z.string().min(1),
    amount: z.enum(weeAmounts),
  }),
  /**
   * 亲喂（issue #104）。哪一侧写在点击数据里：按钮上写的是哪一侧，点了就从哪一侧开始，
   * 不在点击时重新猜。“＋ 奶量”的 `feed` 还是瓶喂，已经画在桌面上的旧画面带的就是它。
   */
  z.object({ type: z.literal('breastStart'), id: z.string().min(1), side: z.enum(breastSides) }),
  z.object({ type: z.literal('breastEnd'), feedId: z.string().min(1) }),
]);
export type WidgetAction = z.infer<typeof WidgetAction>;

export function parseWidgetAction(data: unknown): WidgetAction | null {
  const parsed = WidgetAction.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export type WidgetPlan =
  | { kind: 'blocked' }
  /** 状态已经变了（重复点击、家人先点了），不写任何东西，刷新显示就好。 */
  | { kind: 'noop' }
  /** 没有可以沿用的奶量。不能编一个默认值悄悄记下去。 */
  | { kind: 'needsAmount' }
  | { kind: 'write'; id: string; data: EventData };

export interface WidgetPlanInput {
  session: WidgetSession;
  hasBaby: boolean;
  /** 按发生时间倒序。 */
  entries: readonly WidgetEntry[];
  /** 家庭的奶粉配置。上一次用的奶粉要按现在的数值生成快照，和喂奶弹层一样。 */
  formulas: readonly { id: string; data: FormulaData }[];
  /** 这个 id 是否已经存在，已删除的也算：撤销之后，迟到的重试不能把记录变回来。 */
  isKnownId(id: string): boolean;
  now: number;
}

const events = (entries: readonly WidgetEntry[]) => entries.map((e) => e.data);

/** 能一键记的奶量。上一次是 0 或者没有记录时不能沿用，要去 App 里选。 */
function quickFeedMl(defaults: FeedDefaults): number | null {
  return defaults.ml !== undefined && defaults.ml > 0 ? defaults.ml : null;
}

export function planWidgetAction(action: WidgetAction, input: WidgetPlanInput): WidgetPlan {
  const { session, hasBaby, entries, formulas, isKnownId, now } = input;
  if (blockReason(session, hasBaby)) return { kind: 'blocked' };
  const byName = session.label ? { byName: session.label } : {};
  const state = sleepState(events(entries), now);

  switch (action.type) {
    case 'feed': {
      if (isKnownId(action.id)) return { kind: 'noop' };
      const defaults = lastFeedDefaults(events(entries), formulas, now);
      const ml = quickFeedMl(defaults);
      if (ml === null) return { kind: 'needsAmount' };
      return {
        kind: 'write',
        id: action.id,
        data: { type: 'feed', at: now, ml, ...feedMilkFields(defaults), ...byName },
      };
    }
    case 'sleepStart':
      if (isKnownId(action.id) || state.status !== 'awake') return { kind: 'noop' };
      return { kind: 'write', id: action.id, data: { type: 'sleep', at: now, ...byName } };
    case 'sleepEnd': {
      // 忘记结束的睡眠要到 App 里确认：直接用现在当醒来时间，会多出一次十几小时的睡眠。
      if (state.status !== 'asleep') return { kind: 'noop' };
      const target = entries.find((e) => e.id === action.sleepId);
      if (target?.data !== state.sleep) return { kind: 'noop' };
      return { kind: 'write', id: target.id, data: { ...state.sleep, endAt: now } };
    }
    case 'diaper':
      if (isKnownId(action.id)) return { kind: 'noop' };
      return {
        kind: 'write',
        id: action.id,
        data: { type: 'diaper', at: now, kind: action.kind, ...byName },
      };
    case 'diaperAmount': {
      // 那条记录可能已经撤销了，或者在 App 里改成了便便：这时不写，刷新显示就好。
      const target = entries.find((e) => e.id === action.eventId);
      if (target?.data.type !== 'diaper' || !hasWee(target.data.kind)) return { kind: 'noop' };
      if (target.data.weeAmount === action.amount) return { kind: 'noop' };
      return { kind: 'write', id: target.id, data: { ...target.data, weeAmount: action.amount } };
    }
    case 'breastStart': {
      // 和 App 里点一侧是同一条记录：没有 endAt 的亲喂。已经有计时（包括忘了关的）就不再开一条，
      // 不然今天页和喂奶弹层只认最新的那条，旧的一直开着。
      if (isKnownId(action.id)) return { kind: 'noop' };
      if (breastFeedState(events(entries), now).status !== 'none') return { kind: 'noop' };
      return {
        kind: 'write',
        id: action.id,
        data: { ...startBreastFeed(action.side, now), ...byName },
      };
    }
    case 'breastEnd': {
      // 忘了关的计时（超过 2 小时）要到 App 里结束和改时长，和睡眠一样，不能一点就结束。
      const breast = breastFeedState(events(entries), now);
      if (breast.status !== 'running') return { kind: 'noop' };
      const target = entries.find((e) => e.id === action.feedId);
      if (target?.data !== breast.feed) return { kind: 'noop' };
      return { kind: 'write', id: target.id, data: finishBreastFeed(breast.feed, now) };
    }
  }
}

/**
 * 记喂奶小工具上的亲喂（issue #104）。小工具不能走字，所以只写开始的钟点：
 * - `none`：上一次是瓶喂（或者还没喂过），照旧一键记瓶喂。
 * - `next`：上一次是喂完的亲喂，按钮从另一侧开始计时。
 * - `running`：正在计时，按钮结束；换边要到 App 里。
 * - `forgotten`：开了 2 小时以上，按钮打开 App 去结束，和忘了结束的睡眠一样。
 */
export type WidgetBreast =
  | { status: 'none' }
  | { status: 'next'; side: BreastSide }
  | { status: 'running'; id: string; since: number; side: BreastSide }
  | { status: 'forgotten'; id: string; since: number };

function widgetBreast(
  entries: readonly WidgetEntry[],
  last: EventData | undefined,
  now: number,
): WidgetBreast {
  const state = breastFeedState(events(entries), now);
  if (state.status !== 'none') {
    const id = entries.find((e) => e.data === state.feed)?.id;
    if (id && state.status === 'forgotten') {
      return { status: 'forgotten', id, since: state.feed.at };
    }
    if (id && state.feed.side) {
      return { status: 'running', id, since: state.feed.at, side: state.feed.side };
    }
    return { status: 'none' };
  }
  if (!last || !isBreastFeed(last)) return { status: 'none' };
  const side = nextBreastSide(events(entries), now);
  return side ? { status: 'next', side } : { status: 'none' };
}

export type WidgetSleep =
  | { status: 'awake'; lastEnd: number | null }
  | { status: 'asleep'; id: string; since: number }
  | { status: 'forgotten'; id: string; since: number };

/** 超过这么久没同步，小工具上才写出同步时间。平时不写，界面更干净；旧了要让人知道家人的记录可能还没到。 */
export const WIDGET_SYNC_STALE_MS = 30 * 60_000;
/** 和今天页一样：离下次喂奶不到 30 分钟算快到了。 */
const FEED_NEAR_MS = 30 * 60_000;

/**
 * 下次喂奶的估算。小工具最快 30 分钟才刷新一次，所以给具体时刻而不是“还有多久”，过一会儿也不会错。
 * 不到 3 次喂奶（`isLearned` 为假）就不估算：默认间隔是猜的，不能拿来提醒，也不能让人放心。
 */
export interface WidgetNextFeed {
  at: number;
  status: 'later' | 'near' | 'due';
}

/** 今天的节奏条。位置是一天里的比例（0 是 0 点，1 是明天 0 点），按时间先后排好。 */
export interface WidgetDayline {
  feeds: number[];
  diapers: number[];
  sleeps: { from: number; to: number }[];
  now: number;
}

export type WidgetView =
  | { kind: 'blocked'; reason: WidgetBlockReason; message: string }
  | {
      kind: 'ready';
      /** 算这份显示时的时间。 */
      now: number;
      /** 小工具上的称呼：这台手机设的，或者宝宝的名字，见 `WidgetViewInput.label`。 */
      babyName: string;
      /** 出生当天是第 1 天，和今天页的标题一样。 */
      dayNumber: number;
      nextFeed: WidgetNextFeed | null;
      lastDiaper: { id: string; at: number; kind: DiaperKind } | null;
      dayline: WidgetDayline;
      /** 是否在小工具上写出同步时间，见 `WIDGET_SYNC_STALE_MS`。 */
      showSync: boolean;
      lastFeed: { id: string; at: number; ml: number } | null;
      /** 上次喂奶写什么：瓶喂是奶量，亲喂是“亲喂”“亲喂中”（不写 0ml）。 */
      lastFeedAmount: string | null;
      /** 上一次是不是亲喂。小工具不写上次喂了多少，只分“上次喂奶”和“上次亲喂”。 */
      lastFeedBreast: boolean;
      canQuickFeed: boolean;
      /** 记喂奶小工具的按钮是开始还是结束亲喂，见 `WidgetBreast`。 */
      breast: WidgetBreast;
      /** 一键记喂奶记多少，和 `planWidgetAction` 写的一样（最近一次瓶喂的奶量）。不能一键记时是 null。 */
      quickFeedAmount: string | null;
      sleep: WidgetSleep;
      today: DaySummary;
      todayAmount: string;
      units: Units;
      dayStart: number;
      syncedAt: number | null;
    };

export interface WidgetViewInput {
  session: WidgetSession;
  baby: BabyData | null;
  entries: readonly WidgetEntry[];
  units: Units;
  now: number;
  /** 手机所在时区的今天 0 点，见 `startOfLocalDay`。 */
  dayStart: number;
  /** 最后一次同步成功的时间。别的家人的记录要同步后才到，界面要说清楚数据新到什么时候。 */
  syncedAt: number | null;
  /** 这台手机给小工具设的称呼（`WidgetPrefs.label`），没设或是空白时用宝宝的名字。 */
  label?: string | null;
}

function widgetSleep(entries: readonly WidgetEntry[], now: number): WidgetSleep {
  const state = sleepState(events(entries), now);
  if (state.status === 'awake') {
    const ends = entries.flatMap((e) =>
      e.data.type === 'sleep' && e.data.endAt && e.data.endAt <= now ? [e.data.endAt] : [],
    );
    return { status: 'awake', lastEnd: ends.length > 0 ? Math.max(...ends) : null };
  }
  const id = entries.find((e) => e.data === state.sleep)?.id ?? '';
  return { status: state.status, id, since: state.sleep.at };
}

function widgetNextFeed(entries: readonly WidgetEntry[], now: number): WidgetNextFeed | null {
  const estimate = estimateNextFeed(events(entries), now);
  if (!estimate.last || !estimate.isLearned) return null;
  const status =
    estimate.remainingMs <= 0 ? 'due' : estimate.remainingMs < FEED_NEAR_MS ? 'near' : 'later';
  return { at: estimate.last.at + estimate.intervalMs, status };
}

function widgetLastDiaper(entries: readonly WidgetEntry[], now: number) {
  let last: { id: string; at: number; kind: DiaperKind } | null = null;
  for (const { id, data } of entries) {
    if (data.type !== 'diaper' || data.at > now) continue;
    if (!last || data.at > last.at) last = { id, at: data.at, kind: data.kind };
  }
  return last;
}

/**
 * 睡眠和 `summarizeDay` 用同一套规则：跨午夜的只算今天这段，正在睡的算到现在，
 * 忘了结束的（超过 12 小时没点醒了）不画，不然一整天都是蓝的。
 */
export function widgetDayline(
  events: readonly EventData[],
  dayStart: number,
  now: number,
): WidgetDayline {
  // 明天 0 点按日历算，夏令时那天是 23 或 25 小时。
  const dayEnd = startOfLocalDay(dayStart + 36 * 3_600_000);
  const at = (ms: number) => Math.min(1, Math.max(0, (ms - dayStart) / (dayEnd - dayStart)));
  const line: WidgetDayline = { feeds: [], diapers: [], sleeps: [], now: at(now) };
  for (const e of events) {
    if (e.type === 'sleep') {
      if (!e.endAt && now - e.at > FORGOTTEN_SLEEP_MS) continue;
      const end = Math.min(e.endAt ?? now, now);
      const begin = Math.max(e.at, dayStart);
      if (end > begin) line.sleeps.push({ from: at(begin), to: at(end) });
      continue;
    }
    if (e.at < dayStart || e.at > now) continue;
    if (e.type === 'feed') line.feeds.push(at(e.at));
    else if (e.type === 'diaper') line.diapers.push(at(e.at));
  }
  line.feeds.sort((a, b) => a - b);
  line.diapers.sort((a, b) => a - b);
  line.sleeps.sort((a, b) => a.from - b.from);
  return line;
}

export function buildWidgetView(input: WidgetViewInput): WidgetView {
  const { session, baby, entries, units, now, dayStart, syncedAt, label } = input;
  const reason = blockReason(session, Boolean(baby));
  if (reason || !baby) {
    const blocked = reason ?? 'noBaby';
    return { kind: 'blocked', reason: blocked, message: widgetBlockMessage(blocked) };
  }
  const last = feedsNewestFirst(events(entries), now)[0];
  const lastEntry = last ? entries.find((e) => e.data === last) : undefined;
  const today = summarizeDay(events(entries), dayStart, now);
  const quickMl = quickFeedMl(lastFeedDefaults(events(entries), [], now));
  const text = t().widgetUi;
  const lastFeedAmount = !last
    ? null
    : isBreastFeed(last)
      ? last.endAt === undefined
        ? text.breastRunningShort
        : text.breastShort
      : formatVolume(last.ml, units.volume);
  return {
    kind: 'ready',
    now,
    babyName: normalizeWidgetLabel(label) ?? baby.name,
    dayNumber: dayNumber(baby.birthAt, now),
    nextFeed: widgetNextFeed(entries, now),
    lastDiaper: widgetLastDiaper(entries, now),
    dayline: widgetDayline(events(entries), dayStart, now),
    showSync: syncedAt === null || now - syncedAt > WIDGET_SYNC_STALE_MS,
    lastFeed: last && lastEntry ? { id: lastEntry.id, at: last.at, ml: last.ml } : null,
    lastFeedAmount,
    lastFeedBreast: Boolean(last && isBreastFeed(last)),
    canQuickFeed: quickMl !== null,
    breast: widgetBreast(entries, last, now),
    quickFeedAmount: quickMl === null ? null : formatVolume(quickMl, units.volume),
    sleep: widgetSleep(entries, now),
    today,
    // 只有亲喂时没有奶量，写“亲喂”而不是 0ml。
    todayAmount:
      today.breastFeeds > 0 && today.breastFeeds === today.feeds
        ? text.breastShort
        : formatVolume(today.ml, units.volume),
    units,
    dayStart,
    syncedAt,
  };
}

/**
 * 时钟过了 24 小时会从 0 重新走。离 24 小时留 4 小时：系统的定时重画（30 分钟一次，
 * 省电模式下会更晚）来得及在绕回之前把它换成写死的钟点。
 */
export const WIDGET_ELAPSED_MAX_MS = 20 * 3_600_000;

/**
 * “过了多久”要自己走字：小工具是一张图，最快 30 分钟重画一次，画上去的“2 小时前”
 * 过一会儿就是错的，而有人会照着它决定喂不喂。桌面上放的是系统的时钟控件（每分钟自己更新），
 * 把它的时区偏移设成“这条记录在 UTC 的几点几分”在模 24 小时下的负值，它读出来的就是过了几小时几分。
 * 用的是日历时间，手机重启后也不用重画。原生部分见 `patches/react-native-android-widget.patch`。
 *
 * 偏移必须留在 ±12 小时内：`java.time.ZoneOffset` 只接受 -18:00 到 +18:00，超过 18 小时
 * （比如 UTC 18:01–23:59，即北京时间凌晨 2:01–7:59）写成 `GMT-18:xx` 到 `GMT-23:xx` 时，
 * Android 15 的 `TextClock` 会直接把桌面崩掉，Android 16 会捕获异常并退回手机本地时区，
 * 大字就会变成当前钟点而不是“过了多久”。超过 12 小时改成正向补数 `GMT+(24h - m)`，
 * 模 24 小时读数完全一样，且所有时刻都在 `-12:00` 到 `+11:59` 内。
 *
 * 太久以前（见 `WIDGET_ELAPSED_MAX_MS`）和将来的记录返回 null，改写钟点。
 */
export function widgetElapsedClock(since: number, now: number): { timeZone: string } | null {
  if (since > now || now - since >= WIDGET_ELAPSED_MAX_MS) return null;
  const minutes = ((Math.floor(since / 60_000) % 1440) + 1440) % 1440;
  if (minutes === 0) return { timeZone: 'GMT' };
  const two = (n: number) => String(n).padStart(2, '0');
  if (minutes <= 720) {
    return { timeZone: `GMT-${two(Math.floor(minutes / 60))}:${two(minutes % 60)}` };
  }
  const forward = 1440 - minutes;
  return { timeZone: `GMT+${two(Math.floor(forward / 60))}:${two(forward % 60)}` };
}

/** 小工具上的称呼最多几个字。再长小工具的上排也放不下，显示时还会按宽度截短（`shortBabyName`）。 */
export const WIDGET_LABEL_MAX = 12;

/**
 * 小工具的显示设置，只存在这台手机上，不同步：同一个宝宝，爸爸手机上叫“豆豆”，奶奶手机上可以叫“乖孙”。
 * 读的是本机存的 JSON，格式不对的项按没设处理，不能让小工具画不出来。
 */
export const WidgetPrefs = z.looseObject({
  label: z.string().max(200).optional().catch(undefined),
  /** 默认不显示：桌面上谁拿起手机都能看到这张脸，要由这台手机的主人自己决定。 */
  showAvatar: z.boolean().optional().catch(undefined),
  /**
   * 小工具固定给哪个宝宝记（issue #106）。没有时跟着 App 里选的当前宝宝。
   * 只存在这台手机上，和称呼一样。
   */
  babyId: z.uuid().optional().catch(undefined),
});
export type WidgetPrefs = z.infer<typeof WidgetPrefs>;

export function parseWidgetPrefs(raw: string | null): WidgetPrefs {
  if (!raw) return {};
  try {
    const parsed = WidgetPrefs.safeParse(JSON.parse(raw));
    if (!parsed.success) return {};
    const { label, showAvatar, babyId } = parsed.data;
    return {
      ...(label !== undefined ? { label } : {}),
      ...(showAvatar !== undefined ? { showAvatar } : {}),
      ...(babyId !== undefined ? { babyId } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * 小工具给哪个宝宝记：这台手机固定的那个，还在家里能显示的话；否则是 App 里的当前宝宝。
 * 固定的宝宝删了、换了家庭时回到当前宝宝，不会记给一个看不见的宝宝。
 */
export function widgetBabyId(
  prefs: Pick<WidgetPrefs, 'babyId'>,
  babies: readonly { id: string }[],
  currentId: string | null,
): string | null {
  const pinned = prefs.babyId;
  return pinned && babies.some((baby) => baby.id === pinned) ? pinned : currentId;
}

/** 去掉首尾空白，中间的空白和换行合成一个空格，按字截到上限；什么都没剩就是没设。 */
export function normalizeWidgetLabel(input: string | null | undefined): string | null {
  const text = (input ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return Array.from(text).slice(0, WIDGET_LABEL_MAX).join('').trim();
}

export function widgetLabel(prefs: WidgetPrefs, babyName: string): string {
  return normalizeWidgetLabel(prefs.label) ?? babyName;
}

/**
 * 小工具要显示的头像缓存的键，不显示时是 null。用头像文件的 id：换头像一定是新 id（见 `saveAvatar`），
 * 所以键对不上的缓存就是旧头像，不能拿来显示。
 */
export function widgetAvatarKey(prefs: WidgetPrefs, avatar: MediaRef | undefined): string | null {
  if (prefs.showAvatar !== true || !avatar || avatar.kind !== 'image') return null;
  return avatar.id;
}

/**
 * 小工具的一行放不下时先截短名字。系统的省略号靠不住：名字太长时旁边的同步时间会被挤没，
 * 而那是判断数据新不新的依据。宽度按“西文 1、中日韩 2”粗略算。
 */
export function shortBabyName(name: string, maxWidth: number): string {
  const chars = Array.from(name);
  const width = (ch: string) => ((ch.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1);
  if (chars.reduce((sum, ch) => sum + width(ch), 0) <= maxWidth) return name;
  let used = 0;
  let out = '';
  for (const ch of chars) {
    used += width(ch);
    if (used > maxWidth - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export function formatSyncedAt(syncedAt: number | null, dayStart: number): string {
  const text = t().domain.widget;
  if (syncedAt === null) return text.notSynced;
  if (syncedAt >= dayStart) return text.syncedAt(formatClock(syncedAt));
  return text.syncedOn(new Date(syncedAt));
}
