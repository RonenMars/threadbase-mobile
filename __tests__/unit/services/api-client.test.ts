import {
  createApiForServer,
  answerRunRequest,
  listRunRequests,
  handoffSession,
  resolveCacheAlert,
  stopSession,
  NetworkError,
  ConversationBusyError,
  AuthError,
  NotFoundError,
  QUESTION_GONE_CODE,
  PROMPT_PENDING_CODE,
  isAnswerRefusedError,
  isQuestionClosedError,
  isPromptPendingError,
  isPermissionAnswerRejectedError,
  isPermissionGateClosedError,
} from '@/services/api-client'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'

jest.mock('@/stores/servers', () => ({
  useServersStore: {
    getState: jest.fn(() => ({
      getServer: (id: string) => id === 'paired' ? {
        id, url: 'http://test.local', apiKey: 'shared', deviceToken: 'test-device',
        isConnected: true, serverInfo: { devicesDurable: true },
      } : id === 'srv_test' ? {
        id: 'srv_test',
        url: 'http://test.local',
        apiKey: 'test-api-key',
        isConnected: true,
        serverInfo: null,
      } : undefined,
      servers: {
        srv_test: {
          id: 'srv_test',
          url: 'http://test.local',
          apiKey: 'test-api-key',
          isConnected: true,
          serverInfo: null,
        },
      },
      activeServerIds: ['srv_test'],
    })),
  },
}))

const mockFetch = jest.fn()
global.fetch = mockFetch

const api = createApiForServer('srv_test')

function mockOkResponse(body: unknown) {
  return { ok: true, status: 200, headers: new Headers(), json: jest.fn().mockResolvedValue(body) }
}

function mockErrorResponse(status: number) {
  return { ok: false, status, json: jest.fn().mockResolvedValue({}) }
}

beforeEach(() => {
  mockFetch.mockReset()
  useServerFetchStatusStore.getState().reset()
})

it('keeps valid requests and rejects a definition with an unreadable role', async () => {
  const request = {
    requestId: 'demo', status: 'awaiting_approval', projectPath: '/project',
    message: 'Review', expiresAt: Date.now() + 10000, flow: { name: 'review' },
    definition: { steps: [{ id: 'choice', kind: 'decision' }] },
  }
  mockFetch.mockResolvedValueOnce(mockOkResponse({ requests: [
    request,
    { ...request, requestId: 'bad', definition: { steps: [{ id: 'choice', kind: 'decision', role: {} }] } },
  ] }))
  await expect(listRunRequests('paired')).resolves.toEqual([request])
})

it('sends the device credential when answering a request', async () => {
  mockFetch.mockResolvedValueOnce(mockOkResponse({ status: 'refused' }))
  await answerRunRequest('paired', 'request', 'refuse')
  expect(mockFetch).toHaveBeenCalledWith('http://test.local/api/run-requests/request/answer', expect.objectContaining({
    method: 'POST',
    headers: expect.objectContaining({ Authorization: 'Bearer test-device' }),
    body: JSON.stringify({ answer: 'refuse' }),
  }))
})

it('does not send a run answer with a shared key', async () => {
  await expect(answerRunRequest('srv_test', 'request', 'approve')).rejects.toThrow('paired device')
  expect(mockFetch).not.toHaveBeenCalled()
})

describe('Error classes', () => {
  it('NetworkError has correct name and message', () => {
    const err = new NetworkError('connection refused')
    expect(err.name).toBe('NetworkError')
    expect(err.message).toBe('connection refused')
    expect(err instanceof Error).toBe(true)
  })

  it('AuthError has correct name and message', () => {
    const err = new AuthError('shared', '/api/profiles')
    expect(err.name).toBe('AuthError')
    expect(err.message).toMatch(/Unauthorized/i)
    expect(err.status).toBe(401)
  })

  it('NotFoundError includes path in message', () => {
    const err = new NotFoundError('/api/missing')
    expect(err.name).toBe('NotFoundError')
    expect(err.message).toContain('/api/missing')
  })
})

