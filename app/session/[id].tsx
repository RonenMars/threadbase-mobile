import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  AppState,
} from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter, useNavigation, useFocusEffect, useIsFocused } from 'expo-router'
import type { Href } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { ArrowsClockwise, ArrowUUpLeft, CopySimple, HourglassMedium, InfoIcon, Lightning, PencilSimple, Power, Sparkle, Star, StopCircle, GitDiff, TerminalWindow, Trash, Warning } from 'phosphor-react-native'
import { SessionStatusBadge } from '@/components/sessions/SessionStatusBadge'
import { ProviderMark } from '@/components/sessions/shared/ProviderMark'
import { deriveSessionPresentation, failureTitleKind, historyConversationIdFor } from '@/lib/sessionPresentation'
import { useSessionDetail } from '@/hooks/useSession'
import { useSessionActions } from '@/hooks/useSessionActions'
import { useActiveQuestion } from '@/hooks/useActiveQuestion'
import { useTerminalStream } from '@/hooks/useTerminalStream'
import { setViewedSession } from '@/services/push'
import { wsManager } from '@/services/ws-client'
import { useQueryRecoveryStore } from '@/stores/query-recovery'
import { useServersStore } from '@/stores/servers'
import { isTerminalSession } from '@/utils/terminalSession'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { InfoModal } from '@/components/shared/InfoModal'
import { ScreenHeader } from '@/components/shared/ScreenHeader'
import { HeaderOverflowMenu, type HeaderOverflowMenuItem } from '@/components/shared/HeaderOverflowMenu'
import { StatusPill } from '@/components/alerts/StatusPill'
import { useAlertListSync } from '@/hooks/useAlertSync'
import { useArbitratedAlerts } from '@/hooks/useArbitratedAlerts'
import { useProviderHealth } from '@/hooks/useProviderHealth'
import { CLAUDE_CODE_PROVIDER } from '@/constants/providers'
import { findProviderHealth } from '@/types/provider-health'
import { useOpenStatusSurface } from '@/hooks/useOpenStatusSurface'
import { globalSurface } from '@/lib/alertArbitration'
import type { AlertInput } from '@/stores/alerts'
import { SessionDetailSlowBanner } from '@/components/sessions/SessionDetailSlowBanner'
import { ExternalSessionBanner } from '@/components/sessions/ExternalSessionBanner'
import { ExternalSessionNotifyToggle } from '@/components/sessions/ExternalSessionNotifyToggle'
import { useWsStatus } from '@/hooks/useWsStatus'
import { useWsReconnectAttempt } from '@/hooks/useWsReconnectAttempt'
import { queryCause } from '@/types/alerts'
import { NameSessionModal } from '@/components/sessions/NameSessionModal'
import { ModelEffortSheet } from '@/components/sessions/ModelEffortSheet'
import { canSetModelEffort } from '@/lib/modelEffortSupport'
import { LeaveSessionModal } from '@/components/sessions/LeaveSessionModal'
import { LeaveNotice } from '@/components/sessions/LeaveNotice'
import { EndSessionDialogs } from '@/components/sessions/EndSessionDialogs'
import { HandoffDialog } from '@/components/sessions/HandoffDialog'
import { EndSessionStatus } from '@/components/sessions/EndSessionStatus'
import { getProviderLabel } from '@/components/sessions/providerLabel'
import { useEndSession } from '@/hooks/useEndSession'
import { useDetachedDialog, useDialog } from '@/hooks/useDialog'
import { hostPressureServerName } from '@/utils/hostPressureCopy'
import { useLoadingStateStore } from '@/stores/loading-state'
import { useNavLockStore } from '@/stores/navLock'
import { useLiveInstanceCount } from '@/lib/openTrace'
import { rememberFocusedPath } from '@/lib/openLiveSurface'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { useRenameSession } from '@/hooks/useSessionName'
import { MatrixRain } from '@/components/terminal/MatrixRain'
import { useQuickAccessStore, buildFavoriteId } from '@/stores/quickAccess'
import { useSettingsStore } from '@/stores/settings'
import { MultiAgentConversationView } from '@/components/conversation/MultiAgentConversationView'
import { LiveConversationView } from '@/components/conversation/LiveConversationView'
import { SubagentSection } from '@/components/conversation/SubagentSection'
import { TerminalView } from '@/components/terminal/TerminalView'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { clientLog } from '@/lib/clientLog'
import { buildSharedInfoFields, sessionInfoSubject } from '@/lib/infoFields'
import { sessionAdditionalPaths } from '@/lib/additionalPaths'
import { useSessionLeaveGuard } from '@/hooks/useSessionLeaveGuard'
import {
  hardReloadSession,
  evictStaleSessionFavorite,
  rehydrateSessionAfterReconnect,
  removeSessionFromEagerCache,
} from '@/lib/sessionLifecycle'
import { NetworkError, NotFoundError } from '@/services/api-client'
import { preferRawTerminal } from '@/lib/renderConfidence'
import { collapseWrappedUserLines } from '@/lib/collapseWrappedUserLines'
import { stripAnsi } from '@/utils/stripAnsi'
import { ReviewSheet } from '@/components/review/ReviewSheet'
import { SESSION_HISTORY_MAX_BYTES } from '@/constants/sessionHistory'
import { useConversation } from '@/hooks/useConversations'
import { RemoteKeyboardControls } from '@/components/sessions/RemoteKeyboardControls'
import { lendComposerFocus, returnComposerFocus } from '@/hooks/useComposerFocus'

const PENDING_PHRASES = [
  "Claude is putting on its thinking cap…",
  "Warming up the neurons…",
  "Asking the universe for permission…",
  "Summoning inspiration from the void…",
  "Untangling some very tangled thoughts…",
  "Brewing context from scratch…",
  "Teaching bytes to dream in code…",
  "Convincing the electrons to cooperate…",
]

/** Show reconnecting UI once the second WS reconnect has been scheduled. */
const WS_RECONNECT_LOADER_ATTEMPT = 2
/** After the loader appears, escalate to an error alert if still down. */
const WS_RECONNECT_ESCALATE_MS = 15_000
// Max time the waking-up overlay waits on a first terminal_output before it
// gives up and renders the terminal underneath (see wakeTimedOut).
const WAKING_UP_WS_TIMEOUT_MS = 8_000
// The waking-up overlay clears only when a WS session_update pushes
// status → waiting_input (or terminal_output starts). There is no polling
// backstop on the session query, so a dropped/stranded session_update leaves
// the overlay stuck indefinitely. After this long still waking, re-pull the
// authoritative session status over HTTP so the overlay always resolves.
const WAKING_UP_BACKSTOP_MS = 15_000

// The server's own ready-wait window (see tb-streamer START_READY_TIMEOUT_MS)
// — the progress bar animates toward this. After STUCK_AFTER_MS with neither
// session_ready nor a ptyAttached session_update, the process is confirmed
// running but never reached its interactive prompt: offer to watch it live
// instead of leaving the user on an indefinite spinner.
const PENDING_PROGRESS_WINDOW_MS = 10_000
const STUCK_AFTER_MS = 20_000
// The global slow-query flag waits 60 s; a blank screen needs an exit sooner.
const DETAIL_CANCEL_AFTER_MS = 6_000

const RAW_KEY_BYTES: Record<'escape' | 'up' | 'down' | 'left' | 'right' | 'tab' | 'shift_tab' | 'enter', string> = {
  escape: '\x1b',
  up: '\x1b[A',
  down: '\x1b[B',
  left: '\x1b[D',
  right: '\x1b[C',
  tab: '\t',
  shift_tab: '\x1b[Z',
  enter: '\r',
}

function getHandoffFailedMessage(code: string | undefined, t: TFunction<'sessions'>): string {
  switch (code) {
    case 'HANDOFF_LAUNCH_FAILED':
      return t('handoff.launchFailed')
    case 'HANDOFF_KILL_TIMEOUT':
      return t('handoff.killTimeout')
    case 'NOTHING_TO_RESUME':
      return t('handoff.nothingToResume')
    case 'TMUX_UNAVAILABLE':
      return t('handoff.tmuxUnavailable')
    case 'TERMINAL_UNAVAILABLE':
      return t('handoff.terminalUnavailable')
    default:
      return t('handoff.failed')
  }
}

