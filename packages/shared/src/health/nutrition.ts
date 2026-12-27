import { toDisplayExact, type VolumeUnit, volumeToMlExact } from '../domain/units';
import { t } from '../i18n';
import type {
  EventData,
  FormulaBasis,
  FormulaData,
  FormulaSnapshot,
  NutrientValues,
} from '../schemas';
import {
  type NutrientKey,
  type NutrientTarget,
  type NutritionReferenceUse,
  referenceBandFor,
} from './nutritionReferences';

/**
 * 奶粉营养估算。只说记录能证明的事：
 * - 有任何一次喂奶算不进去（亲喂、母乳、没标注、奶粉没数据），就是“数据不足”并说明原因。
 *   亲喂没有奶量，记录上写的 0ml 不能当成没吃。
 * - 结论只给已经结束的日子，今天只说“目前已摄入 xx%”。
 * - 不评价品牌，也不判断“超过上限”。
 *
 * 奶量是记下的奶量，不知道宝宝有没有喝完，所以界面一直写“估算”。
 */

export const nutrientKeys: readonly NutrientKey[] = [
  'energyKcal',
  'proteinG',
  'fatG',
  'carbsG',
  'calciumMg',
  'ironMg',
  'vitaminDUg',
];

const nutrient = (key: NutrientKey, unit: string, decimals: number) => ({
  get label() {
    return t().domain.nutrition[key];
  },
  unit,
  decimals,
});

export const nutrientMeta: Record<NutrientKey, { label: string; unit: string; decimals: number }> =
  {
    energyKcal: nutrient('energyKcal', 'kcal', 0),
    proteinG: nutrient('proteinG', 'g', 1),
    fatG: nutrient('fatG', 'g', 1),
    carbsG: nutrient('carbsG', 'g', 1),
    calciumMg: nutrient('calciumMg', 'mg', 0),
    ironMg: nutrient('ironMg', 'mg', 2),
    vitaminDUg: nutrient('vitaminDUg', 'µg', 1),
  };

/** 1 µg 维生素 D = 40 IU。NIH ODS Vitamin D Fact Sheet（更新于 2025-06-27）。 */
const IU_PER_UG_VITAMIN_D = 40;
/** 1 kcal = 4.184 kJ，食品标签通用的热化学卡路里。 */
const KJ_PER_KCAL = 4.184;

export const iuToUg = (iu: number) => iu / IU_PER_UG_VITAMIN_D;
export const ugToIu = (ug: number) => ug * IU_PER_UG_VITAMIN_D;
export const kjToKcal = (kj: number) => kj / KJ_PER_KCAL;
export const kcalToKj = (kcal: number) => kcal * KJ_PER_KCAL;

// ─── 每 100 ml 冲调后 ───────────────────────────────────────

type FormulaLabel = Pick<FormulaData, 'basis' | 'values' | 'powderGPer100ml' | 'mix'>;

/** 只取认识的营养素，缺失的不写键。 */
function presentNutrients(values: NutrientValues, scale = 1): NutrientValues {
  const result: NutrientValues = {};
  for (const key of nutrientKeys) {
    const value = values[key];
    if (value !== undefined) result[key] = value * scale;
  }
  return result;
}

/**
 * 记下的每 100 ml 奶量里有多少。标签可能按每 100 ml 冲好的奶，也可能按每 100 g 粉，后者要知道
 * 每 100 ml 用了多少克粉（`powderGPer100ml`）。
 *
 * 水量和冲好的奶量并不相等（粉本身占体积），所以不去猜冲好后是多少：填了冲调方法的奶粉，奶量就按加的水量算，
 * 粉的克数由勺数直接得出。见下面的“冲调方法”。
 */
export function per100mlValues(formula: FormulaLabel): {
  values: NutrientValues;
  needsRatio: boolean;
} {
  if (formula.basis === 'per100ml') {
    return { values: presentNutrients(formula.values), needsRatio: false };
  }
  if (!formula.powderGPer100ml) return { values: {}, needsRatio: true };
  return {
    values: presentNutrients(formula.values, formula.powderGPer100ml / 100),
    needsRatio: false,
  };
}

export function formulaSnapshot(formula: FormulaData): FormulaSnapshot {
  return { name: formula.name, per100ml: per100mlValues(formula).values };
}

