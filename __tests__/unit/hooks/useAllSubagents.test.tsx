import React from 'react'
import { renderHook, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAllSubagents } from '@/hooks/useAllSubagents'
import { applySubagentsChanged } from '@/hooks/useSubagents'
import { createWrapper } from '@/test-utils'
import { useServersStore } from '@/stores/servers'
import type { ServerConfig } from '@/types/api'

const mockGet = jest.fn()

jest.mock('@/services/api-client', () => ({
  createApiForServer: (serverId: string) => ({
    get: (path: string, opts: { signal?: AbortSignal }) => mockGet(path, opts, serverId),
  }),
}))

const child = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `t-${id}`,
  projectPath: '/p',
  messageCount: 2,
  lastActivity: '2026-10-24T10:00:00Z',
  isSubagent: true,
  parentConversationId: 'p1',
  ...over,
})

beforeEach(() => {
  mockGet.mockReset()
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

describe('useAllSubagents polling', () => {
  it('refetches every 5s while a row is active and slows down once none is', async () => {
    mockGet
      .mockResolvedValueOnce({ conversations: [child('a', { subagentActive: true })] })
      .mockResolvedValue({ conversations: [child('a', { subagentActive: false })] })
    const { result } = await renderHook(() => useAllSubagents(['s1']), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(mockGet).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(5000)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    await jest.advanceTimersByTimeAsync(20000)
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('keeps polling slowly when no row is active, so the next wave shows up', async () => {
    mockGet.mockResolvedValue({ conversations: [child('a')] })
    const { result } = await renderHook(() => useAllSubagents(['s1']), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await jest.advanceTimersByTimeAsync(20000)
    expect(mockGet).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(10000)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })
})

const FIVE_MINUTES = 5 * 60_000
const requests = () => mockGet.mock.calls.map((c) => c[2])

async function renderBoards(initial: { enabled: boolean } = { enabled: true }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  const hook = await renderHook((opts: { enabled: boolean }) => useAllSubagents(['s1', 's2'], opts), {
    wrapper,
    initialProps: initial,
  })
  return { qc, ...hook }
}

describe('useAllSubagents while covered', () => {
  beforeEach(() => mockGet.mockResolvedValue({ conversations: [child('a', { subagentActive: true })] }))

  it('makes no request while covered, then one per server when shown again', async () => {
    const { result, rerender } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    mockGet.mockClear()

    await rerender({ enabled: false })
    await jest.advanceTimersByTimeAsync(FIVE_MINUTES)
    expect(requests()).toEqual([])
    expect(result.current.items).toHaveLength(2)
    expect(result.current.isLoading).toBe(false)

    await rerender({ enabled: true })
    await jest.advanceTimersByTimeAsync(1000)
    expect(requests().sort()).toEqual(['s1', 's2'])

    // No frame ever arrived, as on an older streamer: the poll picks up again.
    await jest.advanceTimersByTimeAsync(5000)
    expect(requests()).toHaveLength(4)
  })

  it('reports loading, not an empty board, when covered before its first load', async () => {
    const { result } = await renderBoards({ enabled: false })
    await jest.advanceTimersByTimeAsync(1000)
    expect(requests()).toEqual([])
    expect(result.current.isLoading).toBe(true)
  })
})

describe('useAllSubagents on a subagents_changed frame', () => {
  beforeEach(() => mockGet.mockResolvedValue({ conversations: [child('a')] }))

  it('shows the new sub-agent from the frame, refetching that server only', async () => {
    const { qc, result } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    mockGet.mockClear()
    mockGet.mockResolvedValue({ conversations: [child('a'), child('b')] })

    applySubagentsChanged(qc, 's1', 'p1', 2)
    await jest.advanceTimersByTimeAsync(2000)
    expect(requests()).toEqual(['s1'])
    expect(result.current.items.map((i) => `${i.serverId}:${i.conversation.id}`)).toEqual(['s1:a', 's1:b', 's2:a'])
  })

  it('makes no request for a frame that lands while covered, and one per server on return', async () => {
    const { qc, result, rerender } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    await rerender({ enabled: false })
    mockGet.mockClear()

    applySubagentsChanged(qc, 's1', 'p1', 2)
    await jest.advanceTimersByTimeAsync(FIVE_MINUTES)
    expect(requests()).toEqual([])

    await rerender({ enabled: true })
    await jest.advanceTimersByTimeAsync(2000)
    expect(requests().sort()).toEqual(['s1', 's2'])
  })

  it('folds a burst of frames from several parents into one request per server', async () => {
    const { qc, result } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    mockGet.mockClear()

    for (let i = 0; i < 10; i++) {
      applySubagentsChanged(qc, 's1', `p${i}`, 1)
      applySubagentsChanged(qc, 's2', `p${i}`, 1)
      await jest.advanceTimersByTimeAsync(50)
    }
    await jest.advanceTimersByTimeAsync(2000)
    expect(requests().sort()).toEqual(['s1', 's2'])
  })

  it('lets a request in flight finish, then fetches once more for the change it may have missed', async () => {
    const { qc, result } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    mockGet.mockClear()
    mockGet.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ conversations: [child('a')] }), 3000)),
    )

    void qc.refetchQueries({ queryKey: ['subagents-board', 's1'] })
    await jest.advanceTimersByTimeAsync(100)
    applySubagentsChanged(qc, 's1', 'p1', 2)
    await jest.advanceTimersByTimeAsync(2500)
    expect(requests()).toEqual(['s1'])
    expect(mockGet.mock.calls[0][1].signal.aborted).toBe(false)

    await jest.advanceTimersByTimeAsync(5000)
    expect(requests()).toEqual(['s1', 's1'])
  })
})

describe('useAllSubagents on a server that pushes when a sub-agent stops', () => {
  const server = (id: string, subagentsActive?: boolean) =>
    ({ id, serverInfo: { version: '1', machineName: 'm', platform: 'darwin', activeSessions: 0, subagentsActive } }) as ServerConfig
  const before = useServersStore.getState().servers
  afterEach(() => useServersStore.setState({ servers: before }))

  it('polls it every 30s while a row is active, and an older server on the same board every 5s', async () => {
    useServersStore.setState({
      servers: {
        s1: server('s1', true),
        s2: server('s2'),
      },
    })
    mockGet.mockResolvedValue({ conversations: [child('a', { subagentActive: true })] })
    const { qc, result } = await renderBoards()
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    mockGet.mockClear()

    await jest.advanceTimersByTimeAsync(25_500)
    expect(requests()).toEqual(['s2', 's2', 's2', 's2', 's2'])
    await jest.advanceTimersByTimeAsync(5000)
    expect(requests().filter((s) => s === 's1')).toHaveLength(1)

    // The finish arrives as a frame with an unchanged total.
    mockGet.mockResolvedValue({ conversations: [child('a', { subagentActive: false })] })
    applySubagentsChanged(qc, 's1', 'p1', 1)
    await jest.advanceTimersByTimeAsync(1000)
    expect(result.current.items.find((i) => i.serverId === 's1')?.conversation.subagentActive).toBe(false)
  })
})
