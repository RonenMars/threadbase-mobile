/**
 * SessionScreen — the sub-agents accordion sits under the live status bar,
 * keyed on the session's conversation (bound id first), and only once one exists.
 */
import React, { type EffectCallback } from 'react'
import { render, screen } from '@testing-library/react-native'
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
  LiveConversationView: () => null,
}))
jest.mock('@/components/terminal/TerminalView', () => ({
  TerminalView: () => null,
}))
jest.mock('@/components/conversation/SubagentSection', () => {
  const { Text } = require('react-native')
  return {
    SubagentSection: ({ serverId, parentId, active }: { serverId: string; parentId: string; active?: boolean }) => (
      <Text testID="subagent-section" accessibilityHint={String(active)}>{`${serverId}:${parentId}`}</Text>
    ),
  }
})
jest.mock('@/components/terminal/MatrixRain', () => ({ MatrixRain: () => null }))
let mockIsFocused = true
let mockConversation: { boundConversationId?: string; conversationId?: string } = {}
const mockSetSessionView = jest.fn()
jest.mock('@/hooks/useSession', () => ({
  useSessionDetail: () => ({
    data: {
      id: 'sess-live',
      ptyAttached: true,
      status: 'waiting_input',
      ...mockConversation,
      projectName: 'my-project',
      promptCount: 3,
      elapsedMs: 5000,
      failureReason: null,
      provider: 'claude',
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
  useSettingsStore: () => ({ sessionView: 'chat', setSessionView: mockSetSessionView }),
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
    useIsFocused: () => mockIsFocused,
  }
})
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}))

// eslint-disable-next-line import/first
import SessionDetailScreen from '@/app/session/[id]'

describe('SessionScreen — sub-agents accordion', () => {
  it('shows it for the bound conversation, ahead of the placeholder id', async () => {
    mockConversation = { boundConversationId: 'bound-1', conversationId: 'placeholder' }
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(screen.getByTestId('subagent-section').props.children).toBe('srv1:bound-1')
  })

  it('falls back to the conversation id', async () => {
    mockConversation = { conversationId: 'conv-1' }
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(screen.getByTestId('subagent-section').props.children).toBe('srv1:conv-1')
  })

  // Web keeps every visited screen mounted in the stack; a blurred one must stop the count poll.
  it('is inactive while the screen is not focused', async () => {
    mockConversation = { conversationId: 'conv-1' }
    try {
      await render(<SessionDetailScreen />, { wrapper: createWrapper() })
      expect(screen.getByTestId('subagent-section').props.accessibilityHint).toBe('true')
      mockIsFocused = false
      await screen.rerender(<SessionDetailScreen />)
      expect(screen.getByTestId('subagent-section').props.accessibilityHint).toBe('false')
    } finally {
      mockIsFocused = true
    }
  })

  it('is absent before the session has a conversation', async () => {
    mockConversation = {}
    await render(<SessionDetailScreen />, { wrapper: createWrapper() })
    expect(screen.queryByTestId('subagent-section')).toBeNull()
  })
})
