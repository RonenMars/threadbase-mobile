import { getConnectionLog, wsClient, wsManager } from '@/services/ws-client'
import { authedFetch } from '@/services/authed-fetch'
import { CleartextBlockedError } from '@/services/cleartext-policy'
import { OpenError, openContextOnce } from '@/services/e2ee/context'
import { FIRST_ADDRESS_TIMEOUT_MS } from '@/services/server-addresses'
import { createRecordState } from '@/services/e2ee/record'

jest.mock('@/services/e2ee/context', () => ({
  ...jest.requireActual('@/services/e2ee/context'),
  openContextOnce: jest.fn(),
}))

jest.mock('@/services/device-id', () => ({
  getDeviceClientId: jest.fn().mockResolvedValue('device-client-id'),
}))

const mockedOpenContextOnce = openContextOnce as jest.MockedFunction<typeof openContextOnce>
const recordKey = new Uint8Array(32).fill(7)
const recordContextId = new Uint8Array(16).fill(8)
const flushAsyncConnect = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

// ── Minimal WebSocket mock ───────────────────────────────────────────────────
type MockSocket = {
  url: string
  onopen: (() => void) | null
  onmessage: ((e: { data: string | Uint8Array | ArrayBuffer }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send: jest.Mock
  close: jest.Mock
  readyState: number
}

let mockSocket: MockSocket
const mockSockets: MockSocket[] = []

const MockWebSocket = jest.fn().mockImplementation((url: string) => {
  mockSocket = {
    url,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: jest.fn(),
    close: jest.fn(),
    readyState: 0,
  }
  mockSockets.push(mockSocket)
  return mockSocket
}) as unknown as typeof WebSocket
;(MockWebSocket as unknown as Record<string, number>).OPEN = 1
;(MockWebSocket as unknown as Record<string, number>).CONNECTING = 0
;(MockWebSocket as unknown as Record<string, number>).CLOSED = 3

global.WebSocket = MockWebSocket

beforeEach(() => {
  wsClient.disconnect()
  wsManager.disconnectAll()
  jest.clearAllMocks()
  mockSockets.length = 0
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('WSClient – initial state', () => {
  it('starts as disconnected', () => {
    expect(wsClient.status()).toBe('disconnected')
  })
})

describe('WSClient – connect', () => {
  it('changes status to connecting', () => {
    wsClient.connect('http://test.local', 'my-key')
    expect(wsClient.status()).toBe('connecting')
  })

  it('constructs WebSocket with ws URL and key', () => {
    wsClient.connect('http://test.local', 'my-key')
    expect(MockWebSocket).toHaveBeenCalledWith('ws://test.local/ws?key=my-key')
  })

  it('converts https to wss', () => {
    wsClient.connect('https://secure.host', 'key')
    expect(MockWebSocket).toHaveBeenCalledWith('wss://secure.host/ws?key=key')
  })

  it('strips trailing slash from URL', () => {
    wsClient.connect('http://test.local/', 'key')
    expect(MockWebSocket).toHaveBeenCalledWith('ws://test.local/ws?key=key')
  })

  it('sets status to connected on socket open', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.readyState = 1
    mockSocket.onopen!()
    expect(wsClient.status()).toBe('connected')
  })

  it('resets reconnect attempt on open', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    // Should have notified status listeners
    expect(wsClient.status()).toBe('connected')
  })

  it('opens a pinned server context and sends its ticket only in the upgrade header', async () => {
    mockedOpenContextOnce.mockResolvedValue({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 1,
        channel: 1,
      }),
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy: jest.fn(),
    })

    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()

    expect(mockedOpenContextOnce).toHaveBeenCalledWith({
      serverId: 'pinned-server',
      baseUrl: 'https://secure.host',
      serverPublicKey: 'pinned-server-key',
      kind: 'ws',
    })
    expect(MockWebSocket).toHaveBeenCalledWith('wss://secure.host/ws', null, {
      headers: { 'X-TB-Ticket': 'ticket-does-not-belong-in-url' },
    })
  })

  it('destroys a context that resolves after disconnect superseded its open', async () => {
    let resolveContext: ((context: Awaited<ReturnType<typeof openContextOnce>>) => void) | undefined
    const pendingContext = new Promise<Awaited<ReturnType<typeof openContextOnce>>>((resolve) => {
      resolveContext = resolve
    })
    const destroy = jest.fn()
    mockedOpenContextOnce.mockReturnValue(pendingContext)

    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    wsManager.disconnect('pinned-server')

    resolveContext?.({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 1,
        channel: 1,
      }),
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy,
    })
    await flushAsyncConnect()

    expect(destroy).toHaveBeenCalledTimes(1)
    expect(MockWebSocket).not.toHaveBeenCalled()
  })
})

