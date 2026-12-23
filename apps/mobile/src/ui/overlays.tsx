import { TOAST_MS as TOAST_BASE_MS, t, toastDurationMs } from '@xiaodouya/shared';
import { usePathname } from 'expo-router';
import {
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  type HostInstance,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewProps,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IS_E2E } from '../lib/config';
import { keyboardLift, sheetMaxHeight } from '../lib/layout';
import { colors, fonts, motion, spacing, themedStyles } from '../theme';
import { Button } from './primitives';
import { BadgeText } from './Text';

/** CI 的模拟器取一次界面就要好几秒，E2E 构建放长一些，避免点撤销时已经消失、点到下面的内容。 */
const TOAST_MS = IS_E2E ? 8_000 : TOAST_BASE_MS;

/**
 * 读屏看不到的一层。Android 用 `importantForAccessibility`，iOS 用 `accessibilityElementsHidden`，
 * 两个都要写：只写一个，另一个平台上 TalkBack / VoiceOver 还是能走到里面去。
 */
const hiddenFromScreenReader = (hidden: boolean): ViewProps => ({
  importantForAccessibility: hidden ? 'no-hide-descendants' : 'auto',
  accessibilityElementsHidden: hidden,
});

// ─── 底部弹层 ────────────────────────────────────────────

interface SheetApi {
  open(title: string, render: () => ReactNode): void;
  /** 替换当前弹层内容（比如从“更多”进入“体温”），不需要关再开。 */
  replace(title: string, render: () => ReactNode): void;
  /** 只改标题，弹层内容不动。 */
  setTitle(title: string): void;
  /**
   * 右上角的字，默认是“取消”。弹层里已经写下记录、弹层还开着时换成“关闭”：
   * 这时再写“取消”，会被当成不记这一条。传 null 换回默认的。
   */
  setCloseLabel(label: string | null): void;
  /**
   * 固定在弹层底部、不跟着内容滚动的一块（主按钮）。内容比屏幕高时主按钮不能被挤到要往下滑才看得到。
   * 只给当前这个弹层，换一个弹层就没有了。传 null 去掉。
   */
  setFooter(render: (() => ReactNode) | null): void;
  /** 直接关掉，不问。保存成功后、弹层自己的按钮用这个。 */
  close(): void;
  /** 弹层里有没有还没保存的内容，见 `useUnsavedGuard`。 */
  setUnsaved(unsaved: boolean): void;
}

const SheetContext = createContext<SheetApi | null>(null);

export function useSheet(): SheetApi {
  const api = useContext(SheetContext);
  if (!api) throw new Error('useSheet must be used inside SheetProvider');
  return api;
}

/**
 * 弹层里有打了字、选了文件这类重做起来费事的内容时调用：点遮罩、下滑、返回键、右上角的取消
 * 都先问一句要不要放弃，不会一碰就没了（一封信可以写两万字）。保存后调 `sheet.close()` 不问。
 *
 * 只给有文字输入的弹层用，`unsaved` 要等用户真的动过才是 true：喂奶、尿布这些一两下记好的弹层
 * 不能多出一步确认。
 */
export function useUnsavedGuard(unsaved: boolean) {
  const { setUnsaved } = useSheet();
  useEffect(() => {
    setUnsaved(unsaved);
    return () => setUnsaved(false);
  }, [unsaved, setUnsaved]);
}

/**
 * `key` 每次打开都换：上一个弹层还在收起时又打开同一种弹层，React 会沿用旧的那一份，
 * 里面的输入和“已经保存过”的状态都会带过来，新的一次保存会被当成重复点击挡掉（见 `useSaveEvent`）。
 */
interface SheetState {
  title: string;
  render: () => ReactNode;
  key: number;
  closeLabel?: string;
  footer?: () => ReactNode;
}

