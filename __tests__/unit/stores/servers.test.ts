import {
  parsePersistedServers,
  serverConfigFromPersisted,
  useServersStore,
} from '@/stores/servers'
import { serverIdFromUrl } from '@/types/api'
import {
  openContext,
  _openRefusalCount,
  _resetOpenRefusalsForTests,
} from '@/services/e2ee/context'
// Read through the app's own module, never `expo-secure-store` directly: Metro
// swaps this one for a localStorage shim on web, so it is the boundary the app
// actually uses. The mock below stands in for whatever it re-exports.
import * as authedFetchModule from '@/services/authed-fetch'
import * as restSession from '@/services/e2ee/rest-session'
import * as SecureStore from '@/services/secure-store'
import { loadOrCreateDeviceStaticKey } from '@/services/e2ee/device-key'

// Mock SecureStore so tests don't hit the keychain
jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  getItemAsync: jest.fn().mockResolvedValue(null),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}))

const setItemAsync = SecureStore.setItemAsync as jest.MockedFunction<typeof SecureStore.setItemAsync>
const deleteItemAsync = SecureStore.deleteItemAsync as jest.MockedFunction<
  typeof SecureStore.deleteItemAsync
>

// Mock fetch for refreshServerInfo
const mockFetch = jest.fn()
global.fetch = mockFetch

function seedServer(overrides: Partial<import('@/types/api').ServerConfig> = {}) {
  const server = {
    id: 'srv_test1',
    url: 'http://192.168.1.10:7070',
    apiKey: 'key-abc',
    isConnected: false,
    serverInfo: null,
    connectionError: null,
    ...overrides,
  }
  useServersStore.setState({
    servers: { [server.id]: server },
    activeServerIds: [server.id],
    displayedServerIds: [server.id],
    isLoading: false,
  })
  return server
}

beforeEach(() => {
  useServersStore.setState({
    servers: {},
    activeServerIds: [],
    displayedServerIds: [],
    isLoading: false,
    cacheAlert: {},
    hostPressure: {},
  })
  jest.clearAllMocks()
})

// ── addServer duplicate detection ──────────────────────────────────────────

describe('addServer – duplicate detection', () => {
  it('returns duplicate error when URL and API key both match an existing server', async () => {
    seedServer()
    const result = await useServersStore.getState().addServer(
      'http://192.168.1.10:7070',
      'key-abc',
    )
    expect(result).toEqual({ error: 'duplicate' })
  })

  it('returns duplicate error when the URL already exists, even with a different API key', async () => {
    seedServer()
    const result = await useServersStore.getState().addServer(
      'http://192.168.1.10:7070/',
      'key-different',
    )
    expect(result).toEqual({ error: 'duplicate' })
    expect(useServersStore.getState().servers.srv_test1.apiKey).toBe('key-abc')
  })

  it('allows same API key with different URL', async () => {
    seedServer()
    const result = await useServersStore.getState().addServer(
      'http://192.168.1.99:7070',
      'key-abc',
    )
    expect(result).not.toEqual({ error: 'duplicate' })
  })

  it('returns server ID string on success', async () => {
    const result = await useServersStore.getState().addServer(
      'http://192.168.1.10:7070',
      'key-abc',
    )
    expect(typeof result).toBe('string')
    expect((result as string).startsWith('srv_')).toBe(true)
  })
})

// ── refreshServerInfo ──────────────────────────────────────────────────────

