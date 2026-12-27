# 架构

## 为什么是这个技术栈

| 选择                            | 原因                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Expo + React Native             | 一套代码支持 Android 和 iOS；改 JS 不用重新编译；需要时能用 Expo Modules 写原生代码          |
| 自己的服务端（Hono + Postgres） | 本地和 CI 能完整跑起来，Agent 可以闭环测试。同一份代码能跑在 Supabase Edge Function 上，也能用 `docker compose` 自建，不绑定平台 |
| S3 直传                         | 文件不经过服务器，服务器配置要求低；兼容 R2、S3 和其他存储                                   |
| 长轮询而不是 WebSocket          | 反向代理和 Edge Function 都不用特殊配置，代码量小。一家人的规模足够实时                      |

## 两种部署方式

生产推荐 Supabase 免费版（新加坡）：API 跑在 Edge Function，数据在 Supabase Postgres，文件在 Cloudflare R2。Docker 自建是备选。步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

```
apps/server/src/app.ts   createApp：全部业务逻辑，两边共用
    ├── index.ts         Node 入口，启动时执行迁移，Docker 用
    └── edge.ts          Edge 入口，由 scripts/build-edge.mjs 打包，supabase/functions/api/index.ts 调用
```

|            | Docker                 | Edge Function                                     |
| ---------- | ---------------------- | ------------------------------------------------- |
| 迁移       | 服务启动时             | 部署时手动执行 `cli migrate`，冷启动不跑          |
| 数据库连接 | 直连，连接池 10，预处理语句 | 事务模式连接池，连接池 1，不用预处理语句，TLS |
| 路径       | `/v1/...`              | `/functions/v1/api/v1/...`，函数里是 `/api/v1/...` |
| 响应后的工作 | 进程一直在           | 交给 `EdgeRuntime.waitUntil`                      |

因为 Edge Function 的 isolate 随时被回收、可能同时有多个，**进程内存不能放任何需要共享的状态**：

- `/v1/sync/wait` 每 2 秒查一次 `families.seq`，两次检查之间不占数据库连接。新记录最多晚 2 秒通知。
- 登录、邀请码、注册和上传链接的限流计数放在 `rate_limits` 表。同一个邮箱还有一条不看来源的总量限制，注册也有全站上限，因为来源不一定可信（`CLIENT_IP_HEADER`，见 DEPLOYMENT）。
- 同步的限流不写 `rate_limits`：它每次本来就要更新 `memberships.last_seen_at`，计数放进同一条语句，不多一次写入。`/v1/sync/wait` 不限流，它自己每 25 秒才结束一次。
- 事务里只用 `tx`，不能用 `sql`：连接池只有 1 个连接时，事务内再用 `sql` 会死锁。

Supabase 的 Data API 会把 `public` 里的表开放给 `anon` 角色。这个项目不用它，部署时要关掉。所有表还开了 RLS，不写策略，并收回了 `anon`、`authenticated` 的权限。服务端用表的所有者连接，不受影响。新增的表也要开 RLS，`portable.test.ts` 会检查。

## 数据流

**记录：**写入内存 → 落盘 SQLite → 界面立即更新 → 后台同步。任何一步都不等网络。

```
RecordStore（内存 + SQLite）
    │ dirtyRecords
    ▼
SyncEngine ──POST /v1/sync {cursor, changes}──> 服务端
    ▲                                              │ 按家庭加锁，分配递增 seq
    └──────────── {records, cursor, rejected} ─────┘
```

- **主键：**客户端生成 UUID，所以离线重试是幂等的。
- **游标：**服务端给每个家庭维护单调递增的 `seq`。写入时对家庭行加锁，保证 seq 的顺序和提交顺序一致。如果按时间戳拉取，或并发分配序号，都可能漏掉正在提交的记录。
- **冲突：**按客户端 `updatedAt` 后写胜出。客户端的新版本号至少比它基于的版本大 1，手机时钟走慢也不会丢修改。被判定为旧版本时，服务端把当前版本显式补发回去，让客户端收敛。
- **删除：**软删除，作为一次普通修改同步。
- **卡住和没传上去（F-199）：**同一时刻只跑一轮同步，所以每个请求都有时限：`/v1/sync` 45 秒（每 MB 加 30 秒），长轮询 40 秒（服务端挂 25 秒），到点放弃、按退避重来，迟到的响应不用。原生层（`modules/background-sync` 的 `HttpTimeouts`）给 RN 的 OkHttp 加了连接 15 秒、读 40 秒、写 30 秒的超时和 20 秒的 HTTP/2 ping，死掉的连接不再被新请求复用。`stop()` 放弃正在跑的一轮：引擎全进程一份，界面关掉后进程常常还在。回到前台、点同步状态、下拉刷新、后台补传都走 `retryNow()`：跑了 10 秒以上的请求放弃重发，长轮询重连，不等退避，也不管手机说的有没有网；正在传的请求不到 10 秒就等这一轮的结果，不在后面再排一轮（这一轮已经带上了所有没传的，再排一轮的话没连上时要多等一个时限才有结果）。失败分成没网、连不上、服务器出错、要更新、服务器不收（`SyncState.problem`），“今天”页的同步状态按它说（`syncLine`，见 SPEC）。
- **后台补传（F-199）：**一轮同步失败、App 退到后台、小工具记完 15 秒没传完时，还有能传的记录（不算在等记录空间的）就排一个 WorkManager 一次性任务（`modules/background-sync` 的 `PendingSync`，有网时跑，30 秒后起，失败了从 1 分钟起指数退避，最多 12 次）。任务起一个 Headless JS 任务（`XiaodouyaPendingSync`，`lib/pendingSyncTask.ts`）同步一轮，再告诉原生还有没有没传的（App 在前台时直接结束：引擎自己会重试，插一次手动同步只会放弃正在传的请求；之后失败或退到后台会再排）；出错也正常结束（不报结果，原生按还有没传的重试），因为 RN 对任务里抛出的普通错误不通知结束，要等 90 秒超时。JS 定时器在后台不走，原来失败后的重试要等下次打开 App。小工具的定时刷新也改成有没传的就同步，不等 10 分钟。
- **未知数据：**校验不过的记录保留在本地但不显示，这样旧版 App 不会把新版数据弄丢。
- **快照增量更新（issue #111）：**`RecordStore` 只校验、排进上次之后变了的记录，没变的列表沿用原来的数组，没变的记录沿用原来的条目对象。页面用 `useRecordsOf('moments')` 这样只订阅自己用到的那一项，记一条喂奶时回忆页不重画；`useRecords()` 还是整份快照，任何变化都重画。结果和全量重建完全一样（包括同一时间的先后），`recordStore.test.ts` 用随机操作拿全量重建做对照。记录表只能经 `put`、`drop`、`reset` 改，快照里的数组不能原地改。同步状态在 `useSyncStatus()`，不在 `useApp()` 里：它每记一条变两次。

**文件：**

```
选文件 → 复制到 App 私有目录 → 生成缩略图 → 写入上传队列（SQLite）→ 写入记录（只含引用）
                                              │
              POST /v1/media/upload-url ──────┤ 服务端创建 pending 记录，返回预签名 PUT 链接
              PUT  直传到 S3              ────┤ 带进度
              POST /v1/media/:id/complete ────┘ 服务端 HEAD 校验大小后标记 ready
```

记录和文件上传是分开的：记录先同步，家人马上能看到文字，图片传到后再显示。队列持久化，App 被杀后下次启动接着传。永久错误（比如类型被拒、空间已满）显示失败并可重试，不会卡住后面的文件。

**一张照片三个变体（`mediaJobs`、`photoPreview.ts`）：**

| 变体 | 内容 | 用在哪 |
|---|---|---|
| `thumb` | JPEG，宽 720；证件照长边不超过 256（小的不放大） | 时间线、照片墙、查看器加载时的占位、分享页；证件夹的卡片和详情页的文件格子 |
| `preview` | JPEG，长边不超过 2048（小的不放大），质量 0.8 | 查看器默认显示、分享页的大图 |
| `original` | 用户的文件，永远不压缩，EXIF 原样留着 | “查看原图”、下载到手机 |

- **只有回忆里的照片和换尿布的照片（F-200）有预览。** 证件要看清小字，也不值得多存一份副本；头像用不到；GIF 变成 JPEG 就不动了。视频没有预览，流式播放原文件。
- **证件照的缩略图很小（F-131，`thumbnailSize`）：** 资料页的卡片不在证件夹的指纹锁后面，缩略图要认得出是哪张证件、看不清证件号。长边 256 时，贴满画面的身份证上的号码约 8 px 高，A4 和护照页上的小字只有两三个像素。权限、链接有效期（600 秒）、不走 CDN 都和证件原件一样，按 `media.scope` 判断，服务端不区分变体。卡片只用缩略图（`useMediaSource` 的 `thumbOnly`）：拿不到时显示类型标记，不退回原图；离线时用 expo-image 磁盘缓存里看过的那份，退出登录时随 `clearLocalMedia` 清掉；打开指纹锁时卡片不显示图片。这之前传的证件缩略图是宽 720，部署者可以用 `cli shrink-document-thumbs`（F-134）在服务端缩到长边 256，写回同一个对象：证件缩略图不兼容旧版 App（仓库所有者 2026-11-05 的决定），所以不新增变体名。已经看过的手机上，缓存里还是旧的那张。
- **队列按缩略图 → 预览 → 原图传**（`variantRank`），家人很快能看到清晰的照片。预览和缩略图一样是队列里现场解码生成的，不在选图时做。生成失败、被服务端拒绝（比如旧服务端不认识这个变体）就丢掉这个任务，原图照传，用户看不到失败。配额满除外：显示失败，腾出空间后能重试。
- **记录里没有 `hasPreview`：** 有没有预览以 `media` 表为准。预览可能做不出来，旧版 App 保存时还会丢掉不认识的字段，这个字段说明不了什么。查看器把三个变体放在一批里问 `/media/urls`，空的就是没有。
- **查看器（`usePhotoSources`、`photoPlan`）：** 本机有原图（上传队列的副本，或看过之后留在 expo-image 磁盘缓存里、大小对得上的那份）就直接用。否则有预览看预览，没有预览看原图（旧照片）。缩略图垫在最下面，只有缩略图时也不算打不开。“查看原图”点了才下载，盖在预览上，好了才看得出变化；原图的 URL 是空的就说明还没传完，隔一阵再问一次。只有当前页和前后各一页会取来源。
- **解码：** expo-image 默认按屏幕大小解码，这样放大时预览和原图一样糊，点“查看原图”也没有变化。所以预览和 2400 万像素以内的原图不缩小解码（`allowDownscaling={false}`）。更大的原图不行：Android 画不了超过 100 MB 的位图，直接闪退。
- **下载永远是原图。** 旧版 App 只请求自己认识的变体，`/media/urls` 按请求回答，所以它收不到 `preview`；`/family/export` 的结果它只是写进文件，不校验。
- **旧照片不补做预览。** 一直走回退。

**大文件分片上传（超过 16 MB，每片 8 MB，常量在 `packages/shared/src/domain/multipart.ts`）：**

```
POST /v1/media/multipart                     开始。配额预留和大小限制同单个 PUT，同一把锁。同一个文件再调一次返回同一个 uploadId
POST /v1/media/:id/multipart/parts           已传了哪些片。服务端当场 ListParts，以存储为准，数据库不记账
POST /v1/media/:id/multipart/part-urls       一批（最多 8 片）的预签名链接，分片大小签进去。每次续一下预留
PUT  直传到 S3                               手机把这一片写成临时文件，再流式上传，onProgress 能到片内字节
POST /v1/media/:id/multipart/complete        服务端 ListParts 取 ETag，核对每片大小，CompleteMultipartUpload，再走同样的 HEAD 和配额复查
POST /v1/media/:id/cancel                    取消：删 pending 记录，存储的清理（含中止分片）进待删除队列
```

- **一个文件同时传 3 片（`MULTIPART_PARALLEL`）**，整个队列还是一次一个文件。一片失败时同时在传的继续传完，不开始新的，下一轮只补缺的。每路有自己的临时文件（`<本地副本>-part-<路>`）。
- **手机不碰 ETag，也不记哪些片传了。** `job.uploadId`、`partSize` 持久化在上传队列里，断网、失败重试、App 被杀后都走同一条路：先问服务端缺哪些片，只传缺的。`confirmedBytes` 只用来显示进度，重启后还没联网也不从 0 开始。
- **片的大小记在 `media.upload_part_size`：** 常量以后可能变，没传完的文件还要按当初的算。R2 要求除最后一片外每片一样大。
- **`upload_gone`（404）：** uploadId 在存储里没了（被清理、过期）。服务端清掉它，手机从头开始，不算失败。ListParts 报 NoSuchUpload 时先 HEAD 一次：可能上次已经合并成功，只是没收到响应，这种情况返回 `complete: true`。
- **退回单个 PUT：** 接口 404（旧服务端）、501 `multipart_unsupported`（存储拒绝 CreateMultipartUpload，或 `S3_MULTIPART_ENABLED=false`）、预签名分片返回 501/405，都在同一次任务里改用单个 PUT，并记在 `job.singlePut` 上不再试。`upload-url` 看到还有 `upload_id` 的行会清掉并中止。5xx 是暂时的，不退回：退回就丢了已传的片。
- **文件被改动：** 每片之前比较大小和修改时间，变了就是永久失败，提示取消后重选，不会拼出一个坏文件。
- **Deno：** `platform: browser` 打包时 AWS SDK 的 XML 解析是 DOMParser，Deno 没有。`scripts/build-edge.mjs` 换成 SDK 里纯 JS 的版本。
- **没有清理的情况：** 中止失败时转进 `pending_object_deletions`（带 `upload_id`）重试。放弃的上传（24 小时）由 `cli maintenance` 中止，只管平台存储，自带存储的分片要靠用户 Bucket 自己的生命周期规则（`cli maintenance` 不碰用户的 Bucket）。账号删除和取消都是主人要求，队列带着存储快照，自带存储也会中止。

**取消上传（`data/uploadCancel.ts`、`UploadQueue.cancel`）：** 这是用户明确的删除，只有这里会丢任务，失败、断网、App 被杀都不会。

