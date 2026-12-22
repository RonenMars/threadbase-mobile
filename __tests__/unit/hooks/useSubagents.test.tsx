import React from 'react'
import { renderHook, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { applySubagentsChanged, useSubagents } from '@/hooks/useSubagents'
import { createWrapper } from '@/test-utils'
import { useServersStore } from '@/stores/servers'
import type { ServerConfig } from '@/types/api'

const mockGet = jest.fn()

jest.mock('@/services/api-client', () => ({
  createApiForServer: () => ({ get: (...a: unknown[]) => mockGet(...a) }),
}))

const child = (id: string, parent = 'p1', over: Record<string, unknown> = {}) => ({
  id,
  title: `t-${id}`,
  projectPath: '/p',
  messageCount: 2,
  lastActivity: '2026-10-24T10:00:00Z',
  isSubagent: true,
  parentConversationId: parent,
  ...over,
})

beforeEach(() => mockGet.mockReset())

describe('useSubagents', () => {
  it('does not request anything until enabled', () => {
    renderHook(() => useSubagents('s1', 'p1', { enabled: false }), { wrapper: createWrapper() })
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('requests ?parent= with limit 50 and returns the children, with or without the optional fields', async () => {
    mockGet.mockResolvedValue({
      conversations: [child('a', 'p1', { subagentActive: true, subagentType: 'Explore' }), child('b')],
      hasMore: false,
      offset: 0,
      total: 2,
    })
    const { result } = await renderHook(() => useSubagents('s1', 'p1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    expect(mockGet.mock.calls[0][0]).toBe('/api/conversations?parent=p1&limit=50&offset=0')
    expect(result.current.unsupported).toBe(false)
    expect(result.current.items[0].subagentType).toBe('Explore')
    expect(result.current.items[1].subagentType).toBeUndefined()
  })

  it('paginates by the number of rows already fetched', async () => {
    mockGet
      .mockResolvedValueOnce({ conversations: [child('a'), child('b')], hasMore: true, offset: 0, total: 3 })
      .mockResolvedValueOnce({ conversations: [child('c')], hasMore: false, offset: 2, total: 3 })
    const { result } = await renderHook(() => useSubagents('s1', 'p1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.hasNextPage).toBe(true))
    await result.current.fetchNextPage()
    await waitFor(() => expect(result.current.items).toHaveLength(3))
    expect(mockGet.mock.calls[1][0]).toBe('/api/conversations?parent=p1&limit=50&offset=2')
  })

  it('reports unsupported and renders no rows when an older streamer ignores parent=', async () => {
    mockGet.mockResolvedValue({
      conversations: [
        { id: 'x', title: 'Unrelated', projectPath: '/p', messageCount: 1, lastActivity: '' },
        child('y', 'someone-else'),
      ],
      hasMore: true,
      offset: 0,
      total: 99,
    })
    const { result } = await renderHook(() => useSubagents('s1', 'p1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.unsupported).toBe(true))
    expect(result.current.items).toEqual([])
    expect(result.current.hasNextPage).toBe(false)
  })
})

describe('useSubagents polling', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('refetches every 5s while a child is active and stops once none is', async () => {
    mockGet
      .mockResolvedValueOnce({ conversations: [child('a', 'p1', { subagentActive: true })], hasMore: false })
      .mockResolvedValueOnce({ conversations: [child('a', 'p1', { subagentActive: false })], hasMore: false })
    const { result } = await renderHook(() => useSubagents('s1', 'p1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(mockGet).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(5000)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
    await jest.advanceTimersByTimeAsync(20000)
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('stops the running-child poll while disabled and keeps the loaded rows', async () => {
    mockGet.mockResolvedValue({ conversations: [child('a', 'p1', { subagentActive: true })], hasMore: false })
    const { result, rerender } = await renderHook(
      ({ enabled }: { enabled: boolean }) => useSubagents('s1', 'p1', { enabled }),
      { wrapper: createWrapper(), initialProps: { enabled: true } },
    )
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    expect(mockGet).toHaveBeenCalledTimes(1)

    await rerender({ enabled: false })
    await jest.advanceTimersByTimeAsync(20_000)
    expect(mockGet).toHaveBeenCalledTimes(1)
    expect(result.current.items).toHaveLength(1)
  })

  it('does not poll when no child is active', async () => {
    mockGet.mockResolvedValue({ conversations: [child('a')], hasMore: false })
    const { result } = await renderHook(() => useSubagents('s1', 'p1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    await jest.advanceTimersByTimeAsync(20000)
    expect(mockGet).toHaveBeenCalledTimes(1)
  })

  it('polls every 30s on a server that pushes when a child stops, and shows the stop from the frame', async () => {
    const before = useServersStore.getState().servers
    useServersStore.setState({
      servers: {
        s1: { id: 's1', serverInfo: { version: '1', machineName: 'm', platform: 'darwin', activeSessions: 0, subagentsActive: true } } as ServerConfig,
      },
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    try {
      mockGet.mockResolvedValue({ conversations: [child('a', 'p1', { subagentActive: true })], hasMore: false })
      const { result } = await renderHook(() => useSubagents('s1', 'p1'), {
        wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
      })
      await waitFor(() => expect(result.current.items).toHaveLength(1))
      await jest.advanceTimersByTimeAsync(25_000)
      expect(mockGet).toHaveBeenCalledTimes(1)
      await jest.advanceTimersByTimeAsync(6000)
      expect(mockGet).toHaveBeenCalledTimes(2)

      // The finish arrives as a frame with an unchanged total.
      mockGet.mockResolvedValue({ conversations: [child('a', 'p1', { subagentActive: false })], hasMore: false })
      applySubagentsChanged(qc, 's1', 'p1', 1)
      await jest.advanceTimersByTimeAsync(1000)
      expect(result.current.items[0].subagentActive).toBe(false)
    } finally {
      useServersStore.setState({ servers: before })
    }
  })
})
