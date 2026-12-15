import { t } from '../i18n';

/**
 * 钟点用 12 小时制还是 24 小时制。和语言一样是“当前这台设备”的设置：App 启动和回到前台时
 * 按手机的系统设置定一次（`apps/mobile/src/lib/locale.ts`），小工具的后台任务自己再定一次。
 * 不看国家也不看语言：中文手机也可以开着 12 小时制，美国也有人用 24 小时制。
 *
 * 默认 24 小时制：服务端、分享页、单元测试不调用 `setClockStyle`，写法和以前一样。
 * 服务端同时服务不同的人，和 `setLocale` 一样不能调用它。
 */
export type ClockStyle = '12h' | '24h';

let current: ClockStyle = '24h';

export function setClockStyle(style: ClockStyle): void {
  current = style;
}

export function clockStyle(): ClockStyle {
  return current;
}

/** 手机的系统设置读不到（旧系统、读取失败）时用 24 小时制，和这个功能之前一样。 */
export function resolveClockStyle(uses24hourClock: boolean | null | undefined): ClockStyle {
  return uses24hourClock === false ? '12h' : '24h';
}

/** 测试里临时换一种写法，跑完换回来。 */
export function withClockStyle<T>(style: ClockStyle, run: () => T): T {
  const before = current;
  current = style;
  try {
    return run();
  } finally {
    current = before;
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 0 点是 12 AM，12 点是 12 PM。 */
const hour12 = (hour: number) => hour % 12 || 12;

/** `14:05`；12 小时制是 `2:05 PM`（中文 `下午2:05`）。 */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  return clockText(d.getHours(), d.getMinutes());
}

export function clockText(hour: number, minute: number): string {
  if (current === '24h') return `${pad(hour)}:${pad(minute)}`;
  return t().domain.time.clock12(hour12(hour), pad(minute), hour >= 12);
}

/**
 * 时刻下拉里“时”那一格的写法：24 小时制是 `14`，12 小时制是 `2 PM`（中文 `下午 2`）。
 * 下拉里仍然列出一天的 24 个小时，点一下就选好，不另外加一个上午 / 下午的开关。
 */
export function hourLabel(hour: number): string {
  if (current === '24h') return pad(hour);
  return t().domain.time.hour12(hour12(hour), hour >= 12);
}
