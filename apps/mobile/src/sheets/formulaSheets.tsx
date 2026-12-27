import {
  changeFormUnit,
  emptyFormulaForm,
  type FeedFormulaChange,
  type FeedMilk,
  type FeedRecords,
  type FormulaData,
  type FormulaForm,
  type FormulaPreset,
  feedsWithStaleFormula,
  formatNutrientAmount,
  formatVolume,
  formulaEditForm,
  formulaFormCheck,
  formulaFromForm,
  formulaImplausibleText,
  formulaSnapshot,
  lastFeedDefaults,
  type MilkType,
  mixExample,
  type NutrientKey,
  nutrientMeta,
  presetsForRegion,
  presetToForm,
  restoreFeedFormulas,
  scaleFor,
  t,
  updateFeedFormulas,
} from '@xiaodouya/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useApp, useRecords, useRecordsOf, useRegion, useUnits } from '../lib/app';
import { colors, fonts, themedStyles } from '../theme';
import { useDeleteConfirm } from '../ui/DeleteConfirm';
import { useFeedback, useSheet, useUnsavedGuard } from '../ui/overlays';
import { Button, Chip, Field, Muted, SectionTitle } from '../ui/primitives';
import { TextInput } from '../ui/Text';

const milkLabel = (type: MilkType): string => t().nutritionUi[type];

function milkSummary(milk: FeedMilk): string {
  if (!milk.milkType) return t().nutritionUi.milkTypeOptional;
  if (milk.milkType !== 'formula') return milkLabel(milk.milkType);
  return milk.formula
    ? t().nutritionUi.formulaNamed(milk.formula.name)
    : t().nutritionUi.formulaUnchosen;
}

/**
 * 喂奶弹层里的奶类型。默认收起，沿用上一次，记喂奶不多一步；只有要换的时候才展开。
 */
