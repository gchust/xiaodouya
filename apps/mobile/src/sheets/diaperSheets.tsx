import {
  createSettleGuard,
  createTapGuard,
  type DiaperDetails,
  type DiaperEvent,
  type DiaperKind,
  describeEvent,
  diaperDetailsFor,
  diaperDetailsOf,
  diaperDetailText,
  formatClock,
  guardTap,
  hasPoo,
  hasWee,
  MAX_DIAPER_PHOTOS,
  type MediaRef,
  pooColors,
  pooCurdAmounts,
  pooCurdSizes,
  pooGreenFraction,
  pooGreenShares,
  pooTextures,
  TAP_HOLD_MS,
  t,
  togglePooColor,
  togglePooCurdSize,
  togglePooCurds,
  togglePooGreen,
  togglePooGreenShare,
  togglePooTexture,
  toggleWeeAmount,
  weeAmounts,
} from '@xiaodouya/shared';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useApp, useUnits } from '../lib/app';
import { createAutosave } from '../lib/autosave';
import { resolveTimeChoice } from '../lib/dates';
import { type PickedFile, pickFromLibrary, queueAllForUpload, takePhoto } from '../lib/media';
import { MediaImage } from '../lib/mediaViews';
import { colors, fonts, themedStyles } from '../theme';
import { useFeedback, useSheet, useUnsavedGuard } from '../ui/overlays';
import { Button, Dot, Mono, Muted, PressScale, SoftInput, Stripes } from '../ui/primitives';
import { Text } from '../ui/Text';
import { type RecordTime, RecordTimeField, useRecordTime } from '../ui/TimeField';
import { eventToastText, useSaveEvent } from './saveEvent';

const kindLabel = (kind: DiaperKind) =>
  kind === 'wee'
    ? t().records.diaperWet
    : kind === 'poo'
      ? t().records.diaperDirty
      : t().records.diaperBoth;

const KINDS: readonly DiaperKind[] = ['wee', 'poo', 'both'];

function KindDots({ kind, small }: { kind: DiaperKind; small: boolean }) {
  if (kind === 'both') {
    return (
      <View style={{ flexDirection: 'row', gap: 3 }}>
        <Dot color={colors.wee} size={10} />
        <Dot color={colors.poo} size={10} />
      </View>
    );
  }
  return <Dot color={kind === 'wee' ? colors.wee : colors.poo} size={small ? 10 : 14} />;
}

/** 一个选项。再点一次已经选中的就是取消，规则在 shared 的 `domain/diaper.ts`。 */
function Option({
  testID,
  label,
  selected,
  swatch,
  onCard,
  onPress,
}: {
  testID: string;
  label: string;
  selected: boolean;
  /** 颜色的色样。 */
  swatch?: string;
  /** 放在浅色小面板里的选项，底色用卡片色才看得出是按钮。 */
  onCard?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      // 画出来 40 高，上下各扩 2 到 44；相邻两行间隔 8，不会叠到一起。
      hitSlop={{ top: 2, bottom: 2 }}
      onPress={onPress}
      style={[
        s.option,
        { backgroundColor: selected ? colors.ink : onCard ? colors.card : colors.paper },
      ]}
    >
      {swatch ? <Dot color={swatch} size={12} /> : null}
      <Text style={[s.optionLabel, { color: selected ? colors.paper : colors.ink }]}>{label}</Text>
    </Pressable>
  );
}

/** 墨绿占多少：字下面一条小横条，画出墨绿和底色各占多少。 */
function ShareOption({
  testID,
  label,
  fraction,
  base,
  selected,
  onPress,
}: {
  testID: string;
  label: string;
  fraction: number;
  base: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={t().domain.diaper.greenShareOnly(label)}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[s.share, { backgroundColor: selected ? colors.ink : colors.card }]}
    >
      <Mono weight="medium" style={{ fontSize: 13, color: selected ? colors.paper : colors.ink }}>
        {label}
      </Mono>
      <View style={s.shareBar}>
        <View style={{ flex: fraction, backgroundColor: colors.pooGreen }} />
        {fraction < 1 ? <View style={{ flex: 1 - fraction, backgroundColor: base }} /> : null}
      </View>
    </Pressable>
  );
}