describe('api.get', () => {
  it('makes a GET request with auth header', async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ ok: true }))
    await api.get('/api/test')
    expect(mockFetch).toHaveBeenCalledWith(
      'http://test.local/api/test',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer test-api-key' }),
      })
    )
  })

  it('returns parsed JSON', async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ sessions: [] }))
    const result = await api.get('/api/sessions')
    expect(result).toEqual({ sessions: [] })
  })

  it('throws AuthError on 401', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(401))
    await expect(api.get('/api/protected')).rejects.toThrow(AuthError)
  })

  // authedFetch rejects on 401, which puts the rejection inside the same
  // try/catch that retries network failures. Without the rethrow guard the
  // request is sent twice with the same refused credential and the caller sees
  // a NetworkError instead of an AuthError.
  //
  // Asserted as `toBeInstanceOf(AuthError)` rather than `not.toBeInstanceOf(
  // NetworkError)`: the negative form also passes when the call rejects with
  // something else entirely, so it cannot tell "threw the right error" from
  // "broke in a new way".
  it('does not retry a 401, and does not report it as a network failure', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(401))
    await expect(api.get('/api/protected')).rejects.toBeInstanceOf(AuthError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('throws NotFoundError on 404', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(404))
    await expect(api.get('/api/missing')).rejects.toThrow(NotFoundError)
  })

  it('throws NetworkError on non-ok response', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(500))
    await expect(api.get('/api/broken')).rejects.toThrow(NetworkError)
  })

  it('carries retryAfterMs from a 429 SESSION_BUSY body', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: jest.fn().mockResolvedValue({ error: 'busy', code: 'SESSION_BUSY', retryAfterMs: 1500 }),
    })
    await expect(api.post('/api/sessions/s1/input', { text: 'hi' })).rejects.toMatchObject({
      status: 429,
      code: 'SESSION_BUSY',
      retryAfterMs: 1500,
    })
  })

  it('records the explicit server warm-up response for fetch endpoints', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: jest.fn().mockResolvedValue({
        error: 'Server is warming up',
        code: 'SERVER_WARMING_UP',
        warmupState: 'cache_reset',
      }),
    })

    await expect(api.get('/api/conversations/count')).rejects.toMatchObject({
      code: 'SERVER_WARMING_UP',
      warmupState: 'cache_reset',
    })
    expect(useServerFetchStatusStore.getState().statuses.srv_test).toMatchObject({
      status: 'warming_up',
      warmupState: 'cache_reset',
    })
  })

  it('does not classify a generic 503 as warm-up', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: jest.fn().mockResolvedValue({ error: 'Temporarily unavailable' }),
    })

    await expect(api.get('/api/conversations/count')).rejects.toMatchObject({
      code: undefined,
    })
    expect(useServerFetchStatusStore.getState().statuses.srv_test).toBeUndefined()
  })

  it('clears warm-up only after a successful fetch endpoint response', async () => {
    useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
    useServerFetchStatusStore.getState().recordSuccess('srv_test')
    expect(useServerFetchStatusStore.getState().statuses.srv_test.status).toBe('warming_up')

    mockFetch.mockResolvedValueOnce(mockOkResponse({ total: 0 }))
    await api.get('/api/conversations/count')

    expect(useServerFetchStatusStore.getState().statuses.srv_test.status).toBe('ok')
  })

  describe('200 served from cached rows while the startup scan runs', () => {
    const WARMING_HEADER = 'X-Threadbase-Warming'

    function mockWarmingResponse(body: unknown, headers: Record<string, string>) {
      return { ...mockOkResponse(body), headers: new Headers(headers) }
    }

    const status = () => useServerFetchStatusStore.getState().statuses.srv_test

    it('keeps the banner up and returns the rows when the header carries the marker', async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ total: 3 }, { [WARMING_HEADER]: 'startup' }),
      )

      await expect(api.get('/api/conversations/count')).resolves.toEqual({ total: 3 })

      expect(status()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('enters the warming state on a first labelled 200, with no 503 before it', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ total: 3 }, { [WARMING_HEADER]: 'startup' }),
      )
      await api.get('/api/conversations/count')
      expect(status()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('reads the body field when an e2ee relay dropped the header', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ total: 3, warming: 'startup' }, {}),
      )
      await api.get('/api/conversations/count')
      expect(status()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('reads the header alone for the bare /api/sessions array', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse([{ id: 's1' }], { [WARMING_HEADER]: 'startup' }),
      )
      await expect(api.get('/api/sessions')).resolves.toEqual([{ id: 's1' }])
      expect(status()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('treats an unrecognised marker value as no marker', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ total: 3, warming: 'sideways' }, { [WARMING_HEADER]: 'sideways' }),
      )
      await api.get('/api/conversations/count')
      expect(status().status).toBe('ok')
    })

    it('clears the banner on the next 200 without the marker (a missed cache_ready)', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ total: 3 }, { [WARMING_HEADER]: 'startup' }),
      )
      await api.get('/api/conversations/count')
      expect(status().status).toBe('warming_up')

      mockFetch.mockResolvedValueOnce(mockWarmingResponse({ total: 40 }, {}))
      await api.get('/api/conversations/count')

      expect(status().status).toBe('ok')
    })

    it('ignores a marker on an endpoint the banner does not track', async () => {
      mockFetch.mockResolvedValueOnce(
        mockWarmingResponse({ ok: true }, { [WARMING_HEADER]: 'startup' }),
      )
      await api.get('/api/info')
      expect(status()).toBeUndefined()
    })
  })

  it('retries once on network failure then throws NetworkError', async () => {
    mockFetch
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(api.get('/api/flaky')).rejects.toThrow(NetworkError)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('succeeds on retry if second attempt works', async () => {
    mockFetch
      .mockRejectedValueOnce(new TypeError('transient'))
      .mockResolvedValueOnce(mockOkResponse({ retried: true }))
    const result = await api.get<{ retried: boolean }>('/api/flaky')
    expect(result.retried).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('aborts a stalled first attempt at 8 s and fails over to the retry', async () => {
    jest.useFakeTimers()
    try {
      const abortReasons: string[] = []
      mockFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            abortReasons.push('aborted')
            reject(new DOMException('Aborted', 'AbortError'))
          })
          // First attempt stalls forever; the retry responds.
          if (abortReasons.length > 0) resolve(mockOkResponse({ recovered: true }))
        })
      })

      const pending = api.get<{ recovered: boolean }>('/api/stalled')
      // Just before the 8 s first-attempt timeout — still stalled.
      await jest.advanceTimersByTimeAsync(7999)
      expect(abortReasons).toHaveLength(0)
      // Crossing it aborts attempt #1 and the silent retry succeeds.
      await jest.advanceTimersByTimeAsync(2)
      const result = await pending
      expect(result.recovered).toBe(true)
      expect(abortReasons).toHaveLength(1)
      expect(mockFetch).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('api.post – retry: false (non-idempotent endpoints)', () => {
  it('does not retry on network failure and throws immediately', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(
      api.post('/api/sessions/start', { path: '/tmp' }, { retry: false }),
    ).rejects.toThrow(NetworkError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('does not retry after the first-attempt timeout aborts', async () => {
    jest.useFakeTimers()
    try {
      mockFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      })

      // Attach the assertion before advancing timers — advancing past the
      // abort inline (without a pending .rejects listener) surfaces the
      // rejection as an unhandled promise error instead of a test failure.
      const assertion = expect(
        api.post('/api/sessions/start', { path: '/tmp' }, { timeoutMs: 10_000, retry: false }),
      ).rejects.toThrow(NetworkError)
      await jest.advanceTimersByTimeAsync(10_001)
      await assertion
      expect(mockFetch).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('tags a timeout-abort NetworkError with code TIMEOUT', async () => {
    jest.useFakeTimers()
    try {
      mockFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      })

      const assertion = expect(
        api.post('/api/sessions/start', {}, { timeoutMs: 5_000, retry: false }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' })
      await jest.advanceTimersByTimeAsync(5_001)
      await assertion
    } finally {
      jest.useRealTimers()
    }
  })

  it('a caller-initiated abort is NOT tagged TIMEOUT', async () => {
    const controller = new AbortController()
    mockFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        // The signal may already be aborted by the time fetch() is called —
        // request() awaits getDeviceClientId() first, and an abort event does
        // not replay to a listener registered after it already fired.
        if (init.signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    })
    const assertion = expect(
      api.post('/api/sessions/start', {}, { signal: controller.signal, retry: false }),
    ).rejects.toThrow('Request cancelled')
    controller.abort()
    await assertion
  })

  it('still retries other endpoints by default', async () => {
    mockFetch
      .mockRejectedValueOnce(new TypeError('transient'))
      .mockResolvedValueOnce(mockOkResponse({ ok: true }))
    const result = await api.post<{ ok: boolean }>('/api/sessions/1/input', { input: 'hi' })
    expect(result.ok).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})

describe('api.post', () => {
  it('sends JSON body', async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({}))
    await api.post('/api/sessions/1/input', { input: 'hello' })
    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ input: 'hello' }),
      })
    )
  })
})

