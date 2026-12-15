import { type EventData, formatDuration, t, undoWake } from '@xiaodouya/shared';
import { useCallback } from 'react';
import { useFeedback } from '../ui/overlays';
import { useApp } from './app';

/**
 * 结束一条还在睡的睡眠，提示可以撤销。今天页的按钮和记录弹层的“现在醒了”都走这里：
 * 半夜迷糊时点错一下，以前只能去改记录，而已经结束的睡眠改不回“还在睡”。
 */
export function useWakeUp() {
  const app = useApp();
  const { toast } = useFeedback();
  return useCallback(
    async (id: string, open: Extract<EventData, { type: 'sleep' }>) => {
      const end = Date.now();
      await app.write('event', { ...open, endAt: end }, id);
      toast(t().today.wokeUp(formatDuration(end - open.at)), {
        undo: () => {
          // 按现在的记录撤销，不是按点的时候那一份：这几秒里家人可能改过备注。
          const events = app.store.getSnapshot().events;
          const reopened = undoWake(
            events.find((e) => e.id === id)?.data,
            events.map((e) => e.data),
          );
          if (reopened) void app.write('event', reopened, id);
        },
      });
    },
    [app, toast],
  );
}
