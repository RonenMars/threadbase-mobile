import React from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, render, screen, waitFor } from '@testing-library/react-native'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import * as Notifications from 'expo-notifications'
import { AuthGate } from '@/app/_layout'
import { wsManager } from '@/services/ws-client'
import { queryClient } from '@/services/query-client'
import { useDraftsStore } from '@/stores/drafts'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { SessionRow } from '@/components/sessions/hub/SessionRow'
import type { MultiSession, Session } from '@/types/api'

const mockReplace = jest.fn()
const mockPush = jest.fn()

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSegments: () => ['onboarding'],
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/',
  useRootNavigationState: () => ({ key: 'root' }),
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
  DefaultTheme: { colors: {} },
  DarkTheme: { colors: {} },
  Stack: Object.assign(() => null, { Screen: () => null }),
}))
jest.mock('@/stores/servers', () => {
  const state = {
    activeServerIds: ['server-1'],
    isLoading: false,
    servers: {
      'server-1': { id: 'server-1', url: 'http://localhost:8766', apiKey: 'token' },
    } as Record<string, unknown>,
    // The notification-tap handler asks whether the pushed server id is one this
    // app knows before it routes with it.
    getServer: (id: string) => state.servers[id],
    loadPersistedServers: jest.fn(),
    setConnected: jest.fn(),
    setScanProgress: jest.fn(),
    setCacheAlert: jest.fn(),
    clearCacheAlert: jest.fn(),
    setHostPressure: jest.fn(),
    clearHostPressure: jest.fn(),
  }
  const useServersStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  )
  return { useServersStore }
})
jest.mock('@/stores/settings', () => {
  const state = { hydrate: jest.fn().mockResolvedValue(undefined), locale: 'en' }
  const useSettingsStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  )
  return { useSettingsStore }
})
// The row's menu and swipe actions need stores this file does not mock.
jest.mock('@/hooks/useSessionRowActions', () => ({
  useSessionRowActions: () => ({ handleLongPress: jest.fn(), swipe: {}, overlays: null }),
}))
jest.mock('@/stores/sessionNames', () => ({
  useSessionNamesStore: (
    selector: (state: {
      hydrate: () => Promise<void>
      getName: () => undefined
      getOrigin: () => undefined
    }) => unknown,
  ) =>
    selector({
      hydrate: jest.fn().mockResolvedValue(undefined),
      getName: () => undefined,
      getOrigin: () => undefined,
    }),
}))
jest.mock('@/stores/quickAccess', () => ({
  useQuickAccessStore: (selector: (state: { hydrate: () => Promise<void> }) => unknown) =>
    selector({ hydrate: jest.fn().mockResolvedValue(undefined) }),
}))
jest.mock('@/stores/viewPrefs', () => ({
  useViewPrefsStore: (selector: (state: { hydrate: () => Promise<void> }) => unknown) =>
    selector({ hydrate: jest.fn().mockResolvedValue(undefined) }),
}))
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    connect: jest.fn(),
    onAll: jest.fn(() => jest.fn()),
    onAnyStatusChange: jest.fn(() => jest.fn()),
    retain: jest.fn(),
    disconnectAll: jest.fn(),
  },
}))
jest.mock('@/services/push', () => ({
  registerPushTokenForAll: jest.fn().mockResolvedValue(undefined),
  answerFromNotification: jest.fn().mockResolvedValue(false),
}))
jest.mock('@/services/live-activity', () => ({
  adoptRunningActivities: jest.fn().mockResolvedValue(undefined),
  reconcile: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('@/components/servers/CacheAlertSync', () => ({ CacheAlertSync: () => null }))

describe('AuthGate review reload bootstrap', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(
      JSON.stringify({ step: 'welcome', mode: 'review' }),
    )
  })

  it('routes a paired reload back to onboarding review before the home redirect', async () => {
    render(<AuthGate><></></AuthGate>)

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith('/onboarding?mode=review')
    })
    expect(mockReplace).not.toHaveBeenCalledWith('/')
    expect(AsyncStorage.removeItem).not.toHaveBeenCalledWith('threadbase_onboarding_resume')
  })
})

