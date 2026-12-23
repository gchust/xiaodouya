import { t } from '../i18n';
import type {
  DiaperKind,
  EventData,
  MediaRef,
  PooColor,
  PooCurdSize,
  PooCurds,
  PooGreen,
  PooTexture,
  WeeAmount,
} from '../schemas';

/**
 * 换尿布的细节：尿了几泡，便便的颜色、性状、奶瓣和照片。都是选填，只记录，不判断正常不正常。
 * 弹层和小工具都只改这里的字段，规则写在一处。
 */
export type DiaperEvent = Extract<EventData, { type: 'diaper' }>;

export interface DiaperDetails {
  weeAmount?: WeeAmount | undefined;
  pooColor?: PooColor | undefined;
  pooGreen?: PooGreen | undefined;
  pooTexture?: PooTexture | undefined;
  pooCurds?: PooCurds | undefined;
  pooCurdSize?: PooCurdSize | undefined;
  photos?: MediaRef[] | undefined;
}

/** 每个键都在，没有的写成 undefined：合并进记录时会把原来的值清掉。 */
export interface WrittenDiaperDetails {
  weeAmount: WeeAmount | undefined;
  pooColor: PooColor | undefined;
  pooGreen: PooGreen | undefined;
  pooTexture: PooTexture | undefined;
  pooCurds: PooCurds | undefined;
  pooCurdSize: PooCurdSize | undefined;
  photos: MediaRef[] | undefined;
}

/** 能在界面上选的墨绿占比，从少到多。`some`（有但没选多少）不是一个按钮。 */
export const pooGreenShares = [
  'fifth',
  'quarter',
  'third',
  'half',
  'all',
] as const satisfies readonly PooGreen[];
export type PooGreenShare = (typeof pooGreenShares)[number];

/** 画占比的小横条用：墨绿占的比例。 */
export const pooGreenFraction: Record<PooGreenShare, number> = {
  fifth: 1 / 5,
  quarter: 1 / 4,
  third: 1 / 3,
  half: 1 / 2,
  all: 1,
};

export const hasWee = (kind: DiaperKind) => kind !== 'poo';
export const hasPoo = (kind: DiaperKind) => kind !== 'wee';

export function diaperDetailsOf(event: DiaperEvent): DiaperDetails {
  return {
    weeAmount: event.weeAmount,
    pooColor: event.pooColor,
    pooGreen: event.pooGreen,
    pooTexture: event.pooTexture,
    pooCurds: event.pooCurds,
    pooCurdSize: event.pooCurdSize,
    photos: event.photos,
  };
}

/**
 * 写进记录的细节：只留这种尿布用得上的。每个键都写出来（没有的是 undefined），
 * 这样从“都有”改成“尿尿”时，便便的细节和照片会从记录里拿掉，不会留在看不见的地方。
 */
export function diaperDetailsFor(kind: DiaperKind, details: DiaperDetails): WrittenDiaperDetails {
  const wee = hasWee(kind);
  const poo = hasPoo(kind);
  const photos = poo && details.photos && details.photos.length > 0 ? details.photos : undefined;
  return {
    weeAmount: wee ? details.weeAmount : undefined,
    pooColor: poo ? details.pooColor : undefined,
    pooGreen: poo ? details.pooGreen : undefined,
    pooTexture: poo ? details.pooTexture : undefined,
    pooCurds: poo ? details.pooCurds : undefined,
    pooCurdSize: poo && details.pooCurds ? details.pooCurdSize : undefined,
    photos,
  };
}

/** 再点一次已经选中的就是取消。 */
const toggled = <T>(current: T | undefined, value: T): T | undefined =>
  current === value ? undefined : value;

export function toggleWeeAmount(details: DiaperDetails, amount: WeeAmount): DiaperDetails {
  return { ...details, weeAmount: toggled(details.weeAmount, amount) };
}

