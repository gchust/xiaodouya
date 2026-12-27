# 踩坑记录

已经付出过代价的教训。动手前先扫一眼相关分类；踩了新坑，修完后必须追加到这里。

## 怎么写

只记不显而易见的结论，代码或工具报错已经说清楚的不用记。每条格式：

```
- **一句话结论。** 为什么，或者不这样做会怎样。怎么处理。
```

追加到对应分类的**末尾**，不要重排已有条目，这样并行开发时不容易冲突。结论失效了就直接删掉，不留过时的话。

## 同步和数据

- **一次改很多条记录时，每写一条之前要重新读那一条。** `store.write` 要等落盘，一批写下来中间会让出执行，同步可能在这时把家人的修改或删除带进来。拿开始时读到的整条记录去写，版本比现有的新、又不带删除标记，会盖掉新的内容、把删掉的记录写回来。只改要改的字段，其余用刚读到的（F-202 的“以前的喂奶一起更新”，PR #165 审查时发现）。
- **同步接口必须先读家庭 seq，再查 `seq <= S` 的记录。** 反过来的话，两条语句之间提交的记录会被游标跳过，永远同步不到。这个窗口很小，压测复现不出来，靠 `api.test.ts` 里在语句之间强行插入写入的确定性测试把关。
- **补发服务端版本时要按可读集合过滤。** 否则 viewer 用猜到的 id 提交一次改动，就能读到证件。
- **被服务端拒绝的记录不能在本地标记删除。** 用户写的内容会悄悄消失。保留数据、标记为已处理，有权威版本时由服务端补发覆盖。
- **角色变化后游标已经越过当时读不到的记录。** 升级要归零重新拉取，降级要清掉本地无权查看的集合。
- **迁移里放宽 `ADD COLUMN ... CHECK (...)` 要先知道约束的名字。** 列上写的 CHECK 是 Postgres 自动起名（`表名_列名_check`，F-133 的 `kind` 是 `shares_kind_check`），新迁移只能 `DROP CONSTRAINT` 这个名字再加新的，不能改旧迁移。动手前在已迁移的库上查 `pg_constraint` 确认（F-136 查过），名字猜错的话迁移直接失败，集成测试会先发现。
- **同一个事务里插入的行 `created_at` 都一样。** `now()` 是事务开始的时间，所以 `ORDER BY created_at, id` 对一次提交的几个反馈附件来说就是按随机 uuid 排，不是手机上的顺序（issue 里的“图片 1、图片 2”和用户加的顺序可能不同）。测试里要按内容找，不能按下标比；要保住顺序得另存序号。
- **批量同步要按字节分批，不能只按条数。** 200 条长信就是 12 MB，超过 5 MB 的请求体上限后一直 413，退避重试也没用，后面的记录全被堵住。
- **`looseObject` 校验不挡多余字段。** 一条记录可以塞几 MB 垃圾原样入库，请求体上限挡不住，而数据库是最贵的资源。所以有单条上限和单家总量上限。
- **`hono/body-limit` 默认返回纯文本，不是约定的 JSON 错误。** 要传 `onError`，否则 App 拿不到错误码。
- **请求不设时限，一个卡住的同步会挡住之后所有同步（F-199）。** RN 给 OkHttp 的连接、读、写超时都是 0（`OkHttpClientProvider.createClientBuilder`），expo/fetch 也用它。半开的连接（换网络、熄屏后连接被掐掉，手机不知道）上的请求一直不回来，而 `SyncEngine` 同一时刻只跑一轮，新记录、下拉刷新、回到前台都等着同一个 promise，界面一直写“正在同步”。HTTP/2 下只在 JS 放弃不够：新请求还复用同一条死连接，所以原生层也要读超时和 ping。
- **界面关了，引擎可能还活着（F-199）。** 上传的前台服务 `stopWithTask=false`，从最近任务划掉后进程还在，系统也不一定马上收走进程；`getCoreServices()` 全进程一份。原来 `stop()` 不放弃正在跑的一轮，重新打开 App 的 `start()` 接在卡住的那一轮后面：用户反馈“爸爸要反复关掉重开好几次，妈妈才看得到”。
- **不要在上传之前说“已同步”（F-199）。** 保存的 Toast 原来写“已同步给妈妈”（SPEC 也这么要求），那时只写进了本机。没传上去时记的人以为家人看得到，家人那边一直是旧的。
- **一个网络事件不能把“没连上”改回正常（F-199）。** `setOnline` 原来每个 NetInfo 事件都报一次 `idle`，盖掉刚失败的状态；之后有没传的记录就显示“正在同步”，其实什么都没在跑。
- **失败后自动重试时不能改回“正在同步”（F-199）。** 断网时每次重试都要挂到时限（40 秒）才失败，按引擎的 `syncing` 显示的话，这一行大部分时间写“正在同步”，没传上去只在两次重试之间闪几秒，和修之前卡住时一模一样（模拟器上断两分钟看到的）。`syncFailed`（shared）：失败过、还在退避重试就一直说只在这台手机上；用户点了“立即同步”在等结果，或者网络刚恢复、重新打开 App 后的第一次（引擎清掉了原因）才写正在同步。
- **手动同步不要在正在传的一轮后面再排一轮（F-199）。** 点的时候刚好有一轮自动重试发出去，原来等它失败后再排一轮，两个时限之后才说“还是没连上”，模拟器上点了一分多钟没反应。正在跑的那一轮已经带上了所有没传的，它的结果就是答案；只有放弃了卡住的请求才要重来。
- **后台补传任务在前台也会跑（F-199）。** 每轮失败都排一个 30 秒后的 WorkManager 任务，App 还在前台时它照样起来调 `retryNow()`，把已经传了十几秒的请求当卡住的放弃重来；模拟器上点“立即同步”后一分多钟才有结果，就是被它打断了一次。任务开头看 `AppState.currentState`，在前台就直接结束。
- **“服务端说有更新但同步失败”的循环要有退避。** `/sync/wait` 在游标落后时立刻返回，没有退避就是死循环，会占满 JS 线程，整个 App 卡死。
- **宝宝档案的记录 id 用家庭 id。** 否则换手机的管理员在同步完成前再建一次档，新记录会覆盖全家的出生时间。同时要等第一次同步成功才显示建档页。
- **“第一个宝宝”不能按 `updatedAt` 选，也不能靠第一个宝宝写下的时钟时间。** 旧版 `rebuild()` 取 `updatedAt` 最大的档案，家里有两个宝宝时改一下档案，显示的宝宝就换了。按建档时间排时，第一个宝宝要**不写** `createdAt`（缺失排最前）：它写了一个偏晚的时间、之后加的宝宝时钟偏早，没有 `babyId` 的旧记录就全换了主人（issue #106，ARCHITECTURE“多个宝宝”）。
- **恢复旧备份会让家庭 seq 回退，手机的游标就超前了。** 服务端返回 `Math.max(upperBound, cursor)`，手机看不到家人新写的记录，也不报错，直到 seq 追上游标。协议还没有处理这种情况，目前只在部署文档里要求恢复后全家退出再登录。

- **从旧备份恢复后 seq 会倒退。** 手机游标比服务端还新时，如果不处理就会永远漏掉新记录。服务端发现这种情况要从头发送。
- **Edge Function 上进程内存不能放共享状态。** isolate 随时被回收，也可能同时有多个。事件唤醒和内存限流都只在同一个 isolate 里生效，本地单进程的测试发现不了，要用两个 `createApp` 实例共享一个数据库来测。
- **长轮询要和开始等待时的 seq 比，不能和游标比。** 从旧备份恢复后游标比 seq 大，和游标比的话家人的新写入唤醒不了。
- **字段的缺失值要按写入它的旧版本理解，不能按“没选”理解。** 线上 v0.1.0 的档案没有 `region`，按“其他地区”处理会清空疫苗本，所以缺失是新加坡，只有不认识的值才是其他地区。时区同理：`defaultPrefs` 换成 UTC 后，没存过时区的旧账号会白天静音、半夜推送，服务端要保留 `Asia/Singapore`。
- **保存时不能无条件把显示值换算回公制。** 显示取整后再换算会改掉原值：家人记的 131ml 显示成 4.4oz，只改备注也会变成 130ml。显示值没变就保留原值（`metricToSave`）。
- **只有管理员能改的字段，不能靠拒绝整条记录来保护。** 档案是整条后写胜出，家人换头像时会带上旧地区，拒绝的话换头像会失败，放行的话会盖掉管理员刚改的地区。服务端替换这一个字段。
- **不能给同步加新集合。** v0.1.0 收到不认识的集合时 `collectionSchemas[集合]` 是 undefined，`rebuild` 抛错，而记录已经落盘，之后每次启动都崩。新 App 连旧服务端则整批 400，发件箱卡死。新业务数据放进 `event`、用新的 `type`，v0.1.0 校验不过会保留但不显示。见 ARCHITECTURE 的“奶粉和营养”。
- **`event` 里不是记录的新类型不能带 `at`。** v0.1.0 的横幅和服务端推送只看 `at` 是否在一小时内，文字来自 `describeEvent`，不认识的类型会显示“记录了 undefined”。
- **`looseObject` 只保护读取，不保护保存。** v0.1.0 和之前的 `FeedSheet` 保存时新建对象，未知字段照样丢。新加的字段要按“旧版改一下就没了”来设计，保存时要展开原记录。
- **修改记录不能重新构造对象。** 旧的喂奶修改只写认识的字段，新版本写入的未知字段保存一次就没了。修改要用 `mergeEdit` 放到最新版本上：只改用户动过的字段，弹层开着时家人改的内容也不会被盖掉。
- **放进 `event` 集合的配置，推送那边要明确排除。** 没有 `at` 时 `now - undefined` 是 NaN，刚好过不了“一小时内”的判断，看起来没问题；只要配置带上 `at`，家人就会收到正文是 `undefined` 的推送。要用 `isVaccinePlanData` 判断，不能靠缺字段碰巧过滤。打开 App 时的家人汇总（`summarizeRemote`）同样要过滤，它不限时间，配置会被提示成“记录了 undefined”。新代码读 `event` 集合时都要想到里面不全是记录。
- **`stop()` 不会取消已经发出的同步请求。** 退出登录清空本地之后响应才到的话，记录会被写回 SQLite，还会标记“同步过”，下一个登录的人就看到了上一个人的数据。按会话编号丢弃旧响应。上传队列同理，失败的任务不能再存回去。
- **`RecordStore` 的记录表只能经 `put`、`drop`、`reset` 改。** 快照是增量更新的（issue #111），直接 `this.records.set` 不会记进“变过的记录”，界面不更新，要等别的记录变了才一起出现。快照里的数组会跨多次写入一直用下去，页面拿到后不能原地 `sort`、`splice`，要先复制。
- **`store.write` 必须校验。** `rebuild` 会跳过校验不过的记录，不校验的话它存得下、看不见、服务端也不收。改已有记录时更糟：原来的内容也跟着消失。一条回忆 105 张照片就走到过这里：弹层正常关闭，时间线是空的，文件还在后台上传。
- **不要把翻译后的文字写进记录。** 不填标题的信以前存成“无题”，英文下就会存成 “Untitled”，中文的家人看到的是英文。显示时才补的默认值就存空字符串（v0.1.0 也按空标题显示“无题”）。内置疫苗写 `recordName`（中文原名），显示时按 id 换语言，否则换一种语言记的剂次对不上名字。
- **按时间倒序翻页，游标不能是 JS 的 `Date`。** Postgres 的时间戳到微秒，`Date` 只到毫秒，同一毫秒里的几条会被漏掉或重复。「收到的反馈」的游标是 `floor(extract(epoch …) * 1000000)` 的微秒数加 id，`feedback-viewer.test.ts` 把三条改成同一个时间点来测。
- **删除不校验内容，删除标记里可能带着整条私人数据。** `/v1/sync` 对 `deleted: true` 的改动原样存 `change.data`，再原样发给全家。离线建好私人证件又删掉，第一次同步上去的就是一条带证件号的删除标记（F-137 的测试先在这里红过）。按人过滤时要从原始数据读 `owner`（`rawDocumentOwner`），不能只看校验后的数据。
- **按人过滤同步不能直接跳过行。** 跳过后游标照样走过去，之后再给这个人看（选中、回到家庭）时他收不到；之前看过的人也收不到“不再给你看”，手机上的缓存一直在。看不到的发一个没有内容的删除标记，能看的范围变了就给记录换新 seq（F-137 的 `resequenceOwned`）。
- **私人文件的权限要看“同一个人的”证件。** 只看“有没有一条我能看的证件引用了这个文件”时，看过的人把文件 id 抄进自己的证件再分享给第三个人，第三个人就能取到原主人的文件。比较 `media.owner_id` 和证件的 `owner_id`。
- **旧服务端会悄悄丢掉请求里不认识的字段，隐私选项就这样没了。** zod 的 `z.object` 默认去掉多余的键，新 App 带着“不显示名字”去旧服务端建链接，照样 201、页面照样是真实名字。和隐私有关的新选项要让服务端在 `/v1/config` 声明（F-137 的 `personalDocuments`、F-141 的 `shareDisplay`），App 问到才显示开关，确定不支持时说明这一次的后果。
- **旧版 App 写偏好会抹掉它不认识的项。** `PUT /v1/me/prefs` 是整份替换，而旧 App 解析 `/v1/me` 时已经丢掉了新字段。分享设置（F-141）放在偏好里，一台旧手机改个提醒开关就会把称呼清掉、下次分享又是真实名字，所以服务端在请求没带 `share` 时保留库里原来的（`share-settings.test.ts` 有一条）。以后往偏好里加要紧的项，也要这样处理。
- **给喂奶加一种没有奶量的方式（亲喂）时，所有读 `feed.ml` 的地方都要过一遍。** 沿用上一次的奶量取的是最新一条，亲喂的 0 会变成下次瓶喂的默认值，小工具的一键记喂奶也会变成“选奶量”；分享页 `pickEventForShare` 只发 `ml`，对方看到“喂奶 0ml”；小工具的“上次喂奶”和按钮的奶量原来是同一个值，要拆开（F-144 的 `quickFeedAmount`）。`grep -n "\.ml\b"` 能找全。
- **服务端返回什么错误，旧版 App 的同步都只显示“离线”。** `SyncEngine.runOnce` 把所有失败当成网络问题、退避重试，`message` 不会出现在界面上。要让旧版的人知道该更新，只能靠 `/v1/app/update` 回答 `required: true`（v0.4.0 起每次打开都提示），所以 F-164 挡住旧版时两处一起改。挡住之后长轮询也要跟着改：`/sync/wait` 照常回答“有新内容”的话，旧版会立刻同步、失败、歇 5 秒再来，一直转。
- **删除标记的 `data` 不能是 `null`。** `/v1/sync` 对 `data` 是 `null` 或 `undefined` 的改动一律回 `invalid`，删除也一样，测试里的删除标记要写 `{}` 或原来的内容（F-164 的测试先在这里红过一次，以为是自己的规则拒的）。
- **新的记录类型不能发给已经部署的分享页。** 分享页按 `z.array(EventData)` 解析整个响应，收到一条不认识的类型整页打不开，而分享页和服务端是分开部署的。加 `EventData` 类型时先决定分享页要不要它：不要就在 `shareEventGroup` 返回 null（吸奶，F-162）；要的话先部署能认它的分享页，再让服务端发。同理，v0.1.0 的家人横幅不校验类型，带 `at` 的新记录类型会显示“记录了 undefined”，这只能写进兼容说明，改不了。
- **有几个宝宝后，在快照的列表里找不到不等于记录删了。** 属于宝宝的列表只有当前宝宝的（F-166），按文件 id 反查记录、按 id 找回忆的地方要想清楚该看哪一份：上传页按“找不到就是记录删了”处理，看过滤后的列表会把另一个宝宝的文件当成没人要的，所以它看 `snapshot.all` 和所有宝宝的头像。新代码要“全家的”就读 `snapshot.all`。
- **点一个存一个的地方，写失败不能吞掉。** 换尿布记好后的细节（F-200）每选一项就写一次，最初写成 `.catch(() => {})`：本机数据库写失败时界面照样显示“已记好 · 两泡”，`完成` 照样收起弹层说已记录（PR #162 的评审指出来的）。`RecordStore.write` 是先改内存再等落盘，所以界面上看着是存上了，重启 App 才发现没有。自动保存要记住“最近一次没写上”，在界面上说出来，下一次把完整的内容连同没写上的字段再写一次（`lib/autosave.ts`）；关掉之前先问。

## 账号和登录

