import { formulaSnapshot, nutrientKeys } from '../health/nutrition';
import type { EventData, FeedMethod, FormulaData, FormulaSnapshot, MilkType } from '../schemas';
import { isBreastFeed } from './breastfeeding';

type FeedEvent = Extract<EventData, { type: 'feed' }>;

const HOUR = 3_600_000;
const DEFAULT_INTERVAL = 3 * HOUR;
/**
 * 太近的两次算同一顿（比如分两次喝，亲喂完再补一点奶），太远的多半是漏记，都不该影响平均间隔。
 * “太近”从上一顿吃完算：亲喂 30 分钟、停 10 分钟再喂，开始时间隔了 40 分钟，其实是同一顿。
 */
const MIN_GAP = 20 * 60_000;
const MAX_GAP = 8 * HOUR;
/** 喂奶间隔变得快。补记的旧记录，或者停记很久之前的规律，都不能用来估算现在。 */
const LEARNING_WINDOW = 7 * 24 * HOUR;

export function feedsNewestFirst(events: readonly EventData[], now: number): FeedEvent[] {
  return events
    .filter((e): e is FeedEvent => e.type === 'feed' && e.at <= now)
    .sort((a, b) => b.at - a.at);
}

/** 亲喂按结束时间算这一顿什么时候吃完，瓶喂只有一个时间。 */
const feedEnd = (feed: FeedEvent) => (isBreastFeed(feed) ? (feed.endAt ?? feed.at) : feed.at);

export interface FeedEstimate {
  last: FeedEvent | null;
  sinceMs: number;
  intervalMs: number;
  /** 间隔是否来自足够的真实数据；否则是默认值，界面不应显示得太肯定。 */
  isLearned: boolean;
  /** 距离下次的毫秒数，负数表示已超过。 */
  remainingMs: number;
}

export function estimateNextFeed(events: readonly EventData[], now: number): FeedEstimate {
  const feeds = feedsNewestFirst(events, now);
  const last = feeds[0] ?? null;
  const gaps: number[] = [];
  for (let i = 1; i < feeds.length && gaps.length < 5; i++) {
    if (feeds[i]!.at < now - LEARNING_WINDOW) break;
    // 间隔从这一顿开始算到下一顿开始，和常用的说法一致：AAP HealthyChildren.org
    // “How Often and How Much Should Your Baby Eat?”：“nurse every 2 hours from the start of the
    // feeding to the next feeding”（2026-11-13 读过原文）。亲喂一次二三十分钟，按结束时间算会把间隔算短。
    const gap = feeds[i - 1]!.at - feeds[i]!.at;
    const sinceEnd = feeds[i - 1]!.at - feedEnd(feeds[i]!);
    if (sinceEnd >= MIN_GAP && gap <= MAX_GAP) gaps.push(gap);
  }
  const isLearned = gaps.length >= 2;
  const intervalMs = isLearned ? gaps.reduce((a, b) => a + b, 0) / gaps.length : DEFAULT_INTERVAL;
  const sinceMs = last ? now - last.at : 0;
  return { last, sinceMs, intervalMs, isLearned, remainingMs: intervalMs - sinceMs };
}

/** 一次睡超过这么久多半是忘了点“醒了”，不能当真。 */
export const FORGOTTEN_SLEEP_MS = 12 * HOUR;

type SleepEvent = Extract<EventData, { type: 'sleep' }>;

export type SleepState =
  | { status: 'awake' }
  | { status: 'asleep'; sleep: SleepEvent }
  | { status: 'forgotten'; sleep: SleepEvent };

export function sleepState(events: readonly EventData[], now: number): SleepState {
  const sleep = activeSleep(events.filter((e) => e.at <= now));
  if (!sleep) return { status: 'awake' };
  return { status: now - sleep.at > FORGOTTEN_SLEEP_MS ? 'forgotten' : 'asleep', sleep };
}

/** 记录上和奶类型有关的字段。 */
export interface FeedMilk {
  milkType: MilkType | undefined;
  formulaId?: string;
  formula?: FormulaSnapshot;
}

export interface FeedDefaults extends FeedMilk {
  ml: number | undefined;
  /** 瓶喂还是亲喂，跟最新的一条喂奶。 */
  method: FeedMethod;
}

/** 奶量和奶类型只从瓶喂沿用：亲喂的 0ml 和“没有奶类型”不能变成下一次瓶喂的默认值。 */
const bottleFeeds = (feeds: readonly FeedEvent[]) => feeds.filter((feed) => !isBreastFeed(feed));
const methodOf = (feed: FeedEvent | undefined): FeedMethod =>
  feed && isBreastFeed(feed) ? 'breast' : 'bottle';

