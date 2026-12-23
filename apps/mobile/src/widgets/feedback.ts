import type { WidgetFeedback, WidgetName } from './views';

interface TimedFeedback {
  value: WidgetFeedback;
  shownAt: number;
  ttlMs: number;
}

/**
 * 刚记好时的“已记好 / 修改或撤销”提示，只停留几秒。
 * 后台任务可能被系统提前停掉或超时，定时器没跑时这里按时间自动过期，
 * 避免小工具一直卡在写死的钟点上不回到“过了多久”。
 * 不依赖 React Native，可以直接写单元测试。
 */
export function createWidgetFeedback(defaultTtlMs: number) {
  const entries = new Map<WidgetName, TimedFeedback>();
  return {
    /** `ttlMs` 不给就是默认的几秒；等着选尿量的那一步要久一点。 */
    set(widget: WidgetName, value: WidgetFeedback, now: number, ttlMs = defaultTtlMs): void {
      entries.set(widget, { value, shownAt: now, ttlMs });
    },
    get(widget: WidgetName, now: number): WidgetFeedback | undefined {
      const entry = entries.get(widget);
      if (!entry) return undefined;
      if (now - entry.shownAt >= entry.ttlMs) {
        entries.delete(widget);
        return undefined;
      }
      return entry.value;
    },
    /**
     * 只清掉自己那次：这几秒里又点了同一个小工具时，不能把新的提示删掉。
     * 按那次放进来的对象认，不按记录 id：记好尿尿再选尿量是同一条记录的两次提示，
     * 前一次的定时器到点时不能把后一次的清掉。
     */
    clearIf(widget: WidgetName, value: WidgetFeedback): boolean {
      if (entries.get(widget)?.value !== value) return false;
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