function SheetLayer({
  sheet,
  visible,
  confirming,
  onClose,
  onDiscard,
  onKeep,
  onHidden,
}: {
  sheet: SheetState | null;
  visible: boolean;
  /** 正在问“要不要放弃没保存的内容”。 */
  confirming: boolean;
  /** 用户想关掉（遮罩、下滑、返回键、取消）。有没保存的内容时不会真的关。 */
  onClose: () => void;
  onDiscard: () => void;
  onKeep: () => void;
  onHidden: () => void;
}) {
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  const height = useSharedValue(800);
  const keyboard = useSharedValue(0);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [layerHeight, setLayerHeight] = useState(windowHeight);
  // 量到过的最大高度就是键盘收起时的高度。不能在键盘收起时才记：缩小后的布局事件可能比键盘事件先到。
  // 只在宽度变化（折叠屏）时重新量，窗口高度可能因为键盘而变，那时重量就会把键盘算两次。
  const fullHeight = useRef({ windowWidth, value: 0 });
  if (fullHeight.current.windowWidth !== windowWidth) {
    fullHeight.current = { windowWidth, value: 0 };
  }
  const lift = keyboardLift(keyboardHeight, fullHeight.current.value, layerHeight);

  useEffect(() => {
    keyboard.value = withTiming(lift, { duration: 220 });
  }, [lift, keyboard]);

  useEffect(() => {
    drag.value = 0;
    progress.value = withTiming(visible ? 1 : 0, motion, (finished) => {
      if (finished && !visible) runOnJS(onHidden)();
    });
  }, [visible, progress, drag, onHidden]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates.height);
    });
    const hide = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      // 正在问的时候按返回是“不放弃”：连按两下返回不能把写的东西丢掉。
      if (confirming) onKeep();
      else onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, confirming, onClose, onKeep]);

  // 下滑想关、但被拦下来问了一句：弹层回到原位，不能停在拖到一半的地方。
  useEffect(() => {
    if (confirming) drag.value = withTiming(0, { duration: 180 });
  }, [confirming, drag]);

  const pan = Gesture.Pan()
    .activeOffsetY(10)
    .onUpdate((e) => {
      drag.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 90 || e.velocityY > 900) {
        runOnJS(onClose)();
      } else {
        drag.value = withTiming(0, { duration: 180 });
      }
    });

  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: (1 - progress.value) * (height.value + 40) + drag.value - keyboard.value },
    ],
  }));

  // 弹层打开后把读屏的焦点放到标题上：不然焦点还留在被盖住的按钮上，读屏的人不知道出来了什么。
  // 等滑上来再放，位置没定时放上去的焦点会被系统丢掉。
  const titleRef = useRef<HostInstance>(null);
  const sheetKey = sheet?.key;
  useEffect(() => {
    if (!visible || sheetKey === undefined) return;
    const timer = setTimeout(() => {
      if (titleRef.current) AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus');
    }, motion.duration + 60);
    return () => clearTimeout(timer);
  }, [visible, sheetKey]);

  // 没有弹层时也挂着这一层：要在键盘打开之前就量到完整高度。
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={sheet && visible ? 'box-none' : 'none'}
      onLayout={(e) => {
        const measured = e.nativeEvent.layout.height;
        fullHeight.current.value = Math.max(fullHeight.current.value, measured);
        setLayerHeight(measured);
      }}
    >
      {sheet ? (
        <>
          <Animated.View
            style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }, scrimStyle]}
            {...hiddenFromScreenReader(confirming)}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={onClose}
              testID="sheet-scrim"
              accessibilityLabel={t().ui.close}
            />
          </Animated.View>
          <Animated.View
            style={[
              s.panel,
              {
                maxHeight: sheetMaxHeight(layerHeight, lift, insets.top),
                paddingBottom: Math.max(insets.bottom, 12) + 14,
              },
              panelStyle,
            ]}
            onLayout={(e) => {
              height.value = e.nativeEvent.layout.height;
            }}
            // iOS：VoiceOver 只在弹层里走。Android 靠 SheetProvider 把后面的页面藏起来。
            accessibilityViewIsModal={!confirming}
            {...hiddenFromScreenReader(confirming)}
          >
            <GestureDetector gesture={pan}>
              <View style={s.handleArea}>
                <View style={s.handle} />
                <View style={s.header}>
                  <Text ref={titleRef} accessibilityRole="header" style={s.title} numberOfLines={2}>
                    {sheet.title}
                  </Text>
                  <Pressable
                    onPress={onClose}
                    hitSlop={12}
                    testID="sheet-cancel"
                    accessibilityRole="button"
                    accessibilityLabel={sheet.closeLabel ?? t().common.cancel}
                  >
                    <Text style={s.cancel}>{sheet.closeLabel ?? t().common.cancel}</Text>
                  </Pressable>
                </View>
              </View>
            </GestureDetector>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={s.sheetBody}
              bounces={false}
            >
              <Fragment key={sheet.key}>{sheet.render()}</Fragment>
            </ScrollView>
            {sheet.footer ? <View style={s.sheetFooter}>{sheet.footer()}</View> : null}
          </Animated.View>
          {confirming ? <DiscardConfirm onDiscard={onDiscard} onKeep={onKeep} /> : null}
        </>
      ) : null}
    </View>
  );
}