/**
 * 记喂奶时的默认值：不多一步，直接沿用上一次。喂奶弹层和桌面小工具都用这个。
 *
 * - 瓶喂还是亲喂跟最新的一条。
 * - 奶量跟最新的一条瓶喂。奶类型跟最近标过的一条瓶喂：家人用旧版记的没有这些字段，不能把默认值清掉。
 * - 快照用奶粉现在的数值，这样改配方后新的喂奶按新的算。奶粉被删了就不再沿用，也不用旧快照。
 */
export function lastFeedDefaults(
  events: readonly EventData[],
  formulas: readonly { id: string; data: FormulaData }[],
  now: number,
): FeedDefaults {
  const feeds = feedsNewestFirst(events, now);
  const method = methodOf(feeds[0]);
  const bottles = bottleFeeds(feeds);
  const ml = bottles[0]?.ml;
  const marked = bottles.find((feed) => feed.milkType);
  if (marked?.milkType !== 'formula') return { ml, method, milkType: marked?.milkType };
  const current = formulas.find((formula) => formula.id === marked.formulaId);
  if (!current) return { ml, method, milkType: 'formula' };
  return {
    ml,
    method,
    milkType: 'formula',
    formulaId: current.id,
    formula: formulaSnapshot(current.data),
  };
}

/**
 * 补记时的默认值。比所有喂奶都晚的时间就是“下一次”，和 `lastFeedDefaults` 一样。
 *
 * 更早的时间按那之前最近标过的一条，连快照一起照抄：那天用的就是那时的数值，奶粉后来改过或删了都一样。
 * 那之前没有标过的就不标，显示数据不足，不拿现在的奶粉去猜以前喂的是什么。
 */
export function feedDefaultsAt(
  events: readonly EventData[],
  formulas: readonly { id: string; data: FormulaData }[],
  at: number,
  now: number,
): FeedDefaults {
  const feeds = feedsNewestFirst(events, now);
  const newest = feeds[0];
  if (!newest || at >= newest.at) return lastFeedDefaults(events, formulas, now);
  const bottles = bottleFeeds(feeds);
  const marked = bottles.find((feed) => feed.at <= at && feed.milkType);
  return {
    ml: bottles[0]?.ml,
    method: methodOf(feeds.find((feed) => feed.at <= at)),
    ...(marked ? feedMilkOf(marked) : { milkType: undefined }),
  };
}

/** 一条记录上的奶类型字段，修改时用。 */
export function feedMilkOf(feed: FeedEvent): FeedMilk {
  return { milkType: feed.milkType, formulaId: feed.formulaId, formula: feed.formula };
}

/** 写进记录的字段。没标注就不写这些键，和 v0.1.0 的记录一样。 */
export function feedMilkFields(milk: FeedMilk): Partial<FeedMilk> {
  if (!milk.milkType) return {};
  if (milk.milkType !== 'formula' || !milk.formulaId) return { milkType: milk.milkType };
  return { milkType: 'formula', formulaId: milk.formulaId, formula: milk.formula };
}

/**
 * 奶粉的数值改了以后，哪些已经记下的喂奶存的还是不一样的数值，以及换成现在的数值后是什么样。
 *
 * 喂奶存的是当时的快照，平时改奶粉不动它们（配方换版后，以前喝的还是旧配方）。但数值是填错了才改的话，
 * 以前的每一天会一直错下去，所以保存时问一句要不要一起更新（仓库所有者 2026-12-27 确认）。
 * 现在的数值算不出来（缺冲调方法、没填）时不动以前的：那只会把算得出的日子变成数据不足。
 * 只换快照，时间、奶量和别的字段都不动。名字不一样不算：它不影响计算。
 */
export function feedsWithStaleFormula(
  events: readonly { id: string; data: EventData }[],
  formulaId: string,
  formula: FormulaData,
): { id: string; data: FeedEvent }[] {
  const snapshot = formulaSnapshot(formula);
  if (!nutrientKeys.some((key) => snapshot.per100ml[key] !== undefined)) return [];
  const stale: { id: string; data: FeedEvent }[] = [];
  for (const { id, data } of events) {
    if (!usesFormula(data, formulaId)) continue;
    if (samePer100ml(data.formula?.per100ml, snapshot.per100ml)) continue;
    stale.push({ id, data: { ...data, formula: snapshot } });
  }
  return stale;
}

const usesFormula = (data: EventData, formulaId: string): data is FeedEvent =>
  data.type === 'feed' &&
  !isBreastFeed(data) &&
  data.milkType === 'formula' &&
  data.formulaId === formulaId;

function samePer100ml(
  a: FormulaSnapshot['per100ml'] | undefined,
  b: FormulaSnapshot['per100ml'] | undefined,
): boolean {
  const same = (x: number | undefined, y: number | undefined) =>
    x === undefined || y === undefined ? x === y : Math.abs(x - y) <= 1e-9 * Math.max(1, y);
  return nutrientKeys.every((key) => same(a?.[key], b?.[key]));
}

