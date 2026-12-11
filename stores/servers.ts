import { AppState } from 'react-native'
import { create } from 'zustand'
// Static, not `import()`: Jest 29 (jest-expo / SDK 57) throws
// "A dynamic import callback was invoked without --experimental-vm-modules"
// on native import(), so the load path was untestable regardless of mocks.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from '@/services/secure-store'
import type { CacheAlert, HostPressureAlert, ServerConfig, ServerInfo } from '@/types/api'
import { serverIdFromUrl } from '@/types/api'
import { authedFetch } from '@/services/authed-fetch'
import type { DeviceCapability } from '@/types/devices'
import { pickNextServerColor } from '@/components/sessions/shared/serverPalette'
import { recordDiagnosticEvent } from '@/services/diagnostic-events'
import { clearDeviceStaticKey } from '@/services/e2ee/pair-handshake'
import { clearOpenRefusal } from '@/services/e2ee/context'
import { invalidateRestContext } from '@/services/e2ee/rest-session'
import { isRelayRoute } from '@/services/server-addresses'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'

const ASYNC_KEY_SERVERS = 'threadbase_servers'

// Legacy single-server keys (used for migration)
const LEGACY_SECURE_KEY = 'threadbase_api_key'
const LEGACY_ASYNC_KEY = 'threadbase_server_url'

function secureKeyForServer(serverId: string): string {
  return `threadbase_api_key_${serverId}`
}

function secureKeyForDeviceToken(serverId: string): string {
  return `threadbase_device_token_${serverId}`
}

export function normalisedServerUrl(url: string): string {
  return url.replace(/\/+$/, '')
}

export function isServerUrlAlreadyAdded(url: string): boolean {
  const normalised = normalisedServerUrl(url)
  const { servers, activeServerIds } = useServersStore.getState()
  return activeServerIds.some((id) => servers[id]?.url === normalised)
}

/**
 * Extra facts a pair exchange produces, beyond the url/key/label a manual add
 * supplies. Named `…DeviceMeta` until `publicUrl` joined it, which is about the
 * server rather than the device.
 */
export interface AddServerMeta {
  deviceId?: string
  deviceToken?: string
  capabilities?: DeviceCapability[]
  /** What the server advertises as its public address. Recorded, never applied — see ServerConfig. */
  publicUrl?: string
  relayUrl?: string
  /** The server identity key the pairing handshake authenticated. Absent on a plaintext pairing. */
  serverPublicKey?: string
  /** Set only by a pairing that completed a Noise handshake; never cleared here. */
  requireEncryption?: boolean
}

/** Minimal shape persisted to AsyncStorage (no secrets). */
export interface PersistedServer {
  id: string
  url: string
  label?: string
  connectionError?: string
  color?: string
  symbol?: string
  deviceId?: string
  deviceCapabilities?: DeviceCapability[]
  publicUrl?: string
  relayUrl?: string
  relayDisabled?: boolean
  serverPublicKey?: string
  requireEncryption?: boolean
}

interface ServersStore {
  servers: Record<string, ServerConfig>
  /** Ordered list of server IDs the user has added. */
  activeServerIds: string[]
  /** Ordered subset of servers visible in sessions/history. */
  displayedServerIds: string[]
  isLoading: boolean
  /** Per-server scan progress received from `scan_progress` WS events. */
  scanProgress: Record<string, { scanned: number; total: number }>
  /** True once the user has added at least one server (ever). Used to distinguish first launch from "removed all servers". */
  hasEverHadServer: boolean
  /** Per-server pending cache-integrity alert, or null if none. */
  cacheAlert: Record<string, CacheAlert | null>
  /** Per-server host resource pressure, or null if none. In-memory only. */
  hostPressure: Record<string, HostPressureAlert | null>