describe('WSClient – message handling', () => {
  it('dispatches message to registered handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('session_update', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '1' } }) })

    expect(handler).toHaveBeenCalledWith({ type: 'session_update', session: { id: '1' } })
    unsub()
  })

  // A multi-agent streamer broadcasts stage changes as a session_update with no
  // `session` object. It reaches listeners untouched and never throws.
  it('passes a session_update without a session object through untouched', () => {
    const update = jest.fn()
    const unsub = wsClient.on('session_update', update)
    const stageFrame = {
      type: 'session_update',
      sessionId: 'sess_ma',
      turnId: 'turn_1',
      stage: 'worker',
      reworkAttempt: 0,
      stalledSinceMs: 0,
    }

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    expect(() => mockSocket.onmessage!({ data: JSON.stringify(stageFrame) })).not.toThrow()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '1', status: 'running' } }) })

    expect(update).toHaveBeenNthCalledWith(1, stageFrame)
    expect(update).toHaveBeenNthCalledWith(2, { type: 'session_update', session: { id: '1', status: 'running' } })
    unsub()
  })

  // The relay adds the flow and the step beside every older field. Reading them
  // without a cast here is what holds the two frame types to the shared package.
  it('delivers the flow and the step of a stage change and of an output, both typed', () => {
    const seen: (string | number | undefined)[] = []
    const offUpdate = wsClient.on('session_update', (msg) => {
      if (msg.type === 'session_update' && !msg.session) seen.push(msg.flow?.name, msg.step?.id, msg.step?.attempt, msg.ending)
    })
    const offOutput = wsClient.on('agent_output', (msg) => {
      if (msg.type === 'agent_output') seen.push(msg.role, msg.flow?.version, msg.step?.kind, msg.ending)
    })
    const flow = { name: 'build-feature', version: 1 }
    const step = { id: 'dev', label: { en: 'Build' }, kind: 'agent', position: 5, attempt: 2, role: 'weaver' }

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', sessionId: 's', turnId: 't', stage: 'rework', flow, step }) })
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'agent_output', sessionId: 's', turnId: 't', role: 'weaver', content: 'x', stage: 'done', flow, step, ending: 'finished' }) })

    expect(seen).toEqual(['build-feature', 'dev', 2, undefined, 'weaver', 1, 'agent', 'finished'])
    offUpdate()
    offOutput()
  })

  it('drops a frame type this build does not know and keeps delivering', () => {
    const update = jest.fn()
    const unsub = wsClient.on('session_update', update)
    const frame = { type: 'session_update', sessionId: 's', turnId: 't', stage: 'processing' }

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    expect(() => mockSocket.onmessage!({ data: JSON.stringify({ type: 'step_budget', sessionId: 's' }) })).not.toThrow()
    mockSocket.onmessage!({ data: JSON.stringify(frame) })

    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith(frame)
    unsub()
  })

  it('narrows an unknown session status to idle before dispatching it', () => {
    const update = jest.fn()
    const ready = jest.fn()
    const unsubUpdate = wsClient.on('session_update', update)
    const unsubReady = wsClient.on('session_ready', ready)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '1', status: 'compacting' } }) })
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_ready', session: { id: '2', status: 'compacting' } }) })
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '3', status: 'on_hold' } }) })
    // Consumers merge frames over the cached row, so an absent status must stay absent.
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '4' } }) })

    expect(update).toHaveBeenNthCalledWith(1, { type: 'session_update', session: { id: '1', status: 'idle' } })
    expect(ready).toHaveBeenCalledWith({ type: 'session_ready', session: { id: '2', status: 'idle' } })
    expect(update).toHaveBeenNthCalledWith(2, { type: 'session_update', session: { id: '3', status: 'on_hold' } })
    expect(update).toHaveBeenNthCalledWith(3, { type: 'session_update', session: { id: '4' } })
    unsubUpdate()
    unsubReady()
  })

  it('does not dispatch to unsubscribed handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('session_update', handler)
    unsub()

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'session_update', session: { id: '1' } }) })

    expect(handler).not.toHaveBeenCalled()
  })

  it('dispatches to wildcard (*) handlers', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('*', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: JSON.stringify({ type: 'terminal_output', sessionId: 's1', data: 'line' }) })

    expect(handler).toHaveBeenCalled()
    unsub()
  })

  it('dispatches cache_alert to registered handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('cache_alert', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const msg = {
      type: 'cache_alert',
      fingerprint: 'fp1',
      severity: 'high',
      missingCount: 3,
      totalRows: 10,
      detectedAt: '2026-07-18T00:00:00.000Z',
      sample: [{ id: 'a', title: 'Session A' }],
    }
    mockSocket.onmessage!({ data: JSON.stringify(msg) })

    expect(handler).toHaveBeenCalledWith(msg)
    unsub()
  })

  it('dispatches cache_alert_resolved to registered handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('cache_alert_resolved', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const msg = { type: 'cache_alert_resolved', fingerprint: 'fp1', action: 'ignore' }
    mockSocket.onmessage!({ data: JSON.stringify(msg) })

    expect(handler).toHaveBeenCalledWith(msg)
    unsub()
  })

  it('dispatches host_pressure to registered handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('host_pressure', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const msg = {
      type: 'host_pressure',
      level: 'elevated',
      reasons: ['memory', 'load'],
      liveAgents: 4,
      updatedAt: '2026-08-18T00:00:00.000Z',
      os: 'darwin',
    }
    mockSocket.onmessage!({ data: JSON.stringify(msg) })

    expect(handler).toHaveBeenCalledWith(msg)
    unsub()
  })

  it('dispatches host_pressure_cleared to registered handler', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('host_pressure_cleared', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const msg = { type: 'host_pressure_cleared', updatedAt: '2026-08-18T00:00:00.000Z' }
    mockSocket.onmessage!({ data: JSON.stringify(msg) })

    expect(handler).toHaveBeenCalledWith(msg)
    unsub()
  })

  it('silently ignores invalid JSON', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('session_update', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    expect(() => {
      mockSocket.onmessage!({ data: 'not-json{{' })
    }).not.toThrow()
    expect(handler).not.toHaveBeenCalled()
    unsub()
  })
})

