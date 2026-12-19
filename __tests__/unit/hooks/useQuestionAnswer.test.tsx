import React from 'react'
import { NoteUnsupportedError } from '@/utils/permissionAnswerKeys'
import { renderHook, act, render } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { QuestionCard } from '@/components/terminal/QuestionCard'
import { useQuestionAnswer } from '@/hooks/useQuestionAnswer'
import { NetworkError } from '@/services/api-client'
import { useServersStore } from '@/stores/servers'
import type { PermissionWsMessage, Prompt, QuestionWsMessage } from '@/types/api'

type ClientHandler = (msg: unknown) => void

jest.mock('@/services/ws-client', () => {
  const clientListeners = new Map<string, Set<ClientHandler>>()
  const send = jest.fn()
  return {
    wsManager: {
      getClient: () => ({
        send,
        on: (type: string, handler: ClientHandler) => {
          if (!clientListeners.has(type)) clientListeners.set(type, new Set())
          clientListeners.get(type)!.add(handler)
          return () => clientListeners.get(type)!.delete(handler)
        },
      }),
      onAnyStatusChange: () => () => {},
    },
    __wsSend: send,
    __wsTest: {
      emit: (type: string, msg: unknown) => clientListeners.get(type)?.forEach((l) => l(msg)),
    },
  }
})

const { __wsTest } = jest.requireMock('@/services/ws-client') as {
  __wsTest: { emit: (type: string, msg: unknown) => void }
}

const gate: PermissionWsMessage = {
  type: 'permission',
  sessionId: 's1',
  prompt: 'Do you want to proceed?',
  detail: 'Bash command',
  options: [{ index: 1, label: 'Yes' }, { index: 2, label: 'No' }],
  contentKey: 'Do you want to proceed?::Bash command::1.Yes,2.No',
}

type Mutation = {
  mutateAsync: jest.Mock
  isPending: boolean
  isError: boolean
  error: Error | null
}

const mutation = (over: Partial<Mutation> = {}): Mutation => ({
  mutateAsync: jest.fn().mockResolvedValue({ ok: true }),
  isPending: false,
  isError: false,
  error: null,
  ...over,
})

// The mutations are passed in rather than created inside the hook, and these
// stand-ins are how that is enforced: a hook that called useSessionActions()
// itself would ignore them and read a second, independent instance.
async function setup(over: { respondToQuestion?: Mutation; answerPermission?: Mutation; answerPrompt?: Mutation; onSessionQuit?: jest.Mock } = {}) {
  const respondToQuestion = over.respondToQuestion ?? mutation()
  const answerPermission = over.answerPermission ?? mutation()
  const answerPrompt = over.answerPrompt ?? mutation()
  const onSessionQuit = over.onSessionQuit
  // A provider the hook itself does not need. It is here so the mutant that
  // calls useSessionActions() internally can actually run and report a real
  // isPending, instead of throwing for want of a provider — a mutant that
  // crashes proves the test noticed a change, not that it noticed the wrong
  // busy state.
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  const rendered = await renderHook(() =>
    useQuestionAnswer({
      serverId: 'srv-1',
      sessionId: 's1',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stand-ins for two react-query mutations
      respondToQuestion: respondToQuestion as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
      answerPermission: answerPermission as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
      answerPrompt: answerPrompt as any,
      onSessionQuit,
    }),
    { wrapper },
  )
  return { ...rendered, respondToQuestion, answerPermission, answerPrompt, onSessionQuit }
}

