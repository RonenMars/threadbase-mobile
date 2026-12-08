/**
 * Revoking a device can also rotate the shared key (`?rotateApiKey=1`), because
 * a phone paired without encryption was handed that key and revoking its row
 * does not take it back. The server returns the new key only to a caller that
 * authenticated with the old one — this phone — and that caller is locked out
 * the moment the rotation lands unless it adopts the new key.
 */
import * as SecureStore from 'expo-secure-store'
import { revokeDevice } from '@/services/devices'
import { useServersStore } from '@/stores/servers'
import { wsManager } from '@/services/ws-client'
import type { ServerConfig } from '@/types/api'

const mockPost = jest.fn()
jest.mock('@/services/api-client', () => ({
  createApiForServer: () => ({ post: (...args: [string]) => mockPost(...args) }),
}))
jest.mock('@/services/ws-client', () => ({ wsManager: { connect: jest.fn() } }))

const SERVER: ServerConfig = {
  id: 's1',
  url: 'http://10.0.0.2:7071',
  apiKey: 'old-shared-key',
  isConnected: true,
  serverInfo: null,
  connectionError: null,
}

beforeEach(() => {
  jest.clearAllMocks()
  useServersStore.setState({ servers: { s1: SERVER }, activeServerIds: ['s1'] })
})

describe('revokeDevice', () => {
  it('asks the server to rotate the shared key only when told to', async () => {
    mockPost.mockResolvedValue({ ok: true, alreadyRevoked: false })

    await revokeDevice('s1', 'dev 1')
    await revokeDevice('s1', 'dev 1', true)

    expect(mockPost).toHaveBeenNthCalledWith(1, '/api/devices/dev%201/revoke')
    expect(mockPost).toHaveBeenNthCalledWith(2, '/api/devices/dev%201/revoke?rotateApiKey=1')
  })

  it('stores the rotated key and redials the socket with it when the server returns one', async () => {
    mockPost.mockResolvedValue({ ok: true, alreadyRevoked: false, apiKeyRotated: true, persisted: true, apiKey: 'new-shared-key' })

    const res = await revokeDevice('s1', 'dev-1', true)

    expect(res).toMatchObject({ apiKeyRotated: true, persisted: true })
    expect(useServersStore.getState().servers.s1.apiKey).toBe('new-shared-key')
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('threadbase_api_key_s1', 'new-shared-key')
    expect(wsManager.connect).toHaveBeenCalledWith('s1', SERVER.url, 'new-shared-key', expect.any(Object))
  })

  it('keeps the stored key when the server rotated but sent none (this phone uses its device token)', async () => {
    mockPost.mockResolvedValue({ ok: true, alreadyRevoked: false, apiKeyRotated: true, persisted: true })

    await revokeDevice('s1', 'dev-1', true)

    expect(useServersStore.getState().servers.s1.apiKey).toBe('old-shared-key')
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled()
    expect(wsManager.connect).not.toHaveBeenCalled()
  })
})
