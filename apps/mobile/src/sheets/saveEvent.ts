import {
  createTapGuard,
  describeEvent,
  type EventData,
  formatMonthDay,
  guardTap,
  mergeEdit,
  TAP_HOLD_MS,
  t,
} from '@xiaodouya/shared';
import * as Haptics from 'expo-haptics';
import { useCallback, useRef } from 'react';
import { useApp, useUnits } from '../lib/app';
import { useFeedback, useSheet } from '../ui/overlays';

/** Toast 里的记录：不是今天的在时间线上看不到，要说清楚记到了哪一天。 */
export function eventToastText(data: EventData, now: number, title: string): string {
  const day =
    new Date(data.at).toDateString() === new Date(now).toDateString()
      ? ''
      : `${formatMonthDay(data.at)} `;
  return `${day}${title}`;
}

/**
 * 所有记录弹层的保存逻辑：写入、震动、Toast、撤销。
 * 一个弹层只保存一次：写本地的这几十毫秒里、弹层收起之前，保存按钮还能点到，连点会多记一条（issue #69）。
 * 弹层每次打开都是新的一份（见 `SheetProvider`），所以挡住的只是这一次的重复点击；写失败了会放开。
 */
export function useSaveEvent() {
  const app = useApp();
  const sheet = useSheet();
  const { toast } = useFeedback();
  const units = useUnits();
  const guard = useRef(createTapGuard({ holdMs: TAP_HOLD_MS })).current;
  const { label } = app;
  return useCallback(
    async (
      event: EventData,
      id?: string,
      base?: EventData,
      /** 存上了，但有话要说（比如有照片没加上）：Toast 写这一句，照样能撤销。 */
      notice?: string,
    ) => {
      const latest = id ? app.store.getSnapshot().events.find((e) => e.id === id)?.data : undefined;
      // 修改沿用原来的记录人：是谁记的不因为谁改过而变。没有记录人的旧记录也不能算到修改者头上。
      const data: EventData = id
        ? latest
          ? mergeEdit(base ?? latest, latest, event)
          : event
        : { ...event, byName: event.byName ?? label };
      const saved = await guardTap(guard, 'save', Date.now, () => app.write('event', data, id));
      if (!saved.ran) return;
      const recordId = saved.value;
      sheet.close();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // 不说“已同步给妈妈”：这时只写进了这台手机，上传在后面，可能传不上去（2026-12-17）。
      // 没传上去的时候“今天”页的同步状态和时间线会说。
      const now = Date.now();
      toast(
        notice ??
          `${id ? t().records.saved : t().records.logged} · ${eventToastText(data, now, describeEvent(data, now, units))}`,
        {
          undo: id
            ? latest
              ? () => void app.write('event', latest, id)
              : undefined
            : () => void app.remove(recordId),
        },
      );
    },
    [app, sheet, toast, label, units, guard],
  );
}
