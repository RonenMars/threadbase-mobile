import React from 'react'
import { act, fireEvent, render } from '@testing-library/react-native'
import { ProjectsHub } from '@/app/index'
import { useAlertStore } from '@/stores/alerts'
import { useErrorSheetStore } from '@/stores/errorSheet'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { seedServerFailure } from '@/test-utils/serverFailure'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import { createWrapper } from '@/test-utils'
import { serverCause } from '@/types/alerts'

let mockWsStatus = 'disconnected'
// ProjectsHub calls useLiveInstanceCount unconditionally in its body, so this
// counts renders of the root component and nothing below it.
let mockHubRenders = 0
let mockNoSessions = false
let mockConversationsLoading = false

jest.mock('@/lib/openTrace', () => ({
  ...jest.requireActual('@/lib/openTrace'),
  useLiveInstanceCount: (name: string) => {
    if (name === 'ProjectsHub') mockHubRenders++
  },
}))

jest.mock('@/services/ws-client', () => ({
  wsManager: {
    status: () => mockWsStatus,
    lastError: () => null,
    onAnyStatusChange: () => () => {},
  },
}))

jest.mock('@/hooks/useSessionName', () => ({
  useFetchSessionNames: () => {},
  SessionNamesSyncer: () => null,
}))

jest.mock('@/hooks/useProjectSummaries', () => ({
  useProjectSummaries: () => ({
    summaries: [],
    unsupportedServerIds: [],
    isLoading: false,
    isFetching: false,
  }),
}))

jest.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({
    data: undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: jest.fn(),
    isLoading: mockConversationsLoading,
    isFetching: mockConversationsLoading,
  }),
  useConversationSearch: () => ({ data: undefined }),
}))

jest.mock('@/hooks/useSession', () => {
  const startedAt = '2026-09-14T10:00:00.000Z'
  const session = (id: string, serverId: string) => ({
    id,
    serverId,
    status: 'idle',
    ptyAttached: false,
    subStatus: null,
    projectPath: '/tmp/p',
    projectName: 'p',
    lastOutput: '',
    elapsedMs: 1000,
    promptCount: 1,
    startedAt,
    sessionName: `Session ${id}`,
  })
  return {
    useEagerSessions: () => ({
      sessions: mockNoSessions ? [] : [session('a1', 'srv-1'), session('b1', 'srv-2')],
      isDone: true,
      loaded: 2,
      total: 2,
      inFlightCount: 0,
      refetch: jest.fn(),
      retryFailed: jest.fn(),
      isRetrying: false,
    }),
  }
})

function seedTwoServers() {
  useServersStore.setState({
    servers: {
      'srv-1': { id: 'srv-1', url: 'http://one', apiKey: 'k', label: 'MacBook Pro', isConnected: true, serverInfo: null, connectionError: null },
      'srv-2': { id: 'srv-2', url: 'http://two', apiKey: 'k', label: 'studio-linux', isConnected: true, serverInfo: null, connectionError: null },
    },
    activeServerIds: ['srv-1', 'srv-2'],
    displayedServerIds: ['srv-1', 'srv-2'],
    hasEverHadServer: true,
    isLoading: false,
  })
}

