import {
  describeEvent,
  type EventData,
  eventMatchesSearch,
  eventsByDay,
  parseSearchQuery,
  startOfLocalDay,
  t,
  timelineGapBelow,
} from '@xiaodouya/shared';
import { useRouter } from 'expo-router';
import { useDeferredValue, useMemo, useState } from 'react';
import { Pressable, SectionList, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp, useRecords, useUnits } from '../lib/app';
import { shareDayTitle } from '../lib/share';
import { EventActionsSheet, MoreSheet } from '../sheets/recordSheets';
import { ShareDaySheet, useCanShare } from '../sheets/shareSheets';
import { colors, spacing, themedStyles } from '../theme';
import { useSheet } from '../ui/overlays';
import { Chip, Empty, Muted, PageTitle } from '../ui/primitives';
import { SearchField } from '../ui/Search';
import { TimelineRow } from './TodayScreen';

type Filter = 'all' | EventData['type'];

const filters = (): { key: Filter; label: string }[] => [
  { key: 'all', label: t().today.filterAll },
  { key: 'feed', label: t().today.feed },
  { key: 'diaper', label: t().today.diaper },
  { key: 'sleep', label: t().today.sleep },
  { key: 'temp', label: t().today.filterTemp },
  { key: 'med', label: t().today.filterMed },
  { key: 'bath', label: t().today.filterBath },
  { key: 'pump', label: t().today.filterPump },
  { key: 'solids', label: t().today.filterSolids },
  { key: 'growth', label: t().today.filterGrowth },
  { key: 'vaccine', label: t().today.filterVaccine },
];

/** 今天页只有过去 24 小时的 8 条，更早的、身高体重都要到这里才能点开修改。 */
export function RecordsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { role } = useApp();
  const { events, baby } = useRecords();
  const units = useUnits();
  const sheet = useSheet();
  const showShare = useCanShare();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  // 一年几千条，每打一个字都全部比一遍。先让输入框跟上，列表晚一点也没关系。
  const deferredQuery = useDeferredValue(query);
  const terms = useMemo(() => parseSearchQuery(deferredQuery), [deferredQuery]);
  const now = Date.now();
  const matched = useMemo(
    () =>
      events.filter(
        (e) =>
          (filter === 'all' || e.data.type === filter) &&
          eventMatchesSearch(e.data, terms, Date.now(), units),
      ),
    [events, filter, terms, units],
  );
  const sections = useMemo(
    () => eventsByDay(matched).map((day) => ({ ...day, key: String(day.dayStart) })),
    [matched],
  );
  const searching = terms.length > 0;
  const canWrite = role !== 'viewer';
  const birthAt = baby?.data.birthAt ?? 0;

  return (
    <View style={s.root} testID="records-screen">
      <View style={[s.header, { paddingTop: insets.top + 8 }]}>
        <View style={s.topRow}>
          <Pressable
            testID="records-back"
            accessibilityRole="button"
            accessibilityLabel={t().today.backToToday}
            hitSlop={12}
            onPress={() => router.back()}
          >
            <Text style={s.back}>{t().today.backTodayLink}</Text>
          </Pressable>
          {canWrite ? (
            <Pressable
              testID="records-backfill"
              accessibilityRole="button"
              accessibilityLabel={t().today.backfillA11y}
              hitSlop={12}
              onPress={() =>
                sheet.open(t().today.backfill, () => <MoreSheet birthAt={birthAt} backfill />)
              }
            >
              <Text style={s.link}>{t().today.backfillLink}</Text>
            </Pressable>
          ) : null}
        </View>
        <PageTitle>{t().today.allRecordsTitle}</PageTitle>
        <SearchField
          testID="records-search"
          value={query}
          onChangeText={setQuery}
          placeholder={t().search.recordsPlaceholder}
          accessibilityLabel={t().search.recordsA11y}
        />
        <View style={s.filters}>
          {filters().map((f) => (
            <Chip
              key={f.key}
              testID={`records-filter-${f.key}`}
              label={f.label}
              selected={filter === f.key}
              onPress={() => setFilter(f.key)}
              // 胶囊默认的底色和这一页的背景相同，看起来像一排普通文字。
              style={filter === f.key ? null : s.filterOff}
            />
          ))}
        </View>
        {searching ? (
          <Muted style={s.count} testID="records-search-count">
            {t().search.count(matched.length)}
          </Muted>
        ) : null}
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(entry) => entry.id}
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}
        ListEmptyComponent={
          searching ? (
            <Empty
              title={t().search.empty(deferredQuery.trim())}
              sub={filter === 'all' ? t().search.emptySub : t().search.emptyFilterSub}
            />
          ) : (
            <Empty
              title={filter === 'all' ? t().today.noRecords : t().today.noRecordsFilter}
              sub={canWrite ? t().today.addOlderHint : undefined}
            />
          )
        }
        renderSectionHeader={({ section }) => (
          <View style={s.dayRow}>
            <Text style={s.dayTitle} testID={`records-day-${section.dayStart}`}>
              {shareDayTitle(section.dayStart, now)}
            </Text>
            {showShare ? (
              <Pressable
                // testID 不能带时间戳：Maestro 算不出来。今天的固定一个名字。
                testID={
                  section.dayStart === startOfLocalDay(now)
                    ? 'records-share-today'
                    : `records-share-${section.dayStart}`
                }
                accessibilityRole="button"
                accessibilityLabel={t().share.shareDayA11y(shareDayTitle(section.dayStart, now))}
                hitSlop={12}
                onPress={() =>
                  sheet.open(t().share.sheetTitle, () => <ShareDaySheet at={section.dayStart} />)
                }
              >
                <Text style={s.dayShare}>{t().share.shareLink}</Text>
              </Pressable>
            ) : null}
          </View>
        )}
        renderItem={({ item, index, section }) => (
          <View style={s.item}>
            <TimelineRow
              id={item.id}
              event={item.data}
              now={now}
              units={units}
              terms={terms}
              dirty={item.dirty}
              // 同一天里才写（每天是一段）。筛选类型时就是同类记录的间隔；搜索结果之间
              // 隔着没搜到的记录，写了会被当成两次之间什么也没发生，所以不写。
              gapMinutes={searching ? undefined : timelineGapBelow(section.data, index)}
              onPress={() => {
                if (!canWrite) return;
                sheet.open(describeEvent(item.data, Date.now(), units), () => (
                  <EventActionsSheet id={item.id} event={item.data} />
                ));
              }}
            />
          </View>
        )}
      />
    </View>
  );
}

const s = themedStyles(() => ({
  root: { flex: 1, backgroundColor: colors.paper },
  header: { paddingHorizontal: spacing.page, gap: 8 },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  back: { fontSize: 14, color: colors.muted, padding: 4, marginLeft: -4 },
  link: { fontSize: 13, color: colors.accentText, padding: 4 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  filterOff: { backgroundColor: colors.card },
  count: { marginTop: 2 },
  dayRow: {
    marginTop: 18,
    marginBottom: 2,
    marginHorizontal: spacing.page,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  dayTitle: { flexShrink: 1, fontSize: 12, color: colors.muted, letterSpacing: 1 },
  dayShare: { fontSize: 12, color: colors.accentText },
  item: { marginHorizontal: spacing.page },
}));
