import React from 'react'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useSessionActions } from '@/hooks/useSessionActions'
import { NetworkError } from '@/services/api-client'

// The real cancelRun runs on a fake fetch, so the route it calls is pinned too.
jest.mock('@/stores/servers', () => ({
  useServersStore: { getState: () => ({ getServer: () => ({ id: 'srv1', url: 'http://srv1', apiKey: 'k' }) }) },
}))

const fetchMock = jest.fn()

async function setup() {
  const qc = new QueryClient()
  const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  const { result } = await renderHook(() => useSessionActions('srv1', 'sess1'), { wrapper })
  return { result, invalidateSpy }
}

const reply = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('cancelRun', () => {
  const realFetch = global.fetch
  beforeEach(() => {
    fetchMock.mockReset()
    global.fetch = fetchMock
  })
  afterEach(() => {
    global.fetch = realFetch
  })

  it('posts to /cancel, not /stop, and reads the session again', async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true }))
    const { result, invalidateSpy } = await setup()
    await act(async () => result.current.cancelRun.mutate())
    await waitFor(() => expect(result.current.cancelRun.isSuccess).toBe(true))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://srv1/api/sessions/sess1/cancel')
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['session', 'srv1', 'sess1'] })
  })

  it('surfaces a refusal with its code after a single request', async () => {
    fetchMock.mockResolvedValue(reply(409, { error: 'This worker cannot stop a run', code: 'RUN_STOP_UNSUPPORTED' }))
    const { result } = await setup()
    await act(async () => result.current.cancelRun.mutate())
    await waitFor(() => expect(result.current.cancelRun.isError).toBe(true))
    expect((result.current.cancelRun.error as NetworkError).code).toBe('RUN_STOP_UNSUPPORTED')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