describe('WSClient – status listeners', () => {
  it('notifies status listeners when status changes', () => {
    const listener = jest.fn()
    const unsub = wsClient.onStatusChange(listener)

    wsClient.connect('http://test.local', 'key')
    expect(listener).toHaveBeenCalledWith('connecting')

    mockSocket.onopen!()
    expect(listener).toHaveBeenCalledWith('connected')

    unsub()
  })

  it('unsubscribes status listener correctly', () => {
    const listener = jest.fn()
    const unsub = wsClient.onStatusChange(listener)
    unsub()

    wsClient.connect('http://test.local', 'key')
    expect(listener).not.toHaveBeenCalled()
  })

  // #886: `useActiveQuestion` resets on this transition, so an error-only
  // socket death must reach status listeners just like a close does.
  it('emits disconnected once when onerror fires alone', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const listener = jest.fn()
    const unsub = wsClient.onStatusChange(listener)

    mockSocket.onerror!()

    expect(listener.mock.calls).toEqual([['disconnected']])
    unsub()
  })

  it('emits disconnected once and redials once when onerror is followed by onclose', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    const listener = jest.fn()
    const unsub = wsClient.onStatusChange(listener)
    // The platform keeps its own reference to the callback, so onclose can
    // still arrive after onerror has retired the socket.
    const staleOnClose = mockSocket.onclose!

    mockSocket.onerror!()
    staleOnClose()
    jest.advanceTimersByTime(14_000)

    expect(listener.mock.calls.filter(([s]) => s === 'disconnected')).toHaveLength(1)
    expect(MockWebSocket).toHaveBeenCalledTimes(2)
    unsub()
  })
})

describe('WSClient – disconnect', () => {
  it('sets status to disconnected', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.onopen!()
    wsClient.disconnect()
    expect(wsClient.status()).toBe('disconnected')
  })

  it('does not throw when not connected', () => {
    expect(() => wsClient.disconnect()).not.toThrow()
  })
})

