import { renderHook, waitFor, act } from '@testing-library/react-native'
import { AppState } from 'react-native'
import { focusManager, useQueryClient } from '@tanstack/react-query'
import { useEagerSessions } from '@/hooks/useSession'
import {
  _resetExternalEventsForTests,
  applyConversationUpdate,
  applyExternalTurnChange,
} from '@/lib/eagerCacheSync'
import { deriveSessionPresentation } from '@/lib/sessionPresentation'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { createWrapper } from '@/test-utils'
import { generateKeyPairFromSeed } from '@stablelib/x25519'
import { getItemAsync } from '@/services/secure-store'
import {
  openContext,
  type OpenError,
  _openRefusalCount,
  _resetOpenRefusalsForTests,
} from '@/services/e2ee/context'
import type { ExternalTurn, Session, SessionListPage } from '@/types/api'

const mockGet = jest.fn()

// A real X25519 identity for the E2EE recovery test below, so the handshake it
// drives is the real one rather than a stub. `@stablelib` treats a private key
// as a seed, so any 32 bytes is a usable device key; the server key has to be a
// genuine curve point, or `writeMessage1` would throw before the refusal we want.
const DEVICE_STATIC_KEY_B64 = Buffer.alloc(32, 7).toString('base64')
const SERVER_PUBLIC_KEY_B64URL = Buffer.from(
  generateKeyPairFromSeed(new Uint8Array(32).fill(3)).publicKey,
)
  .toString('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')

jest.mock('@/services/api-client', () => ({
  createApiForServer: (serverId: string) => ({
    get: (path: string, options?: unknown) => mockGet(path, options, serverId),
  }),
}))

function makeSession(id: string): Session {
  return {
    id,
    status: 'idle',
    ptyAttached: false,
    subStatus: null,
    projectPath: '/tmp/p',
    projectName: `proj-${id}`,
    branch: 'main',
    lastOutput: '',
    elapsedMs: 0,
    promptCount: 0,
    startedAt: '2026-04-18T10:00:00.000Z',
  }
}

function pageOf(ids: string[], opts: { nextCursor?: string | null; total?: number } = {}): SessionListPage {
  return {
    sessions: ids.map(makeSession),
    nextCursor: opts.nextCursor ?? null,
    total: opts.total ?? ids.length,
  }
}

function setActiveServers(serverDefs: { id: string; label?: string }[]) {
  // Build a minimal servers map; the hook only reads `servers[serverId]?.label`
  // and `activeServerIds`, so we can fill in the rest with stubs.
  const servers: Record<string, any> = {}
  for (const def of serverDefs) {
    servers[def.id] = {
      id: def.id,
      url: 'http://stub',
      apiKey: 'k',
      label: def.label,
      isConnected: true,
      serverInfo: null,
      connectionError: null,
    }
  }
  useServersStore.setState({
    servers,
    activeServerIds: serverDefs.map((s) => s.id),
    displayedServerIds: serverDefs.map((s) => s.id),
  } as any)
}

beforeEach(() => {
  mockGet.mockReset()
  _resetExternalEventsForTests()
  useServersStore.setState({
    servers: {},
    activeServerIds: [],
    displayedServerIds: [],
  } as any)
  useServerFetchStatusStore.getState().reset()
})

// error banners are held back FAILURE_BANNER_DELAY_MS, on top of the retry waits
jest.setTimeout(15_000)

