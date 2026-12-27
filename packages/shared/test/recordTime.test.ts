import { describe, expect, it } from 'vitest';
import { MAX_MINUTES_AGO, parseMinutesAgo, stepMinutesAgo } from '../src';

describe('几分钟前', () => {
  it('一次加减一分钟，不会到 0，也不会超过上限', () => {
    expect(stepMinutesAgo(5, 1)).toBe(6);
    expect(stepMinutesAgo(5, -1)).toBe(4);
    expect(stepMinutesAgo(1, -1)).toBe(1);
    expect(stepMinutesAgo(MAX_MINUTES_AGO, 1)).toBe(MAX_MINUTES_AGO);
  });

  it('输入的分钟数原样采用，超出范围收到上下限', () => {
    expect(parseMinutesAgo('7')).toBe(7);
    expect(parseMinutesAgo(' 95 ')).toBe(95);
    expect(parseMinutesAgo('0')).toBe(1);
    expect(parseMinutesAgo('999999')).toBe(MAX_MINUTES_AGO);
  });

  it('不是整数的不认', () => {
    for (const text of ['', ' ', '-5', '7.5', '7,5', 'abc']) {
      expect(parseMinutesAgo(text)).toBeNull();
    }
  });
});