function Group({ dot, title, children }: { dot: string; title: string; children: ReactNode }) {
  return (
    <View style={s.group}>
      <View style={s.groupHead}>
        <Dot color={dot} size={10} />
        <Text style={s.groupTitle}>{title}</Text>
        <Muted style={{ fontSize: 12 }}>{t().records.diaperOptional}</Muted>
      </View>
      {children}
    </View>
  );
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Muted style={{ fontSize: 12 }}>{label}</Muted>
      {children}
    </View>
  );
}

function PhotoTile({
  index,
  children,
  onRemove,
}: {
  index: number;
  children: ReactNode;
  onRemove: () => void;
}) {
  return (
    <View style={s.photo} testID={`diaper-photo-${index}`}>
      <Stripes style={s.fill} />
      {children}
      <Pressable
        testID={`diaper-photo-remove-${index}`}
        accessibilityRole="button"
        accessibilityLabel={t().records.diaperRemovePhoto}
        // 缩略图裁剪了溢出，热区只能往图内扩：上右到图边，下左补足 44。
        hitSlop={{ top: 3, right: 3, bottom: 23, left: 23 }}
        onPress={onRemove}
        style={s.photoRemove}
      >
        <Text style={{ fontSize: 11, color: colors.white, lineHeight: 14 }}>×</Text>
      </Pressable>
    </View>
  );
}

/**
 * 记录详情里的便便照片：一排缩略图，点了全屏看。今天页的时间线上不直接露出照片，
 * 只写“1 张照片”，点开这条记录才看到。
 */
export function DiaperPhotoStrip({ id, photos }: { id: string; photos: readonly MediaRef[] }) {
  const router = useRouter();
  const sheet = useSheet();
  if (photos.length === 0) return null;
  return (
    <View style={s.photos}>
      {photos.map((photo, index) => (
        <Pressable
          key={photo.id}
          testID={`diaper-photo-open-${index}`}
          accessibilityRole="button"
          accessibilityLabel={t().records.diaperPhotoA11y(index + 1)}
          onPress={() => {
            // 先关弹层：查看器是一个页面，弹层盖在所有页面上面。
            sheet.close();
            router.push({ pathname: '/viewer', params: { event: id, index } });
          }}
          style={s.photo}
        >
          <MediaImage media={photo} variant="thumb" style={s.fill} />
        </Pressable>
      ))}
    </View>
  );
}

interface SheetMode {
  initial?: DiaperEvent;
  id?: string;
  backfill?: boolean;
}

/**
 * 换尿布。新记录点一下「尿尿 / 便便 / 都有」就已经写好（半夜单手一下记好），弹层不关，
 * 下面多出选填的细节，点一个存一个；什么都不选，点「完成」或者直接关掉都可以。
 * 修改（`id`）时和别的记录一样，改完点「保存」。
 */
