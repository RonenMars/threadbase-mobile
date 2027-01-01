import React, { useState, useCallback, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  Alert,
  StyleSheet,
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Keyboard,
  useWindowDimensions,
} from 'react-native'
import { useRouter, useLocalSearchParams, useNavigation, type Href } from 'expo-router'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS } from 'react-native-reanimated'
import { FlashList } from '@shopify/flash-list'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  CaretDown, CaretRight, ClockCounterClockwise, DotsThree, File, Folder, FolderPlus, Play, PushPin, PushPinSlash, X,
} from 'phosphor-react-native'
import { useBrowse, useCreateDirectory } from '@/hooks/useBrowse'
import { useFlowsOffered } from '@/hooks/useFlows'
import { usePinDir, usePinnedDirs, useUnpinDir } from '@/hooks/usePinnedDirs'
import { useRecentDirs } from '@/hooks/useRecentDirs'
import { findPinnedDir, type PinnedDirEntry } from '@/lib/pinnedDirs'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { EmptyState } from '@/components/ui/EmptyState'
import { NetworkError, NotFoundError } from '@/services/api-client'
import { BrowseSlowBanner } from '@/components/browse/BrowseSlowBanner'
import { ProviderSelector } from '@/components/browse/ProviderSelector'
import { FlowPicker, UnfinishedSessions } from '@/components/browse/FlowPicker'
import { RecentDirsModal, ResumeDirButton, type ListedDir, type RecentDir } from '@/components/browse/RecentDirsModal'
import { SelectedDirsTray } from '@/components/browse/SelectedDirsTray'
import {
  addAdditionalPath,
  additionalPathsForStart,
  canAddAdditionalPath,
  encodeAdditionalPathsParam,
  MAX_ADDITIONAL_PATHS,
} from '@/lib/additionalPaths'
import { useLoadingStateStore } from '@/stores/loading-state'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme, useIsGlass } from '@/contexts/ThemeContext'
import { GlassFill } from '@/components/ui/GlassFill'
import {
  CLAUDE_CODE_PROVIDER,
  CODEX_CLI_PROVIDER,
  CURSOR_PROVIDER,
  COPILOT_PROVIDER,
  PROVIDER_COLOR,
  PROVIDER_NAMES,
  type ProviderName,
} from '@/constants/providers'
import { clientLog } from '@/lib/clientLog'
import { useProviderHealth } from '@/hooks/useProviderHealth'
import { useViewPrefsStore } from '@/stores/viewPrefs'
import { findProviderHealth } from '@/types/provider-health'
import { useSettingsStore } from '@/stores/settings'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import { layoutDirectionStyle, ltrContentStyle, textDirectionStyle, useAppDirection } from '@/lib/rtl'
import { useWebFrameInset, WEB_FRAME_GUTTER } from '@/lib/webModal'

const MAX_RECENT_DIRS = 8
const PREVIEW_RECENT_DIRS = 3
const PREVIEW_PINNED_DIRS = 3
// Share of the screen one expanded accordion may take; two open at once leave room for the list and footer.
const ACCORDION_MAX_HEIGHT_RATIO = 0.25

/** What is open over the screen once a folder is chosen, when the server runs flows. */
type FlowSheet = { view: 'flow' | 'unfinished'; path: string; name: string }

type BrowseRow = { kind: 'dir' | 'file'; name: string }

