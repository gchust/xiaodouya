import {
  type BabyData,
  buildWidgetView,
  type EventData,
  metricUnits,
  startOfLocalDay,
  type WidgetSession,
} from '@xiaodouya/shared';
import { describe, expect, it, vi } from 'vitest';

// 库的入口会加载原生模块，vitest 里加载不了。这里换成只做“把属性摊平”的替身：
// 要看的是我们的布局交出去的文字、字号、点击和时钟，不是库怎么画。
vi.mock('react-native-android-widget', () => {
  const make = (name: string) => {
    const component = () => null;
    component.__name__ = name;
    component.convertProps = ({ style, ...rest }: { style?: object }) => ({ ...style, ...rest });
    return component;
  };
  return {
    FlexWidget: make('FlexWidget'),
    TextWidget: make('TextWidget'),
    ImageWidget: make('ImageWidget'),
    SvgWidget: make('SvgWidget'),
  };
});

const { renderWidgetFor } = await import('../src/widgets/views');
type WidgetFeedback = import('../src/widgets/views').WidgetFeedback;
type WidgetName = import('../src/widgets/views').WidgetName;

interface Element {
  type: {
    (props: unknown): Element;
    __name__?: string;
    convertProps?: (props: unknown) => Node['props'];
  };
  props: { children?: Element | (Element | null)[] } & Record<string, unknown>;
}

/** 和库的 `buildWidgetTree` 一样：一层层调用组件，直到遇到带 `__name__` 的基础元素。 */
function buildWidgetTree(input: Element): Node {
  let element = input;
  while (!element.type.__name__) element = element.type(element.props);
  const { children, ...rest } = element.props;
  const list = (Array.isArray(children) ? children : children ? [children] : []).flat();
  return {
    type: element.type.__name__,
    props: element.type.convertProps?.(rest) ?? {},
    children: list.filter((child): child is Element => Boolean(child)).map(buildWidgetTree),
  };
}

interface Node {
  type: string;
  props: Record<string, unknown> & { text?: string; clock?: { timeZone: string; format: string } };
  children?: Node[];
}

const HOUR = 3_600_000;
const MIN = 60_000;
const now = new Date(2026, 10, 24, 16, 30, 0).getTime();
const session: WidgetSession = { signedIn: true, hasFamily: true, role: 'caregiver', label: '' };
const baby: BabyData = { name: '测试豆', birthAt: now - 30 * 24 * HOUR };
const ids = { feed: 'f', sleep: 's', wee: 'w', poo: 'p', both: 'b' };

function view(events: EventData[]) {
  const v = buildWidgetView({
    session,
    baby,
    entries: events.map((data, i) => ({ id: `e${i}`, data })),
    units: metricUnits,
    now,
    dayStart: startOfLocalDay(now),
    syncedAt: now,
  });
  if (v.kind !== 'ready') throw new Error('blocked');
  return v;
}

function flat(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flat)];
}

function tree(
  name: Parameters<typeof renderWidgetFor>[0],
  events: EventData[],
  size?: { width: number; height: number },
) {
  const { light } = renderWidgetFor(name, view(events), ids, undefined, size);
  return flat(buildWidgetTree(light as unknown as Element));
}

const texts = (nodes: Node[]) => nodes.flatMap((n) => (n.props.text ? [n.props.text] : []));
const clocks = (nodes: Node[]) => nodes.flatMap((n) => (n.props.clock ? [n.props.clock] : []));
const fontSizes = (nodes: Node[]) =>
  nodes.flatMap((n) => (typeof n.props.fontSize === 'number' ? [n.props.fontSize] : []));

const fed: EventData = { type: 'feed', at: now - 2 * HOUR - 15 * MIN, ml: 120 };