describe('WSClient – send', () => {
  it('sends JSON when socket is open', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.readyState = 1
    mockSocket.onopen!()
    wsClient.send({ type: 'ping' })
    expect(mockSocket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ping' }))
  })

  it('does not throw when socket is not open', () => {
    expect(() => wsClient.send({ type: 'ping' })).not.toThrow()
  })

  it('seals pinned-server messages before sending them on an open socket', async () => {
    const send = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 1,
      channel: 1,
    })
    const seal = jest.spyOn(send, 'seal')
    mockedOpenContextOnce.mockResolvedValue({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send,
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy: jest.fn(),
    })

    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()
    mockSocket.readyState = 1
    mockSocket.onopen!()
    mockSocket.send.mockClear()

    wsManager.send('pinned-server', { type: 'subscribe_session', sessionId: 'session-1' })

    expect(seal).toHaveBeenCalled()
    expect(mockSocket.send).toHaveBeenCalledWith(expect.any(Uint8Array))
    expect(mockSocket.send).not.toHaveBeenCalledWith(
      JSON.stringify({ type: 'subscribe_session', sessionId: 'session-1' }),
    )
  })

  it('sends the first pinned register frame sealed as soon as the upgrade opens', async () => {
    const send = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 1,
      channel: 1,
    })
    const recv = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 1,
      channel: 1,
    })
    mockedOpenContextOnce.mockResolvedValue({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send,
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy: jest.fn(),
    })

    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()
    mockSocket.readyState = 1
    mockSocket.onopen!()

    expect(mockSocket.send).toHaveBeenCalledWith(expect.any(Uint8Array))
    expect(JSON.parse(new TextDecoder().decode(recv.unseal(mockSocket.send.mock.calls[0][0])))).toEqual({
      type: 'register',
      clientId: 'device-client-id',
    })
  })

  it('unseals an authenticated pinned-server frame before dispatching it', async () => {
    const remoteSend = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 2,
      channel: 1,
    })
    mockedOpenContextOnce.mockResolvedValue({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 1,
        channel: 1,
      }),
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy: jest.fn(),
    })
    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()
    const handler = jest.fn()
    const unsubscribe = wsManager.getClient('pinned-server')?.on('session_update', handler)
    mockSocket.readyState = 1
    mockSocket.onopen!()
    mockSocket.onmessage!({
      data: remoteSend.seal(
        new TextEncoder().encode(JSON.stringify({ type: 'session_update', session: { id: 'sealed' } })),
      ),
    })

    expect(handler).toHaveBeenCalledWith({ type: 'session_update', session: { id: 'sealed' } })
    unsubscribe?.()
  })

  it('unseals an ArrayBuffer pinned-server frame before dispatching it', async () => {
    const remoteSend = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 2,
      channel: 1,
    })
    mockedOpenContextOnce.mockResolvedValue({
      ctxId: 'safe-context-id',
      kind: 'ws',
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 1,
        channel: 1,
      }),
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy: jest.fn(),
    })
    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()
    const handler = jest.fn()
    const unsubscribe = wsManager.getClient('pinned-server')?.on('session_update', handler)
    mockSocket.readyState = 1
    mockSocket.onopen!()
    const frame = remoteSend.seal(
      new TextEncoder().encode(JSON.stringify({ type: 'session_update', session: { id: 'arraybuffer' } })),
    )
    const arrayBuffer = new ArrayBuffer(frame.byteLength)
    new Uint8Array(arrayBuffer).set(frame)
    mockSocket.onmessage!({
      data: arrayBuffer,
    })

    expect(handler).toHaveBeenCalledWith({ type: 'session_update', session: { id: 'arraybuffer' } })
    unsubscribe?.()
  })
})

describe('WSClient – connect-attempt timeout', () => {
  it('abandons a connect attempt that never opens and schedules a retry', () => {
    wsClient.connect('http://test.local', 'key')
    expect(MockWebSocket).toHaveBeenCalledTimes(1)
    const hungSocket = mockSocket

    // Neither onopen nor onerror/onclose ever fires (black-holed handshake).
    // The client must not sit in 'connecting' forever — after the connect
    // timeout it should abandon the socket and retry via backoff.
    jest.advanceTimersByTime(15_000)
    expect(hungSocket.close).toHaveBeenCalled()

    // Backoff retry produces a fresh connect attempt.
    jest.advanceTimersByTime(1_000)
    expect(MockWebSocket).toHaveBeenCalledTimes(2)
  })

  it('does not abandon a socket that opened in time', () => {
    wsClient.connect('http://test.local', 'key')
    mockSocket.readyState = 1
    mockSocket.onopen!()

    jest.advanceTimersByTime(60_000)
    expect(mockSocket.close).not.toHaveBeenCalled()
    expect(MockWebSocket).toHaveBeenCalledTimes(1)
    expect(wsClient.status()).toBe('connected')
  })
})

