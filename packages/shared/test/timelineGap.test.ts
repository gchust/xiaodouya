import { describe, expect, it } from 'vitest';
import { timelineGapBelow, timelineGapMinutes } from '../src';

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 14, h, m, s).getTime();

describe('timelineGapMinutes', () => {
  it('和两行显示的钟点之差一致', () => {
    expect(timelineGapMinutes(at(14, 23), at(10, 58))).toBe(205);
    expect(timelineGapMinutes(at(8, 11), at(2, 41))).toBe(330);
  });

  it('按钟点算，不按秒数：14:23:05 和 14:22:55 隔 1 分钟，14:23:50 和 14:23:05 不写', () => {
    expect(timelineGapMinutes(at(14, 23, 5), at(14, 22, 55))).toBe(1);
    expect(timelineGapMinutes(at(14, 23, 50), at(14, 23, 5))).toBeUndefined();
    expect(timelineGapMinutes(at(10, 58, 59), at(8, 11, 0))).toBe(167);
  });

  it('跨过午夜', () => {
    expect(timelineGapMinutes(at(2, 41), new Date(2026, 11, 13, 21, 15).getTime())).toBe(326);
  });

  it('顺序反了（新的在后）不写', () => {
    expect(timelineGapMinutes(at(10, 58), at(14, 23))).toBeUndefined();
  });
});

describe('timelineGapBelow', () => {
  const rows = [at(14, 23), at(14, 23, 30), at(10, 58)].map((t) => ({ data: { at: t } }));

  it('每一行和下一行比，最后一行没有', () => {
    expect(timelineGapBelow(rows, 0)).toBeUndefined();
    expect(timelineGapBelow(rows, 1)).toBe(205);
    expect(timelineGapBelow(rows, 2)).toBeUndefined();
  });
});
