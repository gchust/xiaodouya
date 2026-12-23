import { afterEach, describe, expect, it } from 'vitest';
import {
  canReadMediaScope,
  type DiaperDetails,
  type DiaperEvent,
  describeEvent,
  diaperDetailsFor,
  diaperDetailsOf,
  diaperDetailText,
  EventData,
  eventMatchesSearch,
  isAllowedMime,
  isPublicMediaScope,
  type MediaRef,
  mediaRefsIn,
  metricUnits,
  parseCollectionData,
  parseSearchQuery,
  parseWidgetAction,
  planWidgetAction,
  setLocale,
  togglePooColor,
  togglePooCurdSize,
  togglePooCurds,
  togglePooGreen,
  togglePooGreenShare,
  toggleWeeAmount,
  type WidgetEntry,
  type WidgetSession,
  withDiaperDetail,
  withLocale,
  withoutMedia,
} from '../src';

/** 换尿布的细节和照片。内容都是虚构的。 */

const at = new Date(2026, 11, 23, 15, 25).getTime();
const photo = (id: string): MediaRef => ({
  id,
  kind: 'image',
  mime: 'image/jpeg',
  size: 1200,
  hasThumb: true,
});
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

const diaper = (kind: DiaperEvent['kind'], details: DiaperDetails = {}): DiaperEvent => ({
  type: 'diaper',
  at,
  kind,
  ...details,
});

afterEach(() => setLocale('zh'));

describe('记录的格式', () => {
  it('没有细节的旧记录和以前一样', () => {
    const parsed = EventData.parse({ type: 'diaper', at, kind: 'wee' });
    expect(parsed).toEqual({ type: 'diaper', at, kind: 'wee' });
    expect(diaperDetailText(parsed as DiaperEvent)).toBe('');
  });

  it('细节和照片原样读出来', () => {
    const data = diaper('both', {
      weeAmount: 'full',
      pooColor: 'earthy',
      pooGreen: 'half',
      pooTexture: 'runny',
      pooCurds: 'many',
      pooCurdSize: 'rice',
      photos: [photo(P1)],
    });
    expect(EventData.parse(data)).toEqual(data);
  });

  it('以后多出来的选项不能让这条换尿布从时间线消失，别的字段照旧', () => {
    const parsed = EventData.parse({
      type: 'diaper',
      at,
      kind: 'poo',
      pooColor: 'a-new-color',
      pooTexture: 'mushy',
    });
    expect(parsed).toMatchObject({ kind: 'poo', pooTexture: 'mushy' });
    expect((parsed as DiaperEvent).pooColor).toBeUndefined();
  });

  it('照片读不懂时整条记录留着不显示，不能悄悄把照片的引用丢掉', () => {
    const broken = { type: 'diaper', at, kind: 'poo', photos: [{ id: 'not-a-uuid' }] };
    expect(parseCollectionData('event', broken)).toBeNull();
  });
});

describe('写成一行字', () => {
  it('尿尿只写尿量', () => {
    expect(diaperDetailText(diaper('wee', { weeAmount: 'two' }))).toBe('两泡');
    expect(diaperDetailText(diaper('wee', { weeAmount: 'full' }))).toBe('一大包');
  });

  it('便便：颜色、性状、奶瓣、照片，按这个顺序', () => {
    expect(
      diaperDetailText(
        diaper('poo', {
          pooColor: 'golden',
          pooGreen: 'quarter',
          pooTexture: 'mushy',
          pooCurds: 'few',
          pooCurdSize: 'millet',
          photos: [photo(P1)],
        }),
      ),
    ).toBe('金黄，墨绿约 1/4 · 糊状 · 奶瓣少（小米大小） · 1 张照片');
  });

  it('墨绿的几种写法', () => {
    const color = (details: DiaperDetails) => diaperDetailText(diaper('poo', details));
    expect(color({ pooColor: 'golden' })).toBe('金黄');
    expect(color({ pooColor: 'earthy', pooGreen: 'some' })).toBe('土黄带墨绿');
    expect(color({ pooColor: 'earthy', pooGreen: 'fifth' })).toBe('土黄，墨绿约 1/5');
    expect(color({ pooGreen: 'all' })).toBe('墨绿');
    expect(color({ pooGreen: 'some' })).toBe('墨绿');
    expect(color({ pooGreen: 'third' })).toBe('墨绿约 1/3');
    // 别的版本可能留下“全部墨绿”和底色并存的记录：全部就是全部。
    expect(color({ pooColor: 'golden', pooGreen: 'all' })).toBe('墨绿');
  });

  it('都有：两边各带上名字', () => {
    expect(
      diaperDetailText(
        diaper('both', { weeAmount: 'full', pooColor: 'earthy', pooTexture: 'runny' }),
      ),
    ).toBe('尿尿一大包 · 便便土黄 · 稀');
    expect(diaperDetailText(diaper('both', { pooTexture: 'runny' }))).toBe('便便稀');
    expect(diaperDetailText(diaper('both', { weeAmount: 'one' }))).toBe('尿尿一泡');
  });

  it('只写这种尿布用得上的：尿尿不写便便的细节，没选奶瓣不写大小', () => {
    expect(diaperDetailText(diaper('wee', { pooColor: 'golden', photos: [photo(P1)] }))).toBe('');
    expect(diaperDetailText(diaper('poo', { weeAmount: 'two', pooCurdSize: 'rice' }))).toBe('');
  });

  it('英文是同一组选项', () => {
    const data = diaper('both', {
      weeAmount: 'two',
      pooColor: 'golden',
      pooGreen: 'quarter',
      pooTexture: 'mushy',
      pooCurds: 'few',
      pooCurdSize: 'millet',
      photos: [photo(P1), photo(P2)],
    });
    expect(withLocale('en', () => diaperDetailText(data))).toBe(
      'Wet: 2 pees · Dirty: Golden yellow, about 1/4 dark green · Mushy · A few milk curds (millet-sized) · 2 photos',
    );
  });

  it('标题不变，细节接在后面；别的记录不受影响', () => {
    const data = diaper('wee', { weeAmount: 'two' });
    const title = describeEvent(data, at, metricUnits);
    expect(title).toBe('换尿布 · 尿尿');
    expect(withDiaperDetail(title, data)).toBe('换尿布 · 尿尿 · 两泡');
    expect(withDiaperDetail(title, diaper('wee'))).toBe('换尿布 · 尿尿');
    expect(withDiaperDetail('喂奶 90ml', { type: 'feed', at, ml: 90 })).toBe('喂奶 90ml');
  });

  it('搜细节里的字能找到这条', () => {
    const data = diaper('poo', { pooGreen: 'all', pooTexture: 'mushy' });
    const hit = (query: string) =>
      eventMatchesSearch(data, parseSearchQuery(query), at, metricUnits);
    expect(hit('墨绿')).toBe(true);
    expect(hit('糊状')).toBe(true);
    expect(hit('金黄')).toBe(false);
  });
});

