import type { QueryClient } from '@tanstack/react-query'
import { isExternalSession } from '@/lib/externalSession'
import { isAgentPhase } from '@/lib/sessionPresentation'
import type { AgentPhase, ExternalTurn, MultiSession, Session } from '@/types/api'

/**
 * Reconcile a `session_update` WS frame into the eager home-screen session list
 * (`['sessions-eager', …]`). If the row is already cached, patch it in place
 * (fast path, no refetch). If it is NOT cached in any eager query yet — e.g. an
 * external session that just became alive — invalidate so the list refetches
 * and the row appears without a manual pull-to-refresh. Invalidation (rather
 * than a blind insert) is used because the eager query key carries a status
 * filter, and a refetch respects it where an inserted row might not.
 */
export function applySessionUpdateToEagerCache(
  queryClient: QueryClient,
  serverId: string,
  session: Session,
): void {
  const entries = queryClient.getQueriesData<MultiSession[]>({ queryKey: ['sessions-eager'] })
  const present = entries.some(
    ([, data]) =>
      Array.isArray(data) && data.some((s) => s.serverId === serverId && s.id === session.id),
  )

  if (present) {
    queryClient.setQueriesData<MultiSession[]>({ queryKey: ['sessions-eager'] }, (old) =>
      Array.isArray(old)
        ? old.map((s) =>
            s.serverId === serverId && s.id === session.id ? { ...s, ...session } : s,
          )
        : old,
    )
    return
  }

  void queryClient.invalidateQueries({ queryKey: ['sessions-eager'] })
}

/**
 * Merge a `session_phase` frame into the cached session detail query
 * (`['session', serverId, sessionId]`). Scoped to that session's subscribers
 * only, so — unlike `session_update` — there is no eager list to patch: the
 * open session screen is the only consumer. Does nothing if the session isn't
 * cached, so a frame can never create a stub entry.
 */
export function applySessionPhaseToCache(
  queryClient: QueryClient,
  serverId: string,
  sessionId: string,
  phase: AgentPhase | null,
): void {
  const subStatus = isAgentPhase(phase) ? phase : null
  queryClient.setQueryData<Session>(['session', serverId, sessionId], (prev) =>
    prev ? { ...prev, subStatus } : prev,
  )
}

// conversation_updated frames can burst, and a refetch re-drains every loaded
// page of every server. Coalesce a burst into one refetch on the trailing edge.
// ponytail: module-level single timer, fine because there is one conversations
// list app-wide.
let convRefreshTimer: ReturnType<typeof setTimeout> | null = null
const CONV_REFRESH_DEBOUNCE_MS = 1000

export function refreshEagerConversations(queryClient: QueryClient): void {
  if (convRefreshTimer) clearTimeout(convRefreshTimer)
  convRefreshTimer = setTimeout(() => {
    convRefreshTimer = null
    void queryClient.invalidateQueries({ queryKey: ['conversations'] })
  }, CONV_REFRESH_DEBOUNCE_MS)
}

type ConversationUpdateFrame = {
  conversationId: string
  messageCount: number
  lastActivity: string
  processLiveness?: string
}

type CachedConversation = {
  id: string
  serverId?: string
  ownership?: 'external'
  processLiveness?: 'alive'
  messageCount?: number
  lastActivity?: string
}

// The three shapes `['conversations', …]` queries hold (see services/query-client.ts).
type ConversationCacheData =
  | CachedConversation[]
  | { conversations: CachedConversation[] }
  | { pages: { conversations: CachedConversation[] }[] }

// The latest turn or exit pushed for each External session, with the time it
// arrived. A list fetch that was already running, or the rows kept after a failed
// fetch, are older than the push and would undo it; the streamer does not resend
// an unchanged turn, so the list reapplies what arrived since its rows were read.
// ponytail: one entry per External session seen this run, dropped only on 'alive'.
type ExternalEvent = { at: number } & (
  | { kind: 'turn'; turn: ExternalTurn | null }
  | { kind: 'gone' }
)
const externalEvents = new Map<string, ExternalEvent>()
const externalEventKey = (serverId: string, conversationId: string) => `${serverId}::${conversationId}`

// The rows kept while a fetch has no data yet are a copy, so no cache patch reaches
// them; whoever shows them reapplies the events and needs to know when one changed.
let externalEventsVersion = 0
const externalEventListeners = new Set<() => void>()

function changeExternalEvents(change: () => void): void {
  change()
  externalEventsVersion++
  for (const listener of externalEventListeners) listener()
}

export function subscribeExternalEvents(listener: () => void): () => void {
  externalEventListeners.add(listener)
  return () => {
    externalEventListeners.delete(listener)
  }
}

export function getExternalEventsVersion(): number {
  return externalEventsVersion
}

export function _resetExternalEventsForTests(): void {
  changeExternalEvents(() => externalEvents.clear())
}

