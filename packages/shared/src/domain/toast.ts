/** 提示条平时显示多久。见 SPEC“形状和动效”。 */
export const TOAST_MS = 3600;
/** 开着读屏时，带按钮（撤销）的提示条至少留这么久：读完这句话再找到按钮，3.6 秒不够。 */
export const TOAST_SCREEN_READER_MS = 10_000;

/**
 * 这一条提示显示多久。只有带按钮的才会延长：按钮过了时间就点不到了，纯文字的读屏会照样读完。
 * `recommendedMs` 是系统“操作时间”设置给的建议（Android 的 `getRecommendedTimeoutMillis`），
 * 手抖、反应慢的人会把它调长，不开读屏也要照做。几项里取最长的，不会比平时短。
 */
export function toastDurationMs(input: {
  /** 调用方指定的时长，没指定就是平时的（E2E 构建更长）。 */
  base: number;
  hasAction: boolean;
  screenReader: boolean;
  recommendedMs?: number;
}): number {
  if (!input.hasAction) return input.base;
  const recommended = Number.isFinite(input.recommendedMs) ? (input.recommendedMs as number) : 0;
  return Math.max(input.base, recommended, input.screenReader ? TOAST_SCREEN_READER_MS : 0);
}
