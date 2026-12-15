import { afterEach, describe, expect, it } from 'vitest';
import {
  clockStyle,
  clockText,
  formatClock,
  hourLabel,
  resolveClockStyle,
  setClockStyle,
  setLocale,
  withClockStyle,
  withLocale,
} from '../src';

const at = (hour: number, minute: number) => new Date(2026, 11, 15, hour, minute).getTime();

afterEach(() => {
  setClockStyle('24h');
  setLocale('zh');
});

describe('12 小时制和 24 小时制', () => {
  it('默认 24 小时制，写法和以前一样', () => {
    expect(clockStyle()).toBe('24h');
    expect(formatClock(at(0, 5))).toBe('00:05');
    expect(formatClock(at(14, 20))).toBe('14:20');
    expect(formatClock(at(23, 59))).toBe('23:59');
    expect(hourLabel(7)).toBe('07');
  });

  it('只看手机的系统设置：关了 24 小时制才是 12 小时制，读不到就是 24 小时制', () => {
    expect(resolveClockStyle(false)).toBe('12h');
    expect(resolveClockStyle(true)).toBe('24h');
    expect(resolveClockStyle(null)).toBe('24h');
    expect(resolveClockStyle(undefined)).toBe('24h');
  });

  it('12 小时制：半夜是 12 AM，中午是 12 PM，小时不补零，分钟补零', () => {
    withLocale('en', () =>
      withClockStyle('12h', () => {
        expect(formatClock(at(0, 0))).toBe('12:00 AM');
        expect(formatClock(at(0, 5))).toBe('12:05 AM');
        expect(formatClock(at(1, 9))).toBe('1:09 AM');
        expect(formatClock(at(11, 59))).toBe('11:59 AM');
        expect(formatClock(at(12, 0))).toBe('12:00 PM');
        expect(formatClock(at(12, 30))).toBe('12:30 PM');
        expect(formatClock(at(14, 20))).toBe('2:20 PM');
        expect(formatClock(at(23, 59))).toBe('11:59 PM');
        expect(clockText(15, 4)).toBe('3:04 PM');
      }),
    );
  });

  it('中文手机开着 12 小时制时写上午、下午，不看语言决定用哪一种', () => {
    withLocale('zh', () =>
      withClockStyle('12h', () => {
        expect(formatClock(at(0, 5))).toBe('上午12:05');
        expect(formatClock(at(9, 30))).toBe('上午9:30');
        expect(formatClock(at(12, 0))).toBe('下午12:00');
        expect(formatClock(at(14, 20))).toBe('下午2:20');
      }),
    );
    withLocale('en', () => expect(formatClock(at(14, 20))).toBe('14:20'));
  });

  it('一天的 24 个钟点在 12 小时制下各不相同，半夜和中午不会混', () => {
    for (const locale of ['zh', 'en'] as const) {
      withLocale(locale, () =>
        withClockStyle('12h', () => {
          const labels = Array.from({ length: 24 }, (_, hour) => hourLabel(hour));
          expect(new Set(labels).size).toBe(24);
          const clocks = Array.from({ length: 24 }, (_, hour) => formatClock(at(hour, 0)));
          expect(new Set(clocks).size).toBe(24);
        }),
      );
    }
    withLocale('en', () =>
      withClockStyle('12h', () => {
        expect(hourLabel(0)).toBe('12 AM');
        expect(hourLabel(12)).toBe('12 PM');
        expect(hourLabel(14)).toBe('2 PM');
      }),
    );
    withLocale('zh', () => withClockStyle('12h', () => expect(hourLabel(14)).toBe('下午 2')));
  });

  it('withClockStyle 跑完换回原来的，抛错也一样', () => {
    expect(() =>
      withClockStyle('12h', () => {
        throw new Error('x');
      }),
    ).toThrow();
    expect(clockStyle()).toBe('24h');
  });
});