/** 这款奶粉现在缺什么。配置列表和编辑页用来提醒。 */
export function formulaDataGaps(formula: FormulaData): {
  needsRatio: boolean;
  missing: NutrientKey[];
} {
  const { values, needsRatio } = per100mlValues(formula);
  return { needsRatio, missing: nutrientKeys.filter((key) => values[key] === undefined) };
}

// ─── 冲调方法 ───────────────────────────────────────────────

/**
 * 罐身的冲调表写的是“30 ml 水兑 1 平匙”，旁边印着每平匙约几克。表单就问这三个数：原来问的
 * “每 100 ml 冲好的奶用多少克粉”罐身上没有，把 30 填进去，蛋白质就成了参考量的三倍多。
 *
 * 填了冲调方法的奶粉，记下的奶量按加的水量算（仓库所有者 2026-12-27 确认）：150 ml 水、30 ml 兑 1 勺就是 5 勺，
 * 粉的克数不用猜冲好后涨了多少。有人记的是冲好后瓶子上的刻度的话会多算约一成，界面写明“奶量按加的水量算”。
 */
export interface FormulaMixComplete {
  waterMl: number;
  scoops: number;
  scoopG: number;
}

const mixRatio = (mix: FormulaMixComplete) => (mix.scoops * mix.scoopG * 100) / mix.waterMl;

type MixSource = Pick<FormulaData, 'basis' | 'powderGPer100ml' | 'mix'>;

/**
 * 三项都有、并且和 `powderGPer100ml` 对得上的冲调方法，否则是 null。
 *
 * 旧版 App 不认识 `mix`，在那边改比例只会改 `powderGPer100ml`，留下的 `mix` 就对不上了。
 * 计算一直只看 `powderGPer100ml`，对不上的 `mix` 不拿来显示，也不带进表单。
 */
export function formulaMixOf(formula: MixSource): FormulaMixComplete | null {
  const { waterMl, scoops, scoopG } = formula.mix ?? {};
  const ratio = formula.powderGPer100ml;
  if (formula.basis !== 'per100g' || !waterMl || !scoops || !scoopG || !ratio) return null;
  const mix = { waterMl, scoops, scoopG };
  return Math.abs(mixRatio(mix) - ratio) <= 1e-9 * ratio ? mix : null;
}

const round1 = (value: number) => Number(value.toFixed(1));

/** 这么多水要几勺、多少克粉。给表单里的核对用，一眼能看出和平时冲的是不是一回事。 */
export function mixExample(
  formula: MixSource,
  waterMl: number,
): { scoops: number; powderG: number } | null {
  const mix = formulaMixOf(formula);
  if (!mix) return null;
  return {
    scoops: round1((waterMl / mix.waterMl) * mix.scoops),
    powderG: round1((waterMl * mixRatio(mix)) / 100),
  };
}

// ─── 数值像不像婴儿奶 ───────────────────────────────────────

/**
 * 只用来拦明显填错的数字（把每 100 g 的数值当成每 100 ml、把水量填成每勺克数），不评价奶粉。
 *
 * 来源：Codex《婴儿配方及特殊医用婴儿配方食品标准》CODEX STAN 72-1981（2007 年修订，2015 年修正）中文版，
 * 2026-12-27 读的 fao.org 上的 PDF（CXS_072c_2015.pdf）。
 * - 3.1.2：按说明书配制的即食婴儿配方食品，每 100 mL 不低于 60 kcal（250 kJ），不高于 70 kcal（295 kJ）。
 * - 3.1.3：蛋白质每 100 kcal 最低 1.8 g、最高 3.0 g。换成每 100 mL 是 60×1.8/100 到 70×3.0/100，即 1.08–2.1 g。
 *
 * 余量是自己定的，没有文献依据：低于下限的 0.75 倍、高于上限的 1.6 倍才拦（能量 45–112 kcal，蛋白质 0.81–3.36 g）。
 * 要留出来的有：按加的水量算比按冲好的奶高约一成（PITFALLS“奶粉标签要看清是哪种形态”），
 * 早产儿奶粉和医生要求冲浓一些的情况。填错的数字离得很远（505 kcal、152 kcal），不靠边界来分。
 */
const TYPICAL_PER_100ML = {
  energyKcal: [60, 70],
  proteinG: [(60 * 1.8) / 100, (70 * 3.0) / 100],
} as const;
const PLAUSIBLE_LOW = 0.75;
const PLAUSIBLE_HIGH = 1.6;

