import type { WidgetFeedback, WidgetName } from './views';

interface TimedFeedback {
  value: WidgetFeedback;
  shownAt: number;
}

/**
 * 刚记好时的“已记好 / 修改或撤销”提示，只停留几秒。
 * 后台任务可能被系统提前停掉或超时，定时器没跑时这里按时间自动过期，
 * 避免小工具一直卡在写死的钟点上不回到“过了多久”。
 * 不依赖 React Native，可以直接写单元测试。
 */
export function createWidgetFeedback(ttlMs: number) {
  const entries = new Map<WidgetName, TimedFeedback>();
  return {
    set(widget: WidgetName, value: WidgetFeedback, now: number): void {
      entries.set(widget, { value, shownAt: now });
    },
    get(widget: WidgetName, now: number): WidgetFeedback | undefined {
      const entry = entries.get(widget);
      if (!entry) return undefined;
      if (now - entry.shownAt >= ttlMs) {
        entries.delete(widget);
        return undefined;
      }
      return entry.value;
    },
    /** 只清掉自己那次：这几秒里又点了同一个小工具时，不能把新的提示删掉。 */
    clearIf(widget: WidgetName, eventId: string): boolean {
      if (entries.get(widget)?.value.eventId !== eventId) return false;
      entries.delete(widget);
      return true;
    },
    clearAll(): boolean {
      if (entries.size === 0) return false;
      entries.clear();
      return true;
    },
  };
}