// #957: session_ready is broadcast to every device paired with the streamer, so
// the root listener must not navigate — only the device that started it does.
describe('AuthGate session_ready broadcast', () => {
  type OnAllHandler = Parameters<typeof wsManager.onAll>[1]
  type ResponseListener = (response: {
    notification: { request: { content: { data: { sessionId?: string; serverId?: string } } } }
  }) => void

  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)
  })

  function capturedSessionReadyHandler(): OnAllHandler {
    const call = (wsManager.onAll as jest.Mock).mock.calls.find(([type]) => type === 'session_ready')
    if (!call) throw new Error('AuthGate did not subscribe to session_ready')
    return call[1] as OnAllHandler
  }

  it('does not navigate for a session this device did not start', async () => {
    await render(<AuthGate><></></AuthGate>)
    const onSessionReady = capturedSessionReadyHandler()

    await act(async () => {
      onSessionReady({
        type: 'session_ready',
        serverId: 'server-1',
        session: { id: 'sess_other_device', projectId: 'proj_1' } as Session,
      })
    })

    expect(mockPush).not.toHaveBeenCalled()
    expect(mockReplace).not.toHaveBeenCalledWith(expect.stringContaining('/session/'))
  })

  it('positive control: the harness observes a push from a notification tap', async () => {
    await render(<AuthGate><></></AuthGate>)
    const listener = (Notifications.addNotificationResponseReceivedListener as jest.Mock).mock
      .calls[0][0] as ResponseListener

    await act(async () => {
      listener({
        notification: { request: { content: { data: { sessionId: 'sess_tap', serverId: 'server-1' } } } },
      })
    })

    expect(mockPush).toHaveBeenCalledWith('/session/sess_tap?server=server-1')
  })
})

// A multi-agent stage frame is a session_update without a `session` object. The
// global listener must skip it rather than throw or overwrite the cached row.
describe('AuthGate session_update without a session object', () => {
  type OnAllHandler = Parameters<typeof wsManager.onAll>[1]
  const key = ['session', 'server-1', 'sess_ma']
  const cached = { id: 'sess_ma', status: 'waiting_input', ptyAttached: false } as Session

  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)
    queryClient.setQueryData(key, cached)
  })

  afterEach(() => {
    queryClient.removeQueries({ queryKey: key })
  })

  function capturedSessionUpdateHandler(): OnAllHandler {
    const call = (wsManager.onAll as jest.Mock).mock.calls.find(([type]) => type === 'session_update')
    if (!call) throw new Error('AuthGate did not subscribe to session_update')
    return call[1] as OnAllHandler
  }

  it('ignores a stage frame and leaves the cached session row unchanged', async () => {
    await render(<AuthGate><></></AuthGate>)
    const onSessionUpdate = capturedSessionUpdateHandler()

    expect(() =>
      onSessionUpdate({
        type: 'session_update',
        serverId: 'server-1',
        sessionId: 'sess_ma',
        turnId: 'turn_1',
        stage: 'worker',
        stalledSinceMs: 0,
      }),
    ).not.toThrow()

    expect(queryClient.getQueryData(key)).toBe(cached)
  })

  it('positive control: a session_update with a session still merges into the row', async () => {
    await render(<AuthGate><></></AuthGate>)
    const onSessionUpdate = capturedSessionUpdateHandler()

    await act(async () => {
      onSessionUpdate({
        type: 'session_update',
        serverId: 'server-1',
        session: { id: 'sess_ma', status: 'running' } as Session,
      })
    })

    expect(queryClient.getQueryData<Session>(key)).toEqual({ ...cached, status: 'running' })
  })
})

// A 200 served from cached rows during the startup scan keeps the indexing
// banner up; cache_ready is the signal that ends it.
describe('AuthGate cache_ready', () => {
  type OnAllHandler = Parameters<typeof wsManager.onAll>[1]

  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)
    useServerFetchStatusStore.getState().reset()
  })

  async function deliverCacheReady(serverId: string) {
    await render(<AuthGate><></></AuthGate>)
    const call = (wsManager.onAll as jest.Mock).mock.calls.find(([type]) => type === 'cache_ready')
    if (!call) throw new Error('AuthGate did not subscribe to cache_ready')
    await act(async () => {
      ;(call[1] as OnAllHandler)({ type: 'cache_ready', serverId })
    })
  }

  it('clears the indexing banner for the server that finished and refetches its lists', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
    useServerFetchStatusStore.getState().recordWarmingUp('server-1', 'startup')
    useServerFetchStatusStore.getState().recordWarmingUp('server-2', 'startup')

    await deliverCacheReady('server-1')

    const { statuses } = useServerFetchStatusStore.getState()
    expect(statuses['server-1'].status).toBe('ok')
    expect(statuses['server-2'].status).toBe('warming_up')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['conversations'] })
    invalidate.mockRestore()
  })
})

