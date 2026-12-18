import { afterEach, describe, expect, it } from 'vitest';
import {
  ageText,
  assessTemperature,
  DAYS_PER_MONTH,
  dayLabel,
  describeEvent,
  describeEventIn,
  doseStatus,
  type EventData,
  formatDateHeader,
  formatDuration,
  formatFullDate,
  formatMonthDay,
  growthChartEndDays,
  growthChartNotes,
  growthMeasures,
  growthPointText,
  knowledgeForAge,
  type Locale,
  messagesFor,
  metricUnits,
  milestoneTemplates,
  newCustomVaccineId,
  optionalRecordedText,
  optionalStartText,
  optionalVaccineBook,
  otherVaccineRecords,
  percentileText,
  regionFor,
  regionList,
  roleLabels,
  scaleFor,
  setLocale,
  summarize24h,
  summaryText,
  todayInsight,
  type VaccineDose,
  vaccineRecordName,
  vaccineStatuses,
  withLocale,
} from '../src';

const CJK = /[㐀-鿿　-〿＀-￯]/;
const HOUR = 3_600_000;
const NOW = new Date(2026, 10, 2, 12).getTime();
const both = <T>(run: () => T): { zh: T; en: T } => ({
  zh: withLocale('zh', run),
  en: withLocale('en', run),
});
/** 句子里的数字，排序后比较。阈值、月龄、次数都不能因为翻译变。 */
const numbers = (text: string) =>
  (text.match(/\d+(\.\d+)?/g) ?? []).map(Number).sort((a, b) => a - b);

afterEach(() => setLocale('zh'));

