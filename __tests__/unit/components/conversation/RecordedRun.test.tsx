import React from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native'
import { attemptOutput, eventsFor, foldRun, frameFor, questionFrame, stopEvents } from '@/e2e/recorded-run'
import { createWrapper } from '@/test-utils'
import '@/test-utils/i18n-setup'
import type { LiveRunState } from '@/types/api'

// The worker's recorded run, played into the real view: only HTTP and the WS client are fake.

type Frame = ReturnType<typeof frameFor>

const SESSION = 'sess-build-feature'
const TURN = 'turn-build-feature'
const EVENTS = eventsFor({ sessionId: SESSION, turnId: TURN })

const mockHandlers: Record<string, ((msg: Frame) => void)[]> = {}
const mockPost = jest.fn()
const mockCancelRun = jest.fn()
let mockRun: LiveRunState | null = null

async function mockGet(path: string) {
  if (path.startsWith('/api/conversations/sess-build-feature')) {
    return {
      meta: { id: 'sess-build-feature', project_name: 'p' },
      messages: [
        {
          message_index: 0,
          uuid: 'turn-build-feature-user',
          role: 'user',
          timestamp: '2026-12-19T00:00:00Z',
          text: 'Build it',
          content: [{ type: 'text', text: 'Build it' }],
        },
      ],
    }
  }
  if (path === '/api/sessions/sess-build-feature') {
    return { id: 'sess-build-feature', status: 'running', multiAgent: true }
  }
  throw new Error(`unexpected GET ${path}`)
}

jest.mock('@/services/ws-client', () => ({
  wsManager: {
    acquireSession: jest.fn(),
    releaseSession: jest.fn(),
    onAnyStatusChange: () => () => {},
    getClient: () => ({
      send: jest.fn(),
      on: (type: string, handler: (msg: Frame) => void) => {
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
  getRunState: async () => mockRun,
  cancelRun: (server: string, session: string) => mockCancelRun(server, session),
  createApiForServer: () => ({
    get: (path: string) => mockGet(path),
    getWithMeta: async (path: string) => ({ status: 200, body: await mockGet(path), etag: null }),
    post: (...args: [string, object]) => mockPost(...args),
  }),
}))
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => void | (() => void)) => {
    require('react').useEffect(() => cb(), [cb])
  },
  useIsFocused: () => true,
}))

// eslint-disable-next-line import/first
import { MultiAgentConversationView, __resetFailureReasonsForTests } from '@/components/conversation/MultiAgentConversationView'
// eslint-disable-next-line import/first
import { __resetTriggerGuardForTests } from '@/hooks/conversationCursor'

type View = Awaited<ReturnType<typeof render>>

async function renderView(): Promise<View> {
  const view = await render(<MultiAgentConversationView serverId="srv1" sessionId={SESSION} />, {
    wrapper: createWrapper(),
  })
  await waitFor(() => expect(view.queryByTestId('multi-agent-conversation-list')).toBeTruthy())
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return view
}