describe('useQuestionAnswer – the mutations it was given', () => {
  // The constraint that decides the hook's shape. If it created its own
  // useSessionActions(), answerBusy would report isPending from the instance
  // the answer did NOT go through: the card's rows would unlock while the
  // request was still out, or stay locked after it landed. Neither looks wrong
  // on screen.
  it('reports busy from the permission mutation it was handed', async () => {
    const { result } = await setup({ answerPermission: mutation({ isPending: true }) })
    expect(result.current.answerBusy).toBe(true)
  })

  it('reports busy from the question mutation it was handed', async () => {
    const { result } = await setup({ respondToQuestion: mutation({ isPending: true }) })
    expect(result.current.answerBusy).toBe(true)
  })

  it('is not busy when neither is in flight', async () => {
    const { result } = await setup()
    expect(result.current.answerBusy).toBe(false)
  })

  it('answers through the mutation it was handed, not one of its own', async () => {
    const { result, answerPermission } = await setup()
    await act(() => __wsTest.emit('permission', gate))
    await act(async () => { await result.current.handleAnswerPermission(0) })

    expect(answerPermission.mutateAsync).toHaveBeenCalledWith({
      contentKey: gate.contentKey,
      optionIndex: 0,
      keys: '1\r',
    })
  })

  // The derived messages read the same instances, for the same reason.
  it('derives the calm notice from the handed mutation being closed', async () => {
    const closed = mutation({ isError: true, error: new NetworkError('409', 'gate_closed') })
    const { result } = await setup({ answerPermission: closed })
    expect(result.current.answerNoticeMessage).not.toBeNull()
    expect(result.current.answerErrorMessage).toBeNull()
  })

  it('derives an error message from the handed mutation failing retryably', async () => {
    const failed = mutation({ isError: true, error: new NetworkError('Server returned 500') })
    const { result } = await setup({ answerPermission: failed })
    expect(result.current.answerErrorMessage).toBe('Server returned 500')
    expect(result.current.answerNoticeMessage).toBeNull()
  })
})

// #954: only gate_closed means the streamer dropped its gate. On the other two
// it keeps the gate open, /input keeps answering 409 prompt_pending, and nothing
// is broadcast — so the stale card goes without suppression and the live gate is
// asked for over the subscribe replay. The reply reads as an error, not "it's
// closed".
describe('useQuestionAnswer – which permission refusals take the card down', () => {
  const { __wsSend: mockSend } = jest.requireMock('@/services/ws-client') as { __wsSend: jest.Mock }
  const resubscribe = { type: 'subscribe_session', sessionId: 's1' }

  beforeEach(() => { mockSend.mockClear() })

  it('clears the card on gate_closed, arms the repaint suppression, and does not resubscribe', async () => {
    const closed = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'gate_closed')) })
    const { result } = await setup({ answerPermission: closed })
    await act(() => __wsTest.emit('permission', gate))
    await act(async () => { await result.current.handleAnswerPermission(0) })
    expect(result.current.activeQuestion).toBeNull()
    expect(mockSend).not.toHaveBeenCalled()

    await act(() => __wsTest.emit('permission', gate))
    expect(result.current.activeQuestion).toBeNull()
  })

  it('drops the stale card on gate_mismatch, asks for the live gate, and the replayed gate is answerable', async () => {
    const rejected = mutation({
      mutateAsync: jest.fn().mockRejectedValueOnce(new NetworkError('409', 'gate_mismatch')).mockResolvedValue({ ok: true }),
    })
    const { result } = await setup({ answerPermission: rejected })
    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-old' }))
    await act(async () => { await result.current.handleAnswerPermission(0) })

    expect(result.current.activeQuestion).toBeNull()
    expect(mockSend).toHaveBeenCalledWith(resubscribe)

    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-live' }))
    expect(result.current.answerPhase).toBe('active')
    await act(async () => { await result.current.handleAnswerPermission(0) })
    expect(rejected.mutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ gateId: 'gate-live' }))
    expect(result.current.answerPhase).toBe('pending')
  })

  it('arms no suppression on gate_mismatch: a repaint of the dropped gate still lands', async () => {
    const rejected = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'gate_mismatch')) })
    const { result } = await setup({ answerPermission: rejected })
    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-old' }))
    await act(async () => { await result.current.handleAnswerPermission(0) })
    expect(result.current.activeQuestion).toBeNull()

    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-old' }))
    expect(result.current.answerPhase).toBe('active')
  })

  // The case clear() would have swallowed: the replay carries the same key as
  // the card that was dropped.
  it('re-shows the same gate replayed after unknown_option', async () => {
    const rejected = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'unknown_option')) })
    const { result } = await setup({ answerPermission: rejected })
    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-7' }))
    await act(async () => { await result.current.handleAnswerPermission(0) })

    expect(result.current.activeQuestion).toBeNull()
    expect(mockSend).toHaveBeenCalledWith(resubscribe)

    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-7' }))
    expect(result.current.activeQuestion).not.toBeNull()
    expect(result.current.answerPhase).toBe('active')
  })

  it('shows the closed notice, not an error, for gate_closed', async () => {
    const { result } = await setup({ answerPermission: mutation({ isError: true, error: new NetworkError('Server returned 409', 'gate_closed') }) })
    expect(result.current.answerNoticeMessage).toBe("That question isn't open anymore.")
    expect(result.current.answerErrorMessage).toBeNull()
  })

  it.each(['gate_mismatch', 'unknown_option'])(
    'shows an actionable error, not the closed notice, for %s',
    async (reason) => {
      const { result } = await setup({ answerPermission: mutation({ isError: true, error: new NetworkError('Server returned 409', reason) }) })
      expect(result.current.answerErrorMessage).toBe('That prompt changed — check it and answer again.')
      expect(result.current.answerNoticeMessage).toBeNull()
    },
  )

  // Negative control: same status, unrecognised code — the list decides, not the 409.
  it('keeps the server message for an unrecognised 409 code', async () => {
    const { result } = await setup({ answerPermission: mutation({ isError: true, error: new NetworkError('Server returned 409', 'some_future_reason') }) })
    expect(result.current.answerErrorMessage).toBe('Server returned 409')
    expect(result.current.answerNoticeMessage).toBeNull()
  })
})

