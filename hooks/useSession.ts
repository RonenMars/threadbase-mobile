import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useThrottledCallback } from 'use-debounce'
import {
  applyExternalEventsSince,
  getExternalEventsVersion,
  subscribeExternalEvents,
} from '@/lib/eagerCacheSync'
import { narrowSessionStatus } from '@/lib/sessionPresentation'
import { createApiForServer } from '@/services/api-client'
import { withSilentRetries } from '@/services/error-policy'
import { getServerWarmupState } from '@/services/server-warmup'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { clearOpenRefusal } from '@/services/e2ee/context'
import type {
  MultiSession,
  Session,
  SessionFilter,
  SessionListPage,
  SessionStatus,
  SessionSortKeyWire,
} from '@/types/api'
import type { SortBy, SortOrder } from '@/types/ui'

const DEFAULT_PAGE_SIZE = 50
// Initial Hub loading must fail promptly when a phone cannot reach a configured
// server. The user can explicitly retry from the non-blocking server alert.
const SESSIONS_FETCH_TIMEOUT_MS = 12_000

// The home screen's `SortBy` (UI) uses 'lastActivity'; the wire format is
// 'lastActivityAt' to match the field on SessionResponse. All other names
// happen to line up.
function toWireSortKey(s: SortBy): SessionSortKeyWire {
  return s === 'projectName' ? 'projectName' : 'lastActivityAt'
}

function buildSessionsQueryString(opts: {
  limit: number
  cursor?: string
  sortBy: SessionSortKeyWire
  order: SortOrder
  status?: SessionStatus[]
}): string {
  const params = new URLSearchParams()
  params.set('limit', String(opts.limit))
  if (opts.cursor) params.set('cursor', opts.cursor)
  params.set('sortBy', opts.sortBy)
  params.set('order', opts.order)
  if (opts.status?.length) params.set('status', opts.status.join(','))
  return params.toString()
}