describe('useEagerSessions', () => {
  it('drains a single server across multiple pages', async () => {
    setActiveServers([{ id: 'srv-A', label: 'Server A' }])

    // Three pages of 2 items each, total = 6.
    mockGet
      .mockResolvedValueOnce(pageOf(['a1', 'a2'], { nextCursor: 'c1', total: 6 }))
      .mockResolvedValueOnce(pageOf(['a3', 'a4'], { nextCursor: 'c2', total: 6 }))
      .mockResolvedValueOnce(pageOf(['a5', 'a6'], { nextCursor: null, total: 6 }))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isDone).toBe(true))

    expect(result.current.sessions.map((s) => s.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
    expect(result.current.loaded).toBe(6)
    expect(result.current.total).toBe(6)
    expect(mockGet).toHaveBeenCalledTimes(3)

    // Each page request carries the wire sort key + order.
    const firstCall = mockGet.mock.calls[0][0] as string
    expect(firstCall).toContain('sortBy=lastActivityAt')
    expect(firstCall).toContain('order=desc')
    expect(firstCall).toContain('limit=50')
    expect(firstCall).not.toContain('cursor=')

    const secondCall = mockGet.mock.calls[1][0] as string
    expect(secondCall).toContain('cursor=c1')
  })

  it('fetches servers in parallel and aggregates progress', async () => {
    setActiveServers([
      { id: 'srv-A', label: 'Alpha' },
      { id: 'srv-B', label: 'Beta' },
    ])

    // Server A: 1 page, 2 items. Server B: 1 page, 1 item.
    // Both are kicked off simultaneously; stagger resolution to observe
    // intermediate aggregate state.
    let resolveA: (v: SessionListPage) => void = () => {}
    const aPromise = new Promise<SessionListPage>((res) => { resolveA = res })

    // First call → Server A (in-flight), second call → Server B (resolves fast).
    mockGet
      .mockReturnValueOnce(aPromise)
      .mockResolvedValueOnce(pageOf(['b1'], { nextCursor: null, total: 1 }))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })

    // Before A resolves: both servers in-flight, B may already have landed.
    // inFlightCount starts at 2 and drops as each server finishes.
    await waitFor(() => expect(result.current.inFlightCount).toBeLessThanOrEqual(2))
    expect(result.current.isDone).toBe(false)

    // Resolve A — now both servers are done.
    await act(async () => {
      resolveA(pageOf(['a1', 'a2'], { nextCursor: null, total: 2 }))
    })

    await waitFor(() => expect(result.current.isDone).toBe(true))

    expect(result.current.sessions.map((s) => s.id).sort()).toEqual(['a1', 'a2', 'b1'].sort())
    expect(result.current.loaded).toBe(3)
    // Total = Alpha (2) + Beta (1).
    expect(result.current.total).toBe(3)
    expect(result.current.inFlightCount).toBe(0)
  })

  it('passes status filter on the wire', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet.mockResolvedValueOnce(pageOf([], { nextCursor: null, total: 0 }))

    const { result } = await renderHook(
      () => useEagerSessions({ filter: { status: ['running', 'waiting_input'] } }),
      { wrapper: createWrapper() },
    )

    await waitFor(() => expect(result.current.isDone).toBe(true))
    const url = mockGet.mock.calls[0][0] as string
    expect(url).toContain('status=running%2Cwaiting_input')
  })

  it('isolates per-server fetch errors and returns sessions from healthy servers', async () => {
    setActiveServers([
      { id: 'srv-A', label: 'A' },
      { id: 'srv-B', label: 'B' },
    ])
    // Server A fails; Server B succeeds.
    mockGet
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(pageOf(['b1'], { nextCursor: null, total: 1 }))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isDone).toBe(true), { timeout: 6000 })
    // The query itself succeeds — partial results are not a fatal error.
    expect(result.current.error).toBeNull()
    // Only sessions from the healthy server are present.
    expect(result.current.sessions.map((s) => s.id)).toEqual(['b1'])
  })

  it('keeps previously loaded sessions when a later refetch of that server fails', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet
      .mockResolvedValueOnce(pageOf(['a1'], { nextCursor: null, total: 1 }))
      .mockRejectedValueOnce(new Error('offline'))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isDone).toBe(true))
    expect(result.current.sessions.map((s) => s.id)).toEqual(['a1'])

    await act(async () => {
      await result.current.refetch()
    })
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.isDone).toBe(true), { timeout: 6000 })

    expect(result.current.sessions.map((s) => s.id)).toEqual(['a1'])
    // the banner failure is held back FAILURE_BANNER_DELAY_MS before it lands
    await waitFor(
      () => expect(useServerFetchStatusStore.getState().statuses['srv-A']?.status).toBe('error'),
      { timeout: 6000 },
    )
  })

  it('uses the short initial timeout and retries a failed server silently before reporting it', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet.mockRejectedValue(new Error('offline'))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isDone).toBe(true), { timeout: 6000 })

    // first attempt + QUERY_RETRY_COUNT silent retries (error-policy)
    expect(mockGet).toHaveBeenCalledTimes(3)
    expect(mockGet.mock.calls[0][1]).toEqual(expect.objectContaining({
      timeoutMs: 12_000,
      retry: false,
    }))
    await waitFor(
      () => expect(useServerFetchStatusStore.getState().statuses['srv-A']).toMatchObject({
        status: 'error',
        error: 'offline',
      }),
      { timeout: 6000 },
    )
  })

  // An explicit user retry is one of the few events allowed to forget a
  // permanent E2EE refusal (D2 row 8). A foreground or a reconnect is not, which
  // is why the clear lives here and not in `forceReconnect`.
  //
  // The verdict's whole trade — that a mispinned device stops self-healing —
  // rests on the user having a way out that works. So this asserts the way out,
  // not just the clearing function: with a verdict standing, the next attempt
  // does not reach the server; after the real Retry, it does. If a standing
  // verdict ever left no reachable recovery, "one Retry tap" would quietly
  // become "stuck until reinstall", and nothing else in the suite would notice.
  //
  // Nothing here is mocked: a real device key is seeded, so `createOpenInitiator`
  // succeeds and a real Noise `writeMessage1` runs. The refusal is therefore a
  // genuine `E2EE_HANDSHAKE_FAILED` — the code behind the unprompted field storm
  // (168 × 400 over six minutes), not the revocation we produced in a lab.
  it('after an explicit retry a handshake-refused server is reachable again', async () => {
    _resetOpenRefusalsForTests()
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet.mockRejectedValue(new Error('offline'))
    const secureRead = getItemAsync as jest.MockedFunction<typeof getItemAsync>
    secureRead.mockImplementation(async (key: string) =>
      key === 'threadbase_e2ee_device_key_srv-A' ? DEVICE_STATIC_KEY_B64 : null,
    )

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isDone).toBe(true), { timeout: 6000 })
    await waitFor(
      () => expect(useServerFetchStatusStore.getState().statuses['srv-A']?.status).toBe('error'),
      { timeout: 6000 },
    )
    mockGet.mockResolvedValue(pageOf(['a1']))

    let opens = 0
    const refusing = (async () => {
      opens++
      return { ok: false, status: 400, json: async () => ({ code: 'E2EE_HANDSHAKE_FAILED' }) }
    }) as unknown as typeof fetch
    const open = async (): Promise<OpenError> => {
      try {
        const context = await openContext({
          serverId: 'srv-A',
          baseUrl: 'http://stub',
          serverPublicKey: SERVER_PUBLIC_KEY_B64URL,
          kind: 'rest',
          fetchImpl: refusing,
        })
        context.destroy()
        throw new Error('expected the open to be refused')
      } catch (error) {
        return error as OpenError
      }
    }

    const first = await open()
    expect(first.code).toBe('E2EE_HANDSHAKE_FAILED')
    expect(first.retryable).toBe(false)
    expect(opens).toBe(1)

    // The storm's next attempt never reaches the server.
    await open()
    expect(opens).toBe(1)

    await act(async () => {
      result.current.retryFailed()
    })

    // The user's way out is real: the server is reachable again. Asserted before
    // the bookkeeping, so a broken recovery path reports the fact the user would
    // feel — the server is still unreachable — rather than a map's size.
    await open()
    expect(opens).toBe(2)
    expect(_openRefusalCount()).toBe(1)

    _resetOpenRefusalsForTests()
    secureRead.mockResolvedValue(null)
  })

  it('retries only failed servers and keeps sessions from healthy servers', async () => {
    setActiveServers([
      { id: 'srv-A', label: 'A' },
      { id: 'srv-B', label: 'B' },
    ])
    mockGet
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(pageOf(['b1'], { nextCursor: null, total: 1 }))
      .mockResolvedValueOnce(pageOf(['a1'], { nextCursor: null, total: 1 }))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isDone).toBe(true), { timeout: 6000 })

    await act(async () => {
      result.current.retryFailed()
    })
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(3))
    await waitFor(() => expect(result.current.isDone).toBe(true))

    expect(result.current.sessions.map((session) => session.id).sort()).toEqual(['a1', 'b1'])
  })

  // The streamer ships wire changes without gating on this build (CLAUDE.md →
  // "Server contract — degrade, don't break"), so a status this build has never
  // heard of has to land as a renderable row, not as a crash or a blank screen.
  it('degrades a session carrying an unknown status, missing optionals and no capability fields', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])

    const aheadOfBuild = {
      id: 'a1',
      // Unknown to this build's SessionStatus union.
      status: 'archiving',
      ptyAttached: false,
      projectPath: '/tmp/p',
      projectName: 'proj-a1',
      lastOutput: '',
      elapsedMs: 0,
      promptCount: 0,
      startedAt: '2026-08-14T10:00:00.000Z',
      // No branch/provider (missing optionals) and no lifecycle/ownership/
      // processLiveness (capabilities this server does not report).
    }
    mockGet.mockResolvedValueOnce({ sessions: [aheadOfBuild], nextCursor: null, total: 1 })

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isDone).toBe(true))

    expect(result.current.error).toBeNull()
    const [session] = result.current.sessions
    expect(session?.id).toBe('a1')
    // Narrowed to the safe fallback rather than passed through as-is.
    expect(session?.status).toBe('idle')
    // And the row still derives a renderable presentation.
    expect(() => deriveSessionPresentation(session)).not.toThrow()
  })

  it('changing sort triggers a fresh parallel fetch', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet
      .mockResolvedValueOnce(pageOf(['a1'], { nextCursor: null, total: 1 }))
      .mockResolvedValueOnce(pageOf(['a1'], { nextCursor: null, total: 1 }))

    const { result, rerender } = await renderHook(
      ({ sortBy }: { sortBy: 'lastActivity' | 'projectName' }) =>
        useEagerSessions({ sort: { sortBy, order: 'desc' } }),
      { wrapper: createWrapper(), initialProps: { sortBy: 'lastActivity' } },
    )

    await waitFor(() => expect(result.current.isDone).toBe(true))
    expect(mockGet).toHaveBeenCalledTimes(1)

    await rerender({ sortBy: 'projectName' })

    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    const secondCall = mockGet.mock.calls[1][0] as string
    expect(secondCall).toContain('sortBy=projectName')
  })
})

