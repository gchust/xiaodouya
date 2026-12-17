import { describe, expect, it } from 'vitest';
import {
  hasSendable,
  shouldSyncOnWidgetTick,
  WIDGET_STALE_SYNC_MS,
} from '../src/data/pendingSyncPolicy';

describe('后台补传和小工具定时同步', () => {
  it('在等记录空间的不算能传的：补传也传不上去', () => {
    expect(hasSendable({ pendingCount: 2, waitingCount: 2 })).toBe(false);
    expect(hasSendable({ pendingCount: 3, waitingCount: 2 })).toBe(true);
    expect(hasSendable({ pendingCount: 0, waitingCount: 0 })).toBe(false);
  });

  it('刚同步过但还有没传上去的：小工具定时刷新时也同步，不等 10 分钟', () => {
    const now = 1_000_000;
    expect(
      shouldSyncOnWidgetTick({ syncedAt: now - 60_000, now, pendingCount: 1, waitingCount: 0 }),
    ).toBe(true);
    expect(
      shouldSyncOnWidgetTick({ syncedAt: now - 60_000, now, pendingCount: 0, waitingCount: 0 }),
    ).toBe(false);
    expect(
      shouldSyncOnWidgetTick({
        syncedAt: now - WIDGET_STALE_SYNC_MS,
        now,
        pendingCount: 0,
        waitingCount: 0,
      }),
    ).toBe(true);
  });
});