describe('WSClient – forceReconnect', () => {
  it('opens a new socket immediately, bypassing backoff', () => {
    wsClient.connect('http://test.local', 'key')
    expect(MockWebSocket).toHaveBeenCalledTimes(1)
    const firstSocket = mockSocket

    wsClient.forceReconnect()

    // A second WebSocket instance was constructed right away, not after a delay.
    expect(MockWebSocket).toHaveBeenCalledTimes(2)
    expect(mockSocket).not.toBe(firstSocket)
    // The first socket was explicitly closed during the reconnect.
    expect(firstSocket.close).toHaveBeenCalled()
  })

  it('opens one fresh context immediately after a ticketed upgrade fails', async () => {
    const firstDestroy = jest.fn()
    const secondDestroy = jest.fn()
    const makeContext = (destroy: jest.Mock) => ({
      ctxId: 'safe-context-id',
      kind: 'ws' as const,
      baseUrl: 'https://secure.host',
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket-does-not-belong-in-url',
      send: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 1,
        channel: 1,
      }),
      recv: createRecordState({
        key: recordKey,
        ctxId: recordContextId,
        direction: 2,
        channel: 1,
      }),
      destroy,
    })
    mockedOpenContextOnce.mockResolvedValueOnce(makeContext(firstDestroy)).mockResolvedValueOnce(makeContext(secondDestroy))

    wsManager.connect('pinned-server', 'https://secure.host', 'long-term-api-key', {
      serverPublicKey: 'pinned-server-key',
      requireEncryption: true,
    })
    await flushAsyncConnect()
    const failedSocket = mockSocket
    failedSocket.onerror!()
    await flushAsyncConnect()

    expect(firstDestroy).toHaveBeenCalledTimes(1)
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(2)
    expect(mockSockets).toHaveLength(2)
  })

  it('does not throw when called with no prior connect', () => {
    // The shared `wsClient` singleton retains `this.url` across the test's
    // beforeEach `disconnect()`, so we cannot directly exercise the "no url"
    // branch here. The manager-level wrapper covers that case via the
    // missing-client check; this asserts the call itself is safe.
    expect(() => wsClient.forceReconnect()).not.toThrow()
  })

  it('does not deliver messages arriving late on the old socket after reconnect', () => {
    const handler = jest.fn()
    const unsub = wsClient.on('session_update', handler)

    wsClient.connect('http://test.local', 'key')
    mockSocket.readyState = 1
    mockSocket.onopen!()
    const staleSocket = mockSocket
    // Capture the callback the way a real WebSocket implementation would:
    // the underlying platform holds its own reference to the listener and
    // can still invoke it even after `.onmessage = null` is set — closing a
    // socket does not synchronously guarantee in-flight events are dropped.
    const staleOnMessage = staleSocket.onmessage!

    wsClient.forceReconnect()
    expect(mockSocket).not.toBe(staleSocket)

    // A message already in flight before forceReconnect() (e.g. buffered
    // while the app was suspended) can still land on the stale socket's
    // original callback. It must not reach handlers.
    staleOnMessage({
      data: JSON.stringify({ type: 'session_update', session: { id: 'stale' } }),
    })

    expect(handler).not.toHaveBeenCalled()
    unsub()
  })

  it('clears any pending reconnect timer', () => {
    wsClient.connect('http://test.local', 'key')
    // Trigger an error to schedule a backoff reconnect.
    mockSocket.onerror!()
    expect(MockWebSocket).toHaveBeenCalledTimes(1)

    wsClient.forceReconnect()
    // The forced reconnect happened immediately.
    expect(MockWebSocket).toHaveBeenCalledTimes(2)

    // The 1s backoff scheduled by the error must not produce another connect —
    // forceReconnect should have cancelled the scheduled timer. (Stay under the
    // 15s connect-attempt timeout: the mock socket never opens, so advancing
    // past it would legitimately trigger an abandon-and-retry.)
    jest.advanceTimersByTime(14_000)
    expect(MockWebSocket).toHaveBeenCalledTimes(2)
  })
})

// The WebSocket carries the whole live session, so the cleartext policy has to
// reach it and not just the HTTP seam. It refuses silently — no throw — which
// is only safe because of two things that are easy to break by accident, so
// both are pinned here rather than left as reasoning in a comment.
describe('cleartext policy', () => {
  const PUBLIC_HTTP = 'http://example.com'

  it('opens no socket to a public http:// host', () => {
    wsClient.connect(PUBLIC_HTTP, 'key')
    expect(MockWebSocket).not.toHaveBeenCalled()
    expect(getConnectionLog().at(-1)).toMatchObject({ event: 'cleartext_blocked' })
  })

  // A silent refusal presents as 'disconnected', which is indistinguishable
  // from a network drop. If a refused URL ever reached the backoff machinery it
  // would retry forever against a destination that can never be permitted —
  // a worse symptom than the invisible failure. Today `this.url` is left unset
  // and `forceReconnect` guards on it; assigning it eagerly would break that.
  it('never schedules a retry for a URL that can never be permitted', () => {
    wsClient.connect(PUBLIC_HTTP, 'key')
    wsClient.forceReconnect()
    jest.advanceTimersByTime(120_000)
    expect(MockWebSocket).not.toHaveBeenCalled()
  })

  // The refusal must not leave the previous server's URL — which carries its
  // credential in the query string — as the client's target.
  it('does not strand the previous server as the reconnect target', () => {
    wsClient.connect('http://192.168.68.102:8766', 'key-a')
    expect(MockWebSocket).toHaveBeenCalledTimes(1)

    wsClient.connect(PUBLIC_HTTP, 'key-b')
    wsClient.forceReconnect()
    jest.advanceTimersByTime(120_000)

    expect(MockWebSocket).toHaveBeenCalledTimes(1)
  })

  it('still connects to a local-network http:// host', () => {
    wsClient.connect('http://192.168.68.102:8766', 'key')
    expect(MockWebSocket).toHaveBeenCalledTimes(1)
    expect(mockSocket.url).toContain('ws://192.168.68.102:8766/ws')
  })

  // The refusal says nothing to the user; the reason surfaces because the same
  // server's REST calls are refused at authedFetch, which has a render site.
  // That makes the HTTP seam's behaviour a dependency of this one, not an
  // assumption — so it is asserted here on the same host.
  it('is backed by authedFetch refusing the same host', async () => {
    await expect(
      authedFetch({ url: PUBLIC_HTTP, apiKey: 'key' }, '/api/profiles'),
    ).rejects.toBeInstanceOf(CleartextBlockedError)
  })
})