describe('refreshServerInfo', () => {
  it('updates serverInfo and clears connectionError on success', async () => {
    const server = seedServer({ connectionError: 'previous error' })
    const info = { version: '1.4.2', machineName: 'mac-pro', platform: 'macOS', activeSessions: 0 }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => info,
    })

    await useServersStore.getState().refreshServerInfo(server.id)

    const updated = useServersStore.getState().servers[server.id]
    expect(updated.serverInfo).toEqual(info)
    expect(updated.connectionError).toBeNull()
  })

  describe('relay route', () => {
    const RELAY = 'https://relay.example.com/r/abcdefghijklmnopqrstuvwxyz012345'
    const info = { version: '1.4.2', machineName: 'mac-pro', platform: 'macOS', relayUrl: RELAY }
    const pinned = { serverPublicKey: 'A'.repeat(43), requireEncryption: true }
    const answer = (body: object) =>
      jest.spyOn(authedFetchModule, 'authedFetch').mockResolvedValue(new Response(JSON.stringify(body)))

    afterEach(() => jest.restoreAllMocks())

    it('adopts the route a pinned server reports, and forgets it when the server stops reporting one', async () => {
      const server = seedServer(pinned)
      answer(info)
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(useServersStore.getState().servers[server.id].relayUrl).toBe(RELAY)

      answer({ ...info, relayUrl: undefined })
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(useServersStore.getState().servers[server.id].relayUrl).toBeUndefined()
    })

    // An unpinned server's `/api/info` is not sealed, so anyone on the path
    // could have written this address.
    it('ignores the route from a server that is not pinned', async () => {
      const server = seedServer()
      answer(info)
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(useServersStore.getState().servers[server.id].relayUrl).toBeUndefined()
    })

    it.each([
      42,
      'https://user:pw@relay.example.com/r/abcdefghijklmnopqrstuvwxyz012345',
      'https://relay.example.com/r/abcdefghijklmnopqrstuvwxyz012345?x=1',
      'https://relay.example.com/somewhere/else',
      'ftp://relay.example.com/r/abcdefghijklmnopqrstuvwxyz012345',
    ])('ignores a route that is not a bare relay route: %s', async (relayUrl) => {
      const server = seedServer(pinned)
      answer({ ...info, relayUrl })
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(useServersStore.getState().servers[server.id].relayUrl).toBeUndefined()
    })

    // The reply was requested while the server was unpinned, so it travelled
    // in the clear; a pairing that completes before it lands must not launder it.
    it('ignores a route whose reply was requested before the server was pinned', async () => {
      const server = seedServer()
      jest.spyOn(authedFetchModule, 'authedFetch').mockImplementation(async () => {
        useServersStore.setState((state) => ({
          servers: { ...state.servers, [server.id]: { ...state.servers[server.id], ...pinned } },
        }))
        return new Response(JSON.stringify(info))
      })
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(useServersStore.getState().servers[server.id].relayUrl).toBeUndefined()
    })

    it('drops the REST context when the relay is turned off, or the route goes away', async () => {
      const drop = jest.spyOn(restSession, 'invalidateRestContext')
      const server = seedServer({ ...pinned, relayUrl: RELAY })

      useServersStore.getState().setRelayDisabled(server.id, true)
      expect(drop).toHaveBeenCalledTimes(1)

      answer(info)
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(drop).toHaveBeenCalledTimes(1)

      answer({ ...info, relayUrl: undefined })
      await useServersStore.getState().refreshServerInfo(server.id)
      expect(drop).toHaveBeenCalledTimes(2)
    })
  })

  it('sets connectionError and clears serverInfo on fetch failure', async () => {
    const server = seedServer({ serverInfo: { version: '1.0', machineName: 'old', platform: 'macOS', activeSessions: 0 } })
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))

    await useServersStore.getState().refreshServerInfo(server.id)

    const updated = useServersStore.getState().servers[server.id]
    expect(updated.serverInfo).toBeNull()
    expect(updated.connectionError).toContain('ECONNREFUSED')
  })

  it('sets connectionError on non-ok HTTP response', async () => {
    const server = seedServer()
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401 })

    await useServersStore.getState().refreshServerInfo(server.id)

    const updated = useServersStore.getState().servers[server.id]
    expect(updated.connectionError).toBeTruthy()
  })

  it('does nothing if serverId does not exist', async () => {
    await expect(
      useServersStore.getState().refreshServerInfo('nonexistent')
    ).resolves.not.toThrow()
  })

  // A silent refresh runs off a socket that just connected, so the server is
  // reachable by definition and a failed probe is transient. Blanking the
  // capabilities would hide features that work — and raise a connection error
  // against a live socket.
  it('keeps the last known capabilities when a silent refresh fails', async () => {
    const known = { version: '1.82.0', machineName: 'mac', platform: 'macOS', activeSessions: 0, rawKeys: true } as const
    const server = seedServer({ serverInfo: { ...known } })
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))

    await useServersStore.getState().refreshServerInfo(server.id, { silent: true })

    const updated = useServersStore.getState().servers[server.id]
    expect(updated.serverInfo).toEqual(known)
    expect(updated.connectionError).toBeNull()
  })

  it('keeps them on a non-ok response too', async () => {
    const known = { version: '1.82.0', machineName: 'mac', platform: 'macOS', activeSessions: 0 } as const
    const server = seedServer({ serverInfo: { ...known } })
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503 })

    await useServersStore.getState().refreshServerInfo(server.id, { silent: true })

    expect(useServersStore.getState().servers[server.id].serverInfo).toEqual(known)
  })

  // The point of the whole change: a capability the streamer gained after
  // pairing has to replace the stale copy, or the app keeps telling the user
  // to update a server that is already newer than it knows.
  it('adopts a capability the server gained since pairing', async () => {
    const server = seedServer({
      serverInfo: { version: '1.70.0', machineName: 'mac', platform: 'macOS', activeSessions: 0 },
    })
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        version: '1.82.0',
        machineName: 'mac',
        platform: 'macOS',
        activeSessions: 0,
        rawKeys: true,
      }),
    })

    await useServersStore.getState().refreshServerInfo(server.id, { silent: true })

    expect(useServersStore.getState().servers[server.id].serverInfo?.rawKeys).toBe(true)
  })

  it('still reports a failure when a person asked for the refresh', async () => {
    const server = seedServer({
      serverInfo: { version: '1.82.0', machineName: 'mac', platform: 'macOS', activeSessions: 0 },
    })
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))

    await useServersStore.getState().refreshServerInfo(server.id)

    const updated = useServersStore.getState().servers[server.id]
    expect(updated.serverInfo).toBeNull()
    expect(updated.connectionError).toContain('ECONNREFUSED')
  })
})

