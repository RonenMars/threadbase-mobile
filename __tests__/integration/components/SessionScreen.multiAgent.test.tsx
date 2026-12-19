/**
 * SessionScreen — multi-agent sessions (#1629).
 *
 * A multi-agent session has no PTY (`ptyAttached: false`) and reads `running` /
 * `waiting_input`, which every PTY gate on this screen treats as "detached":
 * the Overtake screen, the history redirect, the starting spinner. With the
 * setting on it opens as a conversation instead; with it off, or on a session
 * the streamer does not mark `multiAgent`, nothing changes.
 */
import React from 'react'
import { Alert } from 'react-native'
import { act, fireEvent, render, cleanup } from '@testing-library/react-native'
import { createWrapper } from '@/test-utils'

const mockReplace = jest.fn()
const mockForceReconnect = jest.fn()
const mockSendKeys = jest.fn()
const mockStopSession = jest.fn()
const mockCancelRun = { mutate: jest.fn(), isPending: false }
const mockSettings = { sessionView: 'chat', multiAgentSessions: false }
const mockParams: Record<string, string> = { id: 'sess-ma', server: 'srv1' }
let mockSession: Record<string, unknown> = {}

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    getPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}))
jest.mock('@/components/conversation/MultiAgentConversationView', () => {
  const { Text } = require('react-native')
  return {
    MultiAgentConversationView: ({ sessionId }: { sessionId: string }) => (
      <Text testID="multi-agent-view">{sessionId}</Text>
    ),
  }
})
jest.mock('@/components/conversation/LiveConversationView', () => ({ LiveConversationView: () => null }))
jest.mock('@/components/terminal/TerminalView', () => ({ TerminalView: () => null }))
jest.mock('@/components/terminal/MatrixRain', () => ({ MatrixRain: () => null }))
jest.mock('@/hooks/useSession', () => ({
  useSessionDetail: () => ({ data: mockSession, isLoading: false }),
}))
jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({
    setModel: { mutate: jest.fn(), error: null, isPending: false },
    setEffort: { mutate: jest.fn(), error: null, isPending: false },
    sendInput: { mutate: jest.fn() },
    sendKeys: { mutate: mockSendKeys, isPending: false },
    adoptSession: { mutate: jest.fn(), isPending: false },
    stopSession: { mutate: mockStopSession, isPending: false },
    cancelRun: mockCancelRun,
  }),
}))
jest.mock('@/hooks/useTerminalStream', () => ({
  useTerminalStream: () => ({ lines: [], isStreaming: false, isLoadingHistory: false, clear: jest.fn() }),
}))
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    getClient: () => ({ on: jest.fn(() => jest.fn()) }),
    forceReconnect: (...args: string[]) => mockForceReconnect(...args),
    send: jest.fn(),
    status: () => 'connected',
    onAnyStatusChange: () => () => {},
    reconnectAttempt: () => 0,
    onAnyReconnectAttempt: () => () => {},
  },
}))
jest.mock('@/stores/servers', () => ({
  useServersStore: (sel: (s: { activeServerIds: string[]; servers: Record<string, unknown> }) => unknown) =>
    sel({ activeServerIds: ['srv1'], servers: { srv1: {} } }),
}))
jest.mock('@/stores/loading-state', () => ({ useLoadingStateStore: () => 0 }))
jest.mock('@/stores/sessionNames', () => ({
  useSessionNamesStore: (sel: (s: { getName: () => undefined }) => unknown) => sel({ getName: () => undefined }),
}))
jest.mock('@/stores/quickAccess', () => {
  const store = { favorites: [], pinItem: jest.fn(), unpinItem: jest.fn() }
  return {
    useQuickAccessStore: (sel?: (s: typeof store) => unknown) => (sel ? sel(store) : store),
    buildFavoriteId: () => 'fav-id',
  }
})
jest.mock('@/hooks/useSessionName', () => ({ useRenameSession: () => ({ mutate: jest.fn() }) }))
jest.mock('@/stores/settings', () => ({
  useSettingsStore: (sel?: (s: typeof mockSettings) => unknown) => (sel ? sel(mockSettings) : mockSettings),
}))
jest.mock('expo-router', () => ({
  useFocusEffect: (cb: () => void | (() => void)) => {
    require('react').useEffect(() => cb(), [cb])
  },
  useIsFocused: () => true,
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: mockReplace, back: jest.fn(), push: jest.fn() }),
  useNavigation: () => ({ setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) }),
}))

// eslint-disable-next-line import/first
import SessionDetailScreen from '@/app/session/[id]'
// eslint-disable-next-line import/first
import { NetworkError } from '@/services/api-client'

const CONV_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const multiAgentSession = {
  id: 'sess-ma',
  status: 'waiting_input',
  ptyAttached: false,
  promptCount: 1,
  elapsedMs: 0,
  conversationId: CONV_ID,
  multiAgent: true,
}

