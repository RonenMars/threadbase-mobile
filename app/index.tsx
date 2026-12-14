import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useDebounce } from 'use-debounce'
import {
  View,
  Text,
  StyleSheet,
  type TextInputInstance,
  TouchableOpacity,
  Pressable,
  useWindowDimensions,
  type HostInstance,
  } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePathname, useRouter } from 'expo-router'
import { useEagerSessions } from '@/hooks/useSession'
import { dedupeByServerAndId, useConversations, useConversationSearch } from '@/hooks/useConversations'
import { useProjectSummaries } from '@/hooks/useProjectSummaries'
import { useServersStore } from '@/stores/servers'
import { useLiveInstanceCount } from '@/lib/openTrace'
import { useSettingsStore } from '@/stores/settings'
import { useTreeDrillStore } from '@/stores/treeDrill'
import { SessionNamesSyncer } from '@/hooks/useSessionName'
import { useShallow } from 'zustand/react/shallow'
import { ProjectHubList } from '@/components/sessions/hub/ProjectHubList'
import { TreeSessionsList } from '@/components/sessions/tree/TreeSessionsList'
import { NowList } from '@/components/sessions/now/NowList'
import { ChromeBackdrop } from '@/components/sessions/shared/ChromeBackdrop'
import { SearchInput } from '@/components/shared/SearchInput'
import { HeaderBrandMark } from '@/components/shared/HeaderBrandMark'
import { makeStyles as makeSearchStyles } from '@/components/sessions/SearchStyles'
import { FilterPresets } from '@/components/servers/FilterPresets'
import { useAppDirection } from '@/lib/rtl'
import { useWebSplit } from '@/lib/webModal'
import { SidebarRail } from '@/components/sessions/SidebarRail'
import type { MergedItem } from '@/components/sessions/now/mergedItems'
import { FilterSortSheet } from '@/components/servers/FilterSortSheet'
import { isPresentationLive } from '@/lib/sessionPresentation'
import { sessionActivityMs } from '@/lib/sessionActivity'
import { ServerErrorModal } from '@/components/servers/ServerErrorModal'
import { isServerFetchErrorVisible, useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { FAB } from '@/components/ui/FAB'
import { ListBottomScrim } from '@/components/sessions/shared/ListBottomScrim'
import { useHideOnScrollDown } from '@/hooks/useHideOnScrollDown'
import { NoServersWelcome } from '@/components/servers/NoServersWelcome'
import { NewSessionServerPicker } from '@/components/servers/NewSessionServerPicker'
import { MagnifyingGlass, SlidersHorizontal, Gear, Kanban, ListBullets, SidebarSimple } from 'phosphor-react-native'
import { QuickAccessStrip } from '@/components/quick-access/QuickAccessStrip'
import { clientLog } from '@/lib/clientLog'
import { LoadingOverlay } from '@/components/ui/LoadingOverlay'
import { ServerIndexingBanner } from '@/components/servers/ServerIndexingBanner'
import { EncryptionRefusalBanner } from '@/components/servers/EncryptionRefusalBanner'
import { CacheAlertBanner } from '@/components/servers/CacheAlertBanner'
import { CacheAlertModal } from '@/components/servers/CacheAlertModal'
import { HostPressureBanner } from '@/components/servers/HostPressureBanner'
import { ServerStateMessage } from '@/components/servers/ServerStateMessage'
import { ServerWarmingBanner } from '@/components/sessions/banners/ServerWarmingBanner'
import { ServerUnsupportedBanner } from '@/components/sessions/banners/ServerUnsupportedBanner'
import { AnonymousDiagnosticsConsentBanner } from '@/components/diagnostics/AnonymousDiagnosticsConsentBanner'
import { ToastViewport } from '@/components/ui/ToastViewport'
import { HomeStatusPill } from '@/components/alerts/StatusPill'
import { HomeStatusStrip } from '@/components/alerts/StatusStrip'
import { InlineError } from '@/components/alerts/InlineError'
import { useClaimInline } from '@/hooks/useClaimInline'
import { SubagentBoard } from '@/components/sessions/SubagentBoard'
import { SessionBoard } from '@/components/sessions/board/SessionBoard'
import { useAllSubagents } from '@/hooks/useAllSubagents'
import { useOpenStatusSurface } from '@/hooks/useOpenStatusSurface'
import { serverCause } from '@/types/alerts'
import { PROVIDER_COLOR } from '@/constants/providers'
import { font, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import type { MultiSession, MultiConversation, ServerConfig } from '@/types/api'
import type { SortBy, SortOrder } from '@/types/ui'
import { ALL_TIERS, DEFAULT_FILTERS, applyListFilters, countByProvider, countByTier, displayedListItems, isDefaultFilters, isNeedsMePreset, type ListFilters } from '@/lib/sessionFilters'


// Stable empty reference so a memo/child does not see a fresh [] each render
// while the paginated query is disabled or still loading its first page.
const EMPTY_CONVERSATIONS: MultiConversation[] = []

// First-frame guess for the chrome height below the status bar (brand row plus
// the segmented control); onLayout replaces it before anything scrolls.
const CHROME_ESTIMATE = 120
/** Below this the five header controls need the title's room; the app icon stays. */
const HEADER_TITLE_MIN_WIDTH = 330
const COLLAPSE_BUTTON_WIDTH = 32 + spacing.xs


// Warming / upgrade banners stay in the scrolling header. Fetch errors
// belong on the section (1c) or the all-down stale banner (1a).
function ServerStatusBanners({
  activeServerIds,
  servers,
  unsupportedServerIds,
}: {
  activeServerIds: string[]
  servers: Record<string, ServerConfig>
  unsupportedServerIds: string[]
}) {
  const fetchStatuses = useServerFetchStatusStore((s) => s.statuses)
  return (
    <>
      {activeServerIds.map((id) => {
        const label = servers[id]?.label ?? id
        const status = fetchStatuses[id]?.status
        if (status === 'error') return null
        if (status === 'warming_up') return <ServerWarmingBanner key={id} serverLabel={label} />
        if (unsupportedServerIds.includes(id)) return <ServerUnsupportedBanner key={id} serverLabel={label} />
        return null
      })}
    </>
  )
}

// Renders nothing; exists so the per-server error subscription sits below the
// Hub root. While every server is down the stale banner speaks for all of them.
function InlineFailureClaims({ activeServerIds, suppressed }: { activeServerIds: string[]; suppressed: boolean }) {
  const failedServerIds = useServerFetchStatusStore(
    useShallow((s) =>
      activeServerIds.filter((id) => isServerFetchErrorVisible(s.statuses[id], s.dismissedFailureAt[id])),
    ),
  )
  useClaimInline(suppressed ? [] : failedServerIds.map(serverCause))
  return null
}

// With the list docked beside the stack on wide web, the hub route only fills
// the right pane until a session opens.
export default function HubRoute() {
  const split = useWebSplit()
  if (split) return <SplitPlaceholder />
  return <ProjectsHub />
}

function SplitPlaceholder() {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, backgroundColor: theme.bg.primary }}>
      <Text style={{ color: theme.text.primary, fontSize: font.lg, fontWeight: '600' }}>{t('splitPane.placeholder')}</Text>
      <Text style={{ color: theme.text.secondary, fontSize: font.base }}>{t('splitPane.placeholderSubtitle')}</Text>
    </View>
  )
}