export function DiaperSheet({ initial, id, backfill }: SheetMode = {}) {
  const app = useApp();
  const sheet = useSheet();
  const units = useUnits();
  const { toast } = useFeedback();
  const save = useSaveEvent();
  const time = useRecordTime({ at: initial?.at, backfill });
  const [kind, setKind] = useState<DiaperKind | undefined>(initial?.kind);
  const [details, setDetails] = useState<DiaperDetails>(() =>
    initial ? diaperDetailsOf(initial) : {},
  );
  const [note, setNote] = useState(initial?.note ?? '');
  /** 修改时刚选的照片：点保存才进上传队列，放弃修改就不会传一个没人要的文件。 */
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 新记录刚写下的那一条。有了它之后，下面每一下都是改这一条。 */
  const [logged, setLogged] = useState<{ id: string; at: number } | null>(null);
  const loggedId = useRef<string | null>(null);
  /** 记好之后的一会儿里弹层里的点击都不算，见 `settled`。 */
  const settle = useRef(createSettleGuard(TAP_HOLD_MS)).current;
  const guard = useRef(createTapGuard({ holdMs: TAP_HOLD_MS })).current;
  /** 最近一次自动保存没写上。 */
  const [saveFailed, setSaveFailed] = useState(false);
  const current = useRef({ kind, details, note });
  current.current = { kind, details, note };
  const savedNote = useRef(initial?.note ?? '');
  const invalid = Boolean(time.check.error);
  // 没存上的细节也算没保存的内容：关掉之前先问一句。
  useUnsavedGuard((Boolean(id) && picked.length > 0) || saveFailed);

  const editing = Boolean(id);
  const open = editing || logged !== null;

  /**
   * 把现在选的写到刚记的那条上。只在新记录里用，修改要点保存。
   * 写本机没写上时不能当成存上了：`saveFailed` 让界面说出来，下一次写（再选一项，或者点 `完成`）会补上。
   */
  const autosave = useRef(
    createAutosave<
      { kind: DiaperKind; details: DiaperDetails },
      { note: string | undefined; at: number }
    >(async (value, extras) => {
      const recordId = loggedId.current;
      if (!recordId) return;
      // 在最新的那一版上改：弹层开着时家人可能也改过这条。已经删掉的不写回来。
      const latest = app.store.getSnapshot().events.find((e) => e.id === recordId)?.data;
      if (latest?.type !== 'diaper') return;
      await app.write(
        'event',
        { ...latest, kind: value.kind, ...diaperDetailsFor(value.kind, value.details), ...extras },
        recordId,
      );
    }),
  ).current;
  const persist = (
    nextKind: DiaperKind,
    nextDetails: DiaperDetails,
    extra: { note?: string | undefined; at?: number } = {},
  ) => {
    if (!loggedId.current) return;
    void autosave.save({ kind: nextKind, details: nextDetails }, extra).then((ok) => {
      setSaveFailed(!ok);
    });
  };

  const flushNote = () => {
    const { kind: k, details: d, note: n } = current.current;
    if (!loggedId.current || !k || n.trim() === savedNote.current) return;
    savedNote.current = n.trim();
    persist(k, d, { note: n.trim() || undefined });
  };
  // 打着备注直接下滑关掉弹层时输入框不一定失焦，卸载时补写一次。
  const flushOnClose = useRef(flushNote);
  flushOnClose.current = flushNote;
  useEffect(() => () => flushOnClose.current(), []);

  const logNew = (next: DiaperKind) =>
    guardTap(guard, 'save', Date.now, async () => {
      settle.arm(Date.now());
      const at = time.resolve();
      let recordId: string;
      try {
        recordId = await app.write('event', { type: 'diaper', at, kind: next, byName: app.label });
      } catch (error) {
        // 没写成：放开，下一次点击要能记上。
        settle.reset();
        throw error;
      }
      loggedId.current = recordId;
      // 写好、画面要变的这一刻再算一次：写得慢也是从这时起算。
      settle.arm(Date.now());
      setKind(next);
      setLogged({ id: recordId, at });
      // 已经记好了，右上角再写“取消”会被当成不记这一条。
      sheet.setCloseLabel(t().ui.close);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    });

  /**
   * 刚点完那一下，大按钮收成一排，细节、`完成`、`点错了，不记这次` 从下面冒出来，原来大按钮的位置上
   * 正好是 `完成`：连点的第二下会把弹层关掉，或者点中一个刚出现的选项（模拟器上连点三下就是这样）。
   * 所以记好之后的这一会儿里，弹层里的点击都不算，和记录按钮的防连点是同一个时长；
   * 还在连着点的话从最后一下重新算，手停下来才开始算数。之后就不再拦了（shared 的 `createSettleGuard`）。
   */
  const settled = () => settle.accept(Date.now());

  const pickKind = (next: DiaperKind) => {
    if (editing) {
      setKind(next);
      return;
    }
    if (!loggedId.current) {
      // 第一下还在写的时候再点：不会多记一条（`guardTap`），但算连点，手停下来的时间往后推。
      if (settle.armed()) settled();
      else {
        // 没写上要说出来：按钮没变，不说的话会以为没点上，其实是没存上。
        void logNew(next).catch(() => toast(t().records.diaperLogFailed));
      }
      return;
    }
    if (!settled() || next === current.current.kind) return;
    // 马上记到 current 里：下一下可能在重画之前就到了。
    current.current = { ...current.current, kind: next };
    setKind(next);
    persist(next, current.current.details);
  };

  const change = (update: (now: DiaperDetails) => DiaperDetails) => {
    if (!editing && !settled()) return;
    const next = update(current.current.details);
    current.current = { ...current.current, details: next };
    setDetails(next);
    const { kind: k } = current.current;
    if (k) persist(k, next);
  };

  const photos = details.photos ?? [];
  const photoCount = photos.length + picked.length;

  const addPhoto = async (from: 'camera' | 'album') => {
    if (adding || photoCount >= MAX_DIAPER_PHOTOS) return;
    if (!editing && !settled()) return;
    setAdding(true);
    try {
      const files =
        from === 'camera' ? await takePhoto() : await pickFromLibrary({ singleImage: true });
      const chosen = files
        .filter((file) => file.kind === 'image')
        .slice(0, MAX_DIAPER_PHOTOS - photoCount);
      if (chosen.length === 0) return;
      if (editing) {
        setPicked((now) => [...now, ...chosen]);
        return;
      }
      // 先进上传队列再写记录，文件传不上去也不会丢：队列会一直重试，记录里已经有引用。
      const { refs, failed } = await queueAllForUpload(app.uploads, chosen, {
        scope: 'record',
        videoWifiOnly: false,
      });
      if (failed[0]) toast(failed[0]);
      if (refs.length === 0) return;
      const next = {
        ...current.current.details,
        photos: [...(current.current.details.photos ?? []), ...refs],
      };
      current.current = { ...current.current, details: next };
      setDetails(next);
      const { kind: k } = current.current;
      if (k) persist(k, next);
    } catch (error) {
      toast(
        error instanceof Error && error.message ? error.message : t().records.diaperPhotoFailed,
      );
    } finally {
      setAdding(false);
    }
  };

  const removePhoto = (photo: MediaRef) =>
    change((now) => ({ ...now, photos: (now.photos ?? []).filter((p) => p.id !== photo.id) }));

  const finish = async () => {
    const recordId = loggedId.current;
    if (!recordId || !settled()) return;
    flushNote();
    await autosave.idle();
    if (autosave.failed()) {
      // 之前有没写上的：把现在的内容整个再写一次。还是不行就留在弹层里，不能说已经记好。
      const { kind: k, details: d } = current.current;
      const ok = k ? await autosave.save({ kind: k, details: d }) : false;
      setSaveFailed(!ok);
      if (!ok) return;
    }
    sheet.close();
    const data = app.store.getSnapshot().events.find((e) => e.id === recordId)?.data;
    if (!data) return;
    const now = Date.now();
    toast(`${t().records.logged} · ${eventToastText(data, now, describeEvent(data, now, units))}`, {
      undo: () => void app.remove(recordId),
    });
  };

  const notThis = async () => {
    const recordId = loggedId.current;
    if (!recordId || !settled()) return;
    // 之后不再往这条上写，卸载时的补写也不写。
    loggedId.current = null;
    await autosave.idle();
    const data = app.store.getSnapshot().events.find((e) => e.id === recordId)?.data;
    await app.remove(recordId);
    sheet.close();
    toast(t().records.diaperNotLogged, {
      undo: data ? () => void app.write('event', data, recordId) : undefined,
    });
  };

  const saveEdit = async () => {
    if (!id || !kind || saving) return;
    setSaving(true);
    try {
      let all = photos;
      let failedNote: string | undefined;
      if (hasPoo(kind) && picked.length > 0) {
        const { refs, failed } = await queueAllForUpload(app.uploads, picked, {
          scope: 'record',
          videoWifiOnly: false,
        });
        // 一张都没加上时留在弹层里看到原因，不要悄悄存成没有照片。
        if (failed[0] && refs.length === 0) {
          toast(failed[0]);
          return;
        }
        // 有的加上了、有的没加上：加上的照常保存，没加上的要说出来，不能悄悄少一张。
        if (failed[0]) failedNote = t().recall.filesFailed(failed.length, failed[0]);
        all = [...photos, ...refs];
      }
      await save(
        {
          ...initial,
          type: 'diaper',
          at: time.resolve(),
          kind,
          ...diaperDetailsFor(kind, { ...details, photos: all }),
          note: note.trim() || undefined,
        },
        id,
        initial,
        failedNote,
      );
    } finally {
      setSaving(false);
    }
  };

  // 主按钮固定在弹层底部：便便的细节比屏幕高，`完成`、`保存` 不能被挤到要往下滑才看得到。
  // 按钮调的是最新的那一份函数；修改时 `保存` 能不能点跟着状态重放一次。
  const footerActions = useRef({ finish, notThis, saveEdit });
  footerActions.current = { finish, notThis, saveEdit };
  const isLogged = logged !== null;
  const cannotSave = invalid || !kind;
  useEffect(() => {
    if (editing) {
      sheet.setFooter(() => (
        <Button
          testID="diaper-save"
          label={t().common.save}
          disabled={cannotSave}
          busy={saving}
          onPress={() => void footerActions.current.saveEdit()}
        />
      ));
      return;
    }
    if (!isLogged) return;
    sheet.setFooter(() => (
      <>
        {saveFailed ? (
          <Text testID="diaper-save-failed" accessibilityLiveRegion="polite" style={s.failed}>
            {t().records.diaperSaveFailed}
          </Text>
        ) : null}
        <Button
          testID="diaper-done"
          tone="dark"
          label={t().records.diaperDone}
          onPress={() => void footerActions.current.finish()}
        />
        <Pressable
          testID="diaper-not-this"
          accessibilityRole="button"
          accessibilityLabel={t().records.diaperNotThis}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          onPress={() => void footerActions.current.notThis()}
          style={{ alignSelf: 'center' }}
        >
          <Muted style={{ fontSize: 13 }}>{t().records.diaperNotThis}</Muted>
        </Pressable>
      </>
    ));
  }, [editing, isLogged, cannotSave, saving, saveFailed, sheet]);

  // 记好之后改时间也是改这一条。“刚刚”不再跟着走：记录的时间停在点下去的那一刻。
  const shownTime: RecordTime = logged
    ? {
        ...time,
        savedAt: logged.at,
        setChoice: (next) => {
          time.setChoice(next);
          const at = resolveTimeChoice(next, Date.now());
          if (at > Date.now()) return;
          setLogged((now) => (now ? { ...now, at } : now));
          const { kind: k, details: d } = current.current;
          if (k) persist(k, d, { at });
        },
      }
    : time;

  const text = t().domain.diaper;
  const base = details.pooColor === 'earthy' ? colors.pooEarthy : colors.pooGolden;
  const loggedText = kind
    ? [kindLabel(kind), diaperDetailText({ type: 'diaper', at: 0, kind, ...details })]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <>
      <RecordTimeField time={shownTime} />
      <View style={s.kinds}>
        {KINDS.map((k) => {
          const on = kind === k;
          const label = kindLabel(k);
          return (
            <PressScale
              key={k}
              testID={`diaper-${k}`}
              accessibilityLabel={label}
              accessibilityState={{ selected: on, disabled: invalid && !open }}
              disabled={invalid && !open}
              style={[s.kind, open ? s.kindSmall : null, on ? s.kindOn : null]}
              onPress={() => pickKind(k)}
            >
              <KindDots kind={k} small={open} />
              <Text style={open ? s.kindLabelSmall : s.kindLabel}>{label}</Text>
            </PressScale>
          );
        })}
      </View>
      {logged ? (
        <View style={s.logged}>
          <Dot color={saveFailed ? colors.danger : colors.green} size={8} />
          {/* 选一个细节这行字就跟着变：读屏的人靠它知道已经存上了。没存上时不能还写“已记好 · …”。 */}
          <Text
            testID="diaper-logged"
            accessibilityLiveRegion="polite"
            style={[s.loggedText, saveFailed ? { color: colors.dangerText } : null]}
          >
            {saveFailed ? t().records.diaperSaveFailed : t().records.diaperLogged(loggedText)}
          </Text>
          <Mono style={s.loggedClock}>{formatClock(logged.at)}</Mono>
        </View>
      ) : null}
      {!open ? <Muted>{t().records.diaperTapHint}</Muted> : null}
      {open && kind && hasWee(kind) ? (
        <Group dot={colors.wee} title={t().records.diaperWet}>
          <View style={s.options}>
            {weeAmounts.map((amount) => (
              <Option
                key={amount}
                testID={`diaper-wee-${amount}`}
                label={text.weeAmount[amount]}
                selected={details.weeAmount === amount}
                onPress={() => change((now) => toggleWeeAmount(now, amount))}
              />
            ))}
          </View>
        </Group>
      ) : null}
      {open && kind && hasPoo(kind) ? (
        <Group dot={colors.poo} title={t().records.diaperDirty}>
          <Labeled label={t().records.diaperColor}>
            <View style={s.options}>
              {pooColors.map((color) => (
                <Option
                  key={color}
                  testID={`diaper-color-${color}`}
                  label={text.pooColor[color]}
                  swatch={color === 'golden' ? colors.pooGolden : colors.pooEarthy}
                  selected={details.pooColor === color}
                  onPress={() => change((now) => togglePooColor(now, color))}
                />
              ))}
              <Option
                testID="diaper-green"
                label={text.green}
                swatch={colors.pooGreen}
                selected={Boolean(details.pooGreen)}
                onPress={() => change(togglePooGreen)}
              />
            </View>
            {details.pooGreen ? (
              <View style={s.panel}>
                <Muted style={{ fontSize: 12 }}>{t().records.diaperGreenShare}</Muted>
                <View style={s.options}>
                  {pooGreenShares.map((share) => (
                    <ShareOption
                      key={share}
                      testID={`diaper-share-${share}`}
                      label={text.greenShare[share]}
                      fraction={pooGreenFraction[share]}
                      base={details.pooColor ? base : colors.line}
                      selected={details.pooGreen === share}
                      onPress={() => change((now) => togglePooGreenShare(now, share))}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </Labeled>
          <Labeled label={t().records.diaperTexture}>
            <View style={s.options}>
              {pooTextures.map((texture) => (
                <Option
                  key={texture}
                  testID={`diaper-texture-${texture}`}
                  label={text.texture[texture]}
                  selected={details.pooTexture === texture}
                  onPress={() => change((now) => togglePooTexture(now, texture))}
                />
              ))}
            </View>
          </Labeled>
          <Labeled label={t().records.diaperCurds}>
            <View style={s.options}>
              {pooCurdAmounts.map((curds) => (
                <Option
                  key={curds}
                  testID={`diaper-curds-${curds}`}
                  label={text.curds[curds]}
                  selected={details.pooCurds === curds}
                  onPress={() => change((now) => togglePooCurds(now, curds))}
                />
              ))}
            </View>
            {details.pooCurds ? (
              <View style={s.panel}>
                <Muted style={{ fontSize: 12 }}>{t().records.diaperCurdSize}</Muted>
                <View style={s.options}>
                  {pooCurdSizes.map((size) => (
                    <Option
                      key={size}
                      testID={`diaper-size-${size}`}
                      label={text.curdSize[size]}
                      selected={details.pooCurdSize === size}
                      onCard
                      onPress={() => change((now) => togglePooCurdSize(now, size))}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </Labeled>
          <Labeled label={t().records.diaperPhotos}>
            <View style={s.photos}>
              {photos.map((photo, index) => (
                <PhotoTile key={photo.id} index={index} onRemove={() => removePhoto(photo)}>
                  <MediaImage media={photo} variant="thumb" style={s.fill} />
                </PhotoTile>
              ))}
              {picked.map((file, index) => (
                <PhotoTile
                  key={file.uri}
                  index={photos.length + index}
                  onRemove={() => setPicked((now) => now.filter((f) => f !== file))}
                >
                  <Image source={{ uri: file.uri }} style={s.fill} contentFit="cover" />
                </PhotoTile>
              ))}
              {photoCount < MAX_DIAPER_PHOTOS ? (
                <>
                  <PressScale
                    testID="diaper-photo-camera"
                    accessibilityLabel={t().records.diaperTakePhoto}
                    accessibilityState={{ disabled: adding, busy: adding }}
                    disabled={adding}
                    style={s.photoAdd}
                    onPress={() => void addPhoto('camera')}
                  >
                    <Text style={s.photoAddSign}>{t().records.plus}</Text>
                    <Text style={s.photoAddLabel}>{t().records.diaperTakePhoto}</Text>
                  </PressScale>
                  <Pressable
                    testID="diaper-photo-album"
                    accessibilityRole="button"
                    accessibilityLabel={t().records.diaperFromAlbum}
                    accessibilityState={{ disabled: adding }}
                    disabled={adding}
                    hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
                    onPress={() => void addPhoto('album')}
                  >
                    <Text style={s.album}>{t().records.diaperFromAlbum}</Text>
                  </Pressable>
                </>
              ) : null}
            </View>
            <Muted style={{ fontSize: 11, lineHeight: 16 }}>
              {t().records.diaperPhotoHint(MAX_DIAPER_PHOTOS)}
            </Muted>
          </Labeled>
        </Group>
      ) : null}
      {open ? (
        <SoftInput
          testID="event-note"
          value={note}
          onChangeText={setNote}
          onEndEditing={flushNote}
          placeholder={t().records.noteOptional}
          maxLength={200}
        />
      ) : null}
    </>
  );
}

const s = themedStyles(() => ({
  fill: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
  kinds: { flexDirection: 'row', gap: 10 },
  // 最小高度而不是固定高度：系统大字体下文字放大，按钮跟着长高（issue #110）。
  kind: {
    flex: 1,
    minHeight: 96,
    paddingVertical: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  // 记好之后收成一排：位置留给下面的细节，点错了还能直接换。
  kindSmall: { minHeight: 52, paddingVertical: 8, borderRadius: 16, flexDirection: 'row' },
  kindOn: { borderColor: colors.ink, borderWidth: 2, backgroundColor: colors.sand },
  kindLabel: { fontSize: 16, color: colors.ink },
  kindLabelSmall: { fontSize: 15, color: colors.ink },
  logged: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  loggedText: { flex: 1, fontSize: 12, lineHeight: 18, color: colors.greenText },
  loggedClock: { fontSize: 12, color: colors.muted },
  failed: { fontSize: 13, lineHeight: 19, color: colors.dangerText, textAlign: 'center' },
  group: { gap: 12, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  groupTitle: { fontFamily: fonts.serifBold, fontSize: 15, color: colors.ink },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    minHeight: 40,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  optionLabel: { fontSize: 14 },
  panel: { gap: 8, padding: 10, borderRadius: 12, backgroundColor: colors.paper },
  share: {
    minWidth: 46,
    minHeight: 48,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  shareBar: {
    width: 30,
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    flexDirection: 'row',
    borderWidth: 0.5,
    borderColor: colors.line,
  },
  photos: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  photo: { width: 64, height: 64, borderRadius: 12, overflow: 'hidden' },
  photoRemove: {
    position: 'absolute',
    right: 3,
    top: 3,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.veilStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoAdd: {
    width: 64,
    minHeight: 64,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.off,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  photoAddSign: { fontSize: 18, lineHeight: 20, color: colors.inkSoft },
  photoAddLabel: { fontSize: 11, color: colors.inkSoft },
  album: { fontSize: 13, color: colors.accentText, paddingHorizontal: 4 },
}));