- **401 只代表要重新登录，不代表要清数据。** 本地可能有未同步的记录。只有换人或换家庭才清，主动退出才全清。
- **只认服务端返回的 `unauthenticated`。** 公共 Wi-Fi 的登录页和代理也可能返回 401。
- **处理 401 前要确认令牌还是发请求时那个。** 否则旧请求的响应晚到，会踢掉刚登录的新会话。
- **`X-Forwarded-For` 的第一段不一定可信。** Caddy 会覆盖它，别的网关可能只是追加，换着填就能绕过按来源的限流。所以默认取最后一段（`CLIENT_IP_POSITION`），同一个邮箱还有一条不看来源的总量限制。
- **取不到来源时不能用同一个值当限流的键。** 比如都算 `local`，或者最后一段其实是网关的内网地址：一个人注册就挡住了全部用户。这种情况要跳过按来源的限制，由不看来源的总量限制兜底。公网地址的网关测不出来，所以部署后要照 `DEPLOYMENT.md` 从两个网络试一次。
- **线上有旧版 APK 时，服务端不能因为新步骤拒绝旧接口。** 邮箱验证原来在建家庭和接受邀请时返回 403，v0.1.0 没有验证页，用户就被锁在外面了。新步骤放在新版 App 里引导，服务端只增不拒。
- **响应内容一样不等于查不出邮箱是否存在。** 发信的 HTTP 调用和登录时的 scrypt 都能从响应时间看出来。查账号和发信放到响应之后，邮箱不存在时也算一遍哈希。
- **Supabase 不设置 `NODE_ENV`。** 靠它拦 `MAIL_PROVIDER=log` 的话，函数上验证码会进云端日志。`edge.ts` 把它写死成 `production`。

## 上传和存储

- **R2 预签名链接不能用于自定义域名。** 只能走 `<account>.r2.cloudflarestorage.com`。私有文件不要拼 CDN 域名。
- **SigV4 签名包含 Host。** 给手机的预签名链接必须用手机能访问的地址生成（`S3_PUBLIC_ENDPOINT`），不能用容器内部地址。
- **R2 的 APAC 只是位置提示。** 不保证数据在新加坡，界面和文档不要这样写。
- **一个文件传不上去不能挡住后面的文件。** 失败的先跳过，这一轮结束后再退避重试；存储持续报错要有次数上限。
- **退出登录的警告要同时算记录和上传队列。** 记录都同步了不代表视频也传了。
- **SeaweedFS 写入时会自动建 Bucket，R2 和 S3 不会。** “Bucket 不存在”在本地测不出来，要测错误翻译函数。
- **内网地址判断不能用字符串。** `::ffff:7f00:1` 就是 127.0.0.1，用 `net.BlockList`。
- **Expo 会自动应用一批“老插件”，不写也生效。** 只是装上 `expo-media-library`，prebuild 就会声明 `READ_MEDIA_IMAGES`、`READ_MEDIA_VIDEO`、`READ_MEDIA_AUDIO`，上架 Google Play 要单独申报。必须在 `plugins` 里显式写 `granularPermissions: []`，库清单自带的 `READ_MEDIA_VISUAL_USER_SELECTED` 还要用 `blockedPermissions` 去掉。加原生依赖后要 prebuild 看一眼清单。
- **`saveToLibraryAsync` 靠文件名判断类型和扩展名。** 没有扩展名直接报错，所以上传队列里的 `<id>-original` 不能直接交给它。文件名有中文或 `+`、`,` 时，Android 的 `getFileExtensionFromUrl` 取不到扩展名，视频会被当成类型未知的图片，要先编码（见 `galleryUri`）。
- **expo-file-system 不能往 `createFile` 建好的 SAF 文档里 `copy`。** 不带 `overwrite` 报已存在，带了会先删掉文档再写，写不进去。只能 `copy` 到文件夹，用源文件的名字，重名时报 `Destination already exists`，要自己换名字再试。
- **`expo-intent-launcher` 拿不到 `ACTION_CREATE_DOCUMENT` 返回的地址。** 它返回的 `data` 是 `Intent.toString()`，不是 URI，所以“另存为”对话框走不通，只能用文件夹选择器。Android 11 起这个选择器不让选“下载”根目录和存储根目录，要在里面新建文件夹或选别的目录。
- **预签名 PUT 默认不限大小。** 只在 `complete` 时校验的话，拿到链接的人校验后还能用同一个链接覆盖成大文件，放弃 `complete` 也能占满存储。要把 `content-length` 签进去。R2 文档只提到签 `Content-Type`，所以上线前要用 `cli check-upload-size` 对真实存储跑一次。
- **媒体的 `created_at` 不能当作预留时间。** 上传重试时不会更新它，重试中的文件会被当成放弃、配额不算、对象被清理。要单独的 `reserved_at`，每次申请链接时刷新。
- **删除文件前要以记录为准再核对一遍，而且要持有同步用的那把锁。** 同一个文件可能被别的记录引用，同一批同步里也可能一删一引用。标记只是索引，不能当依据。
- **定时清理不要碰用户自己的 Bucket。** 那里的文件不花平台的钱，密钥也可能早就失效了，失败还会一直重试。唯一的例外是账号删除留下的队列：主人要求删除。这部分要真实的 `APP_SECRET`，没有时留在队列里，不算失败也不计次数。
- **定时任务的 `storageConfig()` 用的是假的 `APP_SECRET`。** 拿它解密家庭自带存储的快照一定失败，还会把重试次数白白耗掉。所以没有真实密钥时不认领这些记录。另外 GitHub 上没设置的 Secret 展开成空字符串，不能盖掉假值，否则配置校验失败，整个任务都跑不了。
- **已经上线后才加配额，要让超额的家庭什么都不丢。** 配额只拦新上传，不拦读、同步和删除，清理也不看配额。
- **开发 SeaweedFS 的卷位用满后，写入新 Bucket 返回 500。** 它给每个 Bucket 单独分卷，`-volume.max=20` 用完就报 `No writable volume`，已有的 Bucket 不受影响。看起来像预签名出错，先看 S3 容器的日志。
- **一天里跑很多轮服务端测试，也会把开发 SeaweedFS 写到已有的 Bucket 都 500。** 2026-12-15 两个会话各跑了十几轮 `pnpm test:server`，之后 `xiaodouya-dev` 这个已有的 Bucket 也写不进去：S3 容器日志是 `failed to find writable volumes for collection:xiaodouya-dev` 和 `create 7 volume, created 0: Not enough data nodes found`，磁盘只用了 30%，数据目录 7 GB、20 个卷位全占着。测试里的现象是 117 条失败，都是 `PUT 失败：500` 或 `expected 500 to be 200`，和代码无关。处理办法和磁盘满时一样：不动共用的容器，自己起一个（命令见“测试方法”里磁盘满的那一条），用 `TEST_S3_ENDPOINT` 重跑；`cloud-backup.test.ts` 写死了 59000，这时它的 6 条仍然失败（5 条是上传 500，“不确认就不恢复”是前面没恢复成导致的 `relation "families" does not exist`）。
- **开发 SeaweedFS 满了不用删数据卷，先回收。** 上一条那次（2026-12-15）20 个卷位是这样占的：默认集合 7 个、`xiaodouya-dev` 7 个（7.5 GB，其中 1.8 GB 是已删除没回收的）、一个 0 个文件的空 Bucket `no-such-bucket-xyz` 占了 6 个（SeaweedFS 写入时自动建 Bucket，每个 Bucket 先占一批卷位；仓库里搜不到这个名字，不知道是哪次手动试出来的）。在容器里跑 `weed shell`：`lock`、`collection.delete -collection <空的那个> -apply`、`volume.vacuum -garbageThreshold 0.1`、`unlock`，之后上传恢复（`api.test.ts`“文件上传”11 条通过），开发数据没有动。先用 `collection.list` 看每个集合的 `fileCount`，只删 0 个文件的。
- **账号删了，预签名上传链接还有效。** 手机上的上传可能在删除之后才到达，文件就永远留在存储里了。没传完的文件要等链接过期后再删一次。
- **删除文件时存储配置已经没了。** `storage_configs` 随家庭级联删除，队列要带着配置的快照（Secret 仍是加密的）。删除也会连接用户填的地址，同样要过 SSRF 检查。
- **缓存目录里也有用户的文件。** 打开过的证件（`open-*`）、成长册、导出文件和系统选择器的副本都在 `Paths.cache`，只清 `uploads/` 和图片缓存的话，退出后还留在手机上。
- **RN 的 `fetch` 在 Android 上自带磁盘缓存，接口响应会原样落盘（F-135）。** `NetworkingModule` 用 `OkHttpClientProvider.createClient(context)`，带 10 MB 的 `cache/http-cache`。OkHttp 是私有缓存，带 `Authorization` 的请求照样存，只要是 GET 200、请求和响应都没有 `no-store`。2026-11-05 模拟器上里面有 `/v1/me` 的完整响应（邮箱、用户和家庭 id、家庭名、成员称呼、时区）和十几条 `/v1/sync/wait`，退出登录后都还在。令牌不在里面（`.0` 文件只记 `Vary` 用到的请求头）。响应从没被读出来过（没有 `max-age`、`ETag`，每次回源），所以不能靠“App 没用到它”判断它不存在。expo-file-system 和 expo-image 用的是 `createClient()` / `createClientBuilder()`，不带缓存。现在服务端所有响应 `no-store`、App 请求也带 `no-store`、启动和退出时删目录，三层任何一层在都不会留下。
- **OkHttp 打开着缓存目录时整个删掉，它不会察觉。** 日志文件的句柄还开着，按 DiskLruCache 的写法，之后写进来的条目不会记进新目录的日志，它自己也不会再删（推断，没有专门复现）。模拟器上看到的是每次冷启动后 OkHttp 重建一个 36 字节、只有文件头的 `journal`。所以 `clearHttpCache` 每次启动都删，而不是只删一次；两边都 `no-store` 后本来也不会再写。
- **选择器打开时进程被杀，选择结果找不回来。** `expo-modules-core` 只在 `onHostDestroy` 保存发起过的请求，进程被直接杀掉时没保存，新进程收到结果后 `dispatchResult` 对不上就丢弃。`getPendingResultAsync` 只对“Activity 被销毁、进程还在”有用。现象是点“添加”后 App 冷启动、选的图全没了，没有 `FATAL`，用户看到的就是闪退。要真正找回得改原生层，现在只提示用户再选一次。
- **不要把 `selectionLimit` 当上限用。** `parseResult` 里有 `it.take(selectionLimit)`：没有原生上限的回退选择器上，多选的图会被悄悄截掉。在 JS 里合并并提示数量（`mergePicked`）。传 0 表示不限，也是个坑。
- **保存时不要同步做缩略图。** `manipulate(uri)` 不带尺寸会整张解码，12 MP 要 48 MB，108 MP 要 430 MB，100 张要等两分钟，这期间记录还没写，被杀就什么都没有。文件挪进 App（同分区是 rename，瞬间完成）就写记录，缩略图放进持久化队列逐张做，并带 `maxWidth`、`maxHeight`。
- **图片在原生内存里，JS 的垃圾回收感觉不到。** `ImageManipulator` 的 context 和 image 用完要 `release()`。
- **S3 签名链接的路径就是 object key。** 我们的 key 带家庭 id，所以公开页面的文件链接里一定有家庭 id 和存储地址，这和“响应不含家庭 id”冲突。测试只能查链接以外的字段，并如实写进文档和隐私政策。要去掉得改对象路径或代理文件。
- **公开页面不能用存储配置的 `publicBaseUrl`。** App 的 `/media/urls` 对回忆走这个公开地址，它不会过期，撤销链接后还能一直打开。分享页一律签名。
- **从页面上拿掉正在放的 `<audio>`、`<video>`，浏览器里还会接着放。** 分享页点开一条回忆是一层，关掉时只 `remove()` 的话录音还在响，对方找不到地方停。拿掉之前先对里面的媒体元素逐个 `pause()`（`momentView.ts`，有单元测试）。
- **`IntersectionObserver` 只在进出视野时回调。** 时间线加载完一页后底部还在视野里（一页太短、整页是空的回忆），不会再回调，页面就停在“加载更多”。每次加载完重新 `observe` 一次，它会马上按当前状态回调。
- **`hasThumb: true` 不代表缩略图已经有了。** 缩略图是后来生成的，也可能做不出来。取缩略图的地方都要能退回原图，成长册以前就是直接跳过，照片会从册子里消失。
- **缩略图的 `resize({ width })` 会把小图放大。** F-131 之前，64×64 的证件样例传上去的缩略图是 720×720，真实的证件照也一律是宽 720，看得清证件号。要“不超过某个长边、小的不放大”，只在 `manipulate(uri, { maxWidth, maxHeight })` 解码时限制，不再 `resize`（预览和证件缩略图都这样做）。
- **证件的卡片不能退回原图。** `MediaImage` 取不到缩略图时会取原图的签名链接，对证件就是把全尺寸的证件照下载到不在指纹锁后面的资料页。证件卡片用 `thumbOnly`，拿不到就显示类型标记。
- **R2 的预签名文档只列了 GET、HEAD、PUT、DELETE，没提 UploadPart。** S3 兼容表把 UploadPart 列为支持，两页合起来没有说预签名的 UploadPart 一定能用。所以真实存储要跑 `cli check-multipart`，不通过就 `S3_MULTIPART_ENABLED=false`，App 退回单个 PUT。
- **完成分片之前要核对每片的大小，不能只看片数。** `S3_BIND_UPLOAD_SIZE=false` 时一片可以传任意大小，HEAD 只看合并后的总大小，错的片加上错的片可能正好相等。大小不对的片算没传，重传同一个片号会覆盖。
- **expo-file-system 上传的超时写死 60 秒，进度数的是写进 socket 的字节。** 模拟器的网络栈能缓存好几 MB，进度先冲到 8 MB，然后 OkHttp 等响应，慢网下 60 秒内发不完就超时重传。不能配置。这也是分片不能太大的原因之一。真实手机的缓存通常小得多，没有在真机上量过。
- **模拟器的 `network speed` 对到宿主机 S3 的流量不起作用。** 想慢下来要在宿主机上放一个限速的 TCP 转发，`S3_PUBLIC_ENDPOINT` 指向它（SigV4 看 Host 头，转发不改它）。
- **会一起看的几个状态不要隔着 await 改。** 任务从队列拿掉和“传完数加一”中间隔着写 SQLite，每秒一次的刷新正好落在中间时，界面看到任务没了、传完数是 0，就当成全取消了，不说“文件都上传好了”。CI 上慢才碰到，流程 14a 等满 60 秒失败。
- **取消上传时的响应可能晚于取消。** `finish` 和 catch 都要先确认任务还在队列里，否则取消后完成的响应会通知“传好了”，失败的响应会把任务写回数据库，重试时复活。
- **系统选择器给的照片可能还带着 GPS。** 模拟器（API 35）上用真实的系统照片选择器，App 没有 `ACCESS_MEDIA_LOCATION`，传上去的原图 EXIF 和 GPS 都还在。不能指望系统抹掉，发给外人的只能是重新编码过的文件。真机没有验证。
- **Android 重新编码的 JPEG 里也有 APP 段，但不是元数据。** Skia 会写一段 `ICC_PROFILE`（APP2）。查“有没有元数据”时要放过它，否则所有预览都被判成带元数据。
- **待删除队列对没传完的对象会多记一条延后的删除。** 预签名链接还有效，手机的上传可能晚到，所以 `pending` 的对象一小时后再删一次。任何会**复用同一个 object key** 的路径（反馈草稿被清掉后手机用同一个 id 重发）都要先撤掉队列里这个 key，否则新传上去的文件会被那条延后的删除删掉（`feedback.test.ts` 有用例，去掉撤销那一行就失败）。
- **服务端改写已有的对象，要拿着家庭锁、核对 `media` 行之后再 PUT。** 定时清理是先删对象、再删记录（拿着家庭锁）。只锁 `media` 行的话，清理可能在我们读完之后删掉对象，我们再 PUT 就把它写了回来，记录随后被删，存储里多出一个没人管的证件文件。`cli shrink-document-thumbs`（F-134）按“先家庭后文件”的顺序加锁，和同步、清理一致。
- **jpeg-js 解码时不管 EXIF 方向。** 从原图（带 Orientation）缩出来是转过的，重新编码又把 EXIF 去掉，方向就彻底丢了。服务端缩图只从 App 做好的缩略图缩（方向已经在像素里），方向不是 1 的跳过。
- **服务端改了对象，看过的手机上还是旧的。** App 的 expo-image 缓存键是 `<文件 id>/<变体>`，不看内容，所以 F-134 缩小证件缩略图后，看过那张证件的手机继续显示缓存里的 720，直到退出登录或缓存被回收。要让手机马上换，只能换文件 id 或变体名。

## 健康内容