describe('useQuestionAnswer – gate identity on the answer', () => {
  // The server's per-instance id travels from the WS frame, through the card,
  // into the answer next to contentKey. contentKey stays: a streamer that
  // predates gateId answers on it alone, and the fallback keys are unchanged.
  it('echoes the gateId the gate arrived with', async () => {
    const { result, answerPermission } = await setup()
    await act(() => __wsTest.emit('permission', { ...gate, gateId: 'gate-instance-7' }))
    await act(async () => { await result.current.handleAnswerPermission(1) })

    expect(answerPermission.mutateAsync).toHaveBeenCalledWith({
      contentKey: gate.contentKey,
      gateId: 'gate-instance-7',
      optionIndex: 1,
      keys: '2\r',
    })
  })

  // Old streamer: no gateId on the wire, none on the answer.
  it('sends no gateId when the gate carried none', async () => {
    const { result, answerPermission } = await setup()
    await act(() => __wsTest.emit('permission', gate))
    await act(async () => { await result.current.handleAnswerPermission(0) })

    expect(answerPermission.mutateAsync.mock.calls[0][0].gateId).toBeUndefined()
  })
})

const question: QuestionWsMessage = {
  type: 'question',
  sessionId: 's1',
  toolUseId: 'tool-1',
  questions: [
    { question: 'Which language?', header: 'Language', multiSelect: false, options: [
      { label: 'TypeScript', description: '' },
      { label: 'Go', description: '' },
    ] },
  ],
}

describe('useQuestionAnswer – a note beside the option', () => {
  it('hands the note on with the option', async () => {
    const { result, answerPermission } = await setup()
    await act(() => __wsTest.emit('permission', gate))
    await act(async () => { await result.current.handleAnswerPermission(1, 'shorter') })

    expect(answerPermission.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ optionIndex: 1, text: 'shorter' }))
  })
})