describe('记喂奶小工具', () => {
  it('大字是自己走的“过了多久”，说明写喂的钟点，不写上次喂了多少', () => {
    const nodes = tree('FeedWidget', [fed]);
    expect(clocks(nodes)).toHaveLength(1);
    expect(clocks(nodes)[0]?.format).toBe('H:mm');
    expect(clocks(nodes)[0]?.timeZone).toMatch(/^GMT([+-]\d\d:\d\d)?$/);
    expect(texts(nodes)).toContain('距上次喂奶 · 14:15');
    // 奶量只出现在按钮上：那是这一下要记的。
    expect(texts(nodes).filter((x) => x.includes('120ml'))).toEqual(['＋ 120ml']);
  });

  it('超过 20 小时的记录不用时钟（满 24 小时会绕回 0），写日期和钟点', () => {
    const nodes = tree('FeedWidget', [{ type: 'feed', at: now - 21 * HOUR, ml: 120 }]);
    expect(clocks(nodes)).toHaveLength(0);
    expect(texts(nodes)).toContain('19:30');
  });

  it('字号不跟手机的字体大小', () => {
    const nodes = tree('FeedWidget', [fed]).filter((n) => n.type === 'TextWidget');
    expect(nodes.length).toBeGreaterThan(3);
    expect(nodes.every((n) => n.props.allowFontScaling === false)).toBe(true);
  });

  it('小工具拉大字跟着变大，缩小跟着变小', () => {
    const max = (size: { width: number; height: number }) =>
      Math.max(...fontSizes(tree('FeedWidget', [fed], size)));
    expect(max({ width: 156, height: 164 })).toBe(34);
    expect(max({ width: 234, height: 246 })).toBe(51);
    expect(max({ width: 125, height: 131 })).toBeLessThan(34);
  });
});

describe('尿布和睡眠小工具', () => {
  it('尿布和醒着也写过了多久', () => {
    const diaper = tree('DiaperWidget', [{ type: 'diaper', at: now - 40 * MIN, kind: 'wee' }]);
    expect(clocks(diaper)).toHaveLength(1);
    expect(texts(diaper)).toContain('距上次 · 尿尿 15:50');
    const sleep = tree('SleepWidget', [{ type: 'sleep', at: now - 3 * HOUR, endAt: now - HOUR }]);
    expect(clocks(sleep)).toHaveLength(1);
    expect(texts(sleep)).toContain('醒着 · 从 15:30');
  });
});