describe('SessionScreen — multi-agent sessions', () => {
  beforeEach(() => {
    mockReplace.mockClear()
    mockForceReconnect.mockClear()
    mockSendKeys.mockClear()
    mockStopSession.mockClear()
    mockCancelRun.mutate.mockReset()
    mockCancelRun.isPending = false
    mockSettings.multiAgentSessions = false
    delete mockParams.starting
    mockSession = { ...multiAgentSession }
  })
  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('opens a multi-agent session as its conversation when the setting is on', async () => {
    mockSettings.multiAgentSessions = true
    const { getByTestId } = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    // A resumed session keeps the old conversationId; its new turns live under the session id.
    expect(getByTestId('multi-agent-view').props.children).toBe('sess-ma')
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('opens it on a fresh start instead of waiting for a PTY that never attaches', async () => {
    mockSettings.multiAgentSessions = true
    mockParams.starting = '1'
    mockSession = { ...multiAgentSession, status: 'running', promptCount: 0, conversationId: undefined }
    const { getByTestId } = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(getByTestId('multi-agent-view').props.children).toBe('sess-ma')
  })

  it('does not arm the waking backstop, which would force a reconnect per tick', async () => {
    jest.useFakeTimers()
    mockSettings.multiAgentSessions = true
    mockSession = { ...multiAgentSession, status: 'running', promptCount: 0 }
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    await act(async () => {
      await jest.advanceTimersByTimeAsync(16_000)
    })
    expect(mockForceReconnect).not.toHaveBeenCalled()
  })

  it('stays on the conversation when an idle multi-agent session would redirect to history', async () => {
    mockSettings.multiAgentSessions = true
    mockSession = { ...multiAgentSession, status: 'idle' }
    const { getByTestId } = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(getByTestId('multi-agent-view')).toBeTruthy()
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('leaves the session alone when the setting is off', async () => {
    const { queryByTestId } = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(queryByTestId('multi-agent-view')).toBeNull()
  })

  it('leaves a session from an older streamer alone even with the setting on', async () => {
    mockSettings.multiAgentSessions = true
    mockSession = { ...multiAgentSession, status: 'idle', multiAgent: undefined }
    const { queryByTestId } = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(queryByTestId('multi-agent-view')).toBeNull()
    // The existing idle+detached path still redirects to history.
    expect(mockReplace).toHaveBeenCalledWith(`/conversation/${CONV_ID}?server=srv1`)
  })

  describe('the stop button', () => {
    const open = async (session: Record<string, unknown>) => {
      mockSettings.multiAgentSessions = true
      mockSession = { ...multiAgentSession, ...session }
      return render(<SessionDetailScreen />, { wrapper: createWrapper() })
    }

    it.each([
      ['waits on a card', { status: 'waiting_input', currentTurnId: 't1' }, true],
      ['runs', { status: 'running', currentTurnId: 't1' }, true],
      ['runs on a streamer without currentTurnId', { status: 'running' }, true],
      ['ended, whatever the status still says', { status: 'running', currentTurnId: null }, false],
      ['is at rest', { status: 'waiting_input' }, false],
    ])('shows only while a run is in progress: the session %s', async (_, session, shown) => {
      const view = await open(session)
      expect(view.queryByTestId('session-stop-button') != null).toBe(shown)
    })

    it('cancels the run and leaves the session open (AE25)', async () => {
      const view = await open({ status: 'waiting_input', currentTurnId: 't1' })
      const button = view.getByLabelText('Stop run')
      await fireEvent.press(button)
      expect(mockCancelRun.mutate).toHaveBeenCalledTimes(1)
      expect(mockSendKeys).not.toHaveBeenCalled()
      expect(mockStopSession).not.toHaveBeenCalled()
      expect(view.getByTestId('multi-agent-view')).toBeTruthy()
    })

    it('takes no second tap while the first request is in flight', async () => {
      mockCancelRun.isPending = true
      const view = await open({ status: 'running', currentTurnId: 't1' })
      await fireEvent.press(view.getByTestId('session-stop-button'))
      expect(mockCancelRun.mutate).not.toHaveBeenCalled()
    })

    it.each([
      [new NetworkError('x', 'RUN_STOP_UNSUPPORTED', undefined, 409), "This worker can't stop a run. End the session instead."],
      [new NetworkError('x', 'TEMPORAL_UNAVAILABLE', undefined, 503), "The streamer can't reach the worker right now, so the run goes on. Try again in a moment."],
      [new NetworkError('x'), "Couldn't stop the run. Check your connection and try again."],
    ])('says why a stop was refused', async (error, message) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
      mockCancelRun.mutate.mockImplementation((_: undefined, opts: { onError: (err: Error) => void }) => opts.onError(error))
      const view = await open({ status: 'running', currentTurnId: 't1' })
      await fireEvent.press(view.getByTestId('session-stop-button'))
      expect(alert).toHaveBeenCalledWith('Stop run', message)
      alert.mockRestore()
    })
  })
})