- **睡眠中的提示不能盖住“偏少”的提醒。** 先判断风险，再显示其他内容。忘记结束的睡眠也不能当真。
- **网页上的医学来源经常读不到。** NICE 和 MOH PDF 在这个环境下返回 403 或连接失败。读不到原文就在注释和 PROGRESS 里写明“二手来源，需复核”，不要写成已核实。
- **中美的官方表有能读到的地址。** ndcpa.gov.cn、news.cn、moh.gov.sg 在这台机器上 TLS 被断开，cdc.gov 返回 403。但 chinacdc.cn 有国家免疫程序的 PDF，`aap.org/immunizationschedule` 跳转到可下载的 PDF，新华社的报道能从 web.archive.org 读。搜索摘要互相矛盾，不能当依据。
- **PDF 的免疫表要转成图片看。** `pdftotext` 排出来的列是错位的，AAP 表里跨几列的色块（比如乙肝第 3 剂的 6–18 个月）在文字里看不出范围。
- **表单问的数字要是罐身上印着的，不能让人自己换算。** 奶粉表单原来问“每 100 ml 冲好的奶用多少克粉”，罐身上没有这个数，只有“30 ml 水兑 1 平匙”。仓库所有者把 30 填了进去，蛋白质算成参考量的 314%、铁 32 倍，而表单只拦 0 和大于 100。F-202 起表单问水量、勺数、每勺克数，当场写出冲出来是多少，明显不像婴儿奶的不让保存。“每 100 g / 每 100 ml”切换时数值原样留着也是同一类问题（10.6 g 蛋白质被当成每 100 ml），现在由同一个检查拦下。健康相关的输入都要有“这个数像不像话”的检查，不能只查是不是数字。
- **奶粉勺不是统一的。** 每个牌子、同一个牌子不同系列的勺子都不一样大，罐身会印“每平匙约 x 克”。没读到就空着，不能拿别的牌子的数代替，也不能凭印象写（F-202 时搜过合生元派星 1 段的每勺克数，没有可靠来源）。
- **奶粉标签要看清是哪种形态。** 同一个牌子粉和即饮液的数值不一样（Similac 360 的脂肪 5.6 和 5.4），Abbott 的页面把两种放在一起，抓取到的数字分不清是哪种。不能确认就只带名字。每 100 g 粉也不能拿“多少水加几勺”换算：水量不等于冲好的奶量，Enfamil 标签就写了每勺多出 6 ml。
- **NIH ODS 和 canada.ca 在这台机器上直连不了，Internet Archive 的副本能读。** ods.od.nih.gov 返回 403，canada.ca 连接时断时续。`curl https://web.archive.org/web/2025/<原地址>` 能拿到，WebFetch 不能访问 archive.org。中国营养学会 DRIs 2023 是出版物，WS/T 578 的 PDF（whcdc.org）TLS 被断开，存档里也没有。合生元官网的页面只有宣传图，图片 CDN 返回 403。
- **奶粉注册号的汇总站不是总局。** 搜索（尤其是 AI 搜索）会给出 nznewmilk.com.cn 这类站点，页面有完整的每 100 g 数值，标注“整理自总局公开信息”，但自己写明不是总局网站，也没有原图。总局的特殊食品信息查询平台（tsspxx.gsxt.gov.cn）在这台机器上返回 502 或连不上，核对不了。派星 1 段的数值是仓库所有者指定采用这个站后才加的（F-123），别的品牌不能照此默认可用。还要看清产品名：同一个牌子有“派星”“派星天护”“派星爱斯时光”几条线，注册号对的是哪一条、是不是“新版”（京东上的派星 1 段新版写着 6 重 HMO，汇总站给 YP20235061 列的成分里没有 HMO）都要对上。
- **°F 换成摄氏度要留两位小数。** 只留一位时 99.2°F 回来变成 99.1°F，步进器的值和存下来的对不上。100.4°F 也要正好等于 38℃，否则发烧提示不会出现，`units.test.ts` 把这个边界钉住了。
- **能补记之后，记录的时间不再说明它是什么时候记的。** “最早一条很久以前”曾被当成“已经记满一天”，第一天用的家庭补一条旧疫苗就被提示喂奶偏少；几个月前的喂奶也会被学成现在的间隔。判断数据够不够时要看最近的日常记录，不能只看最早或最多。
- **chinacdc.cn 的 PDF 不是一直能读。** 2026-11-02 再读返回 445，上次（F-90）能读。读不到就不重试、不绕过，只用文件里已有的缩写和通用名，写明待复核。AAP 的 PDF 这次能读，`pdftotext -layout` 能看到 Table 1 的术语。
- **翻译健康文案时用同一组输入比较两种语言的数字。** 把 “3 个月以下” 译错成 “under 6 months” 不会报错，`i18n-content.test.ts` 抽出句子里的数字比较才能发现。
- **chinacdc.cn 的 PDF 用 curl 返回 445 时，WebFetch 还能拿到。** WebFetch 读不出 PDF 正文，但会把原文件存进 tool-results，`pdftotext -layout` 就能看（2026-11-04 读了 2026 年版免疫程序和 2026—2027 流感指南）。已经失效的旧链接（2016 年的 EV71 指南返回 404）用 `curl https://web.archive.org/web/2020/<原地址>` 能读到。疫苗说明书没有找到能读的官方来源，宣传单之类的资料要写明待复核。
- **原型的红色和赤陶色写成字，对比度不到 WCAG AA。** 发烧提示的 `danger` `#b8645e` 写在纸色上只有 3.72:1，`accent` 当小字链接 3.27:1，白字压在 `accent` 按钮上 3.67:1，`muted` 写在 `sand` 提示卡上 3.96:1。半夜调暗屏幕时最先看不清的就是这些。F-142 起文字用 `dangerText`、`warnText`、`accentText`，按钮用 `*Fill`，`apps/mobile/test/themes.test.ts` 对每套主题的浅色和深色都算一遍；原来的值放进这个测试有 21 条不过。对比度够了还不够：发烧（≥38℃）的红和偏高（37.5–38℃）的赤陶在同一个体温弹层里交替出现，原来两者的 CIE76 色差只有 12，看起来是同一个颜色，深色版一开始也只有 12。现在测试要求至少 20，红改成 `#c4483f`。
- **WHO 生长标准的 LMS 不能只用按月（或按周）的节点插值。** 新生儿体重头几天先降后升，第 0 周到第 1 周之间线性插值，第 1–2 天的 P50 比 WHO 按天的表高 1.5–2%，百分位差好几个点。前 13 周用 expanded tables（按天）的 LMS，之后按月插值，和按天的表比误差不到 0.4%（F-148，`scripts/who-growth.py`）。另外 WHO 的身长表在 24 个月（730.5 天）分卧位和立位两段，差约 0.7 cm，不能跨段插值；月换天用 30.4375。who.int 和 cdn.who.int 在这台机器上能直接下载 Excel。

## React Native 和 Expo

- **放在能滚动的弹层里的输入框，文字不能居中。** Android 上 `textAlign: 'center'` 的单行 `TextInput` 会吃掉从它上面开始的竖向滑动，手指正好落在框上时整个弹层滚不动；左对齐的不会（F-202 在模拟器上用 `adb shell input swipe` 对比过：同一个弹层里，从居中的输入框上开始滑不动，从旁边或从左对齐的输入框上开始能滑）。Maestro 的 `scrollUntilVisible` 从屏幕正中开始滑，输入框正好在正中时表现为一直滚不到目标。步进器里居中的数字框（`NumberEntry`）所在的弹层不需要滚动，所以没暴露。
- **Kotlin 的块注释可以嵌套。** 注释里写 `text/*`，`/*` 会开一层新的注释，整个文件报 `Unclosed comment`。本地没有构建，推上去 CI 才发现（F-143）。注释里写 MIME 通配符要换个说法。
- **React Native 的 `URL` 不是 WHATWG 的。** 它是 `Libraries/Blob/URL.js` 里的几条正则：`new URL('not a url')` 不抛错，`protocol` 不转小写，`hostname` 按字符串截。`packages/shared` 的校验在手机和服务端各跑一遍，用 `URL` 判断的话同一条记录可能手机上合法、服务端拒收，卡在手机上。F-143 的资料链接改用自己的一条正则（`parseWebUrl`），两边结果一样。
- **换行布局里，子元素全是绝对定位时，`aspectRatio` 算出的高度是 0。** 照片墙因此显示“1 项”却一片空白，也没有任何报错。给格子明确的宽和高。
- **截图存了就要打开看。** 照片墙这个 Bug 的截图一直在，是 E2E 失败后才发现的。
- **打开弹层时要收起 Toast。** Toast 显示在弹层之上，会盖住底部按钮。
- **`StyleSheet.absoluteFillObject` 在 RN 0.88 已移除。** 用 `absoluteFill` 或写明四个方向。
- **自定义 Tab 栏的类型从 `expo-router/js-tabs` 导入。** expo-router 58 自带 react-navigation，props 是 `emitter` 和 `navigateToTab`，不是 `navigation`。
- **App 里的深浅只管得了 JS 画的界面。** 系统的日期和时间选择框、`Alert` 是原生画的，只看原生层的深浅：F-142 只改了 JS 的配色，手机浅色、App 固定深色时，喂奶弹层点 `更早` 弹出一整块白色的选择框（issue #105）。F-161 用 `Appearance.setColorScheme` 把原生层也固定住（Android 上是 AppCompat 的夜间模式，MainActivity 自己处理 `uiMode`，不重建界面）。代价是固定期间 `Appearance.getColorScheme()` 读到的是固定的值，读不到手机自己的深浅；改回 `unspecified` 后，原生层要过一会儿才发 `appearanceChanged`，JS 当场读到的还是旧值。所以手机的深浅在固定前记下来，撤掉固定后几秒内的变化在前台也跟上（`src/lib/themePref.ts`，`test/themePref.test.ts`）。**冷启动时模块加载那次固定在 Android 上不生效**：界面是深色，系统的时刻选择框还是浅色（CI run 43447461501 流程 18b 杀掉 App 再打开后的截图，本机两个方向都复现）；原因没查清。界面出来后再设一次才行，而原生层记着同一个值时再设一次什么都不做，所以先设 `unspecified` 再设回固定的值（`reapplyNativeScheme`，本机两个方向冷启动都看过截图）。三键导航的导航栏又是另一回事：RN 的 `enableEdgeToEdge` 只在 Activity 创建时按当时的配置定一次半透明底和按钮的深浅，之后夜间模式怎么变都不跟，要用 `expo-navigation-bar` 的 `NavigationBar` 按 App 的深浅设。输入法键盘归输入法管，App 改不了。
- **深色模式下要看系统画的小部件和黑底页面，不只看页面本身。** issue #105 逐页走查时页面都对，漏的是两处：Android 下拉刷新的圆盘默认是近白的（`SwipeRefreshLayout` 的固定颜色，不跟夜间模式），`RefreshControl` 不写 `progressBackgroundColor` 时深色的今天页一拉就是一块亮斑；全屏查看器整页是黑底，里面却用了主题的 `paper`（视频加载的转圈）和 `accentLight`（`已是封面` 的圆点），这两个令牌在深色下是深色，黑底上看不见，浅色下又看不出问题。`scripts/check-colors.mjs` 现在拦这两种写法。
- **不要在记录后直接请求系统权限。** 系统弹窗会盖住 Toast 和撤销，用户拒绝后下一次又会弹。用页面上的提示卡，由用户自己点开。
- **字体子集只有 GB2312 加一张名字用字表。** 表外的生僻字仍然回退到系统字体，和衬线标题放在一起字形不一样。要加字就改 `scripts/subset-fonts.py` 的 `NAME_CHARS` 再重新生成，并看 E2E 的 `e2e-05-rare-name` 截图。玥、喆已经在表里，这张截图现在看的是表内的字，不是回退。
- **expo-file-system 的 `copy`、`move`、`write` 是异步的，必须 await。** 同名的 `delete`、`create` 却是同步的，TypeScript 也不报错。漏写之后读到的大小是 0，所有上传都被服务端拒绝。只有在模拟器上真正跑才发现。
- **RN 的定时器在 App 暂停后不走，而 fetch 要靠它。** `JavaTimerManager` 在 `onHostPause` 后停掉，只有 Headless JS 任务在跑时例外；whatwg-fetch 收到响应后 `setTimeout(0)` 才 resolve，所以后台的 fetch 请求发得出去、响应也到了，Promise 却一直不结束，没有任何报错。后台要继续跑 JS 就要挂一个 Headless 任务。
- **Activity 销毁时 React 界面会卸载，JS 和进程还在。** `ReactDelegate.onHostDestroy` 调 `unloadApp`，所有 effect 的清理都会跑，再打开时重新挂载。放在 `useEffect` 或 `useState` 里的单例（队列、监听）会变成两份。要活得比界面长的放模块级。
- **`startForegroundService` 之后没进前台就 `stopService` 会崩。** 系统报 `did not then call startForeground`，小文件传得快就可能碰上。要等 `onStartCommand` 进了前台再停。
- **expo-image 默认按屏幕大小解码，放大看不到更多细节。** 不关掉 `allowDownscaling` 的话，“查看原图”点了也和预览一样糊。关掉要限制像素：Android 画超过 100 MB 的位图直接闪退（`Canvas: trying to draw too large bitmap`，这是读文档的结论，没有实际触发），2400 万像素是 96 MB。
- **Biome 的 `noReactNativeRawText` 认不出包了 Text 的组件。** 已关闭，不要重新打开。
- **弹层不能假设键盘有没有把窗口顶起来。** `softwareKeyboardLayoutMode: 'resize'` 在 edge-to-edge 下不一定缩小窗口，假设错了要么被键盘挡住，要么抬高两次。`overlays.tsx` 用量到的层高算差额（`keyboardLift`）。还没在设备上看过，改这里要在模拟器上打开喂奶弹层点备注确认。
- **`hitSlop` 只在父视图没有裁剪时才生效，后面的兄弟视图还会抢走重叠区域。** `overflow: hidden` 的卡片里，× 的热区要向卡片内部扩。紧贴滚动区的控件（回忆页子标签）用内边距加负外边距，再给头部 `zIndex`。
- **RN 的 `lineHeight` 按网页规则把差额平分到字的上下。** 衬线标题行高 31 时，g、y 的下伸部分会超出文字框 1dp 左右（按 `CustomLineHeightSpan` 源码推算，没有在设备上看过）。加 `paddingBottom` 和相同的负 `marginBottom`，布局不变，也不会被裁掉。
- **“文件都上传好了”的 Toast 会盖掉当前的 Toast，撤销按钮也跟着没了。** 小文件一两秒就传完，所以保存时带上传的操作，不要靠 Toast 里的撤销，也不要在 Maestro 里等这种操作自己的 Toast（头像流程因此失败过）。等“文件都上传好了”或按钮的变化。
- **要让卡片不挡住下面的点击，整条路径都要处理。** 容器用 `box-none` 还不够：里面的普通 View 和 Text 仍会成为点击目标，点击不会穿透给下面的页面。不需要响应的部分要包在 `pointerEvents="none"` 里。
- **系统回收进程后，从外部链接打开 App 时链接不在初始 Intent 里。** Activity 记录还在，重建时 `getIntent()` 是最初从桌面打开的那个，链接只通过 `onNewIntent` 送来：JS 已经在跑时发一次 `url` 事件，这时 expo-router 还没监听；JS 没跑时直接丢弃。App 只是停在首页，不报错。`with-latest-intent` 插件存下新 Intent，入口文件的 `linkInbox` 接住事件，`useWidgetLink` 都处理并去重。进程活着时测不出来，要先用 `am kill` 杀掉再点。
- **弹层刚挂载时马上打开会被清掉。** 挂载时那次“收起”动画的回调可能比 `open` 晚到 JS，把刚设置的内容清成 null，界面上什么都没有也不报错。`onHidden` 要先判断现在是不是真的收起。
- **语言定好之前求值的文字不会再变。** 模块顶层的常量（标签列表、选项表）在启动时算一次，用 `t()` 的话永远是默认语言。改成函数或属性（`get label()`），`check-i18n` 拦顶层调用。地区数据用 `localized()`，读的时候才取当前语言。
- **`useApp()` 的值里不能放频繁变的状态，值本身也要 memo。** 同步状态每记一条就 idle → syncing → idle 走一遍，放在 `AppContext` 里，而且 `value={{ ...value, sessionState }}` 每次渲染都是新对象，所有用到 `useApp()` 的页面（几乎全部）每记一条都要重画两遍。issue #111 在模拟器上量到 1 年数据、四个标签都打开过时，点保存到 Toast 画出来中位数约 1.2 秒，其中 Toast 之后这一轮重画约 0.4 秒。同步状态现在在 `useSyncStatus()`。
- **换语言时直接重新挂载界面。** 文字散在 `useMemo` 和被 memo 的组件里，靠 context 刷新总有漏的。`AppProvider` 里 `<Fragment key={locale}>` 最简单，导航状态在容器里不丢，打开的弹层会关掉。
- **`name` 不能换成英文。** iOS 的工程目录（`ios/app.xcworkspace`）是从它算的，非 ASCII 的名字才得到 `app`，改了会弄坏 `scripts/ios-build.sh`。Android 的默认 `app_name` 用 `withStringsXml` 覆盖，中文放 `locales`。
- **`locales` 只写带限定符的资源目录，默认的 `values/strings.xml` 不归它管。** 手机是法语时用默认资源，所以默认资源要写英文。小工具的 `label` 直接进清单，要写成 `@string/...` 才能本地化。
- **跟着文字收缩的 Text 可能把最后一个单词折到看不见的第二行。** 空状态的标题 “The first moment starts today” 在屏幕上只剩 “The first moment starts”，`uiautomator` 读到的文字是完整的，只有看截图才发现。量出来的宽度比实际画的窄一点时，高度还是一行。中文没遇到过。居中的文字用 `alignSelf: 'stretch'`。
- **`ListCard` 的 `Row` 放不下长的等宽值。** 反馈 ID（uuid）放在 `Row` 的右边，中文还放得下，英文标签 `Feedback ID` 更长，值折成两行、第二行被卡片裁掉一半（模拟器截图上才看出来）。长的、要复制的值单独一行放在卡片下面。
- **模块顶层的 `StyleSheet.create` 在导入时就把颜色抄死了。** 换语言那样让整棵界面重新挂载也换不了颜色：模块只加载一次。F-142 改成 `themedStyles(() => ({...}))`，读样式时按当前主题生成；模块顶层写 `colors.xxx`（比如营养页原来的 `STATUS_COLORS`）、写颜色字面量都会被 `scripts/check-colors.mjs` 拦下来。
- **会越存越多的列表不能用 `ScrollView` 加 `map`。** 回忆页原来就是这样，四个子标签共用一个 `ScrollView`。F-150 在模拟器上造了 300 段回忆、1,000 张照片：打开时间线要 3–4 秒，内存从 131 MB 涨到 436 MB；切到照片墙要 12–15 秒，单帧卡 5 秒以上，内存超过 1 GB；三轮里有两轮滑照片墙时 App 被系统杀掉。数据少时完全看不出来，十段回忆的账号一切正常。改成每个子标签一个 `FlatList` 后，同样的数据打开时间线和照片墙都在 1–2 秒，内存 150–310 MB，没再被杀。照片墙要拍平成“标题一行、每 3 张一行”，不能把一组当成一项：一段回忆有 100 张时照样一次画完。
- **柱状图的列不要只靠内容撑高。** 行是 `alignItems: 'flex-end'` 时，每列的高度就是柱子的高度，没有记录的那天是 0 高，列上的 `accessibilityLabel` 和 `testID` 都不在 `uiautomator` 的结构里（F-145 的流程 11g（当时叫 11f）在 30 天图上找不到最早那一天）。列加 `alignSelf: 'stretch'` 撑满整排。
- **嵌套的 `Text` 会继承外层的 `maxFontSizeMultiplier`。** F-151 给 26 号的数值设了 1.2 倍上限，套在里面的 13 号单位 `kg` 也跟着只放大 1.2 倍，2 倍字体下旁边的标签很大、单位很小。不限制的字要明确传 0（`lib/fontScale.ts` 就是这样），不传就是继承。
- **Android 14 起系统字体是非线性放大的。** `font_scale` 2.0 时 13sp 放大到约 2 倍，32sp 的计时器只放大约 1.4 倍。大字被撑破的往往不是大数字本身，而是放小字的定宽、定高容器（时间线 44 宽的钟点列、88 高的按钮、44 宽的标签）。走查要真的在模拟器上调字体看，不要按倍数心算。
- **RN 0.88 里量位置的 ref 要写 `useRef<HostInstance>`。** 照老习惯写 `useRef<View>`，`View` 现在是函数组件的类型，`tsc` 报的是 `measureInWindow` 不存在、回调参数是 `any`，看不出是 ref 类型错了。`HostInstance` 从 `react-native` 直接导入（F-172 的时、分下拉）。
- **盖在弹层上的一层不要用 reanimated 的 `entering`。** “放弃没保存的内容？”（F-178）一开始是 `<Animated.View entering={FadeIn}>`：按返回键触发时正常，点遮罩触发时有的弹层（修改信，改了标题、收起键盘之后）这一层根本没出现，界面结构里也没有它，状态却已经是“正在问”，下一次按返回键被当成“继续编辑”，看起来就是点遮罩没反应（本机模拟器，动画关着，每次都能复现；原因没查）。换成自己的共享值加 `withTiming` 淡入后没有再出现。
- **App 不在前台时 JS 定时器不走，放进 `setTimeout` 的事要等下次打开 App 才做。** RN 的 `JavaTimerManager` 在 `onHostPause` 之后停掉定时器，只有 Headless JS 任务在跑时才走；Promise 和网络回调照常。小工具的重画原来都经过 800 ms 的 `setTimeout` 合并，AppState 变成 background 时又重新排了一次：在 App 里记完马上回桌面，小工具一直是旧的，再打开 App 才更新（2026-12-06 用修复前的 APK 在模拟器上复现：记好 30 秒后还是“还没有喂奶记录”，打开 App 再回桌面立刻变了）。App 离开前台时要做完的事不能靠定时器，`scheduleWidgetRefresh` 在不在前台时直接画。