describe('选项之间的规则', () => {
  it('再点一次已经选中的就是取消', () => {
    expect(toggleWeeAmount({}, 'two')).toEqual({ weeAmount: 'two' });
    expect(toggleWeeAmount({ weeAmount: 'two' }, 'two').weeAmount).toBeUndefined();
    expect(toggleWeeAmount({ weeAmount: 'two' }, 'full').weeAmount).toBe('full');
  });

  it('金黄和土黄二选一', () => {
    expect(togglePooColor({ pooColor: 'golden' }, 'earthy').pooColor).toBe('earthy');
    expect(togglePooColor({ pooColor: 'golden' }, 'golden').pooColor).toBeUndefined();
  });

  it('墨绿叠加在底色上；没有底色时只选墨绿就是全部', () => {
    expect(togglePooGreen({ pooColor: 'golden' })).toEqual({
      pooColor: 'golden',
      pooGreen: 'some',
    });
    expect(togglePooGreen({}).pooGreen).toBe('all');
    expect(togglePooGreen({ pooColor: 'golden', pooGreen: 'half' }).pooGreen).toBeUndefined();
  });

  it('选“全部”就没有底色；整泡墨绿时再选底色，占多少要重新选', () => {
    expect(togglePooGreenShare({ pooColor: 'golden', pooGreen: 'some' }, 'all')).toEqual({
      pooColor: undefined,
      pooGreen: 'all',
    });
    expect(togglePooColor({ pooGreen: 'all' }, 'earthy')).toEqual({
      pooColor: 'earthy',
      pooGreen: 'some',
    });
    // 别的占比不动底色，再点一次回到“有墨绿、没选多少”。
    expect(togglePooGreenShare({ pooColor: 'golden', pooGreen: 'some' }, 'third')).toEqual({
      pooColor: 'golden',
      pooGreen: 'third',
    });
    expect(togglePooGreenShare({ pooColor: 'golden', pooGreen: 'third' }, 'third').pooGreen).toBe(
      'some',
    );
  });

  it('取消奶瓣时大小也一起取消', () => {
    const picked = togglePooCurdSize(togglePooCurds({}, 'few'), 'millet');
    expect(picked).toEqual({ pooCurds: 'few', pooCurdSize: 'millet' });
    expect(togglePooCurds(picked, 'many')).toEqual({ pooCurds: 'many', pooCurdSize: 'millet' });
    expect(togglePooCurds(picked, 'few')).toEqual({ pooCurds: undefined, pooCurdSize: undefined });
  });

  it('从“都有”改成“尿尿”：便便的细节和照片从记录里拿掉，反过来也一样', () => {
    const all: DiaperDetails = {
      weeAmount: 'two',
      pooColor: 'golden',
      pooGreen: 'fifth',
      pooTexture: 'mushy',
      pooCurds: 'few',
      pooCurdSize: 'rice',
      photos: [photo(P1)],
    };
    expect(diaperDetailsFor('both', all)).toEqual(all);
    expect(diaperDetailsFor('wee', all)).toEqual({
      weeAmount: 'two',
      pooColor: undefined,
      pooGreen: undefined,
      pooTexture: undefined,
      pooCurds: undefined,
      pooCurdSize: undefined,
      photos: undefined,
    });
    expect(diaperDetailsFor('poo', all)).toEqual({ ...all, weeAmount: undefined });
    // 每个键都在：合并进记录时才会把原来的值清掉。
    expect(Object.keys(diaperDetailsFor('wee', {})).sort()).toEqual(
      Object.keys(diaperDetailsOf(diaper('wee'))).sort(),
    );
    // 空的照片列表不写进记录。
    expect(diaperDetailsFor('poo', { photos: [] }).photos).toBeUndefined();
  });
});

