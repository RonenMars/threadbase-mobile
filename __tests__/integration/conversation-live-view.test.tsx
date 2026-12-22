/**
 * Read-only live conversation view (app/conversation/[id].tsx).
 *
 * P2.2 — external-session frames (keyed by the conversation UUID in sessionId)
 * append to the transcript; frames for another conversation are ignored; a line
 * that arrives over WS and again via the REST drain is not duplicated; the
 * additive conversation_updated push triggers a delta drain.
 * P2.1 — the freshness poll runs only while the screen is focused AND the app is
 * foregrounded.
 * The view is strictly read-only: no composer.
 *
 * useConversation is mocked (its own drain is covered by useConversations
 * tests) so triggerDelta is an observable spy; useConversationStream is REAL,
 * driven through the mocked ws-client.
 */
import React from 'react'
import { AppState } from 'react-native'
import { render, act, fireEvent, type RenderResult } from '@testing-library/react-native'
import { useIsFocused, useLocalSearchParams } from 'expo-router'
import ConversationDetailScreen from '@/app/conversation/[id]'
import { useServersStore } from '@/stores/servers'
import { createWrapper } from '@/test-utils'
import type { Message } from '@/types/api'

// ── observable delta trigger + controllable REST history ─────────────────────
const mockTriggerDelta = jest.fn()
const mockConversationRef: { current: unknown } = { current: null }
const mockUseConversationOpts: { current: { drainEnabled?: boolean } | undefined } = { current: undefined }

jest.mock('@/hooks/useConversations', () => ({
  useConversation: (_serverId: string, _id: string, opts?: { drainEnabled?: boolean }) => {
    mockUseConversationOpts.current = opts
    return {
      data: mockConversationRef.current,
      isLoading: false,
      error: null,
      refetch: jest.fn(),
      fetchNextPage: jest.fn(),
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNewerPage: jest.fn(),
      isFetchingNewerPage: false,
      totalMessages: 0,
      loadedMessages: 0,
      triggerDelta: mockTriggerDelta,
    }
  },
}))

const mockSubagentSectionProps: { current: { active?: boolean } | undefined } = { current: undefined }
jest.mock('@/components/conversation/SubagentSection', () => ({
  SubagentSection: (props: { active?: boolean }) => {
    mockSubagentSectionProps.current = props
    return null
  },
}))

// ── ws-client: shared handler registry so getClient()'s per-call objects all
// register into one place; `emit` fans a frame out to subscribers. ────────────
const mockWsHandlers = new Map<string, Set<(msg: unknown) => void>>()
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    getClient: () => ({
      on: (type: string, handler: (msg: unknown) => void) => {
        if (!mockWsHandlers.has(type)) mockWsHandlers.set(type, new Set())
        mockWsHandlers.get(type)!.add(handler)
        return () => mockWsHandlers.get(type)?.delete(handler)
      },
      status: () => 'connected',
      send: jest.fn(),
    }),
    onAnyStatusChange: () => () => {},
  },
}))

function emit(type: string, msg: unknown) {
  mockWsHandlers.get(type)?.forEach((h) => h(msg))
}

jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({ resume: { mutate: jest.fn(), isPending: false, isError: false } }),
}))

// Surface each message's first text block so the transcript is assertable.
jest.mock('@/components/conversation/MessageItem', () => ({
  MessageItem: ({ message }: { message: Message }) => {
    const { Text: RNText } = jest.requireActual('react-native')
    const textBlock = message.content.find((b: { type: string }) => b.type === 'text') as
      | { type: 'text'; text: string }
      | undefined
    if (!textBlock) return null
    return <RNText testID="message-text">{textBlock.text}</RNText>
  },
}))

function histMsg(index: number, uuid: string, text: string): Message {
  return {
    id: `conv-1-${index}`,
    uuid,
    messageIndex: index,
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: [{ type: 'text', text }],
    timestamp: `2026-07-19T10:00:0${index}Z`,
    is_sidechain: false,
    parent_uuid: null,
  }
}