export interface FormulaImplausible {
  key: keyof typeof TYPICAL_PER_100ML;
  /** 算出来的每 100 ml 含量。 */
  amount: number;
  typical: readonly [number, number];
}

/** 算得出每 100 ml、并且明显不像婴儿奶时返回是哪一项。算不出来（缺比例、没填）的谈不上对不对。 */
export function formulaImplausible(formula: FormulaLabel): FormulaImplausible | null {
  const { values } = per100mlValues(formula);
  for (const key of ['energyKcal', 'proteinG'] as const) {
    const amount = values[key];
    if (amount === undefined) continue;
    const typical = TYPICAL_PER_100ML[key];
    if (amount < typical[0] * PLAUSIBLE_LOW || amount > typical[1] * PLAUSIBLE_HIGH) {
      return { key, amount, typical };
    }
  }
  return null;
}

export function formulaImplausibleText(found: FormulaImplausible, basis: FormulaBasis): string {
  const { unit, decimals, label } = nutrientMeta[found.key];
  const [low, high] = found.typical;
  return t().domain.nutrition.implausible(
    label,
    formatNutrientAmount(found.key, found.amount),
    `${low.toFixed(decimals)}–${high.toFixed(decimals)} ${unit}`,
    basis === 'per100g',
  );
}

// ─── 手动录入 ───────────────────────────────────────────────

export interface FormulaForm {
  name: string;
  basis: FormulaBasis;
  /** 罐身的冲调方法，留着打的字。水量按 `waterUnit`。只有每 100 g 奶粉时用。 */
  mix: { water: string; scoops: string; scoopG: string };
  waterUnit: VolumeUnit;
  energyUnit: 'kcal' | 'kj';
  vitaminDUnit: 'ug' | 'iu';
  fields: Record<NutrientKey, string>;
}

const emptyFields = (): Record<NutrientKey, string> => ({
  energyKcal: '',
  proteinG: '',
  fatG: '',
  carbsG: '',
  calciumMg: '',
  ironMg: '',
  vitaminDUg: '',
});

export function emptyFormulaForm(name = '', waterUnit: VolumeUnit = 'ml'): FormulaForm {
  return {
    name,
    basis: 'per100ml',
    mix: { water: '', scoops: '', scoopG: '' },
    waterUnit,
    energyUnit: 'kcal',
    vitaminDUnit: 'ug',
    fields: emptyFields(),
  };
}

/** 显示用，去掉换算留下的长尾巴。 */
function trimNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

export function formulaFormFromData(
  formula: Pick<FormulaData, 'name' | 'basis' | 'values' | 'powderGPer100ml' | 'mix'>,
  waterUnit: VolumeUnit = 'ml',
): FormulaForm {
  const form = emptyFormulaForm(formula.name, waterUnit);
  form.basis = formula.basis;
  // 有比例时只带对得上的冲调方法；没有比例的是还没填全，把已经填的带出来接着填。
  const mix = formula.powderGPer100ml ? formulaMixOf(formula) : formula.mix;
  const text = (value: number | undefined) => (value === undefined ? '' : trimNumber(value));
  form.mix = {
    water: text(mix?.waterMl === undefined ? undefined : toDisplayExact(mix.waterMl, waterUnit)),
    scoops: text(mix?.scoops),
    scoopG: text(mix?.scoopG),
  };
  for (const key of nutrientKeys) {
    const value = formula.values[key];
    if (value !== undefined) form.fields[key] = trimNumber(value);
  }
  return form;
}

/**
 * 切换 kcal/kJ、µg/IU 时把已填的数字一起换算。换了单位数字却不变的话，67 kcal 会被悄悄存成 67 kJ；
 * 换算之后数字变了，先填数字后选单位的人也看得见，能改回来。
 */
export function changeFormUnit(
  form: FormulaForm,
  field: 'energy' | 'vitaminD',
  unit: 'kcal' | 'kj' | 'ug' | 'iu',
): FormulaForm {
  const key: NutrientKey = field === 'energy' ? 'energyKcal' : 'vitaminDUg';
  const current = field === 'energy' ? form.energyUnit : form.vitaminDUnit;
  const next: FormulaForm =
    field === 'energy'
      ? { ...form, energyUnit: unit as FormulaForm['energyUnit'] }
      : { ...form, vitaminDUnit: unit as FormulaForm['vitaminDUnit'] };
  const value = parseAmount(form.fields[key]);
  if (current === unit || value === null || value === undefined) return next;
  const convert: Record<string, (n: number) => number> = {
    kj: kcalToKj,
    kcal: kjToKcal,
    iu: ugToIu,
    ug: iuToUg,
  };
  const converted = convert[unit]?.(value) ?? value;
  next.fields = { ...form.fields, [key]: trimNumber(converted) };
  return next;
}