// POST /api/sessions/:id/answer's 409 sends `reason`, not `code` — the shape
// every other 409 on this client uses. Without a fallback, that reason is
// dropped entirely and the caller can't tell this benign case apart from a
// generic failure.
describe('api.post – 409 reason fallback (question_gone)', () => {
  it('falls back to errBody.reason for code when code is absent', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: jest.fn().mockResolvedValue({ ok: false, reason: 'question_gone' }),
    })

    await expect(
      api.post('/api/sessions/sess1/answer', { toolUseId: 't1', answers: {} }),
    ).rejects.toMatchObject({ code: QUESTION_GONE_CODE })
  })

  it('prefers errBody.code over errBody.reason when both are present', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: jest.fn().mockResolvedValue({ code: 'SOMETHING_ELSE', reason: 'question_gone' }),
    })

    await expect(
      api.post('/api/sessions/sess1/answer', { toolUseId: 't1', answers: {} }),
    ).rejects.toMatchObject({ code: 'SOMETHING_ELSE' })
  })

  it('leaves code undefined when neither code nor reason is present', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: jest.fn().mockResolvedValue({}),
    })

    await expect(api.post('/api/sessions/sess1/answer', {})).rejects.toMatchObject({
      code: undefined,
    })
  })
})

describe('handoffSession', () => {
  it('POSTs an empty JSON body to the session handoff route and returns the result', async () => {
    const result = { status: 'handed_off', tmuxSession: 'threadbase', window: 'proj-abc123', attachCommand: 'tmux attach -t threadbase' }
    mockFetch.mockResolvedValueOnce(mockOkResponse(result))

    await expect(handoffSession('srv_test', 'sess 1')).resolves.toEqual(result)
    expect(mockFetch).toHaveBeenCalledWith(
      'http://test.local/api/sessions/sess%201/handoff',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    )
  })

  it('asks the server to open its terminal app when openTerminal is set', async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ status: 'handed_off', terminalOpened: true }))

    await handoffSession('srv_test', 'sess1', { openTerminal: true })
    expect(mockFetch).toHaveBeenCalledWith(
      'http://test.local/api/sessions/sess1/handoff',
      expect.objectContaining({ method: 'POST', body: '{"openTerminal":true}' }),
    )
  })

  it('surfaces the server code on a 409 and does not retry a network failure', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: jest.fn().mockResolvedValue({ error: 'nothing to resume', code: 'NOTHING_TO_RESUME' }),
    })
    await expect(handoffSession('srv_test', 'sess1')).rejects.toMatchObject({ code: 'NOTHING_TO_RESUME' })

    mockFetch.mockReset()
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(handoffSession('srv_test', 'sess1')).rejects.toThrow(NetworkError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('waits 15 s before timing out, past the 8 s first-attempt default', async () => {
    jest.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      mockFetch.mockImplementation((_url: string, init: { signal: AbortSignal }) => {
        signal = init.signal
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      })

      const assertion = expect(handoffSession('srv_test', 'sess1')).rejects.toMatchObject({ code: 'TIMEOUT' })
      await jest.advanceTimersByTimeAsync(14_999)
      expect(signal?.aborted).toBe(false)
      await jest.advanceTimersByTimeAsync(2)
      await assertion
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('api.delete', () => {
  it('makes a DELETE request', async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({}))
    await api.delete('/api/sessions/1/queue/p1')
    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: 'DELETE' })
    )
  })
})