describe('照片是记录的文件', () => {
  it('只看回忆的家人读不到，也不走公开地址；只收图片', () => {
    expect(canReadMediaScope('viewer', 'record')).toBe(false);
    expect(canReadMediaScope('caregiver', 'record')).toBe(true);
    expect(canReadMediaScope('admin', 'record')).toBe(true);
    expect(isPublicMediaScope('record')).toBe(false);
    expect(isPublicMediaScope('document')).toBe(false);
    expect(isPublicMediaScope('personal')).toBe(false);
    expect(isPublicMediaScope('memory')).toBe(true);
    expect(isPublicMediaScope('avatar')).toBe(true);
    expect(isAllowedMime('image/jpeg', 'record')).toBe(true);
    expect(isAllowedMime('video/mp4', 'record')).toBe(false);
    expect(isAllowedMime('application/pdf', 'record')).toBe(false);
  });

  it('取消上传时能从记录里找到并拿掉这张照片，别的内容不动', () => {
    const data = { ...diaper('poo', { pooColor: 'golden', photos: [photo(P1), photo(P2)] }), x: 1 };
    expect(mediaRefsIn('event', data).map((ref) => ref.id)).toEqual([P1, P2]);
    expect(withoutMedia('event', data, new Set([P1]))).toEqual({ ...data, photos: [photo(P2)] });
    // 最后一张也拿掉：不留空数组，和没拍过照的记录一样。
    const none = withoutMedia('event', data, new Set([P1, P2]));
    expect(none).toEqual({ type: 'diaper', at, kind: 'poo', pooColor: 'golden', x: 1 });
    expect(none && 'photos' in none).toBe(false);
    expect(
      withoutMedia('event', data, new Set(['33333333-3333-4333-8333-333333333333'])),
    ).toBeNull();
  });

  it('别的记录不会被当成带文件的', () => {
    expect(mediaRefsIn('event', { type: 'feed', at, ml: 90, photos: [photo(P1)] })).toEqual([]);
    expect(mediaRefsIn('event', diaper('wee'))).toEqual([]);
  });
});

describe('小工具上选尿量', () => {
  const member: WidgetSession = {
    signedIn: true,
    hasFamily: true,
    role: 'caregiver',
    label: '爸爸',
  };
  const entry = (id: string, data: EventData): WidgetEntry => ({ id, data });
  const plan = (
    action: Parameters<typeof planWidgetAction>[0],
    entries: WidgetEntry[],
    session = member,
  ) =>
    planWidgetAction(action, {
      session,
      hasBaby: true,
      entries,
      formulas: [],
      isKnownId: (id) => entries.some((e) => e.id === id),
      now: at + 4000,
    });
  const pick = { type: 'diaperAmount', eventId: 'd1', amount: 'two' } as const;

  it('写在刚记的那条上：时间、记录人都不变，不多记一条', () => {
    const logged = { ...diaper('wee'), byName: '爸爸' };
    expect(plan(pick, [entry('d1', logged)])).toEqual({
      kind: 'write',
      id: 'd1',
      data: { ...logged, weeAmount: 'two' },
    });
  });

  it('“都有”也能选尿量，便便的细节不动', () => {
    const logged = diaper('both', { pooColor: 'golden' });
    expect(plan(pick, [entry('d1', logged)])).toMatchObject({
      kind: 'write',
      data: { kind: 'both', pooColor: 'golden', weeAmount: 'two' },
    });
  });

  it('已经撤销了、改成了便便、已经是这个量：都不写', () => {
    expect(plan(pick, [])).toEqual({ kind: 'noop' });
    expect(plan(pick, [entry('d1', diaper('poo'))])).toEqual({ kind: 'noop' });
    expect(plan(pick, [entry('d1', diaper('wee', { weeAmount: 'two' }))])).toEqual({
      kind: 'noop',
    });
    expect(plan(pick, [entry('d1', { type: 'feed', at, ml: 90 })])).toEqual({ kind: 'noop' });
  });

  it('只看回忆的家人点了不写', () => {
    expect(plan(pick, [entry('d1', diaper('wee'))], { ...member, role: 'viewer' })).toEqual({
      kind: 'blocked',
    });
  });

  it('点击数据要认得出来，不认识的尿量不处理', () => {
    expect(parseWidgetAction(pick)).toEqual(pick);
    expect(parseWidgetAction({ ...pick, amount: 'huge' })).toBeNull();
    expect(parseWidgetAction({ type: 'diaperAmount', amount: 'two' })).toBeNull();
  });
});