describe('useEagerSessions with External sessions', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    // A foreground-only timer would stay quiet under jest's default AppState.
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true, writable: true })
  })
  afterEach(() => jest.useRealTimers())

  it('never polls: an exit arrives as a conversation_updated push', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet.mockResolvedValue({
      sessions: [{ ...makeSession('ext1'), ownership: 'external' as const }],
      nextCursor: null,
      total: 1,
    })

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isDone).toBe(true))

    await act(async () => {
      await jest.advanceTimersByTimeAsync(5 * 60_000)
    })
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('reports isDone false while a foreground refetch is in flight', async () => {
    setActiveServers([{ id: 'srv-A', label: 'A' }])
    mockGet
      .mockResolvedValueOnce({ sessions: [makeSession('s1')], nextCursor: null, total: 1 })
      .mockReturnValueOnce(new Promise<SessionListPage>(() => {}))

    const { result } = await renderHook(() => useEagerSessions(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isDone).toBe(true))

    await act(async () => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
      await jest.advanceTimersByTimeAsync(10)
    })
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    expect(result.current.isDone).toBe(false)
  })
})

// A turn or an exit arrives as a push, so a fetch that was already running, or
// the rows kept after a failed fetch, must not bring back what the push replaced.
// The cutoff compares arrival time with the start of the fetch that produced the
// rows, so these tests move the clock by hand.
describe('useEagerSessions with External turn and exit pushes', () => {
  const turn = (state: ExternalTurn['state']): ExternalTurn => ({
    state,
    updatedAt: '2026-12-01T00:00:00Z',
    source: 'claude-registry',
    confidence: 'inferred',
  })
  const external = (id: string, externalTurn: ExternalTurn | null = turn('idle')): Session => ({
    ...makeSession(id),
    ownership: 'external',
    processLiveness: 'alive',
    externalTurn,
  })
  const page = (sessions: Session[]): SessionListPage => ({
    sessions,
    nextCursor: null,
    total: sessions.length,
  })

  type Reply = {
    promise: Promise<SessionListPage>
    resolve: (p: SessionListPage) => void
    reject: (e: Error) => void
  }
  const pending = (): Reply => {
    let resolve: Reply['resolve'] = () => {}
    let reject: Reply['reject'] = () => {}
    const promise = new Promise<SessionListPage>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
  // Each server answers from its own queue, in call order.
  let replies: Record<string, (Promise<SessionListPage> | SessionListPage | Error)[]>
  const answer = (
    serverId: string,
    ...next: (Promise<SessionListPage> | SessionListPage | Error)[]
  ) => {
    replies[serverId] = [...(replies[serverId] ?? []), ...next]
  }

  const later = () => jest.setSystemTime(Date.now() + 1_000)
  const pushTurn = (
    qc: ReturnType<typeof useQueryClient>,
    serverId: string,
    id: string,
    t: ExternalTurn | null,
  ) =>
    act(async () => applyExternalTurnChange(qc, serverId, { conversationId: id, externalTurn: t }))
  const pushLiveness = (
    qc: ReturnType<typeof useQueryClient>,
    serverId: string,
    id: string,
    liveness: 'alive' | 'gone',
  ) =>
    act(async () =>
      applyConversationUpdate(qc, serverId, {
        conversationId: id,
        messageCount: 1,
        lastActivity: '2026-12-01T00:00:00Z',
        processLiveness: liveness,
      }),
    )
  // A failing server is retried silently twice (2 s, then 1 s) before it is reported.
  const drainRetries = () =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(3_000)
    })

  async function mount() {
    const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
    return view.result
  }
  const turnOf = (result: Awaited<ReturnType<typeof mount>>, id: string) =>
    result.current.eager.sessions.find((s) => s.id === id)?.externalTurn
  const idsOf = (result: Awaited<ReturnType<typeof mount>>) =>
    result.current.eager.sessions.map((s) => s.id)

  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(1_000_000)
    replies = {}
    mockGet.mockImplementation((_path: string, _options: object | undefined, serverId: string) => {
      const next = replies[serverId]?.shift()
      if (next === undefined) throw new Error(`no reply queued for ${serverId}`)
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    })
  })
  afterEach(() => jest.useRealTimers())

  describe('list fetch', () => {
    it('keeps a turn that lands while the first load is running', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const first = pending()
      answer('srv-A', first.promise)
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))

      later()
      await pushTurn(view.result.current.qc, 'srv-A', 'ext1', turn('busy'))
      await act(async () => first.resolve(page([external('ext1', turn('idle'))])))

      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      expect(turnOf(view.result, 'ext1')?.state).toBe('busy')
      expect(mockGet).toHaveBeenCalledTimes(1)
    })

    it('keeps a turn that lands while a refetch is running, and does not fetch for it', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1')]), refetch.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))
      await act(async () => refetch.resolve(page([external('ext1', turn('idle'))])))

      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(turnOf(result, 'ext1')?.state).toBe('busy')
      expect(mockGet).toHaveBeenCalledTimes(2)
    })

    it('lets a fetch that started after the turn win over it', async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer('srv-A', page([external('ext1')]), page([external('ext1', turn('waiting'))]))
      const result = await mount()

      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))
      await waitFor(() => expect(turnOf(result, 'ext1')?.state).toBe('busy'))
      later()
      await act(async () => {
        await result.current.eager.refetch()
      })

      await waitFor(() => expect(turnOf(result, 'ext1')?.state).toBe('waiting'))
    })

    it('keeps a turn that arrived between a successful fetch and a failed one', async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer(
        'srv-A',
        page([external('ext1')]),
        new Error('offline'),
        new Error('offline'),
        new Error('offline'),
      )
      const result = await mount()

      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))
      later()
      await act(async () => {
        await result.current.eager.refetch()
      })
      await drainRetries()

      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4))
      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(turnOf(result, 'ext1')?.state).toBe('busy')
    })

    it('does not let a turn that arrived before the silent retry that succeeded overwrite its result', async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer('srv-A', new Error('offline'), page([external('ext1', turn('waiting'))]))
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))

      later()
      await pushTurn(view.result.current.qc, 'srv-A', 'ext1', turn('busy'))
      later()
      await drainRetries()

      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      expect(mockGet).toHaveBeenCalledTimes(2)
      expect(turnOf(view.result, 'ext1')?.state).toBe('waiting')
    })

    it('leaves a row that has become managed alone', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1')]), refetch.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))
      await act(async () =>
        refetch.resolve(page([{ ...makeSession('ext1'), ownership: 'managed' }])),
      )

      await waitFor(() => expect(result.current.eager.sessions[0]?.ownership).toBe('managed'))
      expect(turnOf(result, 'ext1')).toBeUndefined()
    })

    async function mountWithFailedServer() {
      setActiveServers([{ id: 'srv-A' }, { id: 'srv-B' }])
      answer('srv-A', new Error('offline'), new Error('offline'), new Error('offline'))
      answer('srv-B', page([external('extB')]))
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await drainRetries()
      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      // the failure is published FAILURE_BANNER_DELAY_MS later, and only then can it be retried
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3_000)
      })
      expect(useServerFetchStatusStore.getState().statuses['srv-A']?.status).toBe('error')
      return view.result
    }

    it('keeps a turn that arrived for another server while one failed server was retried', async () => {
      const result = await mountWithFailedServer()
      const retry = pending()
      answer('srv-A', retry.promise)

      later()
      await act(async () => result.current.eager.retryFailed())
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(5))
      later()
      await pushTurn(result.current.qc, 'srv-B', 'extB', turn('busy'))
      await act(async () => retry.resolve(page([makeSession('a1')])))

      await waitFor(() => expect(idsOf(result).sort()).toEqual(['a1', 'extB']))
      expect(turnOf(result, 'extB')?.state).toBe('busy')
    })

    it('keeps that turn when the retry is pressed twice before the first one loads', async () => {
      const result = await mountWithFailedServer()
      const firstRetry = pending()
      const secondRetry = pending()
      answer('srv-A', firstRetry.promise, secondRetry.promise)

      later()
      await act(async () => result.current.eager.retryFailed())
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(5))
      later()
      await pushTurn(result.current.qc, 'srv-B', 'extB', turn('busy'))
      later()
      await act(async () => result.current.eager.retryFailed())
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(6))
      await act(async () => {
        firstRetry.resolve(page([makeSession('a1')]))
        secondRetry.resolve(page([makeSession('a1')]))
      })

      await waitFor(() => expect(idsOf(result).sort()).toEqual(['a1', 'extB']))
      expect(turnOf(result, 'extB')?.state).toBe('busy')
    })

    it('does not let a turn older than a kept row overwrite it when another server is retried', async () => {
      const result = await mountWithFailedServer()
      later()
      await pushTurn(result.current.qc, 'srv-B', 'extB', turn('busy'))
      later()
      answer('srv-A', new Error('offline'), new Error('offline'), new Error('offline'))
      answer('srv-B', page([external('extB', turn('waiting'))]))
      await act(async () => {
        await result.current.eager.refetch()
      })
      await drainRetries()
      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(turnOf(result, 'extB')?.state).toBe('waiting')

      later()
      answer('srv-A', page([makeSession('a1')]))
      await act(async () => result.current.eager.retryFailed())

      await waitFor(() => expect(idsOf(result).sort()).toEqual(['a1', 'extB']))
      expect(turnOf(result, 'extB')?.state).toBe('waiting')
    })

    it('shows a turn that lands while a refetch has no data yet on the rows on screen', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1', turn('idle'))]), refetch.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))

      expect(turnOf(result, 'ext1')?.state).toBe('busy')

      await act(async () => refetch.resolve(page([external('ext1', turn('idle'))])))
      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(turnOf(result, 'ext1')?.state).toBe('busy')
      expect(mockGet).toHaveBeenCalledTimes(2)
    })

    it('reapplies a turn that landed after the render the refetch was started from', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1', turn('idle'))]), refetch.promise)
      const result = await mount()
      const startedFromOldRender = result.current.eager.refetch

      later()
      // the cache is patched but this render has not seen it, as when a frame lands mid-gesture
      applyExternalTurnChange(result.current.qc, 'srv-A', {
        conversationId: 'ext1',
        externalTurn: turn('busy'),
      })
      later()
      await act(async () => {
        await startedFromOldRender()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))

      expect(turnOf(result, 'ext1')?.state).toBe('busy')
    })

    it('drops a row whose process exits while a refetch has no data yet', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1'), makeSession('s2')]), refetch.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')

      expect(idsOf(result)).toEqual(['s2'])
    })

    it("shows another server's turn while a retried server has no data yet", async () => {
      const result = await mountWithFailedServer()
      const retry = pending()
      answer('srv-A', retry.promise)

      later()
      await act(async () => result.current.eager.retryFailed())
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(5))
      later()
      await pushTurn(result.current.qc, 'srv-B', 'extB', turn('busy'))

      expect(turnOf(result, 'extB')?.state).toBe('busy')
    })

    it('fetches again when the list is invalidated while the first load is running', async () => {
      setActiveServers([{ id: 'srv-A' }])
      const first = pending()
      answer('srv-A', first.promise, page([external('ext1', turn('busy'))]))
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))

      later()
      await act(async () => {
        void view.result.current.qc.invalidateQueries({ queryKey: ['sessions-eager'] })
      })
      await act(async () => first.resolve(page([external('ext1', turn('idle'))])))

      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(turnOf(view.result, 'ext1')?.state).toBe('busy'))
      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      expect(mockGet).toHaveBeenCalledTimes(2)
    })

    it('does not fetch a second time when nothing invalidated the first load', async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer('srv-A', page([external('ext1')]))
      await mount()
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5_000)
      })
      expect(mockGet).toHaveBeenCalledTimes(1)
    })

    it('keeps a turn for a server whose fetch finished while another server was still loading', async () => {
      setActiveServers([{ id: 'srv-A' }, { id: 'srv-B' }])
      const slow = pending()
      answer('srv-A', page([external('extA', turn('idle'))]))
      answer('srv-B', slow.promise)
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0)
      })

      later()
      await pushTurn(view.result.current.qc, 'srv-A', 'extA', turn('busy'))
      await act(async () => slow.resolve(page([makeSession('b1')])))

      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      expect(turnOf(view.result, 'extA')?.state).toBe('busy')
    })

    it("keeps a turn for a failed server's stored rows while another server was still loading", async () => {
      setActiveServers([{ id: 'srv-A' }, { id: 'srv-B' }])
      const slow = pending()
      answer(
        'srv-A',
        page([external('extA', turn('idle'))]),
        new Error('offline'),
        new Error('offline'),
        new Error('offline'),
      )
      answer('srv-B', page([makeSession('b1')]), slow.promise)
      const result = await mount()

      later()
      await act(async () => {
        await result.current.eager.refetch()
      })
      await drainRetries()
      // srv-A has given up and fallen back to its stored rows; srv-B is still loading
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(6))
      expect(result.current.eager.isDone).toBe(false)

      later()
      await pushTurn(result.current.qc, 'srv-A', 'extA', turn('busy'))
      await act(async () => slow.resolve(page([makeSession('b1')])))

      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(turnOf(result, 'extA')?.state).toBe('busy')
    })
  })

  describe('process exit', () => {
    it("keeps the row away when 'gone' lands during a running fetch", async () => {
      setActiveServers([{ id: 'srv-A' }])
      const refetch = pending()
      answer('srv-A', page([external('ext1'), makeSession('s2')]), refetch.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')
      await act(async () => refetch.resolve(page([external('ext1'), makeSession('s2')])))

      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(idsOf(result)).toEqual(['s2'])
    })

    it("keeps the row away when 'gone' is followed by a failed fetch", async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer(
        'srv-A',
        page([external('ext1'), makeSession('s2')]),
        new Error('offline'),
        new Error('offline'),
        new Error('offline'),
      )
      const result = await mount()

      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')
      await waitFor(() => expect(idsOf(result)).toEqual(['s2']))
      later()
      await act(async () => {
        await result.current.eager.refetch()
      })
      await drainRetries()

      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4))
      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(idsOf(result)).toEqual(['s2'])
    })

    it("brings the row back without the old turn after 'gone' then 'alive'", async () => {
      setActiveServers([{ id: 'srv-A' }])
      // 'alive' for an unlisted row refetches the list; that fetch fails, so the
      // stored rows from before the exit are what comes back.
      answer(
        'srv-A',
        page([external('ext1', turn('idle'))]),
        new Error('offline'),
        new Error('offline'),
        new Error('offline'),
      )
      const result = await mount()

      later()
      await pushTurn(result.current.qc, 'srv-A', 'ext1', turn('busy'))
      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')
      await waitFor(() => expect(idsOf(result)).toEqual([]))
      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'alive')
      await drainRetries()

      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4))
      await waitFor(() => expect(idsOf(result)).toEqual(['ext1']))
      expect(turnOf(result, 'ext1')?.state).toBe('idle')
    })

    it("reads the new process after 'gone' then 'alive' land during the first load", async () => {
      setActiveServers([{ id: 'srv-A' }])
      const first = pending()
      const second = pending()
      answer('srv-A', first.promise, second.promise)
      const view = await renderHook(() => ({ eager: useEagerSessions(), qc: useQueryClient() }), {
        wrapper: createWrapper(),
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1))

      later()
      await pushLiveness(view.result.current.qc, 'srv-A', 'ext1', 'gone')
      later()
      await pushLiveness(view.result.current.qc, 'srv-A', 'ext1', 'alive')
      // the first request may have been answered by the process that exited
      await act(async () => first.resolve(page([external('ext1', turn('busy'))])))

      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
      await act(async () => second.resolve(page([external('ext1', turn('waiting'))])))

      await waitFor(() => expect(turnOf(view.result, 'ext1')?.state).toBe('waiting'))
      await waitFor(() => expect(view.result.current.eager.isDone).toBe(true))
      expect(mockGet).toHaveBeenCalledTimes(2)
    })

    it("shows the new process's turn when a refetch starts in the same millisecond as 'alive'", async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer('srv-A', page([external('ext1', turn('idle'))]), page([external('ext1', turn('busy'))]))
      const result = await mount()

      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')
      await waitFor(() => expect(idsOf(result)).toEqual([]))
      // no clock move: the refetch that 'alive' starts is stamped with the same time
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'alive')

      await waitFor(() => expect(idsOf(result)).toEqual(['ext1']))
      expect(turnOf(result, 'ext1')?.state).toBe('busy')
    })

    it("keeps the row away when 'gone' lands after its server's refetch finished but another's had not", async () => {
      setActiveServers([{ id: 'srv-A' }, { id: 'srv-B' }])
      const slow = pending()
      answer('srv-A', page([external('extA'), makeSession('a2')]), page([external('extA'), makeSession('a2')]))
      answer('srv-B', page([makeSession('b1')]), slow.promise)
      const result = await mount()

      await act(async () => {
        await result.current.eager.refetch()
      })
      await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4))
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0)
      })
      later()
      await pushLiveness(result.current.qc, 'srv-A', 'extA', 'gone')
      await act(async () => slow.resolve(page([makeSession('b1')])))

      await waitFor(() => expect(result.current.eager.isDone).toBe(true))
      expect(idsOf(result).sort()).toEqual(['a2', 'b1'])
    })

    it("keeps the row when a fetch that started after 'gone' lists it", async () => {
      setActiveServers([{ id: 'srv-A' }])
      answer('srv-A', page([external('ext1')]), page([external('ext1')]))
      const result = await mount()

      later()
      await pushLiveness(result.current.qc, 'srv-A', 'ext1', 'gone')
      await waitFor(() => expect(idsOf(result)).toEqual([]))
      later()
      await act(async () => {
        await result.current.eager.refetch()
      })

      await waitFor(() => expect(idsOf(result)).toEqual(['ext1']))
    })
  })
})
