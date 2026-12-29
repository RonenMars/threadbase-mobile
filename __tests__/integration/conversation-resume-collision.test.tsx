/**
 * Resume-collision confirmation on the conversation detail screen (M/P0.1).
 *
 * The Resume button POSTs /api/sessions/resume. When the server soft-blocks
 * with a 409 CONVERSATION_BUSY (the conversation may still be open in a terminal
 * elsewhere), the screen must:
 *   - surface a confirm dialog naming what was detected, and NOT resume;
 *   - retry with { force: true } only if the user proceeds.
 * A clean 200 resume proceeds straight to the live session, no dialog.
 *
 * Resume bodies here use the server's real shape (`id` + `conversationId`, no
 * `sessionId`). Mocking the shape mobile *declared* instead is what hid the
 * defect in #511: the suite drove a branch no real response ever took.
 */
import React from 'react'
import { Alert, type AlertButton } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import ConversationDetailScreen from '@/app/conversation/[id]'
import { useServersStore } from '@/stores/servers'
import { ConversationBusyError } from '@/services/api-client'

const CONV_ID = 'conv-resume'

function mockMakeDetail(extra: Record<string, unknown> = {}) {
  const messages = Array.from({ length: 4 }, (_, i) => ({
    message_index: i,
    uuid: `uuid-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    timestamp: `2026-06-10T10:00:0${i}Z`,
    text: `message ${i}`,
  }))
  return {
    meta: {
      id: CONV_ID,
      project_name: 'Resume Test',
      project_path: '/tmp/p',
      last_updated_at: '2026-06-10T11:00:00Z',
      message_count: 4,
      resumable: true,
      ...extra,
    },
    messages,
    message_pagination: {
      total: 4,
      before_index: -1,
      from_index: 0,
      has_more_older: false,
      next_before_index: null,
    },
  }
}

// The 201/200 body POST /api/sessions/resume actually returns: the streamer's
// SessionResponse. `id` is the live session, `conversationId` the transcript it
// was resumed from — kept distinct here because a codex-cli rollout id differs
// from the requested id.
function mockResumeResponse(sessionId: string) {
  return {
    id: sessionId,
    conversationId: CONV_ID,
    projectId: 'proj-1',
    projectPath: '/tmp/p',
    projectName: 'Resume Test',
    startedAt: '2026-06-10T11:00:00Z',
    status: 'running',
    ptyAttached: true,
  }
}

const mockPost = jest.fn()

jest.mock('@/services/api-client', () => {
  const actual = jest.requireActual('@/services/api-client')
  return {
    ...actual,
    createApiForServer: () => ({
      get: (path: string) => {
        if (path.includes('/api/sessions/')) return Promise.reject(new Error('no session'))
        return Promise.resolve(mockMakeDetail())
      },
      getWithMeta: () => Promise.resolve({ status: 200, etag: null, body: mockMakeDetail() }),
      post: mockPost,
    }),
  }
})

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

// Held at module scope so a test can assert what the resume seeded into it.
let testQc: QueryClient

function wrapper() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  testQc = qc
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
}

let mockReplace: jest.Mock

describe('conversation detail — resume collision', () => {
  beforeEach(() => {
    seedServer()
    mockPost.mockReset()
    mockReplace = jest.fn()
    ;(useRouter as jest.Mock).mockReturnValue({
      push: jest.fn(),
      replace: mockReplace,
      back: jest.fn(),
      navigate: jest.fn(),
      canGoBack: jest.fn(() => true),
    })
    ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: CONV_ID, server: 'srv1' })
  })

  afterEach(() => {
    testQc?.clear()
  })

  async function renderAndFindResume() {
    const root = await render(<ConversationDetailScreen />, { wrapper: wrapper() })
    const btn = await waitFor(() => root.getByTestId('resume-button'))
    return { root, btn }
  }

  it('a 409 shows the confirm dialog and does NOT resume', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: ['jsonl_mtime'], likelyOwner: 'external' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    // One preflight POST, no force on it.
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost.mock.calls[0][1]).toEqual({ sessionId: CONV_ID })
    // Did NOT proceed to the live session.
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('confirming the dialog retries with force: true and proceeds', async () => {
    mockPost
      .mockRejectedValueOnce(
        new ConversationBusyError('busy', { detectedBy: ['process_argv'], likelyOwner: 'external' }),
      )
      .mockResolvedValueOnce(mockResumeResponse('sess-forced'))

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => root.getByTestId('resume-collision-confirm'))
    await act(async () => {
      fireEvent.press(root.getByTestId('resume-collision-confirm'))
    })

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2))
    expect(mockPost.mock.calls[1][1]).toEqual({ sessionId: CONV_ID, force: true })
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess-forced')
    expect(target).toContain('resumedFromConversationId=' + CONV_ID)
  })

  it('a normal 200 resume proceeds with no dialog', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost.mockResolvedValue(mockResumeResponse('sess-clean'))

    const { btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost.mock.calls[0][1]).toEqual({ sessionId: CONV_ID })
    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess-clean')
    // The PTY is not attached yet: hand off to the starting screen.
    expect(target).toContain('starting=1')
    expect(alertSpy).not.toHaveBeenCalled()

    alertSpy.mockRestore()
  })

  // #511: the session id lives on `id`, and the seed is what lets /session/:id
  // render without a GET. Both were dead before — the read keyed on a
  // `sessionId` the server never sends, so the snapshot was always null and
  // projectId never reached the route.
  it('reads the session id from `id` and seeds the session cache', async () => {
    mockPost.mockResolvedValue(mockResumeResponse('sess-real'))

    const { btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(testQc.getQueryData(['session', 'srv1', 'sess-real'])).toMatchObject({
      id: 'sess-real',
      projectName: 'Resume Test',
      startedAt: '2026-06-10T11:00:00Z',
    })

    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess-real')
    expect(target).toContain('projectId=proj-1')
    expect(target).toContain('resumedFromConversationId=' + CONV_ID)
  })

  // A server old enough to answer with a bare { id } still navigates; it just
  // pays the round-trip because there is no snapshot to seed.
  it('still navigates on the legacy { id } body, with no seed', async () => {
    mockPost.mockResolvedValue({ id: 'sess-legacy' })

    const { btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(testQc.getQueryData(['session', 'srv1', 'sess-legacy'])).toBeUndefined()
    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess-legacy')
    // Falls back to the requested conversation id when the body omits one.
    expect(target).toContain('resumedFromConversationId=' + CONV_ID)
  })

  // Take-over is the SAFE destructive path (server stops the old process and
  // waits before spawning), offered at the moment of conflict instead of being
  // the primary button on a screen the user lands on by tapping a session.
  it('offers "Take over" only when a real process was matched (likelyOwner external)', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: ['process_argv'], likelyOwner: 'external' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-take-over'))
  })

  it('omits "Take over" when only an mtime hit was seen (nothing to adopt)', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: ['jsonl_mtime'], likelyOwner: 'unknown' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    expect(root.queryByTestId('resume-collision-take-over')).toBeNull()
    root.getByTestId('resume-collision-cancel')
    root.getByTestId('resume-collision-confirm')
  })

  it('pressing "Take over" adopts the session instead of force-resuming', async () => {
    mockPost
      .mockRejectedValueOnce(
        new ConversationBusyError('busy', { detectedBy: ['process_argv'], likelyOwner: 'external' }),
      )
      .mockResolvedValueOnce({ sessionId: 'sess-adopted' })

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => root.getByTestId('resume-collision-take-over'))
    await act(async () => {
      fireEvent.press(root.getByTestId('resume-collision-take-over'))
    })

    // Hits the adopt endpoint — never a forced resume (which would leave two
    // agents writing one transcript).
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2))
    expect(mockPost.mock.calls[1][0]).toBe(`/api/sessions/${CONV_ID}/adopt`)
    expect(mockPost.mock.calls.some(([, body]) => (body as { force?: boolean })?.force)).toBe(false)

    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(mockReplace.mock.calls[0][0] as string).toContain('/session/sess-adopted')
  })

  // The recovery affordance ported from the now-deleted /session/new resume
  // branch (issue #507): a plain (non-409) failure offers Retry, which
  // re-issues the same mutation rather than leaving the user stuck.
  it('a generic resume failure offers Retry, which re-issues the same mutation', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce(mockResumeResponse('sess-retried'))

    const { btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1))

    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    const retry = buttons.find((b) => b.text === 'Retry')
    await act(async () => {
      retry?.onPress?.()
    })

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2))
    expect(mockPost.mock.calls[1][1]).toEqual({ sessionId: CONV_ID })
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(mockReplace.mock.calls[0][0] as string).toContain('/session/sess-retried')

    alertSpy.mockRestore()
  })

  // Retry must preserve force:true — a retry of a forced resume is still a
  // forced resume, not a fresh preflight that could re-open the same 409.
  it('retrying a failed forced resume re-sends force: true', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost
      .mockRejectedValueOnce(
        new ConversationBusyError('busy', { detectedBy: ['process_argv'], likelyOwner: 'external' }),
      )
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(mockResumeResponse('sess-force-retried'))

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => root.getByTestId('resume-collision-confirm'))
    await act(async () => {
      fireEvent.press(root.getByTestId('resume-collision-confirm'))
    })

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1))
    const failureButtons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    const retry = failureButtons.find((b) => b.text === 'Retry')
    await act(async () => {
      retry?.onPress?.()
    })

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(3))
    expect(mockPost.mock.calls[2][1]).toEqual({ sessionId: CONV_ID, force: true })
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    expect(mockReplace.mock.calls[0][0] as string).toContain('/session/sess-force-retried')

    alertSpy.mockRestore()
  })

  // --- Codex active-writer collision -------------------------------------
  //
  // Codex enforces its own single-writer lock, so `force: true` cannot bypass
  // it and killing the owner's PID may be a shared VS Code / desktop
  // app-server. The server therefore sends explicit capabilities and the screen
  // must honour them literally rather than inferring from likelyOwner.
  function codexBusy(overrides: Record<string, unknown> = {}) {
    return new ConversationBusyError('This Codex session is already open in another client', {
      detectedBy: ['file_handle'],
      likelyOwner: 'external',
      reasonCode: 'CODEX_SESSION_ACTIVE',
      provider: 'codex-cli',
      canForce: false,
      canTakeOver: false,
      canFork: true,
      ...overrides,
    })
  }

  it('a Codex active-writer 409 stays put and offers only Cancel + Fork', async () => {
    mockPost.mockRejectedValue(codexBusy())

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    // Never lands on /session/:id?starting=1 for a session that cannot start.
    expect(mockReplace).not.toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledTimes(1)

    root.getByTestId('resume-collision-cancel')
    root.getByTestId('resume-collision-fork')
    root.getByText('Fork into Threadbase')
    // canForce:false and canTakeOver:false win over likelyOwner 'external'.
    expect(root.queryByTestId('resume-collision-confirm')).toBeNull()
    expect(root.queryByTestId('resume-collision-take-over')).toBeNull()
  })

  // The Codex copy states the lock rather than the detection signal. Folding a
  // `reason.*` label into it restated the stem ("has this session open — another
  // Codex client currently has it open") and, on an empty `detectedBy`,
  // contradicted it ("has" vs "may still be using").
  it('states the Codex lock without restating it as a detection reason', async () => {
    mockPost.mockRejectedValue(codexBusy())

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByText('This Codex session is open elsewhere'))
    const message = root.getByText(/Codex lets only one app write to a conversation at a time/)
    expect(message.props.children).not.toContain('currently has it open')
    expect(root.queryByText(/may still be using it/)).toBeNull()
    // Fork is confirmed here, so the paragraph names that button and its cost.
    root.getByText(/Fork into Threadbase leaves the other session running/)
    // No take-over button on offer, so no take-over paragraph.
    expect(root.queryByText(/Take over closes that session/)).toBeNull()
  })

  it('names the owner and explains take-over when the server allows it', async () => {
    mockPost.mockRejectedValue(codexBusy({ canTakeOver: true }))

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    const message = String(root.getByText(/a Codex session on your computer is holding this one/).props.children)
    root.getByTestId('resume-collision-cancel')
    root.getByTestId('resume-collision-take-over')
    root.getByTestId('resume-collision-fork')
    expect(root.queryByTestId('resume-collision-confirm')).toBeNull()
    expect(message.indexOf('Take over closes that session')).toBeGreaterThan(
      message.indexOf('a Codex session on your computer'),
    )
    expect(message.indexOf('Fork into Threadbase leaves')).toBeGreaterThan(
      message.indexOf('Take over closes that session'),
    )
  })

  // The `reason.*` labels still carry the non-Codex path, where the collision is
  // a guess rather than a lock.
  // Muse refuses every override (its lock is its own), so the dialog has Cancel
  // alone. The generic "Resume this conversation?" title would offer a choice
  // that is not there.
  it('a Muse active-writer 409 offers only Cancel and says so', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('This Muse session is open elsewhere', {
        detectedBy: [],
        likelyOwner: 'unknown',
        reasonCode: 'MUSE_SESSION_ACTIVE',
        provider: 'muse',
        canForce: false,
        canTakeOver: false,
        canFork: false,
      }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    root.getByText('This Muse Code session is open elsewhere')
    root.getByText(/Muse Code lets only one app write to a conversation at a time/)
    root.getByTestId('resume-collision-cancel')
    expect(root.queryByTestId('resume-collision-confirm')).toBeNull()
    expect(root.queryByTestId('resume-collision-take-over')).toBeNull()
    expect(root.queryByTestId('resume-collision-fork')).toBeNull()
    expect(root.queryByText('Resume this conversation?')).toBeNull()
    expect(root.queryByText(/terminal on your computer/)).toBeNull()
    expect(mockReplace).not.toHaveBeenCalled()
  })

  it('an unknown future signal still renders readable fallback copy', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: ['lock_file_v2'], likelyOwner: 'unknown' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByText(/another program may still be using it/))
  })

  it('Fork forks and navigates from the collision dialog alone', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost.mockRejectedValueOnce(codexBusy()).mockResolvedValueOnce({
      id: 'sess-fork',
      conversationId: 'conv-forked-rollout',
      projectId: 'proj-1',
      projectPath: '/tmp/p',
      projectName: 'Resume Test',
      startedAt: '2026-06-10T11:00:00Z',
      status: 'running',
      ptyAttached: true,
    })

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => root.getByTestId('resume-collision-fork'))
    await act(async () => {
      fireEvent.press(root.getByTestId('resume-collision-fork'))
    })

    // One press, one fork: no second confirmation dialog to press through.
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2))
    expect(alertSpy).not.toHaveBeenCalled()
    expect(mockPost.mock.calls[1][0]).toBe(`/api/sessions/${CONV_ID}/fork`)
    // Non-idempotent without a key: the transport never retries on its own;
    // only the user-pressed Retry does, and it carries the same key.
    expect(mockPost.mock.calls[1][1]).toEqual({ idempotencyKey: expect.any(String) })
    expect(mockPost.mock.calls[1][2]).toMatchObject({ retry: false })
    // Never silently degrades to resume/adopt.
    expect(mockPost.mock.calls.some(([, body]) => (body as { force?: boolean })?.force)).toBe(false)

    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess-fork')
    expect(target).toContain('starting=1')
    // Both identities survive: what we forked from, and the rollout we got.
    expect(target).toContain('forkedFromConversationId=' + CONV_ID)
    expect(target).toContain('conversationId=conv-forked-rollout')
    expect(testQc.getQueryData(['session', 'srv1', 'sess-fork'])).toMatchObject({ id: 'sess-fork' })

    alertSpy.mockRestore()
  })

  it('a failed fork offers Retry, and Retry replays the same idempotencyKey', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost
      .mockRejectedValueOnce(codexBusy())
      .mockRejectedValueOnce(new Error('timed out'))
      .mockResolvedValueOnce({
        id: 'sess-fork',
        conversationId: 'conv-forked-rollout',
        projectId: 'proj-1',
        projectPath: '/tmp/p',
        projectName: 'Resume Test',
        startedAt: '2026-06-10T11:00:00Z',
        status: 'running',
        ptyAttached: true,
      })

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })
    await waitFor(() => root.getByTestId('resume-collision-fork'))
    await act(async () => {
      fireEvent.press(root.getByTestId('resume-collision-fork'))
    })
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1))
    const forkCalls = () => mockPost.mock.calls.filter(([path]) => String(path).endsWith('/fork'))
    expect(forkCalls()).toHaveLength(1)
    expect(mockReplace).not.toHaveBeenCalled()

    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    const retry = buttons.find((b) => b.text === 'Retry')
    expect(retry).toBeDefined()
    await act(async () => {
      retry?.onPress?.()
    })

    // The server dedupes on this key (10 min, per source session), so a fork
    // that succeeded behind a timed-out response is replayed, not repeated.
    await waitFor(() => expect(forkCalls()).toHaveLength(2))
    const [first, second] = forkCalls().map(([, body]) => (body as { idempotencyKey?: string }).idempotencyKey)
    expect(first).toEqual(expect.any(String))
    expect(second).toBe(first)
    await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))

    alertSpy.mockRestore()
  })

  it('a fresh Fork press mints a new idempotencyKey', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockPost
      .mockRejectedValueOnce(codexBusy())
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(codexBusy())
      .mockRejectedValueOnce(new Error('boom'))

    const { root, btn } = await renderAndFindResume()
    for (const attempt of [1, 2]) {
      await act(async () => {
        fireEvent.press(btn)
      })
      await waitFor(() => root.getByTestId('resume-collision-fork'))
      await act(async () => {
        fireEvent.press(root.getByTestId('resume-collision-fork'))
      })
      await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(attempt))
    }

    const keys = mockPost.mock.calls
      .filter(([path]) => String(path).endsWith('/fork'))
      .map(([, body]) => (body as { idempotencyKey: string }).idempotencyKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).not.toBe(keys[1])

    alertSpy.mockRestore()
  })

  it('a legacy CONVERSATION_BUSY body keeps the Claude flow and offers no Fork', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: ['process_argv'], likelyOwner: 'external' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByText('Resume this conversation?'))
    root.getByTestId('resume-collision-cancel')
    root.getByTestId('resume-collision-take-over')
    root.getByTestId('resume-collision-confirm')
    expect(root.queryByTestId('resume-collision-fork')).toBeNull()
    // Every action but Cancel explains itself, in button order.
    const message = String(root.getByText(/Take over closes that session/).props.children)
    expect(message.indexOf('Resume anyway continues the conversation here')).toBeGreaterThan(
      message.indexOf('Take over closes that session'),
    )
  })

  it('explains "Resume anyway" when it is the only action offered', async () => {
    mockPost.mockRejectedValue(
      new ConversationBusyError('busy', { detectedBy: [], likelyOwner: 'unknown' }),
    )

    const { root, btn } = await renderAndFindResume()
    await act(async () => {
      fireEvent.press(btn)
    })

    await waitFor(() => root.getByTestId('resume-collision-dialog'))
    root.getByTestId('resume-collision-cancel')
    root.getByTestId('resume-collision-confirm')
    expect(root.queryByTestId('resume-collision-take-over')).toBeNull()
    expect(root.queryByTestId('resume-collision-fork')).toBeNull()
    root.getByText(/both will be writing to the same history/)
    expect(root.queryByText(/Take over closes that session/)).toBeNull()
    expect(root.queryByText(/Fork into Threadbase leaves/)).toBeNull()
  })
})
