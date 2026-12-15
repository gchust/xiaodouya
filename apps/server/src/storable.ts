/**
 * Postgres 的 jsonb 存不了两种字符：NUL（`\u0000`），和落单的 UTF-16 代理项（表情被从中间切开后剩下的半个）。
 * 带着它们入库会让整条语句失败。同步是一批记录一个事务，一条失败整批回滚，App 下次原样重发，
 * 这台手机就再也同步不了。所以入库前换掉：NUL 去掉，落单的代理项换成 U+FFFD，内容其余部分不动。
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: 要找的就是 NUL。
const NUL = /\u0000/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function storableText(text: string): string {
  // 先去 NUL：夹在一对代理项中间的 NUL 去掉后，它们又是完整的一个字符。
  return text.replace(NUL, '').replace(LONE_SURROGATE, '�');
}

/** 把 JSON 值里所有字符串（包括键）换成 jsonb 存得下的。没有要换的时候返回原来的值。 */
export function storableJson<T>(value: T): T {
  if (typeof value === 'string') return storableText(value) as T;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const clean = storableJson(item);
      if (clean !== item) changed = true;
      return clean;
    });
    return changed ? (next as T) : value;
  }
  if (value !== null && typeof value === 'object') {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const cleanKey = storableText(key);
      const clean = storableJson(item);
      if (cleanKey !== key || clean !== item) changed = true;
      next[cleanKey] = clean;
    }
    return changed ? (next as T) : value;
  }
  return value;
}