/** 读写记录的地方。`events` 每次都要读到最新的：写一条要等落盘，这期间同步可能改了别的。 */
export interface FeedRecords {
  events(): readonly { id: string; data: EventData }[];
  write(id: string, data: EventData): Promise<void>;
}

export interface FeedFormulaChange {
  id: string;
  /** 换之前记录上的快照，撤销时放回去。 */
  previous: FormulaSnapshot | undefined;
  written: FormulaSnapshot;
}

/**
 * 把用这款奶粉的喂奶逐条换成现在的数值，返回换了哪些。
 *
 * 每写一条之前都重新读这一条，只换快照：一批要写很多条，每条都等落盘，这期间家人的修改可能同步进来。
 * 拿开始时读到的整条记录去写，会把刚同步来的奶量、备注盖掉，还会把刚删掉的喂奶写回来
 * （写入总是比现有版本新，而且不带删除标记）。已经删掉的、换了奶粉的、数值已经一样的都跳过。
 */
export async function updateFeedFormulas(
  records: FeedRecords,
  formulaId: string,
  formula: FormulaData,
): Promise<FeedFormulaChange[]> {
  const changes: FeedFormulaChange[] = [];
  for (const { id } of feedsWithStaleFormula(records.events(), formulaId, formula)) {
    const current = records.events().find((entry) => entry.id === id);
    const [next] = current ? feedsWithStaleFormula([current], formulaId, formula) : [];
    if (!current || !next?.data.formula) continue;
    const previous = current.data.type === 'feed' ? current.data.formula : undefined;
    await records.write(id, next.data);
    changes.push({ id, previous, written: next.data.formula });
  }
  return changes;
}

/**
 * 撤销 `updateFeedFormulas`：把快照放回去。同样逐条重新读、只动快照；
 * 这条喂奶之后被删了、换了奶粉、或者快照又被改过（不再是我们写的那份）就不动它。
 */
export async function restoreFeedFormulas(
  records: FeedRecords,
  formulaId: string,
  changes: readonly FeedFormulaChange[],
): Promise<void> {
  for (const { id, previous, written } of changes) {
    const current = records.events().find((entry) => entry.id === id)?.data;
    if (!current || !usesFormula(current, formulaId)) continue;
    if (!samePer100ml(current.formula?.per100ml, written.per100ml)) continue;
    const { formula: _written, ...rest } = current;
    await records.write(id, previous ? { ...rest, formula: previous } : rest);
  }
}

/**
 * 下一次喂奶提醒还要等多久；不该提醒时是 null。
 * 只在已经学到喂奶规律时才提醒，默认间隔不够可靠，不应该半夜吵醒人。
 */
export function feedReminderDelayMs(events: readonly EventData[], now: number): number | null {
  const estimate = estimateNextFeed(events, now);
  if (!estimate.last || !estimate.isLearned || estimate.remainingMs <= 0) return null;
  return estimate.remainingMs;
}

/**
 * 每个宝宝的喂奶提醒（issue #106）。`babyId` 是 null 的是只有一个宝宝的家庭，和以前一样只有一条；
 * 有几个宝宝时每个宝宝按自己的喂奶各算一条，不能混在一起算：两个宝宝的间隔会互相拉短。
 */
export function planFeedReminders(
  babies: readonly { babyId: string | null; name: string; events: readonly EventData[] }[],
  now: number,
): { babyId: string | null; name: string; delayMs: number }[] {
  return babies.flatMap(({ babyId, name, events }) => {
    const delayMs = feedReminderDelayMs(events, now);
    return delayMs === null ? [] : [{ babyId, name, delayMs }];
  });
}

export function activeSleep(
  events: readonly EventData[],
): Extract<EventData, { type: 'sleep' }> | null {
  let found: Extract<EventData, { type: 'sleep' }> | null = null;
  for (const e of events) {
    if (e.type === 'sleep' && !e.endAt && (!found || e.at > found.at)) found = e;
  }
  return found;
}

/**
 * 撤销“醒了”：把这条睡眠改回还在睡。`current` 是这条记录现在的样子，`events` 是全部记录。
 * 返回 null 表示不能撤销：这条已经不是结束了的睡眠（家人改过、删了），或者这期间又开始了一条新的睡眠，
 * 再打开这一条就同时有两条“还在睡”。其余字段原样保留，旧版本不认识的字段不能在这里丢掉。
 */
export function undoWake(
  current: EventData | undefined,
  events: readonly EventData[],
): SleepEvent | null {
  if (!current || current.type !== 'sleep' || !current.endAt) return null;
  if (activeSleep(events)) return null;
  const { endAt: _endAt, ...open } = current;
  return open;
}