// ── editServer ────────────────────────────────────────────────────────────

describe('editServer', () => {
  it('updates label without changing ID when URL is unchanged', async () => {
    const server = seedServer()
    await useServersStore.getState().editServer(server.id, {
      url: server.url,
      apiKey: server.apiKey,
      label: 'New Label',
    })
    const state = useServersStore.getState()
    expect(state.servers[server.id].label).toBe('New Label')
    expect(state.activeServerIds).toEqual([server.id])
  })

  it('replaces server entry at same position when URL changes', async () => {
    seedServer()
    // add a second server so we can verify position preservation
    useServersStore.setState((s) => {
      const second = { id: 'srv_second', url: 'http://other:7070', apiKey: 'k2', isConnected: false, serverInfo: null, connectionError: null }
      return {
        servers: { ...s.servers, srv_second: second },
        activeServerIds: [...s.activeServerIds, 'srv_second'],
        displayedServerIds: [...s.displayedServerIds, 'srv_second'],
      }
    })

    await useServersStore.getState().editServer('srv_test1', {
      url: 'http://192.168.1.99:7070',
      apiKey: 'key-abc',
      label: 'Renamed',
    })

    const state = useServersStore.getState()
    const newId = Object.keys(state.servers).find((id) => state.servers[id].url === 'http://192.168.1.99:7070')
    expect(newId).toBeTruthy()
    expect(state.activeServerIds[0]).toBe(newId) // same position (index 0)
    expect(state.activeServerIds).not.toContain('srv_test1')
  })

  it('returns duplicate error when new URL+key matches another server', async () => {
    seedServer()
    useServersStore.setState((s) => {
      const second = { id: 'srv_second', url: 'http://other:7070', apiKey: 'k2', isConnected: false, serverInfo: null, connectionError: null }
      return {
        servers: { ...s.servers, srv_second: second },
        activeServerIds: [...s.activeServerIds, 'srv_second'],
        displayedServerIds: [...s.displayedServerIds, 'srv_second'],
      }
    })

    const result = await useServersStore.getState().editServer('srv_test1', {
      url: 'http://other:7070',
      apiKey: 'k2',
      label: '',
    })
    expect(result).toEqual({ error: 'duplicate' })
  })

  it('returns duplicate error when the new URL matches another server with a different key', async () => {
    seedServer()
    useServersStore.setState((s) => {
      const second = { id: 'srv_second', url: 'http://other:7070', apiKey: 'k2', isConnected: false, serverInfo: null, connectionError: null }
      return {
        servers: { ...s.servers, srv_second: second },
        activeServerIds: [...s.activeServerIds, 'srv_second'],
        displayedServerIds: [...s.displayedServerIds, 'srv_second'],
      }
    })

    const result = await useServersStore.getState().editServer('srv_test1', {
      url: 'http://other:7070',
      apiKey: 'different-key',
      label: '',
    })
    expect(result).toEqual({ error: 'duplicate' })
  })
})

// ── reorderServers ─────────────────────────────────────────────────────────