describe('健康提示：两种语言完全一致', () => {
  const temps = [
    [38, 1], // 3 个月以下发烧
    [38.5, 2],
    [39, 4], // 6 个月以下高烧
    [39.5, 5],
    [38, 8], // 发烧
    [37.5, 8], // 偏高
    [35.5, 1], // 过低
    [35.5, 8], // 偏低
    [36.2, 8], // 有点偏低
    [36.8, 8], // 正常
  ] as const;

  for (const unit of ['c', 'f'] as const) {
    it.each(temps)(`%s℃ %s 个月 单位 ${unit}：严重程度和阈值都一样`, (celsius, months) => {
      const { zh, en } = both(() => assessTemperature(celsius, months, unit));
      expect(en.level).toBe(zh.level);
      expect(numbers(en.hint)).toEqual(numbers(zh.hint));
      expect(numbers(en.note)).toEqual(numbers(zh.note));
      expect(en.hint).not.toMatch(CJK);
      expect(en.note).not.toMatch(CJK);
    });
  }

  it('“尽快就医”的紧迫程度不能变弱', () => {
    for (const [celsius, months] of [
      [38, 1],
      [39, 4],
      [35.5, 1],
    ] as const) {
      const en = withLocale('en', () => assessTemperature(celsius, months));
      expect(en.level).toBe('urgent');
      expect(en.note).toContain('as soon as possible');
      expect(en.hint).toContain('as soon as possible');
      expect(en.hint).not.toMatch(/\b(may|might|consider|could)\b/i);
    }
  });

  it('38℃ 在华氏度下写成 100.4°F', () => {
    const en = withLocale('en', () => assessTemperature(38, 1, 'f'));
    expect(en.hint).toContain('100.4°F');
    expect(en.hint).toContain('under 3 months');
  });

  const feed = (at: number): EventData => ({ type: 'feed', at, ml: 90, byName: '妈妈' });
  const wet = (at: number): EventData => ({ type: 'diaper', at, kind: 'wee', byName: '妈妈' });

  const scenarios: Record<string, readonly EventData[]> = {
    '第一天只记了一条，数据不足': [feed(NOW - HOUR)],
    记满一天但偏少: [feed(NOW - 30 * HOUR), feed(NOW - 4 * HOUR), wet(NOW - 3 * HOUR)],
    记满一天正常: [
      ...Array.from({ length: 8 }, (_, i) => feed(NOW - (i * 3 + 1) * HOUR)),
      ...Array.from({ length: 7 }, (_, i) => wet(NOW - (i * 3 + 2) * HOUR)),
      feed(NOW - 30 * HOUR),
    ],
    睡着了: [{ type: 'sleep', at: NOW - HOUR, byName: '妈妈' }, feed(NOW - 2 * HOUR)],
    忘了结束睡眠: [{ type: 'sleep', at: NOW - 20 * HOUR, byName: '妈妈' }],
  };
  const birthAt = new Date(2026, 8, 20).getTime();

  it.each(Object.entries(scenarios))('%s：提示的语气和数字一样', (_name, events) => {
    const { zh, en } = both(() => todayInsight(events, birthAt, NOW));
    expect(en?.tone).toBe(zh?.tone);
    expect(numbers(en?.text ?? '')).toEqual(numbers(zh?.text ?? ''));
    expect(en?.text).not.toMatch(CJK);
  });

  it('数据不足或偏少时，英文同样不能安慰说吃够了', () => {
    for (const name of ['第一天只记了一条，数据不足', '记满一天但偏少']) {
      const en = withLocale('en', () => todayInsight(scenarios[name] ?? [], birthAt, NOW));
      expect(en?.text).not.toMatch(/\b(enough|plenty|sufficient|fine|good|great)\b/i);
    }
    const low = withLocale('en', () => todayInsight(scenarios.记满一天但偏少 ?? [], birthAt, NOW));
    expect(low?.tone).toBe('attention');
    expect(low?.text).toContain('Fewer than usual');
    expect(low?.text).toContain('asking a doctor');
    // 喂得够也只说事实，不下“够了”的结论。
    const normal = withLocale('en', () => todayInsight(scenarios.记满一天正常 ?? [], birthAt, NOW));
    expect(normal?.tone).toBe('neutral');
    expect(normal?.text).not.toMatch(/\b(enough|plenty|sufficient)\b/i);
  });

  describe('生长曲线（F-148）', () => {
    const DAY = 86_400_000;
    const birthAt = new Date(2026, 0, 10, 8).getTime();
    const sexes = ['female', 'male', undefined] as const;
    const ZH_JUDGEMENT = /偏瘦|偏胖|太瘦|太胖|偏小|偏大|偏矮|偏高|正常|不足|超重|发育迟缓|营养不良/;
    const EN_JUDGEMENT =
      /\b(normal|healthy|underweight|overweight|thin|fat|small for|too (small|big|short|tall)|stunted|malnourished)\b/i;

    it('图下的说明一一对应、数字一样，免责声明和早产提示一直在，不评价好坏', () => {
      for (const measure of growthMeasures) {
        for (const sex of sexes) {
          for (const months of [3, 36, 72]) {
            const { zh, en } = both(() =>
              growthChartNotes(measure, sex, growthChartEndDays(months * DAYS_PER_MONTH)),
            );
            expect(en).toHaveLength(zh.length);
            en.forEach((note, i) => {
              expect(numbers(note)).toEqual(numbers(zh[i] ?? ''));
              expect(note).not.toMatch(CJK);
              expect(note).not.toMatch(EN_JUDGEMENT);
              expect(zh[i]).not.toMatch(ZH_JUDGEMENT);
            });
            expect(zh).toContain('曲线只是参考，生长情况请以医生判断为准。');
            expect(zh.join('')).toContain('早产');
            expect(en.join('')).toContain('born early');
            expect(en.join('')).toContain("doctor's judgment");
            // 没填性别时不提参考线和百分位。
            if (!sex) for (const note of [...zh, ...en]) expect(note).not.toMatch(/P\d|WHO/);
          }
        }
      }
    });

    it('点开一个点：两种语言的月龄、数值、百分位一样；没填性别时不说百分位', () => {
      const point = { at: birthAt + 102 * DAY, ageDays: 102, value: 6.2, birth: false };
      for (const measure of growthMeasures) {
        for (const sex of sexes) {
          for (const units of [
            metricUnits,
            { ...metricUnits, weight: 'lb', length: 'in' } as const,
          ]) {
            const { zh, en } = both(() => growthPointText(point, birthAt, measure, sex, units));
            expect(numbers(en.text)).toEqual(numbers(zh.text));
            expect(numbers(en.a11y)).toEqual(numbers(zh.a11y));
            expect(en.percentile).toBe(zh.percentile);
            expect(en.text).not.toMatch(CJK);
            expect(`${en.text}${en.a11y}`).not.toMatch(EN_JUDGEMENT);
            expect(`${zh.text}${zh.a11y}`).not.toMatch(ZH_JUDGEMENT);
            if (!sex) {
              expect(zh.percentile).toBeNull();
              expect(`${zh.text}${en.text}${zh.a11y}${en.a11y}`).not.toMatch(/P\d/);
            } else {
              expect(zh.text).toMatch(/P\d/);
            }
          }
        }
      }
      expect(growthPointText(point, birthAt, 'weight', 'female', metricUnits).text).toMatch(
        /^3 个月零 \d+ 天 · 6\.2 kg · 约 P\d+$/,
      );
    });

    it('P1 以下、P99 以上两种语言都只说低于、高于', () => {
      for (const p of [0.3, 1, 50.4, 99, 99.7]) {
        const { zh, en } = both(() => percentileText(p));
        expect(numbers(en)).toEqual(numbers(zh));
      }
    });
  });

  it('按月龄的常识卡一一对应，数字一样', () => {
    for (const months of [1, 4, 8, 14]) {
      for (const unit of ['c', 'f'] as const) {
        const { zh, en } = both(() => knowledgeForAge(months, unit));
        expect(en).toHaveLength(zh.length);
        en.forEach((card, i) => {
          expect(numbers(card.body)).toEqual(numbers(zh[i]?.body ?? ''));
          expect(`${card.title}${card.body}`).not.toMatch(CJK);
        });
      }
    }
  });
});