describe('useQuestionAnswer – a server that takes no note', () => {
  it('says so in the app language', async () => {
    const failed = { ...mutation(), isError: true, error: new NoteUnsupportedError() }
    const { result } = await setup({ answerPermission: failed })
    expect(result.current.answerErrorMessage).toMatch(/can't take a note/)
  })
})

describe('useQuestionAnswer – an answer the server refuses to write', () => {
  // 400 unsupported_prompt_shape / incomplete_answer: the question is still
  // open on the host and can be answered in the terminal. Clearing the card
  // here would hide the one thing that tells the user that.
  it.each(['unsupported_prompt_shape', 'incomplete_answer'])(
    'keeps the card up on %s',
    async (code) => {
      const refused = mutation({
        mutateAsync: jest.fn().mockRejectedValue(new NetworkError('Answer this one in the terminal', code)),
      })
      const { result } = await setup({ respondToQuestion: refused })
      await act(() => __wsTest.emit('question', question))
      expect(result.current.activeQuestion).not.toBeNull()

      await act(async () => {
        await result.current.handleAnswerQuestion('tool-1', { 'Which language?': 'TypeScript' })
      })

      expect(refused.mutateAsync).toHaveBeenCalledTimes(1)
      expect(result.current.activeQuestion).not.toBeNull()
      expect(result.current.answerPhase).toBe('active')
    },
  )

  // A multi-select answer carrying a label the streamer no longer has (400
  // unknown_option, nothing written). The card stays so the user can retry or
  // answer in the terminal, and the failure reads as an error rather than
  // being swallowed or thrown.
  it('keeps the card up and surfaces the error when a multi-select answer is refused as unknown_option', async () => {
    const refused = mutation({
      mutateAsync: jest.fn().mockRejectedValue(new NetworkError('Server returned 400', 'unknown_option')),
    })
    const { result } = await setup({ respondToQuestion: refused })
    await act(() => __wsTest.emit('question', question))

    await act(async () => {
      await result.current.handleAnswerQuestion('tool-1', { 'Which language?': ['TypeScript', 'Go'] })
    })

    expect(refused.mutateAsync).toHaveBeenCalledWith({ toolUseId: 'tool-1', answers: { 'Which language?': ['TypeScript', 'Go'] } })
    expect(result.current.activeQuestion).not.toBeNull()
    expect(result.current.answerPhase).toBe('active')
  })

  it('shows an unknown_option refusal as the answer error', async () => {
    const refused = mutation({ isError: true, error: new NetworkError('Server returned 400', 'unknown_option') })
    const { result } = await setup({ respondToQuestion: refused })
    expect(result.current.answerErrorMessage).toBe('Server returned 400')
    expect(result.current.answerNoticeMessage).toBeNull()
  })

  // Negative control: a closed question DOES clear the card through the same
  // handler — so the case above passes because of the code, not because the
  // handler never clears anything.
  it('clears the card on question_gone through the same handler', async () => {
    const closed = mutation({
      mutateAsync: jest.fn().mockRejectedValue(new NetworkError('Server returned 409', 'question_gone')),
    })
    const { result } = await setup({ respondToQuestion: closed })
    await act(() => __wsTest.emit('question', question))
    expect(result.current.activeQuestion).not.toBeNull()

    await act(async () => {
      await result.current.handleAnswerQuestion('tool-1', { 'Which language?': 'TypeScript' })
    })

    expect(result.current.activeQuestion).toBeNull()
  })

  it.each(['unsupported_prompt_shape', 'incomplete_answer'])(
    'shows the server guidance for %s as the error, not the closed notice',
    async (code) => {
      const refused = mutation({ isError: true, error: new NetworkError('Answer this one in the terminal', code) })
      const { result } = await setup({ respondToQuestion: refused })
      expect(result.current.answerErrorMessage).toBe('Answer this one in the terminal')
      expect(result.current.answerNoticeMessage).toBeNull()
    },
  )
})

describe('useQuestionAnswer – the "Type something." and "Chat about this" answers', () => {
  // The refusals carry only a reason, so the error's own message would read
  // "Server returned 400/409". The text the user typed is still on the card.
  it.each([
    ['invalid_text', 400, "The terminal can't take that text. Remove tabs or other control characters, or shorten it, and send again."],
    ['text_field_timeout', 409, "The terminal didn't take your text in time. It's still here; send it again."],
  ])('reads %s as its own error, not the bare status', async (code, status, message) => {
    const refused = mutation({ isError: true, error: new NetworkError(`Server returned ${status}`, code) })
    const { result } = await setup({ respondToQuestion: refused })
    expect(result.current.answerErrorMessage).toBe(message)
    expect(result.current.answerNoticeMessage).toBeNull()
  })

  it('keeps the card up when free text is refused', async () => {
    const refused = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('Server returned 409', 'text_field_timeout')) })
    const { result } = await setup({ respondToQuestion: refused })
    await act(() => __wsTest.emit('question', question))

    let landed: boolean | undefined
    await act(async () => {
      landed = await result.current.handleAnswerQuestion('tool-1', { 'Which language?': { other: 'Rust' } })
    })

    expect(refused.mutateAsync).toHaveBeenCalledWith({ toolUseId: 'tool-1', answers: { 'Which language?': { other: 'Rust' } } })
    expect(landed).toBe(false)
    expect(result.current.activeQuestion).not.toBeNull()
    expect(result.current.answerPhase).toBe('active')
  })

  // The host focuses the composer only on an answer that landed.
  it('reports an answer that landed', async () => {
    const ok = mutation({ mutateAsync: jest.fn().mockResolvedValue({ ok: true }) })
    const { result } = await setup({ respondToQuestion: ok })
    await act(() => __wsTest.emit('question', question))

    let landed: boolean | undefined
    await act(async () => {
      landed = await result.current.handleAnswerQuestion('tool-1', { 'Which language?': 'Chat about this' })
    })

    expect(landed).toBe(true)
  })

  it('reports nothing landed with no question open', async () => {
    const ok = mutation({ mutateAsync: jest.fn().mockResolvedValue({ ok: true }) })
    const { result } = await setup({ respondToQuestion: ok })
    let landed: boolean | undefined
    await act(async () => {
      landed = await result.current.handleAnswerQuestion('tool-1', { 'Which language?': 'Chat about this' })
    })
    expect(landed).toBe(false)
    expect(ok.mutateAsync).not.toHaveBeenCalled()
  })
})

