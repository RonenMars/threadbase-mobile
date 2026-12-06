import React from 'react'
import { act, fireEvent, render, cleanup } from '@testing-library/react-native'
import type { Message } from '@/types/api'

type Handler = (msg: Record<string, unknown>) => void

const mockHandlers: Record<string, Handler[]> = {}
const mockPost = jest.fn()
const mockPush = jest.fn()
const mockInvalidate = jest.fn()
const mockAnswerPermission = jest.fn()
const mockUseConversation = jest.fn()
const mockAcquire = jest.fn()
const mockRelease = jest.fn()
let mockHistory: Message[] = []
let mockActiveQuestion: Record<string, unknown> | null = null

jest.mock('@/hooks/useConversations', () => ({
  useConversation: (serverId: string, conversationId: string) => {
    mockUseConversation(serverId, conversationId)
    return { data: { messages: mockHistory }, fetchNextPage: jest.fn(), hasNextPage: false, isFetchingNextPage: false }
  },
}))
jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({ respondToQuestion: {}, answerPermission: {}, answerPrompt: {} }),
}))
jest.mock('@/hooks/useQuestionAnswer', () => ({
  useQuestionAnswer: () => ({
    activeQuestion: mockActiveQuestion,
    answerBusy: false,
    handleAnswerPermission: mockAnswerPermission,
    handleAnswerQuestion: jest.fn(),
    answerErrorMessage: null,
  }),
}))
jest.mock('@/hooks/useKeyboardInset', () => ({ useKeyboardInset: () => ({}) }))
jest.mock('@/components/conversation/MessageItem', () => {
  const { Text } = require('react-native')
  return {
    MessageItem: ({ message }: { message: Message }) => (
      <Text testID={`msg-${message.role}`}>
        {message.content.map((c) => (c.type === 'text' ? c.text : '')).join('')}
      </Text>
    ),
  }
})
jest.mock('@/components/conversation/HistoryLoadBoundary', () => ({ HistoryLoadBoundary: () => null }))
jest.mock('@/components/terminal/QuestionCard', () => {
  const { Text } = require('react-native')
  return {
    QuestionCard: ({ onSelect }: { onSelect: (q: number, o: number) => void }) => (
      <Text testID="signoff-approve" onPress={() => onSelect(0, 1)}>
        card
      </Text>
    ),
  }
})
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    acquireSession: (...args: string[]) => mockAcquire(...args),
    releaseSession: (...args: string[]) => mockRelease(...args),
    getClient: () => ({
      on: (type: string, handler: Handler) => {
        ;(mockHandlers[type] ??= []).push(handler)
        return () => {
          mockHandlers[type] = mockHandlers[type].filter((h) => h !== handler)
        }
      },
    }),
  },
}))
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  createApiForServer: () => ({ post: mockPost }),
}))
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }))
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}))

// eslint-disable-next-line import/first
import { MultiAgentConversationView } from '@/components/conversation/MultiAgentConversationView'
// eslint-disable-next-line import/first
import { NetworkError } from '@/services/api-client'

function msg(id: string, role: Message['role'], text: string, messageIndex: number): Message {
  return { id, role, messageIndex, content: [{ type: 'text', text }], timestamp: '2026-12-06T00:00:00Z' }
}

async function emit(type: string, payload: Record<string, unknown>) {
  await act(async () => {
    for (const h of mockHandlers[type] ?? []) h({ type, ...payload })
  })
}

function renderView() {
  return render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />)
}

function texts(view: Awaited<ReturnType<typeof render>>, testID: string): string[] {
  return view.queryAllByTestId(testID).map((n) => n.props.children)
}