  addServer: (
    url: string,
    apiKey: string,
    label?: string,
    device?: AddServerMeta,
  ) => Promise<string | { error: 'duplicate' }>
  removeServer: (serverId: string) => Promise<void>
  forgetDevice: (serverId: string) => Promise<void>
  setDisplayedServerIds: (ids: string[]) => void
  updateServerLabel: (serverId: string, label: string) => void
  /**
   * The server rotated its shared key and handed this phone the new one. Unlike
   * `editServer`, the pairing is unchanged, so the device token and pin stay.
   */
  replaceApiKey: (serverId: string, apiKey: string) => Promise<void>
  setRequireEncryption: (serverId: string, requireEncryption: boolean) => void
  setRelayDisabled: (serverId: string, relayDisabled: boolean) => void
  setConnected: (serverId: string, connected: boolean, info?: ServerInfo) => void
  setScanProgress: (serverId: string, scanned: number, total: number) => void
  setCacheAlert: (serverId: string, alert: CacheAlert | null) => void
  clearCacheAlert: (serverId: string, fingerprint: string) => void
  setHostPressure: (serverId: string, pressure: HostPressureAlert | null) => void
  clearHostPressure: (serverId: string) => void
  /**
   * Re-read `/api/info`. `silent` is for an automatic probe: it keeps the last
   * known capabilities and raises no connection error when the request fails,
   * because a background refresh must never make a working server look broken.
   */
  refreshServerInfo: (serverId: string, opts?: { silent?: boolean }) => Promise<void>
  editServer: (serverId: string, patch: { url: string; apiKey: string; label?: string }) => Promise<void | { error: 'duplicate' }>
  loadPersistedServers: () => Promise<void>
  getServer: (serverId: string) => ServerConfig | undefined
  reorderServers: (orderedIds: string[]) => void

  // Compat helpers used during migration from connection.ts consumers
  /** First server's URL, or fallback. */
  get serverUrl(): string
  /** First server's API key, or empty. */
  get apiKey(): string
}

// iOS refuses keychain writes while the device is locked ("User interaction is
// not allowed"). Most callers fire persistServerList without awaiting it, so a
// rejection would surface as an unhandled error. Keep the latest write and
// replay it when the app is foregrounded again.
const KEYCHAIN_LOCKED = /User interaction is not allowed/i
let pendingPersist: (() => Promise<void>) | null = null
let foregroundListener = false

function retryPersistOnForeground(write: () => Promise<void>) {
  pendingPersist = write
  if (foregroundListener) return
  foregroundListener = true
  AppState.addEventListener('change', (state) => {
    if (state !== 'active' || !pendingPersist) return
    const run = pendingPersist
    pendingPersist = null
    run().catch(() => {})
  })
}

async function persistServerList(
  servers: Record<string, ServerConfig>,
  order: string[],
  displayedServerIds: string[],
  hasEverHadServer: boolean,
) {
  const list: PersistedServer[] = order
    .filter((id) => Boolean(servers[id]))
    .map((id) => ({
      id: servers[id].id,
      url: servers[id].url,
      label: servers[id].label,
      connectionError: servers[id].connectionError ?? undefined,
      color: servers[id].color,
      symbol: servers[id].symbol,
      deviceId: servers[id].deviceId,
      deviceCapabilities: servers[id].deviceCapabilities,
      publicUrl: servers[id].publicUrl,
      relayUrl: servers[id].relayUrl,
      relayDisabled: servers[id].relayDisabled,
      serverPublicKey: servers[id].serverPublicKey,
      requireEncryption: servers[id].requireEncryption,
    }))
  const payload = {
    list,
    displayedServerIds: displayedServerIds.filter((id) => order.includes(id)),
    hasEverHadServer,
  }
  // SecureStore uses iOS Keychain, which survives app uninstalls
  const write = () => SecureStore.setItemAsync(ASYNC_KEY_SERVERS, JSON.stringify(payload))
  try {
    await write()
    pendingPersist = null
  } catch (e) {
    if (!KEYCHAIN_LOCKED.test(String(e))) throw e
    retryPersistOnForeground(write)
  }
}

/**
 * The read half of `persistServerList`, exported so a test can drive it with
 * the exact string the writer produced rather than with a hand-built object.
 *
 * The two shapes are historical: a bare array predates the wrapper object.
 */
