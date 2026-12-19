import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createApiForServer } from '@/services/api-client'
import type { BrowseResponse, MkdirResponse, Session } from '@/types/api'
import type { ProviderName } from '@/constants/providers'
import { clientLog } from '@/lib/clientLog'

export function browseQueryKey(serverId: string, path: string) {
  return ['browse', serverId, path] as const
}

export function fetchBrowse(serverId: string, path: string): Promise<BrowseResponse> {
  return createApiForServer(serverId).get<BrowseResponse>(`/api/browse?path=${encodeURIComponent(path)}`)
}

export function useBrowse(serverId: string, path: string) {
  return useQuery<BrowseResponse>({
    queryKey: browseQueryKey(serverId, path),
    queryFn: () => fetchBrowse(serverId, path),
    enabled: !!serverId,
  })
}

export function useCreateDirectory(serverId: string) {
  const qc = useQueryClient()
  const api = createApiForServer(serverId)

  return useMutation<MkdirResponse, Error, { parentPath: string; name: string }>({
    mutationFn: async ({ parentPath, name }) => {
      return api.post<MkdirResponse>('/api/browse/mkdir', { path: parentPath, name })
    },
    onSuccess: (_data, { parentPath }) => {
      const invalidateKey = ['browse', serverId, parentPath]
      qc.invalidateQueries({ queryKey: invalidateKey })
    },
  })
}

/** `/api/sessions/start` result: a ready session, or the async
 * fire-and-forget shape when the server times out waiting for readiness. */
export type StartSessionResult = { kind: 'ready'; session: Session } | { kind: 'pending'; id: string }

type StartSessionResponse =
  | { session: Session }
  | { id: string; status: 'pending' }
  | Session

function classifyStartSessionResponse(res: StartSessionResponse): StartSessionResult {
  if ('session' in res && res.session && typeof res.session === 'object' && 'id' in res.session) {
    return { kind: 'ready', session: res.session }
  }
  if ('status' in res && res.status === 'pending' && typeof res.id === 'string') {
    return { kind: 'pending', id: res.id }
  }
  if ('id' in res && typeof res.id === 'string') {
    return { kind: 'ready', session: res as Session }
  }
  clientLog.info('startSession', 'unexpected /api/sessions/start response shape', { res })
  throw new Error('Unexpected /api/sessions/start response shape')
}

// The server's own ready-wait is 10s (START_READY_TIMEOUT_MS) before it falls
// back to the 202-pending shape — this must exceed that with margin so the
// client never aborts first. Retry is disabled: start is non-idempotent, and
// retrying a timed-out request spawns a second PTY server-side.
// Exported so /session/new can render the countdown against the same budget.
export const START_SESSION_TIMEOUT_MS = 15_000

export interface StartSessionVars {
  path: string
  projectName?: string
  provider?: ProviderName
  additionalPaths?: string[]
  /** Multi-agent only: the flow to run. Absent starts an ordinary session. */
  flow?: string
  /** Multi-agent only: the conversation the run continues. */
  conversationId?: string
  /** Multi-agent only: starts the first run together with the session. */
  message?: string
  /** One value per start the person asked for, so a repeat returns the first session. */
  idempotencyKey?: string
}

export function useStartSession(serverId: string) {
  const qc = useQueryClient()
  const api = createApiForServer(serverId)

  return useMutation<
    StartSessionResult,
    Error,
    StartSessionVars
  >({
    mutationFn: async (vars) => {
      const res = await api.post<StartSessionResponse>('/api/sessions/start', vars, {
        timeoutMs: START_SESSION_TIMEOUT_MS,
        retry: false,
      })
      const classified = classifyStartSessionResponse(res)
      clientLog.info('startSession', 'start response classified', {
        serverId,
        kind: classified.kind,
        id: classified.kind === 'ready' ? classified.session.id : classified.id,
      })
      return classified
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sessions'] })
      qc.invalidateQueries({ queryKey: ['sessions-eager'] })
    },
  })
}
