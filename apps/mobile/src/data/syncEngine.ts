import {
  canReadCollection,
  collections,
  type Role,
  type ServerRecord,
  type SyncRequest,
  type SyncResponse,
} from '@xiaodouya/shared';
import type { LocalDb, RecordStore } from './store';

export interface SyncTransport {
  sync(request: SyncRequest): Promise<SyncResponse>;
  wait(cursor: number, signal: AbortSignal): Promise<{ changed: boolean }>;
}

export type SyncStatus = 'idle' | 'syncing' | 'offline';

export interface SyncEvents {
  /**
   * 这一轮同步拿到了其他家人的新记录（不含自己刚上传的）。分几页拉取也只调用一次。
   * 第一次拉取和权限升级后重新拉取的历史不算。
   */
  onRemote?(records: ServerRecord[]): void;
  onStatus?(status: SyncStatus): void;
  /** 有记录被服务端拒绝（比如权限变了），不会再重试。 */
  onRejected?(count: number): void;
  /**
   * 家庭的记录空间满了，有记录先留在手机上，之后自动再试。`count` 是这时一共有几条在等。
   * 一直满着的时候只说一次，等着的都传上去（或删掉）之后又满了才再说。
   */
  onWaitingForSpace?(count: number): void;
  /** 一轮同步成功完成。 */
  onSynced?(): void;
}

export const ROLE_KEY = 'role';
/** 最后一次同步成功的时间，小工具要如实显示数据新到什么时候。 */
export const LAST_SYNC_KEY = 'lastSyncAt';
const OUTBOX_BATCH = 200;
/**
 * 服务端的请求体上限是 5 MB。超了会一直 413，退避重试也没用，后面的记录全被堵住。
 * 用字符数乘 3 估算：一个汉字在 UTF-8 里 3 字节。估高了只是多发一次请求。
 */
const OUTBOX_MAX_BYTES = 4 * 1024 * 1024;
const LIVE_BACKOFF_MS = 5_000;
const MAX_ROUNDS = 50;
const MIN_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;
/**
 * 家庭的记录空间满了被拒绝的记录，隔这么久才再发一次。
 * 每轮都发的话，满了的家庭每次同步都白传一遍；不发的话腾出空间后也传不上去。
 */
const HELD_RETRY_MS = 10 * 60_000;
/** 服务端 `rejected[].reason`：暂时收不下，之后要再试的。其余的重试也不会成功。 */
const RETRY_LATER_REASON = 'family_data_full';

/** 取开头不超过大小上限的一段。至少一条：单条太大也要发出去，让服务端决定，不能卡在队列里。 */
export function batchWithinBytes<T extends { data: unknown }>(records: T[], maxBytes: number): T[] {
  let bytes = 0;
  for (const [index, record] of records.entries()) {
    bytes += (JSON.stringify(record.data)?.length ?? 0) * 3 + 200;
    if (bytes > maxBytes && index > 0) return records.slice(0, index);
  }
  return records;
}