export function MilkChooser({
  value,
  onChange,
  onAddFormula,
}: {
  value: FeedMilk;
  onChange: (milk: FeedMilk) => void;
  onAddFormula: () => void;
}) {
  const { formulas } = useRecords();
  const [open, setOpen] = useState(false);
  const pickType = (type: MilkType) => {
    if (value.milkType === type) onChange({ milkType: undefined });
    else if (type !== 'formula') onChange({ milkType: type });
    else {
      const only = formulas.length === 1 ? formulas[0] : undefined;
      onChange(
        only
          ? { milkType: 'formula', formulaId: only.id, formula: formulaSnapshot(only.data) }
          : { milkType: 'formula' },
      );
    }
  };
  return (
    <View style={s.chooser}>
      <Pressable
        testID="feed-milk-toggle"
        accessibilityRole="button"
        accessibilityLabel={t().nutritionUi.milkToggleA11y(
          milkSummary(value),
          open ? t().nutritionUi.collapse : t().nutritionUi.change,
        )}
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 8, bottom: 8 }}
        onPress={() => setOpen((v) => !v)}
        style={s.milkRow}
      >
        <Text style={s.milkText} numberOfLines={1} testID="feed-milk-summary">
          {milkSummary(value)}
        </Text>
        <Muted>{open ? t().nutritionUi.collapseLink : t().nutritionUi.changeLink}</Muted>
      </Pressable>
      {open ? (
        <View style={s.milkPanel}>
          <View style={s.chips}>
            {(['formula', 'breast', 'mixed'] as const).map((type) => (
              <Chip
                key={type}
                testID={`milk-${type}`}
                label={milkLabel(type)}
                selected={value.milkType === type}
                onPress={() => pickType(type)}
              />
            ))}
          </View>
          {value.milkType === 'formula' ? (
            <View style={s.chips}>
              {formulas.map((formula) => (
                <Chip
                  key={formula.id}
                  testID={`formula-choice-${formula.data.name}`}
                  label={formula.data.name}
                  selected={value.formulaId === formula.id}
                  onPress={() =>
                    onChange({
                      milkType: 'formula',
                      formulaId: formula.id,
                      formula: formulaSnapshot(formula.data),
                    })
                  }
                />
              ))}
              <Chip
                testID="formula-add"
                label={t().nutritionUi.addFormulaChip}
                selected={false}
                onPress={onAddFormula}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** 添加奶粉：先选预置或手动，都进同一张表单，保存前能对照罐身看一遍。 */
export function AddFormulaFlow({
  onDone,
  onCancel,
  heading,
}: {
  onDone: (id: string) => void;
  onCancel?: () => void;
  /** 在别的弹层里打开时，那个弹层的标题说明不了现在在做什么。 */
  heading?: string;
}) {
  const region = useRegion();
  const { volume } = useUnits();
  const [picked, setPicked] = useState<{ preset: FormulaPreset | null } | null>(null);
  if (picked) {
    return (
      <>
        {heading ? <SectionTitle>{heading}</SectionTitle> : null}
        <FormulaEditor
          preset={picked.preset}
          initialForm={
            picked.preset ? presetToForm(picked.preset, volume) : emptyFormulaForm('', volume)
          }
          onDone={onDone}
        />
      </>
    );
  }
  return (
    <>
      {heading ? <SectionTitle>{heading}</SectionTitle> : null}
      <Button
        testID="formula-manual"
        tone="outline"
        label={t().nutritionUi.manual}
        onPress={() => setPicked({ preset: null })}
      />
      <Muted>{t().nutritionUi.presetHint}</Muted>
      <View>
        {presetsForRegion(region.id).map((preset) => (
          <Pressable
            key={preset.id}
            testID={`formula-preset-${preset.id}`}
            accessibilityRole="button"
            accessibilityLabel={preset.name}
            onPress={() => setPicked({ preset })}
            style={s.presetRow}
          >
            <Text style={s.presetName}>{preset.name}</Text>
            <Muted>{preset.label ? t().nutritionUi.hasLabel : t().nutritionUi.nameOnly}</Muted>
          </Pressable>
        ))}
      </View>
      {onCancel ? (
        <Button testID="formula-back" tone="ghost" label={t().common.back} onPress={onCancel} />
      ) : null}
    </>
  );
}

const SIMPLE_FIELDS: readonly NutrientKey[] = ['proteinG', 'fatG', 'carbsG', 'calciumMg', 'ironMg'];

export function FormulaEditor({
  id,
  existing,
  preset,
  initialForm,
  onDone,
}: {
  id?: string;
  existing?: FormulaData;
  preset?: FormulaPreset | null;
  initialForm?: FormulaForm;
  onDone: (id: string) => void;
}) {
  const app = useApp();
  const sheet = useSheet();
  const { toast } = useFeedback();
  const confirmDelete = useDeleteConfirm();
  const { volume } = useUnits();
  const [form, setForm] = useState<FormulaForm>(
    () =>
      initialForm ?? (existing ? formulaEditForm(existing, volume) : emptyFormulaForm('', volume)),
  );
  // 报错只对点保存时的那份内容有效：改了任何一格就收起来，不然改对了还写着刚才的错。
  const [failed, setFailed] = useState<{ form: FormulaForm; text: string } | null>(null);
  const error = failed?.form === form ? failed.text : null;
  // 对着罐身填的七个数字，误触遮罩不能就没了。从预置带出来、还没动过的不算。
  const untouched = useRef(form).current;
  useUnsavedGuard(JSON.stringify(form) !== JSON.stringify(untouched));
  const setField = (key: NutrientKey, text: string) =>
    setForm((f) => ({ ...f, fields: { ...f.fields, [key]: text } }));

  const save = async () => {
    const result = formulaFromForm(
      form,
      existing ?? (preset ? ({ presetId: preset.id } as FormulaData) : undefined),
    );
    if (!result.ok) {
      setFailed({ form, text: result.error });
      return;
    }
    const saved = result.data;
    const savedId = await app.write('event', saved, id);
    // 算出来的数值变了，才问以前的喂奶要不要跟着改；只改名字不问。
    const before = existing ? JSON.stringify(formulaSnapshot(existing).per100ml) : null;
    const changed = before !== null && before !== JSON.stringify(formulaSnapshot(saved).per100ml);
    const stale = changed
      ? feedsWithStaleFormula(app.store.getSnapshot().all.events, savedId, saved)
      : [];
    if (stale.length === 0) {
      onDone(savedId);
      return;
    }
    sheet.replace(t().nutritionUi.updatePastTitle, () => (
      <UpdatePastFeeds
        formulaId={savedId}
        formula={saved}
        count={stale.length}
        onDone={() => onDone(savedId)}
      />
    ));
  };

  const remove = async () => {
    if (!id || !existing) return;
    await app.remove(id);
    onDone(id);
    toast(t().nutritionUi.formulaDeleted, {
      undo: () => void app.write('event', existing, id),
    });
  };

  return (
    <>
      {preset?.label ? (
        <Muted style={s.hint}>
          {t().nutritionUi.presetSource(preset.label.source.label, preset.label.source.version)}
        </Muted>
      ) : preset ? (
        <Muted style={s.hint} testID="formula-name-only">
          {t().nutritionUi.presetNoData}
        </Muted>
      ) : null}
      <Field
        testID="formula-name"
        label={t().nutritionUi.name}
        value={form.name}
        onChangeText={(name) => setForm((f) => ({ ...f, name }))}
        placeholder={t().nutritionUi.namePlaceholder}
        maxLength={60}
      />
      <View style={s.chips}>
        <Chip
          testID="formula-basis-100ml"
          label={t().nutritionUi.per100ml}
          selected={form.basis === 'per100ml'}
          onPress={() => setForm((f) => ({ ...f, basis: 'per100ml' }))}
        />
        <Chip
          testID="formula-basis-100g"
          label={t().nutritionUi.per100g}
          selected={form.basis === 'per100g'}
          onPress={() => setForm((f) => ({ ...f, basis: 'per100g' }))}
        />
      </View>
      {form.basis === 'per100g' ? (
        <MixFields
          form={form}
          existing={existing}
          onChange={(mix) => setForm((f) => ({ ...f, mix }))}
        />
      ) : null}
      <NutrientField
        name="energyKcal"
        unitLabel={form.energyUnit === 'kj' ? 'kJ' : 'kcal'}
        value={form.fields.energyKcal}
        onChange={setField}
        units={[
          { id: 'kcal', label: 'kcal', on: form.energyUnit === 'kcal' },
          { id: 'kj', label: 'kJ', on: form.energyUnit === 'kj' },
        ]}
        onUnit={(unit) => setForm((f) => changeFormUnit(f, 'energy', unit as 'kcal' | 'kj'))}
      />
      <View style={s.grid}>
        {SIMPLE_FIELDS.map((key) => (
          <View key={key} style={s.gridItem}>
            <NutrientField
              name={key}
              unitLabel={nutrientMeta[key].unit}
              value={form.fields[key]}
              onChange={setField}
            />
          </View>
        ))}
      </View>
      <NutrientField
        name="vitaminDUg"
        unitLabel={form.vitaminDUnit === 'iu' ? 'IU' : 'µg'}
        value={form.fields.vitaminDUg}
        onChange={setField}
        units={[
          { id: 'ug', label: 'µg', on: form.vitaminDUnit === 'ug' },
          { id: 'iu', label: 'IU', on: form.vitaminDUnit === 'iu' },
        ]}
        onUnit={(unit) => setForm((f) => changeFormUnit(f, 'vitaminD', unit as 'ug' | 'iu'))}
      />
      <Muted style={s.hint}>
        {t().nutritionUi.blankNote(id ? t().nutritionUi.editOnlyFuture : '')}
      </Muted>
      {error ? (
        <Text style={s.error} testID="formula-error">
          {error}
        </Text>
      ) : null}
      <Button testID="formula-save" label={t().common.save} onPress={() => void save()} />
      {id && existing ? (
        <Button
          testID="formula-delete"
          tone="ghost"
          label={t().nutritionUi.deleteFormula}
          onPress={() => confirmDelete({ kind: 'formula', name: existing.name }, remove)}
        />
      ) : null}
    </>
  );
}

/**
 * 罐身的冲调表：多少水兑几勺、每勺几克。下面马上写出这样冲出来是多少，
 * 填错了（比如把水量填成每勺的克数）当场就看得出来，不用等到营养页出现三倍的蛋白质。
 */
function MixFields({
  form,
  existing,
  onChange,
}: {
  form: FormulaForm;
  existing?: FormulaData;
  onChange: (mix: FormulaForm['mix']) => void;
}) {
  const events = useRecordsOf('events');
  const formulas = useRecordsOf('formulas');
  const { volume } = useUnits();
  const text = t().nutritionUi;
  const unit = scaleFor('volume', form.waterUnit);
  const set = (key: keyof FormulaForm['mix'], value: string) =>
    onChange({ ...form.mix, [key]: value });

  const check = formulaFormCheck(form, existing);
  const lines: string[] = [];
  let bad = false;
  if (!check.ok) {
    bad = true;
    lines.push(check.error);
  } else if (check.implausible) {
    bad = true;
    lines.push(formulaImplausibleText(check.implausible, form.basis));
  } else if (check.mix === 'legacy') {
    lines.push(text.mixLegacy(Number((check.label.powderGPer100ml ?? 0).toFixed(1))));
  } else if (check.mix !== 'complete') {
    lines.push(text.mixIncomplete);
  } else {
    // 拿平时喂的奶量举例：和每天冲的是不是一回事，一眼就能对上。
    const usual =
      lastFeedDefaults(
        events.map((e) => e.data),
        formulas,
        Date.now(),
      ).ml ?? 90;
    const example = mixExample(check.label, usual);
    if (example) {
      lines.push(text.mixExample(formatVolume(usual, volume), example.scoops, example.powderG));
    }
    const { energyKcal, proteinG } = check.per100ml;
    const parts = [
      energyKcal === undefined ? null : formatNutrientAmount('energyKcal', energyKcal),
      proteinG === undefined
        ? null
        : text.mixNamed(nutrientMeta.proteinG.label, formatNutrientAmount('proteinG', proteinG)),
    ].filter((part): part is string => part !== null);
    if (parts.length > 0) lines.push(text.mixPer100(parts.join(text.listSep)));
  }

  return (
    <View style={s.mix}>
      <View style={s.mixHead}>
        <Text style={s.mixTitle}>{text.mixTitle}</Text>
        <Muted style={s.hint}>{text.mixSub}</Muted>
      </View>
      <View style={s.mixRow}>
        <MixInput
          testID="formula-mix-water"
          label={text.mixWaterA11y(unit.name)}
          value={form.mix.water}
          onChangeText={(value) => set('water', value)}
        />
        <Text style={s.mixText}>{text.mixWater(unit.label)}</Text>
        <MixInput
          testID="formula-mix-scoops"
          label={text.mixScoopsA11y}
          value={form.mix.scoops}
          onChangeText={(value) => set('scoops', value)}
        />
        <Text style={s.mixText}>{text.mixScoops}</Text>
      </View>
      <View style={s.mixRow}>
        <Text style={s.mixText}>{text.mixPerScoop}</Text>
        <MixInput
          testID="formula-mix-scoop-g"
          label={text.mixScoopGA11y}
          value={form.mix.scoopG}
          onChangeText={(value) => set('scoopG', value)}
        />
        <Text style={s.mixText}>g</Text>
      </View>
      <View style={s.mixCheck} testID="formula-mix-check" accessibilityLiveRegion="polite">
        {lines.map((line) => (
          <Text key={line} style={[s.mixCheckText, bad ? { color: colors.dangerText } : null]}>
            {line}
          </Text>
        ))}
      </View>
      <Muted style={s.hint}>{text.mixWaterNote}</Muted>
    </View>
  );
}

function MixInput({
  testID,
  label,
  value,
  onChangeText,
}: {
  testID: string;
  label: string;
  value: string;
  onChangeText: (text: string) => void;
}) {
  return (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      value={value}
      onChangeText={onChangeText}
      keyboardType="decimal-pad"
      selectionColor={colors.accent}
      maxLength={7}
      style={s.mixInput}
    />
  );
}

/**
 * 奶粉的数值改了以后问一句。喂奶存的是当时的数值，不问的话，填错过一次的比例会让以前的每一天一直错下去，
 * 只能一条条点开重选奶粉。点遮罩或右上角关掉就是“只改以后的”：奶粉已经存好了。
 */
function UpdatePastFeeds({
  formulaId,
  formula,
  count,
  onDone,
}: {
  formulaId: string;
  formula: FormulaData;
  count: number;
  onDone: () => void;
}) {
  const app = useApp();
  const sheet = useSheet();
  const { toast } = useFeedback();
  const [busy, setBusy] = useState(false);
  // 奶粉已经存好了，右上角再写“取消”会被当成这次修改不算。
  useEffect(() => {
    sheet.setCloseLabel(t().ui.close);
    return () => sheet.setCloseLabel(null);
  }, [sheet]);
  const update = async () => {
    setBusy(true);
    // 每写一条之前重新读那一条、只换快照（`updateFeedFormulas`）：这期间同步来的修改和删除不能被盖掉。
    const records: FeedRecords = {
      events: () => app.store.getSnapshot().all.events,
      write: (id, data) => app.store.write('event', id, data),
    };
    let changes: FeedFormulaChange[] = [];
    try {
      changes = await updateFeedFormulas(records, formulaId, formula);
    } finally {
      void app.syncNow();
    }
    onDone();
    toast(t().nutritionUi.pastUpdated(changes.length), {
      undo: () => {
        void restoreFeedFormulas(records, formulaId, changes).finally(() => void app.syncNow());
      },
    });
  };
  return (
    <>
      <Muted testID="formula-update-past-body" style={{ fontSize: 13, lineHeight: 21 }}>
        {t().nutritionUi.updatePastBody(count)}
      </Muted>
      <Button
        testID="formula-update-past"
        label={t().nutritionUi.updatePastConfirm}
        busy={busy}
        onPress={() => void update()}
      />
      <Button
        testID="formula-keep-past"
        tone="outline"
        label={t().nutritionUi.updatePastSkip}
        disabled={busy}
        onPress={onDone}
      />
    </>
  );
}

function NutrientField({
  name,
  unitLabel,
  value,
  onChange,
  units,
  onUnit,
}: {
  name: NutrientKey;
  unitLabel: string;
  value: string;
  onChange: (key: NutrientKey, text: string) => void;
  units?: { id: string; label: string; on: boolean }[];
  onUnit?: (id: string) => void;
}) {
  return (
    <View style={s.nutrientField}>
      <View style={{ flex: 1 }}>
        <Field
          testID={`formula-field-${name}`}
          label={t().nutritionUi.nutrientField(nutrientMeta[name].label, unitLabel)}
          value={value}
          onChangeText={(text) => onChange(name, text)}
          keyboardType="decimal-pad"
          mono
        />
      </View>
      {units ? (
        <View style={s.unitChips}>
          {units.map((unit) => (
            <Chip
              key={unit.id}
              testID={`formula-unit-${unit.id}`}
              label={unit.label}
              selected={unit.on}
              onPress={() => onUnit?.(unit.id)}
              mono
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const s = themedStyles(() => ({
  chooser: { gap: 10 },
  milkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: colors.paper,
  },
  milkText: { flex: 1, fontSize: 13, color: colors.inkSoft },
  milkPanel: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  presetRow: {
    gap: 2,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: colors.rule,
  },
  presetName: { fontSize: 14, color: colors.ink },
  hint: { fontSize: 12, lineHeight: 18 },
  error: { fontSize: 13, color: colors.dangerText },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  gridItem: { flexBasis: '47%', flexGrow: 1 },
  mix: {
    gap: 10,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  mixHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 8 },
  mixTitle: { fontFamily: fonts.serifBold, fontSize: 15, color: colors.ink },
  mixRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  mixText: { fontSize: 14, color: colors.ink },
  mixInput: {
    minWidth: 68,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    fontFamily: fonts.monoMedium,
    fontSize: 16,
    // 不能居中：Android 上文字居中的单行输入框会吃掉从它上面开始的滑动，弹层就滚不动了（见 PITFALLS）。
    color: colors.ink,
  },
  mixCheck: {
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: colors.sand,
  },
  mixCheckText: { fontSize: 13, lineHeight: 20, color: colors.inkSoft },
  nutrientField: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  unitChips: { flexDirection: 'row', gap: 6, paddingBottom: 8 },
}));