describe('中文的文案和原来一样', () => {
  it('数字和文字之间的空格还在', () => {
    const text = messagesFor('zh');
    expect(text.today.title('小豆芽', 3)).toBe('小豆芽的第 3 天');
    expect(text.recall.itemsTotal(100)).toBe('共 100 项');
    expect(text.recall.itemsCount(100)).toBe('100 项');
    expect(text.info.hiddenLink(2)).toBe('已隐藏 2 剂 ›');
    expect(text.auth.serverLine('a')).toBe('服务器：a · 修改');
  });
});

/** 目录里的所有文字，函数也用假参数跑一遍。 */
function leaves(node: unknown, path: string, out: [string, string][]): void {
  if (typeof node === 'string') out.push([path, node]);
  else if (typeof node === 'function') {
    const args = Array.from({ length: node.length }, () => 2);
    let text: unknown;
    try {
      text = node(...args);
    } catch {
      // 参数类型不是数字的（日期、数组），单独在别的测试里覆盖。
      return;
    }
    if (typeof text === 'string') out.push([path, text]);
  } else if (Array.isArray(node)) {
    for (const [i, v] of node.entries()) leaves(v, `${path}[${i}]`, out);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) leaves(value, `${path}.${key}`, out);
  }
}

describe('英文目录', () => {
  it('没有混进中文，语言名字除外', () => {
    const out: [string, string][] = [];
    leaves(messagesFor('en'), 'en', out);
    const offenders = out.filter(([path, text]) => CJK.test(text) && !path.endsWith('.languageZh'));
    expect(offenders).toEqual([]);
  });
});

// 爸爸记了喂奶、Toast 写“已同步给妈妈”，其实只写进了本机，妈妈那边一直看不到（F-199）。
// 保存时还不知道传没传上去，哪种语言都不能这么说；传没传上去由“今天”页的同步状态说。
describe('保存时不说已经同步给家人', () => {
  it('两种语言的文案里都没有“已同步给某人”', () => {
    for (const locale of ['zh', 'en'] as const) {
      const out: [string, string][] = [];
      leaves(messagesFor(locale), locale, out);
      const offenders = out.filter(([, text]) => /已同步给|synced to/i.test(text));
      expect(offenders).toEqual([]);
    }
  });
});

