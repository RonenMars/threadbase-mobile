import { createApiForServer } from '@/services/api-client'
import {
  type LiveControlStatus,
  type LiveControlStatusWire,
  type LiveKey,
  type LiveLease,
  type LiveLeaseWire,
  type LiveScreen,
  type LiveScreenWire,
  narrowLiveControlStatus,
  narrowLiveLease,
  narrowLiveScreen,
} from '@/lib/liveControl'
import { NetworkError } from '@/services/api-client'

/**
 * `/api/sessions/:id/external-control*` on the streamer. Writes are sent with
 * `retry: false`: the server dedupes on operationId, but "no automatic
 * retry" is the contract — an input whose outcome is unknown is shown to the
 * user, not resent behind their back.
 */

const base = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/external-control`

export type LiveAction = { type: 'text'; text: string } | { type: 'key'; key: LiveKey }

export async function getLiveControlStatus(serverId: string, sessionId: string): Promise<LiveControlStatus> {
  const raw = await createApiForServer(serverId).get<LiveControlStatusWire>(base(sessionId))
  return narrowLiveControlStatus(raw)
}

export async function getLiveScreen(serverId: string, sessionId: string): Promise<LiveScreen> {
  const raw = await createApiForServer(serverId).get<LiveScreenWire>(`${base(sessionId)}/screen`)
  const screen = narrowLiveScreen(raw)
  if (!screen) throw new NetworkError('Unreadable screen from server', 'BAD_SCREEN')
  return screen
}

export async function connectLive(serverId: string, sessionId: string, bindingId: string): Promise<LiveLease> {
  const raw = await createApiForServer(serverId).post<LiveLeaseWire>(
    `${base(sessionId)}/connect`,
    { bindingId },
    { retry: false },
  )
  const lease = narrowLiveLease(raw)
  if (!lease) throw new NetworkError('Unreadable lease from server', 'BAD_LEASE')
  return lease
}

export async function renewLive(serverId: string, sessionId: string, lease: Pick<LiveLease, 'bindingId' | 'leaseId'>): Promise<LiveLease> {
  const raw = await createApiForServer(serverId).post<LiveLeaseWire>(
    `${base(sessionId)}/renew`,
    { bindingId: lease.bindingId, leaseId: lease.leaseId },
    { retry: false },
  )
  const next = narrowLiveLease(raw)
  if (!next) throw new NetworkError('Unreadable lease from server', 'BAD_LEASE')
  return next
}

/** Releases the lease only. The agent keeps running on the desktop. */
export async function disconnectLive(serverId: string, sessionId: string, lease: Pick<LiveLease, 'bindingId' | 'leaseId'>): Promise<void> {
  await createApiForServer(serverId).post(
    `${base(sessionId)}/disconnect`,
    { bindingId: lease.bindingId, leaseId: lease.leaseId },
    { retry: false },
  )
}

export interface LiveInputRequest {
  bindingId: string
  leaseId: string
  operationId: string
  expectedRevision: number
  screenRevision: string
  action: LiveAction
}

/** The binding's new input revision. Accepted means tmux took it, not that the agent acted. */
export async function sendLiveInput(serverId: string, sessionId: string, body: LiveInputRequest): Promise<number> {
  const raw = await createApiForServer(serverId).post<{ revision?: number }>(
    `${base(sessionId)}/input`,
    body,
    { retry: false },
  )
  return typeof raw?.revision === 'number' ? raw.revision : body.expectedRevision + 1
}