- **Headless JS 任务里抛出的普通错误不会结束任务。** `AppRegistry.startHeadlessTask` 的 `.catch` 只打日志，只有 `HeadlessJsTaskError` 才通知原生，其他错误要等任务超时（后台补传是 90 秒），WorkManager 白等。任务函数自己兜住错误再正常返回（`lib/pendingSyncTask.ts`）。
- **RN 的 OkHttp 超时是全局的。** `HttpTimeouts`（F-199）给 `fetch`/XHR、expo/fetch 和图片加了读 40 秒的超时；expo-file-system 的上传下载用 `createClientBuilder()` 自己设 60 秒，不受影响。哪个接口第一个字节要超过 40 秒才回（比如服务端测试一个不回应的自定义存储，S3 客户端没设时限），App 会先报网络错误，拿不到服务端的具体原因。
- **记好之后弹层不关、画面换了样子，连点的第二下会落在刚出现的按钮上。** 换尿布（F-200）点一下就写好，三个大按钮收成一排，下面冒出细节和 `完成`，原来大按钮的位置上正好是 `完成`：模拟器上连点三下，弹层被第二下关掉了，细节那一步直接跳过（没有多记，但也没法补细节）。只给记录按钮防连点（`guardTap`）不够，记好之后的一会儿里弹层里**所有**的点击都不能算，而且要从最后一下重新算，手停下来才算数（shared 的 `createSettleGuard`，不然第三下刚好落在 500 ms 之外）。算数之后不再拦，有意连着选几项不能被挡。隔了半秒以上再点同一个位置算有意的点击，拦不住，所以原来按钮的位置上还要放点了也无害的东西：现在是 `完成`（记录已经在了，收起弹层而已）和备注框，不是会悄悄写进记录的选项。Maestro 的 `repeat: 3` 两下之间就在半秒上下，流程 01a 两种结果都出现过，只断言最后只有一条、没带上尿量。以后别的弹层改成“记好不关”时照这个做。
- **小工具同一条记录可以有先后两次“已记好”，撤回时不能按记录 id 认。** 记好尿尿（停 10 秒，等着选尿量）再点尿量（停 5 秒），两次提示是同一条记录。原来 `clearIf(widget, eventId)` 按 id 清：第 8 秒选了尿量，第 10 秒前一次的定时器到点，把才显示 2 秒的新提示清掉了。改成按放进去的那个对象认（`feedback.ts`），每条提示带自己的停留时间。
- **弹层开着时，后台冒出来的 Toast 会盖住弹层底部的主按钮。** Toast 画在弹层上面。换尿布记好后弹层不关（F-200），在里面拍一张照片，几秒后“文件都上传好了”正好盖在 `完成` 上，点下去落在 Toast 上，弹层关不掉（模拟器上流程 02d 卡在这里）；弹层关了的话它又会顶掉 `已记录 · 撤销`。`SheetProvider.open` 只在打开那一刻清 Toast，管不了之后冒出来的。记录带的照片传完不再说这一句（`UploadProgress.announcedInBatch`）。以后弹层里做了会在后台结束的事，要想到它结束时的提示落在哪里。
- **弹层里的主按钮要固定在底部，不能放在滚动内容的最后。** 便便的细节一展开就比屏幕高，`完成` 被挤到要往下滑才看得到（模拟器截图上只露出一条边）。`useSheet().setFooter` 把一块内容固定在弹层底部，上面的内容单独滚动。内容长短会变的弹层都该这样放主按钮。

## Android 构建和模拟器

- **同一个 App 既发 `ACTION_SEND` 又收 `ACTION_SEND` 时，发给自己的包要写完整的组件。** F-139 发到 E2E 测试目标只 `setPackage(自己)`，F-143 又让 `MainActivity` 收 `text/plain`，两个 PR 各自 CI 全绿，合在一起后系统弹出“用哪个打开”（`Xiaodouya / E2E share target`、`Xiaodouya`、`Just once`），流程 11b 等不到文字（CI run 42221094378）。现在发给自己时指到 `E2eShareTargetActivity` 这个组件，正式包里没有它就不发；“更多”用 `Intent.createChooser` 加 `EXTRA_EXCLUDE_COMPONENTS` 去掉自己的所有接收者（React Native 的 `Share` 不能排除），否则分享链接时能选到“存成育儿资料”。加新的 intent-filter 时要搜一遍谁在给自己的包发 Intent。
- **构建还没打完 JS 包时不要改源码，也不要切分支。** `android-build.sh` 打的是 worktree 里当时的文件，JS 包在 `createBundleReleaseJsAndAssets` 这一步（Gradle 开始后十几分钟）才读。2026-11-04 以为等到 `Done writing bundle output` 再还原文件就行，结果“改动前”的 APK 里已经有一半新代码，对照数据作废。也不要靠 grep JS 包里的函数名或中文判断代码在不在：Metro 压缩后名字换掉了、中文转成了 `\uXXXX`，grep 不到不说明没有。要改动前的对照包，没动原生代码时用 `expo export:embed` 在 `main` 的文件上打 JS 包，`hermesc` 编译后换进已有 APK 的 `assets/index.android.bundle`，`zipalign`、用 `apps/mobile/android/app/debug.keystore` 签名（和 Gradle 签的是同一个证书，`install -r` 不用卸载，桌面上的小工具也还在），几分钟一个包。
- **第一次 Gradle 构建要装 NDK，慢网下超过 1 小时。** 放后台跑，不要给短超时。之后的增量构建快得多，但 R8 这一步仍要几分钟。
- **Gradle 内存在 `scripts/android-build.sh` 里限制（`GRADLE_HEAP`、`GRADLE_WORKERS`）。** 本机内存紧张，不要让 Gradle 和模拟器同时高负载。
- **`adb input text` 批量注入会丢字符。** 它和输入法组字冲突，看起来像 App 的 Bug，其实不是。用 `scripts/adb-ui.py` 逐字输入。
- **键盘没开时按返回键会退出页面。** 用 `adb-ui.py hide`，它会先判断键盘状态。
- **本机不能直接下载运行 Maestro。** 权限系统会拦下外部代码。本地用 `adb-ui.py` 做探索性测试，Maestro 流程在 CI 上跑。
- **改 `build.gradle` 不能用跨块的正则。** 旧脚本在 release 排在 debug 前面时，会把正式密钥配给 debug，自己还正常退出。要先按花括号找到 release 块，只在块内替换，找不到就报错。
- **`uiautomator` 报 `null root node`，`adb-ui.py` 说“读不到界面结构”时，先看屏幕是不是灭了。** 截图一片黑，`dumpsys window` 的 `mCurrentFocus=null`。模拟器睡着了（`mWakefulness=Asleep`），不是 App 的问题。先 `adb shell input keyevent KEYCODE_WAKEUP`。
- **把小工具放到模拟器桌面：** 长按桌面空白处 → Widgets → 点小豆芽 → 点预览 → Add。`input swipe x y x y 2000` 能当长按，时间短了不行。
- **`am kill` 只杀得掉已经进入缓存状态的进程。** 刚跑完后台任务时它静默什么都不做，要等几秒再试并用 `pidof` 确认。不确认的话，“App 被杀”的测试其实是在进程活着时跑的。
- **HyperOS 的小部件列表里“找不到”小豆芽，其实在最下面。** 2026-11-03 在 Redmi K70 Ultra（HyperOS 3.0，Android 16）上查到：长按桌面 → 添加小部件，先显示的是“支持小部件应用”，只有按小米规范适配过的应用，搜索也只搜这些；普通 Android 小工具在列表最底下的“安卓小部件”里，按应用分组，小豆芽排在最后。排查时先 `adb shell dumpsys appwidget | grep <包名>` 看系统有没有登记，登记了就是桌面的问题，不要先怀疑配置。`widgetCategory` 带 `not_keyguard` 编译成 `9`（全手机只有我们一家不是 1、3、5、7），这台手机上照样能列出来。App 里“桌面小工具”页用 `requestPinWidget` 直接弹出添加窗口，绕开这个列表。
- **几个小工具的点击是同时跑的后台任务，不排队会画出新旧混在一起的画面。** 2026-11-03 在模拟器上 0.7 秒内连点喂奶、尿尿、醒了：睡眠小工具显示了“已记好 · 醒了”，却还是睡着时的夜蓝卡片和入睡时间，5 秒后才对。原因是一个任务读完数据还没画完，另一个任务已经写入并设好了“刚记好”。写入、读数据、重画现在都进 `widgets/queue.ts` 的同一个队列。
- **小工具点一下到画面变化，大部分时间花在系统拉起后台任务上，JS 帮不上。** 2026-11-04 模拟器（负载高）上 logcat 的时间线：点击入队后约 0.1 秒开始后台任务，再过约 0.5 秒 JS 才画出第一张；进程被杀时还要加上启动进程。负载低时，改之前松手后 0.7–1.1 秒出现“已记好”；JS 里先画“记录中…”是 0.6–0.8 秒，只早了约 0.3 秒。进程刚启动时没有缓存的数据，连“记录中…”也画不出来。按下时系统自带的变暗只在手指按着时有。要做到按下立刻有变化只能改原生（库里 `RNWidgetProvider.onReceive`）。
- **`react-native-android-widget` 每画一次就删掉上一张图片，桌面还在读的话小工具会整块变空白。** 桌面是异步套用更新的，负载高时要近 1 秒，logcat 里是桌面进程的 `ImageView: Unable to open content: content://….rnwidget.imageprovider/widget_41_….png` 和 `FileNotFoundException`，空白要等下一次重画才恢复。连着画两次（“记录中…”再“已记好”）时更容易碰上。`patches/react-native-android-widget.patch` 改成先写新图、再删掉除上一张以外的旧图。升级这个库时要检查补丁还用不用得上。
- **桌面上已经在主屏时按 Home 会翻回第一页。** 小工具放在第二页时，脚本里每次先按 Home 再点坐标，点的是第一页的空白处，录屏和计时全是空的。按 Home 之后要截图确认，或者不按。
- **`react-native-android-widget` 的配置插件不能设 `minResizeWidth`/`minResizeHeight`。** 小工具最小只能缩到 `minWidth`/`minHeight`（现在是 110dp），做不出 2×1 的窄版。要做得自己写配置插件改生成的 XML。
- **`apps/mobile/src/theme.ts` 引了 reanimated，vitest 里加载不了。** 小工具的颜色放在不依赖 React Native 的 `widgets/palette.ts`，节奏条的 SVG 也是纯函数（`widgets/dayline.ts`），这样能直接写单元测试。
- **不要给小工具里的文字容器 `flex: 1`。** react-native-android-widget 量出来的宽度偏大，旁边定宽的文字也会被挤出卡片。要截短就在 JS 里截（`shortBabyName`）。
- **`ImageWidget` 先把图拉伸到 `imageWidth`×`imageHeight` 再套 `resizeMode`。** 0.26.0 的原生代码是 `Bitmap.createScaledBitmap(bitmap, w, h, true)`，`cover` 救不回来，不是正方形的头像会被压扁；而且是整张解码，不会按尺寸采样。小工具的头像在存缓存时就裁成 128 px 的正方形（`widgets/avatarFile.ts` 的 `squareCrop`）。图片来源的类型只收 `require`、`http(s):`、`data:image`，原生其实也认 `file://`，这里用类型保证的 `data:` URI；`http` 不能用，签名链接会过期，后台任务也可能没网。
- **小工具上要随时间变的字不能画进图里，用叠在图上的 `TextClock`。** 小工具是一张位图，系统最快 30 分钟重画一次。“距上次喂奶多久”用系统的时钟控件：`RemoteViews` 能设它的时区和格式，把时区设成这条记录在 UTC 的几点几分折进 `GMT-12:00` 到 `GMT+11:59` 之间的偏移，它读出来的就是过了几小时几分，桌面每分钟自己更新，重启手机后也对（`widgetElapsedClock`，补丁里的 `ClockView`）。`Chronometer` 只有带秒的 `MM:SS`，而且基准是开机时间，重启后要重画才对，没用它。限制：满 24 小时从 0 重新走（超过 20 小时的记录退回写钟点）；格式（`android.text.format.DateFormat`）里去不掉小时，`H'小时'm'分前'` 在不到 1 小时时是 `0小时5分前`，所以用 `H:mm`；字体只能是系统字体，图外面的控件用不了打进 APK 的 DM Mono；位置靠一个不画出来的占位文字量出来，占位文字不能指定字体，否则高度和控件对不上。
- **`TextClock` 的自定义时区偏移不能超过 `±18:00`（应折到 `±12:00` 以内）。** `java.util.TimeZone.getTimeZone` 接受 `GMT-18:01` 到 `GMT-23:59`，但 Android `TextClock` 内部调 `TimeZone.toZoneId()` 时，`java.time.ZoneOffset` 严格要求在 `-18:00` 到 `+18:00` 之间。在 Android 15（API 35）上会抛出 `DateTimeException` 直接把桌面崩进循环（2026-12-09 模拟器把喂奶改到 `02:14` / `GMT-18:14` 实测复现）；Android 16（API 36）的 `TextClock.createTime()` 捕获该异常并退回手机默认时区，导致 UTC 18:01–23:59（北京时间 02:01–07:59）的记录全显示当前钟点而不是经过时间。Node 的 `Intl.DateTimeFormat` 接受 `GMT-23:59`，不会拦住这个越界，单元测试必须显式断言偏移范围。按模 24 小时把超过 `12:00` 的负偏移折成 `GMT+(24h - offset)`（全部落在 `GMT-12:00` 到 `GMT+11:59`），读数完全一致。
- **小工具的“已记好”临时状态不能只靠后台定时清，也不能等同步一起结束。** `FeedCard` 在有 `feedback` 时显示钟点而不是 `TextClock`。原来 `handleWidgetClick` 用 `Promise.all([delay(5000), syncInBackground])` 同步慢时把“已记好”拖住最长 15 秒，点“修改或撤销”打开 App 改完时间回桌面也不清 `feedback`，而且 `Map` 里没有过期时间（后台任务被系统停掉就一直挂着）。改为独立带 TTL 的 `createWidgetFeedback(FEEDBACK_MS)`：5 秒一到先撤回提示，同步继续在后台跑；打开 App、收到小工具链接、写入或删除记录时立即清掉。
- **`react-native-android-widget` 的 `convertProps` 只留它认识的属性。** 给 `TextWidget` 多传一个属性到不了原生。要带自己的属性，写一个假组件，`__name__` 借 `TextWidget` 的，`convertProps` 里先调原来的再加上自己的（`views.tsx` 的 `ElapsedText`）。
- **`TextWidget` 的字号默认按 sp 算。** 手机字体调大以后小工具里的字变大而格子不变，底部的按钮被挤出卡片。小工具里一律 `allowFontScaling={false}`，字号跟小工具的大小缩放（`widgets/layout.ts`）。
- **要看小工具在小格子手机上的样子，用 `adb shell wm density`。** 密度调高，每格的 dp 就变小（420 → 560 时这台模拟器的 2×2 从 172×224dp 变成 133×167dp），不用真的去拖小工具的边。走查完 `wm density reset`，写进脚本的 `trap`。改完密度后点小工具的卡片（打开 App 的链接）崩过一次：`Attempted to navigate before mounting the Root Layout component`（`TodayScreen`），不改密度时同样的操作不崩，没有再查。
- **从 App 回桌面，按 Home 回到的是上次停留的那一页，不是第一页；已经在桌面时再按一次才回第一页。** `requestPinWidget` 把小工具放在第一页放不下时的下一页，按 Home 后截到的是别的页。用 `uiautomator dump` 找 `LauncherAppWidgetHostView` 的 `content-desc`（小工具的名称）判断在哪一页，不在就翻页。
- **截图看到的坐标不是点击用的坐标。** 模拟器是 1080 宽，看图时可能被缩小（这次是 900 宽）。按图上的位置点记喂奶的按钮，实际点在了上面的卡片上，打开了记录，一度以为是按钮的点击区域错位。点击坐标从 `uiautomator dump` 的 `bounds` 算，或者按比例换算。
- **模拟器锁不会提醒你到期。** `flock ... sleep 900` 一到时间别的会话马上拿到锁，并且 `e2e.sh` 会卸载 App，桌面上的小工具随之消失。要跨多次命令用模拟器时，把整段写成脚本交给 `flock` 跑，不要自己估时间：这个 PR 走查时就有一次命令落在锁到期之后，差点盖掉别人刚装的 APK。
- **改写 JSX 文字时不要用 `node.getText()`。** TypeScript 的 `getText` 跳过前导空白，`{n} 项` 后面那段就变成 `项`，迁移后是 `共 100项`，单元测试不管这个，流程 03a 才发现。要用 `src.slice(node.pos, node.end)`，改完和原文比一遍。
- **`expo-intent-launcher` 的 `startActivityAsync` 要等打开的界面关掉才返回。** 系统安装界面开着时再调一次会抛 `ActivityAlreadyStartedException`，当成“打不开”就会在安装界面还在屏幕上时报错。应用内更新用一个标记挡住重复点击（`UpdateController.install`）。
- **更新已装的 App 时，系统确认按钮写的是“更新”（Update），不是“安装”。** 第一次写的提示是“再点一次安装”，在 API 35 上对不上。文案写成“更新或安装”。
- **系统安装界面装完不会打开 App，下载的安装包要等新版本第一次打开才删。** F-130 走查时点“更新”装上 0.9.1 之后，`cache/updates/xiaodouya-901.apk`（44 MB）还在，打开 App 后才被 `removeInstalledApks` 删掉。装完一直不打开的话这个包就一直占着；缓存目录，系统清理时也会删。要确认删除就要先打开新版本再看。
- **release 包没有 `run-as`，看 App 的缓存目录用 `su`。** 本机模拟器（`sdk_gphone64_x86_64-userdebug`，API 35）上 `adb -s emulator-5554 shell su 0 ls -la /data/data/com.gchust.xiaodouya/cache/updates` 能直接看，不用动 adbd（没试 `adb root`）。
- **模拟器上 `svc wifi disable` 之后 NetInfo 报的是移动数据，不是断网。** 镜像自带一个 HSPA 的移动网络（`dumpsys connectivity` 里 `MOBILE[HSPA]`），关 Wi-Fi 就能测“只在 Wi-Fi 下”，`svc wifi enable` 后 NetInfo 的变化事件会触发自动下载。
- **`adb emu network speed` 限不住模拟器走 Wi-Fi 的下载。** 设成 `edge` 后 44 MB 还是几秒下完，看不到进度，也来不及点取消。要慢下来就在宿主机开一个限速的 TCP 转发，让服务端的 `S3_PUBLIC_ENDPOINT` 指向它：SigV4 签的是 Host，转发不改 Host 就能过签名。
- **界面一直在刷新时 `uiautomator dump` 会卡住。** 下载进度每次回调都重画，`scripts/adb-ui.py` 的 `ids`、`tap=` 等不到空闲就超时。这时用截图加坐标点。
- **在仓库外的目录里调 `apksigner` 会报 `mise ERROR No version is set for shim: java`。** mise 的 shim 按当前目录找 `.mise.toml`，scratchpad 里找不到。用 `env PATH=$(mise where java)/bin:/usr/bin:/bin apksigner …`，或者先回到仓库目录。
- **本机模拟器和 CI 的模拟器装的 App 不一样，“装了才显示”的界面两边看到的不同。** 本机是 `google_apis` 镜像，有 Google Messages、Gmail、Chrome；CI 是 `default`（AOSP），没有任何聊天 App，短信也不一定有。分享按钮（F-139）的 E2E 不能指望模拟器自带的 App，E2E 构建里由 `plugins/with-e2e-share-target.js` 让 App 自己登记一个收文字分享的测试 Activity。
- **别的库可能已经在合并后的清单里声明了 `<queries>`。** expo-sharing 自带 `ACTION_SEND */*` 的查询，所以不写也能查到收文字分享的 App；`share-targets` 模块还是自己声明了 `text/plain` 那一条，换掉 expo-sharing 时不会悄悄失效。看合并结果用 `android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml`。
- **这台模拟器的 Pixel 桌面用 adb 移不走小工具。** 2026-12-06 试过：`input swipe` 长按只进入调整大小；`input draganddrop` 没反应；`input motionevent` 按住拖到顶部能拖起来，但顶部没有“移除”，松手后小工具还在（`dumpsys appwidget` 仍登记着）。要验证“移走小工具之后”的行为，换一个有移除入口的桌面，或者卸载重装 App（会连同所有小工具一起清掉，不是同一件事）。
- **模拟器默认是 12 小时制，App 从 F-179 起跟着它走。** 本机和 CI 的模拟器都是 en-US，没设过 `time_12_24` 时系统按语言给 12 小时制，App 里的钟点就是 `下午2:05`，流程里断言的 `14:05` 全都找不到。`e2e.sh` 每次尝试开始时 `adb shell settings put system time_12_24 24`，只有流程 18d 改成 12、跑完改回。不走 `e2e.sh` 手动看截图时先自己设一次；`expo-localization` 的 `getCalendars()[0].uses24hourClock` 每次调用都重新读，改完设置不用重装，重新打开 App 就行。