describe('MultiAgentConversationView', () => {
  beforeEach(() => {
    for (const k of Object.keys(mockHandlers)) delete mockHandlers[k]
    mockPost.mockReset()
    mockPush.mockReset()
    mockInvalidate.mockReset()
    mockAnswerPermission.mockReset()
    mockUseConversation.mockReset()
    mockAcquire.mockReset()
    mockRelease.mockReset()
    mockHistory = []
    mockActiveQuestion = null
  })
  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('renders the saved conversation for a phone that joins after the turn ended', async () => {
    mockHistory = [msg('a', 'assistant', 'the answer', 1), msg('u', 'user', 'the question', 0)]
    const view = await renderView()
    expect(texts(view, 'msg-user')).toEqual(['the question'])
    expect(texts(view, 'msg-assistant')).toEqual(['the answer'])
    expect(mockUseConversation).toHaveBeenCalledWith('srv1', 'sess-ma')
  })

  it('holds the session subscription so a late join gets the open sign-off card replayed', async () => {
    const view = await renderView()
    expect(mockAcquire).toHaveBeenCalledWith('srv1', 'sess-ma')
    expect(mockRelease).not.toHaveBeenCalled()
    await view.unmount()
    expect(mockRelease).toHaveBeenCalledWith('srv1', 'sess-ma')
  })

  it('shows the done answer live and ignores drafts and other sessions', async () => {
    const view = await renderView()
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'worker', content: 'draft', stage: 'working' })
    await emit('agent_output', { sessionId: 'other', turnId: 't9', role: 'signoff', content: 'not mine', stage: 'done' })
    expect(texts(view, 'msg-assistant')).toEqual([])
    expect(mockInvalidate).not.toHaveBeenCalled()

    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'final', stage: 'done' })
    expect(texts(view, 'msg-assistant')).toEqual(['final'])
    expect(mockInvalidate).toHaveBeenCalledWith({ queryKey: ['conversation', 'srv1', 'sess-ma'] })
  })

  it('shows the live answer once when the history refetch carries it', async () => {
    const view = await renderView()
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'final', stage: 'done' })
    mockHistory = [msg('h1', 'assistant', 'final', 0)]
    await view.rerender(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />)
    expect(texts(view, 'msg-assistant')).toEqual(['final'])
  })

  it('shows a failed turn with its reason', async () => {
    const view = await renderView()
    await emit('turn_failure', { sessionId: 'other', turnId: 't9', reason: 'not mine' })
    expect(view.queryByTestId('multi-agent-turn-failure')).toBeNull()
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'reviewer rejected twice' })
    expect(view.getByTestId('multi-agent-turn-failure')).toBeTruthy()
    expect(view.getByText('reviewer rejected twice')).toBeTruthy()
  })

  it('posts the draft as {text} to the session input endpoint', async () => {
    mockPost.mockResolvedValue({})
    const view = await renderView()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), '  hello  ')
    await act(async () => {
      await fireEvent.press(view.getByTestId('multi-agent-send'))
    })
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/sess-ma/input', { text: 'hello' })
    expect(texts(view, 'msg-user')).toEqual(['hello'])
  })

  it('retries once after retryAfterMs when the session is busy', async () => {
    jest.useFakeTimers()
    const busy = new NetworkError('busy', 'SESSION_BUSY', undefined, 429)
    busy.retryAfterMs = 1500
    mockPost.mockRejectedValueOnce(busy).mockResolvedValueOnce({})
    const view = await renderView()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'hello')
    await act(async () => {
      await fireEvent.press(view.getByTestId('multi-agent-send'))
    })
    expect(mockPost).toHaveBeenCalledTimes(1)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1499)
    })
    expect(mockPost).toHaveBeenCalledTimes(1)
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1)
    })
    expect(mockPost).toHaveBeenCalledTimes(2)
    expect(view.queryByTestId('multi-agent-send-error')).toBeNull()
  })

  it('offers a new conversation when the history is full', async () => {
    mockPost.mockRejectedValue(new NetworkError('full', 'SESSION_HISTORY_FULL', undefined, 413))
    const view = await renderView()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'hello')
    await act(async () => {
      await fireEvent.press(view.getByTestId('multi-agent-send'))
    })
    expect(view.getByTestId('multi-agent-send-error')).toBeTruthy()
    await fireEvent.press(view.getByTestId('multi-agent-new-conversation'))
    expect(mockPush).toHaveBeenCalledWith('/browse')
  })

  it('answers the sign-off card through the permission path', async () => {
    mockActiveQuestion = { source: 'permission', questions: [] }
    const view = await renderView()
    await fireEvent.press(view.getByTestId('signoff-approve'))
    expect(mockAnswerPermission).toHaveBeenCalledWith(1)
  })
})
