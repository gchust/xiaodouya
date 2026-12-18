import { randomUUID } from 'node:crypto';
import type { ServerRecord, SyncRequest, SyncResponse } from '@xiaodouya/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LocalDb, RecordStore, type StoredRecord } from '../src/data/store';
import {
  SyncEngine,
  type SyncState,
  type SyncTransport,
  syncProblemOf,
} from '../src/data/syncEngine';

/**
 * 爸爸记了一条，妈妈怎么刷新都看不到（2026-12-17）：同步请求没有超时，卡住的一轮挡住之后所有同步，
 * 界面又说“已同步给妈妈”。这里测的是卡住之后能不能自己恢复、状态是不是如实。
 */

class MemoryDb implements LocalDb {
  records = new Map<string, StoredRecord>();
  cursor = 0;
  meta = new Map<string, string>();
  async loadAll() {
    return [...this.records.values()];
  }
  async put(r: StoredRecord) {
    this.records.set(r.id, r);
  }
  async putMany(rs: StoredRecord[], cursor: number) {
    for (const r of rs) this.records.set(r.id, r);
    this.cursor = cursor;
  }
  async getCursor() {
    return this.cursor;
  }
  async getMeta(key: string) {
    return this.meta.get(key) ?? null;
  }
  async setMeta(key: string, value: string) {
    this.meta.set(key, value);
  }
  async deleteCollections(collections: readonly string[]) {
    for (const [id, r] of this.records)
      if (collections.includes(r.collection)) this.records.delete(id);
  }
  async clear() {
    this.records.clear();
    this.cursor = 0;
    this.meta.clear();
  }
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`http ${status}`);
  }
}

/** 和 data.test.ts 的 FakeServer 一样的服务端规则，外加“请求发出去了但永远不回来”。 */
class Server implements SyncTransport {
  log: ServerRecord[] = [];
  seq = 0;
  requests: SyncRequest[] = [];
  /** 请求发出去了，响应永远不回来，也不理会 abort：半开的连接就是这样。 */
  hang = false;
  fail: Error | null = null;
  waits = 0;
  waitHang = false;
  waitFail: Error | null = null;

  sync(req: SyncRequest): Promise<SyncResponse> {
    this.requests.push(req);
    if (this.hang) return new Promise(() => {});
    if (this.fail) return Promise.reject(this.fail);
    for (const change of req.changes) {
      const existing = this.log.find((r) => r.id === change.id);
      if (existing && change.updatedAt <= existing.updatedAt) continue;
      this.log = this.log.filter((r) => r.id !== change.id);
      this.log.push({ ...change, seq: ++this.seq, createdBy: null });
    }
    const records = this.log.filter((r) => r.seq > req.cursor).sort((a, b) => a.seq - b.seq);
    return Promise.resolve({
      cursor: this.seq,
      hasMore: false,
      records,
      rejected: [],
      role: 'admin',
    });
  }

  wait(_cursor: number, signal: AbortSignal): Promise<{ changed: boolean }> {
    this.waits += 1;
    if (this.waitHang) return new Promise(() => {});
    if (this.waitFail) return Promise.reject(this.waitFail);
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve({ changed: false }));
    });
  }
}

const feed = (at = 1000) => ({ type: 'feed' as const, at, ml: 90 });

function device(server: Server) {
  const db = new MemoryDb();
  const store = new RecordStore(db);
  const states: SyncState[] = [];
  const engine = new SyncEngine(store, db, server, { onStatus: (s) => states.push(s) });
  return { db, store, engine, states };
}

const settle = <T>(promise: Promise<T>, ms = 200) =>
  Promise.race([
    promise.then(() => 'done' as const),
    new Promise<'stuck'>((resolve) => setTimeout(() => resolve('stuck'), ms)),
  ]);