## 依赖和环境

- **`minio/minio` 镜像已无法公开拉取。** 本地和 CI 的 S3 用 `chrislusf/seaweedfs`。
- **pnpm 11 有发布冷却期，拒绝发布不足 24 小时的包。** 不要关闭它，把版本固定到更早的发布。改了版本还报错就删掉 `node_modules`，旧锁文件缓存在里面。
- **pnpm 11 用 `allowBuilds` 允许构建脚本。** 不是 `onlyBuiltDependencies`。
- **慢网下 `pnpm install` 会卡在几个大包上，加长超时也没用。** 2026-12-14 新 worktree 安装时，`@biomejs/cli-linux-x64`、`expo-image`、`expo-modules-core`、`hermes-compiler` 等 7 个 10–50 MB 的包一直 `downloaded 0`，前两次报 `[23] The operation was aborted due to timeout`，`--config.fetch-timeout=900000` 后不报错、卡了 10 分钟；同一时间 `curl` 下同一个包 1.2 MB/s。`pnpm store add` 一次一个能成，多个一起又超时，而且装进去之后 `pnpm install` 照样认为缺包。能用的办法：`curl` 把缺的包按 registry 的路径（`名字/-/名字-版本.tgz`）下到一个目录，`python3 -m http.server` 起在本机，`NO_PROXY=127.0.0.1 pnpm install --frozen-lockfile --prefer-offline --config.registry=http://127.0.0.1:端口/`，已在 store 里的照常复用，缺几个看服务器的 404 日志补几个。
- **慢网下 `expo install` 会超时。** 从 `node_modules/expo/bundledNativeModules.json` 取版本写进 `package.json`，再用长超时运行 `pnpm install`。
- **Git worktree 里不能软链 `node_modules`。** `@xiaodouya/shared` 解析不到，每个 worktree 要自己 `pnpm install`。
- **`pkill -f 模式` 会匹配到自己所在的 shell。** 模式出现在命令行里就会把脚本自己杀掉，后面的清理步骤不会执行。
- **`nodeLinker: hoisted` 下 `pnpm install --filter` 不起过滤作用。** 服务端镜像曾因此下载全部 React Native（640 多个包），慢网下超时。Dockerfile 要加 `--node-linker=isolated`（104 个包），之后的 `pnpm run` 还要关掉 `verify-deps-before-run`，否则它会重新安装并报 Broken lockfile。
- **Deno 不解析没有扩展名的相对导入。** 服务端和 `packages/shared` 都这样写，而 shared 还要给 Metro 用，所以 Edge Function 用 esbuild 打包（`scripts/build-edge.mjs`），不用 import map。
- **Edge 产物要用 `platform: browser`。** 这样 AWS SDK 走 fetch 和 WebCrypto，不会去读 `~/.aws/config`。postgres 写的是不带前缀的 `import net from 'net'`，要插件改成 `node:net`。打包后依赖算用户代码，旧版 Deno 不给用户代码提供 `Buffer`、`process` 全局变量，要在 banner 里补上。
- **browser 映射下 AWS SDK 用 DOMParser 解析 XML，Deno 没有。** PUT、HEAD、GET 不解析响应体，所以一直没事；CreateMultipartUpload、ListParts 一调用就抛错，表现成“存储暂时没有响应”。`build-edge.mjs` 把 `xml-parser.browser` 换回纯 JS 的版本，并拦截产物里的 `new DOMParser`。Node 上的测试发现不了，要跑 `pnpm test:edge`。
- **`request.signal` 不一定会触发。** 普通 Deno 在客户端断开时会触发，但在 `edge-runtime` 镜像里经主服务转发到 Worker 时，断开后一直是 `aborted=false`，Supabase 线上是否一样还不知道。依赖它的逻辑必须另有时限。
- **Deno 在 `ssl: 'require'` 时也校验证书链。** postgres.js 传了 `rejectUnauthorized: false`，在 edge-runtime 里依然报 `invalid peer certificate`，随后表现成 `write CONNECT_TIMEOUT`，看起来像网络问题。本地连自签名的数据库要设 `SSL_CERT_FILE` 和 `DENO_TLS_CA_STORE=mozilla,system`，而且证书不能是 CA 证书。
- **本机的 DNS 会把外部域名解析成 `198.18.x.x`。** 这是代理的假 IP，属于 SSRF 检查拦截的范围。在这台机器上测“公网地址放行”会失败，不是代码的问题。
- **工作区新增一个包，服务端镜像的 `--frozen-lockfile` 就要多拷一个 `package.json`。** 锁文件校验要所有工作区的包，`deploy/server.Dockerfile` 里少一行镜像就构建不了，本地测试发现不了。
- **`import { z } from 'zod'` 会把所有语言的报错文字打进包里。** 分享页因此多了 250 KB。用 esbuild 插件把 `locales/index.js` 换成空模块。
- **zod 在定义 schema 时就试探 `new Function`，严格 CSP 下控制台会报错。** `z.config({ jitless: true })` 要放在单独的文件里，排在所有 import 最前面，放在入口文件的正文里已经晚了。
- **Chromium 的 `TMPDIR` 路径不能太长。** 放到 worktree 的 `.artifacts/tmp` 后报 `Socket path too long` 直接崩，换一个短路径。
- **`/tmp` 是共享配额。** 在里面下载大文件会让所有命令报 `EDQUOT`，输出也会丢。大文件放到 worktree 的 `.artifacts/`。
- **配额被别的项目占满时，命令其实跑了，只是拿不到输出。** Agent 的工具把输出写在 `/tmp` 下，所以这时每条命令都报 `EDQUOT`、看不到结果。把输出重定向到 `.artifacts/` 里的文件再读，`TMPDIR` 也指向那里。不要去删别人的目录。
- **`/tmp` 满了时，Gradle 的日志也写不进去，构建会半路停住。** 2026-11-04 构建日志停在第 32 行，看起来像卡死。本地构建用 `JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=<worktree>/.artifacts/tmp`，日志写进 `.artifacts/`。不要为了这个全局改 `TMPDIR`：`e2e.sh` 的模拟器锁在 `${TMPDIR:-/tmp}` 下，换了目录就和别的 Agent 不是同一把锁。
- **`Required<T>` 会把可选字段类型里的 `undefined` 一起去掉。** `Required<{ a?: X | undefined }>` 得到的是 `{ a: X }`（没开 `exactOptionalPropertyTypes` 时），想表达“每个键都在、值可以是 undefined”要自己写出每个字段（`WrittenDiaperDetails`）。合并记录时靠“键在、值是 undefined”来清掉原来的值（`mergeEdit`），所以这里不能含糊。

## CI

