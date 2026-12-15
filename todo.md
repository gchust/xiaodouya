# 待办

2026-12-15 全仓库代码审查留下的事项。这里只记**还没做**的；做完的写进 [docs/PROGRESS.md](docs/PROGRESS.md)，然后从这里删掉。

行号是审查时 `main`（`9548a9b`）的位置，都是读代码得出的结论，没有在运行时复现过。动手前先确认问题还在。

## 值得做的重构（已决定先不做）

### 1. 本地优先的引导

- **现状：** `apps/mobile/app/index.tsx` 的顺序是登录 → 验证邮箱 → 家庭 → 同步 → 宝宝。记第一条之前必须注册并联网。
- **想法：** 只填宝宝名字和生日就进今天页，邀请家人或第一次同步时再要账号。记录本来就先写本地。
- **要想清楚的：** 没有账号时本地记录归谁、之后登录到已有家庭时怎么合并、小组件和上传队列在没有登录时的行为。

### 2. 串行化所有数据库写入

- **现状：** `apps/mobile/src/data/sqlite.ts:70` 的 `putMany` 用 `withTransactionAsync`，expo-sqlite 的文档写明它不是独占的，别的写入可以插进来。
  - 同步落盘期间用户或小组件改同一条记录：磁盘上可能留下旧版本且标成已同步，App 被杀后这次修改就没了。
  - 插进事务的写入会跟着事务一起回滚，而界面已经报告成功。
  - 退出登录不等进行中的同步（`apps/mobile/src/lib/app.tsx:248-283`）：清库之后剩下的写入和游标还会落盘，下一个账号可能从旧家庭的游标开始、漏掉记录。
- **想法：** `SqliteDb` 里放一个写队列，或者改用 `withExclusiveTransactionAsync` 并让 `put`、`clear`、`setMeta` 都走它；`clearSession` 先等 `engine.running`。

### 3. 被拒绝的记录有完整的状态

- **已经做的：** `family_data_full` 的记录留在发件箱、之后自动再试（F-190）。
- **还没做的：** `too_large`、`invalid`、`forbidden` 仍然标成已处理，只提示一次。
- **“在等记录空间”只记在内存里。** 断网时杀掉 App 重开，退出登录的弹层又会写“建议联网传完后再退出”，要联网同步一次才知道哪些在等（2026-12-15 模拟器走查）。记录不会丢，条数也对，只是提醒不准。把原因落盘就一起解决了。
- **“自动再试”要等下一次同步。** App 一直在前台不操作时没有东西触发同步，过了 10 分钟也不会自己传，要记一条、切回前台或重开。

### 4. 按最近窗口加载

- **现状：** 启动和小组件冷启动都 `SELECT * FROM records`，逐行 `JSON.parse` 加 zod，软删除的记录也在内（`sqlite.ts:38-48`、`store.ts:291-295`）。今天页的统计、喂奶提醒（`app.tsx:384-401`）每次数据变化都扫全部历史。
- **想法：** 启动只读最近 60 天的事件加档案、奶粉、疫苗本，旧数据按带索引的 `at` 分页；统计改成有缓存、只看最近记录的选择器；提醒和小组件刷新做防抖并串行。
- **顺带：** 把 `store.ts`（726 行）拆成记录表、快照投影、同步应用三块；`uploadQueue.ts`（927 行）拆成调度、分片传输、进度，进度更新限频。

### 5. 拆 `apps/server/src/app.ts`

- **现状：** 2,736 行，全在一个 `createApp` 闭包里，辅助函数没法单测，每个 PR 都改同一个文件。
- **切分边界**（文件里的分节注释已经标好）：`http.ts`（`fail`、`parseBody`、限流）、`middleware.ts`（登录和 `requireFamily` / `requireAdmin`）、`routes/` 下的 public、auth、account、feedback、family、media、storage，以及 `sync/` 下的 push、pull、notify。每个模块导出 `(deps) => Hono`。

### 6. 媒体引用改成一张表

- **现状：** 额度核算（`quota.ts:77` 的 `liveReferences`，在家庭锁内）和证件权限（`personalDocuments.ts:125-136`）都靠正则扫全家记录的 JSON。
- **想法：** 写入时维护 `media_refs(record_id, media_id)`，两处都改成查表。

## 审查里发现、还没处理的问题

### 服务端

- **管理员能让任意用户下线。** `app.ts:1540` 删除成员时 `DELETE FROM sessions` 不看成员行是否真的删到了。改成 `DELETE ... RETURNING`，删到了才清登录。（仓库所有者 2026-12-15 认为问题不大，先不修。）
- **同步上传在家庭锁内逐条往返。** `app.ts:1757-1887` 每条 3–4 次查询，最多 500 条，Edge 上只有一个连接。可以用 `id = ANY(...)` 一次查出已有的行，一次 `UPDATE families SET seq = seq + n` 分配一段 seq。
- **`/media/urls` 每个文件新建一个 S3 客户端。** `app.ts:2571-2575`；已有的 `presignDownloads` 没被用上。
- **`/family/export` 一次性返回全部数据**（`app.ts:1385-1462`），没有上限。
- **登录中间件每个请求都 `UPDATE sessions`**（`app.ts:798`）。
- **上传链接在 `complete` 之后还能用一小时**（`app.ts:1226`、`2203`），内容可以被换掉，只校验了大小。
- **`updatedAt` 没有上限**（`schemas.ts:12`）：有写权限的人可以写一个极大的值，让这条记录再也改不了。

### App

- **今天页每次重画都重算全部统计**（`TodayScreen.tsx:122-146`），`BottleFeed` 每点一下加减号都扫一遍全部记录（`recordSheets.tsx:263, 275`）。没有实测。
- **上传进度每个回调都重建全部任务列表**（`uploadQueue.ts:749, 846`）。
- **`enqueue` 逐个保存任务、没有事务**（`uploadQueue.ts:296-301`）：中途被杀会留下没有任务的文件，要到退出登录才清。
- **接口响应没过 zod**（`api.ts:123` 的 `json as T`）；本地存的上传任务也没校验（`sqlite.ts:119`）。
- **没有 RTL 支持、平板是拉伸的手机布局。** 加 RTL 语言或上平板前再做。

### 开源项目的“外包装”

- 没有 `SECURITY.md`，GitHub 的私密漏洞报告没开，隐私政策里的联系方式还是占位符。
- 没有 `CONTRIBUTING`、行为准则、issue 和 PR 模板、更新日志。
- README、`docs/`、注释、CI 报错只有中文；README 没有截图。
- 隐私政策和条款（`docs/legal/`）还是带占位符的草稿。
- WHO 生长数据的许可没有说明：仓库是 MIT，WHO 资料通常是 CC BY-NC-SA 3.0 IGO。需要确认并加 `NOTICE`。
- `release.yml`、`ci.yml` 里的第三方 action 用的是可变标签，没有固定到提交。
- 没有 Renovate 或 Dependabot；`pnpm audit` 没有接进 CI。
- Docker 自托管路径：`deploy/backup.sh` 的备份不加密、只存本地；镜像用浮动标签；没有监控和恢复演练。
