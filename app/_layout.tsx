import '../global.css'
import React, { useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { AccessibilityInfo, Platform, Pressable, View, Text, TouchableOpacity, StyleSheet, Linking, useWindowDimensions } from 'react-native'
import { useBiometricLock } from '@/hooks/useBiometricLock'
import {
  Stack,
  useGlobalSearchParams,
  useRootNavigationState,
  usePathname,
  useRouter,
  useSegments,
  ThemeProvider as NavThemeProvider,
  DefaultTheme as NavDefaultTheme,
  DarkTheme as NavDarkTheme,
} from 'expo-router'
import { CaretLeft } from 'phosphor-react-native'
import { StatusBar } from 'expo-status-bar'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { queryClient, queryPersister, persistBuster, shouldPersistQuery } from '@/services/query-client'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import * as Notifications from 'expo-notifications'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { useSettingsStore } from '@/stores/settings'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { useQuickAccessStore } from '@/stores/quickAccess'
import { useViewPrefsStore } from '@/stores/viewPrefs'
import { wsManager } from '@/services/ws-client'
import { applySubagentsChanged } from '@/hooks/useSubagents'
import {
  applySessionPhaseToCache,
  applySessionUpdateToEagerCache,
  applyConversationUpdate,
  applyExternalTurnChange,
} from '@/lib/eagerCacheSync'
import { isHostPressureLevel, parseHostPressureOs, parseHostPressureReasons, type Session } from '@/types/api'
import { authToken } from '@/services/authed-fetch'
import { answerFromNotification, registerPushTokenForAll } from '@/services/push'
import { useNotificationPrefsSync } from '@/hooks/useNotificationPrefsSync'
import { useSavedItemsSync } from '@/hooks/useSavedItemsSync'
import {
  adoptRunningActivities,
  reconcile as reconcileLiveActivity,
} from '@/services/live-activity'
import { SplashAnimation } from '@/components/SplashAnimation'
import { markIntroSeen, resolveIntroVariant, type IntroVariant } from '@/services/intro-splash'
import { currentIntroVersion } from '@/services/intro-version'
import { goBackOrHub } from '@/lib/goBackOrHub'
import { basename } from '@/components/sessions/shared/pathTail'
import { AlertHost } from '@/components/alerts/AlertHost'
import { ChatShelf } from '@/components/shelf/ChatShelf'
import { NavigationLockOverlay } from '@/components/ui/NavigationLockOverlay'
import { DiagnosticsTermsGate } from '@/components/diagnostics/DiagnosticsTermsGate'
import * as SplashScreen from 'expo-splash-screen'
import { ThemeProvider, useTheme, useIsGlass } from '@/contexts/ThemeContext'
import { I18nextProvider } from 'react-i18next';
import i18n from '@/lib/i18n';
import { installClientLogCapture, clientLog } from '@/lib/clientLog'
import { type NotificationData, resolveColdStartRoute, resolveTapRoute, sessionRouteFromNotificationData } from '@/lib/coldStartDeepLink'
import { currentFocusedPath, liveSurfaceKey, openLiveSurface, rememberFocusedPath, rememberStackDepth } from '@/lib/openLiveSurface'
import { createApiForServer } from '@/services/api-client'
import { useTranslation } from 'react-i18next'
import { RootErrorBoundary } from '@/components/RootErrorBoundary'
import { CacheAlertSync } from '@/components/servers/CacheAlertSync'
import { useCrashReportingSync } from '@/hooks/useCrashReportingSync'
import { wrap as sentryWrap } from '@/services/sentry'
import { recordDiagnosticEvent } from '@/services/diagnostic-events'
import { ONBOARDING_RESUME_KEY, parseOnboardingResume } from '@/lib/onboarding-resume'
import { useAppDirection } from '@/lib/rtl'
import { DirectionRoot } from '@/lib/direction-root'
import { WEB_FRAME_GUTTER, WEB_MAX_CONTENT_WIDTH, WEB_SPLIT_LIST_WIDTH, useWebSplit } from '@/lib/webModal'
import { ProjectsHub } from './index'

/** Read at tap time, not render time: the store may have changed since the push arrived. */
const isKnownServer = (serverId: string) => useServersStore.getState().getServer(serverId) !== undefined

installClientLogCapture()
clientLog.info('boot', 'app module loaded')
recordDiagnosticEvent('app_started')

SplashScreen.preventAutoHideAsync()

// global persists across Expo fast-refresh reloads; resets on native restart.
const g = global as typeof global & { __splashShown?: boolean }

/**
 * Whether a route with no paired servers should be bounced to onboarding.
 *
 * `pair` is exempt alongside `onboarding`: a `threadbase://pair` deep link runs
 * an async token exchange that adds the server itself. Redirecting mid-flight
 * races that, and on a failed exchange it unmounts the error screen before it
 * renders — so an expired link would look like the app ignoring the tap, which
 * is the silent first-run failure the pair route exists to fix.
 */
export function shouldRedirectToOnboarding(
  firstSegment: string | undefined,
  hasServers: boolean,
): boolean {
  if (hasServers) return false
  return firstSegment !== 'onboarding' && firstSegment !== 'pair'
}

export function shouldRedirectPairedUserHome(
  firstSegment: string | undefined,
  hasServers: boolean,
  mode: string | undefined,
): boolean {
  return (
    hasServers &&
    firstSegment === 'onboarding' &&
    mode !== 'add' &&
    mode !== 'review'
  )
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const navState = useRootNavigationState()
  React.useLayoutEffect(() => {
    rememberStackDepth(navState?.routes?.length ?? 1)
    // Root `usePathname()` can stay `/` while a session is showing. Do not
    // overwrite a leaf-remembered live path with that stale homepage.
    if (liveSurfaceKey(pathname)) rememberFocusedPath(pathname)
    else if (
      pathname &&
      pathname !== '/' &&
      !pathname.startsWith('/session/') &&
      !pathname.startsWith('/conversation/')
    ) {
      rememberFocusedPath(pathname)
    }
  }, [pathname, navState?.routes?.length])
  const segments = useSegments()
  const { mode } = useGlobalSearchParams<{ mode?: string }>()
  const activeServerIds = useServersStore((s) => s.activeServerIds)
  // The relay route arrives after the socket is up, and the toggle changes it
  // later still; either has to reach the socket's address list.
  const relayRoutes = useServersStore((s) =>
    s.activeServerIds.map((id) => `${s.servers[id]?.relayUrl ?? ''}|${s.servers[id]?.relayDisabled === true}`).join(),
  )
  const isLoading = useServersStore((s) => s.isLoading)
  const loadPersistedServers = useServersStore((s) => s.loadPersistedServers)
  const hydrateSettings = useSettingsStore((s) => s.hydrate)
  const hydrateSessionNames = useSessionNamesStore((s) => s.hydrate)
  const hydrateQuickAccess = useQuickAccessStore((s) => s.hydrate)
  const hydrateViewPrefs = useViewPrefsStore((s) => s.hydrate)
  const setConnected = useServersStore((s) => s.setConnected)
  const refreshServerInfo = useServersStore((s) => s.refreshServerInfo)
  const setScanProgress = useServersStore((s) => s.setScanProgress)
  const setCacheAlert = useServersStore((s) => s.setCacheAlert)
  const clearCacheAlert = useServersStore((s) => s.clearCacheAlert)
  const setHostPressure = useServersStore((s) => s.setHostPressure)
  const clearHostPressure = useServersStore((s) => s.clearHostPressure)
  useNotificationPrefsSync()
  useSavedItemsSync()

  useEffect(() => {
    hydrateSettings().then(() => {
      const locale = useSettingsStore.getState().locale;
      i18n.changeLanguage(locale);
    });
    void hydrateSessionNames()
    void hydrateQuickAccess()
    void hydrateViewPrefs()
  }, [hydrateSettings, hydrateSessionNames, hydrateQuickAccess, hydrateViewPrefs])

  useEffect(() => {
    loadPersistedServers()
  }, [loadPersistedServers])

  useEffect(() => {
    if (isLoading) return
    if (!navState?.key) return
    const hasServers = activeServerIds.length > 0
    let cancelled = false
    const handle = requestAnimationFrame(() => {
      void (async () => {
        const resume = await AsyncStorage.getItem(ONBOARDING_RESUME_KEY)
          .then(parseOnboardingResume)
          .catch(() => null)
        if (cancelled) return
        if (hasServers && resume?.mode === 'review') {
          router.replace('/onboarding?mode=review')
        } else if (shouldRedirectToOnboarding(segments[0], hasServers)) {
          router.replace('/onboarding')
        } else if (shouldRedirectPairedUserHome(segments[0], hasServers, mode)) {
          router.replace('/')
        }
      })()
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(handle)
    }
    // segments/router intentionally omitted: effect should only fire on
    // auth-state changes (activeServerIds/isLoading), not on every tab switch.
    // Reading from the closure is correct here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServerIds, isLoading, mode, navState?.key])

  // Live surfaces outlive the JS context. Anything still on screen from a
  // previous launch is untracked and could never be updated or ended, so it
  // would sit frozen on stale data — clear it before the first session_update
  // can start new ones. Mount-only: re-running per server change would tear
  // down surfaces this session had just raised.
  useEffect(() => {
    void adoptRunningActivities()
  }, [])

  // Wire WebSocket for all servers
  useEffect(() => {
    if (activeServerIds.length === 0) return

    // Drop only the servers that actually left the list. This used to be a
    // `wsManager.disconnectAll()` in the cleanup below, which ran on every
    // re-run of this effect — including the ones where `activeServerIds` merely
    // changed identity — and made every `connect` below an unconditional
    // redial. On a pinned server a redial is a Noise handshake, and the
    // streamer allows a device five per minute.
    wsManager.retain(activeServerIds)

    const currentServers = useServersStore.getState().servers
    for (const serverId of activeServerIds) {
      const server = currentServers[serverId]
      if (server) {
        wsManager.connect(serverId, server.url, authToken(server), {
          serverPublicKey: server.serverPublicKey,
          requireEncryption: server.requireEncryption,
          publicUrl: server.publicUrl,
          relayUrl: server.relayUrl,
          relayDisabled: server.relayDisabled,
        })
      }
    }

    const unsubUpdate = wsManager.onAll('session_update', (msg) => {
      if (msg.type !== 'session_update' || !msg.session) return
      if (__DEV__) {
        console.log(`[session_update] id=${msg.session.id} status=${msg.session.status} pty=${msg.session.ptyAttached} prompts=${msg.session.promptCount}`)
      }
      const key = ['session', msg.serverId, msg.session.id]
      // Cancel any in-flight HTTP fetch for this session so it can't overwrite
      // the authoritative status that just arrived over the WS.
      void queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData<Session>(key, (prev) =>
        prev ? { ...prev, ...msg.session } : (msg.session as Session),
      )
      // Patch the eager paginated sessions cache (home-screen list) in place so
      // the row's status flips without an HTTP refetch; if the session isn't in
      // the list yet (e.g. a newly-alive external session), invalidate so it
      // appears without a manual pull-to-refresh.
      applySessionUpdateToEagerCache(queryClient, msg.serverId, msg.session)
      // Live surfaces are driven from this one frame — it is the only place
      // every status change passes through with its serverId already stamped.
      void reconcileLiveActivity(msg.serverId, msg.session)
    })
    // Live agent-phase change within a running turn. Scoped to the session's
    // subscribers, so — unlike session_update — there is no eager list to patch;
    // the open session screen reads it off the session-detail query.
    const unsubPhase = wsManager.onAll('session_phase', (msg) => {
      if (msg.type !== 'session_phase') return
      applySessionPhaseToCache(queryClient, msg.serverId, msg.sessionId, msg.phase)
    })
    // A parent's sub-agent count moved: update the header count without a
    // refetch, whether or not the Sub-agents section is expanded.
    const unsubSubagents = wsManager.onAll('subagents_changed', (msg) => {
      if (msg.type !== 'subagents_changed') return
      applySubagentsChanged(queryClient, msg.serverId, msg.parentId, msg.total)
    })
    // External-session ping: a conversation's JSONL grew, or its outside process
    // started or exited. Patch the cached row so it updates without a refetch.
    const unsubConvUpdated = wsManager.onAll('conversation_updated', (msg) => {
      if (msg.type !== 'conversation_updated') return
      applyConversationUpdate(queryClient, msg.serverId, msg)
    })

    const unsubExternalTurn = wsManager.onAll('external_turn_changed', (msg) => {
      if (msg.type !== 'external_turn_changed') return
      applyExternalTurnChange(queryClient, msg.serverId, msg)
    })
    // No navigation here: the streamer broadcasts session_ready to every paired
    // device and the frame names no initiator, so pushing would yank devices
    // that never started the session into it. Initiating screens navigate
    // themselves (session/new, conversation resume/fork, the pending screen).
    const unsubReady = wsManager.onAll('session_ready', (msg) => {
      if (msg.type !== 'session_ready') return
      clientLog.info('layout.session_ready', 'global listener received (no auto-nav)', {
        sessionId: msg.session.id,
        serverId: msg.serverId,
        projectId: msg.session.projectId,
        projectPath: msg.session.projectPath,
      })
    })
    const unsubStatus = wsManager.onAnyStatusChange((serverId, status) => {
      setConnected(serverId, status === 'connected')
      // Capabilities were read once, when the server was added, and then only
      // when someone opened the servers modal — so a streamer that gained a
      // feature after pairing stayed invisible, and the app told the user to
      // update a server that was already newer than it knew. Every flag on
      // /api/info had this: rawKeys, hostPressure, promptContract, e2ee.
      //
      // Silent, because this is a background probe: a failure keeps the last
      // known capabilities rather than blanking them behind a live socket.
      if (status === 'connected') void refreshServerInfo(serverId, { silent: true })
    })
    const unsubCacheReady = wsManager.onAll('cache_ready', (msg) => {
      if (msg.type !== 'cache_ready') return
      useServerFetchStatusStore.getState().recordReady(msg.serverId)
      void queryClient.invalidateQueries({ queryKey: ['sessions-eager'] })
      void queryClient.invalidateQueries({ queryKey: ['sessions'] })
      void queryClient.invalidateQueries({ queryKey: ['conversations-eager'] })
      void queryClient.invalidateQueries({ queryKey: ['conversations'] })
    })
    const unsubScanProgress = wsManager.onAll('scan_progress', (msg) => {
      if (msg.type !== 'scan_progress') return
      setScanProgress(msg.serverId, msg.scanned, msg.total)
    })
    const unsubCacheAlert = wsManager.onAll('cache_alert', (msg) => {
      if (msg.type !== 'cache_alert') return
      setCacheAlert(msg.serverId, {
        fingerprint: msg.fingerprint,
        severity: msg.severity,
        detectedAt: msg.detectedAt,
        missingCount: msg.missingCount,
        totalRows: msg.totalRows,
      })
    })
    const unsubCacheAlertResolved = wsManager.onAll('cache_alert_resolved', (msg) => {
      if (msg.type !== 'cache_alert_resolved') return
      clearCacheAlert(msg.serverId, msg.fingerprint)
    })
    const unsubHostPressure = wsManager.onAll('host_pressure', (msg) => {
      if (msg.type !== 'host_pressure') return
      if (!isHostPressureLevel(msg.level)) return
      const liveAgents = typeof msg.liveAgents === 'number' && Number.isFinite(msg.liveAgents)
        ? msg.liveAgents
        : 0
      const updatedAt = typeof msg.updatedAt === 'string' ? msg.updatedAt : ''
      const reasons = Array.isArray(msg.reasons) ? parseHostPressureReasons(msg.reasons) : []
      const os = typeof msg.os === 'string' ? parseHostPressureOs(msg.os) : undefined
      setHostPressure(msg.serverId, {
        level: msg.level,
        reasons,
        liveAgents,
        updatedAt,
        ...(os ? { os } : {}),
      })
    })
    const unsubHostPressureCleared = wsManager.onAll('host_pressure_cleared', (msg) => {
      if (msg.type !== 'host_pressure_cleared') return
      clearHostPressure(msg.serverId)
    })

    // Register push tokens for all servers, and again whenever the display
    // language changes — the registration carries it, and the streamer writes
    // notifications in it. Settings hydration changes it once after boot too.
    registerPushTokenForAll(activeServerIds).catch(() => {})
    const reregisterOnLanguage = () => {
      registerPushTokenForAll(activeServerIds).catch(() => {})
    }
    i18n.on('languageChanged', reregisterOnLanguage)

    return () => {
      i18n.off('languageChanged', reregisterOnLanguage)
      unsubUpdate()
      unsubPhase()
      unsubSubagents()
      unsubConvUpdated()
      unsubExternalTurn()
      unsubReady()
      unsubStatus()
      unsubCacheReady()
      unsubScanProgress()
      unsubCacheAlert()
      unsubCacheAlertResolved()
      unsubHostPressure()
      unsubHostPressureCleared()
    }
    // router from expo-router is a stable singleton; setConnected is a stable
    // Zustand setter. Wiring is intentionally scoped to activeServerIds changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeServerIds, relayRoutes])

  // Handle notification taps (native only — expo-notifications has no web API)
  useEffect(() => {
    if (Platform.OS === 'web') return
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      // Allow / Deny: answer first; the session opens either way below.
      void answerFromNotification(response, isKnownServer)
      const target = sessionRouteFromNotificationData(
        response.notification.request.content.data as NotificationData,
        isKnownServer,
      )
      if (target) {
        void resolveTapRoute(target, fetchSessionForTap).then((r) =>
          openLiveSurface(router, currentFocusedPath(), r.path),
        )
      }
    })
    return () => sub.remove()
  }, [router])


  // Cold start: a tap that launched the app is never delivered to the warm
  // handlers above, so the launch URL / notification response has to be read
  // back explicitly. Held until servers hydrate and the navigator has a key,
  // otherwise the push lands before there is a route tree to push onto and
  // AuthGate's redirect stomps it.
  const coldStartHandled = React.useRef(false)
  useEffect(() => {
    if (coldStartHandled.current) return
    if (isLoading || !navState?.key) return
    if (activeServerIds.length === 0) return
    coldStartHandled.current = true

    let cancelled = false
    void (async () => {
      const url = await Linking.getInitialURL()
      const response =
        Platform.OS === 'web' ? null : await Notifications.getLastNotificationResponseAsync()
      if (cancelled) return
      if (response) void answerFromNotification(response, isKnownServer)
      const target = resolveColdStartRoute(
        {
          url: url ?? null,
          notificationData: response
            ? (response.notification.request.content.data as NotificationData)
            : null,
        },
        isKnownServer,
      )
      if (!target) return
      const resolved = await resolveTapRoute(target, fetchSessionForTap)
      if (cancelled) return
      openLiveSurface(router, currentFocusedPath(), resolved.path)
    })()
    return () => {
      cancelled = true
    }
  }, [activeServerIds, isLoading, navState?.key, router])

  return (
    <>
      <CacheAlertSync />
      {children}
    </>
  )
}

/** The session's state at tap time, so a push opens what the session is now. */
function fetchSessionForTap(sessionId: string, serverId: string) {
  return createApiForServer(serverId).get<Session>(`/api/sessions/${sessionId}`)
}

function BiometricLockGate({ children }: { children: React.ReactNode }) {
  const { locked, authenticate } = useBiometricLock()
  const { t } = useTranslation('common')
  if (!locked) return <>{children}</>
  return (
    <View style={lockStyles.container}>
      <Text style={lockStyles.title}>{t('biometricLock.title')}</Text>
      <TouchableOpacity style={lockStyles.btn} onPress={authenticate}>
        <Text style={lockStyles.btnText}>{t('biometricLock.unlock')}</Text>
      </TouchableOpacity>
    </View>
  )
}

const lockStyles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d1117', alignItems: 'center', justifyContent: 'center', gap: 24 },
  title: { color: '#e6edf3', fontSize: 20, fontWeight: '600' },
  btn: { backgroundColor: '#238636', paddingHorizontal: 28, paddingVertical: 12, borderRadius: 8 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '600' },
})

export { DirectionRoot } from '@/lib/direction-root'

export function ThemedStack({ router }: { router: ReturnType<typeof useRouter> }) {
  const theme = useTheme()
  const isGlass = useIsGlass()
  const { isRTL } = useAppDirection()
  const { t } = useTranslation(['common', 'browse', 'settings', 'sessions', 'servers', 'feedback', 'terminal'])
  // expo-router 57.0.4 paints the native screen container with the
  // react-navigation theme's `colors.background`. Its default is opaque light
  // grey; feed it the palette's canvas. The canvas is flat on every theme —
  // the old gradient backdrop cost up to 1.7:1 of secondary-text contrast by
  // scroll position (docs/design/session-list/README.md).
  const navBase = theme.colorMode === 'light' ? NavDefaultTheme : NavDarkTheme
  const navTheme = {
    ...navBase,
    colors: {
      ...navBase.colors,
      background: theme.bg.primary,
    },
  }
  // A transparent header leaves screen content laid out from y=0, behind the
  // title bar. iOS inset-adjusts scroll views for that; Android does not, so
  // every header-shown screen printed its first heading under the title
  // (E2E run 33933929192, feedback_flow). Same call as browse.tsx.
  const headerTransparent = isGlass && Platform.OS !== 'android'
  const stack = (
    <Stack
      screenOptions={{
        headerStyle: headerTransparent ? undefined : { backgroundColor: theme.bg.secondary },
        headerTransparent,
        headerTintColor: theme.text.primary,
        headerShadowVisible: false,
        contentStyle: { backgroundColor: theme.bg.primary },
        animation: isRTL ? 'slide_from_left' : undefined,
        // Native stack headerLeft stays on the I18nManager leading edge;
        // Yoga direction cannot move it. Mirror the caret so the icon at
        // least points toward the stack start in RTL.
        headerLeft: ({ tintColor }) => (
          <Pressable
            onPress={() => goBackOrHub(router)}
            hitSlop={16}
            style={({ pressed }) => ({ paddingHorizontal: 4, opacity: pressed ? 0.5 : 1 })}
            accessibilityLabel={t('common:button.back')}
            testID="header-back"
          >
            <CaretLeft
              size={28}
              color={(typeof tintColor === 'string' ? tintColor : undefined) ?? theme.text.primary}
              mirrored={isRTL}
            />
          </Pressable>
        ),
      }}
    >
      <Stack.Screen name="run-request" options={{ title: t('common:approval.title') }} />
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="onboarding" options={{ headerShown: false }} />
      <Stack.Screen name="pair" options={{ headerShown: false }} />
      <Stack.Screen name="session" options={{ headerShown: false }} />
      <Stack.Screen name="conversation/[id]" options={{ headerShown: false }} />
      <Stack.Screen
        name="live/[id]"
        options={{ title: t('terminal:liveControl.title'), headerShown: true }}
      />
      <Stack.Screen
        name="browse"
        options={{
          presentation: 'modal',
          animation: 'default',
          title: t('browse:screenTitle'),
          headerBackTitle: t('common:button.cancel'),
        }}
      />
      <Stack.Screen
        name="settings"
        options={{ title: t('settings:header.title'), headerShown: true }}
      />
      <Stack.Screen
        name="manage-favorites"
        options={{ title: t('sessions:manageFavorites.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="help-feedback"
        options={{ title: t('feedback:screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="diagnostics"
        options={{ title: t('feedback:diagnostics.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="server-health"
        options={{ title: t('servers:health.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="notification-health"
        options={{ title: t('settings:notificationHealth.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="paired-devices"
        options={{ title: t('settings:pairedDevices.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="backup-restore"
        options={{ title: t('settings:backup.screenTitle'), headerShown: true }}
      />
      <Stack.Screen
        name="project/[id]"
        options={({ route }) => {
          const params = route.params as { id?: string; path?: string }
          const fromPath = params.path
            ? basename(decodeURIComponent(params.path))
            : undefined
          return { title: fromPath ?? params.id ?? 'Project' }
        }}
      />
    </Stack>
  )

  return <NavThemeProvider value={navTheme}>{stack}</NavThemeProvider>
}

// Narrower windows get the plain full-bleed phone layout.

function WebFrame({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  const { width } = useWindowDimensions()
  const split = useWebSplit()
  if (Platform.OS !== 'web') return <>{children}</>
  const framed = width > WEB_MAX_CONTENT_WIDTH
  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        backgroundColor: theme.bg.secondary,
        paddingVertical: framed ? WEB_FRAME_GUTTER : 0,
        paddingHorizontal: split ? WEB_FRAME_GUTTER : 0,
      }}
    >
      <View
        style={{
          flex: 1,
          width: '100%',
          maxWidth: split ? undefined : WEB_MAX_CONTENT_WIDTH,
          backgroundColor: theme.bg.primary,
          borderWidth: framed ? StyleSheet.hairlineWidth : 0,
          borderColor: theme.border,
          borderRadius: framed ? 16 : 0,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </View>
  )
}

// Wide web windows keep the session list docked on the left. It lives outside
// the stack, so opening a session replaces only the right pane. Onboarding and
// pairing are full-screen flows and hide the list.
function WebSplit({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  const split = useWebSplit()
  const segments = useSegments()
  const showList = split && segments[0] !== 'onboarding' && segments[0] !== 'pair'
  if (!showList) return <>{children}</>
  return (
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <View
        style={{
          width: WEB_SPLIT_LIST_WIDTH,
          borderEndWidth: StyleSheet.hairlineWidth,
          borderColor: theme.border,
        }}
      >
        <ProjectsHub />
      </View>
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  )
}

function ThemedStatusBar() {
  const theme = useTheme()
  return <StatusBar style={theme.colorMode === 'light' ? 'dark' : 'light'} />
}

function RootLayout() {
  const router = useRouter()
  const [splashDone, setSplashDone] = useState(!!g.__splashShown)
  const [introVariant, setIntroVariant] = useState<IntroVariant | null>(null)

  // Initialize/tear down crash reporting in lockstep with the consent setting.
  // Runs here (rather than in AuthGate, several layers deeper) so Sentry.init()
  // fires as early as React effects allow — the SDK's App Start tracing span
  // still can't observe a client on the very first frame (Sentry.wrap() runs at
  // module-eval time, before any effect can run, and consent is only known
  // after an async AsyncStorage read), so a one-time "wrap called before init"
  // warning is expected in dev and harmless: it only skips a performance span,
  // and performance tracing is disabled anyway (tracesSampleRate: 0).
  useCrashReportingSync()

  // The native splash stays up while we read whether this version already
  // played the intro, so a returning launch never flashes the full animation.
  useEffect(() => {
    if (splashDone) {
      SplashScreen.hideAsync()
      return
    }
    AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduceMotion) => resolveIntroVariant(currentIntroVersion(), reduceMotion))
      .then(setIntroVariant)
      .finally(() => SplashScreen.hideAsync())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleSplashComplete() {
    if (introVariant === 'full') void markIntroSeen(currentIntroVersion())
    g.__splashShown = true
    setSplashDone(true)
  }

  return (
    <I18nextProvider i18n={i18n}>
    <ThemeProvider>
      <RootErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1 }}>
      <DirectionRoot>
        <WebFrame>
        <KeyboardProvider>
        <SafeAreaProvider>
          {!splashDone && <SplashAnimation variant={introVariant ?? 'hold'} onComplete={handleSplashComplete} />}
          <PersistQueryClientProvider
            client={queryClient}
            persistOptions={{
              persister: queryPersister,
              buster: persistBuster,
              maxAge: 1000 * 60 * 60 * 24 * 7,
              dehydrateOptions: {
                shouldDehydrateMutation: () => false,
                shouldDehydrateQuery: (query) =>
                  query.state.status === 'success' && shouldPersistQuery(query),
              },
            }}
          >
            <AuthGate>
              <BiometricLockGate>
                <ThemedStatusBar />
                <WebSplit>
                  <ThemedStack router={router} />
                </WebSplit>
                <ChatShelf />
                <AlertHost />
                <NavigationLockOverlay />
                <DiagnosticsTermsGate />
              </BiometricLockGate>
            </AuthGate>
          </PersistQueryClientProvider>
        </SafeAreaProvider>
        </KeyboardProvider>
        </WebFrame>
      </DirectionRoot>
      </GestureHandlerRootView>
      </RootErrorBoundary>
    </ThemeProvider>
    </I18nextProvider>
  )
}

// Wrap the root with Sentry so native/JS crashes and touch/nav context (already
// stripped to a privacy-safe minimum by our init config) are captured. `wrap`
// is a passthrough when Sentry is not initialized (consent off / no DSN).
export default sentryWrap(RootLayout)
