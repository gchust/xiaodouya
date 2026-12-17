import { parseTimelineTab, serializeTimelineTab, type TimelineTab } from '@xiaodouya/shared';
import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

/**
 * 今天页时间线上次选的 tab，只存在这台手机上，和主题配色（`themePref.ts`）同一个理由：
 * - 是看的人自己的习惯，爸爸常看睡眠、妈妈常看喂奶，不该同步给全家；
 * - 不是宝宝的数据，退出登录不清（SQLite 的 meta 表会随 store.clear() 清掉，所以单独放一个文件）；
 * - 要在第一次渲染前同步读出来，否则打开时会先闪一下默认的 tab 再跳过去。
 */
function prefFile(): File {
  return new File(Paths.document, 'timeline-tab.json');
}

function readTab(): TimelineTab {
  try {
    const file = prefFile();
    return parseTimelineTab(file.exists ? file.textSync() : null);
  } catch {
    return parseTimelineTab(null);
  }
}

let tab: TimelineTab | undefined;
const listeners = new Set<() => void>();

function current(): TimelineTab {
  tab ??= readTab();
  return tab;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTimelineTab(): TimelineTab {
  return useSyncExternalStore(subscribe, current);
}

export function setTimelineTab(next: TimelineTab): void {
  if (next === current()) return;
  tab = next;
  for (const listener of listeners) listener();
  try {
    prefFile().writeSync(serializeTimelineTab(next));
  } catch {
    // 写不进去只是下次打开回到喂奶，这次已经换好了。
    console.warn('saving timeline tab failed');
  }
}

/** 只给测试用。 */
export function currentTimelineTab(): TimelineTab {
  return current();
}
