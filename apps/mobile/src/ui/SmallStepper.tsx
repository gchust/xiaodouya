import { t } from '@xiaodouya/shared';
import { Pressable, View } from 'react-native';
import { colors, fonts, themedStyles } from '../theme';
import { EditableNumber, useHoldRepeat } from './NumberEntry';
import { Text } from './Text';

/** 一行带标签的步进器：身高体重、亲喂的两侧时长。 */
export function SmallStepper({
  label,
  value,
  unit,
  onDec,
  onInc,
  onSubmitText,
  integer,
  testPrefix,
}: {
  label: string;
  value: string;
  unit: string;
  onDec: () => void;
  onInc: () => void;
  /** 有它就能点数字直接输入（身高体重）；亲喂的分钟数只有加减和按住。 */
  onSubmitText?: (text: string, typing: boolean) => void;
  integer?: boolean;
  testPrefix: string;
}) {
  const holdDec = useHoldRepeat(onDec);
  const holdInc = useHoldRepeat(onInc);
  const shown = (
    <Text style={s.smallValue} testID={`${testPrefix}-value`}>
      {value}
      <Text style={s.smallUnit}> {unit}</Text>
    </Text>
  );
  return (
    <View style={s.smallStepper}>
      <Text style={s.smallLabel}>{label}</Text>
      <Pressable
        testID={`${testPrefix}-dec`}
        accessibilityRole="button"
        accessibilityLabel={t().records.labelDecrease(label)}
        onPress={onDec}
        hitSlop={SMALL_BTN_SLOP}
        {...holdDec}
        style={s.smallBtn}
      >
        <Text style={{ fontSize: 18, color: colors.ink }}>−</Text>
      </Pressable>
      {onSubmitText ? (
        <EditableNumber
          testPrefix={testPrefix}
          text={value}
          label={`${label} ${value} ${unit}`}
          integer={integer}
          inputStyle={[s.smallValue, s.smallInput]}
          onSubmitText={onSubmitText}
          suffix={<Text style={s.smallUnit}> {unit}</Text>}
        >
          {shown}
        </EditableNumber>
      ) : (
        shown
      )}
      <Pressable
        testID={`${testPrefix}-inc`}
        accessibilityRole="button"
        accessibilityLabel={t().records.labelIncrease(label)}
        onPress={onInc}
        hitSlop={SMALL_BTN_SLOP}
        {...holdInc}
        style={s.smallBtn}
      >
        <Text style={{ fontSize: 18, color: colors.ink }}>{t().records.plus}</Text>
      </Pressable>
    </View>
  );
}

/** 按钮画出来是 40，点击区域补到 48：其他可点的地方都不小于 44。 */
const SMALL_BTN_SLOP = 4;

const s = themedStyles(() => ({
  smallStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: colors.paper,
    borderRadius: 14,
  },
  // 最小宽度：2 倍字体下 `体重` 在 44 宽里会竖着断成两行（issue #110）。
  smallLabel: { fontSize: 14, color: colors.muted, minWidth: 44 },
  smallBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallValue: { fontFamily: fonts.monoMedium, fontSize: 26, color: colors.ink },
  smallInput: { minWidth: 64 },
  smallUnit: { fontSize: 13, color: colors.muted },
}));