/**
 * “放弃没保存的内容？”盖在弹层上面，弹层本身不动：点“继续编辑”回去，写的东西都还在。
 * 样子和删除确认一样（问句、一段说明、`danger` 按钮、最下面是描边的取消），见 SPEC“删除确认”。
 */
function DiscardConfirm({ onDiscard, onKeep }: { onDiscard: () => void; onKeep: () => void }) {
  const insets = useSafeAreaInsets();
  // 淡入用共享值，不用 reanimated 的 `entering`：见 PITFALLS，它在这里有时根本不把这一层挂出来。
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.value = withTiming(1, { duration: 160 });
  }, [shown]);
  const fade = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, fade]}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
        onPress={onKeep}
        testID="discard-scrim"
        accessibilityLabel={t().ui.keepEditing}
      />
      <View
        accessibilityViewIsModal
        style={[s.panel, s.discard, { paddingBottom: Math.max(insets.bottom, 12) + 14 }]}
      >
        <Text accessibilityRole="header" style={s.title} testID="discard-title">
          {t().ui.discardTitle}
        </Text>
        <Text style={s.discardBody}>{t().ui.discardBody}</Text>
        <Button testID="discard-confirm" tone="danger" label={t().ui.discard} onPress={onDiscard} />
        <Button testID="discard-keep" tone="outline" label={t().ui.keepEditing} onPress={onKeep} />
      </View>
    </Animated.View>
  );
}

// ─── Toast ──────────────────────────────────────────────

interface ToastOptions {
  undo?: () => void;
  /** 按钮默认写“撤销”。别的动作（比如“看看”新版本）换成自己的文字和 testID。 */
  actionLabel?: string;
  actionTestID?: string;
  durationMs?: number;
}

type ToastState = {
  message: string;
  undo?: () => void;
  actionLabel?: string;
  actionTestID?: string;
};

interface FeedbackApi {
  toast(message: string, options?: ToastOptions): void;
  /** 顶部深色横幅：其他家人刚同步过来的记录。 */
  banner(initial: string, message: string): void;
  dismissToast(): void;
}

const FeedbackContext = createContext<FeedbackApi | null>(null);

export function useFeedback(): FeedbackApi {
  const api = useContext(FeedbackContext);
  if (!api) throw new Error('useFeedback must be used inside FeedbackProvider');
  return api;
}

