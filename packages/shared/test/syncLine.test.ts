import { describe, expect, it } from 'vitest';
import { type SyncLineInput, syncLine, syncLineTappable } from '../src/domain/syncLine';

const base: SyncLineInput = {
  status: 'idle',
  problem: null,
  pendingCount: 0,
  waitingCount: 0,
  lastSuccessAt: 1000,
};

describe('同步状态那一行', () => {
  it('都传好了、连得上：不显示', () => {
    expect(syncLine(base)).toBeNull();
  });

  it('正在传：说几条在同步', () => {
    expect(syncLine({ ...base, status: 'syncing', pendingCount: 2 })).toEqual({
      kind: 'syncing',
      count: 2,
    });
  });

  it('没连上又有没传的：说只在这台手机上，并分清原因', () => {
    for (const [problem, reason] of [
      ['noNetwork', 'noNetwork'],
      ['network', 'network'],
      ['client', 'network'],
      ['server', 'server'],
      ['upgrade', 'upgrade'],
      [null, 'network'],
    ] as const) {
      expect(syncLine({ ...base, status: 'offline', problem, pendingCount: 3 })).toEqual({
        kind: 'localOnly',
        reason,
        count: 3,
      });
    }
  });

  it('没连上时在等记录空间的也算只在这台手机上', () => {
    expect(
      syncLine({
        ...base,
        status: 'offline',
        problem: 'network',
        pendingCount: 2,
        waitingCount: 2,
      }),
    ).toEqual({ kind: 'localOnly', reason: 'network', count: 2 });
  });

  it('没连上但自己的都传了：提醒家人的记录可能还没到，带上次同步的时间', () => {
    expect(syncLine({ ...base, status: 'offline', problem: 'server' })).toEqual({
      kind: 'notUpdated',
      reason: 'server',
      lastSuccessAt: 1000,
    });
  });

  it('连得上、只剩在等记录空间的：说空间满了，不说正在同步', () => {
    expect(syncLine({ ...base, pendingCount: 2, waitingCount: 2 })).toEqual({
      kind: 'waitingForSpace',
      count: 2,
    });
  });

  it('连得上、一部分在等记录空间：只数在传的', () => {
    expect(syncLine({ ...base, status: 'syncing', pendingCount: 3, waitingCount: 1 })).toEqual({
      kind: 'syncing',
      count: 2,
    });
  });

  it('没连上的两种能点了马上同步，其余不能，要更新 App 时也不能', () => {
    expect(syncLineTappable({ kind: 'localOnly', reason: 'network', count: 1 })).toBe(true);
    expect(syncLineTappable({ kind: 'notUpdated', reason: 'server', lastSuccessAt: null })).toBe(
      true,
    );
    expect(syncLineTappable({ kind: 'syncing', count: 1 })).toBe(false);
    expect(syncLineTappable({ kind: 'localOnly', reason: 'upgrade', count: 1 })).toBe(false);
    expect(syncLineTappable({ kind: 'waitingForSpace', count: 1 })).toBe(false);
  });
});