describe('reorderServers', () => {
  function seedTwoServers() {
    const a = { id: 'srv_a', url: 'http://a.local:7070', apiKey: 'key-a', isConnected: false, serverInfo: null, connectionError: null }
    const b = { id: 'srv_b', url: 'http://b.local:7070', apiKey: 'key-b', isConnected: false, serverInfo: null, connectionError: null }
    useServersStore.setState({
      servers: { srv_a: a, srv_b: b },
      activeServerIds: ['srv_a', 'srv_b'],
      displayedServerIds: ['srv_a', 'srv_b'],
      isLoading: false,
    })
  }

  it('reorders activeServerIds to the provided order', () => {
    seedTwoServers()
    useServersStore.getState().reorderServers(['srv_b', 'srv_a'])
    expect(useServersStore.getState().activeServerIds).toEqual(['srv_b', 'srv_a'])
  })

  it('does not change displayedServerIds membership', () => {
    seedTwoServers()
    useServersStore.getState().reorderServers(['srv_b', 'srv_a'])
    const { displayedServerIds } = useServersStore.getState()
    expect(displayedServerIds).toEqual(['srv_a', 'srv_b'])
  })

  it('swallows a locked-keychain write and replays it on foreground', async () => {
    const { AppState } = require('react-native')
    const handlers: ((s: string) => void)[] = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, h: (s: string) => void) => {
      handlers.push(h)
      return { remove: jest.fn() }
    }) as typeof AppState.addEventListener)
    setItemAsync.mockRejectedValueOnce(new Error('KeyChainException: User interaction is not allowed.'))
    seedTwoServers()
    useServersStore.getState().reorderServers(['srv_b', 'srv_a'])
    await new Promise((r) => setImmediate(r))
    setItemAsync.mockClear()
    handlers.forEach((h) => h('active'))
    await new Promise((r) => setImmediate(r))
    expect(setItemAsync).toHaveBeenCalledWith('threadbase_servers', expect.stringContaining('"srv_b"'))
  })

  it('drops repeated and unknown ids so per-server fetches do not fan out', () => {
    seedTwoServers()
    useServersStore.getState().reorderServers(['srv_b', 'srv_b', 'srv_a', 'srv_gone', 'srv_a'])
    expect(useServersStore.getState().activeServerIds).toEqual(['srv_b', 'srv_a'])
  })

  it('calls persistServerList (SecureStore.setItemAsync)', () => {
    const SecureStore = require('expo-secure-store')
    seedTwoServers()
    useServersStore.getState().reorderServers(['srv_b', 'srv_a'])
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'threadbase_servers',
      expect.stringContaining('"srv_b"'),
    )
  })
})

// ── cacheAlert ──────────────────────────────────────────────────────────────

describe('setCacheAlert / clearCacheAlert', () => {
  const alert = {
    fingerprint: 'fp1',
    severity: 'high' as const,
    detectedAt: '2026-07-18T00:00:00.000Z',
    missingCount: 3,
    totalRows: 10,
  }

  it('setCacheAlert stores the alert wholesale', () => {
    const server = seedServer()
    useServersStore.getState().setCacheAlert(server.id, alert)
    expect(useServersStore.getState().cacheAlert[server.id]).toEqual(alert)
  })

  it('setCacheAlert replaces a previous alert for the same server', () => {
    const server = seedServer()
    useServersStore.getState().setCacheAlert(server.id, alert)
    const updated = { ...alert, fingerprint: 'fp2', missingCount: 5 }
    useServersStore.getState().setCacheAlert(server.id, updated)
    expect(useServersStore.getState().cacheAlert[server.id]).toEqual(updated)
  })

  it('clearCacheAlert clears when the fingerprint matches', () => {
    const server = seedServer()
    useServersStore.getState().setCacheAlert(server.id, alert)
    useServersStore.getState().clearCacheAlert(server.id, 'fp1')
    expect(useServersStore.getState().cacheAlert[server.id]).toBeNull()
  })

  it('clearCacheAlert is a no-op when the fingerprint does not match (stale resolve racing a newer alert)', () => {
    const server = seedServer()
    const newerAlert = { ...alert, fingerprint: 'fp2' }
    useServersStore.getState().setCacheAlert(server.id, newerAlert)
    useServersStore.getState().clearCacheAlert(server.id, 'fp1')
    expect(useServersStore.getState().cacheAlert[server.id]).toEqual(newerAlert)
  })

  it('clearCacheAlert is a no-op when there is no pending alert', () => {
    const server = seedServer()
    expect(() => useServersStore.getState().clearCacheAlert(server.id, 'fp1')).not.toThrow()
    expect(useServersStore.getState().cacheAlert[server.id]).toBeUndefined()
  })

  it('setConnected(false) clears the alert for a disconnected server', () => {
    const server = seedServer({ isConnected: true })
    useServersStore.getState().setCacheAlert(server.id, alert)
    useServersStore.getState().setConnected(server.id, false)
    expect(useServersStore.getState().cacheAlert[server.id]).toBeNull()
  })

  it('setConnected(true) does not touch an existing alert', () => {
    const server = seedServer({ isConnected: false })
    useServersStore.getState().setCacheAlert(server.id, alert)
    useServersStore.getState().setConnected(server.id, true)
    expect(useServersStore.getState().cacheAlert[server.id]).toEqual(alert)
  })
})