describe('useQuestionAnswer – a multi-select question whose checkboxes the streamer could not read', () => {
  const multiQuestion: QuestionWsMessage = {
    ...question,
    questions: [{ ...question.questions[0], multiSelect: true, multiSelectUnverified: true }],
  }

  // Same fail-closed shape as the prompt contract: no rows to tap, so there is
  // no request to refuse and no error toast to show.
  it('renders a disabled card with no tappable option and sends nothing', async () => {
    const { result, respondToQuestion } = await setup()
    await act(() => __wsTest.emit('question', multiQuestion))
    const block = result.current.activeQuestion
    expect(block?.questions[0].multiSelectUnverified).toBe(true)

    const onSelect = jest.fn()
    const { getByTestId } = await render(<QuestionCard block={block!} onSelect={onSelect} />)
    expect(getByTestId('question-card-unsupported')).toBeTruthy()
    expect(onSelect).not.toHaveBeenCalled()
    expect(respondToQuestion.mutateAsync).not.toHaveBeenCalled()
  })

  it('keeps a single-select question answerable', async () => {
    const { result } = await setup()
    await act(() => __wsTest.emit('question', question))
    const block = result.current.activeQuestion
    expect(block?.unsupportedShape).toBeUndefined()
    expect(block?.questions[0].options.map(o => o.label)).toEqual(['TypeScript', 'Go'])

    const { getAllByRole, queryByTestId } = await render(<QuestionCard block={block!} onSelect={jest.fn()} />)
    expect(getAllByRole('button')).toHaveLength(2)
    expect(queryByTestId('question-card-unsupported')).toBeNull()
  })
})

const PROMPT: Prompt = {
  schemaVersion: 1,
  sessionId: 's1',
  promptId: 'prompt-1',
  revision: 1,
  state: 'open',
  intent: 'approval',
  title: 'Approval',
  message: 'Do you want to proceed?',
  detail: 'Bash command\ngit push',
  questions: [
    {
      questionId: 'q-1',
      text: 'Do you want to proceed?',
      header: 'Approval',
      inputMode: 'single',
      options: [
        { optionId: 'opt-yes', label: 'Yes' },
        { optionId: 'opt-no', label: 'No' },
      ],
      allowOther: false,
      secret: 'unknown',
    },
  ],
  answerRequirement: 'unknown',
  expiresAt: null,
  provenance: { source: 'screen', confidence: 'inferred' },
}

const promptEvent = (prompt: Prompt) => ({ type: 'prompt_event', sessionId: 's1', sequence: 1, prompt })

const OTHER_PROMPT: Prompt = { ...PROMPT, revision: 4, questions: [{ ...PROMPT.questions[0], allowOther: true }] }

describe('useQuestionAnswer – the prompt card\'s own rows', () => {
  it('sends typed text and the chat row as a response on the prompt route, and resolves true', async () => {
    const { result, answerPrompt } = await setup()
    await act(() => __wsTest.emit('prompt_event', promptEvent(OTHER_PROMPT)))

    let landed: boolean | undefined
    await act(async () => { landed = await result.current.handleAnswerPromptRow({ text: 'Postgres' }) })
    expect(landed).toBe(true)
    expect(answerPrompt.mutateAsync.mock.calls[0][0]).toMatchObject({
      promptId: 'prompt-1', revision: 4, responses: [{ questionId: 'q-1', text: 'Postgres' }],
    })
    expect(answerPrompt.mutateAsync.mock.calls[0][0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.current.answerPhase).toBe('pending')

    await act(() => __wsTest.emit('prompt_event', promptEvent({ ...OTHER_PROMPT, promptId: 'prompt-2' })))
    await act(async () => { await result.current.handleAnswerPromptRow({ chatAbout: true }) })
    expect(answerPrompt.mutateAsync.mock.calls[1][0]).toMatchObject({
      promptId: 'prompt-2', responses: [{ questionId: 'q-1', chatAbout: true }],
    })
  })

  it('sends nothing when the question did not set allowOther', async () => {
    const { result, answerPrompt } = await setup()
    await act(() => __wsTest.emit('prompt_event', promptEvent(PROMPT)))
    let landed: boolean | undefined
    await act(async () => { landed = await result.current.handleAnswerPromptRow({ text: 'x' }) })
    expect(landed).toBe(false)
    expect(answerPrompt.mutateAsync).not.toHaveBeenCalled()
  })

  it('resolves false and keeps the card on a failure, and clears it on a closed reply', async () => {
    const failing = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'prompt_revision_mismatch')) })
    const a = await setup({ answerPrompt: failing })
    await act(() => __wsTest.emit('prompt_event', promptEvent(OTHER_PROMPT)))
    let landed: boolean | undefined
    await act(async () => { landed = await a.result.current.handleAnswerPromptRow({ chatAbout: true }) })
    expect(landed).toBe(false)
    expect(a.result.current.activeQuestion).not.toBeNull()

    const closed = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'already_resolved')) })
    const b = await setup({ answerPrompt: closed })
    await act(() => __wsTest.emit('prompt_event', promptEvent(OTHER_PROMPT)))
    await act(async () => { await b.result.current.handleAnswerPromptRow({ text: 'x' }) })
    expect(b.result.current.activeQuestion).toBeNull()
  })
})

