import React, { type ReactNode } from 'react'
import { renderHook, act } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useConversationStream } from '@/hooks/useConversationStream'

type ClientHandler = (msg: { type: string; sessionId: string; line: string }) => void

const mockFocused = { current: true }

jest.mock('expo-router', () => {
  const ReactActual = require('react')
  return {
    useIsFocused: () => mockFocused.current,
    useFocusEffect: (cb: () => void | (() => void)) => {
      const focused = mockFocused.current
      ReactActual.useEffect(() => {
        if (!focused) return
        return cb()
      }, [cb, focused])
    },
  }
})

jest.mock('@/services/ws-client', () => {
  const clientListeners = new Map<string, Set<ClientHandler>>()
  const acquireSession = jest.fn()
  const releaseSession = jest.fn()
  return {
    wsManager: {
      getClient: () => ({
        on: (type: string, handler: ClientHandler) => {
          if (!clientListeners.has(type)) clientListeners.set(type, new Set())
          clientListeners.get(type)!.add(handler)
          return () => clientListeners.get(type)!.delete(handler)
        },
      }),
      acquireSession,
      releaseSession,
      onAnyStatusChange: () => () => {},
    },
    __wsTest: {
      acquireSession,
      releaseSession,
      emit: (type: string, msg: { type: string; sessionId: string; line: string }) => {
        clientListeners.get(type)?.forEach((l) => l(msg))
      },
      reset: () => {
        clientListeners.clear()
        acquireSession.mockClear()
        releaseSession.mockClear()
      },
    },
  }
})

const { __wsTest } = jest.requireMock('@/services/ws-client') as {
  __wsTest: {
    acquireSession: jest.Mock
    releaseSession: jest.Mock
    emit: (type: string, msg: { type: string; sessionId: string; line: string }) => void
    reset: () => void
  }
}

function userLine(uuid: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    timestamp: '2026-07-12T00:00:00.000Z',
    message: { role: 'user', content: text },
  })
}

async function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return renderHook(() => useConversationStream('srv-1', 'sess-1', 'conv-1'), { wrapper })
}

beforeEach(() => {
  mockFocused.current = true
  __wsTest.reset()
})

describe('useConversationStream focus', () => {
  it('keeps live messages across blur and ignores frames until focused again', async () => {
    const hook = await setup()
    await act(() =>
      __wsTest.emit('conversation_event', {
        type: 'conversation_event',
        sessionId: 'sess-1',
        line: userLine('u-1', 'before blur'),
      }),
    )
    expect(hook.result.current.liveMessages).toHaveLength(1)

    mockFocused.current = false
    await hook.rerender({})
    expect(__wsTest.releaseSession).toHaveBeenCalledWith('srv-1', 'sess-1')
    expect(hook.result.current.liveMessages.map((m) => m.content)).toEqual([
      [{ type: 'text', text: 'before blur' }],
    ])

    await act(() =>
      __wsTest.emit('conversation_event', {
        type: 'conversation_event',
        sessionId: 'sess-1',
        line: userLine('u-2', 'while blurred'),
      }),
    )
    expect(hook.result.current.liveMessages).toHaveLength(1)

    mockFocused.current = true
    await hook.rerender({})
    expect(hook.result.current.liveMessages.map((m) => m.content)).toEqual([
      [{ type: 'text', text: 'before blur' }],
    ])
    expect(__wsTest.acquireSession).toHaveBeenCalledWith('srv-1', 'sess-1')
  })
})