describe('setHostPressure / clearHostPressure', () => {
  const pressure = {
    level: 'elevated' as const,
    reasons: ['memory' as const, 'load' as const],
    liveAgents: 3,
    updatedAt: '2026-08-18T00:00:00.000Z',
  }

  it('setHostPressure stores the pressure wholesale', () => {
    const server = seedServer()
    useServersStore.getState().setHostPressure(server.id, pressure)
    expect(useServersStore.getState().hostPressure[server.id]).toEqual(pressure)
  })

  it('setHostPressure replaces a previous value for the same server', () => {
    const server = seedServer()
    useServersStore.getState().setHostPressure(server.id, pressure)
    const updated = { ...pressure, level: 'critical' as const, liveAgents: 8 }
    useServersStore.getState().setHostPressure(server.id, updated)
    expect(useServersStore.getState().hostPressure[server.id]).toEqual(updated)
  })

  it('clearHostPressure clears the pending pressure', () => {
    const server = seedServer()
    useServersStore.getState().setHostPressure(server.id, pressure)
    useServersStore.getState().clearHostPressure(server.id)
    expect(useServersStore.getState().hostPressure[server.id]).toBeNull()
  })

  it('setConnected(false) clears host pressure for a disconnected server', () => {
    const server = seedServer({ isConnected: true })
    useServersStore.getState().setHostPressure(server.id, pressure)
    useServersStore.getState().setConnected(server.id, false)
    expect(useServersStore.getState().hostPressure[server.id]).toBeNull()
  })

  it('setConnected(true) does not touch existing host pressure', () => {
    const server = seedServer({ isConnected: false })
    useServersStore.getState().setHostPressure(server.id, pressure)
    useServersStore.getState().setConnected(server.id, true)
    expect(useServersStore.getState().hostPressure[server.id]).toEqual(pressure)
  })
})

// ── publicUrl is recorded, never substituted (TB-S-13) ─────────────────────

describe('addServer – publicUrl', () => {
  const SecureStore = jest.requireMock('expo-secure-store') as {
    setItemAsync: jest.Mock
  }

  /** The payload the store wrote under the server-list key, parsed. */
  function persistedList(): Record<string, unknown>[] {
    const call = SecureStore.setItemAsync.mock.calls
      .filter(([key]) => key === 'threadbase_servers')
      .pop()
    if (!call) throw new Error('the server list was never persisted')
    return (JSON.parse(String(call[1])) as { list: Record<string, unknown>[] }).list
  }

  it('keeps the typed url and records publicUrl beside it', async () => {
    const id = await useServersStore.getState().addServer(
      'http://192.168.68.125:8766',
      'key-abc',
      undefined,
      { publicUrl: 'https://tunnel.example.test' },
    )

    const server = useServersStore.getState().getServer(String(id))
    expect(server?.url).toBe('http://192.168.68.125:8766')
    expect(server?.publicUrl).toBe('https://tunnel.example.test')
  })

  // In memory is not enough: the field has to survive the write, or it is lost
  // on the next launch and only a re-pair recovers it. `persistServerList`
  // builds its own object literal, so a field added to ServerConfig alone is
  // silently dropped here — which is the shape of bug this asserts against.
  it('writes publicUrl into the persisted server list', async () => {
    await useServersStore.getState().addServer(
      'http://192.168.68.125:8766',
      'key-abc',
      undefined,
      { publicUrl: 'https://tunnel.example.test' },
    )

    const entry = persistedList().find((s) => s.url === 'http://192.168.68.125:8766')
    expect(entry).toBeDefined()
    expect(entry?.publicUrl).toBe('https://tunnel.example.test')
  })

  it('leaves publicUrl undefined for a manual add that has none', async () => {
    const id = await useServersStore.getState().addServer('http://10.0.0.5:8766', 'key-xyz')
    expect(useServersStore.getState().getServer(String(id))?.publicUrl).toBeUndefined()
  })
})

// ── The pairing handshake's half of the server record (#698) ────────────────
//
// The round trip below drives `parsePersistedServers` and
// `serverConfigFromPersisted` — the two halves that dropping a field would
// break — with the exact string `persistServerList` wrote. That is deliberately
// not a round trip through the store's in-memory state, which passes whenever
// the write and read copies have not yet diverged, precisely the failure being
// guarded against.
//
// It stops at those two helpers, so the secrets `loadPersistedServers` reads
// back from SecureStore are not covered here. That half lives in
// `__tests__/unit/e2ee-require-encryption.test.ts`, which drives the real
// function.