describe('刚记好换尿布（F-200）', () => {
  const wee: EventData = { type: 'diaper', at: now, kind: 'wee' };
  const logged = (events: EventData[], shown: WidgetFeedback, name: WidgetName, height = 164) => {
    const { light } = renderWidgetFor(name, view(events), ids, shown, {
      width: name === 'QuickWidget' ? 320 : 156,
      height,
    });
    return flat(buildWidgetTree(light as unknown as Element));
  };
  const actions = (nodes: Node[]) =>
    nodes.flatMap((n) => (n.props.clickAction === 'RECORD' ? [n.props.clickActionData] : []));
  const asking: WidgetFeedback = {
    eventId: 'e0',
    title: '尿尿',
    at: now,
    button: 'wee',
    followUp: 'weeAmount',
  };

  it('尿布小工具：三个按钮换成四个尿量，点的是刚记的那条，不是新记一条', () => {
    const nodes = logged([wee], asking, 'DiaperWidget');
    expect(texts(nodes)).toEqual([
      '测试豆',
      '今天 1 次',
      '已记好 · 尿尿 16:30',
      '一泡',
      '两泡',
      '三泡',
      '一大包',
      '不选也行 · 点卡片修改',
    ]);
    expect(actions(nodes)).toEqual(
      ['one', 'two', 'three', 'full'].map((amount) => ({
        type: 'diaperAmount',
        eventId: 'e0',
        amount,
      })),
    );
    // 四个按钮一样宽：字数不一样（`三泡`、`一大包`），按 flex 分会不一样宽。
    const widths = nodes.filter((n) => n.props.clickAction === 'RECORD').map((n) => n.props.width);
    expect(widths).toEqual([61, 61, 61, 61]);
    // 没有“过了多久”的时钟：这时写的是刚记好的钟点。
    expect(clocks(nodes)).toHaveLength(0);
  });

  it('尿布小工具：点了尿量、写好之前，被点的那个写“记录中…”，别的不变', () => {
    const { light } = renderWidgetFor(
      'DiaperWidget',
      view([wee]),
      ids,
      asking,
      { width: 156, height: 164 },
      'two',
    );
    const all = texts(flat(buildWidgetTree(light as unknown as Element)));
    expect(all).toContain('记录中…');
    expect(all).not.toContain('两泡');
    expect(all).toContain('一泡');
  });

  it('尿布小工具：选好尿量后是平时的“已记好”，不再问一遍', () => {
    const nodes = logged(
      [{ ...wee, weeAmount: 'two' }],
      { eventId: 'e0', title: '尿尿 · 两泡', at: now, button: 'wee' },
      'DiaperWidget',
    );
    expect(texts(nodes)).toEqual([
      '测试豆',
      '今天 1 次',
      '已记好 · 尿尿 · 两泡',
      '16:30',
      '记错了点下面',
      '修改或撤销',
    ]);
    expect(actions(nodes)).toEqual([]);
  });

  it('尿布小工具：便便和都有提示去 App 里补细节，按钮打开这条记录', () => {
    const nodes = logged(
      [{ type: 'diaper', at: now, kind: 'poo' }],
      { eventId: 'e0', title: '便便', at: now, button: 'poo', followUp: 'details' },
      'DiaperWidget',
    );
    expect(texts(nodes)).toEqual([
      '测试豆',
      '今天 1 次',
      '已记好 · 便便',
      '16:30',
      '细节和照片在 App 里记',
      '补充细节或撤销',
    ]);
    const button = nodes.find(
      (n) => n.props.accessibilityLabel && n.children?.[0]?.props.text === '补充细节或撤销',
    );
    expect(button?.props.clickActionData).toEqual({ uri: 'xiaodouya://today?event=e0' });
  });

  it('快捷记录：整排换成“已记好 / 修改”和四个尿量', () => {
    const nodes = logged([fed, wee], asking, 'QuickWidget', 62);
    expect(texts(nodes)).toEqual(['已记好', '修改', '一泡', '两泡', '三泡', '一大包']);
    expect(actions(nodes)).toHaveLength(4);
    const widths = nodes.filter((n) => n.props.clickAction === 'RECORD').map((n) => n.props.width);
    expect(new Set(widths).size).toBe(1);
    // 五个按钮加四个间隔正好放进一排（左右各留 8）。
    expect(
      Number(widths[0]) * 4 + Math.floor(Number(widths[0]) * 1.35) + 4 * 6,
    ).toBeLessThanOrEqual(320 - 16);
  });

  it('快捷记录：便便记好后只有被点的按钮变绿，写“补细节”', () => {
    const nodes = logged(
      [fed, { type: 'diaper', at: now, kind: 'poo' }],
      { eventId: 'e1', title: '便便', at: now, button: 'poo', followUp: 'details' },
      'QuickWidget',
      62,
    );
    expect(texts(nodes)).toEqual(['喂奶', '120ml', '尿尿', '已记好', '补细节', '都有', '睡着了']);
  });
});

describe('快捷记录', () => {
  const events: EventData[] = [fed, { type: 'diaper', at: now - 40 * MIN, kind: 'wee' }];

  it('一格高只有一排五个按钮，没有标题和最近的记录', () => {
    const nodes = tree('QuickWidget', events, { width: 352, height: 84 });
    expect(texts(nodes)).toEqual(['喂奶', '120ml', '尿尿', '便便', '都有', '睡着了']);
    expect(nodes.filter((n) => n.props.clickAction === 'RECORD')).toHaveLength(5);
  });

  it('两格高有标题和最近的记录，喂奶不写奶量', () => {
    const all = texts(tree('QuickWidget', events, { width: 352, height: 168 }));
    expect(all.some((x) => x.includes('第 31 天'))).toBe(true);
    expect(all).toContain('14:15');
    // 只有按钮上有奶量。
    expect(all.filter((x) => x.includes('120ml'))).toEqual(['120ml']);
  });
});