1. 先从记录里去掉文件引用（`withoutMedia`，通过正常的 `write` 同步给家人）。回忆的文字、其他文件、未知字段都保留。只剩空壳的回忆不删，确认时会说明。
2. 再取消任务：内存里马上拿掉，`AbortController` 中断正在传的（Android 上 `File.upload` 的 `signal` 真的会 `call.cancel()`，见 expo-file-system 的 `FileSystemUploadTask.kt`），删本地副本，写一个墓碑（`${id}/cancel`）。
3. 墓碑排在队列最前，有网时调 `/cancel`，离线也能取消。通知不到有次数上限，放弃的上传 24 小时后服务端也会清。

顺序不能反：写完记录后被杀，最多是一个没人引用的文件传了上去（服务端 30 天后清）；反过来会留下一个永远打不开的占位。服务端只处理 `pending`，已经 `ready` 的变体等记录去掉引用后走 `unreferenced_at`。

**后台上传（Android，`modules/upload-service`、`data/uploadServiceController.ts`）：** 上传还是 JS 队列在做，没有另写原生上传。本地 Expo 模块只提供一个 `dataSync` 前台服务，让进程活着：

- **清单放在模块里**（`FOREGROUND_SERVICE_DATA_SYNC`、`WAKE_LOCK`、`stopWithTask=false`），`app.config.ts` 不用改，iOS 不带这些。`expo-module.config.json` 只写了 `android`，iOS 上 `requireOptionalNativeModule` 返回 null，什么都不做。
- **何时启停是纯函数**（`shouldRunUploadService`）：有能传的任务才跑。传完、全部等 Wi-Fi、队列停了（退出登录、登录失效、到系统上限）马上停，通知跟着消失。断网撑 10 分钟再停，因为 Android 12 起后台不能启动前台服务，停了之后网络回来也起不来；一直没有进展 30 分钟也停，不能常驻。所以 **全部等 Wi-Fi 时 Wi-Fi 在后台回来不会自动接着传，要等下次打开。**
- **定时器：** RN 的定时器在 App 暂停后不走（`JavaTimerManager`），只有 Headless JS 任务在跑时例外。fetch 是 whatwg-fetch，完成后要 `setTimeout(0)` 才 resolve，所以没有这个任务的话后台第一个请求就永远等不到结果。服务运行时模块挂一个不结束的 Headless 任务（`XiaodouyaUploadKeepAlive`）。
- **CPU 和网络：** 前台服务不让 CPU 保持唤醒，要部分唤醒锁（6 小时超时兜底）和 Wi-Fi 锁。
- **队列是单例**（`lib/uploadRuntime.ts`）：从最近任务划掉后进程还在，React 界面卸载；再打开时界面重新挂载，要接上同一个队列，否则两个队列同时传。`load` 重复调用不重读。网络和前后台的监听也在这里，不跟着界面走。
- **Android 15 的 6 小时上限（targetSdk 36 适用）：** `dataSync` 24 小时内最多 6 小时，用户回到前台后重新计时。到了系统调 `onTimeout`，几秒内必须 `stopSelf`，否则抛 `RemoteServiceException`。这时队列也停下，任务留着，留一条“上传暂停了”的通知，回到前台接着传。之后再启动会抛 `ForegroundServiceStartNotAllowedException`，模块接住返回 false。
- **没进前台就停服务会崩：** 系统报 `did not then call startForeground`。小文件可能在 `onStartCommand` 之前就传完了，所以先进前台再停（`stopRequested`）。
- **通知：** 标题和速度由 JS 给，跟随 App 语言；每秒最多刷新一次。点通知打开详情页。`全部取消` 打开详情页的确认弹层，不直接删，取消都要确认。**没有通知权限时服务照常运行**，只是通知栏看不到（官方文档：出现在任务管理器里）。详情页用现有的提示卡提示打开，不主动弹系统对话框。
- **登录失效：** 队列收到 `unauthenticated` 就停，任务留着，重新登录后接着传。不依赖 React 状态，界面卸载时也生效。

**上传详情页（`app/uploads.tsx`）：** 队列按“文件 id”把原图和缩略图合成一项（`UploadItem`），卡片和详情页只看这一层。文件属于哪条记录不存在任务里，每次从记录反查（入队发生在写记录之前，升级前的任务也没有这个信息）。速度是最近 8 秒的滑动平均（`data/uploadSpeed.ts`），等 Wi-Fi、排队、断网、刚开始、5 秒没有新字节时不显示。

**配额和清理：**

平台存储（`storage_config_id` 为空）上的文件才算配额，用自己存储的家庭不花平台的钱。配额对已有家庭从第一天起就算，超额的家庭什么都不丢，只是传不了新文件。

| 状态 | 判断 | 算不算配额 |
|---|---|---|
| 正在上传 | `pending`，`reserved_at` 在 6 小时内 | 算（防止并行上传超出） |
| 放弃的上传 | `pending`，超过 6 小时 | 不算；24 小时后连对象一起清掉 |
| 在用 | `ready`，`unreferenced_at` 为空 | 算 |
| 待清理 | `ready`，`unreferenced_at` 不为空 | 配额以内不算，超出的部分算 |
| 没人引用 | `ready`，从没被记录引用过 | 算；30 天后清掉 |

- 检查和预留在同一个事务里，持有家庭行锁，所以并行上传不会一起通过检查。`complete` 时再查一次，超了就删掉对象。
- 待清理不算配额，是为了删除后马上能腾出空间；超出配额的部分要算，否则反复“上传再删除”能无限占用存储。所以单家最多占 2 倍配额。
- **同步写入时打标记：** 记录被删除或编辑后不再提到某个文件，且家庭里没有其他未删除的记录提到它，就写 `unreferenced_at`。撤销（记录恢复）时清掉。
- **“提到”按文本算：** 记录 JSON 里出现这个 UUID 就算，不按 `media`、`files`、`avatar` 字段取。将来的版本可能在别的地方引用文件。多算只是晚点清理，少算就是删了用户的照片。
- **清理（`cli maintenance`，每天一次）：** 持有和同步相同的家庭行锁，以记录为准再核对一遍，确实没人用才删对象和 `media` 行。记录本身不动，仍是软删除。宽限期 `MEDIA_TRASH_DAYS`（默认 30 天）。清理后才恢复的记录，图片会显示不出来。
- **只清平台存储**，不碰用户自己的 Bucket。只删 `media` 表里有的对象，不列举 Bucket，所以 `backups/` 不受影响。
- 账号删除的 `pending_object_deletions` 是另一条分支做的，以后可以把这里的 `deleteObject` 合并进去。

**上传链接把大小签进去（`S3_BIND_UPLOAD_SIZE`）：** 否则拿到链接的人可以传任意大小，还能在 `complete` 校验后用同一个链接覆盖成大文件。`complete` 的 HEAD 校验仍然保留。

**下载：**`POST /v1/media/urls` 批量取签名链接，客户端按“文件 id + 变体”作为 expo-image 的缓存键，因为签名链接每次都会变。

## 换尿布的细节和照片（F-200）

尿布记录上多了几个选填字段，规则和文字都在 `packages/shared/src/domain/diaper.ts`，弹层（`apps/mobile/src/sheets/diaperSheets.tsx`）和小工具只调它。只记录，不判断正常不正常。

| 字段 | 值 |
|---|---|
| `weeAmount` | `one` / `two` / `three` / `full`（一泡、两泡、三泡、一大包） |
| `pooColor` | `golden` / `earthy`：底色，二选一 |
| `pooGreen` | `some`（有墨绿，没选占多少）/ `fifth` / `quarter` / `third` / `half` / `all`。墨绿叠加在底色上；`all` 是整泡墨绿，没有底色 |
| `pooTexture` | `runny` / `mushy`（稀、糊状） |
| `pooCurds`、`pooCurdSize` | `few` / `many`；`millet` / `rice`（小米大小、大米大小），选了奶瓣才有大小 |
| `photos` | `MediaRef[]`，界面上最多 3 张（`MAX_DIAPER_PHOTOS`），格式上和回忆一样最多 100 |

- **旧版 App：** 字段都是选填，旧版不认识也原样留着（`looseObject`），改类型时带着它们一起写回去。枚举字段带 `catch`：以后多出来的选项这一版读成“没选”，记录照常显示（代价是这一版保存时会把读不懂的那一项丢掉，和喂奶的奶类型一样）。`photos` **不带** `catch`：读不懂时整条记录留着不显示，带了的话保存时引用就丢了，文件 30 天后被清理。
- **一下记好，再补细节：** 新记录点「尿尿 / 便便 / 都有」时就写下了记录，弹层不关；之后每选一项都在最新的那一版上改同一条（`lib/autosave.ts` 的 `createAutosave`，一下接一下地写）。写本机没写上时不当成存上了：那行绿字和底部换成红字 `刚才选的没有存上，点完成再试一次`，再选一项或点 `完成` 会把现在的内容整个再写一次（没写上的备注和时间一起带上），还是不行就留在弹层里；这时关弹层会先问。修改已有的记录和别的弹层一样走 `useSaveEvent` + `mergeEdit`。写进记录的细节只留这种尿布用得上的（`diaperDetailsFor`）：从“都有”改成“尿尿”，便便的细节和照片从记录里拿掉。
- **照片是一类新的文件 `record`**（`mediaScopes`，服务端迁移加进 `media_scope_check`）：
  - 跟着记录的权限走：`canReadMediaScope('viewer', 'record')` 是 false，只看回忆的家人取不到链接，导出里也没有。
  - 不走存储的公开地址（`isPublicMediaScope`，只有 `memory` 和 `avatar` 走 CDN）：公开地址不过期也不看是谁，角色变了之后旧链接还能用。链接有效期和回忆一样是 1 小时。
  - 只收图片。和回忆的照片一样三个变体（缩略图、预览、原图），原图不压缩。
  - 不进回忆、照片墙和分享页：分享页只取 `memory` 的文件，分享一天时尿布只发类型（`share.ts`）。
  - 清理、配额和别的文件一样：记录删除或去掉照片后打 `unreferenced_at`，30 天后清理；“提到”按文本算，不用为它改服务端。
  - 取消上传：`mediaRefsIn('event', …)` 认得换尿布的 `photos`，`withoutMedia` 把引用从记录里拿掉；上传详情页写 `换尿布 · 12月23日`。
  - 旧服务端不认识 `record`，会拒绝上传：服务端要先于新版 App 部署（自动发版本来就是这个顺序）。自己部署的服务端没升级时，照片在上传队列里显示失败，记录本身不受影响。
- **小工具：** 记好尿尿后把按钮换成四个尿量（`WidgetFeedback.followUp = 'weeAmount'`，停 `WEE_AMOUNT_MS` 10 秒），点一个是 `diaperAmount` 动作，写在刚记的那条上，已经撤销或改成便便的不写。便便和都有提示去 App 里补（`followUp = 'details'`）。“已记好”的提示按放进去的那个对象认，不按记录 id：记好尿尿再选尿量是同一条记录的两次提示，前一次的定时器到点时不能把后一次的清掉（`feedback.ts`）。

## 桌面小工具（Android）

用 `react-native-android-widget`（配置在 `app.config.ts`，代码在 `apps/mobile/src/widgets/`）。自己写的原生代码只有后台定时刷新（`modules/widget-refresh`，见下面“数据新到什么时候”）。

```
点击 → 系统广播 → WorkManager（持久化，App 被杀后还会跑）→ Headless JS（只执行 index.ts）
     → runWidgetAction → RecordStore.write（先写本地，进发件箱）→ 重画 → 尽力同步一轮
```

- **只有一个写入者。** 后台任务和界面在同一个进程的同一个 JS 运行环境里，共用 `getCoreServices()` 的那一份 `RecordStore`。不用原生代码直接写 SQLite：那样要有第二个数据库连接（系统 SQLite 和 expo-sqlite 自带的是两份库，同进程混用有损坏数据库的风险），校验和记录格式要在 Kotlin 里再写一遍，App 开着时内存里的数据也会过期。
- **幂等靠渲染时生成的 id。** 每次渲染给每个按钮一个新 UUID（快捷记录上有五个按钮，各用各的），点击数据里带着它，连点同一个按钮、任务重试都落在同一条记录上。撤销过的也算存在，不会复活。
- **判断逻辑都在 `packages/shared/src/domain/widget.ts`：** 能不能写、写什么、显示什么。未登录、没有家庭、只看回忆、没有宝宝时不写也不显示记录。
- **数据新到什么时候要如实显示。** 没有远程推送（F-47），家人的记录只在这台手机同步时才到：App 在前台时（长轮询，马上到）、点击小工具之后、后台定时刷新时。超过 30 分钟没同步时，小工具上显示最后一次同步的时间（`WIDGET_SYNC_STALE_MS`）。
- **后台定时刷新有两路，走同一段代码。** 小工具自己的 `updatePeriodMillis`（30 分钟，系统允许的最短）靠系统给 App 发广播，不少厂商会拦掉；所以 `modules/widget-refresh` 再用 WorkManager 排一个 15 分钟（WorkManager 允许的最短）的周期任务。这个任务不跑 JS，只给桌面上的**一个**小工具发一次更新，后面和系统定时刷新一样走 `handleWidgetTick`：距离上次同步超过 10 分钟、或者还有没传上去的记录（F-199），就同步一轮，再重画全部小工具。只发一个，是因为每个小工具各起一个后台任务的话，会各自同步、各自重画全部。桌面上没有小工具时不排这个任务：放上、移走小工具和打开 App 时都会重新判断，任务跑的时候发现小工具都没了也会取消自己。没用 expo-background-task：它的任务跑完 2 秒后，没有界面时会销毁 ReactHost（`RNHeadlessAppLoader.invalidateApp`），小工具的后台任务用的是同一个，正在写的点击会被打断（读代码确认，没有实际碰到）。系统和厂商仍然可能推迟这个任务（省电、Doze、小米等的自启动限制），所以只能说“通常 15–30 分钟内”。
- **数据变了就重画，App 不在前台时不等。** 在前台时合并 800 ms 内的变化再画；不在前台时 JS 定时器不走（见 PITFALLS），马上画，靠 `refreshWidgets` 合并：排着还没开始的那一次开始时才读数据，期间再要重画就等它。
- **显示的是位图，不能走字。** 只写绝对时间（`22:10 睡着`、`约 23:40 该喂了`），不写“已睡 1 小时”。
- **深浅两份一起给。** `renderWidget({ light, dark })`，系统按手机的深色模式选，切换时不用等刷新。今日汇总的节奏条拼成 SVG 交给 `SvgWidget`，宽度取 `widgetInfo.width`。
- **App 里的“桌面小工具”页**（家人页设置）用 `requestPinWidget` 请桌面弹出添加窗口，有的桌面把第三方小工具藏得很深（见 PITFALLS）。

