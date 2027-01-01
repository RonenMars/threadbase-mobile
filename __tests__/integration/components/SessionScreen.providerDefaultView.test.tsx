/**
 * SessionScreen — default view mode per provider.
 *
 * Every provider, Cursor included, follows the global setting (chat).
 * It can be switched with the header chip.
 *
 * Muse has no terminal at all, so it is the exception: chat whatever the
 * global setting says, with nothing offered that only makes sense on a PTY.
 */
import React, { type EffectCallback } from 'react'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { createWrapper } from '@/test-utils'

// ── heavy native deps ────────────────────────────────────────────────────────
jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    getPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}))
jest.mock('@/components/conversation/LiveConversationView', () => ({
  LiveConversationView: () => {
    const { View } = require('react-native')
    return <View testID="live-conversation-view" />
  },
}))
jest.mock('@/components/terminal/TerminalView', () => ({
  TerminalView: () => {
    const { View } = require('react-native')
    return <View testID="terminal-view" />
  },
}))
jest.mock('@/components/terminal/MatrixRain', () => ({ MatrixRain: () => null }))
let mockProvider = 'claude'
let mockGlobalView: 'chat' | 'terminal' = 'chat'
let mockSessionExtra: Record<string, unknown> = {}
const mockSetSessionView = jest.fn()
jest.mock('@/hooks/useSession', () => ({
  useSessionDetail: () => ({
    data: {
      id: 'sess-live',
      ptyAttached: true,
      status: 'waiting_input',
      conversationId: 'conv-1',
      projectName: 'my-project',
      promptCount: 3,
      elapsedMs: 5000,
      failureReason: null,
      provider: mockProvider,
      ...mockSessionExtra,
    },
    isLoading: false,
  }),
}))
jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({ sendInput: { mutate: jest.fn() }, adoptSession: { mutate: jest.fn() }, sendKeys: { mutate: jest.fn(), isPending: false }, stopSession: { mutate: jest.fn(), isPending: false }, setModel: { mutate: jest.fn(), error: null, isPending: false }, setEffort: { mutate: jest.fn(), error: null, isPending: false } }),
}))
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    getClient: () => null,
    forceReconnect: jest.fn(),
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
jest.mock('@/stores/loading-state', () => ({
  useLoadingStateStore: () => 0,
}))
jest.mock('@/stores/sessionNames', () => ({
  useSessionNamesStore: (sel: (s: { getName: () => undefined }) => unknown) =>
    sel({ getName: () => undefined }),
}))
jest.mock('@/stores/quickAccess', () => {
  const store = { favorites: [], pinItem: jest.fn(), unpinItem: jest.fn() }
  return {
    useQuickAccessStore: (sel?: (s: typeof store) => unknown) => sel ? sel(store) : store,
    buildFavoriteId: () => 'fav-id',
  }
})
jest.mock('@/hooks/useSessionName', () => ({
  useRenameSession: () => ({ mutate: jest.fn() }),
}))
jest.mock('@/stores/settings', () => ({
  useSettingsStore: () => ({ sessionView: mockGlobalView, setSessionView: mockSetSessionView }),
}))
jest.mock('expo-router', () => {
  const React = require('react')
  return {
    useLocalSearchParams: () => ({ id: 'sess-live', server: 'srv1' }),
    useRouter: () => ({ replace: jest.fn(), back: jest.fn() }),
    useNavigation: () => ({ setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) }),
    useFocusEffect: (cb: EffectCallback) => {
      React.useEffect(() => cb(), [cb])
    },
    useIsFocused: () => true,
  }
})
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}))

// eslint-disable-next-line import/first
import SessionDetailScreen from '@/app/session/[id]'

describe('SessionScreen — default view mode per provider', () => {
  beforeEach(() => {
    mockSetSessionView.mockClear()
    mockGlobalView = 'chat'
    mockSessionExtra = {}
  })

  const chipLabel = () => screen.getByTestId('session-view-mode-chip').props.accessibilityLabel

  it.each(['claude', 'cursor'])('opens a %s session in Chat', async (provider) => {
    mockProvider = provider
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(chipLabel()).toBe('Chat')
  })

  it.each(['claude', 'cursor'])('lets a %s session switch to Terminal via the global setting', async (provider) => {
    mockProvider = provider
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    await fireEvent.press(screen.getByTestId('session-view-mode-chip'))
    expect(mockSetSessionView).toHaveBeenCalledWith('terminal')
  })

  describe('Muse', () => {
    beforeEach(() => {
      mockProvider = 'muse'
    })

    it('opens in Chat even when the global setting is Terminal, with no view chip', async () => {
      mockGlobalView = 'terminal'
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.getByTestId('live-conversation-view')).toBeTruthy()
      expect(screen.queryByTestId('terminal-view')).toBeNull()
      expect(screen.queryByTestId('session-view-mode-chip')).toBeNull()
    })

    it('still opens in Chat before the streamer reports a conversation id', async () => {
      mockSessionExtra = { conversationId: undefined }
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.getByTestId('live-conversation-view')).toBeTruthy()
      expect(screen.queryByTestId('terminal-view')).toBeNull()
    })

    it('offers neither the raw keyboard nor a copy of the empty terminal', async () => {
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      await fireEvent.press(screen.getByTestId('session-overflow-menu'))
      expect(screen.getByTestId('session-hard-reload')).toBeTruthy()
      expect(screen.queryByTestId('session-raw-keys')).toBeNull()
      expect(screen.queryByTestId('terminal-copy-all')).toBeNull()
    })

    it('keeps the view chip and the raw keyboard for Claude', async () => {
      mockProvider = 'claude'
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.getByTestId('session-view-mode-chip')).toBeTruthy()
      await fireEvent.press(screen.getByTestId('session-overflow-menu'))
      expect(screen.getByTestId('session-raw-keys')).toBeTruthy()
    })

    // A failed turn (not logged in) leaves the session alive and waiting. The
    // reason used to render only for sessions that had ended, so it read as silence.
    it('shows why a turn failed on the live session, without calling it ended', async () => {
      mockSessionExtra = { failureReason: 'not logged in' }
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.getByTestId('session-failure-reason')).toHaveTextContent('not logged in')
      expect(screen.getByTestId('live-conversation-view')).toBeTruthy()
      expect(screen.queryByText('Session ended')).toBeNull()
    })

    it('shows no failure banner when the last turn succeeded', async () => {
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.queryByTestId('session-failure-reason')).toBeNull()
    })
  })
})