describe('日期和数字', () => {
  const at = new Date(2026, 9, 31, 8, 5).getTime();

  it('中文的格式不变', () => {
    expect(formatMonthDay(at)).toBe('10.31');
    expect(formatFullDate(at)).toBe('2026.10.31');
    expect(formatDateHeader(at)).toBe('10月31日 · 星期六');
    expect(formatDuration(2 * HOUR + 5 * 60_000)).toBe('2小时5分');
    expect(formatDuration(25 * 60_000)).toBe('25分钟');
    expect(formatDuration(2 * HOUR)).toBe('2小时');
  });

  it('英文写月份的名字，不用 10.31 这种写法', () => {
    withLocale('en', () => {
      expect(formatMonthDay(at)).toBe('Oct 31');
      expect(formatFullDate(at)).toBe('Oct 31, 2026');
      expect(formatDateHeader(at)).toBe('Oct 31 · Saturday');
      expect(formatDuration(2 * HOUR + 5 * 60_000)).toBe('2 hr 5 min');
      expect(formatDuration(25 * 60_000)).toBe('25 min');
      expect(formatDuration(HOUR)).toBe('1 hr');
    });
  });

  it('月龄和第几天处理单复数', () => {
    const birth = new Date(2026, 0, 15).getTime();
    const on = (y: number, m: number, d: number) => new Date(y, m, d).getTime();
    withLocale('en', () => {
      expect(ageText(birth, on(2026, 0, 15))).toBe('Born today');
      expect(ageText(birth, on(2026, 0, 16))).toBe('1 day');
      expect(ageText(birth, on(2026, 0, 18))).toBe('3 days');
      expect(ageText(birth, on(2026, 1, 15))).toBe('1 month');
      expect(ageText(birth, on(2026, 1, 16))).toBe('1 month 1 day');
      expect(ageText(birth, on(2026, 3, 18))).toBe('3 months 3 days');
      expect(ageText(birth, on(2028, 0, 15))).toBe('2 years');
      expect(ageText(birth, on(2028, 1, 15))).toBe('2 years 1 month');
      expect(ageText(birth, birth - HOUR)).toBe('Not born yet');
      expect(dayLabel(birth, birth)).toBe('Day 1');
      expect(dayLabel(birth, birth - 2 * 86_400_000)).toBe('2 days before birth');
      expect(dayLabel(birth, birth)).not.toMatch(CJK);
    });
    expect(dayLabel(birth, on(2026, 0, 13))).toBe('出生前 2 天');
  });

  it('汇总在英文下处理单复数，中文保持全角空格', () => {
    const s = {
      feeds: 1,
      ml: 90,
      breastFeeds: 0,
      breastMs: 0,
      diapers: 2,
      wetDiapers: 2,
      sleepMs: 1.5 * HOUR,
    };
    expect(summaryText(s, metricUnits)).toBe('喂奶 1 次 · 90ml　尿布 2　睡 1.5h');
    expect(withLocale('en', () => summaryText(s, metricUnits))).toBe(
      '1 feed · 90ml   2 diapers   Sleep 1.5h',
    );
  });

  it('单位名称跟随语言，换算和步长不变', () => {
    const { zh, en } = both(() => scaleFor('weight', 'lb'));
    expect(zh.name).toBe('磅');
    expect(en.name).toBe('pounds');
    expect({ ...en, name: '' }).toEqual({ ...zh, name: '' });
    expect(withLocale('en', () => scaleFor('volume', 'bogus').name)).toBe('milliliters');
  });

  it('角色名跟随语言', () => {
    expect(roleLabels.viewer).toBe('只看回忆和照片');
    expect(withLocale('en', () => roleLabels.viewer)).toBe('Memories and photos only');
  });
});

describe('记录是数据，不翻译', () => {
  const record = (name: string, vaccineId: string): EventData => ({
    type: 'vaccine',
    at: NOW,
    vaccineId,
    name,
    byName: '妈妈',
  });

  it('用户填的药名、辅食和备注原样显示', () => {
    withLocale('en', () => {
      expect(
        describeEvent({ type: 'med', at: NOW, name: '布洛芬', dose: '2ml', byName: '妈妈' }, NOW),
      ).toBe('Medicine · 布洛芬 2ml');
      expect(describeEvent({ type: 'solids', at: NOW, food: '米糊', byName: '妈妈' }, NOW)).toBe(
        'Solids · 米糊',
      );
    });
  });

  it('内置剂次写进记录的永远是中文原名，不管当前是什么语言', () => {
    for (const region of regionList) {
      const inZh = region.vaccineSchedule.map((dose) => withLocale('zh', () => dose.recordName));
      const inEn = region.vaccineSchedule.map((dose) => withLocale('en', () => dose.recordName));
      expect(inEn).toEqual(inZh);
      expect(inEn).toEqual(region.vaccineSchedule.map((dose) => withLocale('zh', () => dose.name)));
    }
  });

  it('内置剂次在英文下按 id 显示，中文下显示记录里的字', () => {
    const stored = record('乙肝疫苗 HepB 第 1 剂', 'us:hepb-1');
    expect(describeEvent(stored, NOW)).toBe('接种 乙肝疫苗 HepB 第 1 剂');
    expect(withLocale('en', () => describeEvent(stored, NOW))).toBe(
      'Vaccine: Hepatitis B (HepB), dose\u00a01',
    );
    // 没有地区前缀的旧记录来自新加坡的表。
    expect(withLocale('en', () => vaccineRecordName('bcg', '卡介苗 BCG'))).toBe('BCG');
  });

  it('自己填的疫苗和不认识的 id 原样显示', () => {
    const custom = newCustomVaccineId('abc');
    expect(withLocale('en', () => vaccineRecordName(custom, '自费流感'))).toBe('自费流感');
    expect(withLocale('en', () => vaccineRecordName('xx:gone', '旧的疫苗'))).toBe('旧的疫苗');
  });

  it('自费疫苗写进记录的也是中文原名，英文下按 id 显示', () => {
    const pcv = regionFor('CN').optionalVaccines?.vaccines.find((v) => v.localId === 'pcv13');
    expect(pcv).toBeDefined();
    if (!pcv) return;
    const zhName = withLocale('zh', () => pcv.name);
    expect(withLocale('en', () => pcv.recordName)).toBe(zhName);
    const stored = record(zhName, pcv.id);
    expect(describeEvent(stored, NOW)).toBe(`接种 ${zhName}`);
    expect(withLocale('en', () => describeEvent(stored, NOW))).toBe(
      `Vaccine: ${withLocale('en', () => pcv.name)}`,
    );
    // 换到别的地区之后，其他接种记录里也是当前语言。
    expect(
      withLocale('en', () => otherVaccineRecords(regionFor('SG'), [{ id: '1', data: stored }]))[0]
        ?.name,
    ).toBe(withLocale('en', () => pcv.name));
  });

  it('其他接种记录也按当前语言显示内置剂次', () => {
    const entries = [{ id: '1', data: record('卡介苗 BCG', 'sg:bcg') }];
    const us = regionFor('US');
    expect(withLocale('en', () => otherVaccineRecords(us, entries))[0]?.name).toBe('BCG');
  });

  it('里程碑认得两种语言记下的标题', () => {
    const first = milestoneTemplates[0];
    expect(first?.matches('第一次抬头')).toBe(true);
    expect(first?.matches('First time lifting head')).toBe(true);
    expect(first?.matches('别的内容')).toBe(false);
    expect(first?.id).toBe('第一次抬头');
    expect(withLocale('en', () => first?.id)).toBe('第一次抬头');
    expect(withLocale('en', () => first?.title)).toBe('First time lifting head');
  });
});