function ToastLayer({ toast, onUndo }: { toast: ToastState | null; onUndo: () => void }) {
  const insets = useSafeAreaInsets();
  // 回忆页右下角有深色悬浮按钮，Toast 要让开，否则两块深色叠在一起看不清。
  const onRecall = usePathname() === '/recall';
  const visible = useSharedValue(0);
  const last = useRef(toast);
  if (toast) last.current = toast;
  useEffect(() => {
    visible.value = withTiming(toast ? 1 : 0, { duration: 260, easing: motion.easing });
  }, [toast, visible]);
  const style = useAnimatedStyle(() => ({
    opacity: visible.value,
    transform: [{ translateY: (1 - visible.value) * 20 }],
  }));
  const shown = last.current;
  const action = shown?.undo ? (shown.actionLabel ?? t().common.undo) : null;
  // 读出来的话带上按钮：只读“已记录 · 喂奶 90ml”的话，读屏的人不知道旁边还有个撤销。
  const spoken = shown
    ? action
      ? t().ui.toastWithAction(shown.message, action)
      : shown.message
    : '';
  // iOS 没有 live region，出现时主动读一次。Android 由下面的 `accessibilityLiveRegion` 读。
  useEffect(() => {
    if (toast && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(spoken);
  }, [toast, spoken]);
  return (
    <Animated.View
      pointerEvents={toast ? 'auto' : 'none'}
      style={[s.toast, { bottom: Math.max(insets.bottom, 8) + (onRecall ? 134 : 70) }, style]}
      testID="toast"
      // 收起后这一层还挂着（透明），里面留着上一条的字，不能让读屏走到。
      {...hiddenFromScreenReader(!toast)}
    >
      <Text
        style={s.toastText}
        numberOfLines={2}
        accessibilityLiveRegion="polite"
        accessibilityLabel={spoken}
      >
        {shown?.message}
      </Text>
      {shown?.undo ? (
        <Pressable
          onPress={onUndo}
          hitSlop={10}
          testID={shown.actionTestID ?? 'toast-undo'}
          accessibilityRole="button"
          accessibilityLabel={shown.actionLabel ?? t().common.undo}
        >
          <Text style={s.toastUndo}>{shown.actionLabel ?? t().common.undo}</Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

function BannerLayer({ banner }: { banner: { initial: string; message: string } | null }) {
  const insets = useSafeAreaInsets();
  const visible = useSharedValue(0);
  const last = useRef(banner);
  if (banner) last.current = banner;
  useEffect(() => {
    visible.value = withTiming(banner ? 1 : 0, { duration: 400, easing: motion.easing });
  }, [banner, visible]);
  useEffect(() => {
    if (banner && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(banner.message);
  }, [banner]);
  const style = useAnimatedStyle(() => ({
    opacity: visible.value,
    transform: [{ translateY: (1 - visible.value) * -120 }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[s.banner, { top: insets.top + 8 }, style]}
      testID={banner ? 'family-banner' : undefined}
      {...hiddenFromScreenReader(!banner)}
    >
      <View style={s.bannerAvatar}>
        <BadgeText style={s.bannerInitial}>{last.current?.initial}</BadgeText>
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={s.bannerApp}>{t().common.appName}</Text>
        <Text style={s.bannerText} numberOfLines={2} accessibilityLiveRegion="polite">
          {last.current?.message}
        </Text>
      </View>
    </Animated.View>
  );
}

/** Toast 和横幅：包在最外层，任何地方都能用，也始终显示在弹层之上。 */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const [banner, setBanner] = useState<{ initial: string; message: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 开着读屏、或者系统里把“操作时间”调长了的人，带撤销的提示要留得久一些（规则在 shared 的 toastDurationMs）。
  const assist = useRef<{ screenReader: boolean; recommendedMs?: number }>({ screenReader: false });
  useEffect(() => {
    const read = () => {
      void AccessibilityInfo.isScreenReaderEnabled()
        .then((on) => {
          assist.current.screenReader = on;
        })
        .catch(() => {});
      // 只有 Android 有这个设置，iOS 上原样返回传进去的值。
      void AccessibilityInfo.getRecommendedTimeoutMillis(TOAST_MS)
        .then((ms) => {
          assist.current.recommendedMs = ms;
        })
        .catch(() => {});
    };
    read();
    const reader = AccessibilityInfo.addEventListener('screenReaderChanged', (on) => {
      assist.current.screenReader = on;
    });
    // “操作时间”改了没有事件，回到前台时重新读。
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => {
      reader.remove();
      app.remove();
    };
  }, []);

  const feedback = useMemo<FeedbackApi>(
    () => ({
      toast(message, options) {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToast({
          message,
          undo: options?.undo,
          actionLabel: options?.actionLabel,
          actionTestID: options?.actionTestID,
        });
        toastTimer.current = setTimeout(
          () => setToast(null),
          toastDurationMs({
            base: options?.durationMs ?? TOAST_MS,
            hasAction: Boolean(options?.undo),
            screenReader: assist.current.screenReader,
            recommendedMs: assist.current.recommendedMs,
          }),
        );
      },
      dismissToast() {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        setToast(null);
      },
      banner(initial, message) {
        if (bannerTimer.current) clearTimeout(bannerTimer.current);
        setBanner({ initial, message });
        bannerTimer.current = setTimeout(() => setBanner(null), 5000);
      },
    }),
    [],
  );

  const undo = useCallback(() => {
    toast?.undo?.();
    setToast(null);
  }, [toast]);

  return (
    <FeedbackContext.Provider value={feedback}>
      {children}
      <ToastLayer toast={toast} onUndo={undo} />
      <BannerLayer banner={banner} />
    </FeedbackContext.Provider>
  );
}

/** 弹层放在 AppProvider 里面，弹层内容才能读取账号和记录。 */
export function SheetProvider({ children }: { children: ReactNode }) {
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const opened = useRef(0);
  const [visible, setVisible] = useState(false);
  const { dismissToast } = useFeedback();

  const unsaved = useRef(false);
  const [confirming, setConfirming] = useState(false);

  const close = useCallback(() => {
    Keyboard.dismiss();
    setConfirming(false);
    setVisible(false);
  }, []);
  const requestClose = useCallback(() => {
    if (!unsaved.current) {
      close();
      return;
    }
    Keyboard.dismiss();
    setConfirming(true);
  }, [close]);
  const keep = useCallback(() => setConfirming(false), []);
  const setUnsaved = useCallback((next: boolean) => {
    unsaved.current = next;
  }, []);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // 收起动画的回调在 UI 线程结束后才排到 JS。挂载时那次“收起”的回调可能比刚打开的弹层还晚到
  // （从小工具的链接启动时就是这样），不判断的话刚打开的弹层会被清掉。
  const onHidden = useCallback(() => {
    if (!visibleRef.current) setSheet(null);
  }, []);

  const api = useMemo<SheetApi>(
    () => ({
      open(title, render) {
        // Toast 显示在弹层之上，正好盖住底部的按钮：喂完奶马上点尿布，点击全落在 Toast 上。
        dismissToast();
        opened.current += 1;
        setSheet({ title, render, key: opened.current });
        setVisible(true);
      },
      replace(title, render) {
        opened.current += 1;
        setSheet({ title, render, key: opened.current });
        setVisible(true);
      },
      setTitle(title) {
        setSheet((current) =>
          current && current.title !== title ? { ...current, title } : current,
        );
      },
      setCloseLabel(label) {
        setSheet((current) => {
          if (!current || (current.closeLabel ?? null) === label) return current;
          const { closeLabel: _closeLabel, ...rest } = current;
          return label === null ? rest : { ...rest, closeLabel: label };
        });
      },
      setFooter(render) {
        setSheet((current) => {
          if (!current) return current;
          const { footer: _footer, ...rest } = current;
          return render === null ? rest : { ...rest, footer: render };
        });
      },
      close,
      setUnsaved,
    }),
    [close, dismissToast, setUnsaved],
  );

  return (
    <SheetContext.Provider value={api}>
      {/* 弹层开着时后面的页面对读屏不可见：不然 TalkBack 往下划会走到被遮住的今天页上去。
          看 `visible` 不看 `sheet`：一开始收起就放开，不等收起的动画放完。 */}
      <View style={s.behind} {...hiddenFromScreenReader(visible)}>
        {children}
      </View>
      <SheetLayer
        sheet={sheet}
        visible={visible}
        confirming={confirming}
        onClose={requestClose}
        onDiscard={close}
        onKeep={keep}
        onHidden={onHidden}
      />
    </SheetContext.Provider>
  );
}

const s = themedStyles(() => ({
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: spacing.page,
  },
  handleArea: { paddingTop: 10, gap: 16, paddingBottom: 16 },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.handle,
    alignSelf: 'center',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 12,
  },
  title: { flexShrink: 1, fontFamily: fonts.serifBold, fontSize: 20, color: colors.ink },
  cancel: { fontSize: 13, color: colors.muted, padding: 4 },
  sheetBody: { gap: 16 },
  // 上面一条细线：内容滚到按钮后面去的时候看得出按钮是固定的。
  sheetFooter: { gap: 12, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.rule },
  behind: { flex: 1 },
  discard: { paddingTop: 26, gap: 12 },
  discardBody: { fontSize: 13, lineHeight: 21, color: colors.muted, marginBottom: 4 },
  toast: {
    position: 'absolute',
    left: 16,
    right: 16,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: colors.ink,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  toastText: { color: colors.paper, fontSize: 13, flex: 1 },
  toastUndo: { color: colors.accentLight, fontWeight: '500', fontSize: 13, padding: 2 },
  banner: {
    position: 'absolute',
    left: 12,
    right: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: colors.ink,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    elevation: 8,
  },
  bannerAvatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.accentFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerInitial: { fontFamily: fonts.serifBold, fontSize: 13, color: colors.onAccent },
  bannerApp: { fontSize: 11, color: colors.onInkMuted },
  bannerText: { fontSize: 13, color: colors.paper },
}));