describe('WSClientManager – session stream refcount', () => {
  function openServer(serverId = 'srv-1') {
    wsManager.connect(serverId, 'http://192.168.68.102:8766', 'key')
    mockSocket.readyState = 1
    mockSocket.onopen!()
  }

  it('subscribes on the first acquire and unsubscribes on the last release', () => {
    openServer()
    mockSocket.send.mockClear()

    wsManager.acquireSession('srv-1', 'sess-a')
    expect(mockSocket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'subscribe_session', sessionId: 'sess-a' }),
    )

    mockSocket.send.mockClear()
    wsManager.acquireSession('srv-1', 'sess-a')
    expect(mockSocket.send).not.toHaveBeenCalled()

    wsManager.releaseSession('srv-1', 'sess-a')
    expect(mockSocket.send).not.toHaveBeenCalled()

    wsManager.releaseSession('srv-1', 'sess-a')
    expect(mockSocket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'unsubscribe_session', sessionId: 'sess-a' }),
    )
  })

  it('resubscribes held sessions when the socket reconnects', () => {
    openServer()
    wsManager.acquireSession('srv-1', 'sess-a')
    wsManager.forceReconnect('srv-1')
    mockSocket.readyState = 1
    mockSocket.send.mockClear()
    mockSocket.onopen!()

    expect(mockSocket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'subscribe_session', sessionId: 'sess-a' }),
    )
  })
})

// The streamer allows a device FIVE `/api/e2ee/open` per minute
// (`api/rate-limit.ts`, `PAIR_EXCHANGE_LIMIT`). On 2026-09-05, iOS build 219
// spent four of them in 660 ms on one foreground and got ONE `/ws` upgrade for
// them; the next open came back `429` and the app showed "The server is busy;
// retrying shortly". Every count below is a count of handshakes ASKED FOR — the
// only number the server's budget reacts to.
describe('WSClientManager – handshake budget', () => {
  const pinnedContext = () => ({
    ctxId: 'ctx',
    kind: 'ws' as const,
    baseUrl: 'https://secure.host',
    expiresAt: Date.now() + 30_000,
    provisional: false,
    ticket: 'ticket',
    send: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 1, channel: 1 }),
    recv: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 2, channel: 1 }),
    destroy: jest.fn(),
  })
  const pin = { serverPublicKey: 'pinned-server-key', requireEncryption: true }

  it('opens one context however often connect() is called for an unchanged server', async () => {
    mockedOpenContextOnce.mockResolvedValue(pinnedContext())

    // `app/_layout.tsx`'s effect re-runs on every `activeServerIds` identity
    // change and calls straight through to here with the same arguments.
    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()
    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()

    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)
    expect(MockWebSocket).toHaveBeenCalledTimes(1)
  })

  it('still opens a fresh context when the destination actually changes', async () => {
    mockedOpenContextOnce.mockResolvedValue(pinnedContext())

    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()
    // The negative control for the test above: the guard is keyed on the
    // destination, so a server whose URL was edited must redial, not be
    // silently left pointing at the old host.
    wsManager.connect('pinned-server', 'https://other.host', 'api-key', pin)
    await flushAsyncConnect()

    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(2)
    expect(MockWebSocket).toHaveBeenLastCalledWith('wss://other.host/ws', null, {
      headers: { 'X-TB-Ticket': 'ticket' },
    })
  })

  it('keeps a live client across a re-run of the wiring effect', async () => {
    mockedOpenContextOnce.mockResolvedValue(pinnedContext())
    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()

    // What `app/_layout.tsx` does on every re-run: reconcile the list, then
    // connect it. The server is still in the list, so nothing is torn down and
    // nothing is redialed. (Before this, the effect's cleanup ran
    // `disconnectAll()` and the guard above could never hold.)
    wsManager.retain(['pinned-server'])
    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    // Negative control: a server that really did leave the list loses its
    // socket, which is the job the old `disconnectAll()` was doing.
    wsManager.retain([])
    expect(wsManager.status('pinned-server')).toBe('disconnected')
  })

  it('does not stack a second handshake on one already in flight', async () => {
    let resolveContext: ((c: Awaited<ReturnType<typeof openContextOnce>>) => void) | undefined
    mockedOpenContextOnce.mockReturnValue(
      new Promise<Awaited<ReturnType<typeof openContextOnce>>>((r) => {
        resolveContext = r
      }),
    )

    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    // The three callers that fire within a few hundred ms of one foreground:
    // `app/session/[id].tsx`'s AppState listener, its waking-up backstop, and
    // `hooks/useTerminalStream.ts`'s silence timer.
    wsManager.forceReconnect('pinned-server')
    wsManager.forceReconnect('pinned-server')
    wsManager.forceReconnect('pinned-server')

    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    // And the guard is bounded, not latched: once the handshake settles, the
    // next forceReconnect is a real redial again.
    resolveContext?.(pinnedContext())
    await flushAsyncConnect()
    wsManager.forceReconnect('pinned-server')
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(2)
  })
})