describe('地区内容', () => {
  it.each(regionList.map((region) => [region.id, region] as const))(
    '%s：英文完整，也写明以诊所为准',
    (_id, region) => {
      const text = both(() => ({
        name: region.name,
        disclaimer: region.disclaimer,
        note: region.emptyScheduleNote,
        docs: region.documentSuggestions,
        source: region.source?.label,
        version: region.source?.version,
        doses: region.vaccineSchedule.map((d) => ({ name: d.name, age: d.ageLabel, note: d.note })),
        nutrition: region.nutrition.note,
        optionalTitle: region.optionalVaccines?.title,
        optionalNote: region.optionalVaccines?.note,
        optional: (region.optionalVaccines?.vaccines ?? []).map((v) => ({
          name: v.name,
          start: v.startLabel,
          usually: optionalStartText(v),
          note: v.note,
          mayReplace: v.mayReplace,
        })),
      }));
      expect(JSON.stringify(text.en)).not.toMatch(CJK);
      expect(text.zh.disclaimer).toContain('以诊所安排和健康手册为准');
      expect(text.en.disclaimer).toContain('take precedence');
      expect(text.en.docs).toHaveLength(text.zh.docs.length);
      expect(text.en.doses).toHaveLength(text.zh.doses.length);
      text.en.doses.forEach((dose, i) => {
        const zh = text.zh.doses[i];
        // 月龄和注释里的数字一个都不能变。
        expect(numbers(dose.age)).toEqual(numbers(zh?.age ?? ''));
        expect(numbers(dose.note ?? '')).toEqual(numbers(zh?.note ?? ''));
        expect(Boolean(dose.note)).toBe(Boolean(zh?.note));
      });
      expect(text.en.optional).toHaveLength(text.zh.optional.length);
      expect(Boolean(text.en.optionalNote)).toBe(Boolean(text.zh.optionalNote));
      if (text.zh.optionalNote) {
        expect(text.zh.optionalNote).toContain('以接种单位安排和说明书为准');
        expect(text.en.optionalNote).toContain('take precedence');
      }
      text.en.optional.forEach((v, i) => {
        const zh = text.zh.optional[i];
        // 参考月龄、剂数、间隔、替代条件里的年龄都不能因为翻译变。
        expect(numbers(v.start)).toEqual(numbers(zh?.start ?? ''));
        expect(numbers(v.usually)).toEqual(numbers(zh?.usually ?? ''));
        expect(numbers(v.note ?? '')).toEqual(numbers(zh?.note ?? ''));
        expect(numbers(v.mayReplace ?? '')).toEqual(numbers(zh?.mayReplace ?? ''));
        expect(Boolean(v.note)).toBe(Boolean(zh?.note));
        expect(Boolean(v.mayReplace)).toBe(Boolean(zh?.mayReplace));
        if (zh?.mayReplace) expect(v.mayReplace).toContain('vaccination site decides');
        expect(`${v.name} ${v.note ?? ''} ${v.mayReplace ?? ''}`).not.toMatch(
          /\b(he|she|his|her|girls?|boys?|women|men)\b/i,
        );
      });
    },
  );

  it('美国的疫苗名用 AAP 表上的术语', () => {
    const names = withLocale('en', () =>
      regionFor('US').vaccineSchedule.map((dose: VaccineDose) => dose.name.replace('\u00a0', ' ')),
    );
    for (const term of [
      'Hepatitis B (HepB), dose 1',
      'Rotavirus (RV), dose 1',
      'Diphtheria, tetanus, and acellular pertussis (DTaP), dose 1',
      'Haemophilus influenzae type b (Hib), dose 1',
      'Pneumococcal conjugate (PCV), dose 1',
      'Inactivated poliovirus (IPV), dose 1',
      'Measles, mumps, and rubella (MMR), dose 1',
      'Varicella (VAR), dose 1',
      'Hepatitis A (HepA), dose 1',
      'Human papillomavirus (HPV), dose 1',
    ]) {
      expect(names).toContain(term);
    }
  });

  it('疫苗本的状态文字跟随语言，判断不变', () => {
    const birthAt = new Date(2026, 8, 20).getTime();
    const statuses = (locale: Locale) =>
      withLocale(locale, () =>
        vaccineStatuses(regionFor('US'), birthAt, [], NOW).map((dose) => doseStatus(dose)),
      );
    const zh = statuses('zh');
    const en = statuses('en');
    expect(en.map((s) => s.tone)).toEqual(zh.map((s) => s.tone));
    expect(JSON.stringify(en)).not.toMatch(CJK);
  });

  it('疫苗本上自费疫苗记过几剂、最近哪天，两种语言一致', () => {
    const shot = (id: string, at: number) => ({
      id,
      data: {
        type: 'vaccine',
        at,
        vaccineId: 'cn:opt-pcv13',
        name: '13 价肺炎球菌结合疫苗 PCV13',
      } as EventData,
    });
    const texts = both(() => {
      const book = optionalVaccineBook(regionFor('CN').optionalVaccines, [
        shot('a', new Date(2026, 1, 15).getTime()),
        shot('b', new Date(2026, 3, 15).getTime()),
      ]);
      return book.map((entry) => optionalRecordedText(entry));
    });
    expect(texts.en).toHaveLength(texts.zh.length);
    expect(texts.en.map((text) => text === null)).toEqual(texts.zh.map((text) => text === null));
    expect(texts.zh.filter(Boolean)).toEqual(['已接种 2 剂 · 最近 2026.04.15']);
    expect(texts.en.filter(Boolean)).toEqual(['2 doses given · last Apr 15, 2026']);
    expect(JSON.stringify(texts.en)).not.toMatch(CJK);
  });

  it('换语言后再次读取能拿到新的语言，中间不用重新加载', () => {
    const us = regionFor('US');
    expect(us.name).toBe('美国');
    setLocale('en');
    expect(us.name).toBe('United States');
    expect(us.vaccineSchedule[1]?.ageLabel).toBe('Birth');
  });

  it('summarize24h 不受语言影响', () => {
    const events: EventData[] = [{ type: 'feed', at: NOW - HOUR, ml: 90, byName: '妈妈' }];
    const { zh, en } = both(() => summarize24h(events, NOW));
    expect(en).toEqual(zh);
  });
});

describe('指定语言描述记录（服务端给不同语言的家人用）', () => {
  const feed: EventData = { type: 'feed', at: NOW, ml: 90, byName: '妈妈' };
  it('和在那种语言下描述的结果一样', () => {
    for (const locale of ['zh', 'en'] as const) {
      expect(describeEventIn(locale, feed, NOW)).toBe(
        withLocale(locale, () => describeEvent(feed, NOW)),
      );
    }
    expect(describeEventIn('en', feed, NOW)).not.toBe(describeEventIn('zh', feed, NOW));
  });
  it('不改变当前语言', () => {
    describeEventIn('en', feed, NOW);
    expect(describeEvent(feed, NOW)).toBe(describeEventIn('zh', feed, NOW));
  });
});