describe('同步请求卡住之后', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('请求一直不回来：到点放弃、退避后重发，之后记的也传得上去', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    server.hang = true;
    await a.store.write('event', randomUUID(), feed());
    void a.engine.syncNow();
    // 45 秒放弃，2 秒后才重试：中间这段是“没连上”。
    await vi.advanceTimersByTimeAsync(46_000);
    expect(a.states.at(-1)).toMatchObject({ status: 'offline', problem: 'network' });
    server.hang = false;
    await a.store.write('event', randomUUID(), feed(2000));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.log).toHaveLength(2);
    expect(a.store.getSnapshot().pendingCount).toBe(0);
    expect(a.states.at(-1)?.status).toBe('idle');
    a.engine.stop();
  });

  it('长轮询卡住时到点重连，不会一直挂着收不到家人的记录', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    server.waitHang = true;
    const before = server.waits;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(server.waits).toBeGreaterThan(before + 1);
    a.engine.stop();
  });

  it('长轮询连不上时同步一轮，让状态如实变成连不上，而不是一直显示正常', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    expect(a.states.at(-1)?.status).toBe('idle');
    server.fail = new Error('network');
    server.waitFail = new Error('network');
    // 正在等的那次长轮询不会回来了（服务端不理会），到点放弃后再连就是失败。
    await vi.advanceTimersByTimeAsync(50_000);
    expect(a.states.at(-1)?.status).toBe('offline');
    a.engine.stop();
  });
});

describe('退出界面再进来', () => {
  it('stop 之后 start 不会接在卡住的那一轮后面', async () => {
    const server = new Server();
    const a = device(server);
    server.hang = true;
    void a.engine.start();
    await new Promise((r) => setTimeout(r, 10));
    a.engine.stop();
    server.hang = false;
    await a.store.write('event', randomUUID(), feed());
    expect(await settle(a.engine.start())).toBe('done');
    expect(server.log).toHaveLength(1);
    a.engine.stop();
  });

  it('退出后卡住的那一轮的结果不会再报状态', async () => {
    const server = new Server();
    const a = device(server);
    server.hang = true;
    void a.engine.start();
    await new Promise((r) => setTimeout(r, 10));
    a.engine.stop();
    const count = a.states.length;
    await new Promise((r) => setTimeout(r, 10));
    expect(a.states.slice(count).some((s) => s.status === 'offline')).toBe(false);
  });
});