export function parsePersistedServers(raw: string): {
  list: PersistedServer[]
  displayedServerIds?: string[]
  hasEverHadServer?: boolean
} {
  const parsed = JSON.parse(raw) as
    | PersistedServer[]
    | { list?: PersistedServer[]; displayedServerIds?: string[]; hasEverHadServer?: boolean }
  if (Array.isArray(parsed)) return { list: parsed }
  return {
    list: parsed.list ?? [],
    displayedServerIds: parsed.displayedServerIds,
    hasEverHadServer: parsed.hasEverHadServer,
  }
}

/**
 * Rebuilds one server record from its persisted entry and the secrets that
 * never went into it. Every field `persistServerList` writes has to be read
 * back here; the two lists are only kept in step by the test that compares them.
 */
export function serverConfigFromPersisted(
  entry: PersistedServer,
  secrets: { apiKey: string; deviceToken?: string },
  color: string,
): ServerConfig {
  return {
    id: entry.id,
    url: entry.url,
    apiKey: secrets.apiKey,
    label: entry.label,
    isConnected: false,
    serverInfo: null,
    connectionError: entry.connectionError ?? null,
    color,
    symbol: entry.symbol,
    deviceId: entry.deviceId,
    deviceToken: secrets.deviceToken,
    deviceCapabilities: entry.deviceCapabilities,
    publicUrl: entry.publicUrl,
    relayUrl: entry.relayUrl,
    relayDisabled: entry.relayDisabled,
    serverPublicKey: entry.serverPublicKey,
    requireEncryption: entry.requireEncryption,
  }
}

function defaultDisplayedServerIds(order: string[]): string[] {
  if (order.length === 0) return []
  return [order[order.length - 1]]
}

function toValidUniqueIds(ids: string[], activeServerIds: string[]): string[] {
  return Array.from(new Set(ids)).filter((id) => activeServerIds.includes(id))
}