// A sealed socket that opens and then fails its first frame has not proved the
// connection works, so it must not reset the backoff. Resetting at `onopen`
// redialed every second, and five handshakes in ~4 s hit the streamer's
// five-per-minute device limit.
describe('WSClientManager – sealed backoff waits for a verified first frame', () => {
  const pin = { serverPublicKey: 'pinned-server-key', requireEncryption: true }
  const contextFor = (ticket: string) => ({
    ctxId: `ctx-${ticket}`,
    kind: 'ws' as const,
    baseUrl: 'https://secure.host',
    expiresAt: Date.now() + 30_000,
    provisional: false,
    ticket,
    send: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 1, channel: 1 }),
    recv: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 2, channel: 1 }),
    destroy: jest.fn(),
  })

  /** Opens the newest socket and feeds it bytes that cannot unseal. */
  const openThenFailFirstFrame = () => {
    mockSocket.readyState = 1
    mockSocket.onopen!()
    mockSocket.onmessage!({ data: new Uint8Array([1, 2, 3, 4]) })
  }

  /** Asserts the next dial happens after exactly `ms`, not a millisecond sooner. */
  const expectRedialAfter = async (ms: number, opensBefore: number) => {
    jest.advanceTimersByTime(ms - 1)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(opensBefore)
    jest.advanceTimersByTime(1)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(opensBefore + 1)
  }

  it('backs off exponentially across consecutive first-frame failures', async () => {
    mockedOpenContextOnce
      .mockResolvedValueOnce(contextFor('t1'))
      .mockResolvedValueOnce(contextFor('t2'))
      .mockResolvedValueOnce(contextFor('t3'))
      .mockResolvedValueOnce(contextFor('t4'))

    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()
    openThenFailFirstFrame()
    await expectRedialAfter(1000, 1)
    openThenFailFirstFrame()
    await expectRedialAfter(2000, 2)
    openThenFailFirstFrame()
    await expectRedialAfter(4000, 3)
    expect(mockSockets.map((s) => s.url)).toHaveLength(4)
  })

  it('resets the backoff once a first frame unseals', async () => {
    mockedOpenContextOnce
      .mockResolvedValueOnce(contextFor('t1'))
      .mockResolvedValueOnce(contextFor('t2'))
      .mockResolvedValueOnce(contextFor('t3'))
      .mockResolvedValueOnce(contextFor('t4'))

    wsManager.connect('pinned-server', 'https://secure.host', 'api-key', pin)
    await flushAsyncConnect()
    openThenFailFirstFrame()
    await expectRedialAfter(1000, 1)
    openThenFailFirstFrame()
    await expectRedialAfter(2000, 2)

    // Third attempt: a genuine frame unseals, then a later frame is corrupt.
    mockSocket.readyState = 1
    mockSocket.onopen!()
    const serverSend = createRecordState({
      key: recordKey,
      ctxId: recordContextId,
      direction: 2,
      channel: 1,
    })
    mockSocket.onmessage!({
      data: serverSend.seal(new TextEncoder().encode(JSON.stringify({ type: 'cache_ready' }))),
    })
    expect(wsManager.status('pinned-server')).toBe('connected')
    mockSocket.onmessage!({ data: new Uint8Array([9, 9, 9, 9]) })

    await expectRedialAfter(1000, 3)
  })
})

