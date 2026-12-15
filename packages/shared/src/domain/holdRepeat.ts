/**
 * 按住加减号时，第 `count` 次变化之后隔多久再变一次（毫秒）。
 * 开头慢一点，松手时能停在想要的数上；按住超过一秒说明要走得远，加快一倍。
 * 体温 0.1 一格：从 36.8 到 39.0 是 22 格，按住约 1.7 秒。
 */
export function holdRepeatDelay(count: number): number {
  return count < 10 ? 110 : 55;
}