## 应用内更新（Android 旁加载）

APK 不走应用商店，新版本由 App 自己下载，交给系统安装。配置和发布后的核对见 [DEPLOYMENT.md](DEPLOYMENT.md#应用内更新旁加载的-apk)。

```
release.yml ── scripts/publish-apk.sh ──> R2 releases/android/xiaodouya-<版本>-<编号>.apk
                                     └──> R2 releases/android/latest.json（最后写）
App ──GET /v1/app/update?platform=android&versionCode=N──> 服务端读清单，比 versionCode，签 15 分钟的链接
App ──下载到 cache/updates──> 核对大小和 sha256 ──> ACTION_VIEW（FileProvider content URI）──> 系统安装界面
```

- **清单最后写。** 发布脚本先传 APK，下载回来核对 sha256，再写 `latest.json`。传到一半时 App 看到的还是上一版。清单不会被换成更低的 versionCode（Android 不允许降级安装），也会先用 `aapt2` 核对 APK 里的版本号：清单写错的话，装完 App 还会一直提示更新。
- **契约在 shared（`appUpdate.ts`）**：清单和接口的 zod 定义、只按 versionCode 比较、`minSupportedVersionCode`（必须更新）、自动检查的间隔、同一版本只提示一次。App 收到的响应也过 zod，链接和哈希格式不对就当没查到。
- **服务端只签发布前缀下的对象**（`isReleaseKey`）：清单和家庭的文件在同一个 Bucket，清单被写坏也不能借它签出别人的照片。清单不存在是“没有更新”，读不了或格式不对是 503，不能说成“已经是最新”。要登录（链接是 Bucket 的流量），不要求加入家庭。只读默认存储（`S3_*`），没配的自建服务器没有更新。
- **不弹窗。** 半夜单手记录时不能被更新对话框挡住：打开和回到前台时（`UpdateWatcher`，登录状态是 `ready` 才查，两次问服务端至少隔 24 小时）有新版本时用 Toast 提一句，同一个版本只提一次，必须更新的每次都提；设置里的「检查更新」一直在。自动检查失败什么都不说，也不算查过。
- **自动下载新版本（F-130，issue #74）。** 家人页设置里的开关，默认关；打开后多一个“仅在 Wi-Fi 下自动下载”，默认开。存在这台手机的 `meta` 表（`update.autoDownload`、`update.wifiOnly`），不同步，退出登录随 `store.clear()` 清掉。打开后检查次数不变（还是至少隔 24 小时，打开开关时查一次），发现新版本不弹 Toast，在后台用同一套下载和校验；下好后今天页记录按钮下面出现提示卡（`UpdateReadyCard`），点「安装」才调起系统安装，没授权时打开带「去设置」的弹层。不用 Toast：它只有一个位置，会顶掉“已记录 · 撤销”，几秒就消失。规则在 shared（`autoDownloadBlocker`）：断网不下；只在 Wi-Fi 下时连的不是 Wi-Fi 不下（判断和上传队列一样，用 NetInfo 的 `type`），下载中离开 Wi-Fi 就取消；同一个版本和文件最多自动开始 3 次（开始前就记，被杀也算），sha256 不对就不再自动下；下不了时退回原来的 Toast 提示。下好的版本（不含链接）记在 `update.downloaded`，App 被杀后重新打开时在本机核对大小和 sha256，对得上就直接出提示卡，不问服务端。关掉开关时停下下载、删掉 `cache/updates` 里所有安装包；正在校验的结果作废（`epoch`），不会进入可以安装。
- **状态机（`lib/appUpdate.ts`）不依赖 React Native**，平台的事从 `appUpdateRuntime.ts` 注入，单例：关掉弹层不停下载，再打开接着看进度。下载用 `File.downloadFileAsync`（非 2xx 会抛错），可取消；失败后重试是从头下，链接剩不到 2 分钟就重新取一个。同一版本下好没装的，下次先核对再用，不重新下。
- **sha256 在原生算**（`modules/app-update`，流式读文件），不把几十 MB 读进 JS。这个模块还提供系统记录的 versionCode（不信构建配置）、“安装未知应用”的授权状态和设置页入口。
- **安装：** `expo-intent-launcher` 发 `ACTION_VIEW`，`application/vnd.android.package-archive`，用 expo-file-system 自己的 FileProvider 给一次性读取授权，文件不出 App 的缓存目录。安装界面开着时这个调用一直不返回，期间再点不再开一个。没有授权时不调起，先引导去设置。系统的“安装”确认不能跳过，签名不一致系统会拒绝。装上的版本和更旧的安装包下次启动时删掉。
- **Google Play 构建要关掉**（`EXPO_PUBLIC_SELF_UPDATE` 不是 `1`）：没有入口，`app.config.ts` 不加 `REQUEST_INSTALL_PACKAGES`，还把它放进 `blockedPermissions`，哪个依赖带进来都会被去掉。原生模块还在包里，但没有权限、也没人调用。
- **E2E：** `scripts/e2e.sh` 用 `e2e/helpers/fake-release.sh` 在单独的前缀（`releases-e2e/android/`）发布一个假版本，流程 23 开始前把存储里的 APK 换成别的字节，流程 23a 开始前换回对得上的。流程 23 测检查、以后再说、下载后校验不通过不给安装；23a 测自动下载的开关、下好后的提示卡、重新打开后提示卡还在、关掉开关。E2E 构建不自动检查，否则每条流程开头都多一个 Toast；本机核对下好的包（`restore`）不问服务端，E2E 也做。

## 权限

权限在服务端判断，规则在 `packages/shared/src/schemas.ts`：

|                          | admin | caregiver | viewer |
| ------------------------ | ----- | --------- | ------ |
| 回忆、照片、信（读）     | ✓     | ✓         | ✓      |
| 记录带的照片（换尿布的便便照片，读） | ✓ | ✓     | ✗      |
| 记录（含小金库、育儿资料和收藏）、证件（读） | ✓     | ✓         | ✗      |
| 家人自己的证件（读）     | 本人和本人选的 | 本人和本人选的 | ✗ |
| 家人自己的证件（写）     | 只有本人 | 只有本人 | ✗ |
| 写入、上传               | ✓     | ✓         | ✗      |
| 看存储用量               | ✓     | ✓         | ✗      |
| 邀请、成员管理、存储设置 | ✓     | ✗         | ✗      |

## 存储密钥

- Secret 用 `APP_SECRET` 通过 AES-256-GCM 加密存在 Postgres。
- 任何接口都不返回 Secret。
- 服务器不允许自定义存储时（`ALLOW_CUSTOM_STORAGE=false`，配了 `S3_*` 又没写这一项时的默认值），App 不显示 S3 表单，服务端也拒绝保存。已经在用自己存储的家庭不受影响：能读写，也能改配置，否则密钥过期就被锁死了。App 从公开的 `GET /v1/config` 知道服务器允许什么。
- 修改配置时可以不重填 Secret，但只有 Access Key 和地址都没变才行。否则管理员可以改掉地址，让服务器把旧 Secret 发到别处。
- 用户填写的地址要过 SSRF 检查（`assertEndpointAllowed`）。

## 多个宝宝（issue #106）

数据规则在第一步定下来，旧记录不用迁移；第二步服务端（F-164）和 App（F-166）支持了多个宝宝。规则在 `packages/shared/src/domain/babies.ts`，有单元测试（`babies.test.ts`）。

**哪些记录属于宝宝：** 照护记录（喂奶、尿布、睡眠……接种）、疫苗本的配置（`vaccine-plan`）、小金库、回忆、信、宝宝的证件，可以带可选的 `babyId`（那个宝宝档案记录的 id）。档案本身、奶粉（全家共用）、育儿资料、收藏、收藏夹、家人自己的证件（有 `owner`）不属于哪个宝宝，不写 `babyId`（`isBabyScoped`）。

**没有 `babyId` 的记录属于家庭的第一个宝宝。** 现有的记录都没有，所以都属于第一个宝宝，不用迁移。`babyId` 指向本机还没有的宝宝（还没同步到）时仍算那个宝宝的，不回落，否则同步前后会换主人。格式不对只丢这一项（`catch`），记录回落到第一个宝宝，不会整条消失（`recordBabyId`）。

**第一个宝宝按建档先后排，不按 `updatedAt`。** 档案加可选的 `createdAt`：家庭的第一个宝宝（建档页）不写，以后加的宝宝才写。没有 `createdAt` 的排最前，然后按 `createdAt` 从小到大，相同时按 id，所有手机排出同一个顺序（`orderBabies`、`firstBabyId`）。删除的、这个版本读不懂的档案也参与排序，只是不显示（`defaultBaby`）：删除可以撤销，它的旧记录不能因此变成另一个宝宝的。

- **为什么不按记录时间：** 记录里没有创建时间（服务端的 `records.created_at` 不下发），`updatedAt` 每改一次都变。旧版 App 就是取 `updatedAt` 最大的档案，家里有两个宝宝时改一下档案，显示的宝宝就换了。
- **为什么第一个宝宝不写 `createdAt`：** 手机时钟可能不准。第一个宝宝写了一个偏晚的时间、之后加的宝宝时间偏早，全部旧记录就换了主人。缺失排最前就不会。第二步加宝宝时 `createdAt` 要取“现在”和“已有最大的 `createdAt` 加 1”中较大的那个，同样是为了不被时钟带偏。
- **现有家庭只有一份档案：** v0.1.0 起建档都用家庭 id 当档案的 id（见 PITFALLS“宝宝档案的记录 id 用家庭 id”），两台手机同时建档也是同一条。

**第一步的 App（F-158）：**

- `RecordStore` 显示的宝宝是按上面的顺序第一个没删除的（以前是 `updatedAt` 最大的那条）。只有一份档案时没有区别。
- 新建属于宝宝的记录时写上当前宝宝的 `babyId`。写在 `store.write` 里，所以小工具记的也有。修改已有记录不补也不改：没有的本来就属于第一个宝宝；有的要留着原来的主人，修改用 `mergeEdit` 放到最新版本上，`babyId` 原样留下。还没有档案时写的记录不带，之后照样属于第一个宝宝。
- 读的时候不按宝宝过滤：只有一个宝宝，所有记录都是它的。（第二步改了，见下面的“App”。）
- 第一步服务端不用改：记录都是 `looseObject`，已经部署的服务端也原样收下，没有部署顺序的要求。不校验 `babyId` 是不是这个家庭的宝宝：同一个家庭的人本来就能改所有记录，指错了只是算到别的宝宝下面。分享页逐字段挑要发的内容（`pickEventForShare` 等），`babyId` 不会发出去。

**旧版 App：**

- 收到带 `babyId` 的记录或带 `createdAt` 的档案：多了不认识的字段，v0.1.0 起都是 `looseObject`，保留并照常显示。
- 旧版 `rebuild()` 取 `updatedAt` 最大的档案。第一步不建第二个宝宝，一个家庭只有一份档案，碰不到这个陷阱。
- v0.1.0 的喂奶修改保存时新建对象，会丢掉 `babyId`（PITFALLS“`looseObject` 只保护读取，不保护保存”）。现在记录回落到第一个宝宝，就是它原来的主人，没有影响。

**服务端（第二步的第一个 PR，F-164）：** 要在任何能加第二个宝宝的 App 之前上线。代码在 `apps/server/src/babies.ts`，规则在 shared。

- **挡住旧版 App。** 旧版 App 有两种坏法：v0.1.0 起取 `updatedAt` 最大的档案，会把显示的宝宝换掉，保存时还会丢掉 `babyId`、把第二个宝宝的记录变成第一个宝宝的；第一步的版本不换宝宝，但不按宝宝过滤，第二个宝宝的记录会混进时间线。所以新版 App 在每个请求的 `x-client-level` 头里写自己支持到哪一级（`MULTI_BABY_CLIENT_LEVEL`，按宝宝过滤的 App 才写），没有或更低的就是旧版。用级别不用 versionCode：按宝宝过滤做完之前自动发版的包 versionCode 也一直在涨。
- **家庭有两份档案、其中有带 `createdAt` 的起（也就是加过宝宝，删除的也算，`needsMultiBabyUpgrade`）**，旧版的 `POST /v1/sync` 返回 426 `upgrade_required`，发来的改动不写入。旧版把同步失败当成离线，记录留在发件箱里，更新后接着传。开头查一次，读完记录再查一次：中间家人刚加了第二个宝宝的话，这一页里就有它的记录。旧版的 `/v1/sync/wait` 等满一轮、回答没有新内容，否则它会马上来同步、失败、歇 5 秒再来。新版不用查库，旧版每次多一条走 `records_babies` 部分索引的小查询。只看两份档案的话，v0.1.0 之前可能有两台手机各建了一份（都没有 `createdAt`）的家庭，这次部署就会让它们全家同步不了，也没有新版可换。
- **提示更新靠 `/v1/app/update`。** 旧版不显示同步的错误（只显示离线），v0.4.0 起会提示“必须更新”：被挡住的旧版来查时，有新版本就标成 `required`（每次打开都提）。v0.4.0 之前的只会一直显示离线。
- **`createdAt` 只在建档时定一次（`settleBabyCreatedAt`）。** 家庭已经有档案时，新档案不带 `createdAt` 就拒绝（`invalid`，和格式不对一样，旧版认识）；改已有的档案时一直用库里的值：后加的宝宝被旧版改丢了补回去，第一个宝宝写上一个时间也不收。删除标记的内容是原样存的，也照这样改。在家庭的行锁里查，两台手机不会一起通过。建档页的档案（id 是家庭 id）什么时候到都收：发件箱不保证先发它，后加的宝宝先传上去时它要是被拒，就再也传不上去了。
- **地区存在每份档案上**，服务端不要求几个宝宝相同（第二个宝宝的地区怎么定是产品决定，在 issue #106 里讨论，App 的 PR 之前定下来）。只有管理员能改：其他家人保存哪个宝宝的档案，就换回那个宝宝原来的地区；其他家人新建的档案用家庭的地区。家庭的地区（推送的单位也用它）是旧版界面上显示的那个宝宝的（按顺序第一个没删除的），以前取 `updated_at_client` 最大的档案。
- **分享按宝宝过滤。** 创建链接时可以带 `babyId`（`shares.baby_id`），没有的（旧版 App 建的、以前的链接）属于旧版界面上显示的宝宝，档案全删了时是第一个宝宝（`shareBabyId`）。名字、头像、第几天、月龄都用这个宝宝的档案，一天、时间线、选中的回忆都只发它的记录（`ofBaby`，规则和 `recordBabyId` 一样）。库里的 `babyId` 都过过 zod，是字符串就是宝宝的 id。选中回忆的链接也过滤：选的时候界面上只有这个宝宝的回忆。
- **`/v1/config` 的 `multiBaby: true`。** 自己部署的旧服务端这些都不做，App 只有看到它才让人加宝宝。

**App（第二步的第二个 PR，F-166）：**

- **过滤在 `RecordStore` 里做，页面不用改。** 家庭有不止一份档案（删除的也算）时，快照里属于宝宝的列表（`events`、`vaccinePlans`、`money`、`moments`、`letters`、`documents`）只有当前宝宝的，规则就是 `recordBabyId`：没写 `babyId` 的属于第一个宝宝，全家共用的（奶粉、育儿资料、收藏、家人自己的证件）都留着。所以今天页、全部记录、搜索、趋势、生长曲线（用当前宝宝的性别）、疫苗本、小金库、证件夹、回忆、成长册、喂奶提醒和小工具都跟着当前宝宝。不按宝宝过滤的列表在 `snapshot.all`，上传页用它（另一个宝宝的文件不能被当成“记录删了”），头像要看 `snapshot.babies` 里每个宝宝的。
- **只有一份档案时什么都不过滤**，列表就是原来的那几个数组（`recordStore.test.ts` 断言 `snapshot.events === snapshot.all.events`），写着别的宝宝的记录也照样显示，和第一步一模一样。
- **过滤是增量的。** 源列表和宝宝都没变就沿用上次过滤的结果（同一个数组），页面不会白白重画；换宝宝只换按宝宝过滤的那几个列表。随机对照测试里也加了换宝宝、带 `babyId` 的记录。
- **当前宝宝存在这台手机上**（`meta` 表的 `baby.current`，`setCurrentBaby`），不同步：每个家人看的可以不一样。小工具的后台任务读的是同一份，所以小工具跟着 App 里选的宝宝（选给哪个宝宝记在下一个 PR）。小工具上的称呼是这台手机设的、不分宝宝，有几个宝宝时不用它，写档案里的名字，免得写着大宝的称呼、记给二宝。选的宝宝删了、还没同步到时回到第一个能显示的宝宝。退出登录时随 `meta` 一起清掉。
- **新记录写给当前宝宝**（`store.write` 用 `snapshot.baby`，第一步就是这样）。
- **加宝宝：** 资料页出生档案标题旁的 `＋ 加宝宝`，或有几个宝宝时切换器里的 `再加一个宝宝`。只在服务端声明 `multiBaby` 时出现（问不到就不出现）。id 是新的随机 UUID，`createdAt` 按 `nextBabyCreatedAt` 算（全部档案，删除的也算）。地区是每个宝宝各自的（issue #106 里定的）：管理员加的默认用当前宝宝的地区、可以改；其他家人加的直接写家庭的地区（第一个能显示的宝宝的），和服务端换回的一样。加好后当前宝宝就是新加的。
- **请求头：** 每个请求都带 `x-client-level: 1`（`MULTI_BABY_CLIENT_LEVEL`），服务端才让有第二个宝宝的家庭同步。
- **分享：** 有几个宝宝时创建链接带上当前宝宝的 `babyId`；只有一个宝宝时不带，请求和以前一样。

**小工具、链接、导出、提醒（第二步的最后一个 PR，F-168）：**

- **小工具可以固定给一个宝宝记**（`WidgetPrefs.babyId`，存在这台手机上），默认跟着 App 里的当前宝宝。固定的宝宝删了时回到当前宝宝（`widgetBabyId`）。小工具读的是 `store.viewFor(那个宝宝)`：档案、照护记录都是那个宝宝的，新记录写上那个宝宝的 `babyId`，不是 App 里正在看的那个；结束睡眠、亲喂改的是已有记录，原样留着主人。头像缓存也看那个宝宝的。
- **已分享的链接**有几个宝宝时多一行 `宝宝：二宝`。没有 `babyId` 的（旧版 App 建的）按服务端的规则算第一个能显示的宝宝。选中回忆的链接，标题用全部宝宝的回忆找名字。
- **数据导出**（`GET /v1/family/export`）多了 `babies`（按建档先后的名字）和每条记录的 `babyId`：按 `recordBabyId` 算好的主人，没写 `babyId` 的也写上第一个宝宝，全家共用的没有这一项。`data` 原样不动。成长册本来就跟着当前宝宝。
- **喂奶提醒按宝宝各算**（`planFeedReminders`）：有几个宝宝时每个宝宝按自己的喂奶各排一条（id `feed-reminder:<宝宝 id>`，文字写名字），混在一起算间隔会被拉短。只有一个宝宝时还是原来那一条（同一个 id、同样的文字）。

**还没做：** 删除宝宝；打开 App 时家人记录的横幅不写是哪个宝宝的；双胞胎一次给两个宝宝记同一件事（按 issue 不做）。

## Google Drive 存储代理（F-171，原型，没部署）

```
服务端 ──S3（SigV4）──┐
手机 ──预签名链接─────┤
                      ▼
          Cloudflare Worker（apps/drive-proxy）
            ├─ families/ ──> Google Drive（drive.file 授权）  索引在 D1
            └─ 其他前缀 ──> 用 R2 的密钥重签，转发给 R2（发布、备份、反馈）
```

- **为什么做成 S3 代理：** 服务端和 App 不改，平台存储的 `S3_ENDPOINT` 指过去就行，现有的签名链接、配额、清理、分享页规则都照旧。服务端集成测试可以整套经过代理跑（`TEST_S3_ENDPOINT`）。
- **分片不能直接对上 Drive 续传：** App 同一个文件同时传 3 片、失败的片按片号重传，Drive 续传只能按顺序追加。所以每片先存成一个 Drive 文件，`complete` 只写清单，下载按 Range 拼流；每分钟的定时任务再用续传把多片合成一个文件，合并期间对象变了就丢掉合并结果。
- **不丢数据：** 不再被引用的 Drive 文件一天后才移进回收站（Drive 30 天后自己清），移之前再查一次没被引用。每个 Drive 文件的 description 是它的 object key，名字是版本和片号，D1 丢了也能对回来（重建命令还没写）。
- **旧文件不用先搬：** `families/` 下 D1 里没有的对象去 R2 读，删除两边都删。

## 已知限制

- **后台上传只有 Android，靠前台服务保活。** App 退到后台、锁屏、从最近任务划掉都继续传（见“后台上传”）。`force-stop`、系统或厂商杀进程后不能继续，下次打开接着传：大文件（分片）从缺的片开始，16 MB 以下的小文件从头重传。iOS 上只在 App 运行时传。
- 每个账号只属于一个家庭（`memberships_one_family`）。多个宝宝见“多个宝宝”，小工具选宝宝、删除宝宝还没做。
- iOS 没有测试过。
- 视频没有压缩。
- 存储地址的内网检查在连接前做，理论上还有 DNS 重绑定的窗口。管理员都是家人，风险可接受。
- 在 Supabase 上，手机断开后长轮询可能继续查到 25 秒时限才结束：在 edge-runtime 镜像里 `request.signal` 没有触发。只多几次很轻的查询，没有处理。
- 上传队列保存的是绝对路径。iOS 升级后容器路径可能变化，做 iOS 版时要改成相对路径。

## 登录失效和本地数据

| 情况                           | 本地数据                                               |
| ------------------------------ | ------------------------------------------------------ |
| 登录过期、被移出家庭、改了密码 | **保留**，回到登录页。同一个人回到同一个家庭后接着同步 |
| 换账号或换家庭后登录           | 清除                                                   |
| 主动退出、删除账号             | 清除，包括文件副本、缓存目录里的副本、图片缓存、网络库的 HTTP 缓存和已排好的本机提醒。有未上传内容时先警告 |

只有服务端返回 `unauthenticated` 才算登录失效，公共 Wi-Fi 或代理返回的 401 不算。

**接口响应不进 HTTP 缓存（F-135）。** Android 上 RN 的 `fetch` 走 OkHttp，它自带 10 MB 的磁盘缓存 `cache/http-cache`（`OkHttpClientProvider.createClientBuilder(context)`），没有 `no-store` 的 GET 响应原样写进去，`/v1/me` 里有邮箱、家庭名、成员称呼和时区。App 不靠它离线（响应没有 `max-age`、`ETag`，每次都回源），所以三层都关掉：服务端所有响应 `Cache-Control: no-store`（`app.ts` 最外层的中间件，出错的响应也带）；App 的每个请求也带 `Cache-Control: no-store`，连自己部署的旧服务端也不写；每次启动和清除本地数据时删掉整个 `http-cache` 目录，清掉旧版本留下的。expo-file-system 和 expo-image 用的是不带缓存的 OkHttp 客户端，不写这里。iOS 上 RN 用的是 `NSURLCache`，只靠服务端的 `no-store`，没有验证过。

清除之后，还在路上的请求不能把数据写回来：`SyncEngine` 丢弃上一个会话的响应，`UploadQueue.reset` 之后失败的任务不再保存。

账号在一台手机上删除后，另一台手机只会收到 `unauthenticated`，分不清是过期还是删除，所以那台手机上的数据要等下次换账号登录才清除。

## 邮件和验证码

`Mailer` 和 `Notifier` 一样注入 `createApp`，`createMailer` 按配置选 Resend（HTTPS，Node 和 Edge 都能用）或 `log`，没配置时是 `null`。文字都在 `mailTemplates.ts`。参数见 [DEPLOYMENT.md](DEPLOYMENT.md#邮件和验证码)。

- **验证码（`emailCodes.ts`）：**每人每种用途一行（`email_codes`），发新的就覆盖旧的，用过就删。存的是带 `APP_SECRET` 的 HMAC：六位数字只有一百万种，不带密钥的哈希在数据库泄露时一下就能撞出来。次数检查和递增在同一条语句里，比较用 `timingSafeEqual`。
- **不泄露邮箱是否存在：**找回密码的接口限流只看来源和邮箱字符串，查账号、写库、发信都在响应之后（`background`）做，提交验证码时所有失败都是同一个响应。登录时邮箱不存在也算一遍 scrypt。**注册接口还是会返回 `email_taken`**，这个没有处理：要改就得让注册流程走邮件确认。
- **邮箱验证不是权限：**服务端不因此拒绝任何操作，线上的 v0.1.0 APK 不认识这一步。没配置邮件时 `emailVerified` 也是 `true`，App 只看这一个字段。

## 删除账号和导出

规则在 `packages/shared/src/account.ts` 的 `accountDeletionOutcome`，App 用它决定显示什么，服务端在事务里用它决定怎么删：

| 情况                         | 结果                                                     |
| ---------------------------- | -------------------------------------------------------- |
| 没有家庭                     | 只删账号                                                 |
| 唯一的管理员，还有别的家人   | 拒绝（409 `only_admin`），要先升别人为管理员或移出家人   |
| 最后一个成员                 | 家庭和全部数据一起删，文件进队列                         |
| 其他                         | 只删自己。记录和文件留给家庭，`created_by`、`uploaded_by` 置空；自己发出的未使用邀请随账号删除 |

事务里先锁家庭行再读成员，否则两个人同时删除时都以为对方还在。记录里的 `byName` 和正文是自由文本，不会改动。

文件走 `pending_object_deletions`（`objectDeletions.ts`）。队列带着存储配置的快照，因为配置随家庭级联删除了。处理时不开事务：先用一条语句把一批记录的下次重试时间推后（相当于租约），再连存储，成功后删记录。连接池可能只有 1 个连接，等对象存储时不能占着它。入口有三个：删除请求响应之后的后台任务，每天的 `cli maintenance`，手动的 `cli purge-objects`。定时任务可以没有 `APP_SECRET`：平台存储的文件不用解密；家庭自带存储的留在队列里，不认领、不计次数，也不算失败。

`GET /v1/family/export` 只含当前角色能读的集合和文件范围。文件只有元数据，没有 `object_key` 和下载地址；成员没有邮箱；已删除的记录和等待清理的文件不导出。一次查全家的数据，每人每小时 10 次，在 Edge Function 上数据量很大时可能碰到 CPU 限制（没有测过）。

## 分享一天

```
App ──POST /v1/shares──> 服务端（只存令牌的 SHA-256）──> 令牌只返回这一次
 │ <base>/#<令牌>：片段不会发给托管网页的服务器
 ▼
对方的浏览器 ── 静态页面（Cloudflare Worker 静态资源，Worker 没有代码）
     │ POST /v1/public/share {token}（令牌在请求体里，不进访问日志）
     ▼
服务端 ── 现查记录 ── 白名单 JSON + 1 小时的签名链接 ──> 页面直接从存储加载文件
```

**页面和接口分开：** Supabase Edge Function 在默认域名上会把 `text/html` 改写成 `text/plain`，所以函数只出 JSON。整个服务只有 `/v1/public/share` 开 CORS（`*`，不带凭据）。

**白名单在 `packages/shared/src/share.ts`：** `pickEventForShare`、`pickMomentForShare` 逐字段构造。`looseObject` 会保留未知字段，所以绝不能把 `record.data` 原样发出去。文件以 `media` 表为准：只发 `status='ready'`、`scope='memory'`、这个家庭的。记录是客户端写的，文件 id 可以写成证件的。一律签名，不用存储配置的公开地址：那种地址不会过期。

**照片发预览，不发原图（`publicRows`）：** `url` 优先是 `preview`，没有预览的旧照片才是原图；有预览时原图连签名都不签。预览和缩略图是从解码后的位图重新编码的，没有原图的 EXIF 和 GPS（`verify-uploads.mjs` 从存储读回来查，样例的原图带着虚构的 GPS 作对照）。视频和录音还是原文件，可能带位置信息，旧照片和做不出预览的照片也一样。

**响应里的文件链接一定带 object key。** S3 签名链接的路径就是 key，而 key 是 `families/<家庭 id>/memory/<文件 id>/<变体>`，主机名还有存储账号或 Bucket。所以拿到链接的人能看到家庭 id（一个 UUID，任何接口都不靠它授权）和存储地址。链接以外的字段都没有这些，测试是这样查的。要彻底去掉，得改对象路径并迁移旧文件，或者由函数代理文件（Edge Function 放不下大视频），这次都没有做。

**时区：** 打开页面的人可能在别的时区，服务端也不在分享者的时区。`shares.timezone` 存分享者手机的时区，日期和钟点用 `Intl` 按它算（`zonedClock`、`zonedCalendarDate`）。第几天和月龄由服务端算好再发，不下发出生时间。

**什么时候失效：** 过期、撤销（本人或管理员）、创建者被移出、降为只看回忆、删除账号。移出和降级时写 `revoked_at`，再加回来不复活；公开接口还核对创建者现在是能读记录的成员，防止以后新增的路径漏掉。撤销之后，已经发出去的签名链接最多还能用 1 小时，界面上写明了。

**分享页只连构建时的 API。** 登录页换成自己的服务器时，App 不显示入口（`canShare`）。

**限流：** 按来源（`RATE_PUBLIC_SHARE_PER_IP_15MIN`，取不到来源时跳过）和按令牌（`RATE_PUBLIC_SHARE_PER_TOKEN_HOUR`）。在查库之前计数，所以链接存不存在表现一样。

## 分享时间线（F-133）

```
App ──POST /v1/shares/timeline {fromAt, toAt, timezone, ttlDays}──> shares 一行，kind = 'timeline'
 │ <base>/#t/<令牌>（一天的链接还是 <base>/#<令牌>，旧链接照常打开）
 ▼
对方的浏览器 ── 同一个静态页面，按片段分两种视图
     │ POST /v1/public/share/timeline {token, cursor?}        一页 20 条回忆，新的在前，每条只签封面
     │ POST /v1/public/share/timeline/moment {token, momentId} 点开一条时取它的全部文件（最多 200 个）
     ▼
服务端 ── 现查 records（只有 collection = 'moment'）── 白名单 JSON + 1 小时的签名链接
```

**和一天共用 `shares`：** 迁移只加了 `kind`（默认 `day`，旧行都是一天）。时间线存 `include_moments = true`、另外两项为假、`units = {}`。创建、列表、撤销、家庭 50 个的上限、移出和降级时写 `revoked_at`、公开接口核对创建者还是能读记录的成员，全部和一天走同一段代码（`createShare`、`findActiveShare`、`revokeSharesBy`）。三个公开接口共用一个入口函数：限流在查库之前，令牌的类型和接口对不上（一天的令牌打时间线，或者反过来）和失效是同一个 404。

**范围：** 手机按自己的时区算日历日，`fromAt` 是第一天的 0 点，`toAt` 是今天的结尾（含今天的最近 7 天、30 天，或者自定义的两天）；“全部”的 `fromAt` 是 0。服务端不收晚于创建时 + 2 天的 `toAt`：链接不会一直往后看，之后新记的回忆不会自己跑进已经发出去的链接。范围里之后补记的会出现，删掉的会消失（现查）。

**只有回忆：** 不查 `event`、`letter`、`document`，所以喂奶、尿布、健康记录、信、证件一条都不会出现。回忆的字段同样逐个写出来，多了每条的 `dayNumber`、`age`（服务端按分享者的时区算，`shareMomentAge`），不发出生时间。

**分页：** 按 `(at, id)` 倒序用游标翻，游标是上一页最后一条的 `at.回忆 id`（zod 校验格式，格式不对和失效同一个回答），同一毫秒的回忆不会漏也不会重复。`at` 的类型转换包在 `CASE` 里，`at` 不是数字的行不进转换。每页取 21 行判断后面还有没有；没有标题、文字、能显示的文件的回忆不发，但游标照样往后走，所以一页可能不满甚至是空的，页面看 `nextCursor` 是不是 `null`。总条数没有上限，翻页靠游标，每次翻页和点开都算按令牌限流的一次（默认每小时 600 次）。

**签名有上限：** 一页只签封面（照片是预览加缩略图，视频是原文件加缩略图，最多 2 个），一页最多 40 个签名；点开一条回忆才签它的全部文件，和一天一样最多 `MAX_PUBLIC_MEDIA`（200）个，超出的数量写在 `omittedMedia`。Deno 上本地量过：第一页 3 条 5 个签名 94 ms，点开一条 100 张的回忆 200 个签名 521 ms（`pnpm test:edge`，总时间，不是 Supabase 上的 CPU 时间）。

**封面：** `shareCoverId` 和 App 的 `momentCover` 规则一样（设置的 `coverMediaId`，找不到就第一个），只是“能显示”以 `media` 表为准：没传完、证件或别家的 id、其实是录音的都不算。

**回忆的 id 会发给页面：** 点开一条时要用。它和文件 id 一样是客户端生成的 UUID，任何接口都不靠它授权；点开接口要求这条回忆属于这个链接的家庭、没删、`at` 在链接的范围里，否则和失效同一个回答。

**页面：** `apps/share-web/src/timeline.ts` 按分享者的时区分日期（`zonedParts`），日期贴在顶上；底部用 `IntersectionObserver` 提前 800px 取下一页，也能点“加载更多”；一页太短或者整页是空的回忆时接着取。链接过期时只从那一页的游标（或者那一条回忆）重新取，换上新链接（`mediaSource.ts`）。点开一条是全屏的一层（`momentView.ts`），关掉时先停下音频和视频。

## 分享回忆（F-136）

```
App ──POST /v1/shares/moments {momentIds, fromAt, toAt, timezone, ttlDays}──> shares 一行，kind = 'moments'，moment_ids
 │ <base>/#m/<令牌>（一天 #<令牌>、时间线 #t/<令牌> 不变）
 ▼
对方的浏览器 ── 和时间线同一个视图（timeline.ts），标题和结尾按 kind 换说法
     │ POST /v1/public/share/timeline {token, cursor?}        同一个接口，只按选中的 id 查
     │ POST /v1/public/share/timeline/moment {token, momentId}
     ▼
服务端 ── 现查 records（collection = 'moment'、这个家庭、没删、id 在 moment_ids 里）
```

**一段或几段，都是同一种链接。** 选中的 id 最多 `MAX_SHARE_MOMENTS`（100）个，不重复，存在 `shares.moment_ids`（`UUID[]`，追加的迁移；`kind` 的 CHECK 换成三种，并约束只有 `moments` 的行有 `moment_ids`）。其余和时间线一样：`include_moments = true`、另外两项为假、`units = {}`，创建、列表、撤销、家庭上限、降级和移出后失效都走 `createShare`、`findActiveShare`。

**不核对 id 现在在不在。** 刚记的回忆可能还没传上来，App 先同步（最多等 8 秒），没传完的写在弹层上；服务端收下任何 UUID，公开接口每次现查时只认这个家庭、`collection = 'moment'`、没删的，写成信、证件、别家回忆的 id 都查不出来。之后删掉的会消失，改了时间的照样在。

**不按时间。** 公开接口对 `moments` 的链接不看 `from_at`、`to_at`，只看 id（`inShare`）；分页、游标、每条只签封面、点开时签全部文件都和时间线相同。`from_at`、`to_at` 是手机按选中回忆的头尾算的，只用于列表排序和旧版 App 的显示（v0.7.0 不认识 `moments`，在「已分享的链接」里按一天显示开始那天，撤销照常）。页面顶上的范围由服务端按现在还在的选中回忆重新算（`shareRange`），一段都不在时用存的。

**两个公开接口接受两种 kind（`TIMELINE_KINDS`）。** 一天的令牌照样打不开它们，回忆的令牌打不开一天的接口；回答里的 `kind` 是 `moments`，页面据此把标题写成“…的回忆”，不显示“没有更早的回忆了”，空的时候说“这些回忆已经不在了”。

## 分享设置（F-141）

```
App 偏好 prefs.share {ttlDays, timeline, display}   ← 跟着账号，家人页“分享设置”
 │ 弹层从它开始，这一次可以改
 ▼
POST /v1/shares{,/timeline,/moments} {..., display: {showName, nickname, showAvatar}}
 ▼
shares 一行：show_name、baby_nickname、show_avatar（追加的迁移，可空）
 ▼
公开接口每次按这一行生成 baby：name = publicBabyName(真实名字, 设置)，avatarUrl 只在 show_avatar 时签
```

**按链接执行，不按账号现在的设置。** 名字和头像在创建时存进 `shares`，公开接口只读这一行，之后改账号的分享设置、改宝宝的名字都不影响已经发出去的链接里的称呼（隐藏名字的链接也不会因为改了名字而露出来）。规则在 `packages/shared/src/shareSettings.ts`：隐藏时 `name` 是空字符串，有称呼时是称呼，否则是真实名字；页面把空名字写成“宝宝”/“Baby”。真实名字和没选的头像都不出服务端，测试查的是回答的原文（`share-settings.test.ts`）。

**旧行为不变。** 三列都可空。旧行、旧版 App 不带 `display` 时都是空值，按 `defaultShareDisplay` 处理：真实名字、不带头像，和以前一模一样（以前的分享页没有头像）。`ShareSummary.display` 和两个公开回答的 `baby.avatarUrl` 都是可选的，新旧服务端和页面互相读得懂。

**头像只发缩略图。** 选了头像的链接每次回答多签一个（时间线一页最多 41 个签名）。`media` 表里这个家庭、`scope = 'avatar'`、`status = 'ready'`、`variant = 'thumb'`、图片类型的那一行才签，有效期和回忆的文件一样 1 小时。缩略图是从位图重新编码的，没有原图的 EXIF 和拍摄地点；没有缩略图时不发，绝不退回原图。档案是客户端写的，头像 id 写成回忆或别家的文件时查不到。

**只换页面顶上的名字。** 回忆的标题、正文、记录的备注是用户写的内容，原样发（AGENTS 第 5 节），里面写到的名字不会被换掉，设置页上写明了。`byName` 是记录人的称呼（爸爸、妈妈），不是宝宝的名字。

**设置跟着账号，不跟家庭、不只在这台手机。** 分享是一个人做的事，称呼也是这个人的习惯；跟着账号，换手机、重装后还在。代价是家里每个人各设各的，爸爸设了“小宝”，妈妈分享时还是真实名字。存在 `users.prefs.share`，`Prefs.share` 是 `optional().catch(undefined)`，每一项坏了只退回那一项。v0.8.0 及以前的 App 解析 `/v1/me` 时会丢掉 `share`，写回偏好时也就没有它；`PUT /v1/me/prefs` 没带 `share` 时保留库里原来的，不然一台旧手机改个提醒开关就把称呼清掉，下次分享又是真实名字。新版 App 只要设置过就一直带着它。

**旧服务端会悄悄丢掉选项。** zod 默认去掉不认识的字段，旧服务端照样建链接、照样发真实名字。所以服务端在 `/v1/config` 写 `shareDisplay: true`，App 问到才显示设置行和弹层里的那一行；确定不支持、又改过默认值时，弹层上说明这次是真实名字。

## 反馈问题

```
App ──POST /v1/feedback {id, text, diagnostics, attachments, publicAttachments?}──> 服务端：存草稿（draft），给附件预签名 PUT
 │   PUT 直传到平台存储 feedback/<反馈 id>/<附件 id>（照片在手机上已经重新编码成 JPEG）
 └─POST /v1/feedback/:id/submit──> HEAD 核对附件 → queued（同意公开的：每个附件一个随机令牌）→ 当场建一次 issue → sent
                                       失败：留在 queued，退避重试（之后任何人提交时、每天的 cli maintenance）

GitHub 的图片代理 / 看 issue 的人 ──GET /v1/public/feedback-files/<令牌>──> 302 到 10 分钟的签名链接
```

- **账号级，不是家庭的：** 没有家庭、只看回忆的家人都能提交，接口不读写任何家庭数据，所以不看家庭角色。附件不进 `media` 表（它要 `family_id`），也就不算家庭配额；靠每人每天的条数、附件个数和大小兜底。只放平台存储，永远不写进家庭自带的 Bucket。
- **附件公开（F-126，仓库所有者 2026-11-04 决定）：** 只公开提交时带了 `publicAttachments: true` 的反馈，App 只在提示写着“照片和视频会和文字一起公开”时带（`attachmentVisibility`，离线时按会公开提醒）。旧版 App 不带，它当时承诺过附件不公开：`feedback.public_attachments` 默认 `false`，这些反馈永远没有令牌。草稿每次保存以最后一次为准，提交后改不了。提交时（改成 `queued` 的同一个事务）才发令牌：`newToken()` 的 32 字节随机数，和 id、对象路径没有关系；服务器没有 `PUBLIC_API_URL`、一个都没公开时把 `public_attachments` 改回 `false`，它表示的是“附件真的公开了”。令牌存明文（分享链接只存哈希）：正文在建 issue 时才生成，可能是几天后的重试，要拼出同一个链接；它也只能打开已经在公开 issue 里的那个文件。没有 `PUBLIC_API_URL` 的进程（维护任务没设）不碰带公开附件的排队反馈，否则会建出没有附件的 issue 并标成已发送。
- **公开链接 `GET /v1/public/feedback-files/:令牌`：** 和分享页一样注册在 v1 之前、不用登录，按来源和按令牌限流都在查库之前，令牌不对、附件删了（保留期、删除账号）、类型不在白名单、没有平台存储都是同一个 404。302 到 10 分钟的签名链接，`ResponseContentType` 按白名单覆盖（GitHub 的图片代理只转发 `image/*`，SVG 这类能带脚本的不公开）。整个路径就是令牌：这个路由不调 `fail()`、出错返回 503 不往外抛，`onError` 的日志也只记前缀。
- **照片在手机上先处理：** 加进草稿时就和预览一样重新编码（`compressFeedbackPhoto`，长边 2048、质量 0.8），解码再编码的 JPEG 不带 EXIF 和 GPS，方向写进像素。压缩失败就不加，发送时遇到旧版本草稿里没处理过的照片先处理（`needsPrepare`），失败就不发，不退回原图。视频没有转码能力，原样上传。
- **issue 正文在 `packages/shared/src/feedback.ts` 生成（`renderFeedbackIssue`）：** 输入里只有文字、反馈 id、诊断信息、附件的类型大小和公开链接，邮箱、账号、家庭、附件 id 和对象路径都不在输入里，也就写不进去。公开的图片用 `![]()` 嵌入、视频写成链接，放在用户文字的代码块外面，下面写明保留期和 GitHub 可能缓存。文字整段放进代码块，围栏比文字里最长的一串反引号还长，用户写什么都关不上它，块里的 `@` 提及不通知人，`#123` 不变成引用，图片和链接不加载。诊断信息每个字段都用正则卡死格式，手机读不懂的写成 `unknown`。标题不放用户的文字。App 把同一份诊断信息列在“会一起公开”下面。
- **先存库再建 issue：** 建 issue 用和待删除队列一样的租约（一条 `UPDATE … WHERE id IN (… FOR UPDATE SKIP LOCKED)` 推后下次时间），Edge Function 多个实例同时补发也不会建重复的。GitHub 的报错只记状态码：它的错误响应会回显请求的一部分，令牌只在请求头里。不加 labels 和 assignees，标签不存在、权限不够时 GitHub 的处理不一致。
- **幂等：** 反馈 id 由手机生成。草稿状态下同一个 id 再调可以改文字和附件（去掉的附件进待删除队列），已经提交的原样返回状态。手机上草稿和附件副本存在 `Paths.document/feedback/`，每传好一个附件记一次，断网、被杀后重发只传剩下的；服务端说附件没到（`not_uploaded`、`size_mismatch`）就全部重传一次。退出登录、换账号时随本地数据一起清除。
- **清理（`cli maintenance`）：** 一天还没提交的草稿连附件删掉；issue 建好 `FEEDBACK_ATTACHMENT_DAYS` 天后删附件，反馈行留着（`attachment_count` 记着当初有几个）；删除账号时反馈随账号级联删除，附件在同一个事务里进待删除队列。
- **维护者看附件：** App 的「收到的反馈」或 `cli feedback <id>`（`--download <目录>` 存到本机），都是 10 分钟的签名链接，和证件一样。

```
维护者 App ──GET /v1/me──> canViewFeedback（只是布尔值，名单不下发）
           ──GET /v1/feedback-inbox?before=<游标>&limit=──> 草稿以外的反馈，时间倒序
           ──GET /v1/feedback-inbox/:id──> 一条
           ──GET /v1/feedback-inbox/:id/attachments/:附件 id──> HEAD 核对还在 → 10 分钟的链接（不在：410）
```

- **权限是服务端的名单（`FEEDBACK_VIEWER_EMAILS`），和家庭角色无关。** 三个接口都先判断名单，名单外和没开是同一个 403。服务器发邮件时还要求邮箱验证过，否则维护者还没注册时别人能抢先用这个邮箱注册。名单不放进 `config.feedback`：看反馈只要数据库和平台存储，GitHub 的令牌过期了也要能看。
- **不带提交者：** `feedback.ts` 里给维护者的查询不 JOIN `users`、`memberships`，不读 `user_id`，邮箱和家庭从这条路拿不到。
- **游标是“创建时间的微秒数_id”：** `Date` 只到毫秒，按毫秒翻页时同一毫秒的几条会漏掉或重复。
- **App 里：** 链接每次打开、每次下载时现取，不进 `mediaUrlBatcher` 的缓存；照片只放内存缓存；下载走证件的流程（`sensitive`，不进相册），`DownloadRequest.signedUrl` 让下载器从这个接口取链接。

## 家人自己的证件（F-137）

issue #89：每位家人有自己的证件夹（身份证、医保卡），本人上传，本人选家里哪些人能看。规则在 `packages/shared/src/domain/personalDocuments.ts`（有单元测试），服务端查库在 `apps/server/src/personalDocuments.ts`。

**数据：** 还在 `document` 集合，多两个可选字段：`owner`（本人的账号 id）、`sharedWith`（能看的人的账号 id）。没有 `owner` 的就是宝宝的证件，行为不变。不用新集合：v0.1.0 收到不认识的集合会启动崩溃（见“奶粉和营养”）。服务端写入时把它们抄到 `records.owner_id`、`records.readers`，读的时候只看这两列，不再解析 JSON。`owner_id` 不引用 `users`：`ON DELETE SET NULL` 会让私人证件在删账号时变成全家的。

**谁能看：** 本人；`sharedWith` 里的人，条件是记录没删、本人现在还在这个家庭、看的人不是只看回忆的家人。只看回忆的家人还是读不到任何证件（`document` 集合整个不发），也传不了证件文件；选了他也没用，界面上不让选。本人被改成只看回忆时也一样：自己的证件随 `document` 集合从手机上清掉、不能改，他选过的家人只要他还在家庭里就照样能看；改回来后从头拉取，证件回来。

**谁能写：** 只有本人，管理员也不行。`owner` 只能写自己、不能改、不能去掉（去掉就成了全家的）；宝宝的证件不能加 `owner` 变成谁的私人证件。删除也要检查：删除时服务端不校验内容，但带着 `owner` 的删除标记同样只发给本人（离线建好又删掉的证件，删除标记里有完整内容）。被拒绝的写入照常补发服务端的版本，看不到的人补发的是删除标记。

**同步（旧版 App 也走这条路）：** 私人证件和其他记录在同一条 seq 上。按游标拉取时，看不到的人收到一个删除标记（`deleted: true`、`data: null`、`createdBy: null`，只有 id、版本和 seq），不是跳过：

- 游标照常走到 seq 的上界，不需要按人维护游标，不会因为过滤漏掉后面的记录。翻页时删除标记也算一行。
- 本人撤销某人、删掉证件、离开家庭、删除账号后，对方手机上缓存的那份靠它删掉。v0.7.0 及以前的 App 不认识 `owner`，它把删除标记当成普通删除处理（`if (record.deleted) continue`，从 v0.1.0 起就是这样）。
- 能看的范围一变，这些记录就要有新的 seq，否则游标已经走过的人收不到。本人改“谁能看”本来就是一次写入，有新 seq；本人被移出家庭、重新加入家庭时服务端给他的私人证件逐条换新 seq（`resequenceOwned`，持有家庭行锁）。
- 代价：没被选中的人知道“有这么一个 id 的证件、什么时候改过”，看不到名字、号码、文件和是谁的。

**文件：** 新的 `media.scope = 'personal'`，`media.owner_id` 是上传的人，签名链接 600 秒、不走 CDN，和宝宝的证件一样（`isDocumentScope`）。每次取链接都现查：本人能取；别人要能看到一条**同一个人的**、正文里引用了这个文件 id 的私人证件（防止看过的人把 id 抄进自己的证件再分享给第三个人）。所以撤销后马上拿不到新链接。旧版 App 往自己的私人证件里加文件只会写 `document`：被上传者自己的私人证件引用了的 `document` 文件，按私人证件判断；别人把宝宝证件的文件 id 写进自己的私人证件，不影响全家看宝宝的证件。同一个文件 id 的几个变体必须属于同一个人，别人不能往别人的私人文件 id 下传东西，也不能接着传、完成或取消。导出（`/family/export`）的记录和文件元数据走同样的过滤。分享链接只查回忆和日常记录，本来就不含证件。

**已经在对方手机上的内容：** 撤销后对方下次同步收到删除标记，记录（含证件号）从手机的数据库里删掉；之前看过的图片还在 expo-image 的磁盘缓存里，没有入口显示，退出登录或换账号时随 `clearLocalMedia` 清掉；已经下载到手机文件夹里的没法收回（“谁能看”弹层里写明了）。对方手里还没过期的签名链接最多 10 分钟有效。这些和宝宝的证件在家人被移出时一样。

**离开家庭：** 本人被移出：记录和文件都留着，谁都看不到（本人也登录不了这个家庭），家人手机上收到删除标记。本人回到同一个家庭（新的邀请）后证件回来，之前选过、现在还在家庭里的人照样能看（本人在“谁能看”里看得到）。被选中的人被移出：登录失效，什么接口都调不了；`sharedWith` 里还留着他的 id，界面不显示，本人下次保存“谁能看”时去掉，在那之前他如果回到家庭会重新能看。

**删除账号：** 本人的私人证件立即删除，不管现在在不在那个家庭：记录的内容换成 `{}`、标成删除并换新 seq（留一个删除标记，家人手机上的缓存靠它删掉），`personal` 文件和只被他自己的私人证件引用的旧版 `document` 文件进待删除队列，`media` 行同时删掉。宝宝的证件和他记的其他内容照旧留给家庭。

**新版 App 连旧服务端：** 旧服务端不认识 `personal`（上传被拒），也不按 `owner` 过滤（私人证件会发给全家）。所以服务端在 `GET /v1/config` 里写 `personalDocuments: true`，App 看到它（或者手机上已经有自己的私人证件）才显示“＋ 添加”；旧服务端上家人页没有这一组。自己部署的人照常要先升级服务端。

## 角色变化

同步响应里带当前角色，客户端保存上次的角色。升级后游标归零重新拉历史；降级后删除本地无权查看的集合。

## 多语言

目录在 `packages/shared/src/i18n`：`zh/` 是基准，`en/` 的类型来自它。没有运行时依赖，插值和单复数就是函数；日期和单复数不用 `Intl`，Hermes 上不完整。

- **当前语言是进程级状态。** App 只有一个用户，`AppProvider` 在渲染前调用 `setLocale`，语言变化时用 `key` 重新挂载界面（导航状态在容器里，不丢）。服务端不调用它：邮件和错误明确传语言，推送走默认的中文。
- **语言来源：** `Prefs.locale` 优先，否则跟随手机（`zh*` 中文，其他英文），E2E 构建没选过时中文。小工具的后台任务没有 `AppProvider`，自己读存的偏好。
- **地区和预置数据不进目录：** 疫苗名、备注写在地区文件里（`L(中文, 英文)`），`localized()` 把它们变成跟随语言的属性，新增地区只加一个文件。
- **记录是数据：** 内置疫苗写 `recordName`（中文原名），显示时按 id 换成当前语言；用户录入的原样显示。快捷按钮（药名、证件名、称呼、里程碑标题）只是替用户填字，存下来的就是当时的文字，之后不再翻译。
- **服务端错误：** `message` 不变（v0.1.0 直接显示），可选的 `params` 带参数或原因。App 在 `ApiFailure` 里换成当前语言，查不到才用 `message`。`check-i18n` 核对每个错误码都有英文。
- **邮件：** 收件人的 `Prefs.locale`，其次请求的 `Accept-Language`（新版 App 总是发），都没有时中文。

## 健康内容

规则和来源注释在 `packages/shared/src/health/index.ts`。

- 发烧阈值依据 NICE NG143 和 NHS。编写时 NICE 原文无法直接打开，阈值是通过二手摘要核对的。
- 低体温分级依据 WHO 新生儿保暖指南的二手引用，以及 NHS 孕产单位的家长手册。
- 疫苗表和来源在 `packages/shared/src/regions/` 各地区的文件里。新加坡的 2026-04-01 版 PDF 没能读到完整表格，标记为 `needs-review`。
- 奶粉营养的参考量在 `packages/shared/src/health/nutritionReferences.ts`，预置奶粉在 `formulaPresets.ts`，来源都写在代码旁边。
- 生长曲线（F-148）用 WHO Child Growth Standards 的 LMS 表，`packages/shared/src/health/whoGrowthData.ts` 由 `scripts/who-growth.py` 从 who.int 下载的原始 Excel 生成（前 91 天用按天的 expanded tables，之后按月），来源、文件版本（sfvrsn）和下载日期写在生成的文件里。计算在 `growth.ts`。只做 WHO，地区标准（例如中国 2009 年 0–7 岁标准、美国 2 岁后用 CDC）以后放进地区配置。性别存在 `BabyData.sex`（可选，只用来选女孩表或男孩表），头围存在身高体重记录的 `headCm`（可选）；都是可选字段，旧服务端和旧版 App 的 `looseObject` 原样保留，没有部署顺序的要求。档案 viewer 也能读，所以 viewer 能看到填了的性别。分享页不带头围。

**这些内容都应该请医生或护士看一遍。**

## 奶粉和营养

**奶粉配置放在 `event` 集合，`type: 'formula'`，不是新集合。** 看过代码，新集合对线上版本不安全：

| 情况 | 新集合 | `event` 里的新类型（现在的做法） |
| ---- | ------ | -------------------------------- |
| v0.1.0 收到 | `collectionSchemas[集合]` 是 undefined，`rebuild` 抛错。记录已经落盘，下次启动在 `load()` 里再次抛错，App 打不开 | 校验不过，保留但不显示 |
| 新 App 连旧服务端 | `SyncChange.collection` 是枚举，整批同步 400，发件箱卡死 | 只有这一条被拒绝（`invalid`），标记为已处理，其他记录照常同步 |
| viewer | 要改权限表 | 和喂奶一样读不到，降级时一起清掉 |

也不放 `BabyData`：viewer 能读档案，而且档案是整条后写胜出，改奶粉会盖掉家人同时改的头像。

配置记录**没有 `at`**。v0.1.0 收到一小时内的新 `event` 会弹横幅，文字来自 `describeEvent`，遇到不认识的类型是 `undefined`；没有 `at` 时 `now - (at ?? 0)` 过不了一小时的判断。`EventData` 这个联合没有动，时间线、提示和导出都不用认识它，`RecordStore` 把它分到 `snapshot.formulas`。

**被拒绝的记录分两种。** 服务端在 `rejected[].reason` 里说明原因。`family_data_full`（家庭的记录空间满了）只是暂时收不下：App 把这条记录留在发件箱里（还算待同步，退出登录时会提醒），先不重发，隔 10 分钟以上的下一次同步再试，重新打开 App 也会再试；改过或删掉它则下一轮就发。删除服务端一定收，而且不让总量变多：删的是服务端从没收到过的记录（满了之后才记的）时什么都不存，直接算处理完；删除标记带的内容比已有的大时留着已有的内容。一直满着的时候只提示一次（之后每记一条不再提示，否则提示条会顶掉“已记录 · 撤销”；等着的都传上去或删掉之后又满了才再提示），“今天”页的同步状态写“记录空间满了”而不是“正在同步”。其余原因（`forbidden`、`invalid`、`too_large`）重试也不会成功，标记为已处理，内容只留在这台手机上并提示一次。

**服务端要先于新版 App 部署。** 否则奶粉配置被旧服务端拒绝后标记为已处理，只留在这台手机上，部署后也不会重传，要改一次才会上传。喂奶记录不受影响，估算也不受影响：数值在记录的快照里。

**喂奶记录存快照。** 记录上有 `milkType`、`formulaId` 和 `formula`（名字 + 每 100 ml 的数值）。计算只读快照，不查奶粉配置，所以改配方、删奶粉、App 更新了预置都不会改写已经过去的日子。一条记录多 150 字节左右，可以接受。

**改了奶粉的数值，保存时问以前的喂奶要不要一起更新（F-202）。** 只靠快照的话，填错过一次的数值会让以前的每一天一直错下去，只能一条条点开重选奶粉。算出来的每 100 ml 变了、并且有喂奶用这款奶粉而快照不一样时才问（只改名字不问）；`一起更新` 把这些喂奶的快照换成现在的（`updateFeedFormulas`，所有宝宝的都算），Toast 能撤销（`restoreFeedFormulas`）。**每写一条之前都重新读那一条，只换快照**：一批要写很多条，每条都等落盘，这期间家人的修改可能同步进来；拿开始时读到的整条去写，会盖掉刚同步来的奶量和备注，还会把刚删掉的喂奶写回来（本地写入总是比现有版本新，而且不带删除标记）。已经删掉的、换了奶粉的跳过；撤销时快照又被别人改过的也不动；`只改以后的` 或直接关掉就照旧。配方换版的家庭选后者。每条被更新的喂奶是一次普通的修改，照常同步、按 `updatedAt` 后写胜出。现在的数值算不出来（缺冲调方法）时不问也不动。

**冲调方法（F-202）。** 按每 100 g 奶粉填的标签要知道记下的每 100 ml 奶量用了多少克粉。表单问的是罐身上印着的三个数：多少水、兑几勺、每勺几克（`FormulaData.mix`），算出 `powderGPer100ml`。**填了冲调方法的奶粉，记下的奶量按加的水量算**（仓库所有者 2026-12-27 确认：照“30 ml 水兑 1 勺”冲奶的人，说的 150 ml 就是水量），粉的克数由勺数直接得出，不用猜冲好后涨了多少。

- **计算只看 `powderGPer100ml`。** `mix` 只是表单里填的原样，给人核对和修改。所以不认识 `mix` 的旧版 App 算出来和新版一样，快照的格式也没变。旧版改比例只会改 `powderGPer100ml`，留下的 `mix` 对不上了就不显示（`formulaMixOf`）。
- **旧表单填的“每 100 ml 冲好的奶用多少克粉”照旧能算**：没有 `mix`、只有 `powderGPer100ml`，这 100 ml 是冲好的奶。修改时三个数空着就原样保留。
- **`mix` 可以只有一部分**：预置只读到“30 ml 水兑 1 勺”、没读到每勺克数时，存下已有的两项，不换算，显示“还缺冲调方法”。
- **明显不像婴儿奶的数值不让保存**（`formulaImplausible`）：算出来每 100 ml 的能量在 45–112 kcal 之外、或蛋白质在 0.81–3.36 g 之外。依据是 Codex CODEX STAN 72-1981 的 60–70 kcal/100 mL 和蛋白质 1.8–3.0 g/100 kcal，余量是自己定的，见代码旁的说明。拦的是把每 100 g 的数值当成每 100 ml（505 kcal）、把水量填成每勺克数这类错误，不评价奶粉。已经存下的这种奶粉还在按错的数算，营养页的奶粉那一行提示去核对。
- 用盎司的人水量按盎司填，存的是毫升，不取整（2 fl oz 是 59.147 ml）。

**补记和修改。** 修改固定用记录上的快照，只改时间或奶量不会换成现在的数值，也不会给没标注的旧记录加上奶粉。补记没动过奶类型时跟着选的时间走（`feedDefaultsAt`）：比所有喂奶都晚就是下一次；更早就抄那之前最近标过的一条，连当时的快照一起；那之前没标过就不标，显示数据不足。默认值写在弹层那一行上，看得见，能改。

**旧版修改喂奶会丢这三个字段。** v0.1.0 的 `FeedSheet` 保存时新建对象，不展开原记录，`looseObject` 只保护读取。改过的记录回到“没标注”，显示数据不足，不会算错。新版从这一版开始展开原记录。

**判断规则**（`health/nutrition.ts`）：有任何一次喂奶算不进去就是数据不足并说明原因；今天只说“目前已摄入 xx%”；结论只给已结束、记录够完整的日子（至少 4 次、跨度至少 12 小时）；满 6 个月或当天有辅食，够的可以说达到，不够的不说低于；当天有吃药记录时钙、铁、维生素 D 同理；能量只显示摄入量，因为可靠的公式要性别；不判断超过上限。

新增品牌只在 `formulaPresets.ts` 加一条。某个地区读到了当地的推荐量，就在 `nutritionReferences.ts` 加一张表，把那个地区的 `nutrition` 指过去。

## 亲喂（F-144，issue #104）

**还是一条 `feed` 记录**，加了几个可选字段（`schemas.ts`，都带 `catch`）：`method: 'breast'`、`side`（正在喂或最后喂的一侧）、`sideSince`（正在喂的这一侧从什么时候开始）、`leftSec` / `rightSec`（已经喂完的段落）、`endAt`。`ml` 写 0，`at` 是开始喂的时间。不另开类型：喂奶次数、健康提示、下次喂奶估算、旧版 App 都直接把它当成一次喂奶。

**计时状态在记录上，不在内存里。** 点一侧就写一条没有 `endAt` 的记录（和睡眠一样），换边和结束只是改这条记录：正在喂的一段累加进它那一侧，记下新一侧的开始时间。不按秒写，显示时用 `now - sideSince` 算，另一台手机的钟快一点时不出现负数。所以 App 被杀、换手机、家人的手机都看得到同一个计时，家人也能替你点结束。规则都在 `packages/shared/src/domain/breastfeeding.ts`。

- **忘了关：** 开了超过 2 小时（`FORGOTTEN_BREASTFEED_MS`）不再当真：正在计时的这一段不算，结束、换边、时间线、分享页和摘要都只认已经喂完的段落，今天页提示去结束；结束后可以在记录里改两侧的分钟数。否则开一夜的计时会记成几百分钟，超过一天还会超出字段上限被校验丢掉。
- **下次从哪侧开始：** 最近一次亲喂的 `side` 的另一侧。没亲喂过就不提示。
- **下次喂奶估算按开始时间算间隔**（和 AAP 的说法一致，来源写在 `feeding.ts`）。“太近的两次算同一顿”从上一顿**喂完**算：亲喂 30 分钟、停 10 分钟再补一点奶，是同一顿。
- **沿用上一次：** 瓶喂还是亲喂跟最新的一条；奶量和奶类型只从瓶喂沿用，亲喂的 0ml 不会变成下次瓶喂的默认值。小工具的一键记喂奶也是上一次瓶喂的奶量。
- **奶粉营养：** 亲喂单独算一种“算不进去”的原因，不当成 0 摄入。一天全是亲喂时今天页不显示“奶粉营养”那一行。亲喂记录不写 `milkType`：旧版 App 的奶类型默认值跟“最近标过的一条”，写了的话下一次瓶喂会被默认成母乳；旧版营养页把它算作“没标注奶类型”，同样是数据不足。
- **分享页：** `pickEventForShare` 逐字段多发 `method`、`side`、`sideSince`、`leftSec`、`rightSec`、`endAt`，别的字段照旧不发。

**旧版 App 看到亲喂：**

| 场景 | 旧版（这一版之前的 App） |
| ---- | ---- |
| 时间线、横幅、推送 | `喂奶 0ml`。计时中的也是，结束后不变（只是改了同一条记录） |
| 喂奶卡、下次喂奶估算、健康提示 | 按 `at` 算一次喂奶，和新版一样 |
| 24 小时摘要 | 次数算上，奶量加 0 |
| 下一次记瓶喂的默认奶量 | 0（旧版取最新一条的 `ml`），要自己选；小工具显示 `选奶量` |
| 奶粉营养 | 算作“没有标注奶类型”，数据不足 |
| 修改这条亲喂 | v0.1.0 新建对象，计时字段全丢，变成一条 `喂奶 Nml` 的瓶喂；之后的版本展开原记录，字段还在，新版仍按亲喂显示（旧版改的奶量不用） |

服务端不需要改数据结构：`looseObject` 原样保存新字段，新旧服务端都收。分享页要等新服务端（`pickEventForShare`）和新的分享页都部署后才显示两侧时长，之前显示 `喂奶 0ml`。

**桌面小工具（F-163）：** 记喂奶小工具上一次是亲喂时能开始计时、计时中能结束。点击动作 `breastStart`（带 id 和按钮上写的那一侧）、`breastEnd`（带计时的记录 id），写的就是 `startBreastFeed` / `finishBreastFeed` 的结果，和 App 里点一侧、点结束是同一条记录。已经有计时（包括忘了关的）时不再开一条；忘了关的不能在小工具上结束，打开 App 去结束和改时长。小工具不能走字，只写开始的钟点；换边要到 App 里。

## 吸奶（F-162，issue #104）

**`event` 集合里 `EventData` 的新类型 `pump`**：`ml`（必填整数）、`side`（`left` / `right` / `both`，可选，带 `catch`）、`at`、`note`、`byName`。它是一条照护记录，有 `at`，进时间线、全部记录、搜索和推送。记的是大人吸了多少，不是宝宝吃了多少，所以：

- 喂奶次数、奶量、下次喂奶估算、奶粉营养、趋势、小工具都只看 `type: 'feed'`，吸奶自然不在里面；`pump.test.ts` 把每一处都钉住了，以后有人把“奶”放在一起算时会先看到失败。
- 健康提示判断“记满一天”时不算它（`todayInsight` 的 `hasFullDay`）：只记了吸奶说明不了宝宝的喂奶和尿布有没有在记。
- **分享页不发**（`shareEventGroup` 返回 null）。一是记的是大人；二是已经部署的分享页按 `z.array(EventData)` 解析整个响应，收到不认识的类型整页打不开，所以服务端绝不能发新的记录类型，除非先部署能认它的分享页。

**旧版 App 看到吸奶**（用 v0.1.0 和 v0.9.0 的代码各跑了一次临时用例，没提交）：

| 场景 | 旧版 |
| ---- | ---- |
| 同步收到 | 校验不过，保留但不显示，重启后还在，不会当成自己的改动传回去 |
| 时间线、摘要、估算、营养、小工具 | 看不到它，和没记一样（新版也不把它算进这些） |
| 打开 App 时的家人提示 | v0.2.0 起用 `EventData` 校验，不提示。v0.1.0 的 `announceRemote` 不校验：家人一小时内记的吸奶如果是这次同步的最后一条，横幅写“妈妈 记录了 undefined”（读代码确认）。不崩溃、不丢数据 |
| 家人推送 | 服务端发，按新的 `describeEvent` 写 `吸奶 120ml · 两侧`，旧版只是收到一条通知 |

**新版 App 连旧服务端：** 旧服务端的 `EventData` 不认识 `pump`，这一条被拒（`invalid`），标记为已处理，只留在这台手机上，服务端更新后也不会重传。和奶粉配置一样，服务端要先部署；auto-release 同一次发版里总是先部署后端。

## 小金库（F-138）

只是记账（issue #90）：谁给了宝宝多少钱，拿出了多少（存进银行、花掉），余额是多少。不连接银行，不经手真实的钱。

**存在 `event` 集合，`type: 'money'`，一笔一条，没有 `at`**（`schemas.ts` 的 `MoneyData`）。理由和奶粉配置一样：新集合会让 v0.1.0 启动崩溃、让旧服务端拒绝整批；放在 `event` 里旧版校验不过，保留但不显示；viewer 和喂奶一样读不到也写不了，降级时一起清掉。日期在 `happenedAt`（今天记的是保存那一刻，补记以前的是那天的当地中午），不叫 `at`：v0.1.0 的横幅、服务端推送、分享页都按 `at` 认“一条记录”。推送和打开 App 时的家人汇总都明确排除它（`isMoneyData`、`EventData.safeParse`），就算以后带上 `at` 也不提示。用 v0.1.0 和 v0.7.0 的代码实测过：收到这样的记录不崩溃、不显示、重启后还在（F-138 的验证方式）。`RecordStore` 把它分到 `snapshot.money`，时间线、提示、分享页、成长册都看不到它；导出里有（原样的记录）。

| 字段 | 说明 |
| ---- | ---- |
| `flow` | `in` 收到、`out` 拿出。不认识的值整条不显示：猜错了余额就错了 |
| `amountMinor` | 币种最小单位的正整数（分、美分；日元就是日元），上限 10¹²。输入按字符串换算，不经过浮点 |
| `currency` | ISO 4217 代码。这个版本不认识的也保留，按两位小数显示 |
| `from` | 谁给的，用户写的原文，不翻译。只对收到的有意义，改成拿出时清掉 |
| `category` | 场合或去向的 id（`lunar-new-year`、`bank`），名字在 `regions/moneyCategories.ts`，不认识的不显示 |
| `note`、`byName` | 和别的记录一样 |

- **币种按地区给默认值：** `RegionDefinition.money.currency`（新加坡 SGD、中国 CNY、美国 USD），“其他地区”按手机的国家猜（`defaultMoneyCurrency`），猜不到是美元。记过之后默认用最近写的那一笔的币种。弹层里点币种就能换。
- **场合是通用目录加地区列表：** 目录里每个 id 有中英文名字，地区的 `money.categories` 决定记的时候列哪些。红包、压岁钱、满月、百天只在中国（新加坡有红包），美国和其他地区只有生日、节日、礼金、其他，英文环境不会出现直译的中文习俗。去向（存进银行、给宝宝花了、其他）各地一样。换了地区，以前记的场合照样显示名字。新增场合只改目录和地区文件，不改页面。
- **不同币种不相加、不换算**（`moneyTotals`、`moneyByGiver`、`moneyByCategory`）。每个币种一行余额；按人、按场合的合计列出每个币种，按这家人主要用的币种（记得最多的）排序。余额可以是负的，如实显示。
- **显示（`formatMoney`）：** 家庭地区的币种用短符号（新加坡的 `$`），别的币种用能分清的符号（`S$`、`US$`、`CN¥`、`JP¥`）；整数不写小数，有零头时写满位数。千位用逗号、小数点用点，中文和英文都这样写，不用 `Intl`（Hermes 上不完整）。以后支持千位写法不同的语言，只改这一个函数。
- **修改** 用 `mergeEdit` 放到最新版本上，未知字段和记录人不动；删除先确认（`deleteConfirmText` 的 `money`），软删除，Toast 可撤销。
- **服务端要先于新版 App 部署。** 否则这一笔被旧服务端拒绝后标记为已处理，只留在这台手机上，部署后也不会重传，要改一次才会上传。服务端不用迁移：记录本来就是 JSON。

## 育儿资料和收藏（F-143）

issue #98：家人自己存有用的视频和文章链接（抖音、B站、YouTube、小红书或任何网页），点一下在 App 里打开原页面；时间线的回忆和资料都能收藏，可以建几个收藏夹（“辅食”“睡眠”），一项可以放进几个收藏夹。

**三种数据都在 `event` 集合，新的 `type`，都没有 `at`**（`schemas.ts`）。理由和奶粉配置、小金库一样，这次又用旧版本的代码实测过：

| 旧版本 | 收到 `resource`、`favorite`、`favorite-folder` |
| ---- | ---- |
| v0.1.0、v0.7.0、v0.8.0 | 不崩溃、不显示、不进时间线，重启后还在，原样留在本地，不会当成自己的改动传回去。v0.1.0 的横幅只看一小时内的 `at`，这些记录没有 `at`（读代码确认，没有单独测）；v0.7.0、v0.8.0 的家人汇总用 `EventData` 校验，带上 `at` 也不提示（临时用例） |
| v0.1.0 收到一个新集合（对照） | `rebuild` 读 `collectionSchemas[集合].safeParse` 时抛 `TypeError`，就是 PITFALLS 里说的启动崩溃 |

方法和 F-138 一样：`git worktree add` 出三个版本，在各自的 `data.test.ts`、`remoteSummary.test.ts` 里临时加用例跑，没有提交。

| 类型 | 字段 | 说明 |
| ---- | ---- | ---- |
| `resource` | `url`、`title`、`addedAt`、`note?`、`byName?` | `url` 只收 `http(s)://主机/…`，不带账号密码、空白、控制字符和反斜杠（`parseWebUrl`）。来源不存，每次按域名算 |
| `favorite` | `target`（`moment` / `resource`）、`targetId`、`addedAt`、`folders?`、`byName?` | id 由目标 id 算出（`favoriteIdFor`），一个目标一条 |
| `favorite-folder` | `name`（1–40 字）、`createdAt`、`byName?` | 按建的先后排 |

- **不用 `URL` 解析链接。** React Native 的 `URL` 是几条正则（`Libraries/Blob/URL.js`），`new URL('not a url')` 不抛错，`HTTPS:` 不转小写，和 Node 的 WHATWG 解析结果不一样。同一条记录要是手机上合法、服务端不合法，就卡在手机上。`parseWebUrl` 只用一条正则，两边一样。
- **认来源**（`resourceSource`）：主机名等于或以 `.域名` 结尾，`notyoutube.com`、`youtu.be.evil.example`、`b23.tv.example.com` 都是“网页”。短链算在平台里：`v.douyin.com`、`iesdouyin.com`、`b23.tv`、`bili2233.cn`、`youtu.be`、`xhslink.com`。新增平台只改 `SOURCE_DOMAINS` 和 i18n 的名字。不用平台的图标和颜色，列表左边是一个写着来源的 `sand` 色小方块。
- **从分享的文字里取链接和标题**（`parseSharedText`）：B站是 `【标题-哔哩哔哩】 链接`，抖音是 `口令 复制打开抖音，看看【某某的作品】描述 # 话题 链接 口令`，小红书是 `标题 链接，复制本条信息，打开【小红书】App查看精彩内容！`，YouTube 只有链接、标题在 Android 的 `EXTRA_SUBJECT`。链接后面紧跟的中文标点不算链接。取不到标题时用来源的默认标题（`B站视频`、`网页`），填个链接就能存。只影响预填，用户能改。
- **收藏的 id 由目标算出：** 两台手机离线收藏同一条，得到同一个 id，同步时后写胜出，不会多出一条，也就不用合并。不能直接用目标的 id：服务端不接受一个 id 换集合（回忆在 `moment`），所以把每一位十六进制数取反，版本位和变体位不动，还是合法的 UUID。取消收藏是软删除，再收藏是同一个 id 写一个新版本（`folders` 清空）。
- **两个人同时改同一项放进哪些收藏夹，后写胜出。** `folders` 是整个数组，同一秒两人各放进一个不同的收藏夹，会丢一个。家庭规模下很少见，代价是这一项少在一个收藏夹里，不丢收藏也不丢资料。放进收藏夹时保留这台手机还没同步到的收藏夹 id。
- **不级联：** 删资料或回忆不删收藏，列表跳过找不到的目标，撤销删除后收藏原样回来；删收藏夹不改收藏，里面的 id 留着也无妨，撤销后收藏夹和里面的东西一起回来。
- **全家共用，不是个人的。** 收藏和收藏夹是给爸妈一起整理育儿资料用的，存在家庭的记录里，一起记录的家人都能看到和整理。要做“只有我能看的收藏”得给 `event` 加按人过滤（像 F-137 的证件），这一版不做。
- **权限：** 和喂奶记录一样，viewer 读不到也写不了（服务端按集合校验，`api.test.ts` 有用例），降级时一起清掉。只看回忆的家人是爷爷奶奶这类只看照片的人，资料页本来就没有；时间线上也没有收藏按钮。
- **在 App 里打开：** expo-web-browser 的 Custom Tabs，不用 WebView。比较过：

  | | Custom Tabs（选的） | WebView（react-native-webview） |
  | ---- | ---- | ---- |
  | 跳平台的 App | 浏览器自己处理 `intent://`、`snssdk1128://`、`xhsdiscover://` | 要自己拦这些 scheme，否则白屏报 `ERR_UNKNOWN_URL_SCHEME` |
  | 全屏视频、登录状态 | 浏览器的，用户在 Chrome 里登过的平台不用再登 | 要配全屏，登录状态是 App 自己的一份 |
  | 安全 | 页面的脚本碰不到 App | 和 App 同一个进程，要管 JS 桥和文件访问 |
  | 维护 | 一个 Expo 模块，没有界面 | 一个新的原生视图依赖，跟着 RN 升级 |
  | 代价 | 顶部是浏览器的工具栏，不是 App 的；没有支持 Custom Tabs 的浏览器时退回系统打开 | 界面完全自己画 |

  `createTask: false`：Custom Tab 留在小豆芽的任务里，返回就回到资料列表。工具栏颜色取 `colors.card`、`colors.paper`，跟着主题变。打不开（CI 的 AOSP 模拟器没有浏览器）时交给系统，再不行就复制链接并说明。不抓取、不下载第三方视频，只打开原页面；页面要跳它的 App 就让它跳。
- **不抓 Open Graph（标题和缩略图）。** 想过让服务端抓，没做：抖音和小红书的页面要跑脚本、对服务器请求常给验证页，新加坡的服务器更是这样，四个平台里多半抓不到；分享文字里本来就有标题；任意链接由服务端去请求，要处理重定向每一跳的内网判断、DNS 重绑定、超时和大小，现在的 `assertEndpointAllowed` 只是解析一次 DNS；缩略图如果存第三方地址，抖音的图片链接带签名会过期，还会把家人的 IP 发给平台，存进我们的存储又要算配额。所以资料没有缩略图，列表用来源的小方块。
- **从别的 App 分享进来**（Android）：清单里给 `MainActivity` 加了 `ACTION_SEND` + `text/plain` 的 intent-filter（`app.config.ts` 的 `intentFilters`），本地模块 `modules/share-intent` 取 `EXTRA_TEXT` 和 `EXTRA_SUBJECT`，取过就把 Activity 的 Intent 换成普通启动的，重建时不会再弹一次。App 开着时分享过来的走 `OnNewIntent`，这时 `with-latest-intent` 还没 `setIntent`，模块先存一份。`ShareReceiver` 只挂在登录好的页面下面：打开育儿资料页和添加弹层，链接和标题填好。没有链接时提示；只看回忆的家人提示不能添加。iOS 没有（要 Share Extension），只能粘贴。
- **剪贴板只在点“粘贴链接”时读。** Android 13 起 App 读一次剪贴板系统就提示一次，打开弹层就读会吓到人。弹层打开时只问有没有文字（`hasStringAsync`，不触发提示），有才显示这个按钮。
- **推送、分享页、家人汇总都排除它们**（`isLibraryData`，带上 `at` 也排除，有测试）。导出里有（原样的记录），成长册里没有。
- **服务端要先于新版 App 部署。** 否则这些记录被旧服务端拒绝后标记为已处理，只留在这台手机上，部署后也不会重传，要改一次才会上传。服务端没有迁移：记录本来就是 JSON，没有新表。

## 疫苗本的家庭配置

内置表是地区文件里的数据，永远不改。家庭的配置是一层覆盖：`planSchedule(地区, 出生时间, 配置, 记录)` 算出这个家庭实际的表，页面把它当成地区传给 `vaccineStatuses` 和 `otherVaccineRecords`，算状态、提醒、“其他接种记录”的逻辑只有一份。

**存在 `event` 集合，`type: 'vaccine-plan'`，一剂一条，没有 `at`。** 理由和奶粉配置一样：新集合会让 v0.1.0 启动崩溃、让旧服务端拒绝整批；放在 `event` 里旧版校验不过，保留但不显示；viewer 和喂奶一样读不到，也写不了。`RecordStore` 把它分到 `snapshot.vaccinePlans`，时间线、提示和导出都看不到它。

| 配置 | 字段 | 说明 |
| ---- | ---- | ---- |
| 隐藏一剂 | `vaccineId: 'sg:bcg'`、`hidden: true` | 恢复是写 `hidden: false`，改过的时间还留着 |
| 改一剂的时间 | `vaccineId: 'sg:bcg'`、`plannedAt` | 当地中午的时间戳，提前两周内算到期。`ageLabel` 还是表上的，恢复就回到原样 |
| 自己加的疫苗 | `vaccineId: 'custom:<记录 id>'`、`name`、`plannedAt` 或 `months`（都可以没有） | 打的时候接种记录也写这个 id，所以打过以后留在疫苗本上。移除是软删除，打过的记录回到“其他接种记录” |

**一剂一条而不是整份配置一条：** 整条后写胜出的话，两位家人同时改不同的剂次会互相覆盖。两台手机离线时给同一剂各建了一条，取 `updatedAt` 最新的那条。

**记录永远优先。** 隐藏只对还没打的剂次生效：打过的永远显示已接种，配置不能让接种记录消失或变成未接种。

**换地区：** 内置剂次的配置带地区前缀，换到别的地区时不生效，也不删除，换回来就恢复，疫苗本上有一句话说明还有几项没生效。自己加的疫苗不属于哪个地区，一直显示。其他地区没有内置表，疫苗本就是自己加的这些。

**App 不判断配置是否合理。** 不提示时间太早太晚，也不提示隐藏了常规剂次，这些是诊所的判断；状态文字只写 `计划 日期`，过了也不评价。配置页面都写着“以诊所安排和健康手册为准”。家里给“看情况”的剂次定了日期，那是家里的安排，可以提醒，这时不算 App 在建议打。

**服务端要先于新版 App 部署。** 否则配置被旧服务端拒绝后标记为已处理，只留在这台手机上，部署后也不会重传，要再改一次才会上传。

## 地区和单位

一个地区的全部差异都在 `packages/shared/src/regions/<id>.ts`：疫苗表、来源和版本、免责声明、证件建议、默认单位、纸张。页面只读这些字段，不判断具体是哪个国家。

| 概念 | 属于谁 | 存在哪里 | 缺失时 |
| ---- | ------ | -------- | ------ |
| 地区 | 家庭，只有管理员能改，服务端校验 | `BabyData.region` | 按新加坡，因为只可能来自 v0.1.0。不认识的值按 `OTHER` |
| 单位 | 个人 | `Prefs.units`，只存改过的项 | 跟随家庭的地区 |
| 时区 | 个人，手机启动时写入 | `Prefs.timezone` | 服务端按 `Asia/Singapore`，因为 v0.1.0 不上报 |

**存储永远是公制，**换算只发生在显示和输入。步进器在显示单位的网格上走，保存时显示值没变就保留原来的公制值（`metricToSave`），所以换单位不会让数据漂移。健康阈值只用摄氏度判断。

**接种记录换地区不丢。** `vaccineId` 带地区前缀（`sg:bcg`），没有前缀的当作 `sg:`，自定义疫苗是 `custom:<uuid>`。不在当前地区表里的记录显示在“其他接种记录”，不做跨地区对应，那是医生的判断。

**和旧版本兼容。** 新字段都是可选的。v0.1.0 不认识的字段会忽略并原样保存；旧服务端会丢掉 `Prefs.units`（单位退回地区默认），`BabyData.region` 能保留。推送按收件人的单位写，服务端部署新版后才生效。

### 新增一个国家

1. 读当地官方或权威机构的现行方案。读不到原文就用最好的二手来源，写 `reviewStatus: 'needs-review'`，注释里写明来源，并记到 PROGRESS（`AGENTS.md` 第 8 节）。
2. 复制 `regions/sg.ts` 为 `regions/<id>.ts`，`id` 用大写的 ISO 3166-1 代码，这样系统地区是这个国家的用户建档时会自动选中。疫苗表用 `defineSchedule` 声明，按月龄排序；只针对部分人的剂次写 `kind`，产品二选一的写 `choice`。名字用中文加常用英文缩写，免责声明要包含“以诊所安排和健康手册为准”。
3. 在 `regions/index.ts` 的 `regions` 和 `regionList` 里登记，`OTHER` 保持在最后。
4. 在 `packages/shared/test/regions.test.ts` 里把关键事实钉在读到的原文上。注册表的通用检查会自动覆盖新地区。

不用改页面，也不用迁移数据：选了这个地区的家庭在旧版本上显示为“其他地区”，记录不受影响。