describe('home inline-first failures', () => {
  beforeEach(() => {
    useAlertStore.getState().reset()
    useServerFetchStatusStore.getState().reset()
    useErrorSheetStore.setState({ open: false, serversStatusOpen: false })
    mockWsStatus = 'disconnected'
    mockHubRenders = 0
    mockNoSessions = false
    mockConversationsLoading = false
    seedTwoServers()
  })

  afterEach(() => {
    useAlertStore.getState().reset()
    useServerFetchStatusStore.getState().reset()
    useServersStore.setState({ servers: {}, activeServerIds: [], displayedServerIds: [], hasEverHadServer: false })
  })

  it('keeps the list and omits the old offline banner when some servers fail', async () => {
    seedServerFailure('srv-1')
    const { getByTestId, queryByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    expect(queryByTestId('server-offline-banner')).toBeNull()
    expect(queryByTestId('stale-scope-banner')).toBeNull()
    expect(getByTestId('server-failure-srv-1')).toBeTruthy()
    expect(getByTestId('now-list-scroll')).toBeTruthy()
  })

  // The banner claims its server's cause, so globalSurface() sees no global
  // error and the status sheet stays shut. Without a fallback the button is a
  // silent no-op — the whole point of offering it.
  it('opens the servers modal from a failed server banner', async () => {
    seedServerFailure('srv-1')
    useAlertStore.getState().upsert({
      id: 'srv-1',
      cause: serverCause('srv-1'),
      level: 'error',
      title: 'MacBook Pro',
      message: 'down',
      timeout: null,
    })
    // The surviving server must be genuinely healthy: a disconnected socket
    // raises its own warning, and any unclaimed warning keeps the sheet
    // openable, hiding the defect this test is about.
    mockWsStatus = 'connected'
    const { getByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    expect(useErrorSheetStore.getState().serversStatusOpen).toBe(false)
    fireEvent.press(getByTestId('server-failure-srv-1-details'))
    expect(useErrorSheetStore.getState().serversStatusOpen).toBe(true)
  })

  it('shows the stale-scope banner, keeps the list, and hides the pill when every server is down', async () => {
    seedServerFailure('srv-1')
    seedServerFailure('srv-2')
    useAlertStore.getState().upsert({
      id: 'srv-1',
      cause: serverCause('srv-1'),
      level: 'error',
      title: 'MacBook Pro',
      message: 'down',
      timeout: null,
    })
    useAlertStore.getState().upsert({
      id: 'srv-2',
      cause: serverCause('srv-2'),
      level: 'error',
      title: 'studio-linux',
      message: 'down',
      timeout: null,
    })
    const { getByTestId, queryByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    expect(getByTestId('stale-scope-banner')).toBeTruthy()
    expect(getByTestId('now-list-scroll')).toBeTruthy()
    expect(queryByTestId('server-failure-srv-1')).toBeNull()
    expect(queryByTestId('status-pill')).toBeNull()
  })

  it('switches to the board from the header, hides the tabs, and comes back', async () => {
    useSettingsStore.setState({ boardOpen: false })
    const { getByTestId, queryByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    await fireEvent.press(getByTestId('header-board-btn'))
    expect(getByTestId('phone-board')).toBeTruthy()
    expect(useSettingsStore.getState().boardOpen).toBe(true)
    expect(queryByTestId('now-list-scroll')).toBeNull()
    await fireEvent.press(getByTestId('header-board-btn'))
    expect(queryByTestId('phone-board')).toBeNull()
    expect(getByTestId('now-list-scroll')).toBeTruthy()
  })

  // ADR 0001 step 4: a status tick must wake the leaf that shows it, not the
  // whole Hub. Only the all-servers-down flip is allowed to reach the root.
  it('does not re-render the hub root when one server changes fetch status', async () => {
    mockWsStatus = 'connected'
    await render(<ProjectsHub />, { wrapper: createWrapper() })
    const baseline = mockHubRenders

    await act(async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv-2', 'startup')
    })
    await act(async () => {
      useServerFetchStatusStore.getState().recordFailure('srv-1', new Error('offline'))
    })
    await act(async () => {
      useServerFetchStatusStore.getState().recordReady('srv-2')
    })

    expect(mockHubRenders).toBe(baseline)
  })

  // Conversations retry an unreachable server for a long time; the blocking
  // modal must not wait them out once every server has already failed.
  it('drops the blocking loader once every server has failed', async () => {
    mockNoSessions = true
    mockConversationsLoading = true
    seedServerFailure('srv-1')
    const { getByTestId, queryByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    expect(getByTestId('sessions-loading-overlay')).toBeTruthy()

    await act(async () => {
      seedServerFailure('srv-2')
    })
    expect(queryByTestId('sessions-loading-overlay')).toBeNull()
  })

  it('hides the New session FAB while the server picker is open', async () => {
    const { getByTestId, queryByTestId } = await render(<ProjectsHub />, { wrapper: createWrapper() })
    await fireEvent.press(getByTestId('fab-new-session'))
    expect(getByTestId('new-session-server-0')).toBeTruthy()
    expect(queryByTestId('fab-new-session')).toBeNull()
  })
})
