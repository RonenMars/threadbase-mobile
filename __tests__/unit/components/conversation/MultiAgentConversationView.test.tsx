import React from 'react'
import { Keyboard, StyleSheet } from 'react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, cleanup, waitFor } from '@testing-library/react-native'
import { createWrapper } from '@/test-utils'
import i18n from '@/test-utils/i18n-setup'
import type { LiveRunState, RunState } from '@/types/api'

// Only the HTTP layer and the WS client are fake. useConversation, useSessionDetail,
// useSessionActions, useQuestionAnswer and useActiveQuestion all run for real: a
// mocked useActiveQuestion once hid a bug (#1719).

type Handler = (msg: Record<string, unknown>) => void
type StatusListener = (serverId: string, status: string) => void

interface RawMsg {
  message_index: number
  uuid: string
  role: 'user' | 'assistant'
  timestamp: string
  text: string
  content: { type: 'text'; text: string }[]
  failed?: boolean
}

const mockHandlers: Record<string, Handler[]> = {}
const mockStatusListeners: StatusListener[] = []
const mockPost = jest.fn()
const mockPush = jest.fn()
const mockAcquire = jest.fn()
const mockRelease = jest.fn()
const mockFocused = { current: true }
let mockConversation: RawMsg[] = []
let mockSession: { id: string; status: string; multiAgent: boolean; currentTurnId?: string | null; flow?: { name: string } } = {
  id: 'sess-ma',
  status: 'waiting_input',
  multiAgent: true,
}

// While set, every GET waits on it: the window between a mount or reconnect and
// the fresh state arriving is where a stale flag would show.
let mockHold: Promise<void> | null = null
let mockRun: RunState | null = null
// What the streamer does on a run read besides answering it.
let mockOnRunRead: (() => void) | null = null
let mockClientReady = true
let mockHistoryFlow: { name: string } | undefined
let mockAttemptOutput: string | null = null

async function mockGet(path: string) {
  if (mockHold) await mockHold
  if (path.startsWith('/api/conversations/sess-ma')) {
    return { meta: { id: 'sess-ma', project_name: 'p', flow: mockHistoryFlow }, messages: mockConversation }
  }
  if (path === '/api/sessions/sess-ma') return { ...mockSession }
  if (path === '/api/sessions/sess-ma/run') {
    mockOnRunRead?.()
    return { run: mockRun }
  }
  throw new Error(`unexpected GET ${path}`)
}

function holdGets(): () => void {
  let release = () => {}
  mockHold = new Promise<void>((resolve) => {
    release = () => {
      mockHold = null
      resolve()
    }
  })
  return release
}

const mockClient = {
  send: jest.fn(),
  on: (type: string, handler: Handler) => {
    ;(mockHandlers[type] ??= []).push(handler)
    return () => {
      mockHandlers[type] = mockHandlers[type].filter((h) => h !== handler)
    }
  },
}

jest.mock('@/services/ws-client', () => ({
  wsManager: {
    acquireSession: (...args: string[]) => mockAcquire(...args),
    releaseSession: (...args: string[]) => mockRelease(...args),
    onAnyStatusChange: (listener: StatusListener) => {
      mockStatusListeners.push(listener)
      return () => {
        mockStatusListeners.splice(mockStatusListeners.indexOf(listener), 1)
      }
    },
    getClient: () => (mockClientReady ? mockClient : undefined),
  },
}))
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  getRunState: async () => (await mockGet('/api/sessions/sess-ma/run')).run,
  getAttemptOutput: async (_server: string, _session: string, step: string, attempt: number) => {
    if (mockAttemptOutput === null) throw new Error('no output')
    return { turnId: 't1', step, attempt, output: mockAttemptOutput }
  },
  createApiForServer: () => ({
    get: (path: string) => mockGet(path),
    getWithMeta: async (path: string) => ({ status: 200, body: await mockGet(path), etag: null }),
    post: (...args: [string, object]) => mockPost(...args),
  }),
}))
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useIsFocused: () => mockFocused.current,
  useFocusEffect: (cb: () => void | (() => void)) => {
    const focused = mockFocused.current
    require('react').useEffect(() => {
      if (!focused) return
      return cb()
    }, [cb, focused])
  },
}))

// eslint-disable-next-line import/first
import { MultiAgentConversationView, __resetFailureReasonsForTests } from '@/components/conversation/MultiAgentConversationView'
// eslint-disable-next-line import/first
import { __resetTriggerGuardForTests } from '@/hooks/conversationCursor'
// eslint-disable-next-line import/first
import { NetworkError } from '@/services/api-client'

function raw(turnId: string, role: RawMsg['role'], text: string, index: number, failed?: boolean): RawMsg {
  return {
    ...(failed ? { failed } : {}),
    message_index: index,
    uuid: `${turnId}-${role}`,
    role,
    timestamp: '2026-12-06T00:00:00Z',
    text,
    content: [{ type: 'text', text }],
  }
}

async function emit(type: string, payload: Record<string, string | number | object>) {
  await act(async () => {
    for (const h of [...(mockHandlers[type] ?? [])]) h({ type, ...payload })
  })
}

async function reconnect() {
  await act(async () => {
    for (const l of [...mockStatusListeners]) l('srv1', 'connected')
  })
}

type View = Awaited<ReturnType<typeof render>>

async function renderView(): Promise<View> {
  const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, {
    wrapper: createWrapper(),
  })
  // Mount fetches history and session state, then refetches both once more.
  await waitFor(() => expect(view.queryByTestId('multi-agent-conversation-list')).toBeTruthy())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return view
}

async function send(view: View, text: string) {
  await fireEvent.changeText(view.getByTestId('multi-agent-input'), text)
  await act(async () => {
    await fireEvent.press(view.getByTestId('multi-agent-send'))
  })
}

function sendDisabled(view: View): boolean {
  return view.getByTestId('multi-agent-send').props.accessibilityState?.disabled === true
}

/** Message texts and failure rows, in render order. */
function order(view: View, texts: string[]): string[] {
  const wanted = [...texts, 'This turn failed']
  return view
    .queryAllByText(new RegExp(`^(${wanted.join('|')})$`))
    .map((n) => wanted.find((w) => view.queryAllByText(w).includes(n)) ?? '?')
}

const signoffGate = {
  sessionId: 'sess-ma',
  prompt: 'Release this answer?',
  options: [
    { index: 1, label: 'Approve' },
    { index: 2, label: 'Request changes' },
  ],
  contentKey: 'ck-1',
  gateId: 'gate-1',
}

