type Text = string | number;

/** shared 里领域函数用的文字。 */
export const domain = {
  medicineSuggestions: ['维生素D', '益生菌', '退烧药'] as readonly string[],
  time: {
    dayNumber: (day: Text) => `第 ${day} 天`,
    daysBeforeBirth: (days: Text) => `出生前 ${days} 天`,
    notBorn: '还没出生',
    bornToday: '今天出生',
    days: (days: number) => `${days} 天`,
    months: (months: number) => `${months} 个月`,
    monthsDays: (months: number, days: number) => `${months} 个月零 ${days} 天`,
    years: (years: number) => `${years} 岁`,
    yearsMonths: (years: number, months: number) => `${years} 岁 ${months} 个月`,
    /** 小时为 0 时不传。 */
    duration: (hours: number, minutes: number) =>
      !hours ? `${minutes}分钟` : minutes ? `${hours}小时${minutes}分` : `${hours}小时`,
    monthDay: (date: Date) =>
      `${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`,
    fullDate: (date: Date) =>
      `${date.getFullYear()}.${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`,
    dateHeader: (date: Date) =>
      `${date.getMonth() + 1}月${date.getDate()}日 · 星期${'日一二三四五六'[date.getDay()]}`,
    shortDate: (date: Date) => `${date.getMonth() + 1}月${date.getDate()}日`,
    /** 12 小时制的钟点，`hour` 是 1–12，`minute` 已经补成两位。 */
    clock12: (hour: number, minute: string, pm: boolean) =>
      `${pm ? '下午' : '上午'}${hour}:${minute}`,
    /** 12 小时制下时刻下拉里的“时”。 */
    hour12: (hour: number, pm: boolean) => `${pm ? '下午' : '上午'} ${hour}`,
  },
  /** 服务端发给家人的推送。 */
  push: {
    title: (name: string) => `${name} 刚刚记录了`,
    untitledMoment: '记下了新的一刻',
  },
  events: {
    wee: '尿尿',
    poo: '便便',
    both: '尿尿 + 便便',
    feed: (amount: string) => `喂奶 ${amount}`,
    diaper: (kind: string) => `换尿布 · ${kind}`,
    slept: (duration: string) => `睡了 ${duration}`,
    sleeping: (duration: string) => `睡觉中 · 已 ${duration}`,
    temp: (value: string) => `体温 ${value}`,
    med: (name: string, dose: string | undefined) => `吃药 · ${name}${dose ? ` ${dose}` : ''}`,
    bath: '洗澡',
    solids: (food: string) => `辅食 · ${food}`,
    growth: (weight: string, length: string, head?: string) =>
      `体重 ${weight} · 身长 ${length}${head ? ` · 头围 ${head}` : ''}`,
    vaccine: (name: string) => `接种 ${name}`,
    summary: (feeds: number, volume: string, diapers: number, sleepHours: string) =>
      `喂奶 ${feeds} 次 · ${volume}　尿布 ${diapers}　睡 ${sleepHours}h`,
    /** 有亲喂时的摘要，`feedParts` 是 `瓶喂 330ml`、`亲喂 1小时10分`，按顺序用 · 连起来。 */
    summaryMixed: (feeds: number, feedParts: string[], diapers: number, sleepHours: string) =>
      `喂奶 ${feeds} 次 · ${feedParts.join(' · ')}　尿布 ${diapers}　睡 ${sleepHours}h`,
    bottlePart: (volume: string) => `瓶喂 ${volume}`,
    breastPart: (duration: string) => `亲喂 ${duration}`,
    /** 亲喂的时长和每一侧的写法一样，数字和单位之间有空格：`1 小时 10 分`、`20 分`。 */
    breastDuration: (hours: number, minutes: number) =>
      !hours ? `${minutes} 分` : minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`,
    breastOnly: '亲喂',
    /** `parts` 是每一侧的时长，比如 `左 12 分 · 右 8 分`；两侧都没计到时是空的。 */
    breastFeed: (parts: string) => (parts ? `亲喂 ${parts}` : '亲喂'),
    breastFeeding: (detail: string) => `亲喂中 · ${detail}`,
    breastSideMinutes: (side: 'left' | 'right', minutes: number) =>
      `${side === 'left' ? '左' : '右'} ${minutes} 分`,
    breastSide: (side: 'left' | 'right'): string => (side === 'left' ? '左侧' : '右侧'),
    nextBreastSide: (side: 'left' | 'right') => `下次从${side === 'left' ? '左' : '右'}侧开始`,
    /** 吸奶，`side` 是 `pumpSide` 的结果，没记哪一侧时不写。 */
    pump: (amount: string, side: string | undefined) => `吸奶 ${amount}${side ? ` · ${side}` : ''}`,
    pumpSide: (side: 'left' | 'right' | 'both'): string =>
      side === 'left' ? '左侧' : side === 'right' ? '右侧' : '两侧',
  },
  units: {
    ml: '毫升',
    oz: '盎司',
    c: '摄氏度',
    f: '华氏度',
    kg: '公斤',
    lb: '磅',
    cm: '厘米',
    in: '英寸',
    badWeight: (unit: string) => `体重看起来不太对，单位是${unit}`,
    badLength: (unit: string) => `身长看起来不太对，单位是${unit}`,
  },
  recordTime: {
    future: '这个时间还没到，选现在或更早的时间。',
    endFuture: '醒来的时间还没到，选现在或更早的时间。',
    endBeforeStart: '醒来的时间不能早于入睡的时间。',
    memoryBeforeBirth: '这是出生前的日子，会按“出生前”显示。',
    eventBeforeBirth: '这个时间比出生时间还早，确认没有选错再保存。',
  },
  storage: {
    full: (quota: string) =>
      `存储空间已满（共 ${quota}），新的照片和视频传不上去了。删除一些不需要的回忆或证件后，可以点重试。`,
    nearlyFull: (percent: number) =>
      `存储空间快满了，已用 ${percent}%。满了之后新的文件会传不上去。`,
    otherProvider: 'S3 兼容存储',
  },
  roles: {
    admin: '管理员',
    caregiver: '一起记录',
    viewer: '只看回忆和照片',
  },
  /** 换尿布的细节（`domain/diaper.ts`）。两种语言的选项一一对应，只记录，不判断。 */
  diaper: {
    weeAmount: { one: '一泡', two: '两泡', three: '三泡', full: '一大包' },
    pooColor: { golden: '金黄', earthy: '土黄' },
    green: '墨绿',
    greenShare: { fifth: '1/5', quarter: '1/4', third: '1/3', half: '1/2', all: '全部' },
    colorWithGreen: (color: string) => `${color}带墨绿`,
    colorWithGreenShare: (color: string, share: string) => `${color}，墨绿约 ${share}`,
    greenShareOnly: (share: string) => `墨绿约 ${share}`,
    texture: { runny: '稀', mushy: '糊状' },
    curds: { few: '奶瓣少', many: '奶瓣多' },
    curdSize: { millet: '小米大小', rice: '大米大小' },
    curdsWithSize: (curds: string, size: string) => `${curds}（${size}）`,
    photos: (n: number) => `${n} 张照片`,
    /** “都有”时两边各带上名字。 */
    weePart: (detail: string) => `尿尿${detail}`,
    pooPart: (detail: string) => `便便${detail}`,
  },
  widget: {
    signedOut: '登录后可以在这里记录',
    noFamily: '加入家庭后可以在这里记录',
    noAccess: '这个账号看不了记录，可以到 App 里看回忆',
    noBaby: '还没有宝宝的资料，到 App 里看看',
    notSynced: '未同步',
    syncedAt: (clock: string) => `${clock} 同步`,
    syncedOn: (date: Date) => `${date.getMonth() + 1}月${date.getDate()}日同步`,
  },
  vaccine: {
    selfAdded: '自己加的',
    selfAddedAt: (when: string) => `${when} · 自己加的`,
    birth: '出生',
    months: (months: number) => `${months} 个月`,
    doneOn: (date: string) => `已接种 ${date}`,
    givenDoses: (count: number, date: string) => `已接种 ${count} 剂 · 最近 ${date}`,
    plannedOn: (date: string) => `计划 ${date}`,
    askDoctor: '和医生商量',
    depends: '看情况',
    canBook: '可以预约了',
    timeTbd: '时间待定',
    notYet: '未到时间',
    reminderWhen: (age: string) => `${age}可接种`,
    usuallyFrom: (age: string) => `通常从 ${age}开始`,
    reminder: (name: string, when: string) => `${name}，${when}。打完点这里在疫苗本里记一笔。`,
  },
  nutrition: {
    energyKcal: '能量',
    proteinG: '蛋白质',
    fatG: '脂肪',
    carbsG: '碳水化合物',
    calciumMg: '钙',
    ironMg: '铁',
    vitaminDUg: '维生素 D',
    needName: '给这款奶粉起个名字吧',
    badNumber: (label: string) => `${label}的数字看起来不对`,
    badMix: '冲调方法的数字看起来不对，请对照罐身的冲调表',
    implausible: (label: string, amount: string, typical: string, per100g: boolean) =>
      per100g
        ? `这样算下来每 100 ml 的${label}是 ${amount}，婴儿配方奶一般在 ${typical} 左右。请对照罐身核对冲调方法和营养成分。`
        : `每 100 ml 的${label}是 ${amount}，婴儿配方奶一般在 ${typical} 左右。罐身的数值是按每 100 g 奶粉给的话，请选“每 100 g 奶粉”。`,
    noFeeds: '这一天没有喂奶记录',
    unmarked: (n: number) => `有 ${n} 次喂奶没有标注奶类型，没算进去`,
    noFormula: (n: number) => `有 ${n} 次喂奶没有标注奶粉，没算进去`,
    breast: (n: number) => `有 ${n} 次是母乳，母乳的成分没法估算，没算进去`,
    mixed: (n: number) => `有 ${n} 次是混合喂养，没法估算，没算进去`,
    breastfed: (n: number) => `有 ${n} 次是亲喂，吃了多少没法知道，没算进去`,
    noData: (n: number) => `有 ${n} 次用的奶粉还没有营养数据，没算进去`,
    thinCount: (n: number) => `这一天只记了 ${n} 次喂奶，可能有漏记，不下结论`,
    thinSpan: '这一天的喂奶记录时间太集中，可能有漏记，不下结论',
    missingField: (n: number) => `有 ${n} 次用的奶粉没填这一项`,
    insufficient: '数据不足',
    noReference: '不作比较',
    progress: (percent: number | null) => `目前已摄入 ${percent}%`,
    met: '达到参考量',
    below: '低于参考量',
    solidsNote: '辅食没有算进去，只看奶不能说不够',
    medNote: '这一天有吃药记录，补充剂没有算进去',
    entryUncounted: (n: number) => `数据不足 · 有 ${n} 次喂奶没算进去`,
    entryProgress: (label: string, percent: number | null) => `目前已摄入${label} ${percent}%`,
    entryIntakeOnly: '只显示摄入量',
    countedPrefix: '已算 ',
    reference: (head: string, target: string) => `${head} / 参考 ${target}`,
    fallbackNote: (reason: string) => `${reason}，这里暂时用美国 IOM / NIH 的参考量`,
  },
};