export default function BrowseScreen() {
  const theme = useTheme()
  const isGlass = useIsGlass()
  const styles = useMemo(() => {
    return makeStyles(theme)
  }, [theme])
  const { t } = useTranslation(['browse', 'common', 'sessions'])
  const { direction } = useAppDirection()
  const copyStyle = textDirectionStyle(direction)
  const frameInset = useWebFrameInset()
  const router = useRouter()
  const { server: serverId, path: initialPath } = useLocalSearchParams<{ server: string; path?: string }>()
  // Pre-fill cwd when the caller passes ?path=... (TreeView drill → FAB).
  // `useLocalSearchParams` always returns a string for declared keys, so an
  // omitted `path` arrives as undefined; we coalesce to '' (server default).
  const [currentPath, setCurrentPath] = useState(initialPath ?? '')
  const [newFolderName, setNewFolderName] = useState('')
  const [showNewFolder, setShowNewFolder] = useState(false)
  const [keyboardHeight, setKeyboardHeight] = useState(0)
  const isRecentsOpen = useViewPrefsStore((s) => s.recentsOpen)
  const setRecentsOpen = useViewPrefsStore((s) => s.setRecentsOpen)
  const isPinnedOpen = useViewPrefsStore((s) => s.pinnedOpen)
  const setPinnedOpen = useViewPrefsStore((s) => s.setPinnedOpen)
  const [folderMenuOpen, setFolderMenuOpen] = useState(false)
  const [showAllRecents, setShowAllRecents] = useState(false)
  const flowsOffered = useFlowsOffered(serverId)
  const [flowSheet, setFlowSheet] = useState<FlowSheet | null>(null)
  const [showAllPinned, setShowAllPinned] = useState(false)
  const { height: windowHeight } = useWindowDimensions()
  const accordionMaxHeight = Math.round(windowHeight * ACCORDION_MAX_HEIGHT_RATIO)
  const [selectedProvider, setSelectedProvider] = useState<ProviderName>(CLAUDE_CODE_PROVIDER)
  // `isLoading` and not `isPending`: in react-query v5 a disabled query (no
  // serverId) stays pending forever, and an errored one — an older streamer
  // with no /api/providers — must fall through to the normal buttons rather
  // than skeleton indefinitely. `isLoading` is `isPending && isFetching`, so it
  // means "we are actually asking, right now", which is the only state that
  // should hide the selector.
  const { data: providerHealth, isLoading: providerHealthLoading } = useProviderHealth(serverId)
  const selectedHealth = findProviderHealth(providerHealth?.providers, selectedProvider)
  const selectedUnavailable = selectedHealth?.available === false ||
    (selectedProvider === COPILOT_PROVIDER && selectedHealth?.available !== true)
  // Absent on servers that predate it, which must read as unsupported.
  const multiDirSupported = selectedHealth?.capabilities.multiDirectory === true
  // Kept across a switch to a provider without the capability, so switching
  // back restores the selection; it is only sent while supported.
  const [extraPaths, setExtraPaths] = useState<string[]>([])
  const showProviderVersionWarning = useSettingsStore((s) => s.showProviderVersionWarning)
  const selectedWarnings = (selectedHealth?.warnings ?? []).filter(
    (w) => (__DEV__ && showProviderVersionWarning) || w.code !== 'version_unverified',
  )
  const showProviderNotes =
    selectedUnavailable ||
    selectedWarnings.length > 0 ||
    selectedHealth?.capabilities.liveControl === false

  const providerOptions = [
    { value: CLAUDE_CODE_PROVIDER, label: t('sessions:provider.claude'), color: PROVIDER_COLOR.claude },
    { value: CODEX_CLI_PROVIDER, label: t('sessions:provider.codex'), color: PROVIDER_COLOR.codex },
    { value: CURSOR_PROVIDER, label: t('sessions:provider.cursor'), color: PROVIDER_COLOR.cursor },
    { value: COPILOT_PROVIDER, label: t('sessions:provider.copilot'), color: PROVIDER_COLOR.copilot },
  ].map((option) => ({
    ...option,
    unavailable:
      findProviderHealth(providerHealth?.providers, option.value)?.available === false ||
      (option.value === COPILOT_PROVIDER &&
        findProviderHealth(providerHealth?.providers, option.value)?.available !== true),
  }))

  // Newest → oldest; kept on the server across restarts when it supports it.
  const recentDirs: RecentDir[] = useRecentDirs(serverId, MAX_RECENT_DIRS)
  const previewRecentDirs = recentDirs.slice(0, PREVIEW_RECENT_DIRS)
  const hasMoreRecents = recentDirs.length > PREVIEW_RECENT_DIRS
  const pinned = usePinnedDirs(serverId)
  const pinDir = usePinDir(serverId)
  const unpinDir = useUnpinDir(serverId)
  const currentPinned = findPinnedDir(pinned.dirs, currentPath)
  const previewPinnedDirs = pinned.dirs.slice(0, PREVIEW_PINNED_DIRS)
  const hasMorePinned = pinned.dirs.length > PREVIEW_PINNED_DIRS

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardWillShow', (e) => {
      setKeyboardHeight(e.endCoordinates.height)
    })
    const hideSub = Keyboard.addListener('keyboardWillHide', () => {
      setKeyboardHeight(0)
    })
    return () => {
      showSub.remove()
      hideSub.remove()
    }
  }, [])

  const { data, isLoading, isError, error, refetch } = useBrowse(serverId ?? '', currentPath)
  const serverUnreachable = useServerFetchStatusStore(
    (s) => (serverId ? s.statuses[serverId]?.status === 'error' : false),
  )
  const isBrowseSlow = useLoadingStateStore((s) => s.slowCounts.browse > 0)

  // The TreeView drill prefill passes the session's absolute cwd, which may
  // live outside the server's configured browse root (adopted sessions, demo
  // seed data, root changed after the session ran) or no longer exist on
  // disk (the streamer answers 404). Such a path can neither
  // be listed nor started — fall back to the browse root instead of
  // dead-ending on it. setState is deferred to a microtask so the
  // `react-hooks/set-state-in-effect` rule is satisfied (same pattern as
  // app/session/[id].tsx).
  useEffect(() => {
    const unusablePrefill =
      error instanceof NotFoundError || error?.message?.includes('outside browse root')
    if (isError && currentPath && unusablePrefill) {
      queueMicrotask(() => {
        setCurrentPath('')
      })
    }
  }, [isError, error, currentPath])
  const createDir = useCreateDirectory(serverId ?? '')
  // True once a start navigation kicked off; guards double-taps in the one
  // frame before this screen dismisses.
  const [isStarting, setIsStarting] = useState(false)

  const breadcrumbs = currentPath ? currentPath.split('/') : []
  const navigation = useNavigation()

  const goBack = useCallback(() => {
    if (!currentPath) {
      return
    }
    const segments = currentPath.split('/')
    const nextPath = segments.slice(0, -1).join('/')
    setCurrentPath(nextPath)
    setShowNewFolder(false)
  }, [currentPath])

  // Set header back button when inside a subdirectory, and a close button that
  // leaves the screen entirely. headerRight sits on the I18nManager trailing
  // edge, so it lands top-right in LTR and top-left in RTL without extra work.
  useEffect(() => {
    navigation.setOptions({
      // Opaque and non-transparent even under glass: the breadcrumb row's
      // bottom border used to run behind the title, and the content started
      // at y=0 under the header.
      headerTransparent: false,
      headerStyle: { backgroundColor: theme.bg.secondary },
      headerLeft: currentPath
        ? () => (
            <TouchableOpacity onPress={goBack} activeOpacity={1} style={{ marginStart: 8, paddingEnd: 16 }}>
              <Text style={{ color: theme.text.accent, fontSize: font.base }}>{t('nav.back')}</Text>
            </TouchableOpacity>
          )
        : undefined,
      headerRight: () => (
        <TouchableOpacity
          onPress={() => router.back()}
          hitSlop={12}
          accessibilityLabel={t('common:button.close')}
          testID="browse-close"
        >
          <X size={22} color={theme.text.primary} />
        </TouchableOpacity>
      ),
    })
  }, [currentPath, navigation, goBack, router, t, theme.bg.secondary, theme.text.accent, theme.text.primary])

  // Swipe from left edge to go back
  const swipeBack = Gesture.Pan()
    .activeOffsetX(30)
    .failOffsetY([-20, 20])
    .hitSlop({ left: 0, width: 40 })
    .onEnd((e) => {
      if (e.translationX > 80 && currentPath) {
        runOnJS(goBack)()
      }
    })

  const navigateTo = useCallback((path: string) => {
    setCurrentPath(path)
    setShowNewFolder(false)
  }, [])

  const navigateToBreadcrumb = useCallback((index: number) => {
    if (index < 0) {
      setCurrentPath('')
    } else {
      const segments = currentPath.split('/')
      const nextPath = segments.slice(0, index + 1).join('/')
      setCurrentPath(nextPath)
    }
    setShowNewFolder(false)
  }, [currentPath])

  const handleCreateFolder = useCallback(() => {
    const name = newFolderName.trim()
    if (!name) {
      return
    }
    createDir.mutate(
      { parentPath: currentPath, name },
      {
        onSuccess: () => {
          setNewFolderName('')
          setShowNewFolder(false)
        },
        onError: (err) => {
          Alert.alert('Error', err.message)
        },
      },
    )
  }, [currentPath, newFolderName, createDir])

  // Bug 14 fix, take 3: browse is presented as a modal (Stack.Screen
  // presentation: 'modal'). Pushing a route while the modal is still in
  // navigation state parks it UNDER the modal envelope (Bug 14), and a
  // `transitionEnd` listener never fires for a programmatic router.back()
  // (the pop removes the route from state synchronously and the listener
  // dies with the unmounting screen — it only fires for gesture
  // dismissals). So: pop the modal, then push one frame later — the modal
  // is already out of state, so the route lands on the base stack and is
  // revealed as the sheet animates away. The start POST itself lives in
  // /session/new: browse unmounts immediately, and React Query drops
  // mutate() callbacks when their component unmounts.
  const leaveAndPush = useCallback(
    (target: Href) => {
      setFolderMenuOpen(false)
      router.back()
      // One frame is enough: back() has already committed the pop, and the
      // rAF outlives this screen's unmount (router is the global ref, not
      // tied to the browse route).
      requestAnimationFrame(() => {
        clientLog.info('browse', 'push after dismiss', { target })
        router.push(target)
      })
    },
    [router],
  )

  const navigateToStartScreen = useCallback(
    (path: string, projectName: string, run?: { flow: string; idempotencyKey: string }) => {
      const params = new URLSearchParams({ server: serverId ?? '', path, projectName })
      if (selectedProvider !== CLAUDE_CODE_PROVIDER) params.set('provider', selectedProvider)
      const extra = multiDirSupported
        ? encodeAdditionalPathsParam(additionalPathsForStart(path, extraPaths))
        : undefined
      if (extra) params.set('extra', extra)
      if (run) {
        params.set('flow', run.flow)
        params.set('idempotencyKey', run.idempotencyKey)
      }
      const target: Href = `/session/new?${params.toString()}`
      clientLog.info('browse', 'dismiss modal + push /session/new', { target })
      leaveAndPush(target)
    },
    [leaveAndPush, serverId, selectedProvider, multiDirSupported, extraPaths],
  )

  const handleStartSession = useCallback(() => {
    if (isStarting) return
    const displayName = (currentPath ? currentPath.split('/').pop() : '~') ?? '~'
    if (flowsOffered) {
      setFlowSheet({ view: 'flow', path: currentPath, name: displayName })
      return
    }
    setIsStarting(true)
    clientLog.info('browse', 'start session pressed', { currentPath, selectedProvider, serverId })
    navigateToStartScreen(currentPath, displayName)
  }, [currentPath, selectedProvider, serverId, isStarting, flowsOffered, navigateToStartScreen])

  const handleStartFromRecent = useCallback(
    (dir: Pick<RecentDir, 'path' | 'name'>) => {
      if (isStarting) return
      if (flowsOffered) {
        setFlowSheet({ view: 'flow', path: dir.path, name: dir.name })
        return
      }
      setIsStarting(true)
      setShowAllRecents(false)
      setShowAllPinned(false)
      clientLog.info('browse', 'start from recent pressed', { path: dir.path, serverId })
      navigateToStartScreen(dir.path, dir.name)
    },
    [serverId, isStarting, flowsOffered, navigateToStartScreen],
  )

  const openUnfinished = useCallback(
    (dir: ListedDir) => setFlowSheet({ view: 'unfinished', path: dir.path, name: dir.name }),
    [],
  )
  const closeFlowSheet = useCallback(() => setFlowSheet(null), [])

  const startFlow = (folder: FlowSheet, flow: string, idempotencyKey: string) => {
    if (isStarting) return
    setIsStarting(true)
    setFlowSheet(null)
    setShowAllRecents(false)
    setShowAllPinned(false)
    navigateToStartScreen(folder.path, folder.name, { flow, idempotencyKey })
  }

  const openSession = (sessionId: string) => {
    setFlowSheet(null)
    setShowAllRecents(false)
    leaveAndPush(`/session/${sessionId}?server=${serverId}`)
  }

  const renderFlowSheet = () => {
    if (!flowSheet) return null
    return flowSheet.view === 'flow' ? (
      <FlowPicker
        serverId={serverId}
        onClose={closeFlowSheet}
        onStart={(flow, idempotencyKey) => startFlow(flowSheet, flow, idempotencyKey)}
      />
    ) : (
      <UnfinishedSessions serverId={serverId} folder={flowSheet} onClose={closeFlowSheet} onOpen={openSession} />
    )
  }

  const onPinError = useCallback((err: Error) => Alert.alert(t('nav.pinFailed'), err.message), [t])
  const togglePinCurrent = useCallback(() => {
    if (currentPinned) unpinDir.mutate(currentPinned.path, { onError: onPinError })
    else pinDir.mutate(currentPath, { onError: onPinError })
  }, [currentPinned, currentPath, pinDir, unpinDir, onPinError])
  const unpinOne = useCallback(
    (dir: Pick<PinnedDirEntry, 'path'>) => unpinDir.mutate(dir.path, { onError: onPinError }),
    [unpinDir, onPinError],
  )

  const renderItem = useCallback(
    ({ item, index }: { item: BrowseRow; index: number }) => {
      // Files are view-only: a plain row with no press handler and no chevron.
      if (item.kind === 'file') {
        return (
          <View style={styles.row} testID={`browse-file-${item.name}`}>
            <File size={20} color={theme.text.secondary} style={styles.rowIcon} />
            <Text style={[styles.dirName, styles.fileName, ltrContentStyle]} numberOfLines={1}>
              {item.name}
            </Text>
          </View>
        )
      }
      const childPath = currentPath ? `${currentPath}/${item.name}` : item.name
      return (
        <TouchableOpacity
          style={styles.row}
          onPress={() => {
            navigateTo(childPath)
          }}
          testID={index === 0 ? "browse-first-directory" : undefined}
        >
          <Folder size={20} color={theme.text.accent} weight="fill" style={styles.rowIcon} />
          <Text style={[styles.dirName, ltrContentStyle]} numberOfLines={1}>
            {item.name}
          </Text>
          <CaretRight size={16} color={theme.text.secondary} />
        </TouchableOpacity>
      )
    },
    [currentPath, navigateTo, styles, theme],
  )

  // Directories first (navigable), then files (view-only). Both arrive
  // server-sorted; older servers omit `files`, so it coalesces to empty.
  const rows = useMemo<BrowseRow[]>(() => {
    const dirs = (data?.directories ?? []).map((d) => ({ kind: 'dir' as const, name: d.name }))
    const files = (data?.files ?? []).map((f) => ({ kind: 'file' as const, name: f.name }))
    return [...dirs, ...files]
  }, [data])

  const isBrowseNotConfigured = isError && (
    (error instanceof NetworkError && error.code === 'BROWSE_ROOT_NOT_SET') ||
    error?.message?.includes('not configured')
  )
  const pinnedToggleLabel = isPinnedOpen ? t('nav.hidePinnedDirs') : t('nav.showPinnedDirs')
  const pinCurrentLabel = currentPinned ? t('nav.unpinFolder') : t('nav.pinFolder')
  const pinBusy = pinDir.isPending || unpinDir.isPending
  const recentsToggleLabel = isRecentsOpen ? t('nav.hideRecentDirs') : t('nav.showRecentDirs')
  // Every control on this screen talks to the same server, so a failed listing
  // or an unreachable server makes all of them dead ends. Only closing — the
  // swipe-back gesture and the new-folder Cancel — stays live.
  const actionsDisabled = isError || serverUnreachable
  const unableToLoadSubtitle =
    error instanceof Error && error.message ? error.message : t('error.unknownError')

  const hasFolderActions = multiDirSupported || (pinned.supported && pinned.dirs.length > 0) || recentDirs.length > 0
  // Unpinning the last folder can remove the menu's only action.
  if (folderMenuOpen && !hasFolderActions) {
    setFolderMenuOpen(false)
    setShowAllPinned(false)
  }
  const directoryLists = folderMenuOpen ? (
    <>
      {/* Pinned folders accordion (servers that report pinnedDirs, once something is pinned) */}
      {pinned.supported && pinned.dirs.length > 0 ? (
        <View style={styles.recents}>
          <TouchableOpacity
            style={[styles.recentsHeader, isGlass && styles.recentsHeaderGlass, actionsDisabled && styles.actionDisabled]}
            onPress={() => setPinnedOpen(!isPinnedOpen)}
            disabled={actionsDisabled}
            accessibilityRole="button"
            accessibilityLabel={pinnedToggleLabel}
          >
            <GlassFill />
            <Text style={[styles.recentsHeaderText, copyStyle]}>
              {t('nav.pinnedDirs', { total: pinned.dirs.length })}
            </Text>
            {isPinnedOpen ? (
              <CaretDown size={14} color={theme.text.secondary} weight="bold" />
            ) : (
              <CaretRight size={14} color={theme.text.secondary} weight="bold" />
            )}
          </TouchableOpacity>
          {isPinnedOpen ? (
            <ScrollView
              style={{ maxHeight: accordionMaxHeight }}
              contentContainerStyle={styles.recentsList}
              nestedScrollEnabled
              testID="pinned-dirs-list"
            >
              {previewPinnedDirs.map((dir) => (
                <View key={dir.path} style={[styles.recentRow, actionsDisabled && styles.actionDisabled]}>
                  <TouchableOpacity
                    style={styles.pinnedStart}
                    onPress={() => handleStartFromRecent(dir)}
                    disabled={isStarting || actionsDisabled}
                    testID={`pinned-dir-${dir.path}`}
                  >
                    <PushPin size={18} color={theme.text.secondary} weight="fill" />
                    <View style={styles.recentTextWrap}>
                      <Text style={[styles.recentName, ltrContentStyle]} numberOfLines={1}>
                        {dir.name}
                      </Text>
                      <Text style={[styles.recentPath, ltrContentStyle]} numberOfLines={1}>
                        {dir.path}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => unpinOne(dir)}
                    disabled={actionsDisabled || pinBusy}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t('nav.unpinDirectory', { name: dir.name })}
                    testID={`unpin-dir-${dir.path}`}
                  >
                    <PushPinSlash size={18} color={theme.text.secondary} />
                  </TouchableOpacity>
                </View>
              ))}
              {hasMorePinned ? (
                <TouchableOpacity
                  style={[styles.displayAllBtn, actionsDisabled && styles.actionDisabled]}
                  onPress={() => setShowAllPinned(true)}
                  disabled={actionsDisabled}
                  accessibilityRole="button"
                  testID="pinned-dirs-display-all"
                >
                  <Text style={[styles.displayAllText, copyStyle]}>{t('nav.displayAll')}</Text>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {/* Recent directories accordion (only when this server has prior sessions) */}
      {recentDirs.length > 0 ? (
        <View style={styles.recents}>
          <TouchableOpacity
            style={[styles.recentsHeader, isGlass && styles.recentsHeaderGlass, actionsDisabled && styles.actionDisabled]}
            onPress={() => setRecentsOpen(!isRecentsOpen)}
            disabled={actionsDisabled}
            accessibilityRole="button"
            accessibilityLabel={recentsToggleLabel}
          >
            <GlassFill />
            <Text style={[styles.recentsHeaderText, copyStyle]}>
              {t('nav.recentDirs', { total: recentDirs.length })}
            </Text>
            {isRecentsOpen ? (
              <CaretDown size={14} color={theme.text.secondary} weight="bold" />
            ) : (
              <CaretRight size={14} color={theme.text.secondary} weight="bold" />
            )}
          </TouchableOpacity>
          {isRecentsOpen ? (
            <ScrollView
              style={{ maxHeight: accordionMaxHeight }}
              contentContainerStyle={styles.recentsList}
              nestedScrollEnabled
              testID="recent-dirs-list"
            >
              {previewRecentDirs.map((dir) => (
                <View key={dir.path} style={[styles.recentRow, actionsDisabled && styles.actionDisabled]}>
                  <TouchableOpacity
                    style={styles.pinnedStart}
                    onPress={() => handleStartFromRecent(dir)}
                    disabled={isStarting || actionsDisabled}
                    testID={`recent-dir-preview-${dir.path}`}
                  >
                    <ClockCounterClockwise size={18} color={theme.text.secondary} />
                    <View style={styles.recentTextWrap}>
                      <Text style={[styles.recentName, ltrContentStyle]} numberOfLines={1}>
                        {dir.name}
                      </Text>
                      <Text style={[styles.recentPath, ltrContentStyle]} numberOfLines={1}>
                        {dir.path}
                      </Text>
                    </View>
                    {flowsOffered ? null : <CaretRight size={16} color={theme.text.secondary} />}
                  </TouchableOpacity>
                  {flowsOffered ? (
                    <ResumeDirButton dir={dir} onPress={openUnfinished} disabled={isStarting || actionsDisabled} />
                  ) : null}
                </View>
              ))}
              {hasMoreRecents ? (
                <TouchableOpacity
                  style={[styles.displayAllBtn, actionsDisabled && styles.actionDisabled]}
                  onPress={() => setShowAllRecents(true)}
                  disabled={actionsDisabled}
                  accessibilityRole="button"
                  testID="recent-dirs-display-all"
                >
                  <Text style={[styles.displayAllText, copyStyle]}>{t('nav.displayAll')}</Text>
                </TouchableOpacity>
              ) : null}
            </ScrollView>
          ) : null}
        </View>
      ) : null}
    </>
  ) : null

  return (
    <GestureDetector gesture={swipeBack}>
    <SafeAreaView style={styles.container} edges={['bottom']} testID="browse-screen">
      {/* Breadcrumbs */}
      <View style={[styles.breadcrumbs, ltrContentStyle]} testID={`browse-cwd-${currentPath || '~'}`}>
        <TouchableOpacity onPress={() => navigateToBreadcrumb(-1)} disabled={actionsDisabled}>
          <Text style={[styles.crumb, currentPath === '' && styles.crumbActive, actionsDisabled && styles.actionDisabled]}>~</Text>
        </TouchableOpacity>
        {breadcrumbs.map((segment, i) => (
          <React.Fragment key={i}>
            <Text style={styles.crumbSeparator}>/</Text>
            <TouchableOpacity onPress={() => navigateToBreadcrumb(i)} disabled={actionsDisabled}>
              <Text style={[styles.crumb, i === breadcrumbs.length - 1 && styles.crumbActive, actionsDisabled && styles.actionDisabled]}>
                {segment}
              </Text>
            </TouchableOpacity>
          </React.Fragment>
        ))}
        {pinned.supported ? (
          <TouchableOpacity
            style={[styles.pinToggle, actionsDisabled && styles.actionDisabled]}
            onPress={togglePinCurrent}
            disabled={actionsDisabled || pinBusy}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={pinCurrentLabel}
            testID="browse-pin-toggle"
          >
            <PushPin size={18} color={theme.text.accent} weight={currentPinned ? 'fill' : 'regular'} />
          </TouchableOpacity>
        ) : null}
      </View>

      {!showNewFolder ? (
        providerHealthLoading ? (
          <View style={styles.providerSelector}>
          {/*
            Until the health answer arrives we do not know whether a provider
            can start a session, and `available === false` cannot express that:
            an undefined `health` reads as "not unavailable", so the buttons
            used to paint fully enabled and then grey out once the answer
            landed. They render outside the directory list's `isLoading`
            branch, so they paint before either request resolves — folding this
            into the browse payload would only re-time it to the slower of the
            two. Skeleton them the same way the list beside them is skeletoned,
            and assert nothing until there is something to assert.
          */}
            {PROVIDER_NAMES.map((provider) => (
              <View
                key={provider}
                style={styles.providerOptionSkeleton}
                testID={`start-provider-skeleton-${provider}`}
              >
                <SkeletonBox height={40} borderRadius={radius.md} />
              </View>
            ))}
          </View>
        ) : (
          <ProviderSelector
            selected={selectedProvider}
            onSelect={setSelectedProvider}
            disabled={actionsDisabled}
            options={providerOptions}
          />
        )
      ) : null}

      {/* Directory list */}
      <View style={styles.listContainer}>
        {isLoading ? (
          <View style={styles.skeletons}>
            {Array.from({ length: 6 }).map((_, i) => (
              <SkeletonBox key={i} height={44} style={{ marginBottom: spacing.sm }} />
            ))}
          </View>
        ) : isBrowseNotConfigured ? (
          <EmptyState
            title={t('error.notConfiguredTitle')}
            subtitle={t('error.notConfiguredSubtitle')}
          />
        ) : isError ? (
          // Bug 23 — surface the actual failure (server name, status code,
          // or network error) instead of the misleading generic
          // "server unreachable" copy, which also fires when the request
          // was routed to the wrong server.
          <EmptyState
            title={t('error.unableToLoadTitle')}
            subtitle={unableToLoadSubtitle}
            action={{ label: t('common:button.retry'), onPress: () => void refetch() }}
          />
        ) : rows.length === 0 ? (
          <EmptyState title={t('error.emptyTitle')} subtitle={t('error.emptySubtitle')} />
        ) : (
          <FlashList
            data={rows}
            renderItem={renderItem}
            keyExtractor={(item) => `${item.kind}:${item.name}`}
          />
        )}
      </View>

      {/* Footer: toggles between normal mode and new-folder mode */}
      {showNewFolder ? (
        <View style={[styles.footer, keyboardHeight > 0 && { paddingBottom: keyboardHeight }]}>
          <TouchableOpacity
            style={styles.newFolderToggle}
            onPress={() => setShowNewFolder(false)}
          >
            <Text style={styles.newFolderToggleText}>{t('common:button.cancel')}</Text>
          </TouchableOpacity>
          <TextInput
            style={[styles.newFolderInput, copyStyle, { flex: 1 }]}
            value={newFolderName}
            onChangeText={setNewFolderName}
            placeholder={t('nav.newFolderPlaceholder')}
            placeholderTextColor={theme.text.secondary}
            autoFocus
            onSubmitEditing={handleCreateFolder}
          />
          <TouchableOpacity
            style={[styles.newFolderBtn, isGlass && styles.cardGlass, actionsDisabled && styles.actionDisabled]}
            onPress={handleCreateFolder}
            disabled={actionsDisabled}
          >
            <GlassFill />
            {createDir.isPending ? (
              <ActivityIndicator size="small" color={theme.text.accent} />
            ) : (
              <Text style={styles.newFolderBtnText}>{t('nav.create')}</Text>
            )}
          </TouchableOpacity>
        </View>
      ) : (
        <>
        {showProviderNotes ? (
          <View style={styles.providerWarning} testID="browse-provider-warning">
            {selectedUnavailable ? (
              <Text style={styles.providerWarningText}>{t('provider.unavailable')}</Text>
            ) : null}
            {selectedWarnings.map((w) => {
              let warningLabel = t('provider.warning.version_unverified')
              if (w.code === 'provider_not_found') warningLabel = t('provider.warning.provider_not_found')
              else if (w.code === 'version_undetectable') {
                warningLabel = t('provider.warning.version_undetectable')
              }
              return (
                <Text key={w.code} style={styles.providerWarningText}>
                  {warningLabel}
                </Text>
              )
            })}
            {selectedHealth && !selectedHealth.capabilities.liveControl ? (
              <Text style={styles.providerWarningText}>{t('provider.externalOnly')}</Text>
            ) : null}
          </View>
        ) : null}
        <View style={styles.folderActions}>
          <TouchableOpacity
            style={[styles.iconButton, actionsDisabled && styles.actionDisabled]}
            onPress={() => setShowNewFolder(true)}
            disabled={actionsDisabled}
            accessibilityRole="button"
            accessibilityLabel={t('nav.newFolder')}
            testID="browse-new-folder"
          >
            <FolderPlus size={24} color={theme.text.accent} />
          </TouchableOpacity>
          {hasFolderActions ? (
            <TouchableOpacity
              style={[styles.iconButton, actionsDisabled && styles.actionDisabled]}
              onPress={() => setFolderMenuOpen(true)}
              disabled={actionsDisabled || isStarting}
              accessibilityRole="button"
              accessibilityLabel={t('common:button.moreOptions')}
              accessibilityState={{ expanded: folderMenuOpen }}
              testID="browse-folder-menu"
            >
              {multiDirSupported && extraPaths.length > 0 ? (
                <Text style={[styles.selectionCount, copyStyle]}>
                  {t('nav.extraDirsTitle', { selected: extraPaths.length, max: MAX_ADDITIONAL_PATHS })}
                </Text>
              ) : null}
              <DotsThree size={26} weight="bold" color={theme.text.accent} />
            </TouchableOpacity>
          ) : null}
        </View>
        <View style={styles.footer}>
          <TouchableOpacity
            style={[
              styles.startBtn,
              (isStarting || selectedUnavailable || actionsDisabled) && styles.startBtnDisabled,
            ]}
            onPress={handleStartSession}
            disabled={isStarting || selectedUnavailable || actionsDisabled}
            accessibilityRole="button"
            accessibilityLabel={t('nav.startSession')}
            testID="browse-start-session"
          >
            {isStarting ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <>
                <Play size={18} weight="fill" color={theme.text.onAccent} />
                <Text style={styles.startBtnText}>{t('sessions:nameSession.start')}</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
        </>
      )}
      <Modal visible={folderMenuOpen} transparent onRequestClose={() => setFolderMenuOpen(false)}>
        <SafeAreaView
          style={[styles.menuOverlay, frameInset, frameInset && { paddingBottom: WEB_FRAME_GUTTER }, layoutDirectionStyle(direction)]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={t('common:button.close')}
            onPress={() => setFolderMenuOpen(false)}
            testID="browse-folder-menu-dismiss"
          />
          <View style={styles.menu} testID="browse-folder-menu-content">
            {multiDirSupported ? (
              <View style={styles.menuTray}>
                <SelectedDirsTray
                  paths={extraPaths}
                  canAdd={canAddAdditionalPath(extraPaths, currentPath)}
                  disabled={actionsDisabled || isStarting}
                  onAdd={() => {
                    setExtraPaths((list) => addAdditionalPath(list, currentPath))
                    setFolderMenuOpen(false)
                  }}
                  onRemove={(path) => setExtraPaths((list) => list.filter((p) => p !== path))}
                />
              </View>
            ) : null}
            <ScrollView style={styles.menuLists}>{directoryLists}</ScrollView>
          </View>
        </SafeAreaView>
        {/* On iOS each sheet must be presented from inside the modal that opened it. */}
        <RecentDirsModal
          visible={showAllPinned}
          dirs={pinned.dirs}
          title={t('nav.allPinnedDirs')}
          onClose={() => setShowAllPinned(false)}
          onSelect={handleStartFromRecent}
          onUnpin={unpinOne}
          disabled={isStarting || actionsDisabled || pinBusy}
        >
          {showAllPinned ? renderFlowSheet() : null}
        </RecentDirsModal>
        <RecentDirsModal
          visible={showAllRecents}
          dirs={recentDirs}
          onClose={() => setShowAllRecents(false)}
          onSelect={handleStartFromRecent}
          disabled={isStarting || actionsDisabled}
          onResume={flowsOffered ? openUnfinished : undefined}
        >
          {showAllRecents ? renderFlowSheet() : null}
        </RecentDirsModal>
        {folderMenuOpen && !showAllPinned && !showAllRecents ? renderFlowSheet() : null}
      </Modal>
      {folderMenuOpen ? null : renderFlowSheet()}
      {isBrowseSlow ? <BrowseSlowBanner onAbort={() => router.back()} /> : null}
    </SafeAreaView>
    </GestureDetector>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.bg.primary,
  },
  breadcrumbs: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  crumb: {
    color: theme.text.accent,
    fontSize: font.sm,
  },
  actionDisabled: {
    opacity: 0.4,
  },
  crumbActive: {
    color: theme.text.primary,
    fontWeight: '600',
  },
  crumbSeparator: {
    color: theme.text.secondary,
    fontSize: font.sm,
  },
  listContainer: {
    flex: 1,
    // Keep loading skeletons from painting behind the footer.
    overflow: 'hidden',
  },
  folderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.border,
  },
  iconButton: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    gap: spacing.sm,
  },
  selectionCount: {
    flexShrink: 1,
    fontSize: font.sm,
    color: theme.text.secondary,
  },
  menuOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  menu: {
    width: '92%',
    maxWidth: 420,
    maxHeight: '70%',
    marginEnd: spacing.lg,
    marginBottom: MIN_TOUCH_TARGET + spacing.xl + spacing.md,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: theme.bg.primary,
  },
  menuTray: {
    paddingTop: spacing.md,
  },
  menuLists: {
    flexGrow: 0,
  },
  recents: {
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  recentsHeader: {
    minHeight: MIN_TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: theme.bg.secondary,
    overflow: 'hidden',
  },
  recentsHeaderGlass: {
    backgroundColor: 'transparent',
  },
  recentsHeaderText: {
    color: theme.text.secondary,
    fontSize: font.xs,
    fontWeight: '600',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  recentsList: {
    paddingVertical: spacing.xs,
  },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  pinToggle: {
    marginStart: 'auto',
    paddingStart: spacing.sm,
  },
  pinnedStart: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  recentTextWrap: {
    flex: 1,
    marginStart: spacing.md,
  },
  recentName: {
    color: theme.text.primary,
    fontSize: font.base,
  },
  recentPath: {
    color: theme.text.secondary,
    fontSize: font.xs,
    marginTop: 2,
  },
  displayAllBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    alignItems: 'center',
  },
  displayAllText: {
    color: theme.text.accent,
    fontSize: font.sm,
    fontWeight: '600',
  },
  skeletons: {
    padding: spacing.lg,
  },
  providerSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  providerOptionSkeleton: {
    flex: 1,
  },
  providerWarning: {
    marginHorizontal: spacing.xl,
    marginBottom: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.bg.secondary,
    gap: 4,
  },
  providerWarningText: {
    color: theme.text.warning,
    fontSize: font.xs,
    lineHeight: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  rowIcon: {
    marginEnd: spacing.md,
  },
  dirName: {
    flex: 1,
    color: theme.text.primary,
    fontSize: font.base,
  },
  fileName: {
    color: theme.text.secondary,
  },
  newFolderInput: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: theme.bg.card,
    paddingHorizontal: spacing.md,
    color: theme.text.primary,
    fontSize: font.base,
  },
  newFolderBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: theme.bg.card,
    height: 40,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  cardGlass: {
    backgroundColor: 'transparent',
  },
  newFolderBtnText: {
    color: theme.text.accent,
    fontSize: font.sm,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  newFolderToggle: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  newFolderToggleText: {
    color: theme.text.accent,
    fontSize: font.sm,
  },
  startBtn: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: MIN_TOUCH_TARGET,
    backgroundColor: theme.text.accent,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  startBtnDisabled: {
    opacity: 0.6,
  },
  startBtnText: {
    color: theme.text.onAccent,
    fontSize: font.base,
    fontWeight: '600',
  },
})}