- **`wrangler deploy --domain` 会默认关闭 `workers.dev`，即使部署前它能访问。** 这次首次绑定 `xdy.nfvd.net` 后，Wrangler 输出旧地址已禁用；在 `wrangler.toml` 明确设置 `workers_dev = true` 并重新部署，两个域名都恢复为 Worker 触发器。旧 APK 的链接仍指向 `workers.dev`，不能只看新域名是否能打开。
- **Wrangler 的本机 OAuth 能发布 Worker，不代表能创建 CI 用的长期令牌。** 这次本机凭 OAuth 成功发布 `xiaodouya-share`，但管理 Cloudflare API Token 的调用返回 403；需要在控制台创建限定到当前账号的 `Edit Cloudflare Workers` 令牌，并存入 GitHub Actions Secret。账号级令牌对 `/user/tokens/verify` 返回 401，不能用这个端点判断令牌失效；用目标账号的 Workers API 或带令牌的 `wrangler deployments list` 验证，再跑一次真实 CI 发布。
- **CI 模拟器的系统桌面可能卡住，弹“isn't responding”挡住 App。** 现象是流程 01 失败、截图里 App 其实已经渲染。Pixel Launcher 和 AOSP 的 Quickstep 都发生过，换镜像解决不了。`scripts/dismiss-anr.sh` 全程在后台清掉系统组件的 ANR；卡住的是我们自己的 App 时不处理，让测试失败。验证方法：`adb root` 后 `kill -STOP` 桌面进程，再点屏幕。
- **`upload-artifact` 默认跳过隐藏目录。** 上传 `.artifacts` 要加 `include-hidden-files: true`，否则失败时什么现场都没有。
- **`setup-android` 默认安装已不存在的 `tools` 包。** 要写 `packages: platform-tools`。
- **公开仓库的定时任务 60 天没有活动会被自动停用。** 备份流程放在定时任务上要留意这一点，Actions 的 `schedule` 也可能晚点或跳过。
- **GitHub 只遮盖完整的 Secret。** 连接串里的主机名和用户名是片段，`pg_dump` 报错时会打印出来，进入公开日志。`deploy/cloud-backup.sh` 在 Actions 里用 `::add-mask::` 单独登记。
- **CI 的 E2E 直接用 `apps/server/.env.example`。** 在里面打开 `MAIL_PROVIDER` 的话，每个流程都会多出邮箱验证这一步。保持注释。
- **`pull_request` 的 `paths-ignore` 看的是整个 PR 的差异，不是这次推送。** 含代码的 PR 只推一个文档提交，也会重跑全量 CI，还会取消正在跑的那一轮。所以 CI 编号要写进 PROGRESS 时，等要再推的时候一起带上，别为它单独推一次。
- **APK 的缓存键不能写 `restore-keys`，环境变量也不能手抄。** 相近的键就是旧代码，测到旧代码还显示全绿，比慢更糟。`apk-key.mjs` 执行一遍 `e2e-build-env.sh` 取实际生效的值，`apk-key.test.mjs` 扫描 App 读的 `process.env`，不在键里就失败。
- **Actions 缓存按分支隔离。** 键完全相同，别的 PR 也读不到：#34 存的 APK，#37 用同一个键查不到，又构建了一次（run 41468801018）。所以 PR 要复用别处的 APK，只能等 `main` 存过（读 `main` 的缓存这一条来自 GitHub 的文档，这个 PR 合并前没有实测过）。同一个 PR 第二次起能命中。
- **Actions 缓存总量到 10 GB 后最早用过的先被清掉。** 2026-11-02 已经有 10.5 GB，其中 Gradle 约 7 GB。被清只是多构建一次，不会测到旧代码。已关闭 PR 的缓存再也读不到，可以手动 `gh cache delete`。
- **整个 APK 每次构建都不一样，比较要看里面的内容。** 同一个键的两次构建（run 41460782478 和 41468801018）APK 的哈希不同，`assets/index.android.bundle` 和 `assets/app.config` 完全相同，所以 `compare-apk.sh` 比这两个文件。
- **汇总 job 要 `if: always()`，并且区分“跳过是对的”和“前面失败导致跳过”。** `CI 结果` 按 `changes` 的判断核对：要跑却是 `skipped` 算失败，否则 APK 没构建出来时 E2E 被跳过，结果还是绿的。
- **CI 模拟器偶尔和 adb 断开几秒，是模拟器那一侧关的连接。** adb server 记 `emulator-5554: connection terminated: read failed`，设备上 adbd 记 `write failed`，几秒后自己连回来。105 个 job 日志里 adb server 一次都没重启，logcat 里没有 OOM 和 App 崩溃，CPU steal 是 0，唯一记到现场的那次整机 CPU 只用了四成。分组以来约每 10 个分组 job 一次。排除过的：Maestro 进程反复启动（压测 681 次启动 0 次断开，重装和不重装驱动都一样）、`dismiss-anr.sh` 的轮询（只跑它的对照组 0 次），`adb track-devices` 在约 45 个带记录的 job 里也没看到被漏掉的断开。和两件事相关：开机后 50–112 秒（记到的 10 次里 6 次）；流程 03b 关飞行模式后 4–8 秒（3 次，每次都在 Wi-Fi 重新连上、默认网络切过去之后 1–2 秒，正是积压的 59 个上传开始传的时候，见 run 41574375290 第 5 次的 logcat）。流程 06、19 也关飞行模式，但没有积压的上传，没断过。样本太少，机制没有查到；Maestro 也有同样的报告（mobile-dev-inc/Maestro#3720）。所以不加等待、不改 `cores`，靠整组重跑兜住（见“测试方法”）。
- **`03b_upload_control` 是 adb 断开最常出现的地方。** 2026-12-15 同一小时里 #140（run 的 `files` 组，09:03）和 #143（09:01）各重跑了一次，都是这条流程报 `DeviceServerDiedException`，整组重跑后通过；两个 PR 都不改上传。同一天其余 6 轮 CI 四组都是 0 次。看到 `files` 组重跑先核对是不是这一条。
- **托管 Runner 可能整个失联，什么都留不下。** F-135 的 run 41987018962 里 `family` 组跑到 54 分钟时 GitHub 报 `The hosted runner lost communication with the server`：日志下载是 `BlobNotFound`，产物一个都没传，`CI 结果` 的断开统计里没有这一组，`e2e.sh` 的整组重跑也兜不住。同一份代码上一轮 16 分钟通过。没有现场就没法判断原因，只能重新推送再跑；如实记下 run id，不要当成通过。
- **系统镜像的下载偶尔拿到坏包。** 现象是 `Error on ZipFile unknown archive`，模拟器没起来 job 就失败了，什么现场也没有，1 分钟多一点结束（run 41465842346 的 `vaccine` 组）。四组各下载一次，碰上的机会多了，所以 `ci.yml` 先单独下载并只重试这一步。测试失败不重试。
- **`gh api .../actions/jobs/<id>/logs` 会拒绝输出日志。** 日志里有颜色转义，gh 报 `the response contains terminal escape sequences`，要加 `--allow-escape-sequences`，写进文件后再去掉转义。
- **开发服务的端口 55432、59000 在 Linux 的临时端口范围（32768–60999）里。** 新开的 Runner 上 docker 也可能报 `failed to bind host port for 0.0.0.0:59000 ... address already in use`：某个出站连接刚好用了这个本地端口（run 41572950825 的 `files` 组，模拟器还没启动就失败了）。`ci.yml` 一开始就用 `net.ipv4.ip_local_reserved_ports` 把它们留出来。本机的 `pnpm dev:infra` 理论上也会碰到，没遇到过。
- **被 `workflow_call` 调用的工作流里，`github` 上下文全是调用方的。** `github.ref_name` 是 `main` 而不是标签，`github.run_number` 是调用方的运行编号（新工作流从 1 开始），`github.event_name` 是 `schedule` 或 `workflow_dispatch`。`release.yml` 原来用 `GITHUB_REF_NAME` 当版本号、`GITHUB_RUN_NUMBER` 当 versionCode，直接被调用会发出叫 `main`、versionCode 倒退的 APK。现在版本号从输入取，versionCode 是上一版 Release 的 APK 里的加一（F-140）。依据是 GitHub 文档，还没有真实调用过。
- **用 `GITHUB_TOKEN` 推的标签（包括创建 Release 时打的）不会触发别的工作流的 `push: tags`。** 自动发版不能靠“打标签触发 `release.yml`”，所以改成 `workflow_call` 直接调用；反过来这也保证了同一个版本不会被发两次。
- **调用方和被调用的工作流用同名的 `concurrency` 组会互相等。** 调用方占着组，被调用的排在它后面，GitHub 判成死锁取消。`auto-release.yml` 用自己的 `auto-release` 组，部署和发布沿用被调用工作流里的 `deploy-backend`、`release-apk`。来自 GitHub 社区的报告，没有实测。
- **`run:` 里的中文弯引号会被 shellcheck 当成写错的引号（SC1111）。** `actionlint` 带上 shellcheck 时报 `This is a unicode quote`；shell 里的提示用「」，或者放在单引号里。

## 部署

- **psql 遇到错误默认继续执行，最后还退出 0。** 把备份导入已有表的库，报了 48 个错，数据没恢复，看起来却成功了。必须加 `-v ON_ERROR_STOP=1 --single-transaction`。
- **不完整的备份可能是合法的 SQL。** 先删库再导入时，截断的备份不报错，提交后是一个空数据库。清空之前先检查结尾的 `dump complete` 标记，`deploy/restore.sh` 就是这样做的。
- **同时有 `image` 和 `build` 的服务，拉取被拒绝时 Compose 会自动改成本机构建。** 没有发布过镜像时“方式 A”其实在构建，还能成功，所以这样测不出镜像的问题。
- **在本机验证生产配置时，`ports` 会合并而不是覆盖。** 覆盖文件要写 `ports: !override [...]`，否则还是会占用 80 和 443。`COMPOSE_PROJECT_NAME` 优先于文件里的 `name:`，不改 `backup.sh` 也能指向测试环境。
- **Supabase 的 Data API 默认能读 `public` 里的表，而 anon key 是公开的。** 没有 RLS 的话，知道项目地址就能读密码哈希和存储密钥。部署时要关掉 Data API，迁移里也开了 RLS 并收回权限，两道都要。
- **Supabase 免费版的 Direct connection 只有 IPv6。** GitHub Actions 连不上。迁移和 `pg_dump` 走 Session pooler（5432），函数走 Transaction pooler（6543）。
- **Supabase Edge Function 默认就近执行，不保证跟数据库同区域。** 实际从本机代理请求新加坡项目时落在东京；加 `x-region: ap-southeast-1` 后响应头 `x-sb-edge-region` 才显示新加坡。APK 构建通过 `EXPO_PUBLIC_API_REGION` 固定区域。
- **Supabase CLI 默认用 Docker 打包函数，镜像仓库连接失败会阻止部署。** 实际从 ECR、GHCR、Docker Hub 拉取 Edge Runtime 都遇到 EOF；`supabase functions deploy api --use-api --no-verify-jwt` 在真实项目成功部署同一份已生成的 bundle。
- **事务模式连接池不能跑 `pg_dump`，也不能用命名预处理语句。** 后者报 `prepared statement "xxx" does not exist`，只在语句落到另一条服务端连接时才出现，是偶发的。
- **`pg_dump` 不能比服务器旧，导出的文件也不能恢复到比它旧的 Postgres。** 用 18 导出的备份恢复到 16 报 `unrecognized configuration parameter "transaction_timeout"`。脚本用 `BACKUP_PG_IMAGE` 指定版本，Supabase 升级大版本时要跟着改。
- **`pg_dump --schema=public` 的结果里有 `CREATE SCHEMA public`。** 恢复前只能 `DROP`，不能再 `CREATE`，否则报已存在。
- **`age` 的口令模式只能交互输入，不能从环境变量读。** 无人值守的备份用 `openssl enc -pbkdf2 -pass env:`。`openssl enc` 不支持 GCM，没有认证，损坏靠 gzip 校验和和 dump 结尾的标记发现。
- **改服务端配额默认值后，要核对线上的 Secret 和函数版本。** Supabase 的 Secret 会覆盖代码默认值，而没设 Secret 的项目仍运行旧函数时也会保留旧默认值。`supabase secrets list` 显示的是 SHA-256 摘要，不是明文；本项目 2026-11-03 原先没有 `FAMILY_QUOTA_MB`，设置为 `102400` 后核对了摘要，并部署新版函数。

## 测试方法