/**
 * Reapply to list rows the turns and exits that arrived at or after `since`, the
 * time the fetch that produced those rows started. Only External rows are touched;
 * an exit drops the row.
 */
export function applyExternalEventsSince(rows: MultiSession[], since: number): MultiSession[] {
  if (externalEvents.size === 0) return rows
  return rows.flatMap((s) => {
    const event = isExternalSession(s) ? externalEvents.get(externalEventKey(s.serverId, s.id)) : undefined
    if (!event || event.at < since) return [s]
    return event.kind === 'gone' ? [] : [{ ...s, externalTurn: event.turn }]
  })
}

/**
 * Apply an `external_turn_changed` frame to the eager session list. Never
 * refetches: the frame is the newer value, and a refetch would race it.
 */
export function applyExternalTurnChange(
  queryClient: QueryClient,
  serverId: string,
  frame: { conversationId: string; externalTurn: ExternalTurn | null },
): void {
  changeExternalEvents(() =>
    externalEvents.set(externalEventKey(serverId, frame.conversationId), {
      at: Date.now(),
      kind: 'turn',
      turn: frame.externalTurn,
    }),
  )
  const isRow = (s: MultiSession) =>
    s.serverId === serverId && s.id === frame.conversationId && isExternalSession(s)

  queryClient.setQueriesData<MultiSession[]>({ queryKey: ['sessions-eager'] }, (old) =>
    Array.isArray(old)
      ? old.map((s) => (isRow(s) ? { ...s, externalTurn: frame.externalTurn } : s))
      : old,
  )
}

/**
 * Apply an External session's liveness to the eager session list. The streamer
 * lists an External session under its conversation id, and only while its process
 * is alive, so an exit drops the row and an unlisted start needs a refetch.
 */
function applyLivenessToEagerSessions(
  queryClient: QueryClient,
  serverId: string,
  conversationId: string,
  liveness: 'alive' | 'gone',
): void {
  const isRow = (s: MultiSession) =>
    s.serverId === serverId && s.id === conversationId && isExternalSession(s)

  const key = externalEventKey(serverId, conversationId)
  if (liveness === 'gone') {
    changeExternalEvents(() => externalEvents.set(key, { at: Date.now(), kind: 'gone' }))
    queryClient.setQueriesData<MultiSession[]>({ queryKey: ['sessions-eager'] }, (old) =>
      Array.isArray(old) ? old.filter((s) => !isRow(s)) : old,
    )
    return
  }
  // A new process: neither the old exit nor the old process's turn applies to it.
  changeExternalEvents(() => externalEvents.delete(key))
  const listed = queryClient
    .getQueriesData<MultiSession[]>({ queryKey: ['sessions-eager'] })
    .some(([, data]) => Array.isArray(data) && data.some(isRow))
  if (!listed) void queryClient.invalidateQueries({ queryKey: ['sessions-eager'] })
}

/**
 * Apply a `conversation_updated` frame to the cached conversation rows
 * (`['conversations', …]`, whichever shape the query holds). A frame carrying
 * `processLiveness` flips that row's liveness in place; one without it is a
 * line-driven ping and updates the count and last activity. A value this build
 * does not know is read as a line-driven ping. A row that is not cached yet is
 * fetched, since the list may have it on a page that was never loaded. A liveness
 * frame also updates the eager session list.
 */
export function applyConversationUpdate(
  queryClient: QueryClient,
  serverId: string,
  frame: ConversationUpdateFrame,
): void {
  const liveness =
    frame.processLiveness === 'alive' || frame.processLiveness === 'gone'
      ? frame.processLiveness
      : undefined
  let found = false

  const patch = (c: CachedConversation): CachedConversation => {
    if (c.id !== frame.conversationId || c.serverId !== serverId) return c
    found = true
    if (liveness === 'alive') return { ...c, ownership: 'external', processLiveness: 'alive' }
    if (liveness === 'gone') {
      const { processLiveness: _gone, ...rest } = c
      return rest
    }
    return { ...c, messageCount: frame.messageCount, lastActivity: frame.lastActivity }
  }

  queryClient.setQueriesData<ConversationCacheData>({ queryKey: ['conversations'] }, (old) => {
    if (Array.isArray(old)) return old.map(patch)
    if (old && 'pages' in old && Array.isArray(old.pages)) {
      return {
        ...old,
        pages: old.pages.map((p) =>
          Array.isArray(p?.conversations) ? { ...p, conversations: p.conversations.map(patch) } : p,
        ),
      }
    }
    if (old && 'conversations' in old && Array.isArray(old.conversations)) {
      return { ...old, conversations: old.conversations.map(patch) }
    }
    return old
  })

  if (!liveness) return
  applyLivenessToEagerSessions(queryClient, serverId, frame.conversationId, liveness)
  void queryClient.invalidateQueries({ queryKey: ['project-summaries'] })
  if (liveness === 'alive' && !found) refreshEagerConversations(queryClient)
}