function parseAmount(text: string): number | undefined | null {
  const trimmed = text.trim().replace(',', '.');
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value <= 100_000 ? value : null;
}

export type FormulaFormResult = { ok: true; data: FormulaData } | { ok: false; error: string };

type CheckedLabel = Pick<FormulaData, 'basis' | 'values' | 'powderGPer100ml' | 'mix'>;

export type FormulaFormCheck =
  | {
      ok: true;
      label: CheckedLabel;
      /**
       * 冲调方法填得怎么样。`legacy` 是三项都空着、沿用旧表单填过的“每 100 ml 冲好的奶用多少克粉”；
       * `none` 是没有（每 100 ml 的标签，或者三项都空着）。
       */
      mix: 'none' | 'partial' | 'complete' | 'legacy';
      /** 换算后的每 100 ml，算不出来时是空的。 */
      per100ml: NutrientValues;
      implausible: FormulaImplausible | null;
    }
  | { ok: false; error: string };

const MIX_LIMITS = { waterMl: 1000, scoops: 100, scoopG: 100 } as const;

/**
 * 表单现在填的内容能算出什么。不看名字，所以一边填一边就能显示核对的结果。
 * 空着的保持缺失，填错的报错：两者都不能悄悄变成 0。
 */
export function formulaFormCheck(form: FormulaForm, existing?: FormulaData): FormulaFormCheck {
  const text = t().domain.nutrition;
  const values: NutrientValues = {};
  for (const key of nutrientKeys) {
    const parsed = parseAmount(form.fields[key]);
    if (parsed === null) return { ok: false, error: text.badNumber(nutrientMeta[key].label) };
    if (parsed === undefined) continue;
    if (key === 'energyKcal' && form.energyUnit === 'kj') values[key] = kjToKcal(parsed);
    else if (key === 'vitaminDUg' && form.vitaminDUnit === 'iu') values[key] = iuToUg(parsed);
    else values[key] = parsed;
  }
  const label: CheckedLabel = { basis: form.basis, values };
  let mix: 'none' | 'partial' | 'complete' | 'legacy' = 'none';
  if (form.basis === 'per100g') {
    const water = parseAmount(form.mix.water);
    const typed = {
      waterMl: typeof water === 'number' ? volumeToMlExact(water, form.waterUnit) : water,
      scoops: parseAmount(form.mix.scoops),
      scoopG: parseAmount(form.mix.scoopG),
    };
    const filled: FormulaData['mix'] = {};
    for (const key of ['waterMl', 'scoops', 'scoopG'] as const) {
      const value = typed[key];
      if (value === undefined) continue;
      if (value === null || value === 0 || value > MIX_LIMITS[key]) {
        return { ok: false, error: text.badMix };
      }
      filled[key] = value;
    }
    const { waterMl, scoops, scoopG } = filled;
    if (waterMl && scoops && scoopG) {
      const ratio = mixRatio({ waterMl, scoops, scoopG });
      if (ratio > 100) return { ok: false, error: text.badMix };
      label.mix = filled;
      label.powderGPer100ml = ratio;
      mix = 'complete';
    } else if (waterMl || scoops || scoopG) {
      label.mix = filled;
      mix = 'partial';
    } else if (
      existing?.basis === 'per100g' &&
      existing.powderGPer100ml &&
      !formulaMixOf(existing)
    ) {
      // 表单里本来就没有带出冲调方法（旧表单填的比例），空着不是“清掉了”。
      label.powderGPer100ml = existing.powderGPer100ml;
      mix = 'legacy';
    }
  }
  return {
    ok: true,
    label,
    mix,
    per100ml: per100mlValues(label).values,
    implausible: formulaImplausible(label),
  };
}

export function formulaFromForm(form: FormulaForm, existing?: FormulaData): FormulaFormResult {
  const name = form.name.trim();
  if (!name) return { ok: false, error: t().domain.nutrition.needName };
  const check = formulaFormCheck(form, existing);
  if (!check.ok) return check;
  if (check.implausible) {
    return { ok: false, error: formulaImplausibleText(check.implausible, form.basis) };
  }
  const { powderGPer100ml: _ratio, mix: _mix, ...rest } = existing ?? {};
  return { ok: true, data: { ...rest, type: 'formula', name, ...check.label } };
}