// Defensive: backend can occasionally return the same session twice across
// refetches in flight. Keep first occurrence so FlatList keys stay unique.
function dedupeByServerAndId(items: MultiSession[]): MultiSession[] {
  const seen = new Set<string>()
  const out: MultiSession[] = []
  for (const item of items) {
    const key = `${item.serverId}::${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

// Drains a single server's pages sequentially, calling onProgress as each page
// arrives so the UI can update its loaded/total counters live.
async function fetchAllPagesForServer(
  serverId: string,
  serverLabel: string | undefined,
  sortBy: SessionSortKeyWire,
  order: SortOrder,
  status: SessionStatus[] | undefined,
  onProgress: (loadedSoFar: number, total: number) => void,
  signal?: AbortSignal,
): Promise<MultiSession[]> {
  const api = createApiForServer(serverId)
  const collected: MultiSession[] = []
  let cursor: string | undefined

  while (true) {
    if (signal?.aborted) throw new Error('aborted')

    const qs = buildSessionsQueryString({ limit: DEFAULT_PAGE_SIZE, cursor, sortBy, order, status })
    // Do not automatically retry startup list requests: two unreachable servers
    // otherwise keep the Hub blocked for two 60-second attempts.
    const page = await api.get<SessionListPage>(`/api/sessions?${qs}`, {
      signal,
      timeoutMs: SESSIONS_FETCH_TIMEOUT_MS,
      retry: false,
    })
    for (const s of page.sessions) {
      collected.push({ ...s, status: narrowSessionStatus(s.status), serverId, serverLabel })
    }
    onProgress(collected.length, page.total)
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }

  return collected
}

interface ReadRows {
  sessions: MultiSession[]
  at: number
}

// Per-server slice of loading progress. `total` is null until the first page
// returns (the backend only reports the grand total on the first response).
interface ServerProgress {
  loaded: number
  total: number | null
  done: boolean
}

export interface UseEagerSessionsArgs {
  sort?: { sortBy: SortBy; order: SortOrder }
  filter?: SessionFilter
}

export interface UseEagerSessionsResult {
  sessions: MultiSession[]
  loaded: number
  total: number
  isDone: boolean
  isCounting: boolean
  inFlightCount: number
  isRetrying: boolean
  error: Error | null
  refetch: () => Promise<void>
  retryFailed: (serverIds?: string[]) => void
}

export function useEagerSessions(args: UseEagerSessionsArgs = {}): UseEagerSessionsResult {
  const activeServerIds = useServersStore((s) => s.activeServerIds)
  const servers = useServersStore((s) => s.servers)
  const recordSuccess = useServerFetchStatusStore((s) => s.recordSuccess)
  const recordFailure = useServerFetchStatusStore((s) => s.recordFailure)
  const recordWarmingUp = useServerFetchStatusStore((s) => s.recordWarmingUp)
  const queryClient = useQueryClient()

  const sortBy: SortBy = args.sort?.sortBy ?? 'lastActivity'
  const order: SortOrder = args.sort?.order ?? 'desc'
  const status = args.filter?.status

  const wireSortBy = toWireSortKey(sortBy)
  const statusKey = status?.length ? [...status].sort().join(',') : ''
  const [fetchRequest, setFetchRequest] = useState<{
    serverIds: string[]
    retrying: boolean
    nonce: number
  } | null>(null)
  // Rows kept across a fetch carry the time they were read, so the External
  // turns and exits pushed since can be reapplied to them.
  const [preserved, setPreserved] = useState<ReadRows>({ sessions: [], at: 0 })
  const lastGoodByServerRef = useRef<Map<string, ReadRows>>(new Map())
  const targetServerIds = fetchRequest?.serverIds ?? activeServerIds

  // Per-server progress map stored in a ref so queryFn mutations don't need
  // setState on every page tick, only a single aggregate setState call.
  const serverProgressRef = useRef<Map<string, ServerProgress>>(new Map())

  // Aggregated state for the UI — updated whenever any server's slice changes.
  const [aggregateProgress, setAggregateProgress] = useState({ loaded: 0, total: 0, inFlightCount: 0 })
  // Each page of each server ticks progress; writing every tick to state
  // re-renders the whole Hub. Coalesce to ≤1 write per 250ms (flushed on
  // completion so the final counter is exact).
  const throttledSetAggregate = useThrottledCallback(setAggregateProgress, 250)
  // True while a refetch runs over rows that are already on screen: the N/M
  // counter belongs to the first load and must not replay on every poll.
  const isSilentRefetchRef = useRef(false)

  // The key of a first load that was invalidated while it ran. The invalidation joins
  // the running request instead of starting another, so the list that lands may
  // predate what the invalidation was asked to bring in; it is fetched once more.
  const invalidatedFirstLoadRef = useRef<string | null>(null)

  const serversRef = useRef(servers)
  useEffect(() => {
    serversRef.current = servers
  }, [servers])

  const queryKey = useMemo(
    () => ['sessions-eager', wireSortBy, order, statusKey, ...targetServerIds, fetchRequest?.nonce ?? 0],
    [wireSortBy, order, statusKey, targetServerIds, fetchRequest?.nonce],
  )

  // Recomputes and flushes aggregate to state. Called from per-server progress
  // callbacks — runs on the JS thread between awaits so no locking needed.
  const flushAggregate = useCallback(() => {
    if (isSilentRefetchRef.current) return
    let loaded = 0
    let total = 0
    let inFlight = 0
    for (const slice of serverProgressRef.current.values()) {
      loaded += slice.loaded
      // Only include servers whose first page (which carries `total`) has
      // returned. Before that the denominator is unknowable for that server.
      if (slice.total !== null) total += slice.total
      if (!slice.done) inFlight++
    }
    throttledSetAggregate({ loaded, total, inFlightCount: inFlight })
  }, [throttledSetAggregate])

  const query = useQuery<MultiSession[], Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      isSilentRefetchRef.current = queryClient.getQueryData(queryKey) !== undefined
      const isFirstLoad = !isSilentRefetchRef.current
      if (isFirstLoad) {
        // Reset per-server slices and aggregate at the start of every first load.
        const initialMap = new Map<string, ServerProgress>()
        for (const id of targetServerIds) {
          initialMap.set(id, { loaded: 0, total: null, done: false })
        }
        serverProgressRef.current = initialMap
        throttledSetAggregate.cancel()
        setAggregateProgress({ loaded: 0, total: 0, inFlightCount: targetServerIds.length })
      }

      const perServerResults = await Promise.all(
        targetServerIds.map(async (serverId): Promise<ReadRows> => {
          const server = serversRef.current[serverId]
          const label = server?.label

          let startedAt = 0
          try {
            const sessions = await withSilentRetries(
              () => {
                startedAt = Date.now()
                return fetchAllPagesForServer(
                  serverId,
                  label,
                  wireSortBy,
                  order,
                  status,
                  (loadedSoFar, serverTotal) => {
                    const slice = serverProgressRef.current.get(serverId)
                    if (slice) {
                      slice.loaded = loadedSoFar
                      slice.total = serverTotal
                      flushAggregate()
                    }
                  },
                  signal,
                )
              },
              { signal, background: isSilentRefetchRef.current },
            )
            recordSuccess(serverId)
            const read = { sessions, at: startedAt }
            lastGoodByServerRef.current.set(serverId, read)
            return read
          } catch (err) {
            if (signal?.aborted) throw err
            const warmupState = getServerWarmupState(err)
            if (warmupState) recordWarmingUp(serverId, warmupState)
            else recordFailure(serverId, err)
            return lastGoodByServerRef.current.get(serverId) ?? { sessions: [], at: 0 }
          } finally {
            const slice = serverProgressRef.current.get(serverId)
            if (slice) {
              slice.done = true
              flushAggregate()
            }
          }
        }),
      )

      // Land the final loaded/total now — a pending trailing write would
      // otherwise leave the counter one page short at "done".
      throttledSetAggregate.flush()

      const untouchedSessions = applyExternalEventsSince(
        preserved.sessions.filter((session) => !targetServerIds.includes(session.serverId)),
        preserved.at,
      )
      // Reapplied only once every server has answered: a push that lands between one
      // server's answer and the list being returned would otherwise be overwritten.
      const fetchedSessions = perServerResults.flatMap((read) =>
        applyExternalEventsSince(read.sessions, read.at),
      )
      if (isFirstLoad && queryClient.getQueryState(queryKey)?.isInvalidated) {
        invalidatedFirstLoadRef.current = hashKey(queryKey)
      }
      return dedupeByServerAndId([...untouchedSessions, ...fetchedSessions])
    },
    enabled: activeServerIds.length > 0,
  })

  const { data: loadedData, isFetching, refetch: refetchList } = query
  useEffect(() => {
    if (loadedData === undefined || isFetching) return
    if (invalidatedFirstLoadRef.current !== hashKey(queryKey)) return
    invalidatedFirstLoadRef.current = null
    void refetchList()
  }, [loadedData, isFetching, refetchList, queryKey])

  const refetch = useCallback(async () => {
    setPreserved(query.data ? { sessions: query.data, at: query.dataUpdatedAt } : preserved)
    setFetchRequest((previous) => ({
      serverIds: activeServerIds,
      retrying: false,
      nonce: (previous?.nonce ?? 0) + 1,
    }))
  }, [activeServerIds, preserved, query.data, query.dataUpdatedAt])

  const retryFailed = useCallback((serverIds?: string[]) => {
    const failedServerIds = (serverIds ?? activeServerIds).filter(
      (serverId) => useServerFetchStatusStore.getState().statuses[serverId]?.status === 'error',
    )
    if (failedServerIds.length === 0) return
    // The user asking again is one of the few events that may forget a permanent
    // E2EE refusal. A foreground or a reconnect must not, or the storm returns.
    for (const serverId of failedServerIds) clearOpenRefusal(serverId)
    setPreserved(query.data ? { sessions: query.data, at: query.dataUpdatedAt } : preserved)
    setFetchRequest((previous) => ({
      serverIds: failedServerIds,
      retrying: true,
      nonce: (previous?.nonce ?? 0) + 1,
    }))
  }, [activeServerIds, preserved, query.data, query.dataUpdatedAt])

  useEffect(() => {
    if (activeServerIds.length === 0) {
      queueMicrotask(() => {
        serverProgressRef.current = new Map()
        setAggregateProgress({ loaded: 0, total: 0, inFlightCount: 0 })
      })
    }
  }, [activeServerIds.length])

  // A refetch or targeted retry uses a new query key. Keep the prior successful sessions
  // visible while that fresh query has no data yet. They are a copy no cache patch
  // reaches, so the External turns and exits pushed since are reapplied to them.
  const eventsVersion = useSyncExternalStore(subscribeExternalEvents, () =>
    query.data === undefined ? getExternalEventsVersion() : 0,
  )
  const sessions = useMemo(
    () => query.data ?? applyExternalEventsSince(preserved.sessions, preserved.at),
    // eventsVersion is the signal that an event changed; the events themselves live outside React
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query.data, preserved, eventsVersion],
  )
  const isDone = activeServerIds.length === 0 || (query.isFetched && !query.isFetching)
  // "Counting" = fetches are running but no server has returned its first page yet
  const isCounting = !isDone && aggregateProgress.total === 0 && aggregateProgress.inFlightCount > 0

  return {
    sessions,
    loaded: aggregateProgress.loaded,
    total: aggregateProgress.total,
    isDone,
    isCounting,
    inFlightCount: aggregateProgress.inFlightCount,
    isRetrying: fetchRequest?.retrying === true && query.isFetching,
    error: query.error,
    refetch,
    retryFailed,
  }
}

// Single-server fetch used by browse.tsx. Now goes through the same paginated
// transport but eagerly drains all pages so the screen sees a complete list,
// matching its prior behaviour.
export function useSessions() {
  const activeServerIds = useServersStore((s) => s.activeServerIds)
  const servers = useServersStore((s) => s.servers)

  return useQuery<MultiSession[], Error>({
    queryKey: ['sessions', ...activeServerIds],
    queryFn: async ({ signal }) => {
      const merged: MultiSession[] = []
      for (const serverId of activeServerIds) {
        const label = servers[serverId]?.label
        const items = await fetchAllPagesForServer(
          serverId,
          label,
          'startedAt',
          'desc',
          undefined,
          () => {
            /* progress not surfaced through useSessions */
          },
          signal,
        )
        merged.push(...items)
      }
      return dedupeByServerAndId(merged)
    },
    enabled: activeServerIds.length > 0,
  })
}

export function useSessionDetail(serverId: string, sessionId: string) {
  const api = createApiForServer(serverId)
  return useQuery({
    queryKey: ['session', serverId, sessionId],
    queryFn: async () => {
      const session = await api.get<Session>(`/api/sessions/${sessionId}`)
      return { ...session, status: narrowSessionStatus(session.status) }
    },
    // Don't persist session detail across app restarts — each session is
    // ephemeral and stale persisted state causes false status flickers.
    //
    // silentNotFound: a 404 here is authoritative and usually something the
    // user just asked for — "Kill it" makes this query 404 by construction.
    // The session screen already renders its own not-found state with a way
    // back, so the global recovery sheet only adds a row reporting the user's
    // own action as a failure. Other statuses still surface normally.
    meta: { persist: false, silentNotFound: true },
    // A vanished session is authoritative — retrying a 404 only delays the
    // not-found recovery UI and keeps stale favorites pinned longer.
    retry: false,
  })
}