function PendingSessionScreen({
  serverId,
  pendingId,
  expectExactId = false,
}: {
  serverId: string
  pendingId: string
  /** When true (browse `starting=1`), only accept ready/update for this id. */
  expectExactId?: boolean
}) {
  const router = useRouter()
  const isFocused = useIsFocused()
  const isFocusedRef = useRef(isFocused)
  const deferredReadyRef = useRef<Href | null>(null)
  useEffect(() => {
    isFocusedRef.current = isFocused
  }, [isFocused])
  const { t } = useTranslation(['terminal', 'common'])
  const theme = useTheme()
  const pendingStyles = makePendingStyles(theme)
  const [phraseIdx, setPhraseIdx] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [stuck, setStuck] = useState(false)
  const [waitNonce, setWaitNonce] = useState(0)
  // Synchronously invalidate in-flight ticks from the previous wait window.
  // Fake-timer tests (and rare real races) can flush an old interval after
  // "Wait more" sets stuck=false but before the effect cleanup runs.
  const waitEpochRef = useRef(0)
  // pendingId is `pending_<realSessionId>` (see navigateToNewSession) — strip
  // the prefix to get the id the server/stop-session API actually knows.
  const realSessionId = pendingId.replace(/^pending_/, '')
  const { stopSession } = useSessionActions(serverId, realSessionId)

  useEffect(() => {
    const timer = setInterval(() => {
      setPhraseIdx((i) => (i + 1) % PENDING_PHRASES.length)
    }, 2500)
    return () => clearInterval(timer)
  }, [])

  // Bumping waitNonce (via "Wait more") re-arms this timer from a fresh
  // baseline. The press handler resets elapsed/stuck (not this effect) so the
  // reset stays out of the effect body — react-hooks/set-state-in-effect — and
  // waitEpochRef drops any stale tick that would re-flip `stuck`.
  useEffect(() => {
    const epoch = waitEpochRef.current
    const startedAt = Date.now()
    const timer = setInterval(() => {
      if (waitEpochRef.current !== epoch) return
      const elapsed = Date.now() - startedAt
      setElapsedMs(elapsed)
      if (elapsed >= STUCK_AFTER_MS) setStuck(true)
    }, 250)
    return () => clearInterval(timer)
  }, [waitNonce])

  const handleWaitMore = () => {
    waitEpochRef.current += 1
    setElapsedMs(0)
    setStuck(false)
    setWaitNonce((n) => n + 1)
  }

  useEffect(() => {
    const client = wsManager.getClient(serverId)
    if (!client) {
      clientLog.info('session.pending', 'no WS client — cannot listen for ready', { serverId, pendingId })
      return
    }

    const goReady = (sessionId: string, via: string) => {
      const target: Href = `/session/${sessionId}?server=${serverId}`
      clientLog.info('session.pending', 'ready — replace to session', { sessionId, via, target })
      if (!isFocusedRef.current) {
        deferredReadyRef.current = target
        return
      }
      router.replace(target)
    }

    // Primary: session_ready is an explicit signal from new streamers
    const unsubReady = client.on('session_ready', (msg) => {
      if (msg.type !== 'session_ready') return
      if (expectExactId && msg.session.id !== pendingId) {
        clientLog.info('session.pending', 'session_ready ignored (exact-id mismatch)', {
          msgSessionId: msg.session.id,
          pendingId,
        })
        return
      }
      goReady(msg.session.id, 'session_ready')
    })

    // Fallback: older streamers emit session_update with ptyAttached: true instead
    const unsubUpdate = client.on('session_update', (msg) => {
      if (msg.type !== 'session_update') return
      const s = msg.session
      if (!s?.ptyAttached) return
      if (expectExactId) {
        if (s.id !== pendingId) {
          return
        }
      } else if (s.id.startsWith('pending_')) {
        return
      }
      goReady(s.id, 'session_update:ptyAttached')
    })

    return () => {
      unsubReady()
      unsubUpdate()
    }
  }, [serverId, router, pendingId, expectExactId])

  useEffect(() => {
    if (!isFocused || !deferredReadyRef.current) return
    const target = deferredReadyRef.current
    deferredReadyRef.current = null
    router.replace(target)
  }, [isFocused, router])

  if (stuck) {
    return (
      <SafeAreaView style={pendingStyles.container} edges={['bottom']}>
        <View style={pendingStyles.content}>
          <Text style={pendingStyles.title}>{t('terminal:status.stuckTitle')}</Text>
          <Text style={pendingStyles.phrase}>{t('terminal:status.stuckBody')}</Text>
        </View>
        <View style={[pendingStyles.footer, pendingStyles.stuckActions]}>
          <TouchableOpacity
            style={pendingStyles.waitButton}
            onPress={handleWaitMore}
          >
            <Text style={pendingStyles.waitText}>{t('terminal:status.waitMore')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={pendingStyles.viewConsoleButton}
            onPress={() => router.replace(`/session/${realSessionId}?server=${serverId}`)}
          >
            <Text style={pendingStyles.viewConsoleText}>{t('terminal:status.viewConsole')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={pendingStyles.cancelButton}
            disabled={stopSession.isPending}
            onPress={() => {
              stopSession.mutate(undefined, { onSuccess: () => router.back() })
            }}
          >
            <Text style={pendingStyles.cancelText}>{t('terminal:action.terminate')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={pendingStyles.container} edges={['bottom']}>
      <View style={pendingStyles.content}>
        <ActivityIndicator size="large" color={theme.text.accent} style={pendingStyles.spinner} />
        <Text style={pendingStyles.title}>{t('terminal:status.starting')}</Text>
        <View style={pendingStyles.progressTrack}>
          <ProgressBar loaded={elapsedMs} total={PENDING_PROGRESS_WINDOW_MS} />
        </View>
        <Text style={pendingStyles.phrase}>{PENDING_PHRASES[phraseIdx]}</Text>
      </View>
      <View style={pendingStyles.footer}>
        <TouchableOpacity style={pendingStyles.cancelButton} onPress={() => router.back()}>
          <Text style={pendingStyles.cancelText}>{t('common:button.cancel')}</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  )
}

function makePendingStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.bg.primary },
    content: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.lg, gap: spacing.md },
    spinner: { marginBottom: spacing.md },
    title: { color: theme.text.primary, fontSize: font.lg, fontWeight: '600', textAlign: 'center' },
    phrase: { color: theme.text.secondary, fontSize: font.base, textAlign: 'center', lineHeight: 24 },
    progressTrack: { width: '100%', maxWidth: 240 },
    footer: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
    stuckActions: { gap: spacing.sm },
    cancelButton: {
      borderWidth: 1,
      borderColor: theme.text.danger,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      alignItems: 'center',
    },
    cancelText: { color: theme.text.danger, fontSize: font.base, fontWeight: '500' },
    waitButton: {
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      alignItems: 'center',
    },
    waitText: { color: theme.text.primary, fontSize: font.base, fontWeight: '500' },
    viewConsoleButton: {
      backgroundColor: theme.text.accent,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      alignItems: 'center',
    },
    viewConsoleText: { color: theme.bg.primary, fontSize: font.base, fontWeight: '600' },
  })
}