/** Sends events[from..to] in order. The worker writes the run state before it sends each one. */
async function play(events: typeof EVENTS, from: number, to = events.length) {
  for (let i = from; i < to; i++) {
    mockRun = foldRun(events.slice(0, i + 1))
    const frame = frameFor(events[i])
    await act(async () => {
      const opened = events[i].type === 'gate_closed' ? events[i - 1] : events[i]
      if (opened?.payload?.intent === 'question') {
        const question = questionFrame(opened, events[i].type === 'gate_closed' ? 'resolved' : 'open')
        for (const handler of mockHandlers.prompt_event ?? []) handler(question)
      }
      for (const handler of [...(mockHandlers[frame.type] ?? [])]) handler(frame)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

const cardIds = (view: View) =>
  view.queryAllByTestId(/^attempt-card-/).map((card) => String(card.props.testID).replace('attempt-card-', ''))

const QUESTION = EVENTS.findIndex(e => e.payload?.intent === 'question')
const GATE_OPEN = EVENTS.findIndex((event) => event.type === 'gate_open')

describe('the recorded build-feature run', () => {
  beforeEach(() => {
    for (const type of Object.keys(mockHandlers)) delete mockHandlers[type]
    mockPost.mockReset().mockResolvedValue({ ok: true })
    mockCancelRun.mockReset().mockResolvedValue(undefined)
    mockRun = null
    __resetTriggerGuardForTests()
    __resetFailureReasonsForTests()
  })
  afterEach(() => cleanup())

  it('ends with the attempt cards, the answered decision and "finished" of the recording', async () => {
    const view = await renderView()

    await play(EVENTS, 0, GATE_OPEN + 1)
    expect(cardIds(view)).toEqual(['spec-1', 'check-spec-1', 'approve-spec-1'])
    expect(view.getByText(/^Is this spec right\?/)).toBeTruthy()
    expect(view.getByTestId('run-step-approve-spec').props.accessibilityLabel).toBe('approve-spec, Running')
    await act(async () => {
      await fireEvent.press(view.getByText('Approve'))
    })
    await act(async () => {
      await fireEvent.press(view.getAllByLabelText('Send')[0])
    })
    expect(mockPost).toHaveBeenCalledWith(
      '/api/sessions/sess-build-feature/permission/answer',
      expect.objectContaining({ optionIndex: 0, gateId: EVENTS[GATE_OPEN].payload?.gateId }),
    )

    await play(EVENTS, GATE_OPEN + 1, QUESTION + 1)
    expect(view.getByText('Which database?')).toBeTruthy()
    expect(view.queryByText('Chat about this')).toBeNull()
    expect(view.getByText('Stop the run')).toBeTruthy()
    await fireEvent.press(view.getByText('SQLite'))
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      '/api/sessions/sess-build-feature/prompt/answer',
      expect.objectContaining({ responses: [{ questionId: 'database', optionIds: ['option-0'] }] }),
    ))
    await play(EVENTS, QUESTION + 1)
    expect(view.queryByText('Which database?')).toBeNull()
    expect(view.queryByText(/^Is this spec right\?/)).toBeNull()
    expect(view.getByTestId('run-step-approve-spec').props.accessibilityLabel).toBe('approve-spec, Done')
    // Without a layout the list keeps to its first ten rows.
    const list = view.getByTestId('multi-agent-conversation-list')
    await fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 4000 } } })
    await fireEvent(list, 'contentSizeChange', 400, 1000)
    await waitFor(() => expect(view.getByText('Run finished')).toBeTruthy())
    expect(cardIds(view)).toEqual([
      'spec-1',
      'check-spec-1',
      'approve-spec-1',
      'design-1',
      'dev-1',
      'review-1',
      'dev-2',
      'review-2',
      'verify-1',
      'dev-3',
      'review-3',
      'verify-2',
    ])
    expect(view.getAllByText('Asked for changes')).toHaveLength(2)
    expect(view.getByText('Sent back by review')).toBeTruthy()
    expect(view.getByText('Sent back by verify')).toBeTruthy()
    expect(view.getByText('check notes 2')).toBeTruthy()
    expect(view.getByText('check notes 4')).toBeTruthy()
    expect(view.getByText('weaver output 4')).toBeTruthy()
    expect(view.queryByTestId('multi-agent-working')).toBeNull()
  })

  it('submits free text with the question id even when there are no suggestions', async () => {
    const view = await renderView()
    const event = EVENTS[QUESTION]
    await play([{ ...event, payload: { ...event.payload, options: ['Stop the run'] } }], 0)
    expect(view.queryByText('Chat about this')).toBeNull()
    expect(view.getByText('Stop the run')).toBeTruthy()
    await fireEvent.press(view.getByText('Type something.'))
    await fireEvent.changeText(view.getByTestId('question-other-input'), 'Postgres')
    await fireEvent.press(view.getAllByLabelText('Send')[0])
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      '/api/sessions/sess-build-feature/prompt/answer',
      expect.objectContaining({
        promptId: questionFrame(event).prompt.promptId,
        revision: 1, responses: [{ questionId: 'database', text: 'Postgres' }],
      }),
    ))
  })

  it('stops the run without answering the question', async () => {
    const view = await renderView()
    await play(EVENTS, QUESTION, QUESTION + 1)
    expect(view.getByText('Type something.')).toBeTruthy()
    await fireEvent.press(view.getByText('Stop the run'))
    await waitFor(() => expect(mockCancelRun).toHaveBeenCalledWith('srv1', SESSION))
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('ends as stopped when the run is stopped at its decision', async () => {
    const view = await renderView()
    const asked = EVENTS.slice(0, GATE_OPEN + 1)
    const stopped = [...asked, ...stopEvents(asked)]

    await play(stopped, 0)

    expect(frameFor(stopped[stopped.length - 1])).toMatchObject({ type: 'agent_output', stage: 'done', ending: 'stopped' })
    expect(view.getByText('Run stopped')).toBeTruthy()
    expect(view.queryByText(/^Is this spec right\?/)).toBeNull()
    expect(cardIds(view)).toEqual(['spec-1', 'check-spec-1', 'approve-spec-1'])
  })

  it('marks the step that was running when the run is stopped', () => {
    const working = EVENTS.slice(0, EVENTS.findIndex((event) => event.step?.id === 'design') + 1)
    expect(foldRun([...working, ...stopEvents(working)])).toMatchObject({
      ending: 'stopped',
      attempts: [{ status: 'done' }, { status: 'done' }, { status: 'done' }, { step: 'design', status: 'stopped' }],
    })
  })

  it('reads the output of one attempt', () => {
    expect(attemptOutput(EVENTS, 'dev', 2)).toBe('weaver output 3')
    expect(attemptOutput(EVENTS, 'dev', 4)).toBeUndefined()
  })
})