/**
 * 双向同步。约定：
 * - 任意时刻最多一轮同步在跑；期间的新请求合并成跑完后再来一轮。
 * - 失败不抛给界面：记录已经在本地了，用指数退避在后台重试。
 */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = MIN_RETRY_MS;
  private online = true;
  private live: AbortController | null = null;
  private stopped = true;
  /** 每次 stop 加一。请求发出后才退出登录的话，响应属于上一个会话，不能写进本地。 */
  private session = 0;
  /** 这次启动后是否同步成功过。游标为 0 也可能只是家庭还是空的，不一定是在拉历史。 */
  private hasSynced = false;
  private cursor = 0;
  private lastSentIds = new Set<string>();
  private lastRole: Role | null = null;
  private heldAt = 0;
  /**
   * 已经说过空间满了。满着的时候每记一条都会被拒绝，每次都提示的话，提示条会顶掉
   * “已记录 · 撤销”，刚记的那条就点不到撤销了；一共几条在等，“今天”页的同步状态一直写着。
   */
  private toldWaiting = false;

  constructor(
    private store: RecordStore,
    private db: LocalDb,
    private transport: SyncTransport,
    private events: SyncEvents = {},
    private scheduler: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    this.cursor = await this.db.getCursor();
    this.lastRole = (await this.db.getMeta(ROLE_KEY)) as Role | null;
    this.startLiveLoop();
    await this.syncNow();
  }

  stop(): void {
    this.stopped = true;
    this.session += 1;
    this.hasSynced = false;
    this.heldAt = 0;
    this.toldWaiting = false;
    this.live?.abort();
    this.live = null;
    if (this.retryTimer) this.scheduler.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  setOnline(online: boolean): void {
    const cameBack = online && !this.online;
    this.online = online;
    this.events.onStatus?.(online ? 'idle' : 'offline');
    if (cameBack) void this.syncNow();
  }

  /** 触发一轮同步，并等待它（以及期间排队的同步）结束。 */
  syncNow(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.loop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * 只同步一轮，不开长轮询，也不安排重试。给没有界面在跑的后台任务（桌面小工具）用：
   * 失败了记录还在发件箱里，下一次同步会接着传。
   */
  syncOnce(): Promise<void> {
    if (!this.stopped) return this.syncNow();
    if (this.running) return this.running;
    this.running = (async () => {
      this.online = true;
      this.cursor = await this.db.getCursor();
      this.lastRole = (await this.db.getMeta(ROLE_KEY)) as Role | null;
      await this.loop();
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async loop(): Promise<void> {
    do {
      this.again = false;
      await this.runOnce();
    } while (this.again && !this.stopped);
  }

  private async runOnce(): Promise<void> {
    if (!this.online) return;
    const session = this.session;
    this.events.onStatus?.('syncing');
    let pullingHistory = this.cursor === 0 && !this.hasSynced;
    const arrived: ServerRecord[] = [];
    const announce = () => {
      if (arrived.length > 0 && session === this.session) this.events.onRemote?.(arrived);
    };
    try {
      if (Date.now() - this.heldAt >= HELD_RETRY_MS) this.store.retryHeld();
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const sent = batchWithinBytes(this.store.dirtyRecords(OUTBOX_BATCH), OUTBOX_MAX_BYTES);
        for (const record of sent) this.lastSentIds.add(record.id);
        const response = await this.transport.sync({
          cursor: this.cursor,
          changes: sent.map((r) => ({
            id: r.id,
            collection: r.collection,
            data: r.data,
            deleted: r.deleted,
            updatedAt: r.updatedAt,
          })),
        });
        if (session !== this.session) return;
        const retryLater = new Set(
          response.rejected.filter((r) => r.reason === RETRY_LATER_REASON).map((r) => r.id),
        );
        const applied = await this.store.applySyncResult(
          sent,
          response.records,
          retryLater,
          response.cursor,
        );
        if (retryLater.size > 0) this.heldAt = Date.now();
        this.cursor = response.cursor;
        const fromOthers = applied.filter((r) => !this.lastSentIds.has(r.id));
        if (!pullingHistory) arrived.push(...fromOthers);
        for (const record of sent) this.lastSentIds.delete(record.id);
        const refused = response.rejected.length - retryLater.size;
        if (refused > 0) this.events.onRejected?.(refused);
        if (retryLater.size > 0 && !this.toldWaiting) {
          this.toldWaiting = true;
          this.events.onWaitingForSpace?.(this.store.getSnapshot().waitingCount);
        }
        const resync = await this.applyRole(response.role);
        if (resync) pullingHistory = true;
        const moreToSend = this.store.dirtyRecords(1).length > 0;
        if (!response.hasMore && !moreToSend && !resync) break;
      }
      announce();
      // 等着的都传上去或删掉了：以后再满算新的一次，要再说。
      if (this.store.getSnapshot().waitingCount === 0) this.toldWaiting = false;
      this.hasSynced = true;
      this.retryMs = MIN_RETRY_MS;
      await this.db.setMeta(LAST_SYNC_KEY, String(Date.now()));
      this.events.onStatus?.('idle');
      this.events.onSynced?.();
    } catch {
      // 前面几页已经写进本地，游标也过去了，这时不说就再也不会说了。
      announce();
      this.events.onStatus?.('offline');
      this.scheduleRetry();
    }
  }

  /**
   * 角色变化会改变“能读到什么”，而游标已经越过了当时读不到的记录。
   * 升级后从头重新拉取，降级后清掉现在无权查看的内容。返回是否需要继续拉取。
   */
  private async applyRole(role: Role): Promise<boolean> {
    const previous = this.lastRole;
    if (previous === role) return false;
    if (previous !== null) {
      const unreadable = collections.filter((name) => !canReadCollection(role, name));
      if (unreadable.length > 0) await this.store.purgeCollections(unreadable);
    }
    const widened =
      previous !== null &&
      collections.some(
        (name) => canReadCollection(role, name) && !canReadCollection(previous, name),
      );
    // 先重置游标再记角色：中途崩溃时最多多拉一遍，不会漏。
    if (widened) {
      this.cursor = 0;
      await this.db.putMany([], 0);
    }
    await this.db.setMeta(ROLE_KEY, role);
    this.lastRole = role;
    return widened;
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = this.scheduler.setTimeout(() => {
      this.retryTimer = null;
      void this.syncNow();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
  }

  /** App 在前台时持续长轮询，其他家人一记录就能看到。 */
  private startLiveLoop(): void {
    const controller = new AbortController();
    this.live = controller;
    void (async () => {
      while (!this.stopped && !controller.signal.aborted) {
        try {
          const { changed } = await this.transport.wait(this.cursor, controller.signal);
          if (changed) {
            const before = this.cursor;
            await this.syncNow();
            // 服务端说有新内容但游标没动（同步失败）：等一等，否则这里会变成死循环。
            if (this.cursor === before) await this.pause(LIVE_BACKOFF_MS);
          }
        } catch {
          if (controller.signal.aborted) return;
          await this.pause(LIVE_BACKOFF_MS);
        }
      }
    })();
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.scheduler.setTimeout(resolve, ms);
    });
  }
}