describe('204 No Content', () => {
  it('resolves without parsing the empty body', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 204,
      headers: new Headers(),
      json: jest.fn().mockRejectedValue(new SyntaxError('Unexpected end of JSON input')),
      text: jest.fn().mockResolvedValue(''),
    })
    await expect(api.put('/api/push/subscriptions', { token: 't', conversationId: 'c' })).resolves.toBeUndefined()
  })
})

describe('createApiForServer – unknown server', () => {
  it('throws NetworkError for unknown serverId', async () => {
    const unknownApi = createApiForServer('srv_unknown')
    mockFetch.mockResolvedValueOnce(mockOkResponse({}))
    await expect(unknownApi.get('/api/test')).rejects.toThrow(NetworkError)
  })
})

describe('api.getWithMeta – conditional fetch', () => {
  function metaResponse(status: number, etag: string | null, body: unknown) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h: string) => (h.toLowerCase() === 'etag' ? etag : null) },
      json: jest.fn().mockResolvedValue(body),
    }
  }

  it('returns status, etag, and body on a 200', async () => {
    mockFetch.mockResolvedValueOnce(metaResponse(200, '"abc123"', { meta: { id: 'c1' } }))
    const res = await api.getWithMeta<{ meta: { id: string } }>('/api/conversations/c1')
    expect(res.status).toBe(200)
    expect(res.etag).toBe('"abc123"')
    expect(res.body?.meta.id).toBe('c1')
  })

  it('returns body=null and does not parse json on a 304', async () => {
    const resp = metaResponse(304, '"abc123"', undefined)
    mockFetch.mockResolvedValueOnce(resp)
    const res = await api.getWithMeta('/api/conversations/c1')
    expect(res.status).toBe(304)
    expect(res.body).toBeNull()
    expect(res.etag).toBe('"abc123"')
    expect(resp.json).not.toHaveBeenCalled()
  })

  it('sends If-None-Match when provided in headers', async () => {
    mockFetch.mockResolvedValueOnce(metaResponse(200, '"new"', { ok: true }))
    await api.getWithMeta('/api/conversations/c1', { headers: { 'If-None-Match': '"old"' } })
    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'If-None-Match': '"old"' }),
      }),
    )
  })

  it('degrades gracefully against a server that emits no ETag', async () => {
    mockFetch.mockResolvedValueOnce(metaResponse(200, null, { ok: true }))
    const res = await api.getWithMeta('/api/conversations/c1')
    expect(res.status).toBe(200)
    expect(res.etag).toBeNull()
  })

  describe('a detail served from cached rows while the startup scan runs', () => {
    function warmingMeta(status: number, headers: Record<string, string>, body: unknown) {
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: new Headers(headers),
        json: jest.fn().mockResolvedValue(body),
      }
    }
    const fetchStatus = () => useServerFetchStatusStore.getState().statuses.srv_test

    it('keeps the banner on a labelled 200 and still returns the body', async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
      mockFetch.mockResolvedValueOnce(
        warmingMeta(200, { 'X-Threadbase-Warming': 'startup' }, { meta: { id: 'c1' } }),
      )

      const res = await api.getWithMeta<{ meta: { id: string } }>('/api/conversations/c1')

      expect(res.body?.meta.id).toBe('c1')
      expect(fetchStatus()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('keeps the banner on a labelled 304', async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
      mockFetch.mockResolvedValueOnce(warmingMeta(304, { 'X-Threadbase-Warming': 'startup' }, undefined))

      const res = await api.getWithMeta('/api/conversations/c1')

      expect(res.status).toBe(304)
      expect(fetchStatus()).toMatchObject({ status: 'warming_up', warmupState: 'startup' })
    })

    it('clears the banner on an unlabelled 200', async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
      mockFetch.mockResolvedValueOnce(warmingMeta(200, {}, { meta: { id: 'c1' } }))
      await api.getWithMeta('/api/conversations/c1')
      expect(fetchStatus().status).toBe('ok')
    })

    it('clears the banner on an unlabelled 304', async () => {
      useServerFetchStatusStore.getState().recordWarmingUp('srv_test', 'startup')
      mockFetch.mockResolvedValueOnce(warmingMeta(304, {}, undefined))
      await api.getWithMeta('/api/conversations/c1')
      expect(fetchStatus().status).toBe('ok')
    })
  })
})

