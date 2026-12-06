import { requireOptionalNativeModule } from 'expo-modules-core';

interface NativeWidgetRefresh {
  /** 桌面上有小豆芽的小工具时排上定时刷新（已经排着就不动），一个都没有时取消。 */
  schedule(): Promise<void>;
}

/** iOS 上没有这个模块（`platforms` 只写了 android）。 */
export const WidgetRefreshNative =
  requireOptionalNativeModule<NativeWidgetRefresh>('WidgetRefresh');
