import DateTimePicker from '@react-native-community/datetimepicker';
import {
  checkRecordTime,
  formatClock,
  formatFullDate,
  parseMinutesAgo,
  type RecordTimeCheck,
  stepMinutesAgo,
  t,
} from '@xiaodouya/shared';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useNow, useRecordsOf } from '../lib/app';
import { isDaysAgo, resolveTimeChoice, type TimeChoice, withDate, withDaysAgo } from '../lib/dates';
import { colors, fonts, themedStyles } from '../theme';
import { ClockSelect } from './ClockSelect';
import { EditableNumber, useHoldRepeat } from './NumberEntry';
import { Chip, Mono, Muted } from './primitives';

const HOUR = 3_600_000;

/** 刚换完、刚喂完才想起来记的，大多是几分钟前的事，所以前半小时分得细。 */
const OFFSET_MINUTES = [0, 5, 10, 15, 30, 60] as const;

/** 文字用函数，这样每次渲染都读当前语言，模块加载时语言还没定。 */
function offsetLabel(minutes: number): string {
  if (minutes === 0) return t().ui.justNow;
  if (minutes === 60) return t().ui.hour1;
  return t().ui.minutesAgo(minutes);
}

const DAY_CHIPS = [
  {
    daysAgo: 0,
    get label() {
      return t().ui.today;
    },
  },
  {
    daysAgo: 1,
    get label() {
      return t().ui.yesterday;
    },
  },
  {
    daysAgo: 2,
    get label() {
      return t().ui.dayBefore;
    },
  },
] as const;

export interface RecordTime {
  choice: TimeChoice;
  setChoice: (next: TimeChoice) => void;
  /** 修改和补记只显示确定的时刻，偏移胶囊是给“刚发生”的记录用的。 */
  exactOnly: boolean;
  check: RecordTimeCheck;
  /** 保存时调用：“刚刚”要算到点保存的这一刻。 */
  resolve: () => number;
  /** 已经写进记录的时刻（换尿布先记好再改）。它不跟着现在走，弹层上的钟点要和它一致。 */
  savedAt?: number;
}

/**
 * 记录弹层的时间状态。`at` 是修改时的原值；`backfill` 是从补记入口进来，默认放在一小时前。
 * 原值即使在未来（别的手机时钟快）也不拦：用户没动时间，只是改个备注，不该被挡住。
 */
export function useRecordTime(
  options: { at?: number; backfill?: boolean; subject?: 'event' | 'memory' } = {},
): RecordTime {
  const { at, backfill, subject } = options;
  const birthAt = useRecordsOf('baby')?.data.birthAt;
  const [choice, setChoice] = useState<TimeChoice>(() =>
    at !== undefined
      ? { kind: 'exact', at }
      : backfill
        ? { kind: 'exact', at: Date.now() - HOUR }
        : { kind: 'offset', minutes: 0 },
  );
  const now = Date.now();
  return {
    choice,
    setChoice,
    exactOnly: at !== undefined || Boolean(backfill),
    check: checkRecordTime({
      at: resolveTimeChoice(choice, now),
      birthAt,
      now: Math.max(now, at ?? 0),
      subject,
    }),
    resolve: () => resolveTimeChoice(choice, Date.now()),
  };
}

/** 时间不对的提示。错误挡住保存，所以要比弹层里别的辅助文字醒目。 */
export function TimeCheckText({ check }: { check: RecordTimeCheck }) {
  if (check.error) {
    return (
      <Text testID="time-error" style={s.error}>
        {check.error.message}
      </Text>
    );
  }
  return check.notice ? (
    <Muted testID="time-notice" style={s.notice}>
      {check.notice}
    </Muted>
  ) : null;
}

/** 系统选择器要点好几下才能到昨天，而补记大多是这两天的事。 */
export function DayChips({
  testID,
  value,
  onChange,
}: {
  testID: string;
  value: number;
  onChange: (next: number) => void;
}) {
  const now = Date.now();
  return (
    <View style={s.chips}>
      {DAY_CHIPS.map((d) => (
        <Chip
          key={d.daysAgo}
          testID={`${testID}-day-${d.daysAgo}`}
          label={d.label}
          selected={isDaysAgo(value, d.daysAgo, now)}
          onPress={() => onChange(withDaysAgo(value, d.daysAgo, Date.now()))}
        />
      ))}
    </View>
  );
}

/** 一个具体的日期和时刻。日期用系统日历，时刻用时、分两个下拉（系统的表盘要先选小时再选分钟）。 */
export function DateTimeRow({
  label,
  testID,
  value,
  onChange,
}: {
  label?: string;
  testID: string;
  value: number;
  onChange: (next: number) => void;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      {label ? <Muted style={{ fontSize: 12 }}>{label}</Muted> : null}
      <View style={s.row}>
        <Pressable
          testID={`${testID}-date`}
          accessibilityRole="button"
          accessibilityLabel={t().ui.pickDateOf(label ?? '', formatFullDate(value))}
          onPress={() => setPicking(true)}
          style={s.button}
        >
          <Text style={s.buttonText}>{formatFullDate(value)}</Text>
        </Pressable>
        <ClockSelect testID={testID} label={label} value={value} onChange={onChange} />
      </View>
      <DayChips testID={testID} value={value} onChange={onChange} />
      {picking ? (
        <DateTimePicker
          value={new Date(value)}
          mode="date"
          maximumDate={new Date()}
          onChange={(event, date) => {
            setPicking(false);
            if (event.type !== 'set' || !date) return;
            onChange(withDate(value, date, Date.now()));
          }}
        />
      ) : null}
    </View>
  );
}

/**
 * 选了“几分钟前”之后微调：加减一分钟、按住连续走、点数字直接输入。
 * 下面写出算好的钟点，跨过半夜时带上“昨天”。
 */