export const useServersStore = create<ServersStore>((set, get) => ({
  servers: {},
  activeServerIds: [],
  displayedServerIds: [],
  isLoading: true,
  scanProgress: {},
  hasEverHadServer: false,
  cacheAlert: {},
  hostPressure: {},

  get serverUrl() {
    const { servers, activeServerIds } = get()
    const first = activeServerIds[0]
    return first ? servers[first]?.url ?? 'http://localhost:7070' : 'http://localhost:7070'
  },

  get apiKey() {
    const { servers, activeServerIds } = get()
    const first = activeServerIds[0]
    return first ? servers[first]?.apiKey ?? '' : ''
  },

  getServer: (serverId: string) => get().servers[serverId],

  addServer: async (
    url: string,
    apiKey: string,
    label?: string,
    device?: AddServerMeta,
  ): Promise<string | { error: 'duplicate' }> => {
    const normalised = normalisedServerUrl(url)

    const { servers, activeServerIds } = get()
    for (const id of activeServerIds) {
      const s = servers[id]
      if (s && s.url === normalised) {
        return { error: 'duplicate' }
      }
    }

    const id = serverIdFromUrl(normalised)
    await SecureStore.setItemAsync(secureKeyForServer(id), apiKey)
    if (device?.deviceToken) {
      await SecureStore.setItemAsync(secureKeyForDeviceToken(id), device.deviceToken)
    }

    const usedColors = activeServerIds.map((sid) => servers[sid]?.color)
    const color = pickNextServerColor(usedColors)

    const config: ServerConfig = {
      id,
      url: normalised,
      apiKey,
      label,
      isConnected: false,
      serverInfo: null,
      connectionError: null,
      color,
      deviceId: device?.deviceId,
      deviceToken: device?.deviceToken,
      deviceCapabilities: device?.capabilities,
      publicUrl: device?.publicUrl,
      relayUrl: device?.relayUrl,
      serverPublicKey: device?.serverPublicKey,
    }

    set((state) => {
      const servers = { ...state.servers, [id]: config }
      const activeServerIds = state.activeServerIds.includes(id)
        ? state.activeServerIds
        : [...state.activeServerIds, id]
      const displayedServerIds = state.displayedServerIds.includes(id)
        ? state.displayedServerIds
        : [...state.displayedServerIds, id]
      // Skip this write when a pin write is about to immediately follow, so a
      // pinned add produces exactly one persist (with the pin already set)
      // instead of leaving a crash window where disk holds the key unpinned.
      if (!device?.requireEncryption) {
        persistServerList(servers, activeServerIds, displayedServerIds, true)
      }
      return { servers, activeServerIds, displayedServerIds, hasEverHadServer: true }
    })

    // Through the one writer, never as a second one — and only ever to set it.
    // A pairing that did not encrypt says nothing about whether this device
    // should demand encryption, so it must not answer the question with `false`.
    if (device?.requireEncryption) get().setRequireEncryption(id, true)

    // Pairing is one of the few events that can genuinely resolve a permanent
    // E2EE refusal, so a fresh pairing forgets the old verdict for this id.
    clearOpenRefusal(id)

    recordDiagnosticEvent('server_added')
    return id
  },

  removeServer: async (serverId: string) => {
    await SecureStore.deleteItemAsync(secureKeyForServer(serverId))
    await SecureStore.deleteItemAsync(secureKeyForDeviceToken(serverId))
    // The device static key stays: re-adding this URL must present the same
    // e2ee_static_pub so the streamer restores the old (possibly revoked) row
    // instead of orphaning it. Only `forgetDevice` drops it.
    recordDiagnosticEvent('server_removed')
    useServerFetchStatusStore.getState().clearServer(serverId)

    set((state) => {
      const { [serverId]: _removed, ...servers } = state.servers
      const activeServerIds = state.activeServerIds.filter((id) => id !== serverId)
      const prunedDisplayed = state.displayedServerIds.filter((id) => activeServerIds.includes(id))
      const displayedServerIds = prunedDisplayed.length > 0
        ? prunedDisplayed
        : defaultDisplayedServerIds(activeServerIds)
      persistServerList(servers, activeServerIds, displayedServerIds, state.hasEverHadServer)
      return { servers, activeServerIds, displayedServerIds }
    })
  },

  forgetDevice: async (serverId: string) => {
    await clearDeviceStaticKey(serverId)
    // A live sealed context was opened with the key just deleted.
    invalidateRestContext(serverId)
  },

  setDisplayedServerIds: (ids: string[]) => {
    set((state) => {
      const displayedServerIds = toValidUniqueIds(ids, state.activeServerIds)
      persistServerList(state.servers, state.activeServerIds, displayedServerIds, state.hasEverHadServer)
      return { displayedServerIds }
    })
  },

  reorderServers: (orderedIds: string[]) => {
    set((state) => {
      const activeServerIds = toValidUniqueIds(orderedIds, state.activeServerIds)
      persistServerList(state.servers, activeServerIds, state.displayedServerIds, state.hasEverHadServer)
      return { activeServerIds }
    })
  },

  setRelayDisabled: (serverId: string, relayDisabled: boolean) => {
    set((state) => {
      const server = state.servers[serverId]
      if (!server) return state
      const servers = { ...state.servers, [serverId]: { ...server, relayDisabled } }
      persistServerList(servers, state.activeServerIds, state.displayedServerIds, state.hasEverHadServer)
      return { servers }
    })
    // A REST context keeps the address it opened on. Without this, one opened
    // on the relay would go on using it after the user turned the relay off.
    invalidateRestContext(serverId)
  },

  updateServerLabel: (serverId: string, label: string) => {
    set((state) => {
      const server = state.servers[serverId]
      if (!server) return state
      const servers = { ...state.servers, [serverId]: { ...server, label } }
      persistServerList(servers, state.activeServerIds, state.displayedServerIds, state.hasEverHadServer)
      return { servers }
    })
  },

  replaceApiKey: async (serverId: string, apiKey: string) => {
    if (!get().servers[serverId]) return
    await SecureStore.setItemAsync(secureKeyForServer(serverId), apiKey)
    set((state) => {
      const server = state.servers[serverId]
      if (!server) return state
      return { servers: { ...state.servers, [serverId]: { ...server, apiKey } } }
    })
  },

  // The one writer of the pin. The design has it auto-set on the first
  // successful encrypted connection too; that caller lands with the connection
  // wiring, and writes the same bit through here.
  setRequireEncryption: (serverId: string, requireEncryption: boolean) => {
    set((state) => {
      const server = state.servers[serverId]
      if (!server) return state
      const servers = { ...state.servers, [serverId]: { ...server, requireEncryption } }
      persistServerList(servers, state.activeServerIds, state.displayedServerIds, state.hasEverHadServer)
      return { servers }
    })
  },

  setConnected: (serverId: string, connected: boolean, info?: ServerInfo) => {
    set((state) => {
      const server = state.servers[serverId]
      if (!server) return state
      // Reset scan progress when disconnected so stale progress is not reused.
      const scanProgress = connected
        ? state.scanProgress
        : { ...state.scanProgress, [serverId]: { scanned: 0, total: 0 } }
      // Stale alert state from a disconnected server shouldn't linger in the UI.
      const cacheAlert = connected
        ? state.cacheAlert
        : { ...state.cacheAlert, [serverId]: null }
      const hostPressure = connected
        ? state.hostPressure
        : { ...state.hostPressure, [serverId]: null }

      return {
        servers: {
          ...state.servers,
          [serverId]: { ...server, isConnected: connected, serverInfo: info ?? server.serverInfo },
        },
        scanProgress,
        cacheAlert,
        hostPressure,
      }
    })
  },

  setScanProgress: (serverId: string, scanned: number, total: number) =>
    set((state) => ({
      scanProgress: { ...state.scanProgress, [serverId]: { scanned, total } },
    })),

  setCacheAlert: (serverId: string, alert: CacheAlert | null) =>
    set((state) => ({ cacheAlert: { ...state.cacheAlert, [serverId]: alert } })),

  clearCacheAlert: (serverId: string, fingerprint: string) =>
    set((state) => {
      const current = state.cacheAlert[serverId]
      if (!current || current.fingerprint !== fingerprint) return state
      return { cacheAlert: { ...state.cacheAlert, [serverId]: null } }
    }),

  setHostPressure: (serverId: string, pressure: HostPressureAlert | null) =>
    set((state) => ({ hostPressure: { ...state.hostPressure, [serverId]: pressure } })),

  clearHostPressure: (serverId: string) =>
    set((state) => ({ hostPressure: { ...state.hostPressure, [serverId]: null } })),

  refreshServerInfo: async (serverId: string, opts?: { silent?: boolean }): Promise<void> => {
    const server = get().servers[serverId]
    if (!server) return

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12000)

    try {
      // authedFetch falls back to the shared key until serverInfo has told us
      // this server keeps its device registry durably — which is exactly the
      // response this request fetches, so the first probe after pairing uses
      // the shared key and every one after it uses the scoped token.
      const response = await authedFetch(server, '/api/info', { signal: controller.signal })
      clearTimeout(timeout)
      if (!response.ok) {
        throw new Error(`Server returned ${response.status}`)
      }
      const info = await response.json() as ServerInfo
      set((state) => {
        const s = state.servers[serverId]
        if (!s) return state
        // Adopted only from a pinned server, whose `/api/info` arrived sealed:
        // an address this app will dial must not come from a reply anyone on
        // the path could have written. Absent means the server's relay is off.
        //
        // Pinned is judged on `server`, the record the request was sent with,
        // and must still be the same pin now: a reply fetched in the clear and
        // landing after a re-pair would otherwise be adopted as if it were sealed.
        const pinned =
          server.requireEncryption === true &&
          !!server.serverPublicKey &&
          s.requireEncryption === true &&
          s.serverPublicKey === server.serverPublicKey
        const relayUrl =
          pinned && typeof info.relayUrl === 'string' && isRelayRoute(info.relayUrl)
            ? info.relayUrl
            : undefined
        // A context opened on a route the server no longer reports must not outlive it.
        if (pinned && s.relayUrl && s.relayUrl !== relayUrl) invalidateRestContext(serverId)
        const updated = { ...s, serverInfo: info, connectionError: null, ...(pinned ? { relayUrl } : {}) }
        const servers = { ...state.servers, [serverId]: updated }
        persistServerList(servers, state.activeServerIds, state.displayedServerIds, state.hasEverHadServer)
        return { servers }
      })
    } catch (err) {
      clearTimeout(timeout)
      // A silent refresh runs off a socket that just connected, so the server
      // is reachable by definition and a failed probe is transient. Clearing
      // serverInfo here would drop capabilities that work and raise a
      // connection error against a live socket — the manual path still
      // reports, because there a user asked and is waiting for the answer.
      if (opts?.silent) return
      const isTimeout = err instanceof Error && err.name === 'AbortError'
      const message = isTimeout ? 'Request timed out after 12s' : (err instanceof Error ? err.message : String(err))
      set((state) => {
        const s = state.servers[serverId]
        if (!s) return state
        const updated = { ...s, serverInfo: null, connectionError: message }
        const servers = { ...state.servers, [serverId]: updated }
        persistServerList(servers, state.activeServerIds, state.displayedServerIds, state.hasEverHadServer)
        return { servers }
      })
    }
  },

  editServer: async (
    serverId: string,
    patch: { url: string; apiKey: string; label?: string },
  ): Promise<void | { error: 'duplicate' }> => {
    const normalised = normalisedServerUrl(patch.url)
    const { servers, activeServerIds } = get()

    for (const id of activeServerIds) {
      if (id === serverId) continue
      const s = servers[id]
      if (s && s.url === normalised) {
        return { error: 'duplicate' }
      }
    }

    const existingServer = servers[serverId]
    if (!existingServer) return

    const urlChanged = normalised !== existingServer.url
    const newId = urlChanged ? serverIdFromUrl(normalised) : serverId

    // The edit UI always submits url, key and label together, so "did anything
    // identifying change?" cannot be read off which fields arrived. A rename is
    // a label-only edit and must leave the pairing entirely alone: dropping the
    // device key on one would break this server's E2EE identity and leave the
    // pin demanding encryption of a server it can no longer recognise.
    const identityReplaced = urlChanged || patch.apiKey !== existingServer.apiKey

    // Update SecureStore key if ID changed
    if (urlChanged && newId !== serverId) {
      await SecureStore.deleteItemAsync(secureKeyForServer(serverId))
    }
    await SecureStore.setItemAsync(secureKeyForServer(newId), patch.apiKey)
    if (identityReplaced) {
      // A hand-edited URL or key is a different pairing, so the device identity
      // minted by the old exchange no longer applies. Dropping it matters now
      // that the token is actually presented as a credential: `...old` below
      // would otherwise carry it forward and we would authenticate as a device
      // the freshly-entered key may know nothing about.
      await SecureStore.deleteItemAsync(secureKeyForDeviceToken(serverId))
      if (newId !== serverId) await SecureStore.deleteItemAsync(secureKeyForDeviceToken(newId))
    }

    set((state) => {
      const { [serverId]: old, ...rest } = state.servers
      const updated: ServerConfig = {
        ...old,
        id: newId,
        url: normalised,
        apiKey: patch.apiKey,
        label: patch.label,
        // Device token, pinned server key and pin move as one. They describe a
        // single pairing: keeping the pin after the identity it was proved
        // against is gone leaves a demand pointing at nothing, and keeping the
        // pinned key after the URL moved would claim a machine we never reached.
        // Replacing the identity here is itself the deliberate act §6.1 asks
        // for, so this is not the silent downgrade that clearing it on a rename
        // would have been.
        //
        // Connection state goes with them, and only with them. A rename keeps
        // the socket open (WSClient.connect no-ops on an unchanged destination),
        // so no status event would come to set `isConnected` back to true.
        ...(identityReplaced
          ? {
              isConnected: false,
              serverInfo: null,
              connectionError: null,
              deviceId: undefined,
              deviceToken: undefined,
              deviceCapabilities: undefined,
              serverPublicKey: undefined,
              requireEncryption: undefined,
            }
          : {}),
      }
      const newServers = { ...rest, [newId]: updated }

      const replaceId = (id: string) => (id === serverId ? newId : id)
      const newActiveIds = state.activeServerIds.map(replaceId)
      const newDisplayedIds = state.displayedServerIds.map(replaceId)

      persistServerList(newServers, newActiveIds, newDisplayedIds, state.hasEverHadServer)
      return { servers: newServers, activeServerIds: newActiveIds, displayedServerIds: newDisplayedIds }
    })
  },

  loadPersistedServers: async () => {
    // Hydration is asynchronous, while onboarding can add a server immediately
    // after the root mounts. Do not let an older persisted snapshot overwrite
    // a server mutation that completed while this read was in flight.
    const serversAtLoadStart = get().servers
    set({ isLoading: true })
    try {
      // ── Try SecureStore first (survives uninstall on iOS), then migrate from AsyncStorage ──
      const secureRaw = await SecureStore.getItemAsync(ASYNC_KEY_SERVERS)
      const asyncRaw = secureRaw ? null : await AsyncStorage.getItem(ASYNC_KEY_SERVERS)
      if (asyncRaw) {
        // Migrate existing AsyncStorage data to SecureStore
        await SecureStore.setItemAsync(ASYNC_KEY_SERVERS, asyncRaw)
        await AsyncStorage.removeItem(ASYNC_KEY_SERVERS)
      }
      const raw = secureRaw ?? asyncRaw
      if (raw) {
        const parsed = parsePersistedServers(raw)
        const servers: Record<string, ServerConfig> = {}
        const activeServerIds: string[] = []

        for (const entry of parsed.list) {
          // A repeated entry made every per-server fetch fan out once per copy.
          if (servers[entry.id]) continue
          const apiKey = (await SecureStore.getItemAsync(secureKeyForServer(entry.id))) ?? ''
          // The scoped device credential. It has been WRITTEN at pairing since
          // C5 and never read back, which is why every request went out with
          // the shared admin key instead. Undefined rather than '' so
          // `authToken` falls through cleanly for servers paired before C5.
          const deviceToken =
            (await SecureStore.getItemAsync(secureKeyForDeviceToken(entry.id))) ?? undefined
          // Auto-assign a color for legacy entries that predate the field.
          const color = entry.color ?? pickNextServerColor(
            activeServerIds.map((sid) => servers[sid]?.color),
          )
          servers[entry.id] = serverConfigFromPersisted(entry, { apiKey, deviceToken }, color)
          activeServerIds.push(entry.id)
        }

        const validDisplayed = toValidUniqueIds(parsed.displayedServerIds ?? [], activeServerIds)
        const displayedServerIds = validDisplayed.length > 0
          ? validDisplayed
          : defaultDisplayedServerIds(activeServerIds)
        const hasEverHadServer = parsed.hasEverHadServer ?? activeServerIds.length > 0
        if (get().servers !== serversAtLoadStart) return
        set({ servers, activeServerIds, displayedServerIds, hasEverHadServer })
        return
      }

      // ── Migrate from legacy single-server keys ──
      const [legacyUrl, legacyKey] = await Promise.all([
        AsyncStorage.getItem(LEGACY_ASYNC_KEY),
        SecureStore.getItemAsync(LEGACY_SECURE_KEY),
      ])

      if (legacyUrl && legacyKey) {
        const normalised = legacyUrl.replace(/\/+$/, '')
        const id = serverIdFromUrl(normalised)

        // Persist in new format
        await SecureStore.setItemAsync(secureKeyForServer(id), legacyKey)

        const config: ServerConfig = {
          id,
          url: normalised,
          apiKey: legacyKey,
          isConnected: false,
          serverInfo: null,
          connectionError: null,
          color: pickNextServerColor([]),
        }

        const servers = { [id]: config }
        const activeServerIds = [id]
        const displayedServerIds = defaultDisplayedServerIds(activeServerIds)
        await persistServerList(servers, activeServerIds, displayedServerIds, true)

        // Clean up legacy keys
        await SecureStore.deleteItemAsync(LEGACY_SECURE_KEY)
        await AsyncStorage.removeItem(LEGACY_ASYNC_KEY)

        if (get().servers !== serversAtLoadStart) return
        set({ servers, activeServerIds, displayedServerIds, hasEverHadServer: true })
      }
    } finally {
      set({ isLoading: false })
    }
  },
}))