describe('useQuestionAnswer – provider-neutral prompt card', () => {
  it('answers by the option and question ids with the revision and a fresh idempotency key', async () => {
    const { result, answerPrompt } = await setup()
    await act(() => __wsTest.emit('prompt_event', promptEvent({ ...PROMPT, revision: 3 })))
    expect(result.current.activeQuestion?.source).toBe('prompt')

    await act(async () => { await result.current.handleAnswerPrompt(1) })

    expect(answerPrompt.mutateAsync).toHaveBeenCalledTimes(1)
    const sent = answerPrompt.mutateAsync.mock.calls[0][0]
    expect(sent).toMatchObject({ promptId: 'prompt-1', revision: 3, questionId: 'q-1', optionId: 'opt-no' })
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.current.answerPhase).toBe('pending')
  })

  it('mints a new idempotency key per tap', async () => {
    const { result, answerPrompt } = await setup()
    await act(() => __wsTest.emit('prompt_event', promptEvent(PROMPT)))
    await act(async () => { await result.current.handleAnswerPrompt(0) })
    await act(() => __wsTest.emit('prompt_event', promptEvent({ ...PROMPT, promptId: 'prompt-2' })))
    await act(async () => { await result.current.handleAnswerPrompt(0) })
    const keys = answerPrompt.mutateAsync.mock.calls.map((c: [{ idempotencyKey: string }]) => c[0].idempotencyKey)
    expect(new Set(keys).size).toBe(2)
  })

  // Fail closed: an unsupported shape has no optionId to send, so a tap never
  // reaches the network — there is nothing this client may write for it.
  it('sends nothing for an unsupported shape', async () => {
    const { result, answerPrompt } = await setup()
    const multi: Prompt = { ...PROMPT, questions: [{ ...PROMPT.questions[0], inputMode: 'multi' }] }
    await act(() => __wsTest.emit('prompt_event', promptEvent(multi)))
    expect(result.current.activeQuestion?.unsupportedShape).toBe('multi')
    await act(async () => { await result.current.handleAnswerPrompt(0) })
    expect(answerPrompt.mutateAsync).not.toHaveBeenCalled()
    expect(result.current.activeQuestion).not.toBeNull()
  })

  it('clears the card on a closed reply', async () => {
    const closed = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'already_resolved')) })
    const { result } = await setup({ answerPrompt: closed })
    await act(() => __wsTest.emit('prompt_event', promptEvent(PROMPT)))
    await act(async () => { await result.current.handleAnswerPrompt(0) })
    expect(result.current.activeQuestion).toBeNull()
  })

  it('keeps the card on a stale reply', async () => {
    const stale = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'prompt_revision_mismatch')) })
    const { result } = await setup({ answerPrompt: stale })
    await act(() => __wsTest.emit('prompt_event', promptEvent(PROMPT)))
    await act(async () => { await result.current.handleAnswerPrompt(0) })
    expect(result.current.activeQuestion).not.toBeNull()
    expect(result.current.answerPhase).toBe('active')
  })

  it('derives the closed notice, the changed notice, or the error from the settled prompt mutation', async () => {
    const closed = await setup({ answerPrompt: mutation({ isError: true, error: new NetworkError('409', 'prompt_cancelled') }) })
    expect(closed.result.current.answerNoticeMessage).not.toBeNull()
    expect(closed.result.current.answerErrorMessage).toBeNull()

    const stale = await setup({ answerPrompt: mutation({ isError: true, error: new NetworkError('409', 'prompt_revision_mismatch') }) })
    expect(stale.result.current.answerNoticeMessage).not.toBeNull()
    expect(stale.result.current.answerNoticeMessage).not.toBe(closed.result.current.answerNoticeMessage)
    expect(stale.result.current.answerErrorMessage).toBeNull()

    const failed = await setup({ answerPrompt: mutation({ isError: true, error: new NetworkError('Server returned 502', 'provider_error') }) })
    expect(failed.result.current.answerErrorMessage).toBe('Server returned 502')
    expect(failed.result.current.answerNoticeMessage).toBeNull()
  })

  it('reports busy from the prompt mutation it was handed', async () => {
    const { result } = await setup({ answerPrompt: mutation({ isPending: true }) })
    expect(result.current.answerBusy).toBe(true)
  })
})

