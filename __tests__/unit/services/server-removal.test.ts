import { removeServerAndUnregisterPush } from '@/services/server-removal'

// The order of these two matters more than either on its own: the DELETE has to
// authenticate, and removeServer erases the credentials it would use.
const calls: string[] = []

jest.mock('@/services/push', () => ({
  unregisterPushToken: jest.fn(async () => {
    calls.push('unregister')
  }),
}))

const mockRemoveServer = jest.fn(async () => {
  calls.push('removeServer')
})

jest.mock('@/stores/servers', () => ({
  useServersStore: { getState: () => ({ removeServer: mockRemoveServer }) },
}))

jest.mock('@/services/ws-client', () => ({
  wsManager: {
    disconnect: jest.fn(() => {
      calls.push('disconnect')
    }),
  },
}))

beforeEach(() => {
  calls.length = 0
  jest.clearAllMocks()
})

describe('removeServerAndUnregisterPush', () => {
  it('unregisters the push token before the credentials it needs are erased', async () => {
    await removeServerAndUnregisterPush('srv_a')
    const { unregisterPushToken } = jest.requireMock('@/services/push')
    expect(unregisterPushToken).toHaveBeenCalledWith('srv_a')
    expect(mockRemoveServer).toHaveBeenCalledWith('srv_a')
    expect(calls.slice(0, 2)).toEqual(['unregister', 'removeServer'])
  })

  // A server's id comes from its URL, so re-pairing the same server finds the
  // old client. Left connected, it reports no new `connected` status, and the
  // capability probe that status triggers never runs.
  it('closes the socket of the removed server', async () => {
    await removeServerAndUnregisterPush('srv_a')
    const { wsManager } = jest.requireMock('@/services/ws-client')
    expect(wsManager.disconnect).toHaveBeenCalledWith('srv_a')
    expect(calls).toEqual(['unregister', 'removeServer', 'disconnect'])
  })

  it('still removes the server when the unregister rejects', async () => {
    const { unregisterPushToken } = jest.requireMock('@/services/push')
    ;(unregisterPushToken as jest.Mock).mockRejectedValueOnce(new Error('unreachable'))
    await expect(removeServerAndUnregisterPush('srv_a')).resolves.toBeUndefined()
    expect(mockRemoveServer).toHaveBeenCalledWith('srv_a')
  })
})