describe('addServer – e2ee material', () => {
  const SPK = 'A'.repeat(43)
  const URL = 'http://192.168.68.125:8766'

  /** The exact string `persistServerList` handed to SecureStore, latest first. */
  function persistedPayload(): string {
    const call = setItemAsync.mock.calls.filter(([key]) => key === 'threadbase_servers').pop()
    if (!call) throw new Error('the server list was never persisted')
    return String(call[1])
  }

  function persistedList(): Record<string, unknown>[] {
    return (JSON.parse(persistedPayload()) as { list: Record<string, unknown>[] }).list
  }

  it('records the pinned server key and the pin, in memory and on disk', async () => {
    // On disk matters on its own: `persistServerList` builds its own object
    // literal, so a field added to ServerConfig alone survives until the next
    // launch and then only a re-pair recovers it.
    const id = await useServersStore.getState().addServer(URL, 'key-abc', undefined, {
      serverPublicKey: SPK,
      requireEncryption: true,
    })

    const server = useServersStore.getState().getServer(String(id))
    expect(server?.serverPublicKey).toBe(SPK)
    expect(server?.requireEncryption).toBe(true)

    const entry = persistedList().find((s) => s.url === URL)
    expect(entry?.serverPublicKey).toBe(SPK)
    expect(entry?.requireEncryption).toBe(true)

    // #903: a pinned add must never leave a crash window where disk holds
    // the key with the pin absent — the first (and only) write already
    // carries it. A count of 2 here would mean that window is back.
    const serverListWrites = setItemAsync.mock.calls.filter(([key]) => key === 'threadbase_servers')
    expect(serverListWrites).toHaveLength(1)

    // The single write is the one persist that used to happen inline in
    // `set()` — it must still carry everything that write used to carry,
    // not just the pin `setRequireEncryption` adds on top.
    const payload = JSON.parse(String(serverListWrites[0][1])) as {
      list: Record<string, unknown>[]
      displayedServerIds: string[]
      hasEverHadServer: boolean
    }
    const payloadEntry = payload.list.find((s) => s.id === String(id))
    expect(entry?.id).toBe(String(id))
    expect(entry?.url).toBe(URL)
    expect(payloadEntry?.requireEncryption).toBe(true)
    expect(payload.list.map((s) => s.id)).toContain(String(id))
    expect(payload.displayedServerIds).toContain(String(id))
    expect(payload.hasEverHadServer).toBe(true)
    expect(useServersStore.getState().activeServerIds).toContain(String(id))
  })

  it('leaves the pin unanswered for a pairing that did not encrypt', async () => {
    // The positive control's sibling: `requireEncryption` must stay absent
    // rather than becoming `false`, because "we did not encrypt this time" is
    // not an answer to "does this device demand encryption".
    const id = await useServersStore.getState().addServer(URL, 'key-abc', undefined, {
      requireEncryption: false,
    })

    const server = useServersStore.getState().getServer(String(id))
    expect(server?.requireEncryption).toBeUndefined()
    expect(server?.serverPublicKey).toBeUndefined()

    // Negative control: this path was never the bug — it already made
    // exactly one write, unaffected by the pinned-path fix.
    const serverListWrites = setItemAsync.mock.calls.filter(([key]) => key === 'threadbase_servers')
    expect(serverListWrites).toHaveLength(1)
    const entry = persistedList().find((s) => s.url === URL)
    expect(entry?.requireEncryption).toBeFalsy()
  })

  it('keeps this device static key when the server is removed', async () => {
    // Delete-then-re-add of the same URL must present the same e2ee_static_pub,
    // or the streamer's repair path (design §4.4) can never restore a revoked row.
    const id = String(await useServersStore.getState().addServer(URL, 'key-abc'))
    deleteItemAsync.mockClear()

    await useServersStore.getState().removeServer(id)

    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_e2ee_device_key_${id}`)
  })

  it('presents the same static public key when the same URL is re-added after removal', async () => {
    // Stateful SecureStore so the real device-key module writes and reads back.
    const mem = new Map<string, string>()
    setItemAsync.mockImplementation(async (k, v) => { mem.set(k, v) })
    ;(SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) => mem.get(k) ?? null)
    deleteItemAsync.mockImplementation(async (k) => { mem.delete(k) })
    try {
      const id = String(await useServersStore.getState().addServer(URL, 'key-abc'))
      const first = await loadOrCreateDeviceStaticKey(id)

      await useServersStore.getState().removeServer(id)
      const reAddedId = String(await useServersStore.getState().addServer(URL, 'key-abc'))
      const second = await loadOrCreateDeviceStaticKey(reAddedId)

      expect(reAddedId).toBe(id)
      expect(Array.from(second.publicKey)).toEqual(Array.from(first.publicKey))
    } finally {
      setItemAsync.mockReset().mockResolvedValue(undefined)
      ;(SecureStore.getItemAsync as jest.Mock).mockReset().mockResolvedValue(null)
      deleteItemAsync.mockReset().mockResolvedValue(undefined)
    }
  })

  it('forgetDevice clears the device static key and drops the live REST context, leaving the server listed', async () => {
    const id = await addPinnedServer()
    deleteItemAsync.mockClear()
    const invalidate = jest.spyOn(restSession, 'invalidateRestContext')

    await useServersStore.getState().forgetDevice(id)

    expect(deleteItemAsync).toHaveBeenCalledWith(`threadbase_e2ee_device_key_${id}`)
    expect(invalidate).toHaveBeenCalledWith(id)
    expect(useServersStore.getState().getServer(id)).toBeDefined()
    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_api_key_${id}`)
    invalidate.mockRestore()
  })

  async function addPinnedServer(): Promise<string> {
    return String(
      await useServersStore.getState().addServer(URL, 'key-abc', 'Old name', {
        deviceId: 'device-1',
        deviceToken: 'dt_1',
        serverPublicKey: SPK,
        requireEncryption: true,
      }),
    )
  }

  it('preserves the device key, server key and pin on a label-only edit', async () => {
    // The edit UI always submits url, key and label together, so a rename
    // arrives looking exactly like a re-pointing. Treating it as one deleted
    // D_priv and the pinned key while keeping `requireEncryption`, which left
    // the pin demanding encryption of a server it could no longer recognise.
    const id = await addPinnedServer()
    deleteItemAsync.mockClear()

    await useServersStore.getState().editServer(id, {
      url: URL,
      apiKey: 'key-abc',
      label: 'New name',
    })

    const server = useServersStore.getState().getServer(id)
    expect(server?.label).toBe('New name')
    expect(server?.serverPublicKey).toBe(SPK)
    expect(server?.requireEncryption).toBe(true)
    expect(server?.deviceToken).toBe('dt_1')
    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_e2ee_device_key_${id}`)
    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_device_token_${id}`)
  })

  const INFO = { version: '1.2.3', machineName: 'studio', platform: 'darwin', activeSessions: 0 }

  it('keeps connection state on a label-only edit', async () => {
    // The socket survives a rename, so no status event follows it; resetting
    // isConnected here left the card showing a live server as offline.
    const id = await addPinnedServer()
    useServersStore.getState().setConnected(id, true, INFO)

    await useServersStore.getState().editServer(id, { url: URL, apiKey: 'key-abc', label: 'New name' })

    const server = useServersStore.getState().getServer(id)
    expect(server?.isConnected).toBe(true)
    expect(server?.serverInfo).toEqual(INFO)
  })

  it.each([
    ['a new api key', { url: URL, apiKey: 'key-different' }],
    ['a new url', { url: 'http://192.168.68.126:8766', apiKey: 'key-abc' }],
  ])('resets connection state on %s', async (_label, patch) => {
    const id = await addPinnedServer()
    useServersStore.getState().setConnected(id, true, INFO)

    await useServersStore.getState().editServer(id, patch)

    const server = useServersStore.getState().getServer(useServersStore.getState().activeServerIds[0])
    expect(server?.isConnected).toBe(false)
    expect(server?.serverInfo).toBeNull()
  })

  it.each([
    ['a new api key', { url: URL, apiKey: 'key-different' }],
    ['a new url', { url: 'http://192.168.68.126:8766', apiKey: 'key-abc' }],
  ])('clears server key and pin but keeps the device key on %s', async (_label, patch) => {
    // The server key and pin describe one pairing, so they move as one. A pin left
    // behind after the identity it was proved against is gone points at nothing, and a
    // pinned key left behind after the URL moved claims a machine never reached.
    // Replacing the identity by hand is itself the deliberate act §6.1 requires.
    // The device key is deliberately not part of that: only an explicit
    // forgetDevice drops it, so re-pairing can restore a revoked row.
    const id = await addPinnedServer()
    deleteItemAsync.mockClear()

    await useServersStore.getState().editServer(id, patch)

    const newId = useServersStore.getState().activeServerIds[0]
    const server = useServersStore.getState().getServer(newId)
    expect(server?.serverPublicKey).toBeUndefined()
    expect(server?.requireEncryption).toBeUndefined()
    expect(server?.deviceToken).toBeUndefined()
    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_e2ee_device_key_${id}`)
    expect(deleteItemAsync).not.toHaveBeenCalledWith(`threadbase_e2ee_device_key_${newId}`)
  })
})

// ── The read half, driven by the exact bytes the write half produced ─────────

describe('reading a persisted server back', () => {
  const SPK = 'B'.repeat(43)
  const URL = 'http://192.168.68.130:8766'

  it('restores every field the persisted entry carried', async () => {
    // Not a round trip through `useServersStore`'s in-memory state: that passes
    // whenever the write and read copies have not yet diverged, which is exactly
    // the divergence this is here to catch. The input is the string
    // `persistServerList` actually wrote.
    await useServersStore.getState().addServer(URL, 'key-abc', 'Studio Mac', {
      deviceId: 'device-9',
      deviceToken: 'dt_9',
      capabilities: ['history:read'],
      publicUrl: 'https://tunnel.example.test',
      serverPublicKey: SPK,
      requireEncryption: true,
    })
    const added = Object.values(useServersStore.getState().servers).find((s) => s.url === URL)
    useServersStore.setState((state) => ({
      servers: { ...state.servers, [String(added?.id)]: { ...state.servers[String(added?.id)], relayUrl: 'https://relay.example.test/r/abc' } },
    }))
    useServersStore.getState().setRelayDisabled(String(added?.id), true)

    const written = setItemAsync.mock.calls
      .filter(([key]) => key === 'threadbase_servers')
      .pop()
    const parsed = parsePersistedServers(String(written?.[1]))
    const entry = parsed.list.find((s) => s.url === URL)
    expect(entry).toBeDefined()
    if (!entry) return

    const restored = serverConfigFromPersisted(
      entry,
      { apiKey: 'key-abc', deviceToken: 'dt_9' },
      '#123456',
    )

    expect(restored.serverPublicKey).toBe(SPK)
    expect(restored.requireEncryption).toBe(true)
    expect(restored.publicUrl).toBe('https://tunnel.example.test')
    expect(restored.relayUrl).toBe('https://relay.example.test/r/abc')
    expect(restored.relayDisabled).toBe(true)
    expect(restored.deviceId).toBe('device-9')
    expect(restored.deviceToken).toBe('dt_9')
    expect(restored.deviceCapabilities).toEqual(['history:read'])
    expect(restored.label).toBe('Studio Mac')
    expect(restored.url).toBe(URL)
  })

  it('reads back the bare-array shape that predates the wrapper object', () => {
    const parsed = parsePersistedServers(
      JSON.stringify([{ id: 'srv_legacy', url: URL, serverPublicKey: SPK }]),
    )
    expect(parsed.list).toHaveLength(1)
    expect(parsed.list[0].serverPublicKey).toBe(SPK)
    expect(parsed.hasEverHadServer).toBeUndefined()
  })
})

// ── addServer forgets a permanent E2EE refusal ─────────────────────────────

describe('addServer clears a permanent E2EE refusal', () => {
  // Seeded through the real classifier, not by reaching into the map: an
  // unpaired device's open throws `E2EE_NOT_PAIRED`, which is non-retryable and
  // is therefore remembered exactly like the revocation D2 row 8 reproduced.
  async function seedRefusal(serverId: string) {
    await expect(
      openContext({
        serverId,
        baseUrl: 'http://192.168.1.10:7070',
        serverPublicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        kind: 'rest',
      }),
    ).rejects.toThrow()
    expect(_openRefusalCount()).toBe(1)
  }

  beforeEach(() => {
    _resetOpenRefusalsForTests()
  })

  afterEach(() => {
    _resetOpenRefusalsForTests()
  })

  it('a fresh pairing forgets the verdict for that server', async () => {
    const url = 'http://192.168.1.55:7070'
    await seedRefusal(serverIdFromUrl(url))

    await useServersStore.getState().addServer(url, 'key-new')

    expect(_openRefusalCount()).toBe(0)
  })

  it('pairing one server does not forget another server’s verdict', async () => {
    const other = serverIdFromUrl('http://192.168.1.77:7070')
    await seedRefusal(other)

    await useServersStore.getState().addServer('http://192.168.1.55:7070', 'key-new')

    expect(_openRefusalCount()).toBe(1)
  })
})

describe('loadPersistedServers – repeated entries', () => {
  it('hydrates each server id once', async () => {
    const SecureStore = require('expo-secure-store')
    const entry = { id: 'srv_a', url: 'http://a.local:7070' }
    ;(SecureStore.getItemAsync as jest.Mock).mockImplementation(async (k: string) =>
      k === 'threadbase_servers'
        ? JSON.stringify({ list: [entry, entry, entry, entry, entry], displayedServerIds: ['srv_a', 'srv_a'] })
        : null,
    )
    try {
      useServersStore.setState({ servers: {}, activeServerIds: [], displayedServerIds: [] })
      await useServersStore.getState().loadPersistedServers()
      const { activeServerIds, displayedServerIds } = useServersStore.getState()
      expect(activeServerIds).toEqual(['srv_a'])
      expect(displayedServerIds).toEqual(['srv_a'])
    } finally {
      ;(SecureStore.getItemAsync as jest.Mock).mockReset().mockResolvedValue(null)
    }
  })
})
