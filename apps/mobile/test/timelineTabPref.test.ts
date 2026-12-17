import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({
  file: null as string | null,
  failWrite: false,
}));

// 每次“重新打开 App”都要重新载入这个模块，但不必把整个 shared 也重新载入一遍（很慢，并行跑时会超时）。
const shared = vi.hoisted(() => ({ mod: null as unknown }));
vi.mock('@xiaodouya/shared', async (importOriginal) => {
  shared.mod ??= await importOriginal();
  return shared.mod as object;
});

vi.mock('expo-file-system', () => ({
  Paths: { document: '/doc' },
  File: class {
    get exists() {
      return disk.file !== null;
    }
    textSync() {
      return disk.file ?? '';
    }
    writeSync(text: string) {
      if (disk.failWrite) throw new Error('disk full');
      disk.file = text;
    }
  },
}));

async function launch(saved: string | null) {
  vi.resetModules();
  disk.file = saved;
  disk.failWrite = false;
  return import('../src/lib/timelineTabPref');
}

describe('今天页时间线记住上次选的 tab', () => {
  // 第一次载入 shared 要转译整个包，单独计时，不算进第一条用例的 5 秒里。
  beforeAll(async () => {
    await import('@xiaodouya/shared');
  }, 60_000);

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('第一次打开是喂奶', async () => {
    const mod = await launch(null);
    expect(mod.currentTimelineTab()).toBe('feed');
  });

  it('选过尿布，下次打开还是尿布', async () => {
    const first = await launch(null);
    first.setTimelineTab('diaper');
    const saved = disk.file;
    const next = await launch(saved);
    expect(next.currentTimelineTab()).toBe('diaper');
  });

  it('文件坏了回到喂奶', async () => {
    const mod = await launch('{oops');
    expect(mod.currentTimelineTab()).toBe('feed');
  });

  it('写不进去时这次照样换好', async () => {
    const mod = await launch(null);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    disk.failWrite = true;
    mod.setTimelineTab('sleep');
    expect(mod.currentTimelineTab()).toBe('sleep');
  });
});
