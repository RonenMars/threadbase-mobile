import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { View, FlatList, RefreshControl } from 'react-native'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchingAnimation } from '@/components/ui/SearchingAnimation'
import { FAB_CLEARANCE } from '@/components/ui/FAB'
import { ArrowSquareOut, CopySimple, Star } from 'phosphor-react-native'
import { SessionActionSheet, type SessionActionItem } from '@/components/sessions/SessionActionSheet'
import { getProviderLabel } from '@/components/sessions/providerLabel'
import { ServerHeaderRow } from '@/components/sessions/tree/ServerHeaderRow'
import { LIST_WINDOW } from '@/components/sessions/shared/listWindow'
import { listTopInset } from '@/components/sessions/shared/listTopInset'
import { dayBucketLabel, groupByDayBucket, isDayBucketOpen } from '@/components/sessions/shared/dayBuckets'
import { basename } from '@/components/sessions/shared/pathTail'
import { spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { promptRefetchKey } from '@/lib/boardPrompts'
import { conversationHref } from '@/lib/conversationHref'
import { openSearchTerm } from '@/components/sessions/shared/MessagePreview'
import type { SessionStatusLabel } from '@/lib/sessionPresentation'
import { useNavLockStore } from '@/stores/navLock'
import { useQuickAccessStore, buildFavoriteId } from '@/stores/quickAccess'
import { useServersStore } from '@/stores/servers'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { isServerFetchErrorVisible, useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { useViewPrefsStore } from '@/stores/viewPrefs'
import { useSessionRowActions } from '@/hooks/useSessionRowActions'
import { isSplitSelected, useSplitSelectedId } from '@/lib/webModal'
import type { MultiConversation, MultiSession } from '@/types/api'
import type { SortBy, SortOrder } from '@/types/ui'
import { SessionDraftMark } from '@/components/sessions/shared/SessionDraftMark'
import { CantResumeRow } from './CantResumeRow'
import { EarlierRow } from './EarlierRow'
import { HistorySkeletonRow } from './HistorySkeletonRow'
import { dominantProvider as findDominantProvider } from '@/lib/providerDominance'
import { NeedsYouCard } from './NeedsYouCard'
import { SectionEyebrow, type SectionTone } from './SectionEyebrow'
import { WorkingCard } from './WorkingCard'
import type { MergedItem } from './mergedItems'
import { buildNowEntries, type NowEntry } from './nowEntries'

interface Props {
  items: MergedItem[]
  refreshing: boolean
  onRefresh: () => void
  onEndReached?: () => void
  searchQuery: string
  /** The server has not answered this query yet. */
  searchPending?: boolean
  conversationsFromServer: boolean
  isBackgroundRefreshing?: boolean
  /** Height of the floating chrome; the rows scroll under it. */
  topInset?: number
  /** Scrolls with the rows: the quick-access strip, banners and presets. */
  ListHeaderComponent?: React.ReactElement | null
  /** `state` sections the list; the other two flatten it into one ordered run. */
  order?: SortBy
  direction?: SortOrder
  onNewSession?: () => void
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onRetryServer?: (serverId: string) => void
  onOpenStatus?: () => void
  /** Refetch the list without the pull spinner: `pendingPrompts` only arrive on list rows. */
  onPromptsChanged: () => void
}

type Entry = NowEntry

type FlatItem =
  | { kind: 'eyebrow'; key: string; label: string; tone: SectionTone; count?: number; bucketKey?: string }
  | { kind: 'serverHeader'; key: string; serverId: string; serverLabel: string; totalCount: number; failed: boolean; collapsible: boolean }
  | { kind: 'row'; key: string; entry: Entry; isFirst: boolean }
  | { kind: 'skeleton'; key: string }

const HISTORY_SKELETONS = 2

function entryKey(e: Entry): string {
  return `${e.item.kind}:${e.item.item.serverId}::${e.item.item.id}`
}

function toRow(entry: Entry): FlatItem {
  return { kind: 'row', key: entryKey(entry), entry, isFirst: false }
}

function appendSkeletons(out: FlatItem[], key: string) {
  for (let i = 0; i < HISTORY_SKELETONS; i += 1) {
    out.push({ kind: 'skeleton', key: `${key}-skel-${i}` })
  }
}

function isWarmingConversation(entry: Entry, warming: Set<string>): boolean {
  return entry.item.kind === 'conversation' && warming.has(entry.item.item.serverId)
}

function CantResumeSessionRow({
  session,
  title,
  statusLabel,
  timestamp,
}: {
  session: MultiSession
  title: string
  statusLabel: SessionStatusLabel | null
  timestamp: number
}) {
  const { handlePress, handleLongPress, overlays } = useSessionRowActions(session, title)
  return (
    <>
      <CantResumeRow
        title={title}
        statusLabel={statusLabel}
        timestamp={timestamp}
        onPress={handlePress}
        onLongPress={handleLongPress}
        mark={<SessionDraftMark serverId={session.serverId} sessionId={session.id} />}
        testID={`session-row-${session.id}`}
      />
      {overlays}
    </>
  )
}

function CantResumeConversationRow({
  conv,
  title,
  statusLabel,
  timestamp,
  highlight,
  onLongPress,
}: {
  conv: MultiConversation
  title: string
  statusLabel: SessionStatusLabel | null
  timestamp: number
  highlight?: string
  onLongPress?: (conv: MultiConversation) => void
}) {
  const router = useRouter()
  const handlePress = useCallback(() => {
    Haptics.selectionAsync()
    useNavLockStore.getState().lock()
    router.push(conversationHref(conv.id, conv.serverId, openSearchTerm(highlight, conv.matches)))
  }, [conv, highlight, router])
  return (
    <CantResumeRow
      title={title}
      statusLabel={statusLabel}
      timestamp={timestamp}
      onPress={handlePress}
      onLongPress={onLongPress ? () => onLongPress(conv) : undefined}
      testID={`conversation-row-${conv.id}`}
    />
  )
}

/**
 * The default view: a flat list ordered by state, not by clock.
 * Working → Needs you → Earlier, sectioned by date (last hour, today, yesterday,
 * weekdays, last week, this month, last month, then month and year accordions).
 * With more than one server
 * the history is grouped per server instead, since the rows carry their own
 * times; the two live sections stay global because "needs you" outranks the
 * machine it is on.
 */
export const NowList = React.memo(function NowList({
  items,
  refreshing,
  onRefresh,
  onEndReached,
  searchQuery,
  searchPending = false,
  conversationsFromServer,
  isBackgroundRefreshing,
  topInset = 0,
  ListHeaderComponent,
  order = 'state',
  direction: sortDirection = 'desc',
  onNewSession,
  onScroll,
  onRetryServer,
  onOpenStatus,
  onPromptsChanged,
}: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const inset = listTopInset(topInset)
  const { t, i18n } = useTranslation('sessions')
  const { t: tCommon } = useTranslation('common')
  const router = useRouter()
  const displayedServerIds = useServersStore((s) => s.displayedServerIds)
  const servers = useServersStore((s) => s.servers)
  const names = useSessionNamesStore((s) => s.names)
  const nameOrigins = useSessionNamesStore((s) => s.nameOrigin)
  const collapsedServers = useViewPrefsStore((s) => s.collapsedServers)
  const toggleServer = useViewPrefsStore((s) => s.toggleServerCollapsed)
  const dayBucketOpen = useViewPrefsStore((s) => s.dayBucketOpen)
  const toggleDayBucket = useViewPrefsStore((s) => s.toggleDayBucket)
  const fetchStatuses = useServerFetchStatusStore((s) => s.statuses)
  const dismissedFailureAt = useServerFetchStatusStore((s) => s.dismissedFailureAt)
  const dismissFailure = useServerFetchStatusStore((s) => s.dismissFailure)
  const { favorites, pinItem, unpinItem } = useQuickAccessStore()
  const [activeConv, setActiveConv] = useState<MultiConversation | null>(null)
  const multiServer = displayedServerIds.length > 1
  const warming = useMemo(
    () => new Set(displayedServerIds.filter((id) => fetchStatuses[id]?.status === 'warming_up')),
    [displayedServerIds, fetchStatuses],
  )

  const entries = useMemo(
    () => buildNowEntries(items, searchQuery, conversationsFromServer, names, nameOrigins),
    [items, searchQuery, conversationsFromServer, names, nameOrigins],
  )

  const dominantProvider = useMemo(() => findDominantProvider(entries.map((e) => e.item.item.provider)), [entries])

  // A match must never hide in a collapsed group, so a search opens them all.
  const searching = searchQuery.trim() !== ''

  const flatData = useMemo((): FlatItem[] => {
    const sign = sortDirection === 'asc' ? -1 : 1
    const byTime = (a: Entry, b: Entry) => sign * (b.item.ms - a.item.ms)
    const withoutWarmingHistory = (list: Entry[]) => list.filter((e) => !isWarmingConversation(e, warming))
    if (order !== 'state') {
      const projectOf = (e: Entry) =>
        e.item.kind === 'session' ? e.item.item.projectName : (basename(e.item.item.projectPath) ?? '')
      const byProject = (a: Entry, b: Entry) => projectOf(a).localeCompare(projectOf(b)) || byTime(a, b)
      const flat = [...withoutWarmingHistory(entries)].sort(order === 'projectName' ? byProject : byTime).map(toRow)
      const first = flat.find((f) => f.kind === 'row' && f.entry.item.kind === 'session')
      if (first && first.kind === 'row') first.isFirst = true
      if (warming.size > 0) appendSkeletons(flat, 'all')
      return flat
    }
    const needsYou = entries.filter((e) => e.tier === 'needsYou').sort(byTime)
    const working = entries.filter((e) => e.tier === 'working').sort(byTime)
    const earlier = withoutWarmingHistory(entries.filter((e) => e.tier !== 'needsYou' && e.tier !== 'working')).sort(byTime)

    const out: FlatItem[] = []
    if (working.length > 0) {
      out.push({ kind: 'eyebrow', key: 'eyebrow-working', tone: 'working', label: t('live.headerWorking', { count: working.length }) })
      out.push(...working.map((entry) => ({ kind: 'row' as const, key: entryKey(entry), entry, isFirst: false })))
    }
    if (needsYou.length > 0) {
      out.push({ kind: 'eyebrow', key: 'eyebrow-needsYou', tone: 'needsYou', label: t('live.headerNeedsYou', { count: needsYou.length }) })
      out.push(...needsYou.map((entry) => ({ kind: 'row' as const, key: entryKey(entry), entry, isFirst: false })))
    }

    if (multiServer) {
      const visibleError = (id: string) =>
        isServerFetchErrorVisible(fetchStatuses[id], dismissedFailureAt[id])
      const allFailed = displayedServerIds.length > 0
        && displayedServerIds.every((id) => visibleError(id))
      const withRows = displayedServerIds.filter((id) =>
        earlier.some((e) => e.item.item.serverId === id)
        || warming.has(id)
        || (!allFailed && visibleError(id)),
      )
      const collapsible = !searching && withRows.length > 1
      for (const id of withRows) {
        const bucket = earlier.filter((e) => e.item.item.serverId === id)
        out.push({
          kind: 'serverHeader',
          key: `server-${id}`,
          serverId: id,
          serverLabel: servers[id]?.label ?? id,
          totalCount: bucket.length,
          failed: !allFailed && visibleError(id),
          collapsible,
        })
        if (collapsible && collapsedServers.includes(id)) continue
        out.push(...bucket.map(toRow))
        if (warming.has(id)) appendSkeletons(out, id)
      }
    } else {
      const buckets = groupByDayBucket(earlier, (e) => e.item.ms)
      const warmingHere = warming.size > 0
      const anyBucketHasRows = buckets.length > 0
      for (const { key: bucketKey, items: bucket } of buckets) {
        out.push({ kind: 'eyebrow', key: `eyebrow-${bucketKey}`, tone: 'muted', label: dayBucketLabel(bucketKey, t, i18n.language), count: bucket.length, bucketKey })
        if (!searching && !isDayBucketOpen(dayBucketOpen, bucketKey)) continue
        out.push(...bucket.map(toRow))
      }
      if (warmingHere) {
        if (!anyBucketHasRows) {
          out.push({ kind: 'eyebrow', key: 'eyebrow-warming', tone: 'muted', label: t('live.headerEarlier') })
        }
        appendSkeletons(out, 'warming')
      }
    }

    const first = out.find((f) => f.kind === 'row' && f.entry.item.kind === 'session')
    if (first && first.kind === 'row') first.isFirst = true
    return out
  }, [entries, searching, order, sortDirection, multiServer, displayedServerIds, servers, collapsedServers, dayBucketOpen, warming, fetchStatuses, dismissedFailureAt, t, i18n.language])

  const highlight = searchQuery.trim() || undefined

  // A session_update merges over the row and never carries `pendingPrompts`, so refetch when the set of open prompts changes.
  const refetchKey = promptRefetchKey(items)
  const lastRefetchKey = useRef(refetchKey)
  useEffect(() => {
    if (lastRefetchKey.current === refetchKey) return
    lastRefetchKey.current = refetchKey
    onPromptsChanged()
  }, [refetchKey, onPromptsChanged])

  const renderEntry = useCallback(({ item }: { item: FlatItem }) => {
    switch (item.kind) {
      case 'eyebrow':
        return (
          <SectionEyebrow
            label={item.label}
            tone={item.tone}
            count={item.count}
            collapsible={!searching && item.bucketKey != null}
            isExpanded={item.bucketKey ? isDayBucketOpen(dayBucketOpen, item.bucketKey) : undefined}
            onToggle={item.bucketKey ? () => toggleDayBucket(item.bucketKey!) : undefined}
            testID={item.bucketKey ? `day-bucket-${item.bucketKey}` : undefined}
          />
        )
      case 'serverHeader':
        return (
          <ServerHeaderRow
            serverId={item.serverId}
            serverLabel={item.serverLabel}
            totalCount={item.totalCount}
            collapsible={item.collapsible}
            isExpanded={item.collapsible ? !collapsedServers.includes(item.serverId) : undefined}
            onToggle={() => toggleServer(item.serverId)}
            isRefreshing={isBackgroundRefreshing}
            failed={item.failed}
            onRetry={item.failed ? () => onRetryServer?.(item.serverId) : undefined}
            onDetails={item.failed ? onOpenStatus : undefined}
            onDismiss={item.failed ? () => dismissFailure(item.serverId) : undefined}
          />
        )
      case 'skeleton':
        return <HistorySkeletonRow />
      case 'row': {
        if (item.entry.tier === 'cantResume') {
          if (item.entry.item.kind === 'session') {
            return (
              <CantResumeSessionRow
                session={item.entry.item.item}
                title={item.entry.title.title}
                statusLabel={item.entry.statusLabel}
                timestamp={item.entry.item.ms}
              />
            )
          }
          return (
            <CantResumeConversationRow
              conv={item.entry.item.item}
              title={item.entry.title.title}
              statusLabel={item.entry.statusLabel}
              timestamp={item.entry.item.ms}
              highlight={highlight}
              onLongPress={setActiveConv}
            />
          )
        }
        const stale = fetchStatuses[item.entry.item.item.serverId]?.status === 'error'
        // A live tier is a card wherever it sits; everything else is a two-line row.
        if (item.entry.tier === 'needsYou' || item.entry.tier === 'working') {
          const session = item.entry.item.item as MultiSession
          const cardProps = {
            session,
            title: item.entry.title.title,
            serverLabel: multiServer ? session.serverLabel : undefined,
            serverColor: servers[session.serverId]?.color,
            dominantProvider,
            isFirst: item.isFirst,
          }
          const card = item.entry.tier === 'needsYou'
            ? <NeedsYouCard {...cardProps} onPromptsChanged={onPromptsChanged} />
            : <WorkingCard {...cardProps} />
          return stale ? <View style={{ opacity: 0.6 }}>{card}</View> : card
        }
        return (
          <View style={stale ? { opacity: 0.6 } : undefined}>
            <EarlierRow
              item={item.entry.item}
              title={item.entry.title.title}
              isFirst={item.isFirst}
              highlight={highlight}
              dominantProvider={dominantProvider}
              onLongPressConversation={setActiveConv}
            />
          </View>
        )
      }
    }
  }, [searching, collapsedServers, toggleServer, dayBucketOpen, toggleDayBucket, isBackgroundRefreshing, multiServer, servers, highlight, dominantProvider, fetchStatuses, onRetryServer, onOpenStatus, onPromptsChanged, dismissFailure])

  const selectedId = useSplitSelectedId()
  const renderItem = useCallback(({ item }: { item: FlatItem }) => {
    const el = renderEntry({ item })
    if (item.kind !== 'row' || !isSplitSelected(selectedId, item.entry.item.item)) return el
    // Live cards outline themselves; the tint only reads on the flat rows below them.
    if (item.entry.tier === 'needsYou' || item.entry.tier === 'working') return el
    return (
      <View
        style={{ backgroundColor: `${theme.text.accent}1f`, borderStartWidth: 3, borderStartColor: theme.text.accent }}
        testID="now-row-selected"
      >
        {el}
      </View>
    )
  }, [renderEntry, selectedId, theme])

  return (
    <View style={{ flex: 1 }} testID="now-list">
      <FlatList
        testID="now-list-scroll"
        data={flatData}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        onScroll={onScroll}
        scrollEventThrottle={16}
        {...LIST_WINDOW}
        {...inset.props}
        ListHeaderComponent={
          // The header is full-bleed; undo the row gutter around it.
          ListHeaderComponent ? <View style={{ marginHorizontal: -(spacing.sm + 2), paddingTop: spacing.xs }}>{ListHeaderComponent}</View> : undefined
        }
        contentContainerStyle={[
          {
            paddingHorizontal: spacing.sm + 2,
            paddingBottom: FAB_CLEARANCE + insets.bottom,
            flexGrow: 1,
          },
          inset.contentStyle,
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.text.secondary}
            progressViewOffset={inset.progressViewOffset}
          />
        }
        ListEmptyComponent={
          <View style={{ flex: 1 }}>
            {searchPending ? (
              <SearchingAnimation />
            ) : searchQuery ? (
              <EmptyState title={t('list.noResults')} subtitle={t('list.noResultsSubtitle', { query: searchQuery })} />
            ) : (
              <EmptyState
                title={t('list.empty')}
                subtitle={t('list.emptySubtitle')}
                action={onNewSession ? { label: t('fab.newSession'), onPress: onNewSession, plus: true } : undefined}
              />
            )}
          </View>
        }
      />
      {activeConv ? (() => {
        const favId = buildFavoriteId(activeConv.serverId, 'conversation', activeConv.id)
        const isFav = favorites.some((f) => f.id === favId)
        const label = activeConv.title || activeConv.projectPath || activeConv.id
        const close = () => setActiveConv(null)
        const items: SessionActionItem[] = [
          {
            key: 'open',
            label: t('endSession.open'),
            icon: ArrowSquareOut,
            onPress: () => {
              useNavLockStore.getState().lock()
              router.push(conversationHref(activeConv.id, activeConv.serverId, openSearchTerm(searchQuery, activeConv.matches)))
            },
            testID: 'session-action-open',
          },
          {
            key: 'copy',
            label: t('card.copyId'),
            icon: CopySimple,
            onPress: () => void Clipboard.setStringAsync(activeConv.id),
            testID: 'session-action-copy-id',
          },
          {
            key: 'favorite',
            label: isFav ? tCommon('favorite.remove') : tCommon('favorite.add'),
            icon: Star,
            onPress: () => {
              if (isFav) {
                unpinItem(favId)
              } else {
                pinItem({ type: 'conversation', id: favId, label, serverId: activeConv.serverId, conversationId: activeConv.id })
              }
            },
            testID: 'session-action-favorite',
          },
        ]
        return (
          <SessionActionSheet
            visible
            title={label}
            meta={[getProviderLabel(activeConv.provider, t), activeConv.serverLabel].filter(Boolean).join(' · ')}
            items={items}
            onClose={close}
          />
        )
      })() : null}
    </View>
  )
})