// #734: a server has two addresses. Reserved documentation addresses only.
describe('WSClient – two addresses', () => {
  const LAN = 'https://192.0.2.10:8766'
  const PUBLIC = 'https://tb.example.com'

  it('never dials the publicUrl of an unpinned server (TB-M-03)', () => {
    wsClient.connect(LAN, 'key', { publicUrl: PUBLIC })
    mockSockets[0].onerror!()
    jest.advanceTimersByTime(60_000)

    expect(mockSockets.length).toBeGreaterThan(1)
    expect(new Set(mockSockets.map((s) => s.url))).toEqual(new Set(['wss://192.0.2.10:8766/ws?key=key']))
  })

  it('opens a pinned context on publicUrl only when the user address never answered /open', async () => {
    const pinned = { serverPublicKey: 'pinned-server-key', requireEncryption: true, publicUrl: PUBLIC }
    mockedOpenContextOnce
      .mockRejectedValueOnce(new OpenError('E2EE_TRANSIENT', 'unreachable', true))
      .mockResolvedValueOnce({
        ctxId: 'ctx',
        kind: 'ws',
        baseUrl: PUBLIC,
        expiresAt: Date.now() + 30_000,
        provisional: false,
        ticket: 'ticket',
        send: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 1, channel: 1 }),
        recv: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 2, channel: 1 }),
        destroy: jest.fn(),
      })

    wsManager.connect('pinned-two', LAN, 'long-term-api-key', pinned)
    await flushAsyncConnect()
    await flushAsyncConnect()

    expect(mockedOpenContextOnce.mock.calls.map(([args]) => [args.baseUrl, args.timeoutMs])).toEqual([
      [LAN, FIRST_ADDRESS_TIMEOUT_MS],
      [PUBLIC, undefined],
    ])
    expect(mockSocket.url).toBe('wss://tb.example.com/ws')
  })

  // The relay route arrives from `/api/info` after the socket is up. Learning
  // it must not cost a handshake; taking an address away must, because the
  // live socket may be on it.
  it('adopts an appended address without redialling, and redials when one is removed', async () => {
    const RELAY = 'https://relay.example.com/r/abcdefghijklmnopqrstuvwxyz012345'
    const pinned = { serverPublicKey: 'pinned-server-key', requireEncryption: true }
    const context = (baseUrl: string) => ({
      ctxId: 'ctx',
      kind: 'ws' as const,
      baseUrl,
      expiresAt: Date.now() + 30_000,
      provisional: false,
      ticket: 'ticket',
      send: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 1, channel: 1 }),
      recv: createRecordState({ key: recordKey, ctxId: recordContextId, direction: 2, channel: 1 }),
      destroy: jest.fn(),
    })
    mockedOpenContextOnce.mockResolvedValue(context(LAN))

    wsManager.connect('pinned-relay', LAN, 'long-term-api-key', pinned)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    wsManager.connect('pinned-relay', LAN, 'long-term-api-key', { ...pinned, relayUrl: RELAY })
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    wsManager.connect('pinned-relay', LAN, 'long-term-api-key', { ...pinned, relayUrl: RELAY, relayDisabled: true })
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(2)
    expect(mockedOpenContextOnce.mock.calls[1][0].baseUrl).toBe(LAN)
  })

  it('does not spend a second handshake on publicUrl after the user address answered 429', async () => {
    const pinned = { serverPublicKey: 'pinned-server-key', requireEncryption: true, publicUrl: PUBLIC }
    mockedOpenContextOnce.mockRejectedValueOnce(new OpenError('E2EE_TRANSIENT', 'busy'))

    wsManager.connect('pinned-busy', LAN, 'long-term-api-key', pinned)
    await flushAsyncConnect()

    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)
    expect(mockedOpenContextOnce.mock.calls[0][0].baseUrl).toBe(LAN)
  })

  it('redials after the 429 wait, not on the 1 s ladder', async () => {
    const pinned = { serverPublicKey: 'pinned-server-key', requireEncryption: true }
    mockedOpenContextOnce.mockRejectedValue(new OpenError('E2EE_TRANSIENT', 'wait', false, 30_000))

    wsManager.connect('pinned-429', LAN, 'long-term-api-key', pinned)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(29_999)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(1)
    await flushAsyncConnect()
    expect(mockedOpenContextOnce).toHaveBeenCalledTimes(2)
  })
})