/** 金黄和土黄二选一。整泡都是墨绿时再选底色，墨绿就不再是“全部”，占多少要重新选。 */
export function togglePooColor(details: DiaperDetails, color: PooColor): DiaperDetails {
  const pooColor = toggled(details.pooColor, color);
  const pooGreen = pooColor && details.pooGreen === 'all' ? 'some' : details.pooGreen;
  return { ...details, pooColor, pooGreen };
}

/** 墨绿叠加在底色上。没有底色时只选墨绿，就是整泡都是墨绿。 */
export function togglePooGreen(details: DiaperDetails): DiaperDetails {
  if (details.pooGreen) return { ...details, pooGreen: undefined };
  return { ...details, pooGreen: details.pooColor ? 'some' : 'all' };
}

/** 选墨绿占多少。“全部”就没有底色了。 */
export function togglePooGreenShare(details: DiaperDetails, share: PooGreenShare): DiaperDetails {
  if (details.pooGreen === share) return { ...details, pooGreen: 'some' };
  return {
    ...details,
    pooGreen: share,
    pooColor: share === 'all' ? undefined : details.pooColor,
  };
}

export function togglePooTexture(details: DiaperDetails, texture: PooTexture): DiaperDetails {
  return { ...details, pooTexture: toggled(details.pooTexture, texture) };
}

/** 奶瓣大小只在选了奶瓣多少之后才有。 */
export function togglePooCurds(details: DiaperDetails, curds: PooCurds): DiaperDetails {
  const pooCurds = toggled(details.pooCurds, curds);
  return { ...details, pooCurds, pooCurdSize: pooCurds ? details.pooCurdSize : undefined };
}

export function togglePooCurdSize(details: DiaperDetails, size: PooCurdSize): DiaperDetails {
  return { ...details, pooCurdSize: toggled(details.pooCurdSize, size) };
}

function pooColorText(details: DiaperDetails): string {
  const text = t().domain.diaper;
  const { pooGreen } = details;
  const base = details.pooColor ? text.pooColor[details.pooColor] : '';
  if (!pooGreen) return base;
  if (pooGreen === 'all') return text.green;
  if (pooGreen === 'some') return base ? text.colorWithGreen(base) : text.green;
  const share = text.greenShare[pooGreen];
  return base ? text.colorWithGreenShare(base, share) : text.greenShareOnly(share);
}

function pooParts(details: DiaperDetails): string[] {
  const text = t().domain.diaper;
  const parts = [pooColorText(details)];
  if (details.pooTexture) parts.push(text.texture[details.pooTexture]);
  if (details.pooCurds) {
    const curds = text.curds[details.pooCurds];
    parts.push(
      details.pooCurdSize ? text.curdsWithSize(curds, text.curdSize[details.pooCurdSize]) : curds,
    );
  }
  return parts.filter(Boolean);
}

/**
 * 细节写成一行：`两泡`、`金黄，墨绿约 1/4 · 糊状 · 奶瓣少（小米大小）· 1 张照片`。
 * “都有”时两边各带上名字：`尿尿两泡 · 便便金黄 · 稀`。没有细节是空字符串。
 * 只写这种尿布用得上的字段：别的版本留下的多余字段不显示。
 */
export function diaperDetailText(event: DiaperEvent): string {
  const text = t().domain.diaper;
  const details = diaperDetailsFor(event.kind, diaperDetailsOf(event));
  const wee = details.weeAmount ? text.weeAmount[details.weeAmount] : '';
  const poo = pooParts(details);
  const photos = details.photos ? [text.photos(details.photos.length)] : [];
  if (event.kind !== 'both') return [wee, ...poo, ...photos].filter(Boolean).join(' · ');
  const [first, ...rest] = poo;
  return [wee ? text.weePart(wee) : '', first ? text.pooPart(first) : '', ...rest, ...photos]
    .filter(Boolean)
    .join(' · ');
}

/** 时间线标题后面带上细节，Toast 和读屏用：`换尿布 · 尿尿 · 两泡`。 */
export function withDiaperDetail(title: string, event: EventData): string {
  if (event.type !== 'diaper') return title;
  const detail = diaperDetailText(event);
  return detail ? `${title} · ${detail}` : title;
}
