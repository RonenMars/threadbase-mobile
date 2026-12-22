import { renderHook, act } from '@testing-library/react-native'
import { useTerminalStream } from '@/hooks/useTerminalStream'
import { createWrapper } from '@/test-utils'

type Handler = (msg: { type: string; sessionId?: string; data?: string; lines?: string[] }) => void
type StatusListener = (serverId: string, s: string) => void

const mockFocused = { current: true }

jest.mock('expo-router', () => {
  const React = require('react')
  return {
    useIsFocused: () => mockFocused.current,
    useFocusEffect: (cb: () => void | (() => void)) => {
      const focused = mockFocused.current
      React.useEffect(() => {
        if (!focused) return
        return cb()
      }, [cb, focused])
    },
  }
})

jest.mock('@/services/ws-client', () => {
  const handlers = new Map<string, Set<Handler>>()
  const statusListeners = new Set<StatusListener>()
  const send = jest.fn()
  const forceReconnect = jest.fn()
  const acquireSession = jest.fn()
  const releaseSession = jest.fn()
  const fakeClient = {
    send,
    status: () => 'connected',
    on: (type: string, h: Handler) => {
      if (!handlers.has(type)) handlers.set(type, new Set())
      handlers.get(type)!.add(h)
      return () => handlers.get(type)?.delete(h)
    },
  }
  return {
    wsManager: {
      getClient: () => fakeClient,
      forceReconnect,
      acquireSession,
      releaseSession,
      status: () => 'connected',
      onAnyStatusChange: (l: StatusListener) => {
        statusListeners.add(l)
        return () => statusListeners.delete(l)
      },
    },
    __wsTest: {
      send,
      forceReconnect,
      acquireSession,
      releaseSession,
      emit: (msg: { type: string; sessionId?: string; data?: string; lines?: string[] }) => {
        handlers.get(msg.type)?.forEach((h) => h(msg))
        handlers.get('*')?.forEach((h) => h(msg))
      },
      emitStatus: (sid: string, s: string) => {
        statusListeners.forEach((l) => l(sid, s))
      },
      reset: () => {
        handlers.clear()
        statusListeners.clear()
        send.mockClear()
        forceReconnect.mockClear()
        acquireSession.mockClear()
        releaseSession.mockClear()
      },
    },
  }
})

jest.mock('@/services/api-client', () => ({
  createApiForServer: () => ({ get: jest.fn().mockResolvedValue({ output: '' }) }),
  NotFoundError: class NotFoundError extends Error {},
}))

const { __wsTest } = jest.requireMock('@/services/ws-client') as {
  __wsTest: {
    send: jest.Mock
    forceReconnect: jest.Mock
    acquireSession: jest.Mock
    releaseSession: jest.Mock
    emit: (msg: { type: string; sessionId?: string; data?: string; lines?: string[] }) => void
    emitStatus: (serverId: string, s: string) => void
    reset: () => void
  }
}

const WS_SILENCE_TIMEOUT_MS = 45_000

beforeEach(() => {
  jest.useFakeTimers()
  mockFocused.current = true
  __wsTest.reset()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('useTerminalStream focus', () => {
  it('subscribes and acquires while focused', async () => {
    await renderHook(() => useTerminalStream('srv-1', 'sess-1'), { wrapper: createWrapper() })
    expect(__wsTest.send).toHaveBeenCalledWith({ type: 'subscribe_session', sessionId: 'sess-1' })
    expect(__wsTest.acquireSession).toHaveBeenCalledWith('srv-1', 'sess-1')
  })

  it('releases, stops the silence timer, and ignores reconnect subscribe while blurred', async () => {
    const hook = await renderHook(() => useTerminalStream('srv-1', 'sess-1'), {
      wrapper: createWrapper(),
    })
    __wsTest.send.mockClear()
    __wsTest.forceReconnect.mockClear()

    mockFocused.current = false
    await hook.rerender({})

    expect(__wsTest.releaseSession).toHaveBeenCalledWith('srv-1', 'sess-1')

    await act(() => jest.advanceTimersByTime(WS_SILENCE_TIMEOUT_MS))
    expect(__wsTest.forceReconnect).not.toHaveBeenCalled()

    await act(() => __wsTest.emitStatus('srv-1', 'connected'))
    expect(__wsTest.send).not.toHaveBeenCalledWith({ type: 'subscribe_session', sessionId: 'sess-1' })
  })

  it('resubscribes on focus and keeps the previous lines', async () => {
    const hook = await renderHook(() => useTerminalStream('srv-1', 'sess-1'), {
      wrapper: createWrapper(),
    })
    await act(() =>
      __wsTest.emit({ type: 'terminal_output', sessionId: 'sess-1', data: 'kept-line\n' }),
    )
    expect(hook.result.current.lines.join('\n')).toContain('kept-line')

    mockFocused.current = false
    await hook.rerender({})
    expect(hook.result.current.lines.join('\n')).toContain('kept-line')

    __wsTest.send.mockClear()
    mockFocused.current = true
    await hook.rerender({})

    expect(__wsTest.send).toHaveBeenCalledWith({ type: 'subscribe_session', sessionId: 'sess-1' })
    expect(hook.result.current.lines.join('\n')).toContain('kept-line')
  })
})