export function ProjectsHub() {
  useLiveInstanceCount('ProjectsHub')
  const theme = useTheme()
  const styles = makeStyles(theme)
  const { t } = useTranslation(['sessions', 'shared', 'settings', 'servers'])
  const insets = useSafeAreaInsets()
  const { direction } = useAppDirection()
  const searchStyles = makeSearchStyles(theme, direction)
  const [chromeHeight, setChromeHeight] = useState(insets.top + CHROME_ESTIMATE)
  const [hubTab, setHubTab] = useState<'layout' | 'subagents'>('layout')
  const showSubagents = hubTab === 'subagents'
  const showBoard = useSettingsStore((s) => s.boardOpen)
  const setBoardOpen = useSettingsStore((s) => s.setBoardOpen)
  const { width: windowWidth } = useWindowDimensions()
  const split = useWebSplit()
  const collapsed = useSettingsStore((s) => s.sidebarCollapsed) && split
  const setSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed)
  const sidebarWidth = useSettingsStore((s) => s.sidebarWidth)
  // Docked, the header has one more button and only the sidebar's width.
  const titleRoom = split ? sidebarWidth - COLLAPSE_BUTTON_WIDTH : windowWidth
  const onLayoutTab = hubTab === 'layout'
  const router = useRouter()
  const sessionsLayout = useSettingsStore((s) => s.sessionsLayout)
  const setSessionsLayout = useSettingsStore((s) => s.setSessionsLayout)
  const sessionsTreeView = useSettingsStore((s) => s.sessionsTreeView)
  const setSessionsTreeView = useSettingsStore((s) => s.setSessionsTreeView)
  const activeServerIds = useServersStore((s) => s.activeServerIds)
  const displayedServerIds = useServersStore((s) => s.displayedServerIds)
  const servers = useServersStore((s) => s.servers)
  const hasEverHadServer = useServersStore((s) => s.hasEverHadServer)

  useEffect(() => {
    clientLog.info('hub.mount', 'ProjectsHub mounted', {
      activeServerIdsLen: activeServerIds.length,
      displayedServerIdsLen: displayedServerIds.length,
      activeIds: activeServerIds,
      displayedIds: displayedServerIds,
      sessionsLayout,
    })
    // Mount-only diagnostic — captures the initial snapshot, must not re-fire on changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Per-server fetch status and WS state live in the leaves that show them
  // (ServerStateMessage, ServerStatusBanners, NowList, ...), so a status tick
  // does not re-render this screen. Only actions are read here.
  const dismissFailure = useServerFetchStatusStore((s) => s.dismissFailure)

  const cacheAlert = useServersStore((s) => s.cacheAlert)

  const { hidden: fabCollapsed, onScroll, reveal: revealFab } = useHideOnScrollDown()

  // Header controls
  const [searchOpen, setSearchOpen] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [browseErrorServerId, setBrowseErrorServerId] = useState<string | null>(null)
  const [pickerVisible, setPickerVisible] = useState(false)
  const [fabNoServerToast, setFabNoServerToast] = useState(false)
  const [cacheAlertModalServerId, setCacheAlertModalServerId] = useState<string | null>(null)
  const [cacheAlertToast, setCacheAlertToast] = useState<string | null>(null)
  const openStatusSurface = useOpenStatusSurface()
  if (cacheAlertModalServerId && !cacheAlert[cacheAlertModalServerId]) {
    setCacheAlertModalServerId(null)
  }

  // Order and filters. Tier, agent and recency filter client-side: the wire
  // only knows three statuses, and an empty status list used to mean "all".
  const [sortBy, setSortBy] = useState<SortBy>('state')
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc')
  const [filters, setFilters] = useState<ListFilters>(DEFAULT_FILTERS)
  const [subagentsOnly, setSubagentsOnly] = useState(false)
  // The grouped views sort by recency when the Now list is in state order.
  const groupedSortBy: SortBy = sortBy === 'state' ? 'lastActivity' : sortBy
  // The board always shows every state, so a tier filter left by the list does not count there.
  const sheetFilters = useMemo(() => (showBoard ? { ...filters, tiers: ALL_TIERS } : filters), [showBoard, filters])
  const isSheetActive =
    sortBy !== 'state' ||
    sortOrder !== 'desc' ||
    !isDefaultFilters(sheetFilters) ||
    (showBoard && subagentsOnly) ||
    (activeServerIds.length > 1 && displayedServerIds.length < activeServerIds.length)

  const [classicConvSearch, setClassicConvSearch] = useState('')
  const searchInputRef = useRef<TextInputInstance>(null)
  const [debouncedConvSearch] = useDebounce(classicConvSearch, 300)
  const { data: convSearchData } = useConversationSearch(debouncedConvSearch)

  useEffect(() => {
    if (!searchOpen) queueMicrotask(() => setClassicConvSearch(''))
  }, [searchOpen])

  // Sessions data — sort + status filter are now server-side. Per-server
  // selection (displayedServerIds) remains client-side because it's a UI
  // toggle the user can flip without re-querying.
  const {
    sessions,
    isDone: sessionsDone,
    loaded: sessionsLoaded,
    total: sessionsTotal,
    inFlightCount: sessionsInFlight,
    refetch: refetchSessions,
    retryFailed,
    isRetrying: isRetryingFailedServers,
  } = useEagerSessions({
    sort: { sortBy, order: sortOrder },
  })
  // Must be stable: ServerStateMessage keys its alert entries on it, and this
  // screen re-renders on every alert-store write (useOpenStatusSurface).
  const retryServer = useCallback((serverId: string) => retryFailed([serverId]), [retryFailed])
  const [manualRefreshing, setManualRefreshing] = useState(false)

  const visibleSessions = useMemo(
    () => sessions.filter((s) => displayedServerIds.includes(s.serverId)),
    [sessions, displayedServerIds],
  )
  // The grouped views take sessions, so the same filters run over those alone.
  const filteredSessions = useMemo(
    () =>
      applyListFilters(
        visibleSessions.map((s) => ({ kind: 'session' as const, ms: sessionActivityMs(s), item: s })),
        filters,
      ).map((it) => it.item as MultiSession),
    [visibleSessions, filters],
  )

  // Conversations data
  const [refreshEpoch, setRefreshEpoch] = useState(0)

  // Unified refresh — always reloads both sessions and conversations.
  const handleRefresh = useCallback(async () => {
    setManualRefreshing(true)
    setRefreshEpoch((e) => e + 1)
    try {
      await refetchSessions()
    } finally {
      setManualRefreshing(false)
    }
  }, [refetchSessions])

  // ADR 0001 step 2: the grouped views (tree, hub) render their structure from
  // /api/projects/summary and fetch a project's conversations only when it is
  // opened.
  const isGroupedLayout = sessionsLayout === 'projects'

  const {
    summaries,
    unsupportedServerIds,
    isLoading: summariesLoading,
    isFetching: summariesFetching,
  } = useProjectSummaries(refreshEpoch, { enabled: isGroupedLayout })

  // ADR 0001 step 2 complete: every classic surface that shows conversations now
  // reads the infinite `useConversations`, so the eager full-drain is gone.
  // See docs/adr/0001-hub-data-layer-lazy-pagination.md.
  const needsClassicConversations = !isGroupedLayout || showBoard
  // One agent selected narrows the paged query server-side; any other mix is
  // filtered here, where the rows already are.
  const convPages = useConversations(
    filters.providers.length === 1 ? { provider: filters.providers[0] } : undefined,
    refreshEpoch,
    { enabled: needsClassicConversations },
  )
  const loadMoreConversations = () => {
    if (convPages.hasNextPage && !convPages.isFetchingNextPage) void convPages.fetchNextPage()
  }
  const paginatedConversations = useMemo(
    () => {
      const pages = convPages.data?.pages
      return pages ? dedupeByServerAndId(pages.flatMap((p) => p.conversations)) : EMPTY_CONVERSATIONS
    },
    [convPages.data],
  )
  const subagentParentTitles = useMemo(
    () => new Map(paginatedConversations.map((c) => [c.id, c.title])),
    [paginatedConversations],
  )

  // The persisted React Query cache rehydrates sessions/conversations
  // synchronously on cold start, so a warm cache already has rows here before
  // the refetch resolves. Show the blocking modal ONLY when there is nothing
  // cached to show (fresh install / cache cleared); any warm state gets the
  // unobtrusive "Showing cached data" spinner instead.
  // The classic conversation query is disabled on the sessions tab, and a
  // disabled query never reports progress. Gating both derivations on
  // `needsClassicConversations` keeps that from reading as "still fetching
  // forever", which would pin the blocking modal open whenever there are also
  // no sessions to show.
  const hasCachedData =
    sessions.length > 0 || (isGroupedLayout ? summaries.length > 0 : paginatedConversations.length > 0)
  const isStillFetching =
    !sessionsDone ||
    (isGroupedLayout ? summariesLoading : needsClassicConversations && convPages.isLoading)
  const isBackgroundRefreshing =
    hasCachedData &&
    (!sessionsDone ||
      (isGroupedLayout ? summariesFetching : needsClassicConversations && convPages.isFetching))
  const showNonBlockingSync = isBackgroundRefreshing
  // A boolean selector: the root wakes only when every server goes down or one
  // recovers, not on each individual server's status change.
  const allServersFailed = useServerFetchStatusStore(
    (s) =>
      activeServerIds.length > 0 &&
      sessionsDone &&
      activeServerIds.every((serverId) =>
        isServerFetchErrorVisible(s.statuses[serverId], s.dismissedFailureAt[serverId]),
      ),
  )
  // Dismissing the banner hides the error, not the failure: the blocking modal
  // must stay closed either way, or it spins over an empty list while the
  // conversations query works through its retries.
  const everyServerErrored = useServerFetchStatusStore(
    (s) =>
      activeServerIds.length > 0 &&
      sessionsDone &&
      activeServerIds.every((serverId) => s.statuses[serverId]?.status === 'error'),
  )
  const showLoadingModal = !hasCachedData && isStillFetching && !everyServerErrored

  // Sessions cluster to the top of the merged list under the LIVE header
  // (running / waiting_input first, then idle), regardless of conversation
  // recency. Conversations stay chronologically sorted below. Matches the
  // brand "amber = now" frame: the user wants to see active work without
  // scrolling past archive chatter.
  const mergedClassicItems = useMemo((): MergedItem[] => {
    const isLive = (s: MultiSession) => isPresentationLive(s)

    const liveSessions = visibleSessions
      .filter(isLive)
      .map((s) => ({ kind: 'session' as const, ms: sessionActivityMs(s), item: s }))
      .sort((a, b) => b.ms - a.ms)

    const idleSessions = visibleSessions
      .filter((s) => !isLive(s))
      .map((s) => ({ kind: 'session' as const, ms: sessionActivityMs(s), item: s }))
      .sort((a, b) => b.ms - a.ms)

    // While a search is active, take conversations from the server rather than
    // from the paged set: /api/search matches message bodies, so it finds
    // conversations that were never paged in. Filtering the loaded pages alone
    // makes anything past the current page unfindable.
    //
    // Sessions are concatenated ahead of conversations rather than co-sorted, so
    // the contract survives pagination by construction: a conversation arriving
    // on page 3 still lands below every session, and no session can be pushed
    // off-screen by conversation loading.
    const convSource = debouncedConvSearch
      ? (convSearchData?.conversations ?? [])
      : paginatedConversations

    const convs = convSource
      .map((c) => ({ kind: 'conversation' as const, ms: Date.parse(c.lastActivity) || 0, item: c }))
      .sort((a, b) => b.ms - a.ms)

    return [...liveSessions, ...idleSessions, ...convs]
  }, [visibleSessions, paginatedConversations, debouncedConvSearch, convSearchData])

  const displayedItems = useMemo(
    () => displayedListItems(mergedClassicItems, sheetFilters),
    [mergedClassicItems, sheetFilters],
  )
  const tierCounts = useMemo(() => countByTier(displayedItems), [displayedItems])
  const providerCounts = useMemo(() => countByProvider(displayedItems), [displayedItems])
  // Same query key as the board's own, so this shares its data and fetches nothing extra.
  const boardSubagents = useAllSubagents(activeServerIds, { enabled: showBoard && subagentsOnly })
  const resultCount = showBoard && subagentsOnly ? boardSubagents.items.length : displayedItems.length
  // Preset visibility is the loaded catalog, not the badge counts. Those follow
  // the active filter, so unchecking Needs you would otherwise hide the preset.
  const needsYouAvailable = useMemo(() => countByTier(mergedClassicItems).needsYou, [mergedClassicItems])

  // FAB
  // When the user is drilled into a directory in TreeView, the drill store
  // holds { serverId, path } and we pre-fill the browse screen's cwd with
  // that path on the same server — bypassing the multi-server picker even if
  // multiple servers are active, because the user's intent is clearly that
  // server's directory.
  const currentDrill = useTreeDrillStore((s) => s.current)

  const browseHref = (serverId: string, path?: string) => {
    const params = new URLSearchParams({ server: serverId })
    if (path) params.set('path', path)
    return `/browse?${params.toString()}` as `/browse?${string}`
  }

  // A second tap lands before the modal's transition has taken focus away from
  // this screen, so it would push a second Browse. Cleared once Browse is left;
  // keyed on the path, not focus, because the docked web list never loses focus.
  const browseOpening = useRef(false)
  const pathname = usePathname()
  useEffect(() => {
    if (!pathname.startsWith('/browse')) browseOpening.current = false
  }, [pathname])

  // Every route into Browse goes through here, not just the picker: a single
  // active server skips the picker entirely, and it can be just as dead. Browse
  // would open on an error banner and an empty listing; show the error instead.
  const openBrowse = (serverId: string, path?: string) => {
    if (browseOpening.current) return
    const unreachable =
      useServerFetchStatusStore.getState().statuses[serverId]?.status === 'error' ||
      Boolean(servers[serverId]?.connectionError)
    if (unreachable) {
      // Picker stays open behind the error, so closing the error returns to the
      // list rather than dumping the user back on the hub.
      setBrowseErrorServerId(serverId)
      return
    }
    setPickerVisible(false)
    browseOpening.current = true
    router.push(browseHref(serverId, path))
  }

  const handleFABPress = () => {
    if (activeServerIds.length === 0) {
      setFabNoServerToast(true)
      setTimeout(() => setFabNoServerToast(false), 2500)
      return
    }
    if (currentDrill && activeServerIds.includes(currentDrill.serverId)) {
      openBrowse(currentDrill.serverId, currentDrill.path)
      return
    }
    if (activeServerIds.length === 1) {
      openBrowse(activeServerIds[0])
      return
    }
    setPickerVisible(true)
  }

  const startSessionOn = (serverId: string) => {
    openBrowse(serverId)
  }

  const fabRef = useRef<HostInstance>(null)

  // Floating chrome: brand row, Now | Projects, and the search field. Rows
  // scroll under it. The banners below may scroll away only because this block
  // will also carry the persistent status pill from the alert redesign.
  const boardToggleLabel = showBoard ? t('boardTab.showList') : t('boardTab.showBoard')
  const chrome = (
    <View
      style={[styles.chrome, { paddingTop: insets.top }]}
      pointerEvents="box-none"
      onLayout={(e) => setChromeHeight(e.nativeEvent.layout.height)}
    >
      <ChromeBackdrop />
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <HeaderBrandMark />
          {titleRoom >= HEADER_TITLE_MIN_WIDTH ? <Text style={styles.headerTitle} numberOfLines={1}>{t('shared:app.title')}</Text> : null}
        </View>

        {/* Right: search, filter, settings */}
        <View style={styles.headerRight}>
          <HomeStatusPill onPress={openStatusSurface} suppressAlerts={allServersFailed} />

          <Pressable
            onPress={() => setSearchOpen((v) => !v)}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, searchOpen && styles.headerButtonActive, { opacity: pressed ? 0.5 : 1 }]}
            accessibilityLabel={t('search.accessibilityLabel')}
            testID="header-search-btn"
          >
            <MagnifyingGlass size={20} color={searchOpen ? theme.text.primary : theme.text.secondary} />
          </Pressable>
          <Pressable
            onPress={() => setSheetOpen(true)}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, isSheetActive && styles.headerButtonActive, { opacity: pressed ? 0.5 : 1 }]}
            accessibilityLabel={t('filter.label')}
            testID="filter-sort-button"
          >
            <SlidersHorizontal size={20} color={isSheetActive ? theme.text.accent : theme.text.secondary} />
            {isSheetActive ? <View style={styles.activeDot} /> : null}
          </Pressable>
          <Pressable
            onPress={() => { revealFab(); setBoardOpen(!showBoard) }}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, { opacity: pressed ? 0.5 : 1 }]}
            accessibilityLabel={boardToggleLabel}
            testID="header-board-btn"
          >
            {showBoard
              ? <ListBullets size={20} color={theme.text.secondary} />
              : <Kanban size={20} color={theme.text.secondary} />}
          </Pressable>
          <Pressable
            testID="hub-settings-btn"
            onPress={() => router.push('/settings')}
            hitSlop={8}
            style={({ pressed }) => [styles.headerButton, { opacity: pressed ? 0.5 : 1 }]}
            accessibilityLabel={t('settings:header.title')}
          >
            <Gear size={20} color={theme.text.secondary} />
          </Pressable>
          {split ? (
            <Pressable
              testID="sidebar-collapse-btn"
              onPress={() => setSidebarCollapsed(true)}
              hitSlop={8}
              style={({ pressed }) => [styles.headerButton, { opacity: pressed ? 0.5 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={t('splitPane.collapse')}
            >
              <SidebarSimple size={20} color={theme.text.secondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Now | Projects | Sub-agents */}
      {showBoard ? null : (
        <View style={styles.segmentRow} accessibilityRole="tablist">
          <TouchableOpacity
            style={[styles.segmentTab, onLayoutTab && sessionsLayout === 'now' && styles.segmentTabActive]}
            onPress={() => { revealFab(); setHubTab('layout'); setSessionsLayout('now') }}
            accessibilityRole="tab"
            accessibilityState={{ selected: onLayoutTab && sessionsLayout === 'now' }}
            testID="layout-now"
          >
            <Text style={[styles.segmentText, onLayoutTab && sessionsLayout === 'now' && styles.segmentTextActive]}>{t('layout.now')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentTab, onLayoutTab && sessionsLayout === 'projects' && styles.segmentTabActive]}
            onPress={() => { revealFab(); setHubTab('layout'); setSessionsLayout('projects') }}
            accessibilityRole="tab"
            accessibilityState={{ selected: onLayoutTab && sessionsLayout === 'projects' }}
            testID="layout-projects"
          >
            <Text style={[styles.segmentText, onLayoutTab && sessionsLayout === 'projects' && styles.segmentTextActive]}>{t('layout.projects')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentTab, showSubagents && styles.segmentTabActive]}
            onPress={() => { revealFab(); setHubTab('subagents') }}
            accessibilityRole="tab"
            accessibilityState={{ selected: showSubagents }}
            testID="layout-subagents"
          >
            <Text style={[styles.segmentText, showSubagents && styles.segmentTextActive]}>{t('layout.subagents')}</Text>
          </TouchableOpacity>
        </View>
      )}

      {searchOpen ? (
        <View style={searchStyles.searchBar}>
          <SearchInput
            ref={searchInputRef}
            testID="hub-search-input"
            style={searchStyles.searchInput}
            value={classicConvSearch}
            onChangeText={setClassicConvSearch}
            placeholder={t('search.placeholder')}
            placeholderTextColor={theme.text.secondary}
            autoFocus
            returnKeyType="search"
          />
        </View>
      ) : null}

      <AnonymousDiagnosticsConsentBanner />
    </View>
  )

  // Everything that is not chrome scrolls with the rows.
  const listHeader = (
    <>
      <QuickAccessStrip />

      {/* Shown while server is scanning/indexing conversations on first boot */}
      <ServerIndexingBanner />

      <EncryptionRefusalBanner />

      <CacheAlertBanner onPress={(serverId) => setCacheAlertModalServerId(serverId)} />

      <HostPressureBanner />

      <ServerStateMessage
        activeServerIds={activeServerIds}
        servers={servers}
        onRetryFailed={retryServer}
        isRetrying={isRetryingFailedServers}
      />

      {allServersFailed ? (
        <InlineError
          testID="stale-scope-banner"
          title={t('sessions:list.allServersOffline')}
          message={t('sessions:list.allServersOfflineSubtitle')}
          onRetry={() => retryFailed()}
          onDetails={openStatusSurface}
          detailsLabel={t('servers:action.details')}
          onDismiss={() => {
            for (const id of activeServerIds) dismissFailure(id)
          }}
        />
      ) : null}

      <InlineFailureClaims activeServerIds={activeServerIds} suppressed={allServersFailed} />

      <ServerStatusBanners
        activeServerIds={activeServerIds}
        servers={servers}
        unsupportedServerIds={unsupportedServerIds}
      />

      {/* Nothing needs you → the presets have nothing to offer; keep them while the preset is on so it can be undone. */}
      {!showBoard && sessionsLayout === 'now' && (needsYouAvailable > 0 || isNeedsMePreset(filters)) ? (
        <View style={styles.presets}>
          <FilterPresets filters={filters} onChange={setFilters} />
        </View>
      ) : null}
    </>
  )

  const modals = (
    <>
      <FilterSortSheet
        visible={sheetOpen}
        onClose={() => setSheetOpen(false)}
        order={sortBy}
        onChangeOrder={setSortBy}
        direction={sortOrder}
        onChangeDirection={setSortOrder}
        filters={filters}
        onChangeFilters={setFilters}
        tierCounts={tierCounts}
        providerCounts={providerCounts}
        resultCount={resultCount}
        treeView={sessionsTreeView}
        onChangeTreeView={setSessionsTreeView}
        boardMode={showBoard}
        subagentsOnly={subagentsOnly}
        onChangeSubagentsOnly={setSubagentsOnly}
      />
      <NewSessionServerPicker
        visible={pickerVisible}
        serverIds={activeServerIds}
        servers={servers}
        onPick={startSessionOn}
        onClose={() => setPickerVisible(false)}
      />
      <ServerErrorModal
        visible={browseErrorServerId !== null}
        server={browseErrorServerId ? servers[browseErrorServerId] ?? null : null}
        onClose={() => setBrowseErrorServerId(null)}
      />
      <CacheAlertModal
        visible={cacheAlertModalServerId !== null}
        serverId={cacheAlertModalServerId}
        onClose={() => setCacheAlertModalServerId(null)}
        onResolved={(backupPath) => {
          setCacheAlertModalServerId(null)
          const message = backupPath
            ? t('cacheAlert.successToast', { ns: 'servers', backupPath })
            : t('cacheAlert.successToastNoBackup', { ns: 'servers' })
          setCacheAlertToast(message)
          setTimeout(() => setCacheAlertToast(null), 3000)
        }}
      />

      <LoadingOverlay
        visible={showLoadingModal}
        done={sessionsDone}
        loaded={sessionsLoaded}
        total={sessionsTotal}
        inFlightCount={sessionsInFlight}
      />
    </>
  )

  if (collapsed) {
    const expand = () => setSidebarCollapsed(false)
    return (
      <View style={styles.container} testID="hub-screen">
        {activeServerIds.map((sid) => <SessionNamesSyncer key={sid} serverId={sid} />)}
        <SidebarRail
          activeView={showBoard ? 'board' : showSubagents ? 'subagents' : sessionsLayout}
          needsYouCount={needsYouAvailable}
          status={<HomeStatusPill onPress={openStatusSurface} suppressAlerts={allServersFailed} />}
          onExpand={expand}
          onSelectView={(view) => {
            setBoardOpen(view === 'board')
            if (view === 'subagents') setHubTab('subagents')
            else if (view !== 'board') { setHubTab('layout'); setSessionsLayout(view) }
            expand()
          }}
          onSearch={() => { setSearchOpen(true); expand() }}
          onNewSession={() => {
            // The "add a server first" hint is drawn over the open list.
            if (activeServerIds.length === 0) expand()
            handleFABPress()
          }}
          onSettings={() => router.push('/settings')}
        />
        {modals}
      </View>
    )
  }

  return (
    <View style={styles.container} testID="hub-screen">
      {activeServerIds.map((sid) => <SessionNamesSyncer key={sid} serverId={sid} />)}

      {/* Content */}
      <Pressable
        style={styles.contentArea}
        accessible={false}
        onPress={searchOpen && !classicConvSearch ? () => searchInputRef.current?.focus() : undefined}
      >
      {activeServerIds.length === 0 && !hasEverHadServer ? (
        <View style={[styles.contentArea, { paddingTop: chromeHeight }]}>
          <NoServersWelcome />
        </View>
      ) : showBoard ? (
        <SessionBoard
          items={displayedItems}
          searchQuery={classicConvSearch}
          conversationsFromServer={Boolean(debouncedConvSearch)}
          order={sortBy}
          direction={sortOrder}
          refreshing={manualRefreshing}
          loading={isStillFetching || allServersFailed}
          onRefresh={handleRefresh}
          onPromptsChanged={refetchSessions}
          onEndReached={loadMoreConversations}
          topInset={chromeHeight}
          onScroll={onScroll}
          subagentsOnly={subagentsOnly}
        />
      ) : showSubagents ? (
        <SubagentBoard serverIds={displayedServerIds} parentTitles={subagentParentTitles} liveSessions={visibleSessions} topInset={chromeHeight} />
      ) : sessionsLayout === 'projects' && sessionsTreeView ? (
        <TreeSessionsList
          sessions={filteredSessions}
          summaries={summaries}
          unsupportedServerIds={unsupportedServerIds}
          refreshing={manualRefreshing}
          onRefresh={handleRefresh}
          searchOpen={searchOpen}
          searchQuery={classicConvSearch}
          isBackgroundRefreshing={showNonBlockingSync}
          topInset={chromeHeight}
          ListHeaderComponent={listHeader}
          onNewSession={handleFABPress}
          onScroll={onScroll}
        />
      ) : sessionsLayout === 'projects' ? (
        <ProjectHubList
          sessions={filteredSessions}
          summaries={summaries}
          unsupportedServerIds={unsupportedServerIds}
          sortBy={groupedSortBy}
          sortOrder={sortOrder}
          refreshing={manualRefreshing}
          onRefresh={handleRefresh}
          searchOpen={searchOpen}
          searchQuery={classicConvSearch}
          isBackgroundRefreshing={showNonBlockingSync}
          topInset={chromeHeight}
          ListHeaderComponent={listHeader}
          onNewSession={handleFABPress}
          onScroll={onScroll}
          onRetryServer={(serverId) => retryFailed([serverId])}
          onOpenStatus={openStatusSurface}
        />
      ) : (
        <View style={styles.classicContainer}>
          <NowList
            items={displayedItems}
            order={sortBy}
            direction={sortOrder}
            refreshing={manualRefreshing}
            onRefresh={handleRefresh}
            onEndReached={loadMoreConversations}
            searchQuery={classicConvSearch}
            conversationsFromServer={Boolean(debouncedConvSearch)}
            isBackgroundRefreshing={showNonBlockingSync}
            topInset={chromeHeight}
            ListHeaderComponent={listHeader}
            onNewSession={handleFABPress}
            onScroll={onScroll}
            onRetryServer={(serverId) => retryFailed([serverId])}
            onOpenStatus={openStatusSurface}
            onPromptsChanged={refetchSessions}
          />
        </View>
      )}
      <ListBottomScrim />
      </Pressable>

      {chrome}
      {/* Status overlays sit just below the chrome and never move the rows. */}
      <View style={[styles.belowChrome, { top: chromeHeight }]} pointerEvents="box-none">
        {allServersFailed ? null : <HomeStatusStrip onPress={openStatusSurface} />}
        <ToastViewport />
      </View>

      {/* FAB */}
      {fabNoServerToast && (
        <View style={styles.fabToast} pointerEvents="none">
          <Text style={styles.fabToastText}>{t('sessions:fab.noServerHint')}</Text>
        </View>
      )}
      {cacheAlertToast && (
        <View style={styles.fabToast} pointerEvents="none">
          <Text style={styles.fabToastText}>{cacheAlertToast}</Text>
        </View>
      )}
      {!pickerVisible && (
        <FAB
          ref={fabRef}
          onPress={handleFABPress}
          collapsed={fabCollapsed}
        />
      )}

      {modals}
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.bg.primary,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  headerTitle: {
    color: theme.text.primary,
    fontSize: font.lg,
    fontWeight: '600',
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  headerButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  headerButtonActive: {
    backgroundColor: 'rgba(88,166,255,0.12)',
  },
  activeDot: {
    position: 'absolute',
    top: 4,
    end: 4,
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: theme.text.accent,
  },
  contentArea: {
    flex: 1,
  },
  classicContainer: {
    flex: 1,
  },
  chrome: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
  belowChrome: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 3,
  },
  presets: {
    paddingHorizontal: spacing.sm + 2,
    paddingTop: spacing.sm,
  },
  // Translucent on purpose: it sits on the scrim, so a row passing under the
  // chrome fades through it instead of vanishing behind an opaque block.
  segmentRow: {
    flexDirection: 'row',
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
    backgroundColor: `${theme.text.accent}12`,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: `${theme.text.accent}2e`,
    overflow: 'hidden',
  },
  segmentTab: {
    flex: 1,
    flexDirection: 'row',
    paddingVertical: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    minHeight: 44,
  },
  segmentTabActive: {
    backgroundColor: `${theme.text.accent}24`,
  },
  segmentText: {
    color: theme.text.secondary,
    fontSize: font.sm,
    fontWeight: '500',
  },
  segmentTextActive: {
    color: theme.text.primary,
    fontWeight: '600',
  },
  convCardTitleMatch: {
    backgroundColor: `${theme.text.accent}38`,
    color: theme.text.primary,
  },
  convCardPreviewMatch: {
    backgroundColor: `${theme.text.accent}38`,
    color: theme.text.primary,
  },
  convCardCodexBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: `${PROVIDER_COLOR.codex}20`,
  },
  convCardClaudeBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: `${PROVIDER_COLOR.claude}20`,
  },
  convCardCursorBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: `${PROVIDER_COLOR.cursor}20`,
  },
  fabToast: {
    position: 'absolute',
    bottom: 88,
    alignSelf: 'center',
    backgroundColor: theme.bg.card,
    borderRadius: 8,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: theme.border,
  },
  fabToastText: {
    color: theme.text.secondary,
    fontSize: font.sm,
  },
})}