- **vitest 的 `toEqual` 比较几 MB 的 `Uint8Array` 要几十秒，看起来像连接挂住了。** F-171 的分片测试比较 10 MB 的下载结果，超过 30 秒超时；加日志才看出请求早就返回了，是断言在逐个元素比较。大数组用 `Buffer.from(a).equals(Buffer.from(b))`。
- **回归测试要先在修复前的代码上看它失败。** 没失败过的测试不能证明它抓得到问题。这个项目里压测没能复现游标竞态，看到失败才发现测试本身不够。
- **用 `uiautomator` 或 Maestro 点 Toast 里的按钮可能点空。** 取一次界面要好几秒，Toast 已经消失，点击会穿透到下面的内容。E2E 构建已把 Toast 放长到 8 秒。
- **“断言失败、截图里弹层还开着”不一定是时序问题。** 这里实际是 Toast 盖住了弹层底部的按钮，真实用户也会点空。第一反应是怪测试时，先用真实操作顺序复现一遍。
- **`takeScreenshot` 的文件在 Maestro 的调试目录里。** CI 产物路径是 `maestro/<流程>/takeScreenshot/.artifacts/`，失败现场在 `maestro/<流程>/screenshots/`。
- **`takeScreenshot` 不能写绝对路径。** 新版 Maestro 报 `resolves outside this run's takeScreenshot output folder`，那一步失败，后面的步骤也不跑。手动走查时写相对路径，到 `--debug-output` 目录下的 `<流程>/takeScreenshot/` 里找。
- **Maestro 的 `${变量}` 不能写在花括号的行内写法里。** `tapOn: { id: ${APPEARANCE} }` 在 YAML 里先被当成嵌套的映射，整条流程 `Parsing Failed`，一步都不跑（F-161 走查）。写成两行加引号：`tapOn:` 下一行 `id: "${APPEARANCE}"`。
- **上传中 `uiautomator dump` 要等很久。** 进度条一直在动，实测 32 秒，界面已经变了。手动走查时用截图加坐标点击。
- **`uiautomator dump` 在界面一直有动画时会卡住。** 输入框光标闪烁、录音计时都会让它等不到空闲，`adb-ui.py` 看起来像挂了。这时用坐标点击和 `screencap`，或者先让输入框失去焦点。
- **E2E 构建走不到系统选择器，但不用为此重新编译。** 没动原生代码时，用 `expo export:embed` 打一个不带 `EXPO_PUBLIC_E2E` 的 JS 包，`hermesc` 编译后替换 CI APK 里的 `assets/index.android.bundle`，再 `zipalign`、`apksigner` 重新签名，几分钟就能走查真实的系统界面。
- **E2E 构建里同一个弹层点两次 `pick-media`，保存后只有一个文件。** 样例每次都写到同一个缓存路径，界面上有两个缩略图，保存时第一个把文件挪走，第二个就没了，时间线不显示 `共 2 项`（流程 14e 第一次在 CI 上这样失败）。要两个文件就先保存一个，再在修改里加一个，和流程 11a4 一样。
- **模拟器上全屏查看的快速滑动可能翻不过去。** `adb shell input swipe` 300 ms 的一次没翻页，600 ms 的在图片上和图片下方的黑底上都翻了（只试了这几次，原因没查）。Maestro 流程里翻页写明 `start`、`end` 和 `duration: 800`，再等页码变化。
- **测试整体没有输出时，先怀疑死循环。** 紧循环占满事件循环时，vitest 不会打印任何东西，只会超时。
- **测事务模式连接池要加反向对照。** 本地用 PgBouncer（`pool_mode=transaction`、`max_prepared_statements=0`）跑全部测试，再打开 `DB_PREPARE` 跑一次，要看到 `prepared statement does not exist`，才说明这个环境真的能发现问题。
- **底部标签页切走后不卸载，`useEffect` 只跑一次。** 家人页的用量因此一直是打开时的值，存储满了还写着“已用 0”。要在回到页面时刷新的数据用 `useFocusEffect`。
- **测试里有“现在几点”就可能只在某个时段失败。** 推送测试没关夜间安静，每天新加坡时间 23:00 到 07:00 必红，白天怎么跑都绿。
- **`while read` 循环里不能跑 `adb`、`maestro`。** 它们会读走循环的标准输入，后面的项被悄悄跳过。`pnpm e2e` 串行时因此只跑了第一组就报“全部通过”（run 的流程数 14，不是 37）。看到通过也要核对跑了多少条。
- **脚本里拿 `flock` 排队时，后台进程要关掉锁的文件描述符。** `e2e.sh` 启动的服务端继承了 fd 9，脚本退出后还活着，锁就一直不放，第二次调用卡到 CI 超时（串行模式 run 41468801018 跑了两小时才被取消）。启动时写 `9>&-`。
- **断开后不能只重跑那一条流程。** 流程不是幂等的：run 41551513433 里 03b 中途断开，重跑时第一次的同名回忆还在，“回忆已删除”的断言失败。`e2e.sh` 改成整组从头重跑一次（重装 App、新账号、新 `RUN_ID`，`verify-uploads.mjs` 只查新账号），只认这条流程的**第一个错误**是断开（`scripts/e2e-env-failure.mjs`）：断言失败之后才断开的，收尾时日志里也有 `device offline`，以前的 grep 会把它当断开重跑，掩盖断言失败。
- **Maestro 断开一次就不会自己重连。** 设备几秒后回来了，同一个 `maestro test` 进程后面的命令和流程全部失败（Maestro#3720，维护者说等 Maestro 3）。所以每条流程单独一个进程，判断断开前先等 `adb get-state` 连续几秒是 `device`，`adb wait-for-device` 一回来就返回，不够。
- **向上滚动后马上点按钮可能点空。** 列表还带着惯性，按钮一露出来就点，点下去时它已经滑走，弹层没打开，下一步才报“找不到元素”。这种失败时有时无（流程 11a；流程 19 滚到底点“退出登录”也这样，run 41775256799 和 41778765366 各失败一次，两个 PR 的下一轮 CI 都通过；流程 10a 点 `＋ 其他疫苗` 在 run 41822873334 也这样失败一次，截图里标题行已经滑出屏幕，run 41966067331 又一次，之后这一步加了 `centerElement: true`；流程 17a 最后向上滚回“地区”一行再点，在 run 41836513091 也是，截图里那一行只剩半截；加了 `waitForAnimationToEnd` 之后，main 的 run 41998674929 又一次，截图里“地区”一行已经滑到屏幕顶上看不见，之后这一步也加了 `centerElement: true`；流程 10a 恢复隐藏的剂次后向上滚回 `vaccine-row-6in1-1` 再点，2026-11-13 到 14 日并行的几个 PR 里反复失败（run 43440670659、43482030148，`vaccine-plan-time` 找不到），这一步也加了 `centerElement: true` 和 `waitForAnimationToEnd`；流程 11g 向上滚回 `trends-range-30` 再点，run 43527500149 只露出一条边就点了，点在状态栏上，30 天没切过去，同样处理；流程 09a 换到头围的空状态后卡片变矮、页面上移，直接点 `growth-add` 点在状态栏上，弹层没打开，main 上 run 43549883281、43558790961 连续失败，挡住了自动发版，同样处理）。滚动后先 `waitForAnimationToEnd`，再确认一次目标还在。**居中的要是接下来要点的那个元素**：09a 点 `growth-point-0` 前滚的是卡片顶上的 `growth-add` 并居中，点被推到底部标签栏下面，run 43573089117 找不到 `growth-point-0`，改成滚到这个点本身并居中。
- **`scrollUntilVisible` 一看到目标就停。** 滚到区块标题后再断言下面的内容，长列表时内容还在屏幕外。要断言哪一行就滚到哪一行。
- **本地连续构建后先释放内存。** Gradle 和 Kotlin 守护进程留在后台占几 G，模拟器会因此反复弹 System UI 无响应。先 `./gradlew --stop` 再启动模拟器；这时强杀 systemui 只会让它循环卡住。
- **E2E 的语言和地区不要依赖默认猜测。** CI 模拟器是 en-US，建档默认会猜成美国，后面所有 `喂奶 130ml` 都会变成盎司。流程 01 要明确选新加坡，改地区的流程结束时要换回来。
- **不要等“文件都上传好了”。** 它是 Toast，文件传得快时已经被下一个 Toast 换掉了，流程 11a 因此等满 60 秒后失败。等 `upload-card` 消失：上传失败时卡片还在，一样能发现问题。
- **不要用响应时间断言“两条路径耗时一样”。** 登录时邮箱是否存在的测试量过时间，机器繁忙时两边都算了 scrypt 也差了将近一倍，偶发失败。改成数 scrypt 的调用次数和参数（`login-scrypt.test.ts`）。
- **同时发两个请求不等于真的并发。** 删除账号的测试用 `Promise.all`，去掉家庭行锁照样通过：scrypt 耗时不同，两个事务根本没有重叠。要用另一个连接拿住锁，查 `pg_stat_activity` 确认两边都卡住了再放开（`deletion.test.ts`）。拿锁的连接池至少 2 个连接，否则查询等不到连接，整个测试超时。
- **`am kill` 杀不掉系统选择器下面的 App。** 选择器是半透明弹层，App 还是可见状态（`vis+1 TOP`），命令没有效果也不报错，“不保留活动”同样碰不到它。要先按 Home 让 App 进入后台（`cch`），或者 `adb root` 后 `kill -9`。每次都要对比前后的 pid，否则会把没生效的测试当成通过。
- **API 35 上 `legacy: true` 走不到全屏选择器。** `ACTION_GET_CONTENT` 被系统接管，打开的还是同一个 PhotoPicker，上限也还是 100。Android 12 及以下的 DocumentsUI 回退在这台模拟器上测不了。
- **长时间等待之后，`extendedWaitUntil notVisible` 可能不等够超时就失败。** 流程 03a 等完上传再等 Toast 消失，超时写的 15 秒，1.4 秒就报错；同一条命令紧跟在点击后面时能正常等。这时距上次交互已经约 28 秒，原因没有查证。先看失败现场的 App 是否正常，再看这一步是否真的需要。
- **单元测试绿了，原生行为不一定对。** 找回选择结果的重试逻辑测试全绿，模拟器上一跑就发现原生层根本不给结果。涉及系统界面和进程生死的修复，要看到模拟器上真的生效。
- **`adb input swipe` 太快时查看器不一定翻页。** 150 ms 的滑动在 main 和新分支上都有丢，400 ms 的不丢。看模拟器走查的结果时先看滑动是不是真的到位，别把这当成翻页的 Bug。
- **响应之后才写库的内容，测试里要先 `bg.flush()` 再做下一步。** “重发次数有上限”曾偶发失败（期望 429，实际 200）：验证码在响应后才写，写入如果落在下一轮的 `skipCooldown` 和请求之间，这次请求就在冷却期里，不计数也返回 200。平时失败率低，多跑几次未必看得到；要在写入前等 30ms、`skipCooldown` 后等 100ms 才能稳定复现。
- **网页走查不用装 Playwright。** 仓库里没有它，`npx` 要临时下载。本机的 `/usr/bin/chromium --headless=new --remote-debugging-port=…` 加 Node 自带的 `WebSocket` 发 DevTools 协议就够了：`Emulation.setTimezoneOverride` 设时区、`Emulation.setDeviceMetricsOverride` 设 390×844、`Runtime.evaluate` 点按钮和读文字、`Page.captureScreenshot` 截图，`Runtime.consoleAPICalled` 和 `Log.entryAdded` 收控制台报错。语言用启动参数 `--lang`（F-133 的走查脚本约 100 行）。
- **本机浏览器看分享页时，服务端的签名链接要指向 `localhost`。** `.env.example` 的 `S3_PUBLIC_ENDPOINT` 是给模拟器的 `10.0.2.2:59000`，宿主机上连不到：造数据时传文件直接失败（`fetch failed`、`other side closed`），页面上的图片也打不开。F-136 走查另起一个服务端（同一个库，`S3_PUBLIC_ENDPOINT=http://localhost:59000`、另一个端口），造数据和分享页都连它，模拟器仍连原来那个。
- **页面的日期和钟点要写明按谁的时区算。** shared 里的格式化函数都读运行环境的时区，服务端和对方的浏览器都不是分享者的时区。本机时区和分享者相同时什么都看不出来，走查要把浏览器设成另一个时区（`timezoneId`）。
- **`testID` 不能用翻译后的文字生成。** `self-妈妈`、`milestone-第一次抬头` 都是从文字来的，英文下就变了。固定用中文原文（`messagesFor('zh')` 或数据里的 `id`）。
- **脚本里 `process.exit` 会截断管道里还没写完的输出。** `check-i18n` 报几百条时，`| grep` 只收到前面一部分，看起来问题比实际少。用 `process.exitCode`。
- **换语言后又被换回去：家人页的 `refreshMe` 和 `updatePrefs` 有竞态（没有修）。** PR #91 的 run 42150592911 里，流程 18a 点 `lang-zh` 后弹层关了（界面重新挂载过），17 秒后还是英文，`Language · English`，logcat 没有报错。之前 25 次失败的 CI 里没出现过。推测的原因（看代码，没有复现）：`updatePrefs` 先在本机改 `me.prefs`，再发 `PUT` 给服务端；重新挂载后家人页的 `useFocusEffect` 马上调 `refreshMe`，`GET /me` 如果比 `PUT` 先被服务端处理，返回的旧 `locale: 'en'` 就被 `persistMe` 写回本机。这个 PR 没有改这些代码，只重跑了失败的 job。要修的话，`refreshMe` 拿到响应时，如果这期间本机改过设置，就不能用响应里的 `prefs` 覆盖本机。
- **E2E 流程的断言常常靠别的流程撑开的页面才成立。** 流程分组后才暴露出两个：页面短了，`scrollUntilVisible` 看到只露出一点的那一行就停，下面的状态还在屏幕外（16）；前面的记录没被挤出屏幕，“撤销后 `Feed 120ml` 不见了”看到的是流程 02a 的另一条 120ml（18a）。滚动要滚到断言的那一行，断言不见了的内容要在同组里独一无二。挪流程到别的组时要在 CI 上跑一遍，不能只看依赖表。
- **滚动区里只露一点的元素，Maestro 也算 100% 可见。** 系统给的坐标是裁剪后的：流程 16 失败时 `vaccine-row-bcg` 报的是 `[103,2081][979,2137]`（标签栏从 2140 开始），截图里只看得到文字的上半截，里面的状态还不在层级里。`visibility percentage 100%` 是对裁剪后的框算的，所以 `scrollUntilVisible` 不继续滚。页面上方的文案变长也会把下面的行挤到这种位置（F-126 的提示卡变长后，流程 24 的“等待发送”就在屏幕外），滚动时加 `centerElement: true`。
- **开关按钮只靠“写好后 500 ms 内不算”挡不住连点。** 睡眠按钮在机器负载很高时，Maestro 间隔 100 ms 的两下实际隔得更久，第二下落在 500 ms 之后，又记成了“睡了 0分钟”（同一个流程负载低时通过）。现在还比较按钮画出来时的状态：点的是“睡眠”而记录里已经在睡，就什么都不做。
- **连点测试里，后面几下会落在弹层收起之后的页面上。** E2E 构建里弹层收起没有动画，`tapOn` 带 `repeat` 时第一下保存、弹层马上消失，第二、三下点到下面的底部标签，流程 01a 第一次就这样停在了“资料”页，后面的流程也找不到今天页。连点之后先关掉可能打开的弹层，再点 `tab-today` 回来。
- **保存后的 Toast 会盖住列表最下面那一行。** 流程 02a 改完 90ml 马上点 130ml，那一行正好在 Toast 下面，点到的是 Toast，详情没打开，下一步找不到 `event-edit`（soak run 41565539665，日志里这次点击后没有“Something has changed”）。流程 11a5 改完卡介苗日期马上再点这一行也一样，截图里 Toast 正好盖着它（PR #85 的 run 42003973703）。点靠近底部的行之前先等 `toast` 消失。
- **系统相册里的照片不随卸载消失。** 只查“有没有那张照片”的话，重跑或本地第二次跑时，上一次存的照片会让流程 14b 的检查直接通过。`e2e.sh` 比较这一次前后的张数。
- **开发用的 S3 是大家共用的，发布清单放在默认前缀会互相挡住。** 发布脚本不把清单覆盖成更低的 versionCode，E2E 的假版本（versionCode 2000000000、APK 被换过）要是写进默认的 `releases/android/`，之后谁在本机手动发布都会被拒，连到这个前缀的 App 也只会看到坏版本。`e2e.sh` 用 `releases-e2e/android/`，手动测试另起一个前缀（服务端和发布脚本都设 `APP_RELEASE_PREFIX`）。
- **不要断言“这是最后一条迁移”。** `preview.test.ts` 写过 `migrations.at(-1)` 包含 `'preview'`，下一个追加迁移的人就把它弄红了。要守护的是相对顺序，断言它排在谁之后。
- **只给测试用的服务端变量不用写进 `.env.example`。** `e2e.sh` 启动服务端时在进程环境里给（比如 `FEEDBACK_*` 指向假 GitHub）：`node --env-file` 遇到进程环境里已有的变量不覆盖，以进程环境为准。写进 `.env.example` 的话，集成测试和本地开发也全都带上了。
- **本机连着真机时，adb 和 Maestro 都要指定模拟器。** 无线调试的手机会自己连上（`adb devices` 里多一台），裸 `adb` 报 `more than one device`，Maestro 自己挑设备，`launchApp: clearState` 落到真机上会清掉家里正在用的数据。手动走查一律 `adb -s emulator-5554`、`maestro --device emulator-5554 test`，看 `maestro.log` 的 `Selected device` 确认。
- **换包走查的 APK 不要放在 `/tmp`。** 这台机器的 `/tmp` 是 tmpfs，Claude Code 的临时目录有配额，一个 E2E APK 就 46 MB，复制、去签名、对齐、重签各一份，几个 Agent 叠起来就满了：`zip -d` 写到一半失败，留下一个 31 MB 的坏 APK，之后连命令输出都写不进去（F-127 走查时遇到）。放到 worktree 的 `.artifacts/` 下（已忽略），用完删掉。
- **`pnpm e2e` 里的 adb 和 Maestro 没有指定设备。** `scripts/e2e.sh` 用的是裸 `adb`（安装、卸载、关飞行模式）和不带 `--device` 的 `maestro test`，真机连着时（`adb devices` 里有 `adb-…._adb-tls-connect._tcp`）不能直接跑。F-130 本地验证时照着 e2e.sh 的步骤另写了脚本，`adb -s emulator-5554`、`maestro --device emulator-5554`，同样先拿模拟器的锁、启动 8787 上的服务端、调 `fake-release.sh`。 `pnpm emulator`（`emulator.sh`）也是裸 `adb`：真机连着时它照样把模拟器拉起来，但 `adb wait-for-device` 报 `more than one device/emulator` 后脚本退出，模拟器还在开机（F-136 遇到），自己用 `adb -s emulator-5554 shell getprop sys.boot_completed` 等。
- **本地 `maestro test` 不加 `--test-output-dir` 时，`takeScreenshot` 的图存在 `~/.maestro/tests/<时间>/<流程>/takeScreenshot/` 下，不在当前目录的 `.artifacts/`。** issue #105 走查时以为截图没存，其实要从那里拷出来。另外 `{ id: appearance-${APPEARANCE}, selected: true }` 这种一行写的映射里带 `${}` 会整条流程解析失败（`Parsing Failed`，什么都没跑），带变量的选择器写成多行。
- **同一台模拟器上不能同时跑两个 `maestro test`。** 前一个还在跑流程 18 时又起了一个，新的那个每条流程几毫秒就失败，日志是 `DeviceServerDiedException ... during 'deviceInfo'`，看起来像模拟器坏了。自己手动跑之前先 `pgrep -f maestro.cli`，后台跑的命令要等它真的退出（等待脚本超时不等于 Maestro 结束了）。
- **机器忙时 `scrollUntilVisible` 30 秒滚不到疫苗本底部。** 几个 Agent 同时编译、跑模拟器时宿主机负载到 27，每次点击要 20 秒，流程 17a 滚到三十多行免疫规划表下面的自费疫苗卡片时超时，紧接着流程 18 启动 30 秒还停在开屏。滚到页面很下面的元素给 90 秒，失败时先看 `uptime`，别急着怀疑代码。
- **模拟器睡眠时 Maestro 的截图全黑，第一步就找不到元素。** 日志里 App 正常启动（`Running "main"`），看起来像 JS 包坏了。先 `adb shell input keyevent KEYCODE_WAKEUP`、`wm dismiss-keyguard`，`dumpsys power` 里 `mWakefulness=Awake` 再跑。
- **E2E 里要在服务端配置里写死的账号，邮箱只能是固定的。** `e2e.sh` 启动服务端时还没有 `RUN_ID`，`FEEDBACK_VIEWER_EMAILS` 只能写 `feedback-maintainer@example.test`。本地开发库跨次保留，上一次留下的同名账号还在别的家庭里，邀请会失败；`feedback-maintainer.js` 先登录、用密码正常删除这个账号，再注册、加入这次的家庭。
- **弹层换成确认之后，“删除按钮不见了”的断言马上就成立。** 很多流程点了删除就等 `notVisible: { id: event-delete }` 或弹层标题消失，加了确认弹层（F-132）后，内容一换这些等待就过了，记录其实还在，后面的步骤才失败或者看到的是错的状态。点删除后要先点 `delete-sheet-confirm`（找不到就失败），再等记录本身不见了；取消的断言要等 `delete-sheet-cancel` 消失后再看记录还在。
- **E2E 脚本里写死的记录 id 不能和别的脚本撞。** `mom-joins.js`、`mom-logs-two.js` 用了 `11111111…`、`22222222…`、`33333333…` 开头加 `RUN_ID` 的 id，新脚本照着写成 `33333333…` 的证件，服务端发现这个 id 已经是别的集合，按规则拒绝（`forbidden`），脚本不看 `rejected` 就当成成功，App 里等 40 秒等不到（F-137 第一次本地走查）。新脚本换一段前缀，并且检查同步响应的 `rejected` 是空的。
- **Maestro 不要断言几秒后自己消失的状态。** “复制链接”原来点了变成“已复制”、两秒后变回来，Maestro 点完要等界面稳定（Android 13 起系统还弹出剪贴板提示），断言时字已经变回去了，流程失败。界面上的确认要么一直留着，要么断言更持久的结果。
- **开发机磁盘剩下不到 1% 时，SeaweedFS 一个新卷都不建，所有上传 500。** 日志是 `disk free 0.84% < required 1.00%`、`Not enough data nodes found`、`No writable volumes`，和卷位用满的报错很像，新起一个容器也一样（它看的是宿主机的磁盘）。2026-11-06 根分区 99% 满时遇到。不去动别人共用的容器，自己起一个：`docker run -d -p 59110:9000 -v <tmpfs 上的目录>:/data -v deploy/dev/s3.json:/etc/seaweedfs/s3.json:ro chrislusf/seaweedfs server -dir=/data -volume.max=100 -volume.minFreeSpace=200MiB -s3 -s3.port=9000 -s3.config=/etc/seaweedfs/s3.json`，再用 `TEST_S3_ENDPOINT=http://localhost:59110` 跑 `pnpm test:server` 和 `pnpm test:edge`（`edge-smoke.ts` 从 F-141 起也认这个变量）。`cloud-backup.test.ts` 的脚本和读回用的都是 `.env.example` 里的 59000，换不了，这时它的 5 条会失败（`curl: (22) … 500`），要等磁盘空出来或者看 CI。
- **被底部标签栏盖住的行，Maestro 也算“看得见”。** `scrollUntilVisible` 找到一行就停，这一行可能正好在标签栏后面，接着断言它的说明文字就失败。家人页设置里每多一行，下面那些行的位置都会变（F-141 加了“分享设置”后，流程 23 的 `检查更新` 在 run 42222130108 这样失败）。要读一行的说明文字或点它，滚动时加 `centerElement: true`。
- **量列表性能要和数据少的账号比，不看绝对值。** 本机模拟器用 swiftshader 软件渲染，十段回忆的账号滑动时卡顿帧也有 36–100%，帧时间本身没有意义。F-150 的做法：同一个 CI APK 换 JS 包（只换回忆页的代码，连 8804 上的服务端），同一台模拟器，造一个 10 段回忆和一个 300 段回忆的账号，每轮冷启动后 `dumpsys gfxinfo <包名> reset`，点开、滑动，再取 `framestats` 和 `dumpsys meminfo`，各跑三轮取中位数。Android 15 的 `framestats` 只有 `InputEventId`，没有输入事件的时间，从第一个 `HandleInputStart` 不为 0 的帧算起。造数据时照片要上传 `thumb` 并在记录里写 `hasThumb: true`，否则 App 退回去取原图，量的就不是同一件事。脚本没有放进仓库，做法写在 issue #112。
- **测试里还原时区不能写 `process.env.TZ = originalTz`。** 没设过 `TZ` 时 `originalTz` 是 `undefined`，赋值后变成字符串 `"undefined"`，Node 当成 UTC，同一个文件后面的测试悄悄换了时区（F-145 的 `trends.test.ts` 因此有 8 条按本地时间算的用例失败，单独跑却通过）。原来没有就 `delete process.env.TZ`。
- **`cmd locale set-app-locales` 换不了 App 的语言。** E2E 包没选过语言时固定中文（见流程 18a），要看英文截图就在家人页设置里点 `open-language` → `lang-en`。
- **Maestro 看不出文字断没断行。** `below`/`above` 只比上边缘，`leftOf`/`rightOf` 只比左边缘。F-151 的流程 18c 用 `height` + `tolerance` 按一行的像素高度找钟点（pixel_6，本机和 CI 一样）；正则 `\d{2}:\d{2}` 还会匹配状态栏的时间，要加 `childOf: { id: today-screen }`，第一次没加时修复前的 App 也通过了。
- **Maestro 按 id 点的是元素的中心坐标，叠在一起的透明点击区点到的是最上面那个。** 生长曲线上一分钟内记的两个点几乎在同一个位置，`tapOn: { id: growth-point-0 }` 落在 `growth-point-1` 的点击区里（按坐标推断）。所以点已选中的点会换成叠在下面的前一个（`nextSelection`），流程 09、09a 按这个规则断言，CI run 43446601208 通过；改点击逻辑时要一起改流程。
- **资料页上面多一行，下面不滚动就断言的流程会失败。** F-148 在出生档案里加了“性别”一行，流程 04 从证件页返回后直接 `assertVisible: 2 个文件`，证件夹的卡片被推到第一屏底下只露出上半截，CI run 43439312610 失败。断言资料页上靠下的内容前先 `scrollUntilVisible` 到要断言的字。反过来，`assertNotVisible` 的断言在元素被推出屏幕时会白白通过（05a 的 `doc-card-护照` 就是这样），加内容时要想到。往上滚也一样：流程 09a 往回滚到出生档案的 `birth-sex` 时，这一行刚算“看得见”就停了，值 `女孩` 还压在屏幕顶边，CI run 43460180233 失败；改成滚到值本身并 `centerElement: true`。
- **CI 模拟器偶尔整轮都没有 Wi-Fi。** run 43492088930 第一次运行时 vaccine 组的截图从流程 09a 起状态栏就只有 `3G`，流程 23a 打开了“仅在 Wi-Fi 下自动下载”，等 60 秒也没有下载，断言 `已下载好` 失败。和这个 PR 的改动无关，`e2e-env-failure` 只认 adb 断开，不会自动重跑；先看失败截图的状态栏，确认是网络后手动重跑失败的 job（重跑后通过）。
- **E2E 里“昨天的某个时刻”和“过去 24 小时”放在一起，零点后就不成立。** 11a1 补记到昨天、再断言它不在过去 24 小时里：零点刚过时昨天 23 点、凌晨 3 点都还在 24 小时里，CI 在那个钟点跑就会红。要它一定在 24 小时外就用 `前天`（F-172）。
- **删除后紧接着点页面底部的按钮，可能点在 Toast 的 `撤销` 上。** E2E 构建的 Toast 留 8 秒，页面短（只跑了依赖的流程）时 `补记` 正好在它下面，点下去刚删的记录又回来了，后面找不到菜单。先 `extendedWaitUntil notVisible toast-undo` 再点（11a1，F-172）。
- **本机同时跑几套 `pnpm test:server` 会互相拖到超时。** 单独跑一套约 8–10 分钟；2026-12-15 两个工作区同时跑（另一个会话还在用模拟器，负载 18 左右），10 分钟的时限内都没跑完。多个分支要验证时排队串行跑，后台命令的时限放宽到 30 分钟以上。
- **断言前等固定的毫秒数、或者每条用例重新加载大模块的测试，机器忙时会失败。** 2026-12-15 两个会话同时跑检查和模拟器（负载 50–70）时反复遇到两种：① `data.test.ts` 的“S3 返回错误（如链接过期）时重新申请链接重试”等 30 毫秒就断言重试了两次，报 `expected 1 to be 2`；改成 `vi.waitFor` 等到重试真的发生。② `widgetRefresh.test.ts`、`widgetFeedback.test.ts` 每条用例 `vi.resetModules()` 后重新 `import` controller，光加载就超过默认的 5 秒时限，用例超时；这两个文件的时限放到 30 秒（断言用假定时器，不受影响）。改后负载 63 时 mobile 整套连跑两次 983 条都过，改之前同样负载下两次都有失败。`data.test.ts` 里还有 8 处固定的 `setTimeout` 等待没有动，再遇到按 ① 的办法改。
- **Maestro 按 id 点遮罩，点的是它的正中，那里多半被弹层盖着。** `tapOn: { id: sheet-scrim }` 在高的弹层（`记下这一刻`）上点到的是弹层自己，什么都不会发生，这一步还是 COMPLETED。点遮罩用坐标 `point: "50%,10%"`（流程 14f）。
- **Maestro 和默认的 `uiautomator dump` 都看得到对读屏隐藏的节点。** `importantForAccessibility="no-hide-descendants"` 藏起来的页面，Maestro 照样 `assertVisible`、照样点得到（F-180 试过：喂奶弹层开着时断言后面的 `action-diaper` 不可见，失败）。要核对“读屏看不到”，用 `adb shell uiautomator dump --compressed /dev/tty`，它只列对读屏重要的节点。好处是给页面加这类属性不会弄坏已有的流程。
- **界面每秒重画时，Maestro 点不到几秒就收起的 Toast。** 亲喂计时每秒走一次字，Maestro 每一步都等界面静下来、取一次界面又要几秒：`tapOn: toast-undo` 找到了元素，真正点下去是 27 秒后，Toast（E2E 构建 8 秒）早就收了，点击落在下面的按钮上，这一步还显示 COMPLETED；紧跟着点则是找不到元素（F-176，本机模拟器）。要在这种画面上撤销，把入口做成画面上留得住的按钮；不动的页面上的 Toast，点了操作马上 `tapOn: toast-undo`，中间不截图、不做别的断言。
- **合并几个互不相关的 PR 时，可以在“最新 main 合并进这些分支”的结果上本地跑一遍，再一起合并。** `git merge` 出来的树和 GitHub 依次合并的结果是同一棵（合并后用 `git rev-parse origin/main^{tree}` 核对过），不用每合并一个就让其余的 rebase、再等一轮 CI。前提是每个 PR 自己的 CI 已经全绿。