// The Sub-agents header count follows this frame whether or not the section is expanded.
describe('AuthGate subagents_changed', () => {
  type OnAllHandler = Parameters<typeof wsManager.onAll>[1]

  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)
  })

  it('writes the full total into the matching parent count only', async () => {
    queryClient.setQueryData(['subagent-count', 'server-1', 'p1'], 2)
    queryClient.setQueryData(['subagent-count', 'server-1', 'p2'], 5)
    await render(<AuthGate><></></AuthGate>)
    const call = (wsManager.onAll as jest.Mock).mock.calls.find(([type]) => type === 'subagents_changed')
    if (!call) throw new Error('AuthGate did not subscribe to subagents_changed')
    await act(async () => {
      ;(call[1] as OnAllHandler)({
        type: 'subagents_changed',
        serverId: 'server-1',
        parentId: 'p1',
        total: 3,
        updatedAt: '',
      })
    })
    expect(queryClient.getQueryData(['subagent-count', 'server-1', 'p1'])).toBe(3)
    expect(queryClient.getQueryData(['subagent-count', 'server-1', 'p2'])).toBe(5)
  })
})

// The External dot follows the push alone: the list is not fetched again.
describe('AuthGate external_turn_changed', () => {
  type OnAllHandler = Parameters<typeof wsManager.onAll>[1]
  const key = ['sessions-eager', 'push-test']
  const external: MultiSession = {
    id: 'conv-1',
    serverId: 'server-1',
    status: 'idle',
    ownership: 'external',
    processLiveness: 'alive',
    ptyAttached: false,
    subStatus: null,
    projectPath: '/home/user/app',
    projectName: 'app',
    lastOutput: '',
    elapsedMs: 0,
    promptCount: 0,
    startedAt: '2026-12-01T00:00:00Z',
  }
  const readRows = jest.fn()

  function Rows() {
    const { data } = useQuery<MultiSession[]>(
      { queryKey: key, queryFn: readRows, staleTime: Infinity },
      queryClient,
    )
    return (
      <QueryClientProvider client={queryClient}>
        {data?.map((s) => <SessionRow key={s.id} session={s} />)}
      </QueryClientProvider>
    )
  }

  beforeEach(() => {
    jest.clearAllMocks()
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)
    queryClient.setQueryData(key, [external])
  })

  afterEach(() => {
    queryClient.removeQueries({ queryKey: key })
  })

  it('changes the rendered row with no request', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch')
    await render(
      <AuthGate>
        <Rows />
      </AuthGate>,
    )
    expect(screen.queryByLabelText('External, waiting')).toBeNull()
    const call = (wsManager.onAll as jest.Mock).mock.calls.find(([type]) => type === 'external_turn_changed')
    if (!call) throw new Error('AuthGate did not subscribe to external_turn_changed')

    await act(async () => {
      ;(call[1] as OnAllHandler)({
        type: 'external_turn_changed',
        serverId: 'server-1',
        conversationId: 'conv-1',
        externalTurn: {
          state: 'waiting',
          updatedAt: '2026-12-01T00:00:01Z',
          source: 'claude-registry',
          confidence: 'inferred',
        },
      })
    })

    await waitFor(() => expect(screen.getByLabelText('External, waiting')).toBeTruthy())
    expect(readRows).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('unsubscribes on unmount', async () => {
    const unsubscribe = jest.fn()
    ;(wsManager.onAll as jest.Mock).mockImplementation((type: string) =>
      type === 'external_turn_changed' ? unsubscribe : jest.fn(),
    )
    const view = await render(<AuthGate><></></AuthGate>)
    await view.unmount()
    expect(unsubscribe).toHaveBeenCalled()
    ;(wsManager.onAll as jest.Mock).mockImplementation(() => jest.fn())
  })
})

// The draft mark on session rows reads the drafts store, which is only filled from
// SecureStore by hydrate; without a startup call a cold start shows no marks until a
// composer happens to mount.
describe('AuthGate startup hydrate', () => {
  it('hydrates the drafts store at startup', async () => {
    const original = useDraftsStore.getState().hydrate
    const hydrate = jest.fn().mockResolvedValue(undefined)
    useDraftsStore.setState({ hydrate })
    ;(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null)

    await render(<AuthGate><></></AuthGate>)

    expect(hydrate).toHaveBeenCalled()
    useDraftsStore.setState({ hydrate: original })
  })
})
