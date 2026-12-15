import type { MeResponse } from '@xiaodouya/shared';
import { z } from 'zod';

/** 本地数据属于“哪个人在哪个家庭”。不依赖 React Native，便于测试。 */
// 删除账号走和主动退出相同的清除路径，见 app.tsx 的 clearSession。
export function sessionOwner(userId: string, familyId: string | null): string {
  return `${userId}/${familyId ?? ''}`;
}

/**
 * 只有换了人或换了家庭才清本地数据。同一个人重新登录时必须保留：
 * 里面可能有登录过期之前、还没来得及同步的记录。
 */
export function shouldClearLocalData(previousOwner: string | null, nextOwner: string): boolean {
  return previousOwner !== null && previousOwner !== nextOwner;
}

/**
 * 夜间安静由服务端判断，它只能从这里知道用户在哪个时区。没有手动设置时区的界面，
 * 所以手机的时区就是准的：新用户的默认值和出门换时区都走这一条。返回 null 表示不用改。
 */
export function timezoneToSync(current: string, device: string | null): string | null {
  return device && device !== current ? device : null;
}

/** 只看“这是不是一份身份”：其余字段随版本增减，旧版本存下的也要读得出来。 */
const StoredIdentity = z.looseObject({ user: z.looseObject({ id: z.string() }) });

/**
 * 启动时读存下来的身份，先用它进入 App，不等网络。存储里的内容是外部输入：读不懂（写到一半被杀、
 * 内容损坏）就当没有，等联网后从服务器重新取。在启动流程里抛错的话，App 会一直停在启动页。
 */
export function parseStoredMe(raw: string | null): MeResponse | null {
  if (!raw) return null;
  try {
    const parsed = StoredIdentity.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as unknown as MeResponse) : null;
  } catch {
    return null;
  }
}
