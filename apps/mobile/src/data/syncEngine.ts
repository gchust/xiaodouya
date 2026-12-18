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
  sync(request: SyncRequest, signal: AbortSignal): Promise<SyncResponse>;
  wait(cursor: number, signal: AbortSignal): Promise<{ changed: boolean }>;
}

/** `offline`：最近一次没连上，原因看 `SyncState.problem`。 */
export type SyncStatus = 'idle' | 'syncing' | 'offline';

/**
 * 为什么没同步上。界面要分开说：没网的话等联网就好；服务器出错要等一等；
 * 要更新 App 的话再等也传不上去。
 * - `noNetwork`：手机说没有网络。
 * - `network`：有网但没连上（超时、连接断了、请求卡住被放弃）。
 * - `server`：服务器出错或限流（5xx、429）。
 * - `upgrade`：服务器要求更新 App（426）。
 * - `client`：服务器不收这一批（其他 4xx），重试大概也不会好。
 */
export type SyncProblem = 'noNetwork' | 'network' | 'server' | 'upgrade' | 'client';

export interface SyncState {
  status: SyncStatus;
  problem: SyncProblem | null;
  /** 最后一次同步成功的时间，重启后从数据库读。从没成功过是 null。 */
  lastSuccessAt: number | null;
}

/** 手动同步的结果：`offline` 是手机说没网，又没试成。 */
export type SyncOutcome = 'ok' | 'failed' | 'offline';

/** 看 `status` 字段归类，Api 的 `ApiFailure` 和测试里的错误都有它。没有就是网络层的错。 */
export function syncProblemOf(error: unknown): SyncProblem {
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status: unknown }).status)
      : 0;
  if (status === 426) return 'upgrade';
  if (status >= 500 || status === 429 || status === 408) return 'server';
  if (status >= 400) return 'client';
  return 'network';
}

/** 手动同步时放弃了卡住的请求，马上会重发：不算失败，不报状态。 */
class SyncReplaced extends Error {
  readonly status = 0;
  constructor() {
    super('sync request replaced');
  }
}

/** 请求超过时限被放弃。 */
export class SyncTimeout extends Error {
  readonly status = 0;
  constructor() {
    super('sync request timed out');
  }
}