function DiscoveredSessionScreen({
  serverId,
  sessionId,
}: {
  serverId: string
  sessionId: string
}) {
  const { t } = useTranslation(['terminal', 'common'])
  const router = useRouter()
  const theme = useTheme()
  const discStyles = makeDiscStyles(theme)
  const { adoptSession } = useSessionActions(serverId, sessionId)
  const dialog = useDialog(JSON.stringify([serverId, sessionId]))

  const handleRestart = () => {
    adoptSession.mutate(undefined, {
      onSuccess: (data) => {
        router.replace(`/session/${data.sessionId}?server=${serverId}`)
      },
      onError: (err) => {
        void dialog.alert({
          title: t('session.restartFailedTitle'),
          message: err instanceof Error ? err.message : t('session.takeOverFailedUnknown'),
        })
      },
    })
  }

  return (
    <SafeAreaView style={discStyles.container} edges={['bottom']}>
      <View style={discStyles.content}>
        <View style={discStyles.warning}>
          {/* eslint-disable-next-line i18next/no-literal-string */}
          <Text style={discStyles.warningTitle}>⚠️ {t('session.alreadyRunningTitle')}</Text>
          <Text style={discStyles.warningBody}>{t('session.alreadyRunningBody')}</Text>
        </View>
        <View style={discStyles.buttons}>
          <TouchableOpacity
            style={[discStyles.btn, discStyles.restartBtn, adoptSession.isPending && discStyles.btnDisabled]}
            onPress={handleRestart}
            disabled={adoptSession.isPending}
          >
            {adoptSession.isPending ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={discStyles.restartBtnText}>{t('session.overtake')}</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={[discStyles.btn, discStyles.backBtn, adoptSession.isPending && discStyles.btnDisabled]}
            onPress={() => router.back()}
            disabled={adoptSession.isPending}
          >
            <Text style={discStyles.backBtnText}>{t('common:button.back')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  )
}

function makeDiscStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.bg.primary },
    content: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.lg,
      gap: spacing.lg,
    },
    warning: {
      backgroundColor: theme.bg.card,
      borderWidth: 1,
      borderColor: theme.text.warning,
      borderRadius: 10,
      padding: spacing.md,
      gap: spacing.sm,
      width: '100%',
    },
    warningTitle: {
      color: theme.text.warning,
      fontSize: font.base,
      fontWeight: '600',
    },
    warningBody: {
      color: theme.text.secondary,
      fontSize: font.sm,
      lineHeight: 20,
    },
    buttons: {
      width: '100%',
      gap: spacing.sm,
      marginTop: spacing.md,
    },
    btn: {
      borderRadius: 10,
      minHeight: 48,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: spacing.lg,
    },
    restartBtn: {
      backgroundColor: theme.text.accent,
    },
    backBtn: {
      backgroundColor: theme.bg.card,
      borderWidth: 1,
      borderColor: theme.border,
    },
    btnDisabled: { opacity: 0.5 },
    restartBtnText: {
      color: theme.text.onAccent,
      fontWeight: '700',
      fontSize: font.base,
    },
    backBtnText: {
      color: theme.text.primary,
      fontWeight: '600',
      fontSize: font.base,
    },
  })
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export default function SessionDetailScreen() {
  useLiveInstanceCount('SessionDetail')
  const { t } = useTranslation(['terminal', 'common', 'sessions', 'conversation', 'browse'])
  // Literal t() calls at the presentation boundary for `failureTitleKind`.
  const sessionFailureTitle = (promptCount: number | undefined): string => {
    switch (failureTitleKind(promptCount)) {
      case 'failedToStart':
        return t('session.failedToStart')
      case 'endedWithError':
        return t('session.endedWithError')
    }
  }
  const theme = useTheme()
  const styles = makeStyles(theme)
  const { id, server, starting } = useLocalSearchParams<{
    id: string
    server?: string
    starting?: string
  }>()
  const router = useRouter()
  const navigation = useNavigation()
  // Web keeps visited screens mounted in the stack; a blurred one stops its count poll.
  const isFocused = useIsFocused()
  // Leaving a session always lands on the homepage, never on whatever screen
  // happens to sit under this one — and it must go through the router rather
  // than a replayed navigation action; see LeaveContinuation in
  // hooks/useSessionLeaveGuard.ts.
  const navigateHome = useCallback(() => router.replace('/'), [router])

  // Fall back to first server if no server param provided (backwards compat)
  const fallbackServerId = useServersStore((s) => s.activeServerIds[0] ?? '')
  const serverId = server || fallbackServerId
  const { sessionView, setSessionView } = useSettingsStore()
  const [forceRawTerminal, setForceRawTerminal] = useState(false)

  useEffect(() => {
    useNavLockStore.getState().clear()
  }, [])

  useFocusEffect(
    useCallback(() => {
      if (id) rememberFocusedPath(`/session/${id}`)
      if (!serverId || !id) return
      setViewedSession({ serverId, sessionId: id })
      return () => setViewedSession(null)
    }, [serverId, id]),
  )

  const isStarting = starting === '1'
  const { data: session, isLoading, error: sessionError } = useSessionDetail(serverId, id)
  // A `starting=1` route whose PTY is already attached is not starting any
  // more: its session_ready fired before we got here, and the pending screen
  // would sit on the spinner waiting for an event that will never come again.
  // Once attached, a later detach (hand off, hold) is an end, not a start.
  const [hasAttached, setHasAttached] = useState(false)
  if (session?.ptyAttached === true && !hasAttached) setHasAttached(true)
  // A multi-agent session never attaches a PTY, so waiting for one would spin forever.
  const multiAgentSessions = useSettingsStore((s) => s.multiAgentSessions)
  const isMultiAgent = multiAgentSessions && session?.multiAgent === true
  const isPending =
    (id?.startsWith('pending_') ?? false) ||
    (isStarting && !isMultiAgent && !hasAttached && session?.ptyAttached !== true)
  useEffect(() => {
    if (!isFocused || !id) return
    rememberFocusedPath(isPending ? `/session/${id}?starting=1` : `/session/${id}`)
  }, [id, isFocused, isPending])
  const isDetailSlowGlobal = useLoadingStateStore((s) => s.slowCounts['session-detail'] > 0)
  const isBlankLoading = isLoading && !session
  const [slowSince, setSlowSince] = useState<string | null>(null)
  useEffect(() => {
    if (!isBlankLoading) return
    const timer = setTimeout(() => setSlowSince(id ?? null), DETAIL_CANCEL_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setSlowSince(null)
    }
  }, [isBlankLoading, id])
  const isDetailSlowLocal = isBlankLoading && slowSince != null && slowSince === id
  const isDetailSlow = isDetailSlowGlobal || isDetailSlowLocal
  const isSessionNotFound = sessionError instanceof NotFoundError

  // When the app returns from background, iOS may have torn down the WS
  // connection without firing onclose, and the streamer may have restarted
  // (deploy, crash-loop) while we were suspended — leaving the on-screen
  // session/terminal frozen at its last cached state. Force a WS reconnect
  // and invalidate the cached queries so the screen rehydrates from server.
  const qc = useQueryClient()
  useEffect(() => {
    if (!serverId || !id || isPending || !isFocused) return
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        wsManager.forceReconnect(serverId)
        const cached = qc.getQueryData<{
          boundConversationId?: string | null
          conversationId?: string | null
        }>(['session', serverId, id])
        rehydrateSessionAfterReconnect(
          qc,
          serverId,
          id,
          cached?.boundConversationId ?? cached?.conversationId,
        )
        return
      }
      // Backgrounding/inactive: proactively (re)arm the server's ~4.5-min grace
      // timer for this session, same as a WS disconnect would. The session keeps
      // running until the timer elapses; only then is the PTY put on hold
      // (SIGINT + screen disposal, history intact), resuming on the next
      // subscribe (the 'active' branch above force-reconnects). Harmless no-op
      // server-side if the session isn't live. iOS suspends JS right after this,
      // so it's best-effort — the WS-disconnect grace timer remains the backstop.
      if (nextState === 'background') {
        wsManager.send(serverId, { type: 'hold_session', sessionId: id })
      }
    })
    return () => sub.remove()
  }, [serverId, id, isPending, isFocused, qc])

  // Stale favorite / hub row → vanished session: evict caches so back-nav
  // cannot reopen the same dead id.
  useEffect(() => {
    if (!isSessionNotFound || !serverId || !id) return
    removeSessionFromEagerCache(qc, serverId, id)
    evictStaleSessionFavorite(serverId, id)
  }, [isSessionNotFound, serverId, id, qc])

  // Connection staleness: a dead WS must not masquerade as a live session.
  // First reconnect stays silent; loader from the second scheduled attempt.
  const wsStatus = useWsStatus(serverId)
  const wsReconnectAttempt = useWsReconnectAttempt(serverId)
  const wsDisconnected = wsStatus !== 'connected'
  const showReconnectLoader =
    wsDisconnected && wsReconnectAttempt >= WS_RECONNECT_LOADER_ATTEMPT
  useEffect(() => {
    if (!showReconnectLoader) return
    useQueryRecoveryStore.getState().setWsReconnectServerId(serverId)
    return () => useQueryRecoveryStore.getState().setWsReconnectServerId(null)
  }, [showReconnectLoader, serverId])
  const [wsEscalated, setWsEscalated] = useState(false)
  useEffect(() => {
    if (!showReconnectLoader) {
      queueMicrotask(() => setWsEscalated(false))
      return
    }
    const timer = setTimeout(() => setWsEscalated(true), WS_RECONNECT_ESCALATE_MS)
    return () => clearTimeout(timer)
  }, [showReconnectLoader])

  const wsEscalatedAlerts = useMemo((): AlertInput[] => {
    if (!wsEscalated || !showReconnectLoader) return []
    return [{
      id: 'ws-reconnect-escalated',
      cause: queryCause('ws-reconnect'),
      level: 'error',
      title: t('common:recovery.wsEscalatedTitle'),
      message: t('common:recovery.wsEscalatedMessage'),
      retryable: true,
      hideCloseButton: true,
    }]
  }, [wsEscalated, showReconnectLoader, t])
  useAlertListSync(wsEscalatedAlerts)

  const [infoVisible, setInfoVisible] = useState(false)
  const [renameSheetVisible, setRenameSheetVisible] = useState(false)
  const [reviewVisible, setReviewVisible] = useState(false)
  const [modelEffortVisible, setModelEffortVisible] = useState(false)

  const sessionFavoriteId = buildFavoriteId(serverId, 'session', id ?? '')
  const isSessionFavorite = useQuickAccessStore((s) => s.favorites.some((f) => f.id === sessionFavoriteId))
  const { pinItem: pinFavorite, unpinItem: unpinFavorite } = useQuickAccessStore()

  const getName = useSessionNamesStore((s) => s.getName)
  const renameSession = useRenameSession(serverId)
  // User rename wins; then the JSONL-derived conversation name; then project name.
  const sessionName = getName(serverId, id) ?? session?.sessionName ?? session?.projectName
  const rawKeysSupported = useServersStore((s) => s.servers?.[serverId]?.serverInfo?.rawKeys === true)
  const handoffInfo = useServersStore((s) => s.servers?.[serverId]?.serverInfo?.handoff)
  const handoffSupported = handoffInfo != null
  const handoffTerminal = handoffInfo?.openTerminal ? handoffInfo.terminalName : undefined
  const handoffTerminalOnly = handoffInfo?.tmux === false
  const [handoffVisible, setHandoffVisible] = useState(false)
  const [handoffBusy, setHandoffBusy] = useState(false)

  const { sendKeys, sendInput, sendRawKey, stopSession, cancelRun, adoptSession, setModel, setEffort, handoff } = useSessionActions(
    serverId,
    id ?? '',
  )
  const dialog = useDialog(JSON.stringify([serverId, id]))
  // The hand-off result outlives this screen: the stop sends it to history.
  const report = useDetachedDialog()
  const afterHandoff = useRef<(() => void) | null>(null)
  const screenMounted = useRef(false)
  // Waits for the hand-off dialog to leave, or for the screen if it goes first.
  const flushAfterHandoff = useCallback(() => {
    const next = afterHandoff.current
    afterHandoff.current = null
    next?.()
  }, [])
  useEffect(() => {
    screenMounted.current = true
    return () => {
      screenMounted.current = false
      flushAfterHandoff()
    }
  }, [flushAfterHandoff])
  const reportAfterHandoff = (show: () => void) => {
    if (screenMounted.current) afterHandoff.current = show
    else show()
  }

  // Adopt replaces the session with a streamer-owned one under a new id, so the
  // route this screen is mounted on stops existing — replace rather than push,
  // or Back returns to a session that was just terminated.
  const handleTakeOver = () => {
    adoptSession.mutate(undefined, {
      onSuccess: (data) => {
        router.replace(`/session/${data.sessionId}?server=${serverId}`)
      },
      onError: (err) => {
        void dialog.alert({
          title: t('session.takeOverFailedTitle'),
          message: err instanceof Error ? err.message : t('session.takeOverFailedUnknown'),
        })
      },
    })
  }
  const { question: activeQuestion } = useActiveQuestion(serverId, id ?? '')

  const [rawKeyboardVisible, setRawKeyboardVisible] = useState(false)
  const { mutateAsync: stopSessionMutateAsync } = stopSession
  const {
    leaveModalVisible,
    leaveNotice,
    leavePhase,
    isLeaving,
    cancelLeave,
    confirmLeave,
    dismissLeaveError,
    onModalDismiss,
    swipeBackBlocked,
  } = useSessionLeaveGuard({
      navigation: {
        dispatch: (action) => {
          navigation.dispatch(action as Parameters<typeof navigation.dispatch>[0])
        },
      },
      navigateHome,
      serverId,
      sessionId: id,
      session,
      isPending,
      skipInitialReplace: isStarting,
      stopSessionMutateAsync,
    })
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !swipeBackBlocked })
  }, [navigation, swipeBackBlocked])
  const setSkipLeaveNotice = useSettingsStore((s) => s.setSkipLeaveNotice)
  // Stable, because the notice's countdown effect restarts whenever it changes.
  const leaveFromNotice = useCallback(
    (skipInFuture: boolean) => {
      if (skipInFuture) setSkipLeaveNotice(true)
      confirmLeave('leave', false)
    },
    [confirmLeave, setSkipLeaveNotice],
  )
  const reviewConversationId = session?.boundConversationId ?? session?.conversationId ?? ''
  // Same key as the chat and terminal views, so this adds no request. It is
  // only read for meta, not messages: it doesn't see live WS appends.
  const { data: historyConversation } = useConversation(serverId, reviewConversationId, {
    maxBytes: SESSION_HISTORY_MAX_BYTES,
    enabled: Boolean(serverId && reviewConversationId),
    drainEnabled: isFocused,
  })
  // The uncapped tail is fetched only while the review sheet is open. Keeping it
  // mounted for the menu's enabled state meant a second ~0.5 MB copy of the
  // conversation on every open and every invalidation of this screen.
  const { data: reviewConversation, isLoading: isReviewLoading } = useConversation(
    serverId,
    reviewConversationId,
    { enabled: reviewVisible && Boolean(serverId && reviewConversationId), drainEnabled: isFocused },
  )
  const reviewMessages = useMemo(() => reviewConversation?.messages ?? [], [reviewConversation])
  const messageCount = historyConversation
    ? (historyConversation.messageCount ?? historyConversation.messages.length)
    : undefined
  // A `codex fork` session continues an earlier conversation, and the server
  // names that parent in meta.inherited_history. A non-fork or an older server
  // simply omits it, which reads as "no parent to open", and the `unavailable`
  // seam (source file gone) carries no id — so the entry stays disabled rather
  // than offering a dead link.
  const forkParentId =
    historyConversation?.inheritedHistory?.kind === 'divider'
      ? historyConversation.inheritedHistory.sourceId
      : undefined

  // The dialog covers the composer; the keyboard steps aside while it is up.
  useEffect(() => {
    if (leaveModalVisible || leaveNotice === 'open') lendComposerFocus('leaveDialog')
  }, [leaveModalVisible, leaveNotice])

  // Leave-session policy lives in useSessionLeaveGuard.
  // Do not add a second guard here.

  const isLiveForStream =
    session?.ptyAttached === true &&
    (session?.status === 'waiting_input' || session?.status === 'running') &&
    !(session != null && isTerminalSession(session))
  const { isStreaming, parseConfidence, lines: streamPreviewLines, userMessageTexts } = useTerminalStream(
    serverId,
    id ?? '',
    !isLiveForStream,
    session?.provider,
  )
  const copyTranscript = async () => {
    const text = collapseWrappedUserLines(streamPreviewLines, userMessageTexts)
      .map(stripAnsi)
      .join('\n')
    if (!text.trim()) return
    await Clipboard.setStringAsync(text)
  }
  const hardReloadTranscript = () => {
    if (!serverId || !id) return
    void hardReloadSession(
      qc,
      serverId,
      id,
      session?.boundConversationId ?? session?.conversationId,
      () => wsManager.forceReconnect(serverId),
    )
  }
  const isLive =
    session?.ptyAttached === true &&
    (session.status === 'waiting_input' || session.status === 'running')
  const endSession = useEndSession(serverId, id ?? '', isLive || isMultiAgent)
  const serverName = useServersStore((s) => hostPressureServerName(s.servers?.[serverId])) ?? ''
  const { t: tSessions } = useTranslation('sessions')
  const agentName = getProviderLabel(session?.provider, tSessions)
  // Delete ends the session first. Leaving while it still reads live would
  // meet the leave guard, so home waits for the end; the ended redirect below
  // stands aside, since the history it opens is what Delete just hid.
  useEffect(() => {
    if (endSession.deleting && !isLive) navigateHome()
  }, [endSession.deleting, isLive, navigateHome])
  // Warnings go behind the header bell (docs/design/alert-system/README.md).
  // Inline, they took transcript height a question card needs once the
  // keyboard is up.
  const { data: providerHealth } = useProviderHealth(serverId)
  const sessionProviderCaps = findProviderHealth(providerHealth?.providers, session?.provider ?? CLAUDE_CODE_PROVIDER)?.capabilities
  const answersInRawTerminal =
    sessionProviderCaps?.structuredQuestions === false && sessionProviderCaps.permissionGates === false
  const terminalWarnings = useMemo((): AlertInput[] => {
    if (!isLive || !id) return []
    const warnings: AlertInput[] = []
    if (answersInRawTerminal) {
      warnings.push({
        id: `session-no-structured-questions:${id}`,
        cause: `session:${id}:no-structured-questions`,
        level: 'warning',
        title: t('session.viewModeTerminal'),
        message: t('browse:provider.noStructuredQuestions'),
      })
    }
    if (parseConfidence === 'low') {
      warnings.push({
        id: `session-raw-mode:${id}`,
        cause: `session:${id}:raw-mode`,
        level: 'warning',
        title: t('session.rawModeNote'),
        message: t('session.rawModeDetails'),
      })
    }
    if (forceRawTerminal) {
      warnings.push({
        id: `session-pty-fallback:${id}`,
        cause: `session:${id}:pty-fallback`,
        level: 'warning',
        title: t('session.viewModeTerminal'),
        message: t('session.ptyActiveFallbackBanner'),
      })
    }
    return warnings
  }, [isLive, id, parseConfidence, forceRawTerminal, answersInRawTerminal, t])
  useAlertListSync(terminalWarnings)
  const alerts = useArbitratedAlerts()
  const alertSurface = globalSurface(alerts)
  const openStatusSurface = useOpenStatusSurface()
  // Esc interrupts the agent's current response without killing the PTY session.
  const stopResponse = () => {
    sendKeys.mutate('\x1b', {
      onError: () => { void dialog.alert({ title: t('terminal:dialog.stopTitle'), message: t('terminal:dialog.stopFailed') }) },
    })
  }
  const stopRunFailure = (err: Error) => {
    switch (err instanceof NetworkError ? err.code : undefined) {
      case 'RUN_STOP_UNSUPPORTED':
        return t('conversation:multiAgent.stopUnsupported')
      case 'TEMPORAL_UNAVAILABLE':
        return t('conversation:multiAgent.stopUnavailable')
      default:
        return t('conversation:multiAgent.stopFailed')
    }
  }
  // A multi-agent run has no PTY to send Esc to, and /stop would end the session with it.
  const stopRun = () => {
    cancelRun.mutate(undefined, {
      onError: (err) => {
        void dialog.alert({ title: t('conversation:multiAgent.stopRun'), message: stopRunFailure(err) })
      },
    })
  }
  const stopLabel = isMultiAgent ? t('conversation:multiAgent.stopRun') : t('terminal:action.stop')
  const openRawKeyboard = async () => {
    if (!rawKeysSupported) {
      void dialog.alert({ title: t('terminal:rawKeyboard.unavailableTitle'), message: t('terminal:rawKeyboard.unavailableBody') })
      return
    }
    if (await dialog.confirm({
      title: t('terminal:rawKeyboard.title'),
      message: t('terminal:rawKeyboard.warning'),
      confirmLabel: t('terminal:rawKeyboard.agree'),
    })) setRawKeyboardVisible(true)
  }
  const historyNavigationId = session?.boundConversationId ?? session?.conversationId ?? id

  useEffect(() => {
    // Redirect when there is no live process to attach to and the session has
    // conversation history. Prefer streamer `lifecycle` (via sessionOpensAsHistory)
    // so a hold (`resumable`) is not conflated with a genuine end — both open
    // history (resume lives there), but `completedAt` / idle+detached alone
    // cannot tell them apart.
    //
    // Gate on "has a conversation" (boundConversationId ?? conversationId), NOT
    // promptCount: promptCount counts only prompts sent through the app, so an
    // adopted / externally-started session that has real history reads
    // promptCount 0 and would otherwise strand on the read-only placeholder.
    //
    // Skip while starting: older servers omit `lifecycle`, and a spawning
    // session can still read idle+detached on those builds.
    //
    // Skip while a leave is in flight: kill/kill_on_idle can flip the
    // session to resumable/ended before the guard's own home navigation has
    // unmounted this screen, and this redirect must not win that race and
    // strand the user on the conversation view instead of the homepage.
    //
    // An external session always opens as its conversation (a push or a
    // favourite lands here; the list already routes it there).
    if (!isFocused || isMultiAgent || isPending || isLeaving || endSession.deleting || session == null) return
    const convId = historyConversationIdFor(session)
    if (convId) router.replace(`/conversation/${convId}?server=${serverId}`)
  }, [isFocused, isMultiAgent, isPending, isLeaving, endSession.deleting, session, serverId, router])

  // Codex bind race: before boundConversationId arrives, history may 404 on the
  // placeholder id. When the streamer first publishes the rollout UUID, switch
  // (via historyConversationId) and drop any failed placeholder conversation
  // cache so LiveConversationView hydrates against the bound id.
  // Must run before early returns (rules-of-hooks).
  const prevBoundRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    const bound = session?.boundConversationId ?? null
    const prev = prevBoundRef.current
    prevBoundRef.current = bound
    // Skip first paint (prev undefined) and no-op when unbound / unchanged.
    if (prev === undefined || !bound || prev === bound) return
    if (prev != null) return // only act on null/absent → first bind
    const placeholderId = session?.conversationId ?? id
    if (placeholderId) {
      void qc.removeQueries({ queryKey: ['conversation', serverId, placeholderId] })
    }
    void qc.invalidateQueries({ queryKey: ['conversation', serverId, bound] })
  }, [session?.boundConversationId, session?.conversationId, serverId, id, qc])

  // Track whether Claude has reached its first interactive prompt for THIS
  // session id. The streamer reports `waiting_input` once the prompt marker
  // fires; until then we treat the session as "waking up" so the composer
  // shows the disabled overlay and blocks sending into a not-yet-ready PTY.
  // (See pty-manager.ts pendingReady — server-side input queueing covers the
  // race when the user does send anyway, but the overlay is the right UX.)
  // Sticky-per-session-id: resets when `id` changes, latches true once
  // status hits `waiting_input`. setState is deferred to a microtask so the
  // `react-hooks/set-state-in-effect` rule is satisfied.
  const [hasReachedPrompt, setHasReachedPrompt] = useState(false)
  useEffect(() => {
    queueMicrotask(() => setHasReachedPrompt(false))
  }, [id])
  useEffect(() => {
    if (session?.status === 'waiting_input') {
      queueMicrotask(() => setHasReachedPrompt(true))
    }
  }, [session?.status])

  // Backstop: a session can be `running` yet never emit a terminal_output (dead
  // PTY, streamer restart mid-wake) — the waking-up overlay would then spin
  // forever. Fall through to the rendered terminal after a bounded wait so the
  // user sees the (empty) session instead of an infinite spinner.
  const [wakeTimedOut, setWakeTimedOut] = useState(false)
  useEffect(() => {
    queueMicrotask(() => setWakeTimedOut(false))
    const timer = setTimeout(() => setWakeTimedOut(true), WAKING_UP_WS_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [id])

  // Mirrors the post-early-return `isWakingUp` (see below) — computed here so
  // the backstop effect can run unconditionally before the early returns.
  const isWakingUpEarly =
    !isMultiAgent &&
    session?.status === 'running' &&
    !hasReachedPrompt &&
    !isStreaming &&
    (session?.promptCount ?? 0) === 0

  // Once the composer has been enabled for a live session, keep it enabled.
  // isWakingUpEarly tracks isStreaming, so a lull in output before the first
  // prompt could otherwise disable an input the user is already typing in. The
  // server queues input sent before the PTY is ready (pty-manager pendingReady),
  // so the overlay is a courtesy, not a guard.
  const [composerEnabledOnce, setComposerEnabledOnce] = useState(false)
  useEffect(() => {
    queueMicrotask(() => setComposerEnabledOnce(false))
  }, [id])
  useEffect(() => {
    if (session && !isWakingUpEarly) queueMicrotask(() => setComposerEnabledOnce(true))
  }, [session, isWakingUpEarly])

  // Backstop for the push-only overlay exit: if we're still waking up after
  // WAKING_UP_BACKSTOP_MS, the session_update that flips status → waiting_input
  // may have been dropped or landed on an unbound handler. Re-pull the session
  // over HTTP (and force a WS reconnect so re-subscribe re-primes the stream)
  // so the overlay never sits unbounded. Re-arms while still waking.
  useEffect(() => {
    if (!isWakingUpEarly || !serverId || !id) return
    const timer = setTimeout(() => {
      if (__DEV__) {
        console.log(`[waking-backstop] still waking after ${WAKING_UP_BACKSTOP_MS}ms — invalidating session ${id} + WS reconnect`)
      }
      wsManager.forceReconnect(serverId)
      const cached = qc.getQueryData<{
        boundConversationId?: string | null
        conversationId?: string | null
      }>(['session', serverId, id])
      rehydrateSessionAfterReconnect(
        qc,
        serverId,
        id,
        cached?.boundConversationId ?? cached?.conversationId,
      )
    }, WAKING_UP_BACKSTOP_MS)
    return () => clearTimeout(timer)
  }, [isWakingUpEarly, serverId, id, qc])

  // Instrumentation (dev-only): trace the waking-up exit path so a future hang
  // can be attributed to (a) status never flipping, (b) isStreaming, or (c) the
  // backstop. Remove once the delivery-side root cause is confirmed.
  useEffect(() => {
    if (!__DEV__ || isPending) return
    console.log(
      `[waking-trace] id=${id} status=${session?.status} pty=${session?.ptyAttached} prompts=${session?.promptCount} isStreaming=${isStreaming} hasReachedPrompt=${hasReachedPrompt} isWakingUp=${isWakingUpEarly}`,
    )
  }, [id, session?.status, session?.ptyAttached, session?.promptCount, isStreaming, hasReachedPrompt, isWakingUpEarly, isPending])


  if (isPending) {
    return (
      <PendingSessionScreen
        serverId={serverId}
        pendingId={id!}
        expectExactId={isStarting}
      />
    )
  }

  if (
    session &&
    !isMultiAgent &&
    session.ownership !== 'external' &&
    session.ptyAttached === false &&
    (session.status === 'running' || session.status === 'waiting_input')
  ) {
    // External sessions are read-only — never surface the Overtake path (which
    // SIGTERMs the user's real terminal process). Gated regardless of routing.
    return <DiscoveredSessionScreen serverId={serverId} sessionId={id!} />
  }

  // isStreaming (live terminal_output arriving) also clears the overlay — a
  // session can be genuinely blocked on a startup dialog (e.g. Codex's
  // hooks/trust gates) that never flips promptCount/hasReachedPrompt, and the
  // user needs to see that dialog rather than a spinner covering it.
  // isWakingUpEarly stays exactly as #328 wrote it (no !wakeTimedOut) — it gates
  // the 15 s re-pull effect. Folding !wakeTimedOut into it would flip it false at
  // 8 s and clear the backstop timer before it ever fires, making #328 dead code.
  const isWakingUp = isWakingUpEarly && !wakeTimedOut && !composerEnabledOnce

  const infoModal = (
    <InfoModal
      visible={infoVisible}
      onClose={() => setInfoVisible(false)}
      title={t('session.infoTitle')}
      fields={[
        ...(session
          ? buildSharedInfoFields(sessionInfoSubject(session))
          : [{ label: t('sessions:info.sessionId'), value: id }]),
        // Client-derived: the server this screen is connected to, and the pairing's host name.
        { label: 'Server', value: serverId },
        { label: 'Machine', value: session?.machineName },
        { label: 'Branch', value: session?.branch },
        { label: 'Status', value: session?.status ?? (isLoading ? 'loading…' : 'not found') },
        { label: 'Lifecycle', value: session?.lifecycle },
        { label: 'Model', value: session?.model },
        { label: 'Effort', value: session?.effort },
        { label: 'Permission Mode', value: session?.permissionMode },
        { label: 'PTY Attached', value: session != null ? String(session.ptyAttached) : undefined },
        { label: 'Prompt Count', value: session != null ? String(session.promptCount) : undefined },
        { label: 'Elapsed', value: session != null ? formatElapsed(session.elapsedMs) : undefined },
        { label: 'Started At', value: session?.startedAt },
        { label: 'Completed At', value: session?.completedAt },
      ]}
    />
  )

  if (isLoading && !session) {
    return (
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <ScreenHeader />
        <View style={[styles.flex, { justifyContent: 'center', alignItems: 'center' }]}>
          <ActivityIndicator color={theme.text.secondary} />
        </View>
        {isDetailSlow ? (
          <SessionDetailSlowBanner
            onAbort={() => {
              void qc.cancelQueries({ queryKey: ['session', serverId, id] })
              router.back()
            }}
          />
        ) : null}
        {infoModal}
      </SafeAreaView>
    )
  }

  if (!session) {
    if (id?.startsWith('disc_')) {
      return <DiscoveredSessionScreen serverId={serverId} sessionId={id} />
    }
    return (
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']} testID="session-not-found">
        <ScreenHeader />
        <View style={[styles.flex, { justifyContent: 'center', alignItems: 'center', padding: spacing.lg }]}>
          <Text style={styles.discoveredTitle}>{t('session.notFound')}</Text>
          <Text style={[styles.discoveredText, { textAlign: 'center', marginTop: spacing.sm }]}>
            {t('session.notFoundBody')}
          </Text>
          <TouchableOpacity
            testID="session-not-found-back"
            style={[styles.retryBtn, { marginTop: spacing.lg }]}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t('session.backToHub')}
          >
            <Text style={styles.retryBtnText}>{t('session.backToHub')}</Text>
          </TouchableOpacity>
        </View>
        {infoModal}
      </SafeAreaView>
    )
  }

  // A run that waits on a card is still in progress, and its session reads waiting_input.
  const canStop = isMultiAgent
    ? typeof session.currentTurnId === 'string' || (session.currentTurnId === undefined && session.status === 'running')
    : session.status === 'running' || isStreaming
  const stopPending = isMultiAgent ? cancelRun.isPending : sendKeys.isPending

  // `effort` is the capability signal — a streamer too old for the PATCH routes
  // never puts it in session state. The 404/501 checks stay as the fallback for
  // a server that reports it but still refuses the write.
  const modelEffortSupported = canSetModelEffort(session, [setModel.error, setEffort.error])

  const applyModelEffort = ({ model, effort }: { model?: string; effort?: string }) => {
    // The route answers 202 with nothing truthful to echo, so the sheet closes
    // on success and lets the settle-time refetch render the real value.
    const close = () => setModelEffortVisible(false)
    if (effort !== undefined) setEffort.mutate(effort, model === undefined ? { onSuccess: close } : undefined)
    if (model !== undefined) setModel.mutate(model, { onSuccess: close })
  }

  // mutateAsync, not mutate's callbacks: the session stopping redirects this
  // screen away, which can unmount it before the response lands.
  const confirmHandoff = async (openTerminal: boolean) => {
    setHandoffBusy(true)
    try {
      const result = await handoff.mutateAsync({ openTerminal })
      setHandoffBusy(false)
      setHandoffVisible(false)
      const title = result.attachCommand ? tSessions('handoff.success') : tSessions('handoff.successTerminal')
      const attach = result.attachCommand
        ? tSessions('handoff.attach', { command: result.attachCommand })
        : tSessions('handoff.openInTerminal')
      // A dialog, not a toast: toasts render only on the home screen, and
      // the stop has already sent this screen to history.
      const message = openTerminal && result.terminalOpened === false
        ? `${attach}\n${tSessions('handoff.terminalNotOpened', { terminal: handoffTerminal })}`
        : attach
      reportAfterHandoff(() => {
        void report.alert({ title, message }).then(() => {
          if (report.isCurrent()) navigateHome()
        })
      })
    } catch (err) {
      setHandoffBusy(false)
      setHandoffVisible(false)
      // A 404 means the session is already gone, as with the end-session actions.
      if (err instanceof NotFoundError) return
      const message = getHandoffFailedMessage(err instanceof NetworkError ? err.code : undefined, tSessions)
      reportAfterHandoff(() => { void report.alert({ title: tSessions('handoff.action'), message }) })
    }
  }

  const handoffItems: HeaderOverflowMenuItem[] =
    isLive && session.ownership !== 'external' && handoffSupported
      ? [{
          key: 'handoff',
          label: t('sessions:handoff.action'),
          icon: TerminalWindow,
          onPress: () => setHandoffVisible(true),
          testID: 'session-handoff',
        }]
      : []

  const endSessionItems: HeaderOverflowMenuItem[] = []
  if (isLive || isMultiAgent) {
    // Waiting for input means there is no turn left to finish.
    if (endSession.supported && session.status === 'running' && !endSession.armed) {
      endSessionItems.push({
        key: 'end-when-done',
        label: t('sessions:endSession.whenDone'),
        icon: HourglassMedium,
        onPress: () => void endSession.terminateWhenDone(),
        testID: 'session-end-when-done',
      })
    }
    endSessionItems.push({
      key: 'end-terminate',
      label: t('sessions:endSession.terminate'),
      icon: Power,
      onPress: endSession.terminate,
      destructive: true,
      testID: 'session-end-terminate',
    })
    if (endSession.supported) {
      endSessionItems.push(
        {
          key: 'end-force',
          label: t('sessions:endSession.force'),
          icon: Lightning,
          onPress: endSession.forceTerminate,
          destructive: true,
          testID: 'session-end-force',
        },
        {
          key: 'end-delete',
          label: t('sessions:endSession.delete'),
          icon: Trash,
          onPress: endSession.requestDelete,
          destructive: true,
          dividerBefore: true,
          testID: 'session-end-delete',
        },
      )
    }
    endSessionItems[0] = { ...endSessionItems[0], sectionLabel: t('sessions:endSession.section') }
  }

  const sessionHeaderActions = (
    <View style={styles.headerActions}>
      {alertSurface === 'error' || alertSurface === 'warning' ? (
        <StatusPill surface={alertSurface} issueCount={alerts.global.length} onPress={openStatusSurface} />
      ) : null}
      {canStop ? (
        <Pressable
          testID="session-stop-button"
          onPress={isMultiAgent ? stopRun : stopResponse}
          disabled={stopPending}
          hitSlop={8}
          accessibilityLabel={stopLabel}
          style={({ pressed }) => ({ opacity: pressed || stopPending ? 0.5 : 1 })}
        >
          {stopPending ? (
            <ActivityIndicator size="small" color={theme.text.accent} />
          ) : (
            <StopCircle size={22} color={theme.text.accent} weight="fill" />
          )}
        </Pressable>
      ) : null}
      <Pressable
        onPress={() => {
          if (isSessionFavorite) {
            unpinFavorite(sessionFavoriteId)
          } else {
            pinFavorite({
              type: 'session',
              id: sessionFavoriteId,
              label: sessionName || id || '',
              serverId,
              sessionId: id,
            })
          }
        }}
        hitSlop={8}
        accessibilityLabel={isSessionFavorite ? t('common:favorite.remove') : t('common:favorite.add')}
        style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
      >
        <Star size={22} color={isSessionFavorite ? theme.text.accent : theme.text.secondary} weight={isSessionFavorite ? 'fill' : 'regular'} />
      </Pressable>
      <HeaderOverflowMenu
        testID="session-overflow-menu"
        accessibilityLabel={t('common:button.moreOptions')}
        items={[
          {
            key: 'info',
            label: t('terminal:session.infoMenu'),
            icon: InfoIcon,
            onPress: () => setInfoVisible(true),
            testID: 'session-info-button',
          },
          {
            key: 'fork-parent',
            label: t('conversation:inheritedHistory.openSource'),
            icon: ArrowUUpLeft,
            onPress: () => router.push(`/conversation/${forkParentId}?server=${serverId}`),
            disabled: !forkParentId,
            testID: 'session-fork-parent-button',
          },
          {
            key: 'diffs',
            label: t('conversation:review.open'),
            icon: GitDiff,
            onPress: () => setReviewVisible(true),
            testID: 'session-review-button',
          },
          {
            key: 'modelEffort',
            label: t('session.modelEffort'),
            icon: Sparkle,
            onPress: () => setModelEffortVisible(true),
            disabled: !modelEffortSupported,
            testID: 'session-model-effort-button',
          },
          {
            key: 'hard-reload',
            label: t('common:button.hardReload'),
            icon: ArrowsClockwise,
            onPress: hardReloadTranscript,
            testID: 'session-hard-reload',
          },
          {
            key: 'copy',
            label: t('common:nav.copyAll'),
            icon: CopySimple,
            onPress: copyTranscript,
            disabled: streamPreviewLines.length === 0,
            testID: 'terminal-copy-all',
          },
          {
            key: 'raw-keys',
            label: t('terminal:rawKeyboard.menu'),
            icon: Warning,
            onPress: () => { void openRawKeyboard() },
            disabled: !isLive,
            testID: 'session-raw-keys',
          },
          ...handoffItems,
          ...endSessionItems,
        ].filter((item) => !(isMultiAgent && (item.key === 'copy' || item.key === 'raw-keys')))}
      />
    </View>
  )

  const pencilButton = (
    <Pressable
      onPress={() => setRenameSheetVisible(true)}
      hitSlop={8}
      accessibilityLabel={t('session.renameLabel')}
      style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
    >
      <PencilSimple size={18} color={theme.text.secondary} />
    </Pressable>
  )

  const handleBack = navigateHome

  const presentation = deriveSessionPresentation(session)
  const capabilityLabel = presentation.capabilities.isExternalOnly
    ? t('sessions:capability.externalOnly')
    : null

  // A live PTY may not have a conversationId yet (no JSONL written), but it can
  // already be showing an interactive prompt. LiveConversationView needs the
  // conversationId for REST history; without it we fall back to TerminalView,
  // which only needs the live PTY stream and carries the same question + raw-key
  // affordances — so a prompt is never stranded behind a placeholder.
  // Codex: conversationId stays as the live-session placeholder (=== session.id);
  // boundConversationId is the rollout UUID the scanner indexes. Prefer bound
  // for REST so history resolves; fall back to conversationId for Claude / pre-bind.
  const historyConversationId = session.boundConversationId ?? session.conversationId
  const hasConversationId = !!historyConversationId
  const renderMode = preferRawTerminal({
    sessionView: forceRawTerminal ? 'terminal' : sessionView,
    hasConversationId,
    // Message count is owned by LiveConversationView; session-level routing
    // only gates on preference, conversation id, and parse confidence.
    conversationMessageCount: forceRawTerminal ? 0 : 1,
    ptyVisibleLineCount: streamPreviewLines.length,
    parseConfidence,
  })
  const showTerminalSurface =
    sessionView === 'terminal' ||
    !hasConversationId ||
    forceRawTerminal ||
    parseConfidence === 'low' ||
    renderMode.mode === 'terminal'
  const viewModeLabel = showTerminalSurface
    ? t('session.viewModeTerminal')
    : t('session.viewModeChat')

  const rawKeysAccessory = rawKeyboardVisible ? (
<RemoteKeyboardControls
        promptId={
          activeQuestion?.source === 'prompt'
            ? activeQuestion.promptId
            : activeQuestion?.source === 'permission'
              ? activeQuestion.permissionGateId
              : undefined
        }
        busy={sendRawKey.isPending || sendKeys.isPending}
        onClose={() => setRawKeyboardVisible(false)}
        onSend={(action, confirm) => {
          const promptId =
            activeQuestion?.source === 'prompt'
              ? activeQuestion.promptId
              : activeQuestion?.source === 'permission'
                ? activeQuestion.permissionGateId
                : undefined
          const fail = () => { void dialog.alert({ title: t('terminal:rawKeyboard.failedTitle'), message: t('terminal:rawKeyboard.failedBody') }) }
          if (!promptId && action !== 'escape') {
            sendKeys.mutate(RAW_KEY_BYTES[action], { onError: fail })
            return
          }
          sendRawKey.mutate({
            action,
            ...(action !== 'escape' && promptId ? { promptId } : {}),
            ...(confirm ? { confirm } : {}),
          }, {
            onError: fail,
          })
        }}
      />
  ) : null

  const noAttachEmptyPlaceholder =
    session.ptyAttached === false &&
    !isLive

  return (
    <SafeAreaView style={styles.flex} edges={['top']} testID="session-detail-screen">
      <View>
        <ScreenHeader title={sessionName} titleRight={pencilButton} right={sessionHeaderActions} onBack={handleBack} />
        {session ? (
          <View style={styles.statusBar}>
            <SessionStatusBadge session={session} isRefetching={false} />
            {session.provider ? (
              <View testID="session-provider-chip">
                <ProviderMark provider={session.provider} variant="color" />
              </View>
            ) : null}
            {capabilityLabel ? (
              <Text style={styles.metaChip} testID="session-capability-chip">
                {capabilityLabel}
              </Text>
            ) : null}
            {isLive ? (
              <TouchableOpacity
                onPress={() => {
                  const next = showTerminalSurface ? 'chat' : 'terminal'
                  if (!hasConversationId && next === 'chat') return
                  setForceRawTerminal(false)
                  setSessionView(next)
                }}
                accessibilityRole="button"
                accessibilityLabel={viewModeLabel}
                testID="session-view-mode-chip"
              >
                <Text style={styles.metaChip}>{viewModeLabel}</Text>
              </TouchableOpacity>
            ) : null}
            <Text style={styles.elapsed}>{formatElapsed(session.elapsedMs)}</Text>
            {messageCount != null ? (
              <Text style={styles.messages} testID="session-message-count">
                {t('session.messages', { count: messageCount })}
              </Text>
            ) : null}
          </View>
        ) : null}
        {historyConversationId ? <SubagentSection serverId={serverId} parentId={historyConversationId} active={isFocused} /> : null}
        {(isLive || isMultiAgent) && (endSession.armed || endSession.terminatingAt != null) ? (
          <View style={styles.endStatus}>
            <EndSessionStatus
              armed={endSession.armed}
              terminatingAt={endSession.terminatingAt}
              onForce={endSession.supported ? endSession.forceTerminate : undefined}
            />
          </View>
        ) : null}
      </View>

      <View style={styles.body}>
        {isMultiAgent ? (
          <MultiAgentConversationView
            serverId={serverId}
            sessionId={session.id}
          />
        ) : isLive ? (
          <View style={styles.flex}>
            {/*
              An external session falls through the DiscoveredSessionScreen gate
              into this live view, where it streams transcript and can never
              show a question card — its prompts are drawn by a TUI only the PTY
              owner can see. Without this it reads as broken rather than limited.
            */}
            {session?.ownership === 'external' ? (
              <ExternalSessionBanner
                onTakeOver={handleTakeOver}
                isTakingOver={adoptSession.isPending}
              />
            ) : null}
            {session?.ownership === 'external' && id ? (
              <ExternalSessionNotifyToggle serverId={serverId} conversationId={id} />
            ) : null}
            <View style={showReconnectLoader ? [styles.flex, styles.staleContent] : styles.flex}>
            {showTerminalSurface ? (
              <TerminalView
                serverId={serverId}
                sessionId={id}
                provider={session.provider}
                projectPath={session.projectPath}
                additionalPaths={sessionAdditionalPaths(session.additionalPaths)}
                disabled={isWakingUp}
                composerAccessory={rawKeysAccessory}
                resumedConversationId={session.resumedFromConversationId}
                conversationId={historyConversationId}
              />
            ) : (
              <LiveConversationView
                key={historyConversationId!}
                serverId={serverId}
                sessionId={id}
                conversationId={historyConversationId!}
                provider={session.provider}
                projectPath={session.projectPath}
                additionalPaths={sessionAdditionalPaths(session.additionalPaths)}
                disabled={isWakingUp}
                composerAccessory={rawKeysAccessory}
                onPreferRawTerminal={() => setForceRawTerminal(true)}
              />
            )}
            </View>
          </View>
        ) : session.failureReason ? (
          <View style={styles.placeholder}>
            <Text style={[styles.placeholderTitle, { color: theme.text.danger }]}>
              {sessionFailureTitle(session.promptCount)}
            </Text>
            <Text style={styles.placeholderText}>{session.failureReason}</Text>
          </View>
        ) : isTerminalSession(session) ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderTitle}>{t('session.ended')}</Text>
            <Text style={styles.placeholderText}>{t('session.endedBody')}</Text>
            {session.projectPath ? (
              <Text style={styles.placeholderPath}>{session.projectPath}</Text>
            ) : null}
          </View>
        ) : noAttachEmptyPlaceholder && session.status === 'idle' ? (
          <View style={styles.placeholder}>
            <MatrixRain />
            <Text style={styles.placeholderTitle}>{t('session.runningElsewhere')}</Text>
            <Text style={styles.placeholderText}>{t('session.runningElsewhereBody')}</Text>
            {session.projectPath ? (
              <Text style={styles.placeholderPath}>{session.projectPath}</Text>
            ) : null}
            {hasConversationId ? (
              <TouchableOpacity
                style={styles.viewConversationBtn}
                onPress={() => router.replace(`/conversation/${historyNavigationId}?server=${serverId}`)}
              >
                <Text style={styles.viewConversationBtnText}>{t('session.openConversation')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : noAttachEmptyPlaceholder ? (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderTitle}>{t('session.noTerminal')}</Text>
            <Text style={styles.placeholderText}>{t('session.noTerminalBody')}</Text>
            {session.projectPath ? (
              <Text style={styles.placeholderPath}>{session.projectPath}</Text>
            ) : null}
            {hasConversationId ? (
              <TouchableOpacity
                style={styles.viewConversationBtn}
                onPress={() => router.replace(`/conversation/${historyNavigationId}?server=${serverId}`)}
              >
                <Text style={styles.viewConversationBtnText}>{t('session.openConversation')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>

      {infoModal}

      {/* A temporary interruption: the keyboard steps aside so the dialog is not
          covered, and cancelling returns to the message being written. */}
      <LeaveSessionModal
        visible={leaveModalVisible}
        phase={leaveNotice ? 'idle' : leavePhase}
        agent={agentName}
        server={serverName}
        offerWhenDone={session?.status === 'running'}
        waiting={session?.status === 'waiting_input'}
        onCancel={() => {
          returnComposerFocus('leaveDialog')
          cancelLeave()
        }}
        onConfirm={confirmLeave}
        onDismissError={dismissLeaveError}
        onModalDismiss={onModalDismiss}
      />

      <LeaveNotice
        visible={leaveNotice === 'open'}
        phase={leaveNotice ? leavePhase : 'idle'}
        agent={agentName}
        server={serverName}
        waiting={session?.status === 'waiting_input'}
        onLeave={leaveFromNotice}
        onModalDismiss={onModalDismiss}
      />

      <EndSessionDialogs
        dialog={endSession.dialog}
        provider={session?.provider}
        server={serverName}
        onConfirmDelete={endSession.confirmDelete}
        onConfirmWatchers={endSession.confirmWatchers}
        onDismiss={endSession.dismissDialog}
      />

      <HandoffDialog
        visible={handoffVisible}
        server={serverName}
        running={session?.status === 'running'}
        terminalName={handoffTerminal}
        terminalOnly={handoffTerminalOnly}
        busy={handoffBusy}
        onConfirm={() => void confirmHandoff(false)}
        onConfirmOpen={() => void confirmHandoff(true)}
        onDismiss={() => setHandoffVisible(false)}
        onClosed={flushAfterHandoff}
      />

      <NameSessionModal
        visible={renameSheetVisible}
        mode="exit"
        currentName={sessionName ?? ''}
        onSave={(name) => {
          renameSession.mutate({ sessionId: id, name })
          setRenameSheetVisible(false)
        }}
        onCancel={() => setRenameSheetVisible(false)}
      />

      {modelEffortVisible ? (
        <ModelEffortSheet
          visible
          model={session.model}
          effort={session.effort}
          busy={session.status === 'running'}
          isPending={setModel.isPending || setEffort.isPending}
          error={setModel.error ?? setEffort.error}
          onApply={applyModelEffort}
          onClose={() => setModelEffortVisible(false)}
        />
      ) : null}

      <ReviewSheet
        visible={reviewVisible}
        messages={reviewMessages}
        loading={isReviewLoading}
        projectPath={session.projectPath}
        machineName={session.machineName}
        sessionKey={JSON.stringify([serverId, id])}
        canSendNote={isLive && !isWakingUp && presentation.capabilities.canSendInput && session.ownership !== 'external'}
        onClose={() => setReviewVisible(false)}
        onSendNote={(note) => {
          sendInput.mutate(note, {
            onSettled: () => setReviewVisible(false),
          })
        }}
      />
    </SafeAreaView>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: theme.bg.primary },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    statusBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: theme.bg.secondary,
      borderBottomWidth: 1,
      borderBottomColor: theme.border,
    },
    endStatus: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: theme.bg.secondary,
      borderBottomWidth: 1,
      borderBottomColor: theme.border,
    },
    elapsed: { color: theme.text.secondary, fontSize: font.sm },
    messages: { color: theme.text.secondary, fontSize: font.sm },
    metaChip: { color: theme.text.secondary, fontSize: font.xs, fontWeight: '600' },
    body: { flex: 1 },
    // Content is frozen while the WS is down — make it read as stale, not live.
    staleContent: { opacity: 0.45 },
    placeholder: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.lg,
      gap: spacing.sm,
    },
    placeholderTitle: {
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '600',
    },
    placeholderText: {
      color: theme.text.secondary,
      fontSize: font.sm,
      textAlign: 'center',
      lineHeight: 20,
    },
    placeholderPath: {
      color: theme.text.accent,
      fontSize: font.xs,
      fontFamily: 'monospace',
      marginTop: spacing.sm,
    },
    viewConversationBtn: {
      marginTop: spacing.lg,
      backgroundColor: theme.text.accent,
      borderRadius: 10,
      paddingHorizontal: spacing.lg,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    viewConversationBtnText: {
      color: theme.text.onAccent,
      fontWeight: '700',
      fontSize: font.base,
    },
    discoveredTitle: {
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '600',
    },
    discoveredText: {
      color: theme.text.secondary,
      fontSize: font.sm,
      textAlign: 'center',
      lineHeight: 20,
    },
    retryBtn: {
      backgroundColor: theme.text.accent,
      borderRadius: radius.md,
      paddingHorizontal: spacing.lg,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    retryBtnText: {
      color: theme.text.onAccent,
      fontWeight: '700',
      fontSize: font.base,
    },
  })
}