- **在模拟器上复现半开连接、测后台补传（F-199）。** 服务端换到 8788，`scripts/fault-proxy.py` 在 8787 转发，`/mode/blackhole` 把开着的连接冻住、之后也不恢复，和换网络后 NAT 表项被丢掉一样；修之前的 APK 这样一卡，划掉重开都传不上去（上传的前台服务让进程活着），只有杀进程才好。几个容易做错的地方：
  - `/mode/refuse` 只挡新连接，长轮询的 keep-alive 连接照常转发，造“传不上去”要用 blackhole 或飞行模式。
  - `am force-stop`、Maestro 的 `stopApp` 和默认的 `launchApp`（会先 force-stop）都会让系统丢掉这个 App 的 JobScheduler 任务，测 WorkManager 时只能用 `adb shell monkey -p <包名> -c android.intent.category.LAUNCHER 1` 打开、`am kill` 或从最近任务划掉（`am stack remove <taskId>`）。
  - 进程是不是被划掉的那次杀了，看 `pidof` 前后是不是同一个；有上传时前台服务会留住进程。
  - Android 14 起 WorkManager 的任务带“灵活”约束，息屏时系统会攒着跑：设的 30 秒延迟，锁屏后实际约 2 分钟才跑。Doze 用 `dumpsys deviceidle force-idle` 进、`step deep` 到维护窗口。
  - 任务有没有跑看 logcat 的 `WM-WorkerWrapper: Worker result ... PendingSyncWorker`，冷启动看 `ActivityManager: Start proc ... for service {...SystemJobService}`。
- **测试里用 `as` 造出来的假数据，类型多了必填字段也不会报错，要到运行时才炸。** `UploadRecords` 加了 `events`（F-200），`uploadControl.test.ts` 的 `records()` 是 `{ moments: [], documents: [], babies: [], ...over } as …`，类型检查全过，跑起来 6 条 `Cannot read properties of undefined (reading 'map')`。给共用的类型加必填字段后，除了看类型检查，还要搜一遍测试里造这个类型的地方。
- **Maestro 看得见弹层后面的页面。** 弹层开着时后面的页面对读屏隐藏了，但 Maestro 的 `assertVisible`、`tapOn` 照样能匹配到后面时间线上的字：流程 02d 里 `完成` 没点上（被 Toast 盖住），下一步“时间线上出现了这一行”却通过了，再下一步点这一行其实点在弹层上，到第三步才失败，离真正出错的地方隔了两步。点了收起弹层的按钮之后，先等弹层里的元素消失（`extendedWaitUntil: notVisible`）再断言后面的页面。
- **时间线上的行在哪里，取决于记录有没有跨分钟；流程里点靠下的行之前先等 Toast 消失。** 相邻两行不在同一分钟时中间多一行间隔的字（F-175），下面的行往下推约 40dp。流程 01a 点 `醒了` 之后马上点时间线最下面的睡眠行：喂奶和尿布在同一分钟时这一行在 Toast 上面，跨了分钟就被推到 Toast 后面，点在 Toast 上，记录打不开。F-200 给尿布那一段加了几步，两条记录隔得更久，跨分钟更常见：PR #162 的 CI 通过，合并后 `main` 的 run 51384214158 在这里失败。点 Toast 可能盖住的行之前先 `extendedWaitUntil: notVisible: { id: toast }`。改流程时多加的步骤也会改变后面记录的时间，本地过了几遍不说明不会跨分钟。


## 并行开发

- **`.claude/worktrees/` 必须被忽略。** 否则 `git add -A` 会把子 Agent 的 worktree 当成嵌入仓库提交，Biome 也会因为嵌套配置报错。
- **服务端集成测试每次运行用独立的数据库。** 以前用 `TRUNCATE`，两个 Agent 同时跑会互相删数据。不要改回去。
- **模拟器只有一台。** `scripts/e2e.sh` 用文件锁排队，手动用 `adb-ui.py` 前先确认没有 E2E 在跑。
- **带新迁移的分支不要连共用的开发库起服务端。** 服务端启动时会跑迁移，`schema_migrations` 只记序号：这个分支把第 N 条记成已执行，另一个分支也在第 N 条加了不同的迁移，连上同一个库时它的迁移就被跳过了，表现成“列不存在”。走查时另建一个库（`docker exec xiaodouya-dev-postgres-1 psql -U xiaodouya -d xiaodouya -c "CREATE DATABASE xiaodouya_<编号>"`，`DATABASE_URL` 指过去），集成测试本来就每次新建库，不受影响（F-133）。
- **本地开发库是共用的，别的端口起的服务端也会处理别人留下的队列。** F-126 走查时 8817 上的服务端顺手把别的 Agent 流程 24 留下的排队反馈补发到了自己的假 GitHub（反馈的补发是全库的）。核对假 GitHub 收到的内容时按这次的 `RUN_ID` 找，不要按条数或编号。
- **换包走查想连独立端口的服务端，要在打 JS 包时改地址。** E2E 构建的服务端地址 `EXPO_PUBLIC_API_URL`（`10.0.2.2:8787`）是打包时写进 JS 的，装好之后改不了。F-138 走查时 `expo export:embed` 前设 `EXPO_PUBLIC_API_URL=http://10.0.2.2:8838`（其余照 `scripts/e2e-build-env.sh`），服务端起在 8838、连独立的库，就不碰别人 `e2e.sh` 复用的 8787。
- **8787 端口已有服务时，`e2e.sh` 会直接复用它。** 那可能是别的分支的代码，脚本会打印警告。改了服务端就先停掉旧服务。
- **走查脚本 `source apps/server/.env.example` 会把 `PORT` 改回 8787。** F-135 走查时先设了 `PORT=8828` 再 `source`，服务端起在了 8787 上（约一分钟后发现停掉），正好是别人 `e2e.sh` 会复用的端口。`PORT`、`DATABASE_URL` 一律在 `source` 之后再设，起来后看日志里打印的端口。
- **Biome 不要格式化 Markdown。** 它会重新对齐表格列宽，改一行就动到整张表，并行开发时 `PROGRESS.md` 必然冲突。已在 `biome.json` 里排除。
- **`/tmp` 是按用户限额的内存盘，几个会话共用。** 写满后连命令输出都会丢。大文件（测试图片、APK）放 worktree 的 `.artifacts`。
- **子 Agent 的 scratchpad 和主会话是同一个目录。** 目录名里是会话 id，不是 Agent 自己的。`/tmp` 配额满时不要清 `scratchpad/*`：里面有别的 Agent 和主会话的文件。自己的临时文件放 worktree 的 `.artifacts/`。
- **`flock` 排队不等于拿到锁。** 后台挂着 `flock ... sleep` 时要确认它下面已经有 `sleep` 子进程，别的会话可能抢在前面。长任务要算好时间，不要跑到锁到期之后；收尾的命令直接用 `flock` 包住。
- **杀掉 `flock` 进程不会释放模拟器锁。** `flock 锁文件 sleep 3600` 里的 `sleep` 继承了锁的文件描述符，只杀 `flock` 锁还在，别人一直排队。要杀 `sleep`（或整个进程组），再用 `stat -c %i 锁文件` 得到 inode，`grep :<inode> /proc/locks` 确认已经放掉。
- **在 `flock` 里启动模拟器，锁会被后台的 qemu 带走，所有人永远排队。** `flock 锁文件 命令` 把锁的 fd 3 交给子进程，`scripts/emulator.sh` 原来 `nohup emulator … &` 不关 fd，qemu 继承了它，脚本退出后锁仍被占着（2026-11-13，9 个 Agent 并行时三个会话一起卡住，`ls -l /proc/<qemu pid>/fd` 里能看到锁文件；qemu 的父进程已经是 systemd）。`emulator.sh` 现在启动前关掉 0、1、2 以外继承的 fd。排队统一用 `flock -o 锁文件 命令`，`-o` 在执行命令前就关掉锁的 fd，命令里再起什么后台进程都带不走锁。排查谁占着锁：`for p in /proc/[0-9]*; do ls -l $p/fd 2>/dev/null | grep -q 锁文件名 && echo $p; done`。
- **量 JS 耗时要用 Hermes 字节码的包，打点用 `console.log`。** release 包里 `console.log` 照样进 logcat 的 `ReactNativeJS`，`adb logcat -v epoch -s ReactNativeJS:V` 能拿到。issue #111 用 CI 的 E2E APK 换 JS 包（见“构建还没打完 JS 包时不要改源码”那条），打包时把 `EXPO_PUBLIC_API_URL` 指到自己的端口，假数据用 `/v1/sync` 每批 500 条写进服务端，登录后让 App 自己拉。每次测量都会多记几条，等拉取完成不能按固定条数判断。3 年数据（约 25,000 条）时切到回忆、资料页后，`adb-ui.py` 好几次 20 秒内读不到 `tab-family`（改前改后都这样），原因没查。
- **两次拿锁之间，模拟器上的 App 可能已经被别的 Agent 换掉。** 包名都是 `com.gchust.xiaodouya`，F-139 走查时第二次拿锁不重装、接着跑，打开的是别人刚装的构建（深色主题、没有新按钮），差点当成自己的 Bug 去查。每次拿锁都重装自己的 APK、从建账号开始跑；`setsid npx …` 起的服务端要按端口找进程杀掉，只杀记下的 pid 可能留下 node，下一次同端口起不来，就连上了旧的那个。
- **给整块对象套一层调用时，别让格式化把它整体缩进一格。** F-142 一开始写成 `themedStyles(() => StyleSheet.create({...}))`，Biome 把 41 个文件的样式表全部多缩进一层，差异里删了 1644 行，和并行分支必然冲突。改成 `themedStyles(() => ({...}))`：最后一个参数是返回对象的箭头函数时，Biome 和 Prettier 一样把它贴在同一行，缩进不变，删的只剩 341 行。机械替换写成脚本（`scripts/codemod-themed-styles.mjs`），rebase 后再跑一次。
- **PROGRESS 的新编号要看所有进行中的分支，不能只看 `main`。** F-153（搜索）一开始在 `main` 上看到最大是 F-143，认领了 F-144，`feat/breastfeeding` 同时也认领了 F-144，两个 PR 都开着才发现，只好改号。认领前 `git fetch` 后用 `git grep -o '^| F-1[0-9][0-9] ' origin/<分支> -- docs/PROGRESS.md` 把开着的分支都看一遍，挑一个没人用的。
- **本机 adb 上可能连着真手机（无线调试）。** F-151 走查时 `adb devices` 里除了 `emulator-5554` 还有一台小米手机，不带 `-s` 的 `adb` 报 `more than one device`，Maestro 则直接挑了手机，装驱动时被手机拦下（`INSTALL_FAILED_USER_RESTRICTED`）。走查脚本里 `export ANDROID_SERIAL=emulator-5554`，`adb` 一律带 `-s emulator-5554`，Maestro 带 `--device emulator-5554`。
