import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIMELINE_TAB,
  type EventData,
  parseTimelineTab,
  serializeTimelineTab,
  timelineEntries,
  timelineGapBelow,
} from '../src';

const HOUR = 3_600_000;
const MIN = 60_000;
const now = new Date(2026, 11, 17, 15, 0).getTime();
const entry = (id: string, data: EventData) => ({ id, data });
const feed = (id: string, minutesAgo: number) =>
  entry(id, { type: 'feed', at: now - minutesAgo * MIN, ml: 90 });
const diaper = (id: string, minutesAgo: number) =>
  entry(id, { type: 'diaper', at: now - minutesAgo * MIN, kind: 'wee' });

describe('时间线按类型分开', () => {
  it('喂奶 tab 只有喂奶，间隔是两次喂奶之间，不被中间的尿布打断', () => {
    const list = timelineEntries(
      [
        feed('f1', 10),
        diaper('d1', 60),
        entry('s1', { type: 'sleep', at: now - 90 * MIN, endAt: now - 30 * MIN }),
        feed('f2', 200),
      ],
      now,
      'feed',
    );
    expect(list.map((e) => e.id)).toEqual(['f1', 'f2']);
    expect(timelineGapBelow(list, 0)).toBe(190);
  });

  it('先按类型筛选再取 8 条：尿布记得多也不会把喂奶挤掉', () => {
    const diapers = Array.from({ length: 10 }, (_, i) => diaper(`d${i}`, i + 1));
    const feeds = Array.from({ length: 9 }, (_, i) => feed(`f${i}`, 60 + i * 60));
    const list = timelineEntries([...diapers, ...feeds], now, 'feed');
    expect(list.map((e) => e.id)).toEqual(feeds.slice(0, 8).map((e) => e.id));
  });

  it('吸奶不算喂奶，只在全部里；身高体重哪里都没有', () => {
    const events = [
      entry('pump', { type: 'pump', at: now - 20 * MIN, ml: 120, side: 'left' }),
      entry('growth', { type: 'growth', at: now - 30 * MIN, weightKg: 4, lengthCm: 50 }),
      feed('f', 40),
    ] as { id: string; data: EventData }[];
    expect(timelineEntries(events, now, 'feed').map((e) => e.id)).toEqual(['f']);
    expect(timelineEntries(events, now, 'all').map((e) => e.id)).toEqual(['pump', 'f']);
  });

  it('没结束、跨过窗口起点的睡眠在睡眠 tab 里', () => {
    const events = [
      feed('f', 10),
      entry('crossing', { type: 'sleep', at: now - 26 * HOUR, endAt: now - 22 * HOUR }),
      entry('open', { type: 'sleep', at: now - 30 * HOUR }),
    ];
    expect(timelineEntries(events, now, 'sleep').map((e) => e.id)).toEqual(['crossing', 'open']);
    expect(timelineEntries(events, now, 'feed').map((e) => e.id)).toEqual(['f']);
  });

  it('尿布 tab 只有尿布', () => {
    const list = timelineEntries([feed('f', 5), diaper('d1', 10), diaper('d2', 25)], now, 'diaper');
    expect(list.map((e) => e.id)).toEqual(['d1', 'd2']);
    expect(timelineGapBelow(list, 0)).toBe(15);
  });

  it('全部和以前一样：相邻两行之间的间隔，不管类型', () => {
    const events = [feed('f', 10), diaper('d', 25)];
    const list = timelineEntries(events, now, 'all');
    expect(list.map((e) => e.id)).toEqual(['f', 'd']);
    expect(timelineGapBelow(list, 0)).toBe(15);
    expect(timelineEntries(events, now).map((e) => e.id)).toEqual(['f', 'd']);
  });
});

describe('记住上次选的 tab', () => {
  it('第一次用是喂奶', () => {
    expect(DEFAULT_TIMELINE_TAB).toBe('feed');
    expect(parseTimelineTab(null)).toBe('feed');
    expect(parseTimelineTab(undefined)).toBe('feed');
  });

  it('存进去的读得回来', () => {
    for (const tab of ['feed', 'diaper', 'sleep', 'all'] as const) {
      expect(parseTimelineTab(serializeTimelineTab(tab))).toBe(tab);
    }
  });

  it('文件坏了或者是不认识的值，回到喂奶', () => {
    expect(parseTimelineTab('')).toBe('feed');
    expect(parseTimelineTab('{not json')).toBe('feed');
    expect(parseTimelineTab('{"tab":"bogus"}')).toBe('feed');
    expect(parseTimelineTab('{"tab":42}')).toBe('feed');
    expect(parseTimelineTab('null')).toBe('feed');
    expect(parseTimelineTab('"diaper"')).toBe('feed');
  });
});