describe('手动同步（点状态行、下拉刷新、回到前台）', () => {
  it('返回这一次成没成功', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    server.fail = new Error('network');
    await a.store.write('event', randomUUID(), feed());
    expect(await a.engine.retryNow()).toBe('failed');
    server.fail = null;
    expect(await a.engine.retryNow()).toBe('ok');
    expect(a.store.getSnapshot().pendingCount).toBe(0);
    a.engine.stop();
  });

  it('放弃卡了很久的请求，马上重新发', async () => {
    vi.useFakeTimers();
    try {
      const server = new Server();
      const a = device(server);
      await a.engine.start();
      server.hang = true;
      await a.store.write('event', randomUUID(), feed());
      void a.engine.syncNow();
      await vi.advanceTimersByTimeAsync(15_000);
      server.hang = false;
      const result = a.engine.retryNow();
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe('ok');
      expect(server.log).toHaveLength(1);
      a.engine.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  // 模拟器上断网时点“立即同步”，过了一分钟还没有结果：点的时候刚好有一轮自动重试在传，
  // 原来等它失败后再排一轮，两个时限（各 40 多秒）之后才说“还是没连上”。
  it('点的时候正好有一轮刚发出去：等这一轮的结果，不在后面再排一轮', async () => {
    vi.useFakeTimers();
    try {
      const server = new Server();
      const a = device(server);
      await a.engine.start();
      server.hang = true;
      await a.store.write('event', randomUUID(), feed());
      void a.engine.syncNow();
      // 45 秒放弃，2 秒后自动重试，再过 1 秒用户点了。
      await vi.advanceTimersByTimeAsync(48_000);
      const sent = server.requests.length;
      let outcome: string | null = null;
      void a.engine.retryNow().then((o) => {
        outcome = o;
      });
      // 自动重试那一轮在 47 + 45 = 92 秒放弃：之前不能拿第一轮的旧结果交差。
      await vi.advanceTimersByTimeAsync(40_000);
      expect(outcome).toBeNull();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(outcome).toBe('failed');
      expect(server.requests.length).toBe(sent);
      a.engine.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('系统说没网时也试一次：网络状态可能是旧的', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    a.engine.setOnline(false);
    await a.store.write('event', randomUUID(), feed());
    expect(await a.engine.retryNow()).toBe('ok');
    expect(server.log).toHaveLength(1);
    a.engine.stop();
  });
});

describe('同步状态', () => {
  it('网络事件不会把“没传上去”改回正常', async () => {
    const server = new Server();
    const a = device(server);
    server.fail = new Error('network');
    await a.engine.start();
    await a.store.write('event', randomUUID(), feed());
    await a.engine.syncNow();
    expect(a.states.at(-1)?.status).toBe('offline');
    a.engine.setOnline(true);
    expect(a.states.at(-1)?.status).toBe('offline');
    a.engine.stop();
  });

  it('分清没网、服务器出错、要更新', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    a.engine.setOnline(false);
    expect(a.states.at(-1)).toMatchObject({ status: 'offline', problem: 'noNetwork' });
    a.engine.setOnline(true);
    server.fail = new HttpError(503);
    await a.engine.syncNow();
    expect(a.states.at(-1)).toMatchObject({ status: 'offline', problem: 'server' });
    server.fail = new HttpError(426);
    await a.engine.syncNow();
    expect(a.states.at(-1)).toMatchObject({ status: 'offline', problem: 'upgrade' });
    server.fail = null;
    await a.engine.syncNow();
    expect(a.states.at(-1)).toMatchObject({ status: 'idle', problem: null });
    a.engine.stop();
  });

  it('带上最后一次同步成功的时间，重启后也有', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    const at = a.states.at(-1)?.lastSuccessAt;
    expect(at).toBeTypeOf('number');
    a.engine.stop();
    const again = new SyncEngine(new RecordStore(a.db), a.db, server, {
      onStatus: (s) => a.states.push(s),
    });
    server.fail = new Error('network');
    await again.start();
    expect(a.states.at(-1)).toMatchObject({ status: 'offline', lastSuccessAt: at });
    again.stop();
  });

  it('错误归类', () => {
    expect(syncProblemOf(new HttpError(503))).toBe('server');
    expect(syncProblemOf(new HttpError(429))).toBe('server');
    expect(syncProblemOf(new HttpError(426))).toBe('upgrade');
    expect(syncProblemOf(new HttpError(400))).toBe('client');
    expect(syncProblemOf(new Error('network'))).toBe('network');
    expect(syncProblemOf({ status: 0 })).toBe('network');
  });
});

describe('代码审查补的（F-199）', () => {
  it('界面重新挂载时没网：重新开始后状态还是没网，不会显示成正常', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    a.engine.setOnline(false);
    await a.store.write('event', randomUUID(), feed());
    a.engine.stop();
    await a.engine.start();
    expect(a.engine.getState()).toMatchObject({ status: 'offline', problem: 'noNetwork' });
    a.engine.stop();
  });

  it('长轮询通了就是有网：手机说没网是旧消息，记录照样传上去', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    a.engine.setOnline(false);
    await a.store.write('event', randomUUID(), feed());
    // 让正在等的长轮询回来（服务端在 abort 时回答“没有新内容”），下一次长轮询马上回答“有”。
    server.wait = (_cursor, _signal) => Promise.resolve({ changed: true });
    await a.engine.retryNow();
    server.log = [];
    a.engine.setOnline(false);
    await a.store.write('event', randomUUID(), feed(2000));
    await new Promise((r) => setTimeout(r, 50));
    expect(server.log).toHaveLength(1);
    a.engine.stop();
  });

  it('手动同步放弃卡住的请求时不闪一下“没连上”', async () => {
    vi.useFakeTimers();
    try {
      const server = new Server();
      const a = device(server);
      await a.engine.start();
      server.hang = true;
      await a.store.write('event', randomUUID(), feed());
      void a.engine.syncNow();
      await vi.advanceTimersByTimeAsync(15_000);
      server.hang = false;
      const before = a.states.length;
      const result = a.engine.retryNow();
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toBe('ok');
      expect(a.states.slice(before).some((s) => s.status === 'offline')).toBe(false);
      a.engine.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('退出后状态清空，不带着上一个账号的“上次同步”', async () => {
    const server = new Server();
    const a = device(server);
    await a.engine.start();
    expect(a.engine.getState().lastSuccessAt).toBeTypeOf('number');
    a.engine.stop();
    expect(a.engine.getState()).toEqual({ status: 'idle', problem: null, lastSuccessAt: null });
  });
});
