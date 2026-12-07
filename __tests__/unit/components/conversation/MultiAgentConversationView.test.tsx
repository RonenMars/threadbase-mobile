import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, cleanup, waitFor } from '@testing-library/react-native'
import { createWrapper } from '@/test-utils'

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
let mockConversation: RawMsg[] = []
let mockSession: { id: string; status: string; multiAgent: boolean; currentTurnId?: string | null } = {
  id: 'sess-ma',
  status: 'waiting_input',
  multiAgent: true,
}

// While set, every GET waits on it: the window between a mount or reconnect and
// the fresh state arriving is where a stale flag would show.
let mockHold: Promise<void> | null = null

async function mockGet(path: string) {
  if (mockHold) await mockHold
  if (path.startsWith('/api/conversations/sess-ma')) {
    return { meta: { id: 'sess-ma', project_name: 'p' }, messages: mockConversation }
  }
  if (path === '/api/sessions/sess-ma') return { ...mockSession }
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
    getClient: () => mockClient,
  },
}))
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  createApiForServer: () => ({
    get: (path: string) => mockGet(path),
    getWithMeta: async (path: string) => ({ status: 200, body: await mockGet(path), etag: null }),
    post: (...args: [string, object]) => mockPost(...args),
  }),
}))
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }))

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

async function emit(type: string, payload: Record<string, string | number | object[]>) {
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
    mockConversation = []
    mockHold = null
    mockSession = { id: 'sess-ma', status: 'waiting_input', multiAgent: true }
    __resetTriggerGuardForTests()
    __resetFailureReasonsForTests()
  })
  afterEach(() => {
    cleanup()
    jest.useRealTimers()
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
    expect(view.getByText('Working…')).toBeTruthy()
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

  it('takes the sign-off card down when the gate closes', async () => {
    const view = await renderView()
    await emit('prompt_snapshot', { schemaVersion: 1, sessionId: 'sess-ma', sequence: 0, prompts: [] })
    await emit('permission', signoffGate)
    expect(view.getByText('Approve')).toBeTruthy()
    await emit('permission_cancelled', { sessionId: 'sess-ma' })
    expect(view.queryByText('Approve')).toBeNull()
  })
})
