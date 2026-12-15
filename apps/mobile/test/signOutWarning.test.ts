import { setLocale } from '@xiaodouya/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { signOutWarning } from '../src/lib/signOutWarning';

afterEach(() => setLocale('zh'));

describe('退出登录前的提醒', () => {
  it('都传好了就没有提醒', () => {
    expect(signOutWarning({ pendingCount: 0, waitingCount: 0, pendingFiles: 0 })).toBeNull();
  });
  it('有没传的记录和文件：建议联网传完', () => {
    expect(signOutWarning({ pendingCount: 2, waitingCount: 0, pendingFiles: 1 })).toBe(
      '还有 2 条记录和 1 个文件没有传到服务器，退出后会丢失。建议联网（视频要连 Wi-Fi）传完后再退出。',
    );
  });
  it('没传的记录都在等记录空间：不建议联网，联网也传不上去', () => {
    const text = signOutWarning({ pendingCount: 2, waitingCount: 2, pendingFiles: 0 });
    expect(text).toBe(
      '还有 2 条记录因为家庭的记录空间满了没有传到服务器，退出后会丢失。要等腾出空间后才传得上去。',
    );
    expect(text).not.toContain('联网');
  });
  it('一部分在等记录空间：照常建议联网，再说明其中几条联网也传不上去', () => {
    expect(signOutWarning({ pendingCount: 3, waitingCount: 1, pendingFiles: 2 })).toBe(
      '还有 3 条记录和 2 个文件没有传到服务器，退出后会丢失。建议联网（视频要连 Wi-Fi）传完后再退出。其中 1 条记录在等家庭的记录空间，联网也传不上去。',
    );
  });
  it('英文意思一样', () => {
    setLocale('en');
    const full = signOutWarning({ pendingCount: 1, waitingCount: 1, pendingFiles: 0 });
    expect(full).toBe(
      "You still have 1 record that hasn't reached the server because your family's record space is full. It will be lost if you sign out, and can only upload once there is room.",
    );
    expect(signOutWarning({ pendingCount: 3, waitingCount: 2, pendingFiles: 0 })).toMatch(
      /2 of the records are waiting for record space and won't upload even when online\.$/,
    );
  });
});