// Each entry point below has its OWN catch body rather than sharing
// request<T>'s, so each needs its own rethrow of AuthError. Without a test per
// site, deleting any one `if (err instanceof AuthError) throw err` leaves the
// suite green — the same shape of gap as a duplicate error class.
describe('a 401 is an AuthError at every entry point, never a retried network failure', () => {
  it('getWithMeta', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(401))
    await expect(api.getWithMeta('/api/conversations/c1')).rejects.toBeInstanceOf(AuthError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('stopSession', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(401))
    await expect(stopSession('srv_test', 'sess_1')).rejects.toBeInstanceOf(AuthError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('resolveCacheAlert', async () => {
    mockFetch.mockResolvedValue(mockErrorResponse(401))
    await expect(
      resolveCacheAlert('srv_test', { fingerprint: 'fp', action: 'ignore' }),
    ).rejects.toBeInstanceOf(AuthError)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })
})

// The fallback above is not a 409 rule. POST /answer refuses an answer shape it
// cannot write with a 400 that carries `reason` the same way, and POST /input
// refuses composer text over an open card with a 409 `prompt_pending`. Both
// carry a human-readable `error`, which is what the client shows; if either
// were dropped here, the caller would see a generic failure and retry a
// deterministic refusal.
describe('api.post – reason fallback on the prompt-safety refusals', () => {
  it('maps a 400 unsupported_prompt_shape to code, keeping the server guidance as the message', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: jest.fn().mockResolvedValue({
        ok: false,
        reason: 'unsupported_prompt_shape',
        error: 'This question has more than one part; answer it in the terminal',
      }),
    })

    const err = await api.post('/api/sessions/sess1/answer', { toolUseId: 't1', answers: {} }).catch((e: Error) => e)
    expect(err).toBeInstanceOf(NetworkError)
    expect((err as NetworkError).code).toBe('unsupported_prompt_shape')
    expect((err as NetworkError).message).toBe('This question has more than one part; answer it in the terminal')
    expect(isAnswerRefusedError(err as Error)).toBe(true)
  })

  // "Type something." refusals: deterministic for the text sent, so never
  // retried. The card stays up and keeps the text.
  it.each([[400, 'invalid_text'], [409, 'text_field_timeout']])('classifies a %i %s as a refusal, not a close', async (status, reason) => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status,
      json: jest.fn().mockResolvedValue({ ok: false, reason }),
    })
    const err = await api.post('/api/sessions/sess1/answer', { toolUseId: 't1', answers: {} }).catch((e: Error) => e)
    expect((err as NetworkError).code).toBe(reason)
    expect(isAnswerRefusedError(err as Error)).toBe(true)
    expect(isQuestionClosedError(err as Error)).toBe(false)
  })

  it('maps a 400 incomplete_answer the same way', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: jest.fn().mockResolvedValue({ ok: false, reason: 'incomplete_answer', error: 'Pick an option' }),
    })

    const err = await api.post('/api/sessions/sess1/answer', { toolUseId: 't1', answers: {} }).catch((e: Error) => e)
    expect(isAnswerRefusedError(err as Error)).toBe(true)
    expect((err as NetworkError).message).toBe('Pick an option')
  })

  it('maps a 409 prompt_pending to code, keeping the server message', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: jest.fn().mockResolvedValue({
        ok: false,
        reason: 'prompt_pending',
        promptKind: 'permission',
        error: 'A prompt is waiting for an answer; answer or dismiss it before sending text',
      }),
    })

    const err = await api.post('/api/sessions/sess1/input', { input: 'hello' }).catch((e: Error) => e)
    expect((err as NetworkError).code).toBe(PROMPT_PENDING_CODE)
    expect((err as NetworkError).message).toBe('A prompt is waiting for an answer; answer or dismiss it before sending text')
    expect(isPromptPendingError(err as Error)).toBe(true)
  })

  // Negative controls: the classifiers key on the code, not on the status class.
  it('does not classify other 400/409 reasons as a refusal or a pending prompt', () => {
    expect(isAnswerRefusedError(new NetworkError('Server returned 400', 'no_pending_question'))).toBe(false)
    expect(isPromptPendingError(new NetworkError('Server returned 409', 'gate_closed'))).toBe(false)
    expect(isAnswerRefusedError(new NetworkError('Server returned 400'))).toBe(false)
    expect(isPromptPendingError(null)).toBe(false)
  })

  // #954: all three permission-gate reasons stop the retry, but only gate_closed
  // means the server dropped its gate, so only it may take the card down.
  it.each([
    ['gate_closed', true, true],
    ['gate_mismatch', true, false],
    ['unknown_option', true, false],
    ['some_future_reason', false, false],
  ])('classifies permission reason %s: rejected=%s, gate closed=%s', (reason, rejected, closed) => {
    const err = new NetworkError('Server returned 409', reason)
    expect(isPermissionAnswerRejectedError(err)).toBe(rejected)
    expect(isPermissionGateClosedError(err)).toBe(closed)
  })
})

describe('ConversationBusyError reason codes', () => {
  it.each(['CODEX_SESSION_ACTIVE', 'MUSE_SESSION_ACTIVE'])('keeps the known code %s', (code) => {
    expect(new ConversationBusyError('busy', { reasonCode: code }).reasonCode).toBe(code)
  })

  it('turns an unknown code into null', () => {
    expect(new ConversationBusyError('busy', { reasonCode: 'SOMETHING_NEW' }).reasonCode).toBeNull()
  })
})
