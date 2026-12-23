import { describe, expect, it } from 'vitest';
import { createAutosave } from '../src/lib/autosave';

/** 换尿布记好之后点一个存一个（F-200）：写失败不能当成存上了，下一次要补上。 */

interface Extras {
  note?: string | undefined;
  at?: number;
}

function setup() {
  const written: { value: string; extras: Extras }[] = [];
  let failures = 0;
  const gates: (() => void)[] = [];
  let gated = false;
  const autosave = createAutosave<string, Extras>(async (value, extras) => {
    if (gated) await new Promise<void>((resolve) => gates.push(resolve));
    if (failures > 0) {
      failures -= 1;
      throw new Error('disk full');
    }
    written.push({ value, extras });
  });
  return {
    autosave,
    written,
    failNext: (n = 1) => {
      failures = n;
    },
    gate: () => {
      gated = true;
    },
    release: () => gates.shift()?.(),
    waiting: () => gates.length,
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('createAutosave', () => {
  it('一下接一下地写，顺序和点的顺序一样', async () => {
    const { autosave, written, gate, release, waiting } = setup();
    gate();
    const first = autosave.save('一泡');
    const second = autosave.save('两泡');
    // 第一下还没写完，第二下不能抢到前面去：这时只有第一下在等。
    await tick();
    expect(waiting()).toBe(1);
    release();
    await first;
    expect(written.map((w) => w.value)).toEqual(['一泡']);
    await tick();
    release();
    expect(await second).toBe(true);
    expect(written.map((w) => w.value)).toEqual(['一泡', '两泡']);
    expect(autosave.failed()).toBe(false);
  });

  it('写失败：结果是 false，不抛错，一直说没存上，直到后面有一次写成功', async () => {
    const { autosave, written, failNext } = setup();
    failNext();
    expect(await autosave.save('两泡')).toBe(false);
    expect(autosave.failed()).toBe(true);
    expect(written).toEqual([]);
    // 再写一次完整的内容就补上了。
    expect(await autosave.save('两泡')).toBe(true);
    expect(autosave.failed()).toBe(false);
    expect(written).toEqual([{ value: '两泡', extras: {} }]);
  });

  it('只带一次的字段（备注、时间）没写上的留着，下一次一起带上，不会悄悄丢掉', async () => {
    const { autosave, written, failNext } = setup();
    failNext(2);
    await autosave.save('金黄', { note: '有点稀' });
    await autosave.save('金黄', { at: 1234 });
    expect(autosave.failed()).toBe(true);
    // 第三次什么都没带，之前两次的备注和时间都要写上。
    expect(await autosave.save('金黄 · 糊状')).toBe(true);
    expect(written).toEqual([{ value: '金黄 · 糊状', extras: { note: '有点稀', at: 1234 } }]);
    // 写上之后就不再带了。
    await autosave.save('金黄 · 糊状 · 奶瓣少');
    expect(written[1]).toEqual({ value: '金黄 · 糊状 · 奶瓣少', extras: {} });
  });

  it('清空备注也是要写的一项：失败后重试时还是清空', async () => {
    const { autosave, written, failNext } = setup();
    failNext();
    await autosave.save('两泡', { note: undefined });
    await autosave.save('两泡');
    expect(written).toHaveLength(1);
    expect('note' in (written[0]?.extras ?? {})).toBe(true);
    expect(written[0]?.extras.note).toBeUndefined();
  });

  it('前一次失败不挡后一次：排着的照样写', async () => {
    const { autosave, written, failNext } = setup();
    failNext();
    const first = autosave.save('一泡');
    const second = autosave.save('两泡');
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    await autosave.idle();
    expect(written.map((w) => w.value)).toEqual(['两泡']);
    expect(autosave.failed()).toBe(false);
  });
});