function makeConversation(messages: Message[]) {
  return {
    id: 'conv-1',
    title: 'Live Convo',
    projectPath: '/tmp/p',
    messageCount: messages.length,
    lastActivity: '2026-07-19T12:00:00Z',
    resumable: true,
    provider: 'claude-code' as const,
    messages,
  }
}

// A raw Claude JSONL user line (content as a bare string, matching Claude Code).
function claudeUserLine(uuid: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    timestamp: '2026-07-19T12:00:00Z',
    message: { role: 'user', content: text },
  })
}

function seedServer() {
  useServersStore.setState({
    servers: {
      srv1: {
        id: 'srv1',
        url: 'http://stub',
        apiKey: 'k',
        label: 'SRV1',
        isConnected: true,
        serverInfo: null,
        connectionError: null,
      },
    },
    activeServerIds: ['srv1'],
    displayedServerIds: ['srv1'],
  } as never)
}

// Flush passive effects (and FlashList's cell-render timer) inside act.
async function settle(ms = 600) {
  await act(async () => {
    jest.advanceTimersByTime(ms)
  })
}

describe('conversation live view — transcript merge (P2.2)', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    seedServer()
    mockWsHandlers.clear()
    mockTriggerDelta.mockClear()
    mockConversationRef.current = makeConversation([histMsg(0, 'h0', 'hello historical')])
    ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'conv-1', server: 'srv1' })
  })
  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  it('appends streamed conversation_events for the viewed conversation', async () => {
    const root: RenderResult = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await settle()
    expect(root.getByText('hello historical')).toBeTruthy()

    await act(async () => {
      emit('conversation_events', {
        type: 'conversation_events',
        sessionId: 'conv-1',
        lines: [claudeUserLine('L0', 'live streamed line')],
      })
    })
    await settle()

    expect(root.getByText('live streamed line')).toBeTruthy()
  })

  it('ignores frames for a different conversation id', async () => {
    const root: RenderResult = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await settle()

    await act(async () => {
      emit('conversation_events', {
        type: 'conversation_events',
        sessionId: 'other-conv',
        lines: [claudeUserLine('X', 'from another convo')],
      })
    })
    await settle()

    expect(root.queryByText('from another convo')).toBeNull()
    expect(root.getByText('hello historical')).toBeTruthy()
  })

  it('does not duplicate a line delivered over WS and again via REST history', async () => {
    mockConversationRef.current = makeConversation([
      histMsg(0, 'h0', 'hello'),
      histMsg(1, 'dup-uuid', 'echoed turn'),
    ])
    const root: RenderResult = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await settle()
    expect(root.getAllByText('echoed turn')).toHaveLength(1)

    await act(async () => {
      emit('conversation_event', {
        type: 'conversation_event',
        sessionId: 'conv-1',
        line: claudeUserLine('dup-uuid', 'echoed turn'),
      })
    })
    await settle()

    expect(root.getAllByText('echoed turn')).toHaveLength(1)
  })

  it('is strictly read-only — renders no composer', async () => {
    const root: RenderResult = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await settle()

    expect(root.queryByTestId('chat-message-input')).toBeNull()
    expect(root.queryByTestId('chat-send-button')).toBeNull()
  })
})

