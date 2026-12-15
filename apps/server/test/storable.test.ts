import { describe, expect, it } from 'vitest';
import { storableJson } from '../src/storable';

describe('入库前换掉 jsonb 存不了的字符', () => {
  it('没有要换的时候原样返回，不复制', () => {
    const value = { title: '给宝宝 😀', list: [1, 'a', null, { ok: true }] };
    expect(storableJson(value)).toBe(value);
  });
  it('去掉 NUL，嵌套的数组、对象和键里的也去掉', () => {
    expect(storableJson({ 'k\u0000': ['a\u0000b', { text: '\u0000' }], n: 1 })).toEqual({
      k: ['ab', { text: '' }],
      n: 1,
    });
  });
  it('落单的代理项换成 U+FFFD，完整的表情不动', () => {
    expect(storableJson('笑\ud83d')).toBe('笑�');
    expect(storableJson('\ude00笑')).toBe('�笑');
    expect(storableJson('😀\ud83d😀')).toBe('😀�😀');
  });
  it('NUL 夹在一对代理项中间时，去掉后还是那个表情', () => {
    expect(storableJson('\ud83d\u0000\ude00')).toBe('😀');
  });
  it('不是字符串的值不动', () => {
    expect(storableJson(42)).toBe(42);
    expect(storableJson(null)).toBeNull();
    expect(storableJson(true)).toBe(true);
  });
});
