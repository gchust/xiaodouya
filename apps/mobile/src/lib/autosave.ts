/**
 * 点一个存一个的弹层用（换尿布记好之后的细节，F-200）：每次把最新的内容写到同一条记录上，
 * 一下接一下地写，后一次写在前一次之后。
 *
 * 写失败不能当成存上了：`save` 的结果是 false，`failed()` 一直是 true，界面据此说“没有存上”，
 * 直到后面有一次写成功。`value` 每次都是完整的最新内容，所以再写一次就把之前没写上的补上了；
 * `extras` 是只在某一次带上的字段（改时间、备注），没写上的留着，下一次写的时候一起带上。
 * 不依赖 React Native，可以直接写单元测试。
 */
export function createAutosave<T, E extends object>(
  write: (value: T, extras: Partial<E>) => Promise<void>,
) {
  let chain: Promise<unknown> = Promise.resolve();
  let pending: Partial<E> = {};
  let failed = false;
  return {
    /** 排到前面的写完之后再写。结果是这一次有没有写上，不会抛错。 */
    save(value: T, extras: Partial<E> = {}): Promise<boolean> {
      const run = chain.then(async () => {
        const all = { ...pending, ...extras };
        try {
          await write(value, all);
          pending = {};
          failed = false;
          return true;
        } catch {
          pending = all;
          failed = true;
          return false;
        }
      });
      chain = run;
      return run;
    },
    /** 排着的都写完（不管成没成）。 */
    async idle(): Promise<void> {
      await chain;
    },
    /** 最近一次写是不是失败了。 */
    failed: () => failed,
  };
}
