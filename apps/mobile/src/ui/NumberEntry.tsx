import { holdRepeatDelay, t } from '@xiaodouya/shared';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Pressable,
  type StyleProp,
  type TextStyle,
  View,
  type ViewStyle,
} from 'react-native';
import { colors, themedStyles } from '../theme';
import { TextInput } from './Text';

/**
 * 按住加减号连续变化：从 36.8 到 39 要点二十多下，半夜抱着孩子按住更省事。
 * 用法是把返回值展开到 `Pressable` 上，点一下仍然走 `onPress`。
 */
export function useHoldRepeat(action: () => void) {
  const latest = useRef(action);
  latest.current = action;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const start = useCallback(() => {
    stop();
    let count = 0;
    const tick = () => {
      latest.current();
      count += 1;
      timer.current = setTimeout(tick, holdRepeatDelay(count));
    };
    tick();
  }, [stop]);
  // 按着的时候弹层被关掉：不停的话会一直往已经卸载的弹层里加。
  useEffect(() => stop, [stop]);
  return { onLongPress: start, onPressOut: stop, delayLongPress: 350 };
}

/**
 * 点数字直接输入。平时显示 `children`（原来的大数字），下面一条细线表示能点；
 * 点了换成输入框，打的字交给 `onSubmitText`，它不认的输入（不是数字、还没打完）就保持原值。
 */
export function EditableNumber({
  text,
  label,
  integer,
  testPrefix,
  inputStyle,
  style,
  onSubmitText,
  suffix,
  children,
}: {
  /** 输入框里一开始的字，就是现在显示的数字。 */
  text: string;
  /** 读屏用：`体温 36.8 ℃`。 */
  label: string;
  /** 没有小数位的（毫升、分钟）用纯数字键盘。 */
  integer?: boolean;
  testPrefix: string;
  inputStyle: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
  /**
   * 每打一个字调一次（`typing` 为 true），收起键盘或点完成时再调一次（false）。
   * 边打边生效：键盘开着时点保存不会让输入框失去焦点，等打完才生效的话存下去的是旧数字，
   * 旁边跟着数字变的提示（体温偏高、发烧）也会对不上正在打的数。
   */
  onSubmitText: (text: string, typing: boolean) => void;
  /** 输入时跟在输入框后面的单位。平时单位画在 `children` 里的不用传。 */
  suffix?: ReactNode;
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const commit = useCallback(() => {
    const current = draftRef.current;
    if (current === null) return;
    draftRef.current = null;
    setDraft(null);
    onSubmitText(current, false);
  }, [onSubmitText]);
  // Android 上按返回键收起键盘不会让输入框失去焦点，输入框会一直留着。
  useEffect(() => {
    if (draft === null) return;
    const sub = Keyboard.addListener('keyboardDidHide', commit);
    return () => sub.remove();
  }, [draft, commit]);

  if (draft !== null) {
    return (
      <View style={[s.field, s.fieldEditing, style]}>
        <TextInput
          testID={`${testPrefix}-input`}
          accessibilityLabel={label}
          value={draft}
          onChangeText={(next) => {
            setDraft(next);
            onSubmitText(next, true);
          }}
          autoFocus
          selectTextOnFocus
          keyboardType={integer ? 'number-pad' : 'decimal-pad'}
          returnKeyType="done"
          maxLength={6}
          // 选中的底色用浅灰：数字可能是发烧的红色，压在强调色上看不清。
          selectionColor={colors.off}
          cursorColor={colors.accent}
          onSubmitEditing={commit}
          onBlur={commit}
          style={[s.input, inputStyle]}
        />
        {suffix}
      </View>
    );
  }
  return (
    <Pressable
      testID={`${testPrefix}-edit`}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t().records.typeNumberHint}
      hitSlop={8}
      onPress={() => setDraft(text)}
      style={[s.field, style]}
    >
      {children}
    </Pressable>
  );
}

const s = themedStyles(() => ({
  field: {
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    paddingHorizontal: 4,
  },
  fieldEditing: { borderBottomColor: colors.accent, flexDirection: 'row', alignItems: 'baseline' },
  // Android 的输入框自带上下内边距和字体留白，去掉后和平时的数字一样高，点了不会跳一下。
  input: { padding: 0, includeFontPadding: false, textAlign: 'center', minWidth: 72 },
}));