export interface SyncEvents {
  /**
   * 这一轮同步拿到了其他家人的新记录（不含自己刚上传的）。分几页拉取也只调用一次。
   * 第一次拉取和权限升级后重新拉取的历史不算。
   */
  onRemote?(records: ServerRecord[]): void;
  /** 状态变了才调用。 */
  onStatus?(state: SyncState): void;
  /** 有记录被服务端拒绝（比如权限变了），不会再重试。 */
  onRejected?(count: number): void;
  /**
   * 家庭的记录空间满了，有记录先留在手机上，之后自动再试。`count` 是这时一共有几条在等。
   * 一直满着的时候只说一次，等着的都传上去（或删掉）之后又满了才再说。
   */
  onWaitingForSpace?(count: number): void;
  /** 一轮同步成功完成。 */
  onSynced?(): void;
  /** 每一轮结束（成功、失败或因为没网跳过）。后台补传靠它决定要不要排任务。 */
  onRoundEnd?(outcome: SyncOutcome): void;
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
/**
 * 一次同步请求最长等多久。原来没有时限：Android 上 OkHttp 默认不超时，半开的连接（换网络、
 * 熄屏后连接被掐掉但手机不知道）上的请求可以一直不回来，而同一时刻只跑一轮，之后的同步全排在它后面，
 * 界面一直写“正在同步”。按请求大小加时：4 MB 的一批在慢网上也要传一阵。
 */
const SYNC_TIMEOUT_MS = 45_000;
const SYNC_TIMEOUT_PER_MB_MS = 30_000;
/** 长轮询服务端最多挂 25 秒（apps/server 的 DEFAULT_LONG_POLL），多等一会儿再算卡住。 */
const WAIT_TIMEOUT_MS = 40_000;
/** 手动同步时，已经跑了这么久的请求当成卡住，放弃了重发；没这么久就等它。 */
const STALE_REQUEST_MS = 10_000;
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

function estimateBytes(records: { data: unknown }[]): number {
  let bytes = 0;
  for (const record of records) bytes += (JSON.stringify(record.data)?.length ?? 0) * 3 + 200;
  return bytes;
}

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
  /** 下一轮不看手机说的有没有网：手动同步时网络状态可能是旧的。 */
  private force = false;
  /** 正在等的同步请求。放弃时调用 `abort`，`startedAt` 用来判断是不是卡住了。 */
  private inflight: { abort(replaced?: boolean): void; startedAt: number } | null = null;
  private outcome: SyncOutcome = 'ok';
  private state: SyncState = { status: 'idle', problem: null, lastSuccessAt: null };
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
    const session = this.session;
    this.cursor = await this.db.getCursor();
    this.lastRole = (await this.db.getMeta(ROLE_KEY)) as Role | null;
    await this.loadLastSuccess();
    if (session !== this.session || this.stopped) return;
    // 手机说没网时下面这一轮会跳过、不报状态，界面要知道为什么没在同步。
    if (!this.online) this.setState({ status: 'offline', problem: 'noNetwork' });
    this.startLiveLoop();
    await this.syncNow();
  }

  /**
   * 正在跑的一轮也一起放弃。界面卸载后进程常常还在（上传的前台服务 `stopWithTask=false`，
   * 系统也不一定马上收走），引擎是全进程一份：不放弃的话，重新打开 App 的 `start()` 会接在
   * 卡住的那一轮后面，怎么开关都同步不上。
   */
  stop(): void {
    this.stopped = true;
    this.session += 1;
    this.hasSynced = false;
    this.heldAt = 0;
    this.toldWaiting = false;
    this.again = false;
    this.force = false;
    this.inflight?.abort(true);
    this.inflight = null;
    this.running = null;
    this.live?.abort();
    this.live = null;
    if (this.retryTimer) this.scheduler.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    // 退出登录后换了账号，不能还写着上一个账号的“上次同步”。start() 会从数据库重新读。
    this.setState({ status: 'idle', problem: null, lastSuccessAt: null });
  }

  getState(): SyncState {
    return this.state;
  }

  /** 只在有没有网变了的时候改状态。原来每个网络事件都报一次 idle，把“没连上”盖掉了。 */
  setOnline(online: boolean): void {
    const cameBack = online && !this.online;
    this.online = online;
    if (!online) {
      this.setState({ status: 'offline', problem: 'noNetwork' });
      return;
    }
    if (!cameBack) return;
    if (this.state.problem === 'noNetwork') this.setState({ status: 'idle', problem: null });
    void this.syncNow();
  }

  /** 触发一轮同步，并等待它（以及期间排队的同步）结束。 */
  syncNow(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return this.run();
  }

  /**
   * 用户要同步（点状态行、下拉刷新）或者回到前台：卡了一阵的请求放弃重发，长轮询重连，
   * 不等退避，也不管手机说的有没有网。返回这一次的结果，界面要告诉用户成没成功。
   * 引擎没在跑（后台任务）时只同步一轮，和 `syncOnce` 一样。
   */
  async retryNow(): Promise<SyncOutcome> {
    if (this.retryTimer) this.scheduler.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryMs = MIN_RETRY_MS;
    const inflight = this.inflight;
    const stale = inflight !== null && Date.now() - inflight.startedAt >= STALE_REQUEST_MS;
    if (stale) inflight.abort(true);
    if (!this.stopped) this.startLiveLoop();
    // 正在传的请求还新：这一轮已经带上了所有没传的，它的结果就是答案。再排一轮的话，没连上时
    // 要多等一个时限才说结果（模拟器上点了一分多钟没反应）。放弃了卡住的请求才要重来一轮。
    if (inflight !== null && !stale && this.running) {
      await this.running;
      return this.outcome;
    }
    this.force = true;
    if (this.stopped) {
      // 后台任务：上一次后台同步可能还挂着，排一轮在它后面（上面已经放弃了卡住的请求）。
      if (this.running) {
        this.again = true;
        await this.running;
      } else {
        await this.syncOnce();
      }
    } else {
      await this.run();
    }
    return this.outcome;
  }

  /** 正在跑就排一轮在后面，没在跑就开始。 */
  private run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const running: Promise<void> = this.loop(this.session).finally(() => {
      // stop() 之后又 start() 的话，这里已经是新的一轮，不能清掉它。
      if (this.running === running) this.running = null;
    });
    this.running = running;
    return running;
  }

  /**
   * 只同步一轮，不开长轮询，也不安排重试。给没有界面在跑的后台任务（桌面小工具）用：
   * 失败了记录还在发件箱里，下一次同步会接着传。
   */
  syncOnce(): Promise<void> {
    if (!this.stopped) return this.syncNow();
    if (this.running) return this.running;
    const session = this.session;
    const running: Promise<void> = (async () => {
      this.online = true;
      this.cursor = await this.db.getCursor();
      this.lastRole = (await this.db.getMeta(ROLE_KEY)) as Role | null;
      await this.loadLastSuccess();
      await this.loop(session);
    })().finally(() => {
      if (this.running === running) this.running = null;
    });
    this.running = running;
    return running;
  }

  private async loop(session: number): Promise<void> {
    do {
      this.again = false;
      await this.runOnce();
    } while (this.again && session === this.session && (!this.stopped || this.force));
  }

  private async loadLastSuccess(): Promise<void> {
    const saved = Number((await this.db.getMeta(LAST_SYNC_KEY)) ?? 0);
    if (saved > 0 && saved !== this.state.lastSuccessAt) this.setState({ lastSuccessAt: saved });
  }

  private setState(patch: Partial<SyncState>): void {
    const next = { ...this.state, ...patch };
    if (
      next.status === this.state.status &&
      next.problem === this.state.problem &&
      next.lastSuccessAt === this.state.lastSuccessAt
    ) {
      return;
    }
    this.state = next;
    this.events.onStatus?.(next);
  }

  /** 发一次同步请求，到时限就放弃。不靠 transport 理会 abort：卡住的连接上 abort 也可能没反应。 */
  private request(body: SyncRequest, bytes: number): Promise<SyncResponse> {
    const controller = new AbortController();
    const limit = SYNC_TIMEOUT_MS + Math.floor(bytes / (1024 * 1024)) * SYNC_TIMEOUT_PER_MB_MS;
    return new Promise<SyncResponse>((resolve, reject) => {
      const entry = {
        startedAt: Date.now(),
        abort: (replaced = false) => {
          finish();
          controller.abort();
          reject(replaced ? new SyncReplaced() : new SyncTimeout());
        },
      };
      const timer = this.scheduler.setTimeout(() => entry.abort(), limit);
      const finish = () => {
        this.scheduler.clearTimeout(timer);
        if (this.inflight === entry) this.inflight = null;
      };
      this.inflight = entry;
      this.transport.sync(body, controller.signal).then(
        (response) => {
          finish();
          resolve(response);
        },
        (error: unknown) => {
          finish();
          reject(error);
        },
      );
    });
  }

  private async runOnce(): Promise<void> {
    const forced = this.force;
    this.force = false;
    if (!this.online && !forced) {
      this.outcome = 'offline';
      this.events.onRoundEnd?.('offline');
      return;
    }
    const session = this.session;
    this.setState({ status: 'syncing' });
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
        const response = await this.request(
          {
            cursor: this.cursor,
            changes: sent.map((r) => ({
              id: r.id,
              collection: r.collection,
              data: r.data,
              deleted: r.deleted,
              updatedAt: r.updatedAt,
            })),
          },
          estimateBytes(sent),
        );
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
        // 写本地期间退出了：后面的游标、角色、提示和下一页都是上一个会话的事。
        if (session !== this.session) return;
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
        if (session !== this.session) return;
        if (resync) pullingHistory = true;
        const moreToSend = this.store.dirtyRecords(1).length > 0;
        if (!response.hasMore && !moreToSend && !resync) break;
      }
      announce();
      // 等着的都传上去或删掉了：以后再满算新的一次，要再说。
      if (this.store.getSnapshot().waitingCount === 0) this.toldWaiting = false;
      this.hasSynced = true;
      this.retryMs = MIN_RETRY_MS;
      if (this.retryTimer) this.scheduler.clearTimeout(this.retryTimer);
      this.retryTimer = null;
      const at = Date.now();
      await this.db.setMeta(LAST_SYNC_KEY, String(at));
      if (session !== this.session) return;
      // 手机说没网、请求却成功了：网络状态是旧的，以请求为准。
      this.online = true;
      this.outcome = 'ok';
      this.setState({ status: 'idle', problem: null, lastSuccessAt: at });
      this.events.onSynced?.();
      this.events.onRoundEnd?.('ok');
    } catch (error) {
      // 退出登录（或界面卸载）后才失败的，是上一个会话的事。
      if (session !== this.session) return;
      // 前面几页已经写进本地，游标也过去了，这时不说就再也不会说了。
      announce();
      // 手动同步放弃了卡住的请求，下一轮马上就来，结果由它说：这里报失败的话状态会闪一下“没连上”，还白排一次后台补传。
      if (error instanceof SyncReplaced) return;
      this.outcome = 'failed';
      this.setState({
        status: 'offline',
        problem: this.online ? syncProblemOf(error) : 'noNetwork',
      });
      this.scheduleRetry();
      this.events.onRoundEnd?.('failed');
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

  /**
   * App 在前台时持续长轮询，其他家人一记录就能看到。重新调用会断开旧的、重新连：
   * 回到前台和手动同步时，原来那条可能挂在已经断掉的连接上。
   */
  private startLiveLoop(): void {
    this.live?.abort();
    const controller = new AbortController();
    this.live = controller;
    void (async () => {
      while (!this.stopped && !controller.signal.aborted) {
        try {
          const { changed } = await this.waitOnce(controller.signal);
          if (controller.signal.aborted) return;
          // 长轮询通了，网就是通的：手机说没网是旧消息，不然下面的同步会因为“没网”跳过，状态一直不变。
          this.online = true;
          // 长轮询通了而状态还是连不上：同步一轮，让状态跟上。
          if (changed || this.state.status === 'offline') {
            const before = this.cursor;
            await this.syncNow();
            // 服务端说有新内容但游标没动（同步失败）：等一等，否则这里会变成死循环。
            if (this.cursor === before) await this.pause(LIVE_BACKOFF_MS);
          }
        } catch {
          if (controller.signal.aborted) return;
          // 以为一切正常时长轮询断了：同步一轮试试，连不上的话状态会如实变成连不上，
          // 而不是一直显示正常、家人的记录却再也不来。已经是连不上就不用再试，退避重试在管。
          if (this.state.status === 'idle') void this.syncNow();
          await this.pause(LIVE_BACKOFF_MS);
        }
      }
    })();
  }

  /** 一次长轮询，到时限就放弃。 */
  private waitOnce(live: AbortSignal): Promise<{ changed: boolean }> {
    const controller = new AbortController();
    const forward = () => controller.abort();
    live.addEventListener('abort', forward);
    return new Promise<{ changed: boolean }>((resolve, reject) => {
      const timer = this.scheduler.setTimeout(() => {
        controller.abort();
        reject(new SyncTimeout());
      }, WAIT_TIMEOUT_MS);
      const done = () => {
        this.scheduler.clearTimeout(timer);
        live.removeEventListener('abort', forward);
      };
      const onAbort = () => {
        done();
        reject(new SyncTimeout());
      };
      if (live.aborted) {
        onAbort();
        return;
      }
      live.addEventListener('abort', onAbort, { once: true });
      this.transport.wait(this.cursor, controller.signal).then(
        (result) => {
          done();
          live.removeEventListener('abort', onAbort);
          resolve(result);
        },
        (error: unknown) => {
          done();
          live.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.scheduler.setTimeout(resolve, ms);
    });
  }
}
