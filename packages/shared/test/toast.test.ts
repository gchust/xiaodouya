import { describe, expect, it } from 'vitest';
import { TOAST_MS, TOAST_SCREEN_READER_MS, toastDurationMs } from '../src';

describe('提示条显示多久', () => {
  const plain = { base: TOAST_MS, hasAction: true, screenReader: false };

  it('平时 3.6 秒，带不带撤销都一样', () => {
    expect(toastDurationMs(plain)).toBe(3600);
    expect(toastDurationMs({ ...plain, hasAction: false })).toBe(3600);
  });

  it('开着读屏时，带撤销的至少留 10 秒', () => {
    expect(toastDurationMs({ ...plain, screenReader: true })).toBe(TOAST_SCREEN_READER_MS);
    expect(toastDurationMs({ ...plain, base: 15_000, screenReader: true })).toBe(15_000);
  });

  it('纯文字的不延长：读屏会读完，留着只会挡住下面的内容', () => {
    expect(toastDurationMs({ ...plain, hasAction: false, screenReader: true })).toBe(3600);
    expect(toastDurationMs({ ...plain, hasAction: false, recommendedMs: 30_000 })).toBe(3600);
  });

  it('系统的“操作时间”调长了就照做，调短了不会比平时短', () => {
    expect(toastDurationMs({ ...plain, recommendedMs: 30_000 })).toBe(30_000);
    expect(toastDurationMs({ ...plain, recommendedMs: 1000 })).toBe(3600);
    expect(toastDurationMs({ ...plain, recommendedMs: Number.NaN })).toBe(3600);
    expect(toastDurationMs({ ...plain, screenReader: true, recommendedMs: 30_000 })).toBe(30_000);
  });

  it('E2E 构建更长的时长不会被缩短', () => {
    expect(toastDurationMs({ ...plain, base: 8000 })).toBe(8000);
    expect(toastDurationMs({ ...plain, base: 8000, screenReader: true })).toBe(10_000);
  });
});