describe('MultiAgentConversationView', () => {
  beforeEach(() => {
    for (const k of Object.keys(mockHandlers)) delete mockHandlers[k]
    mockStatusListeners.length = 0
    mockPost.mockReset()
    mockPush.mockReset()
    mockAcquire.mockReset()
    mockRelease.mockReset()
    mockFocused.current = true
    mockConversation = []
    mockHold = null
    mockRun = null
    mockHistoryFlow = undefined
    mockAttemptOutput = null
    mockOnRunRead = null
    mockClientReady = true
    mockSession = { id: 'sess-ma', status: 'waiting_input', multiAgent: true }
    __resetTriggerGuardForTests()
    __resetFailureReasonsForTests()
  })
  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('floats a button that hides the keyboard over the conversation, only while the keyboard is open', async () => {
    const keyboard = jest.spyOn(jest.requireMock('react-native-keyboard-controller'), 'useKeyboardState')
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {})
    const closed = await renderView()
    expect(closed.queryByTestId('hide-keyboard-button')).toBeNull()
    await closed.unmount()

    keyboard.mockImplementation(((select: (s: { isVisible: boolean }) => unknown) => select({ isVisible: true })) as never)
    const view = await renderView()
    const button = view.getByTestId('hide-keyboard-button')
    expect(StyleSheet.flatten(button.props.style)).toMatchObject({ position: 'absolute' })
    await fireEvent.press(button)
    expect(dismiss).toHaveBeenCalledTimes(1)
    dismiss.mockRestore()
    keyboard.mockRestore()
  })

  it('renders the saved conversation for a phone that joins after the turn ended', async () => {
    mockConversation = [raw('t1', 'user', 'the question', 0), raw('t1', 'assistant', 'the answer', 1)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('the answer')).toBeTruthy())
    expect(view.getByText('the question')).toBeTruthy()
    expect(view.queryByText('This turn failed')).toBeNull()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    expect(sendDisabled(view)).toBe(true) // empty draft
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'next')
    expect(sendDisabled(view)).toBe(false)
  })

  it('holds the session subscription so a late join gets the open sign-off card replayed', async () => {
    const view = await renderView()
    expect(mockAcquire).toHaveBeenCalledWith('srv1', 'sess-ma')
    expect(mockRelease).not.toHaveBeenCalled()
    await view.unmount()
    expect(mockRelease).toHaveBeenCalledWith('srv1', 'sess-ma')
  })

  it('releases the session while blurred and acquires again on focus', async () => {
    const view = await renderView()
    mockAcquire.mockClear()
    mockRelease.mockClear()

    mockFocused.current = false
    await view.rerender(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />)
    expect(mockRelease).toHaveBeenCalledWith('srv1', 'sess-ma')

    mockFocused.current = true
    await view.rerender(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />)
    expect(mockAcquire).toHaveBeenCalledWith('srv1', 'sess-ma')
  })

  it('shows the done answer live and ignores drafts and other sessions', async () => {
    const view = await renderView()
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'worker', content: 'draft', stage: 'processing' })
    await emit('agent_output', { sessionId: 'other', turnId: 't9', role: 'signoff', content: 'not mine', stage: 'done' })
    expect(view.queryByText('draft')).toBeNull()
    expect(view.queryByText('not mine')).toBeNull()

    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'final', stage: 'done' })
    expect(view.getByText('final')).toBeTruthy()
  })

  it('shows the live answer once when the history refetch carries it', async () => {
    mockConversation = [raw('t1', 'user', 'q', 0)]
    mockSession.status = 'running'
    const view = await renderView()
    mockConversation = [raw('t1', 'user', 'q', 0), raw('t1', 'assistant', 'final', 1)]
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'final', stage: 'done' })
    await waitFor(() => expect(view.getAllByText('final')).toHaveLength(1))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(view.getAllByText('final')).toHaveLength(1)
  })

  it('shows the indicator after a send and drops it on done', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, '  hello  ')
    expect(mockPost).toHaveBeenCalledWith('/api/sessions/sess-ma/input', { text: 'hello' })
    expect(view.getByText('hello')).toBeTruthy()
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
    expect(view.getByText('Waiting for the worker…')).toBeTruthy()
    expect(view.queryByText('This turn failed')).toBeNull()

    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'hi back', stage: 'done' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'again')
    expect(sendDisabled(view)).toBe(false)
  })

  it('labels the stage from frames for the current turn only', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'queued', stalledSinceMs: 0 })
    expect(view.getByText('Queued…')).toBeTruthy()
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'rework', reworkAttempt: 2, stalledSinceMs: 0 })
    expect(view.getByText('Reworking, attempt 2…')).toBeTruthy()

    // Another session, and another turn of this one, change nothing.
    await emit('session_update', { sessionId: 'other', turnId: 't1', stage: 'queued', stalledSinceMs: 0 })
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't0', stage: 'review', stalledSinceMs: 0 })
    expect(view.getByText('Reworking, attempt 2…')).toBeTruthy()

    // An unknown stage degrades to the generic label.
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'brand-new-stage', stalledSinceMs: 0 })
    expect(view.getByText('Working…')).toBeTruthy()

    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'done', stage: 'done' })
    // A late frame for the finished turn does not bring the indicator back.
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'review', stalledSinceMs: 0 })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('keeps the indicator when a late done for an earlier turn arrives', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't0', role: 'signoff', content: 'old answer', stage: 'done' })
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
  })

  it('opens the indicator for a turn another device started', async () => {
    const view = await renderView()
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't7', stage: 'queued', stalledSinceMs: 0 })
    expect(view.getByText('Queued…')).toBeTruthy()
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't7', reason: 'gone' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('drops the indicator on turn_failure and shows the reason after the prompt', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    await emit('turn_failure', { sessionId: 'other', turnId: 't9', reason: 'not mine' })
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
    expect(view.queryByText('not mine')).toBeNull()

    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'reviewer rejected twice' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    expect(view.getByText('reviewer rejected twice')).toBeTruthy()
    expect(order(view, ['hello'])).toEqual(['hello', 'This turn failed'])
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'retry')
    expect(sendDisabled(view)).toBe(false)
  })

  it('keeps the send disabled through the turn and at the sign-off card, and never sends twice', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'first')
    expect(view.getByTestId('multi-agent-input').props.placeholder).toBe('Wait for the agents to finish…')
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'second')
    expect(sendDisabled(view)).toBe(true)
    await act(async () => {
      await fireEvent.press(view.getByTestId('multi-agent-send'))
    })
    expect(mockPost).toHaveBeenCalledTimes(1)

    // The gate sets status waiting_input while the streamer still holds the turn.
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    expect(view.getByText('Approve')).toBeTruthy()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    expect(sendDisabled(view)).toBe(true)

    await emit('permission_cancelled', { sessionId: 'sess-ma' })
    expect(view.queryByText('Approve')).toBeNull()
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
    expect(sendDisabled(view)).toBe(true)
  })

  it('shows the indicator for a phone that joins mid-turn', async () => {
    mockConversation = [raw('t1', 'user', 'old q', 0), raw('t1', 'assistant', 'old a', 1), raw('t2', 'user', 'new q', 2)]
    mockSession.status = 'running'
    const view = await renderView()
    await waitFor(() => expect(view.getByTestId('multi-agent-working')).toBeTruthy())
    expect(view.queryByText('This turn failed')).toBeNull()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'more')
    expect(sendDisabled(view)).toBe(true)

    // The joined turn's own frames move the label; it ends on done.
    await emit('session_update', { sessionId: 'sess-ma', turnId: 't2', stage: 'review', stalledSinceMs: 0 })
    expect(view.getByText('Reviewing…')).toBeTruthy()
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't2', role: 'signoff', content: 'new a', stage: 'done' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('drops the indicator on a failure while the cached status still says running', async () => {
    mockConversation = [raw('t1', 'user', 'q', 0)]
    mockSession.status = 'running'
    const view = await renderView()
    await waitFor(() => expect(view.getByTestId('multi-agent-working')).toBeTruthy())
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'boom' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    expect(order(view, ['q'])).toEqual(['q', 'This turn failed'])
    expect(view.getByText('boom')).toBeTruthy()
  })

  it('marks a skipped prompt failed while a later turn runs', async () => {
    mockConversation = [raw('t0', 'user', 'lost q', 0), raw('t1', 'user', 'new q', 1)]
    mockSession.status = 'running'
    const view = await renderView()
    await waitFor(() => expect(view.getByTestId('multi-agent-working')).toBeTruthy())
    expect(order(view, ['lost q', 'new q'])).toEqual(['lost q', 'This turn failed', 'new q'])
  })

  it('disables send at a sign-off card that arrives before the history', async () => {
    const release = holdGets()
    const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, {
      wrapper: createWrapper(),
    })
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'more')
    expect(sendDisabled(view)).toBe(true)
    await act(async () => release())
  })

  it('shows no failure row from a stale cache until the refetch confirms it', async () => {
    const wrapper = createWrapper()
    mockConversation = [raw('t1', 'user', 'q1', 0)]
    const first = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, { wrapper })
    await waitFor(() => expect(first.getByText('This turn ended without an answer.')).toBeTruthy())
    await first.unmount()

    // The turn was answered while the screen was closed; the cache still says otherwise.
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'a1', 1)]
    __resetTriggerGuardForTests()
    const release = holdGets()
    const again = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, { wrapper })
    await waitFor(() => expect(again.getByText('q1')).toBeTruthy())
    expect(again.queryByText('This turn failed')).toBeNull()
    await act(async () => release())
    await waitFor(() => expect(again.getByText('a1')).toBeTruthy())
    expect(again.queryByText('This turn failed')).toBeNull()
  })

  it('shows the sign-off card, not a failure, for a phone that joins at the card', async () => {
    mockConversation = [raw('t1', 'user', 'q', 0)]
    const view = await renderView()
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    expect(view.getByText('Approve')).toBeTruthy()
    expect(view.queryByText('This turn failed')).toBeNull()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'more')
    expect(sendDisabled(view)).toBe(true)
  })

  describe('currentTurnId on the session', () => {
    it('shows no failure row and a disabled send at the card when the history lands before the card', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, status: 'waiting_input', currentTurnId: 't1' }
      const view = await renderView()
      // History and session are in; the replayed permission frame has not arrived.
      expect(view.queryByText('This turn ended without an answer.')).toBeNull()
      expect(view.queryByText('This turn failed')).toBeNull()
      expect(view.getByTestId('multi-agent-working')).toBeTruthy()
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'more')
      expect(sendDisabled(view)).toBe(true)

      await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
      await emit('permission', signoffGate)
      expect(view.getByText('Approve')).toBeTruthy()
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      expect(view.queryByText('This turn failed')).toBeNull()
      expect(sendDisabled(view)).toBe(true)
    })

    it('treats a null currentTurnId with an unanswered last prompt as a failed turn, even at status running', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, status: 'running', currentTurnId: null }
      const view = await renderView()
      await waitFor(() => expect(view.getByText('This turn ended without an answer.')).toBeTruthy())
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'retry')
      expect(sendDisabled(view)).toBe(false)
    })

    it('shows nothing open for a null currentTurnId at rest after an answer', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0), raw('t1', 'assistant', 'a', 1)]
      mockSession = { ...mockSession, currentTurnId: null }
      const view = await renderView()
      await waitFor(() => expect(view.getByText('a')).toBeTruthy())
      expect(view.queryByText('This turn failed')).toBeNull()
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'next')
      expect(sendDisabled(view)).toBe(false)
    })

    it('opens the indicator for a turn that holds the lock, with no history row for it yet', async () => {
      mockSession = { ...mockSession, status: 'running', currentTurnId: 't1' }
      const view = await renderView()
      expect(view.getByTestId('multi-agent-working')).toBeTruthy()
      // A frame for another turn is ignored even before this turn's first frame.
      await emit('session_update', { sessionId: 'sess-ma', turnId: 't0', stage: 'rework', reworkAttempt: 1 })
      expect(view.queryByText(/Reworking/)).toBeNull()
      expect(view.getByText('Working…')).toBeTruthy()
      await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'review', stalledSinceMs: 0 })
      expect(view.getByText('Reviewing…')).toBeTruthy()
    })

    it('clears the turn on done while the cached session still carries the lock', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, status: 'running', currentTurnId: 't1' }
      const view = await renderView()
      expect(view.getByTestId('multi-agent-working')).toBeTruthy()
      await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'signoff', content: 'a', stage: 'done' })
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'next')
      expect(sendDisabled(view)).toBe(false)
    })

    it('clears the turn on turn_failure while the cached session still carries the lock', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, status: 'running', currentTurnId: 't1' }
      const view = await renderView()
      expect(view.getByTestId('multi-agent-working')).toBeTruthy()
      await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'boom' })
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      expect(order(view, ['q'])).toEqual(['q', 'This turn failed'])
      expect(view.getByText('boom')).toBeTruthy()
    })

    it('does not show a failure row while the card is up and the lock reads null', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, currentTurnId: null }
      const view = await renderView()
      await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
      await emit('permission', signoffGate)
      expect(view.getByText('Approve')).toBeTruthy()
      expect(view.queryByText('This turn failed')).toBeNull()
    })

    it('follows a session_update frame that sets and then clears the lock', async () => {
      // A frame is merged into the ['session', serverId, id] cache by the app layout.
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const wrapper = ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      )
      mockConversation = [raw('t1', 'user', 'q', 0), raw('t1', 'assistant', 'a', 1)]
      mockSession = { ...mockSession, currentTurnId: null }
      const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, { wrapper })
      await waitFor(() => expect(view.getByText('a')).toBeTruthy())
      // Let the mount refetch land first, or it would overwrite the merged frame.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(view.queryByTestId('multi-agent-working')).toBeNull()

      const merge = (patch: object) =>
        act(async () => {
          queryClient.setQueryData(['session', 'srv1', 'sess-ma'], (prev: object) => ({ ...prev, ...patch }))
        })
      await merge({ status: 'running', currentTurnId: 't2' })
      await waitFor(() => expect(view.getByTestId('multi-agent-working')).toBeTruthy())
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'more')
      expect(sendDisabled(view)).toBe(true)

      await merge({ status: 'waiting_input', currentTurnId: null })
      await waitFor(() => expect(view.queryByTestId('multi-agent-working')).toBeNull())
      expect(sendDisabled(view)).toBe(false)
    })

    it('re-derives from the session on reconnect when the lock was released while the socket was down', async () => {
      mockConversation = [raw('t1', 'user', 'q', 0)]
      mockSession = { ...mockSession, status: 'running', currentTurnId: 't1' }
      const view = await renderView()
      expect(view.getByTestId('multi-agent-working')).toBeTruthy()
      mockConversation = [raw('t1', 'user', 'q', 0), raw('t1', 'assistant', 'a', 1)]
      mockSession = { ...mockSession, status: 'waiting_input', currentTurnId: null }
      await reconnect()
      await waitFor(() => expect(view.getByText('a')).toBeTruthy())
      expect(view.queryByTestId('multi-agent-working')).toBeNull()
      expect(view.queryByText('This turn failed')).toBeNull()
    })
  })

  it('shows a failure row for a turn that ended without an answer before the phone joined', async () => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'a1', 1), raw('t2', 'user', 'q2', 2)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('This turn ended without an answer.')).toBeTruthy())
    expect(order(view, ['q1', 'a1', 'q2'])).toEqual(['q1', 'a1', 'q2', 'This turn failed'])
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'retry')
    expect(sendDisabled(view)).toBe(false)
  })

  it('places each failure row after its own prompt, not after newer answers', async () => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t2', 'user', 'q2', 1), raw('t2', 'assistant', 'a2', 2)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('a2')).toBeTruthy())
    expect(order(view, ['q1', 'q2', 'a2'])).toEqual(['q1', 'This turn failed', 'q2', 'a2'])
  })

  it('keeps a live failure reason after a remount, beside its own prompt', async () => {
    mockPost.mockResolvedValueOnce({ turnId: 't1', status: 'queued' }).mockResolvedValueOnce({ turnId: 't2', status: 'queued' })
    const view = await renderView()
    await send(view, 'q1')
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'reviewer rejected twice' })
    await send(view, 'q2')
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 't2', role: 'signoff', content: 'a2', stage: 'done' })
    expect(order(view, ['q1', 'q2', 'a2'])).toEqual(['q1', 'This turn failed', 'q2', 'a2'])
    await view.unmount()

    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t2', 'user', 'q2', 1), raw('t2', 'assistant', 'a2', 2)]
    const again = await renderView()
    await waitFor(() => expect(again.getByText('reviewer rejected twice')).toBeTruthy())
    expect(order(again, ['q1', 'q2', 'a2'])).toEqual(['q1', 'This turn failed', 'q2', 'a2'])
  })

  it('renders a failed history row as the failure row, not an assistant bubble', async () => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'reviewer rejected twice', 1, true)]
    const view = await renderView()
    await waitFor(() => expect(view.getByTestId('multi-agent-turn-failure')).toBeTruthy())
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
    expect(view.getAllByText('reviewer rejected twice')).toHaveLength(1)
    expect(view.getByText('This turn failed')).toBeTruthy()
    expect(view.queryByText('This turn ended without an answer.')).toBeNull()
    expect(order(view, ['q1'])).toEqual(['q1', 'This turn failed'])
  })

  it('renders a failed row with no prompt before it (paged history)', async () => {
    mockConversation = [raw('t1', 'assistant', 'lost the prompt page', 5, true), raw('t2', 'user', 'q2', 6), raw('t2', 'assistant', 'a2', 7)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('a2')).toBeTruthy())
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
    expect(view.getByText('lost the prompt page')).toBeTruthy()
  })

  it('shows one failure row when the refetch brings the failed row for a live turn_failure', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    mockSession.status = 'running'
    mockConversation = []
    const view = await renderView()
    await send(view, 'hello')
    mockConversation = [raw('t1', 'user', 'hello', 0)]
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'live reason' })
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
    expect(view.getByText('live reason')).toBeTruthy()

    mockConversation = [raw('t1', 'user', 'hello', 0), raw('t1', 'assistant', 'stored reason', 1, true)]
    mockSession.status = 'waiting_input'
    await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'live reason' })
    await waitFor(() => expect(view.getByText('stored reason')).toBeTruthy())
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
    expect(view.queryByText('live reason')).toBeNull()
    expect(order(view, ['hello'])).toEqual(['hello', 'This turn failed'])
  })

  it('keeps a failed row right after its own prompt, ahead of a later answered turn', async () => {
    mockConversation = [
      raw('t1', 'user', 'q1', 0),
      raw('t1', 'assistant', 'why it failed', 1, true),
      raw('t2', 'user', 'q2', 2),
      raw('t2', 'assistant', 'a2', 3),
    ]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('a2')).toBeTruthy())
    expect(order(view, ['q1', 'q2', 'a2'])).toEqual(['q1', 'This turn failed', 'q2', 'a2'])
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
    expect(view.getByText('why it failed')).toBeTruthy()
  })

  it('does not add the generic ended-without-answer row for a turn that has a failed row', async () => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'boom', 1, true)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('boom')).toBeTruthy())
    expect(view.queryByText('This turn ended without an answer.')).toBeNull()
    expect(view.getAllByTestId('multi-agent-turn-failure')).toHaveLength(1)
  })

  it.each(['running', 'waiting_input'])('does not read a trailing failed row as an open turn at status %s', async (status) => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'boom', 1, true)]
    mockSession.status = status
    const view = await renderView()
    await waitFor(() => expect(view.getByText('boom')).toBeTruthy())
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'retry')
    expect(sendDisabled(view)).toBe(false)
  })

  it('treats a history row without the failed flag as a normal assistant bubble', async () => {
    mockConversation = [raw('t1', 'user', 'q1', 0), raw('t1', 'assistant', 'plain answer', 1)]
    const view = await renderView()
    await waitFor(() => expect(view.getByText('plain answer')).toBeTruthy())
    expect(view.queryByTestId('multi-agent-turn-failure')).toBeNull()
  })

  it('re-derives the turn from history and session state on reconnect', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()

    // The done frame was lost while the socket was down.
    mockConversation = [raw('t1', 'user', 'hello', 0), raw('t1', 'assistant', 'answer', 1)]
    mockSession.status = 'waiting_input'
    await reconnect()
    await waitFor(() => expect(view.getByText('answer')).toBeTruthy())
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    expect(view.queryByText('This turn failed')).toBeNull()
  })

  it('keeps the indicator while the reconnect resync is in flight', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    // The cached status is the pre-send waiting_input; clearing the turn before the
    // refetch lands would read as at rest.
    const release = holdGets()
    await reconnect()
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
    expect(view.queryByText('This turn failed')).toBeNull()
    expect(sendDisabled(view)).toBe(true)
    mockConversation = [raw('t1', 'user', 'hello', 0)]
    mockSession.status = 'running'
    await act(async () => release())
    await waitFor(() => expect(view.getAllByText('hello')).toHaveLength(1))
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
  })

  it('keeps the indicator through a reconnect while the turn is still running', async () => {
    mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
    const view = await renderView()
    await send(view, 'hello')
    mockConversation = [raw('t1', 'user', 'hello', 0)]
    mockSession.status = 'running'
    await reconnect()
    await waitFor(() => expect(view.getAllByText('hello')).toHaveLength(1))
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
  })

  it('does not get stuck when no stage frame ever arrives (older streamer)', async () => {
    mockPost.mockResolvedValue({})
    const view = await renderView()
    await send(view, 'hello')
    expect(view.getByText('Working…')).toBeTruthy()
    await emit('agent_output', { sessionId: 'sess-ma', turnId: 'unknown-turn', role: 'signoff', content: 'hi', stage: 'done' })
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('retries once after retryAfterMs when the session is busy', async () => {
    jest.useFakeTimers()
    const busy = new NetworkError('busy', 'SESSION_BUSY', undefined, 429)
    busy.retryAfterMs = 1500
    mockPost.mockRejectedValueOnce(busy).mockResolvedValueOnce({ turnId: 't1', status: 'queued' })
    const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, {
      wrapper: createWrapper(),
    })
    await send(view, 'hello')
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
    expect(view.getByTestId('multi-agent-working')).toBeTruthy()
  })

  it('shows the busy error without crashing when the retry is refused too', async () => {
    jest.useFakeTimers()
    const busy = new NetworkError('busy', 'SESSION_BUSY', undefined, 429)
    busy.retryAfterMs = 10
    mockPost.mockRejectedValue(busy)
    const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, {
      wrapper: createWrapper(),
    })
    await send(view, 'hello')
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10)
    })
    expect(view.getByTestId('multi-agent-send-error')).toBeTruthy()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('offers a new conversation when the history is full', async () => {
    mockPost.mockRejectedValue(new NetworkError('full', 'SESSION_HISTORY_FULL', undefined, 413))
    const view = await renderView()
    await send(view, 'hello')
    expect(view.getByTestId('multi-agent-send-error')).toBeTruthy()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
    await fireEvent.press(view.getByTestId('multi-agent-new-conversation'))
    expect(mockPush).toHaveBeenCalledWith('/browse')
  })

  // The streamer keeps multi-agent gates out of its prompt registry, so the
  // subscribe's prompt_snapshot is always empty and the gate only ever arrives
  // as a legacy permission frame.
  it('answers the sign-off card with the gateId it carries', async () => {
    mockPost.mockResolvedValue({})
    const view = await renderView()
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    await act(async () => {
      await fireEvent.press(view.getByText('Approve'))
    })
    expect(mockPost).toHaveBeenCalledWith(
      '/api/sessions/sess-ma/permission/answer',
      expect.objectContaining({ gateId: 'gate-1', optionIndex: 0 }),
    )
  })

  describe('a card that takes a note', () => {
    const noteGate = (gateId: string) => ({
      ...signoffGate,
      prompt: 'What now?',
      options: [{ index: 1, label: 'Continue' }, { index: 2, label: 'Try again', acceptsNote: true }],
      gateId,
    })
    const typeNote = async (view: View) => {
      await fireEvent.press(view.getByText('Try again'))
      await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
    }

    // The composer below the card has a Send of its own.
    const sendNote = (view: View) => act(async () => {
      await fireEvent.press(view.getAllByLabelText('Send')[0])
    })

    it('posts the option and the note (AE10)', async () => {
      mockPost.mockResolvedValue({})
      const view = await renderView()
      await emit('permission', noteGate('gate-1'))
      await typeNote(view)
      await sendNote(view)
      expect(mockPost).toHaveBeenCalledWith('/api/sessions/sess-ma/permission/answer', {
        contentKey: 'ck-1', gateId: 'gate-1', optionIndex: 1, text: 'shorter',
      })
    })

    it('shows a second, identical question as a new card (AE22)', async () => {
      mockPost.mockResolvedValue({})
      const view = await renderView()
      await emit('permission', noteGate('gate-1'))
      await typeNote(view)
      await sendNote(view)
      await emit('permission', noteGate('gate-2'))
      expect(view.getByText('What now?')).toBeTruthy()
      expect(view.queryByTestId('question-note-input')).toBeNull()
      await fireEvent.press(view.getByText('Try again'))
      expect(view.getByTestId('question-note-input').props.value).toBe('')
    })

    it('closes the field without an error when the server closes the card (R48)', async () => {
      const view = await renderView()
      await emit('permission', noteGate('gate-1'))
      await typeNote(view)
      await emit('permission_cancelled', { sessionId: 'sess-ma' })
      expect(view.queryByTestId('question-note-input')).toBeNull()
      expect(view.queryByTestId('multi-agent-send-error')).toBeNull()
      expect(view.getByTestId('multi-agent-input').props.value).toBe('')
    })

    it('closes the field without an error when the note comes too late (R48)', async () => {
      mockPost.mockRejectedValue(new NetworkError('Server returned 409', 'gate_closed', undefined, 409))
      const view = await renderView()
      await emit('permission', noteGate('gate-1'))
      await typeNote(view)
      await sendNote(view)
      await waitFor(() => expect(view.queryByTestId('question-note-input')).toBeNull())
      expect(view.queryByText('Server returned 409')).toBeNull()
      expect(view.getByTestId('multi-agent-input').props.value).toBe('')
    })
  })

  it('takes the sign-off card down when the gate closes', async () => {
    const view = await renderView()
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    expect(view.getByText('Approve')).toBeTruthy()
    await emit('permission_cancelled', { sessionId: 'sess-ma' })
    expect(view.queryByText('Approve')).toBeNull()
  })

  describe('a run with steps', () => {
    const steps: LiveRunState['steps'] = [
      { id: 'dev', kind: 'agent' },
      { id: 'review', kind: 'check', label: { en: 'Code review', he: 'סקירת קוד' } },
      { id: 'approve', kind: 'decision' },
    ]
    const liveRun = (run: Partial<LiveRunState> = {}): LiveRunState => ({
      turnId: 't1',
      stale: false,
      flow: { name: 'build-feature' },
      steps,
      attempts: [{ step: 'dev', attempt: 1, status: 'running' }],
      overruled: [],
      ...run,
    })
    const stageFrame = (step: string, attempt: number) => ({
      sessionId: 'sess-ma',
      turnId: 't1',
      stage: 'processing',
      stalledSinceMs: 0,
      step: { id: step, label: step, kind: 'agent', position: 1, attempt },
    })

    beforeEach(() => {
      mockConversation = [raw('t1', 'user', 'build it', 0)]
      mockSession = { id: 'sess-ma', status: 'running', multiAgent: true, currentTurnId: 't1' }
    })
    afterEach(async () => {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    })

    it('shows one card per attempt, with who sent it back and why (AE17)', async () => {
      mockRun = liveRun({
        attempts: [
          { step: 'dev', attempt: 1, status: 'done' },
          { step: 'review', attempt: 1, status: 'done', approved: false },
          { step: 'dev', attempt: 2, status: 'done', sentBackBy: 'review', notes: 'the header is too big' },
          { step: 'review', attempt: 2, status: 'done', approved: false },
          { step: 'dev', attempt: 3, status: 'running', sentBackBy: 'review', notes: 'now it is too small' },
        ],
      })
      const view = await renderView()
      const titles = view.getAllByText(/ · attempt \d$/).map((n) => n.props.children)
      expect(titles).toEqual([
        'dev · attempt 1',
        'Code review · attempt 1',
        'dev · attempt 2',
        'Code review · attempt 2',
        'dev · attempt 3',
      ])
      expect(view.getAllByText('Sent back by Code review')).toHaveLength(2)
      expect(view.getAllByText('Asked for changes')).toHaveLength(2)
      // The strip tells how each step's latest attempt stands.
      expect(view.getByLabelText('dev, Running')).toBeTruthy()
      expect(view.getByLabelText('approve, Not started')).toBeTruthy()
      expect(view.getByText('the header is too big')).toBeTruthy()
      expect(view.getByText('now it is too small')).toBeTruthy()

      await fireEvent.press(view.getByTestId('attempt-card-dev-2'))
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/session/attempt',
        params: { server: 'srv1', session: 'sess-ma', turn: 't1', step: 'dev', attempt: '2', label: 'dev' },
      })
    })

    it('puts the cards between the prompt and the answer', async () => {
      mockConversation = [
        raw('t0', 'user', 'earlier', 0),
        raw('t0', 'assistant', 'earlier answer', 1),
        raw('t1', 'user', 'build it', 2),
        raw('t1', 'assistant', 'built', 3),
      ]
      mockSession.currentTurnId = null
      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'done' }], ending: 'finished' })
      const view = await renderView()
      const texts = ['earlier', 'earlier answer', 'build it', 'dev · attempt 1', 'built']
      expect(order(view, texts)).toEqual(texts)
    })

    it.each([
      ['nothing of the run', [], ['dev · attempt 1']],
      ['only its answer', [raw('t1', 'assistant', 'built', 1)], ['dev · attempt 1', 'built']],
    ])('still shows the cards when the loaded history holds %s', async (_, history, texts) => {
      mockConversation = history
      mockRun = liveRun()
      const view = await renderView()
      expect(order(view, texts)).toEqual(texts)
    })

    it('puts the failure after the cards, and reads the run again when it comes', async () => {
      mockRun = liveRun()
      const view = await renderView()
      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'failed' }], ending: 'failed' })
      await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'it broke' })
      await waitFor(() => expect(view.getByText('Failed')).toBeTruthy())
      const texts = ['build it', 'dev · attempt 1', 'Run failed at dev']
      expect(order(view, texts)).toEqual(texts)
      expect(view.getByText('it broke')).toBeTruthy()
    })

    it('reads the run again when an attempt reports its output, and on a reconnect', async () => {
      mockRun = liveRun()
      const view = await renderView()
      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'done' }] })
      await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'worker', content: 'draft', stage: 'processing' })
      await waitFor(() => expect(view.getByText('Done')).toBeTruthy())
      // Between two steps nothing runs, so the label falls back to the stage.
      expect(view.getByTestId('multi-agent-working')).not.toHaveTextContent(/dev/)

      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'stopped' }] })
      await reconnect()
      await waitFor(() => expect(view.getByText('Stopped')).toBeTruthy())
    })

    it('lets the run state close a turn whose last frame never came', async () => {
      const view = await renderView()
      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'stopped' }], ending: 'stopped' })
      await emit('session_update', stageFrame('dev', 1))
      await waitFor(() => expect(view.queryByTestId('multi-agent-working')).toBeNull())
    })

    it('labels steps in the app language, then English, then by id (AE9)', async () => {
      mockRun = liveRun()
      const view = await renderView()
      const strip = () => view.getByTestId('run-step-review')
      await act(async () => {
        await i18n.changeLanguage('he')
      })
      expect(strip()).toHaveTextContent('סקירת קוד')
      await act(async () => {
        await i18n.changeLanguage('ru')
      })
      expect(strip()).toHaveTextContent('Code review')
      expect(view.getByTestId('run-step-dev')).toHaveTextContent('dev')
    })

    it('draws a step kind and an attempt status it does not know', async () => {
      // As a newer server would send them.
      mockRun = JSON.parse(JSON.stringify(liveRun())
        .replace('"kind":"agent"', '"kind":"vote"')
        .replace('"status":"running"', '"status":"paused"')) as LiveRunState
      const view = await renderView()
      expect(view.getByTestId('run-step-dev')).toHaveTextContent('dev')
      expect(view.getByTestId('attempt-card-dev-1')).toBeTruthy()
    })

    it('gives a decision a card too, with nothing to open behind it (R45)', async () => {
      mockRun = liveRun({
        attempts: [
          { step: 'dev', attempt: 1, status: 'done' },
          { step: 'approve', attempt: 1, status: 'done' },
        ],
      })
      const view = await renderView()
      expect(view.getByText('approve · attempt 1')).toBeTruthy()
      await fireEvent.press(view.getByText('approve · attempt 1'))
      expect(mockPush).not.toHaveBeenCalled()
      await fireEvent.press(view.getByText('dev · attempt 1'))
      expect(mockPush).toHaveBeenCalledTimes(1)
    })

    it('shows a run whose lists the server left out', async () => {
      const { steps: _steps, attempts: _attempts, overruled: _overruled, ...bare } = liveRun({ ending: 'finished' })
      mockRun = bare as LiveRunState
      const view = await renderView()
      await waitFor(() => expect(view.getByText('Run finished')).toBeTruthy())
      expect(view.getByText('build it')).toBeTruthy()
    })

    describe('the card after the last rejection (R31)', () => {
      const rejected = () =>
        liveRun({
          attempts: [
            { step: 'dev', attempt: 3, status: 'done' },
            { step: 'review', attempt: 3, status: 'done', approved: false },
          ],
          card: { step: 'review', attempt: 3, gateId: 'gate-1', question: 'What now?', options: ['Approve'] },
        })

      it('shows the notes on the card of the step that rejected, the last one above the question', async () => {
        mockRun = rejected()
        mockAttemptOutput = 'The retry loop never ends'
        const view = await renderView()
        await emit('permission', signoffGate)
        await waitFor(() => expect(view.getByText('The retry loop never ends')).toBeTruthy())
        const cards = view.getAllByTestId(/^attempt-card-/)
        expect(cards[cards.length - 1]).toHaveTextContent(/Code review · attempt 3.*The retry loop never ends/)
      })

      it('keeps the step and the question when the notes cannot be read', async () => {
        mockRun = rejected()
        const view = await renderView()
        await emit('permission', signoffGate)
        await waitFor(() => expect(view.getByText('Release this answer?')).toBeTruthy())
        expect(view.getByTestId('attempt-card-review-3')).toBeTruthy()
      })

      it.each([
        ['a decision', { step: 'approve', attempt: 1 }],
        ['the question where to start', { step: 'review', attempt: 0 }],
        ['a question an agent asks in its own step', { step: 'dev', attempt: 3 }],
      ])('reads no notes for %s', async (_, card) => {
        mockRun = { ...rejected(), card: { gateId: 'gate-1', question: 'q', options: ['Approve'], ...card } }
        mockAttemptOutput = 'The retry loop never ends'
        const view = await renderView()
        await emit('permission', signoffGate)
        await waitFor(() => expect(view.getByText('Release this answer?')).toBeTruthy())
        expect(view.queryByText('The retry loop never ends')).toBeNull()
      })
    })

    it('reads the run again when a step starts, and shows its card once', async () => {
      const release = holdGets()
      const view = await render(<MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />, {
        wrapper: createWrapper(),
      })
      mockRun = liveRun({
        attempts: [
          { step: 'dev', attempt: 1, status: 'done' },
          { step: 'review', attempt: 1, status: 'running' },
        ],
      })
      await emit('session_update', stageFrame('review', 1))
      await act(async () => release())
      await waitFor(() => expect(view.getAllByTestId(/^attempt-card-/)).toHaveLength(2))

      mockRun = liveRun({
        attempts: [...mockRun.attempts, { step: 'dev', attempt: 2, status: 'running', sentBackBy: 'review' }],
      })
      await emit('session_update', stageFrame('dev', 2))
      await waitFor(() => expect(view.getAllByTestId(/^attempt-card-/)).toHaveLength(3))
    })

    it('names the running step, and keeps the stage label for a run without steps (AE8)', async () => {
      mockRun = liveRun()
      const view = await renderView()
      expect(view.getByTestId('multi-agent-working')).toHaveTextContent('Running dev…')

      mockRun = null
      await reconnect()
      await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'review', stalledSinceMs: 0 })
      await waitFor(() => expect(view.getByTestId('multi-agent-working')).toHaveTextContent('Reviewing…'))
      expect(view.queryByTestId('run-step-strip')).toBeNull()
    })

    it('shows the strip and the open card when it opens on a waiting run (AE7, #1737)', async () => {
      mockSession.status = 'waiting_input'
      mockRun = liveRun({
        attempts: [
          { step: 'dev', attempt: 1, status: 'done' },
          { step: 'approve', attempt: 1, status: 'running' },
        ],
        card: { step: 'approve', attempt: 1, gateId: 'gate-1', question: 'Release this answer?', options: ['Approve'] },
      })
      // A streamer that lost the card registers it again on the read and sends it.
      mockOnRunRead = () => {
        queueMicrotask(() => {
          for (const h of [...(mockHandlers.permission ?? [])]) h({ type: 'permission', ...signoffGate })
        })
      }
      const view = await renderView()
      expect(view.getByTestId('run-step-strip')).toBeTruthy()
      await waitFor(() => expect(view.getByText('Release this answer?')).toBeTruthy())
    })

    it('opens the box when the run state says the run ended, whatever the session still says', async () => {
      mockRun = liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'done' }], ending: 'finished' })
      const view = await renderView()
      await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'next')
      expect(sendDisabled(view)).toBe(false)
    })

    it('says the step list is gone once the worker dropped the run, and keeps the conversation (AE15)', async () => {
      mockConversation = [raw('t1', 'user', 'build it', 0), raw('t1', 'assistant', 'built', 1)]
      mockSession = { ...mockSession, currentTurnId: null, flow: { name: 'build-feature' } }
      mockRun = { turnId: 't1', stale: true, ending: 'finished' }
      const view = await renderView()
      await waitFor(() => expect(view.getByText('The step list is no longer available for this run.')).toBeTruthy())
      expect(view.getByText('built')).toBeTruthy()
      expect(view.queryByTestId('run-step-strip')).toBeNull()
    })

    it('says the step list is gone from the saved flow when the session lost it in a restart (AE15)', async () => {
      mockConversation = [raw('t1', 'user', 'build it', 0), raw('t1', 'assistant', 'built', 1)]
      mockSession = { ...mockSession, currentTurnId: null }
      mockHistoryFlow = { name: 'build-feature' }
      mockRun = { turnId: 't1', stale: true, ending: 'finished' }
      const view = await renderView()
      await waitFor(() => expect(view.getByTestId('run-steps-gone')).toBeTruthy())
    })

    it('hears live frames when the socket client appears after the mount', async () => {
      mockClientReady = false
      const view = await renderView()
      mockClientReady = true
      await reconnect()
      await emit('agent_output', { sessionId: 'sess-ma', turnId: 't1', role: 'worker', content: 'built live', stage: 'done' })
      expect(view.getByText('built live')).toBeTruthy()
    })

    describe('how a run ended', () => {
      const devDone = { step: 'dev', attempt: 1, status: 'done' } as const
      const stoppedAtReview = () =>
        liveRun({ attempts: [devDone, { step: 'review', attempt: 1, status: 'stopped' }], ending: 'stopped' })
      const stopFrame = { sessionId: 'sess-ma', turnId: 't1', role: 'worker', content: '', stage: 'done', ending: 'stopped' }
      const canSend = async (view: View) => {
        await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'next')
        return !sendDisabled(view)
      }

      it('takes the card down, says stopped and opens the box when a run is stopped at a card (AE16)', async () => {
        mockSession.status = 'waiting_input'
        mockRun = liveRun({ attempts: [devDone, { step: 'approve', attempt: 1, status: 'running' }] })
        const view = await renderView()
        await emit('permission', signoffGate)
        expect(view.getByText('Approve')).toBeTruthy()
        expect(await canSend(view)).toBe(false)

        mockRun = liveRun({ attempts: [devDone, { step: 'approve', attempt: 1, status: 'stopped' }], ending: 'stopped' })
        mockSession = { ...mockSession, currentTurnId: null }
        await emit('permission_cancelled', { sessionId: 'sess-ma' })
        await emit('agent_output', stopFrame)
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
        expect(view.queryByText('Approve')).toBeNull()
        expect(view.queryByText('This turn failed')).toBeNull()
        expect(await canSend(view)).toBe(true)
      })

      it('says stopped from the frame alone when the run cannot be read again', async () => {
        mockRun = liveRun()
        const view = await renderView()
        mockSession = { ...mockSession, currentTurnId: null }
        await emit('agent_output', stopFrame)
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
        expect(view.queryByText('This turn failed')).toBeNull()
      })

      it('adds no empty answer for a stopped run', async () => {
        mockRun = liveRun()
        const view = await renderView()
        mockRun = stoppedAtReview()
        await emit('agent_output', stopFrame)
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
        const rows: { kind: string }[] = view.getByTestId('multi-agent-conversation-list').props.data
        expect(rows.map((r) => r.kind)).toEqual(['message', 'attempt', 'attempt', 'ended'])
      })

      it.each([
        ['Run again from the start', 'start'],
        ['Continue from Code review', 'continue'],
      ])('"%s" starts a run by the id of the stopped one, without text (AE19)', async (label, choice) => {
        mockPost.mockResolvedValue({ turnId: 't2', status: 'queued' })
        mockSession.currentTurnId = null
        mockRun = stoppedAtReview()
        const view = await renderView()
        mockConversation = [...mockConversation, raw('t2', 'user', `streamer: ${label}`, 1)]
        mockSession = { ...mockSession, currentTurnId: 't2' }
        mockRun = { turnId: 't2', stale: true }
        await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'half a thought')
        await act(async () => {
          await fireEvent.press(view.getByText(label))
        })
        expect(view.getByTestId('multi-agent-input').props.value).toBe('half a thought')
        expect(mockPost).toHaveBeenCalledTimes(1)
        expect(mockPost).toHaveBeenCalledWith('/api/sessions/sess-ma/input', { rerun: { choice, runId: 't1' } })
        // The line in the chat is the streamer's own; the stopped run before it stays stopped.
        await waitFor(() => expect(view.getByText(`streamer: ${label}`)).toBeTruthy())
        expect(view.queryByText(label)).toBeNull()
        expect(view.getByText('Run stopped')).toBeTruthy()
        expect(view.queryByText('This turn failed')).toBeNull()
        expect(view.getByTestId('multi-agent-working')).toHaveTextContent('Waiting for the worker…')
      })

      it('takes no second rerun tap before the new run shows', async () => {
        mockPost.mockResolvedValue({ turnId: 't2', status: 'queued' })
        mockSession.currentTurnId = null
        mockRun = stoppedAtReview()
        const view = await renderView()
        for (const id of ['run-again-continue', 'run-again-start']) {
          await act(async () => {
            await fireEvent.press(view.getByTestId(id))
          })
        }
        expect(mockPost).toHaveBeenCalledTimes(1)
      })

      it('shows how the run ended when its messages are on an older page', async () => {
        mockConversation = []
        mockSession.currentTurnId = null
        mockRun = stoppedAtReview()
        const view = await renderView()
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
      })

      it('names the running step after a send whose first frame was missed', async () => {
        mockConversation = []
        mockSession.currentTurnId = null
        mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
        const view = await renderView()
        mockRun = liveRun()
        await send(view, 'build it')
        await waitFor(() => expect(view.getByTestId('multi-agent-working')).toHaveTextContent('Running dev…'))
      })

      it('keeps a typed draft when a rerun button is tapped, and shows why it was refused', async () => {
        mockPost.mockRejectedValue(new NetworkError('full', 'SESSION_HISTORY_FULL', undefined, 413))
        mockSession.currentTurnId = null
        mockRun = stoppedAtReview()
        const view = await renderView()
        await fireEvent.changeText(view.getByTestId('multi-agent-input'), 'half a thought')
        await act(async () => {
          await fireEvent.press(view.getByText('Run again from the start'))
        })
        expect(view.getByTestId('multi-agent-send-error')).toBeTruthy()
        expect(view.getByTestId('multi-agent-input').props.value).toBe('half a thought')
      })

      it.each<[string, RunState]>([
        ['stopped at its first step', liveRun({ attempts: [{ step: 'dev', attempt: 1, status: 'stopped' }], ending: 'stopped' })],
        ['stopped before any step', liveRun({ attempts: [], ending: 'stopped' })],
        ['finished', liveRun({ attempts: [devDone, { step: 'review', attempt: 1, status: 'done' }], ending: 'finished' })],
        ['stopped, with results that can no longer be read', { turnId: 't1', stale: true, ending: 'stopped' }],
      ])('offers no rerun for a run that %s', async (_, run) => {
        mockSession.currentTurnId = null
        mockRun = run
        const view = await renderView()
        await waitFor(() => expect(view.getByTestId('run-ended')).toBeTruthy())
        expect(view.queryByText('Run again from the start')).toBeNull()
        expect(view.queryByText(/^Continue from/)).toBeNull()
      })

      it('shows the failing step and the reason, live and from the saved turn', async () => {
        mockRun = liveRun()
        const view = await renderView()
        mockRun = liveRun({ attempts: [devDone, { step: 'review', attempt: 1, status: 'failed' }], ending: 'failed' })
        await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'the reviewer broke' })
        await waitFor(() => expect(view.getByText('Run failed at Code review')).toBeTruthy())
        expect(view.getByText('the reviewer broke')).toBeTruthy()
        expect(view.getByText('Continue from Code review')).toBeTruthy()

        mockConversation = [...mockConversation, raw('t1', 'assistant', 'saved reason', 1, true)]
        await reconnect()
        await waitFor(() => expect(view.getAllByTestId('run-ended')).toHaveLength(1))
        expect(view.queryByText('This turn failed')).toBeNull()
        await view.unmount()
        __resetFailureReasonsForTests()
        const reopened = await renderView()
        await waitFor(() => expect(reopened.getByText('saved reason')).toBeTruthy())
        expect(reopened.getByText('Run failed at Code review')).toBeTruthy()
        expect(reopened.queryByText('This turn failed')).toBeNull()
      })

      it('goes from a running step to a failed run the user can continue or run again', async () => {
        mockRun = liveRun()
        const view = await renderView()
        await waitFor(() => expect(view.getByTestId('multi-agent-working')).toHaveTextContent('Running dev…'))
        expect(await canSend(view)).toBe(false)

        mockSession = { ...mockSession, status: 'waiting_input', currentTurnId: null }
        mockRun = liveRun({ attempts: [devDone, { step: 'review', attempt: 1, status: 'failed' }], ending: 'failed' })
        await emit('turn_failure', { sessionId: 'sess-ma', turnId: 't1', reason: 'the reviewer broke' })
        await waitFor(() => expect(view.getByText('Run failed at Code review')).toBeTruthy())
        expect(view.getByTestId('attempt-card-review-1')).toHaveTextContent(/Failed/)
        expect(view.getByTestId('attempt-card-dev-1')).not.toHaveTextContent(/Failed/)
        expect(view.queryByTestId('multi-agent-working')).toBeNull()
        expect(await canSend(view)).toBe(true)

        mockPost.mockResolvedValue({ turnId: 't2', status: 'queued' })
        await act(async () => {
          await fireEvent.press(view.getByText('Continue from Code review'))
        })
        expect(mockPost.mock.calls).toEqual([
          ['/api/sessions/sess-ma/input', { rerun: { choice: 'continue', runId: 't1' } }],
        ])
      })

      it('puts the ended line after the answer and names the checks that were overruled', async () => {
        mockConversation = [raw('t1', 'user', 'build it', 0), raw('t1', 'user', 'Approve', 1), raw('t1', 'assistant', 'built', 2)]
        mockSession.currentTurnId = null
        mockRun = liveRun({ attempts: [devDone], ending: 'finished', overruled: ['review'] })
        const view = await renderView()
        const texts = ['build it', 'dev · attempt 1', 'Approve', 'built', 'Run finished']
        expect(order(view, texts)).toEqual(texts)
        expect(view.getByText('Overruled: Code review')).toBeTruthy()
      })

      it('says only that the run ended for an ending it does not know', async () => {
        mockSession.currentTurnId = null
        mockRun = JSON.parse(JSON.stringify(stoppedAtReview()).replace('"ending":"stopped"', '"ending":"parked"')) as LiveRunState
        const view = await renderView()
        await waitFor(() => expect(view.getByText('Run ended')).toBeTruthy())
        expect(view.queryByText('Run again from the start')).toBeNull()
      })

      it('waits for the worker until the first event, then sends a new message after the stop (AE25)', async () => {
        mockConversation = []
        mockSession = { ...mockSession, status: 'waiting_input', currentTurnId: null }
        mockPost.mockResolvedValueOnce({ turnId: 't1', status: 'queued' })
        const view = await renderView()
        mockRun = { turnId: 't1', stale: true }
        mockSession = { ...mockSession, currentTurnId: 't1' }
        await send(view, 'build it')
        await waitFor(() => expect(view.getByText('Waiting for the worker…')).toBeTruthy())
        expect(view.getByTestId('multi-agent-input').props.value).toBe('')

        mockRun = { turnId: 't1', stale: true, ending: 'stopped' }
        mockSession = { ...mockSession, currentTurnId: null }
        await emit('agent_output', stopFrame)
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
        mockPost.mockResolvedValueOnce({ turnId: 't2', status: 'queued' })
        await send(view, 'again')
        expect(mockPost).toHaveBeenLastCalledWith('/api/sessions/sess-ma/input', { text: 'again' })
      })

      it('waits for the worker for a phone that joins before the first event, until a stage frame', async () => {
        // The flow is the previous run's: the session keeps it.
        mockSession.flow = { name: 'build-feature' }
        mockRun = { turnId: 't1', stale: true }
        const view = await renderView()
        await waitFor(() => expect(view.getByText('Waiting for the worker…')).toBeTruthy())
        expect(view.queryByTestId('run-steps-gone')).toBeNull()
        await emit('session_update', { sessionId: 'sess-ma', turnId: 't1', stage: 'review', stalledSinceMs: 0 })
        expect(view.getByText('Reviewing…')).toBeTruthy()
      })

      it('reads the session again after a send, which is what brings the stop button', async () => {
        mockSession = { ...mockSession, currentTurnId: null }
        mockConversation = []
        mockPost.mockResolvedValue({ turnId: 't1', status: 'queued' })
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        const view = await render(
          <QueryClientProvider client={qc}>
            <MultiAgentConversationView serverId="srv1" sessionId="sess-ma" />
          </QueryClientProvider>,
        )
        mockSession = { ...mockSession, currentTurnId: 't1' }
        await send(view, 'build it')
        await waitFor(() =>
          expect(qc.getQueryData<{ currentTurnId: string }>(['session', 'srv1', 'sess-ma'])?.currentTurnId).toBe('t1'),
        )
      })

      it('keeps the last known steps and says they may be out of date when the worker cannot be reached', async () => {
        mockSession.flow = { name: 'build-feature' }
        mockRun = liveRun({ attempts: [devDone, { step: 'review', attempt: 1, status: 'running' }] })
        const view = await renderView()
        expect(view.queryByTestId('run-out-of-date')).toBeNull()
        mockRun = { turnId: 't1', stale: true }
        await reconnect()
        await waitFor(() => expect(view.getByTestId('run-out-of-date')).toBeTruthy())
        expect(view.getByTestId('attempt-card-dev-1')).toBeTruthy()
        expect(view.queryByTestId('run-steps-gone')).toBeNull()

        mockRun = { turnId: 't1', stale: true, ending: 'stopped' }
        await emit('agent_output', stopFrame)
        await waitFor(() => expect(view.getByText('Run stopped')).toBeTruthy())
        expect(view.queryByTestId('run-out-of-date')).toBeNull()
        // Nor can its results be read to continue from.
        expect(view.queryByText('Continue from Code review')).toBeNull()

        // Another run's steps are never kept for this one.
        mockRun = { turnId: 't2', stale: true }
        await reconnect()
        await waitFor(() => expect(view.queryByTestId('run-step-strip')).toBeNull())
      })

      it('does not speak of a step list for a run that never had one', async () => {
        mockConversation = [raw('t1', 'user', 'build it', 0), raw('t1', 'assistant', 'built', 1)]
        mockSession.currentTurnId = null
        mockRun = { turnId: 't1', stale: true }
        const view = await renderView()
        expect(view.queryByTestId('run-steps-gone')).toBeNull()
      })
    })
  })
})