describe('conversation live view — freshness triggers (P2.1)', () => {
  let appStateListeners: ((s: string) => void)[] = []
  const fireAppState = (s: string) => appStateListeners.forEach((l) => l(s))

  beforeEach(() => {
    jest.useFakeTimers()
    seedServer()
    mockWsHandlers.clear()
    mockTriggerDelta.mockClear()
    mockConversationRef.current = makeConversation([histMsg(0, 'h0', 'hello historical')])
    ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'conv-1', server: 'srv1' })
    ;(useIsFocused as jest.Mock).mockReturnValue(true)
    appStateListeners = []
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true })
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, cb) => {
      appStateListeners.push(cb as (s: string) => void)
      return { remove: jest.fn() } as ReturnType<typeof AppState.addEventListener>
    })
  })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  it('polls the delta drain only while focused and foregrounded', async () => {
    await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    // Flush passive effects so the focus-poll interval starts (currentState=active).
    await act(async () => {})

    await act(async () => {
      jest.advanceTimersByTime(3000)
    })
    expect(mockTriggerDelta).toHaveBeenCalledTimes(1)
    await act(async () => {
      jest.advanceTimersByTime(3000)
    })
    expect(mockTriggerDelta).toHaveBeenCalledTimes(2)

    // Background: the interval stops.
    fireAppState('background')
    mockTriggerDelta.mockClear()
    await act(async () => {
      jest.advanceTimersByTime(9000)
    })
    expect(mockTriggerDelta).not.toHaveBeenCalled()

    // Foreground again: it resumes.
    fireAppState('active')
    await act(async () => {
      jest.advanceTimersByTime(3000)
    })
    expect(mockTriggerDelta).toHaveBeenCalledTimes(1)
  })

  it('drains on a conversation_updated push for this conversation, and ignores others', async () => {
    await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await act(async () => {}) // flush effects → conversation_updated subscription registered
    mockTriggerDelta.mockClear() // discard any mount-time interval tick

    await act(async () => {
      emit('conversation_updated', {
        type: 'conversation_updated',
        conversationId: 'conv-1',
        messageCount: 5,
        lastActivity: '2026-07-19T12:01:00Z',
        ownership: 'external',
      })
    })
    expect(mockTriggerDelta).toHaveBeenCalledTimes(1)

    mockTriggerDelta.mockClear()
    await act(async () => {
      emit('conversation_updated', {
        type: 'conversation_updated',
        conversationId: 'other-conv',
        messageCount: 9,
        lastActivity: '2026-07-19T12:02:00Z',
        ownership: 'external',
      })
    })
    expect(mockTriggerDelta).not.toHaveBeenCalled()
  })

  it('pausing holds live updates; resuming drains once and re-enables them', async () => {
    const root = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
    await act(async () => {})

    // A growth push marks the session live → the pause control appears.
    await act(async () => {
      emit('conversation_updated', {
        type: 'conversation_updated',
        conversationId: 'conv-1',
        messageCount: 2,
        lastActivity: '2026-07-19T12:01:00Z',
        ownership: 'external',
      })
    })
    // Pause.
    await act(async () => {
      fireEvent.press(root.getByTestId('live-pause-toggle'))
    })
    mockTriggerDelta.mockClear()

    // Paused: neither a growth push nor the focus poll drains.
    await act(async () => {
      emit('conversation_updated', {
        type: 'conversation_updated',
        conversationId: 'conv-1',
        messageCount: 3,
        lastActivity: '2026-07-19T12:02:00Z',
        ownership: 'external',
      })
      jest.advanceTimersByTime(9000)
    })
    expect(mockTriggerDelta).not.toHaveBeenCalled()

    // Resume: catches up with exactly one drain.
    await act(async () => {
      fireEvent.press(root.getByTestId('live-pause-toggle'))
    })
    expect(mockTriggerDelta).toHaveBeenCalledTimes(1)
  })

  // Web keeps every visited screen mounted in the stack; a blurred one must not poll.
  it('holds the drain and the sub-agent count poll while the screen is not focused', async () => {
    const focused = useIsFocused as jest.Mock
    try {
      focused.mockReturnValue(true)
      const root = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
      expect(mockUseConversationOpts.current?.drainEnabled).toBe(true)
      expect(mockSubagentSectionProps.current?.active).toBe(true)

      focused.mockReturnValue(false)
      await root.rerender(<ConversationDetailScreen />)
      expect(mockUseConversationOpts.current?.drainEnabled).toBe(false)
      expect(mockSubagentSectionProps.current?.active).toBe(false)
    } finally {
      focused.mockReturnValue(true)
    }
  })

  it('does not drain a conversation_updated push while the screen is blurred', async () => {
    const focused = useIsFocused as jest.Mock
    try {
      focused.mockReturnValue(true)
      const root = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
      await act(async () => {})
      mockTriggerDelta.mockClear()

      focused.mockReturnValue(false)
      await root.rerender(<ConversationDetailScreen />)
      await act(async () => {
        emit('conversation_updated', {
          type: 'conversation_updated',
          conversationId: 'conv-1',
          messageCount: 5,
          lastActivity: '2026-07-19T12:01:00Z',
          ownership: 'external',
        })
      })
      expect(mockTriggerDelta).not.toHaveBeenCalled()
      expect(root.getByTestId('live-pause-toggle')).toBeTruthy()
    } finally {
      focused.mockReturnValue(true)
    }
  })

  it('keeps the transcript across blur and drains again once focused', async () => {
    const focused = useIsFocused as jest.Mock
    try {
      focused.mockReturnValue(true)
      const root = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
      await settle()
      await act(async () => {
        emit('conversation_events', {
          type: 'conversation_events',
          sessionId: 'conv-1',
          lines: [claudeUserLine('L0', 'live streamed line')],
        })
      })
      await settle()
      expect(root.getByText('hello historical')).toBeTruthy()
      expect(root.getByText('live streamed line')).toBeTruthy()

      focused.mockReturnValue(false)
      await root.rerender(<ConversationDetailScreen />)
      await settle()
      expect(root.getByText('hello historical')).toBeTruthy()
      expect(root.getByText('live streamed line')).toBeTruthy()

      mockTriggerDelta.mockClear()
      await act(async () => {
        emit('conversation_updated', {
          type: 'conversation_updated',
          conversationId: 'conv-1',
          messageCount: 6,
          lastActivity: '2026-07-19T12:03:00Z',
          ownership: 'external',
        })
      })
      expect(mockTriggerDelta).not.toHaveBeenCalled()

      focused.mockReturnValue(true)
      await root.rerender(<ConversationDetailScreen />)
      mockTriggerDelta.mockClear()
      await act(async () => {
        emit('conversation_updated', {
          type: 'conversation_updated',
          conversationId: 'conv-1',
          messageCount: 7,
          lastActivity: '2026-07-19T12:04:00Z',
          ownership: 'external',
        })
      })
      expect(mockTriggerDelta).toHaveBeenCalledTimes(1)
      expect(root.getByText('hello historical')).toBeTruthy()
      expect(root.getByText('live streamed line')).toBeTruthy()
    } finally {
      focused.mockReturnValue(true)
    }
  })

  it('keeps a user pause across blur and restore', async () => {
    const focused = useIsFocused as jest.Mock
    try {
      focused.mockReturnValue(true)
      const root = await render(<ConversationDetailScreen />, { wrapper: createWrapper() })
      await act(async () => {})
      await act(async () => {
        emit('conversation_updated', {
          type: 'conversation_updated',
          conversationId: 'conv-1',
          messageCount: 2,
          lastActivity: '2026-07-19T12:01:00Z',
          ownership: 'external',
        })
      })
      await act(async () => {
        fireEvent.press(root.getByTestId('live-pause-toggle'))
      })

      focused.mockReturnValue(false)
      await root.rerender(<ConversationDetailScreen />)
      focused.mockReturnValue(true)
      await root.rerender(<ConversationDetailScreen />)

      mockTriggerDelta.mockClear()
      await act(async () => {
        emit('conversation_updated', {
          type: 'conversation_updated',
          conversationId: 'conv-1',
          messageCount: 4,
          lastActivity: '2026-07-19T12:05:00Z',
          ownership: 'external',
        })
      })
      expect(mockTriggerDelta).not.toHaveBeenCalled()
    } finally {
      focused.mockReturnValue(true)
    }
  })
})
