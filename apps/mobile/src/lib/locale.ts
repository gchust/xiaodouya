import {
  type ClockStyle,
  type Locale,
  resolveClockStyle,
  resolveLocale,
  setClockStyle,
  setLocale,
} from '@xiaodouya/shared';
import { getCalendars, getLocales } from 'expo-localization';
import { IS_E2E } from './config';

/** 系统语言，比如 zh-Hans-SG。每次都重新读，用户可能在 App 开着时改系统语言。 */
export function deviceLanguageTag(): string | null {
  return getLocales()[0]?.languageTag ?? null;
}

/**
 * 按偏好定下当前语言。界面在 AppProvider 里调用；小工具的后台任务可能在 App 没开时被拉起，
 * 那里没有 AppProvider，要自己调用一次。
 */
export function applyLocale(
  preference: Locale | undefined,
  deviceTag = deviceLanguageTag(),
): Locale {
  const locale = resolveLocale(preference, deviceTag, IS_E2E);
  setLocale(locale);
  return locale;
}

/**
 * 手机的“使用 24 小时格式”。每次都重新读：用户可能在 App 开着时去系统设置里改。
 * 读的是系统设置本身（Android 的 `DateFormat.is24HourFormat`），不是按语言或国家猜的。
 */
export function deviceUses24hourClock(): boolean | null {
  try {
    return getCalendars()[0]?.uses24hourClock ?? null;
  } catch {
    return null;
  }
}

/**
 * 按手机的设置定下钟点的写法（`formatClock`、时刻下拉）。和 `applyLocale` 在同样的地方调用：
 * AppProvider 渲染时，以及小工具的后台任务里。
 */
export function applyClockStyle(uses24hourClock = deviceUses24hourClock()): ClockStyle {
  const style = resolveClockStyle(uses24hourClock);
  setClockStyle(style);
  return style;
}