// ─── 一天的汇总和判断 ───────────────────────────────────────

/** 少于这么多次，或者记录集中在一小段时间，多半有漏记，分不清是“少”还是“没记”。 */
const MIN_FEEDS_FOR_CONCLUSION = 4;
const MIN_SPAN_FOR_CONCLUSION_MS = 12 * 3_600_000;
/** 过了这个月龄辅食是正常来源，只看奶不能说不够。来源同健康规则：约 6 个月开始添加辅食。 */
const SOLIDS_AGE_MONTHS = 6;
/** 吃药记录可能是补充剂（维生素 D 滴剂、铁剂），这几项不能只看奶。 */
const SUPPLEMENT_NUTRIENTS: readonly NutrientKey[] = ['calciumMg', 'ironMg', 'vitaminDUg'];

export type NutrientStatus = 'progress' | 'met' | 'below' | 'insufficient' | 'no-reference';

export interface NutrientResult {
  key: NutrientKey;
  /**
   * 算进去的部分，不是当天的全部摄入。没有任何一次能算这一项时是 null，
   * 不能写成 0：0 的意思是“没吃到”，这里的意思是“不知道”。
   */
  amount: number | null;
  target: NutrientTarget | null;
  /** 向下取整，差一点的不会显示成 100%。 */
  percent: number | null;
  status: NutrientStatus;
  text: string;
  /** 只针对这一项的说明，比如标签没填。 */
  note: string | null;
}

export interface DayNutrition {
  ended: boolean;
  feeds: number;
  countedFeeds: number;
  countedMl: number;
  /** 喂奶里有几次完全算不进去。 */
  uncountedFeeds: number;
  /** 喂奶里有几次是亲喂。 */
  breastfedFeeds: number;
  /** 整天层面的说明，每条都是一句话，直接显示。 */
  reasons: string[];
  nutrients: NutrientResult[];
}

export interface DayNutritionInput {
  events: readonly EventData[];
  /** 这一天的范围由调用方按手机时区算好，这里不判断“今天”。 */
  dayStart: number;
  dayEnd: number;
  now: number;
  ageMonths: number;
  reference: NutritionReferenceUse;
}

type Feed = Extract<EventData, { type: 'feed' }>;

function hasAnyValue(per100ml: NutrientValues): boolean {
  return nutrientKeys.some((key) => per100ml[key] !== undefined);
}

