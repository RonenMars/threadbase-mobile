import { useOpenIds } from '@/components/sessions/base/useOpenIds'
import React, { useState, useCallback, useMemo } from 'react'
import { FlatList, View, Text, SectionList, RefreshControl } from 'react-native'
import { useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import { useDebounce } from 'use-debounce'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useProjectGroups } from './useProjectGroups'
import { useServerGroups } from './useServerGroups'
import { ServerHeaderRow } from '@/components/sessions/tree/ServerHeaderRow'
import { useConversationSearch } from '@/hooks/useConversations'
import { useServersStore } from '@/stores/servers'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { conversationRowTitle, sessionRowTitle, storedNameFor } from '@/components/sessions/shared/rowTitle'
import { useNavLockStore } from '@/stores/navLock'
import { ProjectHubCard } from './ProjectHubCard'
import { splitProjectTiers } from './projectTiers'
import { SectionEyebrow, type SectionTone } from '@/components/sessions/now/SectionEyebrow'
import { EmptyState } from '../../ui/EmptyState'
import { SearchingAnimation } from '../../ui/SearchingAnimation'
import { ConversationListItem } from '@/components/sessions/shared/ConversationListItem'
import { SessionDraftMark } from '@/components/sessions/shared/SessionDraftMark'
import { spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { isMultiSession } from './types'
import { makeStyles } from './ProjectHubList.styles'
import type { ProjectHubListProps, SearchSection } from './types'
import type { ProjectGroup } from './useProjectGroups'
import type { MultiSession, MultiConversation } from '@/types/api'
import { QuickAccessActionSheet } from '@/components/quick-access/QuickAccessActionSheet'
import { useQuickAccessStore, buildFavoriteId } from '@/stores/quickAccess'
import { useViewPrefsStore } from '@/stores/viewPrefs'
import { conversationHref } from '@/lib/conversationHref'
import { openSearchTerm } from '@/components/sessions/shared/MessagePreview'
import { conversationTier, isExternalSession } from '@/lib/externalSession'
import { deriveSessionPresentation, sessionMessageCount } from '@/lib/sessionPresentation'
import {
  collidingProjectPaths,
  shouldForceServerChip,
} from '@/lib/projectDisambiguation'
import { isServerFetchErrorVisible, useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { LIST_WINDOW } from '@/components/sessions/shared/listWindow'
import { listTopInset } from '@/components/sessions/shared/listTopInset'

// Memoized: the Hub root re-renders on every fetch-progress tick; with stable
// props (query data is a stable ref mid-drain) this skips re-running the list.
export const ProjectHubList = React.memo(function ProjectHubList({
  sessions,
  summaries,
  sortBy,
  sortOrder,
  refreshing,
  onRefresh,
  searchOpen,
  searchQuery,
  isBackgroundRefreshing,
  unsupportedServerIds = [],
  topInset = 0,
  ListHeaderComponent,
  onNewSession,
  onScroll,
  onRetryServer,
  onOpenStatus,
}: ProjectHubListProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const styles = makeStyles(theme, insets.bottom)
  const inset = listTopInset(topInset)
  const router = useRouter()
  const { t } = useTranslation('sessions')
  const [debouncedQuery] = useDebounce(searchQuery, 300)
  // Tracks which groups are expanded, keyed by projectId (with projectPath
  // fallback during migration — see useProjectGroups).
  const { openIds, toggleOpen } = useOpenIds()
  const [activeConvItem, setActiveConvItem] = useState<MultiConversation | null>(null)
  const { favorites, pinItem, unpinItem } = useQuickAccessStore()

  const groups = useProjectGroups(sessions, summaries, sortBy, sortOrder)
  // The OLDER tier stays collapsed until expanded; keyed per server so a
  // second machine's tail unfolds on its own.
  const [olderOpen, setOlderOpen] = useState<Set<string>>(() => new Set())
  const toggleOlder = useCallback((scope: string) => {
    setOlderOpen((prev) => {
      const next = new Set(prev)
      if (next.has(scope)) next.delete(scope)
      else next.add(scope)
      return next
    })
  }, [])

  // Conversations live behind per-group queries now, so there is no local array
  // to filter — search goes to the server's /api/search, as classic does.
  const { data: convSearchData, isFetching: convSearchFetching } = useConversationSearch(debouncedQuery)
  const searchPending = searchQuery !== debouncedQuery || convSearchFetching

  const displayedServerIds = useServersStore((s) => s.displayedServerIds)
  const servers = useServersStore((s) => s.servers)
  const fetchStatuses = useServerFetchStatusStore((s) => s.statuses)
  const dismissedFailureAt = useServerFetchStatusStore((s) => s.dismissedFailureAt)
  const dismissFailure = useServerFetchStatusStore((s) => s.dismissFailure)
  const serverLabels = useMemo(
    () => Object.fromEntries(displayedServerIds.map((id) => [id, servers[id]?.label ?? id])),
    [displayedServerIds, servers],
  )
  const serverGroups = useServerGroups(groups, displayedServerIds, serverLabels)
  const showServerHeaders = serverGroups.length > 0
  const showServerRowRefresh = Boolean(isBackgroundRefreshing && serverGroups.length > 1)
  const collidingPaths = useMemo(
    () =>
      collidingProjectPaths([
        ...sessions,
        ...summaries.map((p) => ({ projectPath: p.path, serverId: p.serverId })),
      ]),
    [sessions, summaries],
  )
  const collapsedServers = useViewPrefsStore((s) => s.collapsedServers)
  const toggleServer = useViewPrefsStore((s) => s.toggleServerCollapsed)

  const handleConversationPress = useCallback(
    (item: MultiConversation) => {
      useNavLockStore.getState().lock()
      router.push(conversationHref(item.id, item.serverId, openSearchTerm(debouncedQuery, item.matches)))
    },
    [router, debouncedQuery],
  )

  const handleSessionPress = useCallback(
    (item: MultiSession) => {
      useNavLockStore.getState().lock()
      // External sessions are read-only — route to the conversation view, never
      // the PTY screen (which exposes the destructive Overtake / input paths).
      if (isExternalSession(item)) {
        const convId = item.boundConversationId ?? item.conversationId ?? item.id
        router.push(conversationHref(convId, item.serverId))
        return
      }
      router.push(`/session/${item.id}?server=${item.serverId}`)
    },
    [router],
  )

  const searchSections: SearchSection[] = React.useMemo(() => {
    if (!debouncedQuery) return []
    const q = debouncedQuery.toLowerCase()

    const matchedConversations = convSearchData?.conversations ?? []

    const matchedSessions = sessions.filter((s) =>
      s.projectName?.toLowerCase().includes(q) ||
      s.lastOutput?.toLowerCase().includes(q),
    )

    const result: SearchSection[] = []
    if (matchedConversations.length > 0) {
      result.push({
        title: `Conversations · ${matchedConversations.length} result${matchedConversations.length === 1 ? '' : 's'}`,
        data: matchedConversations,
        kind: 'conversation',
      })
    }
    if (matchedSessions.length > 0) {
      result.push({
        title: `Sessions · ${matchedSessions.length} result${matchedSessions.length === 1 ? '' : 's'}`,
        data: matchedSessions,
        kind: 'session',
      })
    }
    return result
  }, [debouncedQuery, convSearchData, sessions])

  const activeServerCount = displayedServerIds.length
  const names = useSessionNamesStore((s) => s.names)
  const nameOrigins = useSessionNamesStore((s) => s.nameOrigin)

  const renderSearchResultItem = useCallback(
    ({ item }: { item: MultiConversation | MultiSession }) => {
      const isSession = isMultiSession(item)
      const serverColor = item.serverId ? servers[item.serverId]?.color : undefined
      const forceServerChip = shouldForceServerChip(item.projectPath, collidingPaths)
      if (isSession) {
        const { tier, externalTurnState } = deriveSessionPresentation(item)
        return (
          <ConversationListItem
            testID={`session-row-${item.id}`}
            title={sessionRowTitle(item, storedNameFor(names, nameOrigins, item.serverId, item.id))}
            path={item.projectPath}
            timestamp={item.completedAt ?? item.startedAt}
            branch={item.branch}
            messageCount={sessionMessageCount(item)}
            tier={tier}
            externalTurnState={externalTurnState}
            lastOutput={item.lastOutput || null}
            serverLabel={item.serverLabel}
            serverColor={serverColor}
            activeServerCount={activeServerCount}
            forceServerChip={forceServerChip}
            density="comfortable"
            leading="avatar"
            highlight={debouncedQuery}
            onPress={() => handleSessionPress(item)}
            trailing={<SessionDraftMark serverId={item.serverId} sessionId={item.id} />}
          />
        )
      }
      return (
        <ConversationListItem
          testID={`conversation-row-${item.id}`}
          title={conversationRowTitle(item, storedNameFor(names, nameOrigins, item.serverId, item.id))}
          path={item.projectPath}
          timestamp={item.lastMessage?.timestamp ?? item.lastActivity}
          messageCount={item.messageCount}
          branch={item.branch}
          firstMessage={item.firstMessage}
          lastMessage={item.lastMessage}
          preview={item.preview}
          matches={item.matches}
          tier={conversationTier(item)}
          serverLabel={item.serverLabel}
          serverColor={serverColor}
          activeServerCount={activeServerCount}
          forceServerChip={forceServerChip}
          density="comfortable"
          leading="avatar"
          highlight={debouncedQuery}
          provider={item.provider}
          onPress={() => handleConversationPress(item)}
          onLongPress={() => setActiveConvItem(item)}
        />
      )
    },
    [
      handleConversationPress,
      handleSessionPress,
      servers,
      activeServerCount,
      debouncedQuery,
      collidingPaths,
      names,
      nameOrigins,
    ],
  )

  const renderSectionHeader = useCallback(
    ({ section }: { section: SearchSection }) => (
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionHeaderText}>{section.title}</Text>
      </View>
    ),
    [styles.sectionHeader, styles.sectionHeaderText],
  )

  const showSearch = searchOpen && debouncedQuery.length > 0

  type HubFlatItem =
    | { kind: 'header'; serverId: string; serverLabel: string; totalCount: number; failed: boolean }
    | { kind: 'eyebrow'; key: string; label: string; tone: SectionTone; count?: number; action?: { label: string; onPress: () => void; testID?: string } }
    | { kind: 'group'; group: ProjectGroup }
    | { kind: 'serverEmpty'; serverId: string }
    | { kind: 'serverUnsupported'; serverId: string; serverLabel: string }

  const hubFlatData = useMemo((): HubFlatItem[] => {
    // ACTIVE (a live session), RECENT (activity inside the window), OLDER (the
    // long tail). Older collapses until expanded, but only while there is
    // something above it; a list that is all tail shows its cards.
    const tiered = (scoped: ProjectGroup[], scope: string): HubFlatItem[] => {
      const { active, recent, older } = splitProjectTiers(scoped)
      const out: HubFlatItem[] = []
      if (active.length > 0) {
        out.push({ kind: 'eyebrow', key: `${scope}-active`, tone: 'needsYou', label: `${t('hub.tierActive')} · ${active.length}` })
        out.push(...active.map((g) => ({ kind: 'group' as const, group: g })))
      }
      if (recent.length > 0) {
        out.push({ kind: 'eyebrow', key: `${scope}-recent`, tone: 'muted', label: t('hub.tierRecent'), count: recent.length })
        out.push(...recent.map((g) => ({ kind: 'group' as const, group: g })))
      }
      if (older.length > 0) {
        const foldable = active.length + recent.length > 0
        const collapsed = foldable && !olderOpen.has(scope)
        out.push({
          kind: 'eyebrow',
          key: `${scope}-older`,
          tone: 'muted',
          label: `${t('hub.tierOlder')} · ${older.length}`,
          action: foldable
            ? { label: collapsed ? t('hub.showOlder') : t('hub.hideOlder'), onPress: () => toggleOlder(scope), testID: `hub-older-toggle-${scope}` }
            : undefined,
        })
        if (!collapsed) out.push(...older.map((g) => ({ kind: 'group' as const, group: g })))
      }
      return out
    }
    // Collapse only applies with more than one visible server; with a single
    // one a stale collapsed flag would hide its groups with no way to expand
    // (the header isn't collapsible below).
    const collapseApplies = serverGroups.length > 1
    const visibleError = (id: string) =>
      isServerFetchErrorVisible(fetchStatuses[id], dismissedFailureAt[id])
    const allFailed = displayedServerIds.length > 0
      && displayedServerIds.every((id) => visibleError(id))
    // A server too old for /api/projects/summary gets its own row — omitting it
    // would read as "this server has no projects", which is not what happened.
    const unsupportedRows: HubFlatItem[] = unsupportedServerIds.map((serverId) => ({
      kind: 'serverUnsupported' as const,
      serverId,
      serverLabel: servers[serverId]?.label ?? serverId,
    }))
    return showServerHeaders
      ? [...serverGroups.flatMap((sg) => {
          const expanded = !collapseApplies || !collapsedServers.includes(sg.serverId)
          const failed = !allFailed && visibleError(sg.serverId)
          const body: HubFlatItem[] =
            sg.totalCount > 0
              ? tiered(sg.groups, sg.serverId)
              : failed
                ? []
                : [{ kind: 'serverEmpty' as const, serverId: sg.serverId }]
          return [
            { kind: 'header' as const, serverId: sg.serverId, serverLabel: sg.serverLabel, totalCount: sg.totalCount, failed },
            ...(expanded ? body : []),
          ]
        }), ...unsupportedRows]
      : [...tiered(groups, 'all'), ...unsupportedRows]
  }, [showServerHeaders, serverGroups, groups, collapsedServers, unsupportedServerIds, servers, olderOpen, toggleOlder, t, displayedServerIds, fetchStatuses, dismissedFailureAt])

  return (
    <View style={styles.container}>
      {showSearch ? (
        searchSections.length === 0 ? (
          <View style={{ flex: 1, paddingTop: topInset }}>
            {searchPending ? (
              <SearchingAnimation />
            ) : (
              <EmptyState
                title={t('list.noResults')}
                subtitle={t('list.noResultsSubtitle', { query: debouncedQuery })}
              />
            )}
          </View>
        ) : (
          <SectionList
            sections={searchSections}
            // See app/index.tsx: without this the first tap on a result is
            // spent dismissing the search keyboard rather than opening the row.
            keyboardShouldPersistTaps="handled"
            keyExtractor={(item) =>
              isMultiSession(item)
                ? `session:${item.serverId}::${item.id}`
                : `conversation:${item.serverId}::${item.id}`
            }
            renderItem={renderSearchResultItem}
            renderSectionHeader={renderSectionHeader}
            {...inset.props}
            contentContainerStyle={[styles.listContent, inset.contentStyle]}
            stickySectionHeadersEnabled={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
          />
        )
      ) : (
        <FlatList
          data={hubFlatData}
          keyboardShouldPersistTaps="handled"
          keyExtractor={(item) => {
            if (item.kind === 'header') return `header-${item.serverId}`
            if (item.kind === 'eyebrow') return item.key
            if (item.kind === 'serverEmpty') return `empty-${item.serverId}`
            if (item.kind === 'serverUnsupported') return `unsupported-${item.serverId}`
            return `project:${item.group.serverId}::${item.group.projectId}`
          }}
          renderItem={({ item }) => {
            if (item.kind === 'eyebrow') {
              return <SectionEyebrow label={item.label} tone={item.tone} count={item.count} action={item.action} />
            }
            if (item.kind === 'serverUnsupported') {
              return (
                <View style={styles.serverEmpty} testID={`server-unsupported-${item.serverId}`}>
                  <EmptyState
                    title={t('list.serverNeedsUpgrade')}
                    subtitle={t('list.serverNeedsUpgradeSubtitle', { server: item.serverLabel })}
                  />
                </View>
              )
            }
            if (item.kind === 'header') {
              return (
                <ServerHeaderRow
                  serverId={item.serverId}
                  serverLabel={item.serverLabel}
                  totalCount={item.totalCount}
                  collapsible={serverGroups.length > 1}
                  isExpanded={!collapsedServers.includes(item.serverId)}
                  onToggle={() => toggleServer(item.serverId)}
                  isRefreshing={showServerRowRefresh}
                  failed={item.failed}
                  onRetry={item.failed ? () => onRetryServer?.(item.serverId) : undefined}
                  onDetails={item.failed ? onOpenStatus : undefined}
                  onDismiss={item.failed ? () => dismissFailure(item.serverId) : undefined}
                />
              )
            }
            if (item.kind === 'serverEmpty') {
              const fetchStatus = fetchStatuses[item.serverId]?.status
              // Fetch errors render on the section header. Warm-up / indexing is
              // the remaining non-ok empty, distinct from a host with no sessions.
              const isWarming = fetchStatus != null && fetchStatus !== 'ok' && fetchStatus !== 'error'
              return (
                <View style={styles.serverEmpty} testID={`server-empty-${item.serverId}`}>
                  <EmptyState
                    title={isWarming ? t('list.serverWarming') : t('list.serverEmpty')}
                    subtitle={isWarming ? t('list.serverWarmingSubtitle') : t('list.serverEmptySubtitle')}
                  />
                </View>
              )
            }
            return (
              <View style={fetchStatuses[item.group.serverId]?.status === 'error' ? { opacity: 0.6 } : undefined}>
                <ProjectHubCard
                  group={item.group}
                  isOpen={openIds.has(item.group.projectId)}
                  onToggle={toggleOpen}
                  forceServerChip={shouldForceServerChip(item.group.projectPath, collidingPaths)}
                />
              </View>
            )
          }}
          {...LIST_WINDOW}
          {...inset.props}
          ListHeaderComponent={
            // The header is full-bleed; undo the card gutter around it.
            <View style={{ marginHorizontal: -spacing.sm, paddingTop: spacing.xs }}>
              {ListHeaderComponent}
            </View>
          }
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={theme.text.secondary}
              progressViewOffset={inset.progressViewOffset}
            />
          }
          contentContainerStyle={[hubFlatData.length === 0 ? styles.emptyListContent : styles.listContent, inset.contentStyle]}
          onScroll={onScroll}
          scrollEventThrottle={16}
          ListEmptyComponent={
            <View style={{ flex: 1 }}>
              <EmptyState
                title={t('list.empty')}
                subtitle={t('list.emptySubtitle')}
                action={onNewSession ? { label: t('fab.newSession'), onPress: onNewSession, plus: true } : undefined}
              />
            </View>
          }
        />
      )}
      {activeConvItem ? (() => {
        const favId = buildFavoriteId(activeConvItem.serverId, 'conversation', activeConvItem.id)
        const isFav = favorites.some((f) => f.id === favId)
        return (
          <QuickAccessActionSheet
            item={{
              type: 'conversation',
              id: favId,
              label: activeConvItem.title || activeConvItem.projectPath || activeConvItem.id,
              serverId: activeConvItem.serverId,
            }}
            isFavorite={isFav}
            onClose={() => setActiveConvItem(null)}
            onNewSession={() => setActiveConvItem(null)}
            onBrowse={() => setActiveConvItem(null)}
            onOpenSession={() => {
              setActiveConvItem(null)
              useNavLockStore.getState().lock()
              router.push(conversationHref(activeConvItem.id, activeConvItem.serverId, openSearchTerm(debouncedQuery, activeConvItem.matches)))
            }}
            onTogglePin={() => {
              if (isFav) {
                unpinItem(favId)
              } else {
                pinItem({
                  type: 'conversation',
                  id: favId,
                  label: activeConvItem.title || activeConvItem.projectPath || activeConvItem.id,
                  serverId: activeConvItem.serverId,
                  conversationId: activeConvItem.id,
                })
              }
              setActiveConvItem(null)
            }}
          />
        )
      })() : null}
    </View>
  )
})