const trustGate: PermissionWsMessage = {
  type: 'permission',
  sessionId: 's1',
  prompt: 'Do you trust the contents of this directory?',
  options: [
    { index: 1, label: 'Yes, continue' },
    { index: 2, label: 'No, quit' },
  ],
}

describe('useQuestionAnswer – Codex trust quit leaves the session', () => {
  it('calls onSessionQuit after a successful No, quit', async () => {
    const onSessionQuit = jest.fn()
    const { result } = await setup({ onSessionQuit })
    await act(() => __wsTest.emit('permission', trustGate))
    await act(async () => { await result.current.handleAnswerPermission(1) })
    expect(onSessionQuit).toHaveBeenCalledTimes(1)
  })

  it('does not leave after Yes, continue', async () => {
    const onSessionQuit = jest.fn()
    const { result } = await setup({ onSessionQuit })
    await act(() => __wsTest.emit('permission', trustGate))
    await act(async () => { await result.current.handleAnswerPermission(0) })
    expect(onSessionQuit).not.toHaveBeenCalled()
  })

  it('does not leave when the quit answer is refused', async () => {
    const onSessionQuit = jest.fn()
    const closed = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'gate_closed')) })
    const { result } = await setup({ answerPermission: closed, onSessionQuit })
    await act(() => __wsTest.emit('permission', trustGate))
    await act(async () => { await result.current.handleAnswerPermission(1) })
    expect(onSessionQuit).not.toHaveBeenCalled()
  })
})

const FORM: Prompt = {
  ...PROMPT,
  intent: 'question',
  detail: undefined,
  revision: 3,
  questions: [
    { ...PROMPT.questions[0], questionId: 'q-1', options: [{ optionId: 'o-a', label: 'A' }, { optionId: 'o-b', label: 'B' }] },
    { ...PROMPT.questions[0], questionId: 'q-2', inputMode: 'multi', options: [{ optionId: 'o-x', label: 'X' }, { optionId: 'o-y', label: 'Y' }] },
  ],
}
const RESPONSES = [
  { questionId: 'q-1', optionIds: ['o-b'] },
  { questionId: 'q-2', optionIds: ['o-x', 'o-y'] },
]