function MinutesAgoRow({
  minutes,
  savedAt,
  entryKey,
  onStep,
  onType,
}: {
  minutes: number;
  savedAt?: number;
  /** 变了就收起正在输入的框，见 `RecordTimeField`。 */
  entryKey: number;
  onStep: (next: number) => void;
  onType: (next: number) => void;
}) {
  const now = useNow();
  const dec = () => onStep(stepMinutesAgo(minutes, -1));
  const inc = () => onStep(stepMinutesAgo(minutes, 1));
  const holdDec = useHoldRepeat(dec);
  const holdInc = useHoldRepeat(inc);
  const label = t().ui.minutesAgoLabel;
  const unit = <Muted style={s.agoUnit}> {t().ui.minutesAgoUnit}</Muted>;
  const at = savedAt ?? resolveTimeChoice({ kind: 'offset', minutes }, now);
  const clock = formatClock(at);
  return (
    <View style={s.ago}>
      <Pressable
        testID="minutes-ago-dec"
        accessibilityRole="button"
        accessibilityLabel={t().records.labelDecrease(label)}
        hitSlop={4}
        onPress={dec}
        {...holdDec}
        style={s.agoButton}
      >
        <Text style={s.agoSign}>−</Text>
      </Pressable>
      <View style={s.agoMiddle}>
        <EditableNumber
          key={entryKey}
          testPrefix="minutes-ago"
          text={String(minutes)}
          label={t().ui.minutesAgo(minutes)}
          integer
          inputStyle={[s.agoValue, s.agoInput]}
          suffix={unit}
          // 打字时已经一个字一个字生效了。收起键盘那一次不再写：它可能晚于后来点的胶囊。
          onSubmitText={(text, typing) => {
            const typed = typing ? parseMinutesAgo(text) : null;
            if (typed !== null) onType(typed);
          }}
        >
          <Mono weight="medium" testID="minutes-ago-value" style={s.agoValue}>
            {minutes}
            {unit}
          </Mono>
        </EditableNumber>
        <Mono testID="minutes-ago-clock" style={s.agoClock}>
          {isDaysAgo(at, 0, now) ? clock : `${t().ui.yesterday} ${clock}`}
        </Mono>
      </View>
      <Pressable
        testID="minutes-ago-inc"
        accessibilityRole="button"
        accessibilityLabel={t().records.labelIncrease(label)}
        hitSlop={4}
        onPress={inc}
        {...holdInc}
        style={s.agoButton}
      >
        <Text style={s.agoSign}>{t().records.plus}</Text>
      </Pressable>
    </View>
  );
}

/**
 * 记录弹层最上面的时间。新记录默认“刚刚”，一下都不用多点；
 * 选了几分钟前才出现微调那一行，选“更早”才展开具体的日期和时刻，所以日常记录的路径不变。
 */
export function RecordTimeField({
  time,
  nowOnly,
}: {
  time: RecordTime;
  /** 回忆和信只有“现在”和“更早”，“现在”的叫法也由它们定。 */
  nowOnly?: string;
}) {
  const { choice, setChoice, exactOnly, check } = time;
  // 键盘开着时点胶囊或加减号，输入框不会自己收起，会一直显示刚才打的数，和选中的对不上。
  const [entryKey, setEntryKey] = useState(0);
  const pick = (next: TimeChoice) => {
    setEntryKey((key) => key + 1);
    setChoice(next);
  };
  const offsets = nowOnly === undefined ? OFFSET_MINUTES : [0];
  const exact = choice.kind === 'exact';
  return (
    <>
      {exactOnly ? null : (
        <View style={s.chips}>
          {offsets.map((minutes) => (
            <Chip
              key={minutes}
              testID={`offset-${minutes}`}
              label={nowOnly ?? offsetLabel(minutes)}
              selected={choice.kind === 'offset' && choice.minutes === minutes}
              onPress={() => pick({ kind: 'offset', minutes })}
            />
          ))}
          <Chip
            testID="offset-custom"
            label={t().ui.earlier}
            selected={exact}
            onPress={() => {
              if (!exact) setChoice({ kind: 'exact', at: Date.now() - 2 * HOUR });
            }}
          />
        </View>
      )}
      {choice.kind === 'offset' && choice.minutes > 0 ? (
        <MinutesAgoRow
          minutes={choice.minutes}
          savedAt={time.savedAt}
          entryKey={entryKey}
          onStep={(minutes) => pick({ kind: 'offset', minutes })}
          onType={(minutes) => setChoice({ kind: 'offset', minutes })}
        />
      ) : null}
      {choice.kind === 'exact' ? (
        <DateTimeRow
          testID="time"
          value={choice.at}
          onChange={(at) => setChoice({ kind: 'exact', at })}
        />
      ) : null}
      <TimeCheckText check={check} />
    </>
  );
}

const s = themedStyles(() => ({
  row: { flexDirection: 'row', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 13,
  },
  buttonText: { fontFamily: fonts.monoRegular, fontSize: 14, color: colors.ink },
  ago: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.paper,
    borderRadius: 14,
  },
  agoButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agoSign: { fontSize: 18, color: colors.ink },
  agoMiddle: { flexShrink: 1, alignItems: 'center', gap: 4 },
  agoValue: { fontFamily: fonts.monoMedium, fontSize: 22, color: colors.ink },
  agoInput: { minWidth: 48 },
  agoUnit: { fontSize: 13 },
  agoClock: { fontSize: 12, color: colors.muted },
  error: { fontSize: 13, lineHeight: 20, color: colors.dangerText },
  notice: { fontSize: 12, lineHeight: 19, color: colors.warnText },
}));