export function assessDayNutrition(input: DayNutritionInput): DayNutrition {
  const { dayStart, dayEnd, now, ageMonths, reference } = input;
  const inDay = input.events.filter((e) => e.at >= dayStart && e.at < dayEnd && e.at <= now);
  const feeds = inDay.filter((e): e is Feed => e.type === 'feed');
  const ended = now >= dayEnd;

  let unmarked = 0;
  let noFormula = 0;
  let breastfed = 0;
  let breast = 0;
  let mixed = 0;
  let noData = 0;
  const counted: { ml: number; per100ml: NutrientValues }[] = [];
  for (const feed of feeds) {
    // 亲喂不知道吃了多少，记录上的 0ml 不是摄入量。先看它，旧版改过的亲喂可能还带着别的奶类型。
    if (feed.method === 'breast') breastfed += 1;
    else if (!feed.milkType) unmarked += 1;
    else if (feed.milkType === 'breast') breast += 1;
    else if (feed.milkType === 'mixed') mixed += 1;
    else if (!feed.formula) noFormula += 1;
    else if (!hasAnyValue(feed.formula.per100ml)) noData += 1;
    else counted.push({ ml: feed.ml, per100ml: feed.formula.per100ml });
  }
  const uncountedFeeds = unmarked + noFormula + breastfed + breast + mixed + noData;

  const text = t().domain.nutrition;
  const reasons: string[] = [];
  if (feeds.length === 0) reasons.push(text.noFeeds);
  if (unmarked > 0) reasons.push(text.unmarked(unmarked));
  if (noFormula > 0) reasons.push(text.noFormula(noFormula));
  if (breastfed > 0) reasons.push(text.breastfed(breastfed));
  if (breast > 0) reasons.push(text.breast(breast));
  if (mixed > 0) reasons.push(text.mixed(mixed));
  if (noData > 0) reasons.push(text.noData(noData));

  // 已结束的日子才有“记得够不够”的问题，今天本来就还没记完。
  let thinRecord = false;
  if (ended && feeds.length > 0) {
    const times = feeds.map((feed) => feed.at);
    if (feeds.length < MIN_FEEDS_FOR_CONCLUSION) {
      thinRecord = true;
      reasons.push(text.thinCount(feeds.length));
    } else if (Math.max(...times) - Math.min(...times) < MIN_SPAN_FOR_CONCLUSION_MS) {
      thinRecord = true;
      reasons.push(text.thinSpan);
    }
  }
  const blocked = feeds.length === 0 || uncountedFeeds > 0 || thinRecord;

  const hasSolids = inDay.some((e) => e.type === 'solids');
  const solidsMatter = hasSolids || ageMonths >= SOLIDS_AGE_MONTHS;
  const hasMed = inDay.some((e) => e.type === 'med');

  const band = referenceBandFor(reference.table, ageMonths);
  let solidsNoted = false;
  let medNoted = false;
  const nutrients = nutrientKeys.map((key): NutrientResult => {
    let total = 0;
    let missing = 0;
    for (const feed of counted) {
      const value = feed.per100ml[key];
      if (value === undefined) missing += 1;
      else total += (value * feed.ml) / 100;
    }
    const amount = missing < counted.length ? total : null;
    const target = band?.amounts[key] ?? null;
    const percent = target && amount !== null ? Math.floor((amount / target.amount) * 100) : null;
    const note = missing > 0 ? text.missingField(missing) : null;
    const result = { key, amount, target, percent, note };
    if (blocked || missing > 0)
      return { ...result, status: 'insufficient', text: text.insufficient };
    if (!target) return { ...result, status: 'no-reference', text: text.noReference };
    if (!ended) return { ...result, status: 'progress', text: text.progress(percent) };
    if (total >= target.amount) return { ...result, status: 'met', text: text.met };
    // 奶以外的来源没记或没法估算：“够”可以说，“不够”不能说。
    const medMatters = hasMed && SUPPLEMENT_NUTRIENTS.includes(key);
    if (solidsMatter || medMatters) {
      if (solidsMatter) solidsNoted = true;
      else medNoted = true;
      return { ...result, status: 'insufficient', text: text.insufficient };
    }
    return { ...result, status: 'below', text: text.below };
  });
  if (solidsNoted) reasons.push(text.solidsNote);
  if (medNoted) reasons.push(text.medNote);

  return {
    ended,
    feeds: feeds.length,
    countedFeeds: counted.length,
    countedMl: counted.reduce((sum, feed) => sum + feed.ml, 0),
    uncountedFeeds,
    breastfedFeeds: breastfed,
    reasons,
    nutrients,
  };
}

/** 今天页入口的一句话，克制，不说够不够。没有喂奶记录时不显示入口。 */
export function nutritionEntryText(day: DayNutrition): string | null {
  // 一天全是亲喂时没有奶粉可算，这一行只会一直写“数据不足”，不显示。营养页里照样能看到原因。
  if (day.feeds === 0 || day.breastfedFeeds === day.feeds) return null;
  const text = t().domain.nutrition;
  if (day.uncountedFeeds > 0) return text.entryUncounted(day.uncountedFeeds);
  const first = day.nutrients.find((n) => n.status === 'progress');
  if (first) return text.entryProgress(nutrientMeta[first.key].label, first.percent);
  return day.nutrients.every((n) => n.status === 'no-reference')
    ? text.entryIntakeOnly
    : text.insufficient;
}

export function formatNutrientAmount(key: NutrientKey, amount: number): string {
  const { unit, decimals } = nutrientMeta[key];
  return `${amount.toFixed(decimals)} ${unit}`;
}

/** 列表里的一行数量。数据不足时写“已算”，不让人把算进去的部分当成当天的总量。 */
export function nutrientAmountText(nutrient: NutrientResult): string {
  const { key, amount, target, status } = nutrient;
  const text = t().domain.nutrition;
  const prefix = status === 'insufficient' ? text.countedPrefix : '';
  const head = amount === null ? '—' : `${prefix}${formatNutrientAmount(key, amount)}`;
  return target ? text.reference(head, formatNutrientAmount(key, target.amount)) : head;
}