describe('useQuestionAnswer – multi-question form', () => {
  beforeEach(() => {
    useServersStore.setState({
      servers: { 'srv-1': { serverInfo: { promptContract: { schemaVersion: 1, atomicAnswer: true, multiQuestion: true } } } } as never,
    })
  })
  afterEach(() => useServersStore.setState({ servers: {} }))

  async function openForm(over: Parameters<typeof setup>[0] = {}) {
    const utils = await setup(over)
    await act(() => __wsTest.emit('prompt_event', promptEvent(FORM)))
    return utils
  }

  it('opens the form answerable when the server advertises multiQuestion', async () => {
    const { result } = await openForm()
    expect(result.current.activeQuestion?.form).toBe(true)
  })

  it('opens the same form read-only on a server without the capability', async () => {
    useServersStore.setState({ servers: { 'srv-1': { serverInfo: { promptContract: { schemaVersion: 1, atomicAnswer: true } } } } as never })
    const { result } = await openForm()
    expect(result.current.activeQuestion?.form).toBeUndefined()
    expect(result.current.activeQuestion?.unsupportedShape).toBe('form')
  })

  it('keeps the form read-only when the capability is explicitly false', async () => {
    useServersStore.setState({ servers: { 'srv-1': { serverInfo: { promptContract: { schemaVersion: 1, atomicAnswer: true, multiQuestion: false } } } } as never })
    const { result } = await openForm()
    expect(result.current.activeQuestion?.form).toBeUndefined()
    expect(result.current.activeQuestion?.unsupportedShape).toBe('form')
  })

  it('answers every question in one request, with ids, the current revision and a key per tap', async () => {
    const { result, answerPrompt } = await openForm()
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(answerPrompt.mutateAsync).toHaveBeenCalledTimes(2)
    const [first, second] = answerPrompt.mutateAsync.mock.calls.map((c) => c[0])
    expect(first).toMatchObject({ promptId: 'prompt-1', revision: 3, responses: RESPONSES })
    expect(first.idempotencyKey).toEqual(expect.any(String))
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey)
  })

  it('sends the revision that is current at submit time', async () => {
    const { result, answerPrompt } = await openForm()
    await act(() => __wsTest.emit('prompt_event', promptEvent({ ...FORM, revision: 4, state: 'updated' })))
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(answerPrompt.mutateAsync.mock.calls[0][0].revision).toBe(4)
  })

  it('ghosts the card once the server took the answer', async () => {
    const { result } = await openForm()
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(result.current.answerPhase).toBe('pending')
  })

  it('does nothing on a card that is not an answerable form', async () => {
    const { result, answerPrompt } = await setup()
    await act(() => __wsTest.emit('prompt_event', promptEvent(PROMPT)))
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(answerPrompt.mutateAsync).not.toHaveBeenCalled()
  })

  it('takes the card down on a closed verdict', async () => {
    const closed = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'prompt_expired')) })
    const { result } = await openForm({ answerPrompt: closed })
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(result.current.activeQuestion).toBeNull()
  })

  it('keeps the card on a stale verdict and says the prompt changed', async () => {
    const { result } = await openForm({ answerPrompt: mutation({ isError: true, error: new NetworkError('409', 'incomplete_answer') }) })
    expect(result.current.activeQuestion?.form).toBe(true)
    expect(result.current.answerNoticeMessage).toBe('That prompt changed — check it and answer again.')
    expect(result.current.answerFormVerdict).toBeNull()
  })

  it('form_not_ready: a card-level verdict, not a composer error, and no retry by the hook', async () => {
    const notReady = mutation({ isError: true, error: new NetworkError('409', 'form_not_ready') })
    const { result } = await openForm({ answerPrompt: notReady })
    expect(result.current.answerFormVerdict).toBe('form_not_ready')
    expect(result.current.answerErrorMessage).toBeNull()
    expect(result.current.answerNoticeMessage).toBeNull()
    expect(result.current.answerNeedsTerminal).toBe(false)
    expect(notReady.mutateAsync).not.toHaveBeenCalled()
  })

  it('partly_answered: says to finish in the terminal and why the composer is locked, and asks for the terminal', async () => {
    const partly = mutation({ isError: true, error: new NetworkError('409', 'partly_answered') })
    const { result } = await openForm({ answerPrompt: partly })
    expect(result.current.answerFormVerdict).toBe('partly_answered')
    expect(result.current.answerNeedsTerminal).toBe(true)
    expect(result.current.answerErrorMessage).toBeNull()
    expect(result.current.answerNoticeMessage).toContain('partly answered')
    expect(result.current.answerNoticeMessage).toContain('terminal')
    expect(result.current.answerNoticeMessage).toContain('composer')
  })

  it('partly_answered survives the card going away', async () => {
    const partly = mutation({ isError: true, error: new NetworkError('409', 'partly_answered') })
    const { result } = await openForm({ answerPrompt: partly })
    await act(() => __wsTest.emit('prompt_event', promptEvent({ ...FORM, state: 'unavailable', terminalReason: 'partly_answered' })))
    expect(result.current.activeQuestion).toBeNull()
    expect(result.current.answerNeedsTerminal).toBe(true)
    expect(result.current.answerNoticeMessage).toContain('partly answered')
  })

  it('a form posted by handleAnswerForm is never auto-retried by the hook on a verdict', async () => {
    const partly = mutation({ mutateAsync: jest.fn().mockRejectedValue(new NetworkError('409', 'partly_answered')) })
    const { result } = await openForm({ answerPrompt: partly })
    await act(async () => { await result.current.handleAnswerForm(RESPONSES) })
    expect(partly.mutateAsync).toHaveBeenCalledTimes(1)
    expect(result.current.activeQuestion?.form).toBe(true)
  })
})
