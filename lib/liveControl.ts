import type { ServerInfo } from '@/types/api'

/**
 * Connect live: typing into the tmux pane of an agent the user started in a
 * terminal, without adopting or restarting it. The streamer decides
 * everything that matters (binding, grant, lease, revisions); this module only
 * narrows what it sends to shapes this build knows, so a server that moved
 * ahead costs a degraded screen, never a crash.
 */

/** Keys the server's allowlist names. An unknown key from a newer server is dropped. */
export const LIVE_KEYS = [
  'enter',
  'escape',
  'tab',
  'shift_tab',
  'up',
  'down',
  'left',
  'right',
  'backspace',
  'interrupt',
] as const

export type LiveKey = (typeof LIVE_KEYS)[number]

export type LiveLeaseState = 'none' | 'held_by_you' | 'held_by_other'

export interface LiveControlStatus {
  available: boolean
  reason?: string
  canView: boolean
  canType: boolean
  bindingId?: string
  bindingRevision: number
  paneInMode: boolean
  keys: LiveKey[]
  lease: LiveLeaseState
}

export interface LiveScreen {
  bindingId: string
  cols: number
  rows: number
  lines: string[]
  screenRevision: string
  capturedAt: string
  truncated: boolean
}

export interface LiveLease {
  bindingId: string
  leaseId: string
  renewAfterMs: number
  revision: number
}

/** What GET /external-control sends, as loosely as JSON allows. */
export interface LiveControlStatusWire {
  available?: boolean
  reason?: string
  capabilities?: { screen?: boolean; input?: boolean }
  bindingId?: string
  bindingRevision?: number
  paneInMode?: boolean
  keys?: string[]
  lease?: { state?: string }
}

export interface LiveScreenWire {
  bindingId?: string
  cols?: number
  rows?: number
  lines?: string[]
  screenRevision?: string
  capturedAt?: string
  truncated?: boolean
}

export interface LiveLeaseWire {
  bindingId?: string
  leaseId?: string
  renewAfterMs?: number
  revision?: number
}

/** Typing needs the phase 2 server: one that only serves the screen is read-only. */
export function serverSupportsLiveControl(info: ServerInfo | null | undefined): boolean {
  const ec = info?.externalControl
  return ec?.input === true && ec.leases === true
}

const isKey = (k: string): k is LiveKey => (LIVE_KEYS as readonly string[]).includes(k)
const isCount = (n: number | undefined): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0

export function narrowLiveControlStatus(raw: LiveControlStatusWire | null | undefined): LiveControlStatus {
  const available = raw?.available === true
  const canView = available && raw?.capabilities?.screen === true
  const canType = canView && raw?.capabilities?.input === true && typeof raw?.bindingId === 'string'
  const leaseRaw = raw?.lease?.state
  const lease: LiveLeaseState =
    leaseRaw === 'held_by_you' || leaseRaw === 'held_by_other' ? leaseRaw : 'none'
  return {
    available,
    ...(typeof raw?.reason === 'string' ? { reason: raw.reason } : {}),
    canView,
    canType,
    ...(typeof raw?.bindingId === 'string' ? { bindingId: raw.bindingId } : {}),
    bindingRevision: isCount(raw?.bindingRevision) ? raw.bindingRevision : 0,
    paneInMode: raw?.paneInMode === true,
    keys: Array.isArray(raw?.keys) ? raw.keys.filter((k) => typeof k === 'string' && isKey(k)) : [],
    lease,
  }
}

/** Null when the body is not a screen this build can draw. */
export function narrowLiveScreen(raw: LiveScreenWire | null | undefined): LiveScreen | null {
  if (
    !raw ||
    typeof raw.bindingId !== 'string' ||
    typeof raw.screenRevision !== 'string' ||
    !Array.isArray(raw.lines)
  ) {
    return null
  }
  return {
    bindingId: raw.bindingId,
    cols: isCount(raw.cols) ? raw.cols : 0,
    rows: isCount(raw.rows) ? raw.rows : 0,
    lines: raw.lines.filter((l) => typeof l === 'string'),
    screenRevision: raw.screenRevision,
    capturedAt: typeof raw.capturedAt === 'string' ? raw.capturedAt : '',
    truncated: raw.truncated === true,
  }
}

const DEFAULT_RENEW_MS = 10_000

export function narrowLiveLease(raw: LiveLeaseWire | null | undefined): LiveLease | null {
  if (!raw || typeof raw.bindingId !== 'string' || typeof raw.leaseId !== 'string') return null
  // A renew period from the server is trusted only inside a sane band.
  const renew =
    isCount(raw.renewAfterMs) && raw.renewAfterMs >= 1_000 && raw.renewAfterMs <= 60_000
      ? raw.renewAfterMs
      : DEFAULT_RENEW_MS
  return {
    bindingId: raw.bindingId,
    leaseId: raw.leaseId,
    renewAfterMs: renew,
    revision: isCount(raw.revision) ? raw.revision : 0,
  }
}

/**
 * What a refused write means for the screen. Semantic values only: the
 * screen turns these into copy at render time.
 */
export type LiveProblem =
  | 'screen_changed'
  | 'revision_changed'
  | 'outcome_unknown'
  | 'lease_lost'
  | 'held_elsewhere'
  | 'binding_stale'
  | 'not_granted'
  | 'pane_busy'
  | 'rate_limited'
  | 'unavailable'
  | 'failed'

export function liveProblemFor(code: string | undefined): LiveProblem {
  switch (code) {
    case 'SCREEN_CHANGED':
      return 'screen_changed'
    case 'REVISION_CHANGED':
      return 'revision_changed'
    case 'OUTCOME_UNKNOWN':
    case 'TIMEOUT':
      return 'outcome_unknown'
    case 'LEASE_NOT_HELD':
      return 'lease_lost'
    case 'CONTROL_LEASE_HELD':
      return 'held_elsewhere'
    case 'EXTERNAL_BINDING_STALE':
      return 'binding_stale'
    case 'CONTROL_NOT_GRANTED':
      return 'not_granted'
    case 'INPUT_CONTEXT_UNVERIFIED':
      return 'pane_busy'
    case 'RATE_LIMITED':
      return 'rate_limited'
    case 'TMUX_UNAVAILABLE':
    case 'RECEIPTS_UNAVAILABLE':
    case 'EXTERNAL_CONTROL_DISABLED':
      return 'unavailable'
    default:
      return 'failed'
  }
}

/** A write whose keys may have landed. Never resent: the user looks first. */
export function isAmbiguous(problem: LiveProblem): boolean {
  return problem === 'outcome_unknown'
}

/** Problems that end the connection; the user has to connect again. */
export function endsConnection(problem: LiveProblem): boolean {
  return (
    problem === 'lease_lost' ||
    problem === 'held_elsewhere' ||
    problem === 'binding_stale' ||
    problem === 'not_granted' ||
    problem === 'unavailable'
  )
}

/** One per intended action: the server dedupes on it, so it must never be reused. */
export function newOperationId(random: () => number = Math.random, now: () => number = Date.now): string {
  const rand = Array.from({ length: 16 }, () => Math.floor(random() * 36).toString(36)).join('')
  return `op_${now().toString(36)}_${rand}`
}

/** Why Connect live is unavailable, grouped into what the user can do about it. */
export type LiveUnavailable =
  | 'needs_grant'
  | 'not_in_tmux'
  | 'provider_unsupported'
  | 'agent_changed'
  | 'host_not_ready'
  | 'other'

export function liveUnavailableFor(reason: string | undefined): LiveUnavailable {
  switch (reason) {
    case 'CONTROL_NOT_GRANTED':
    case 'INPUT_NOT_GRANTED':
    case 'DEVICE_CREDENTIAL_REQUIRED':
      return 'needs_grant'
    case 'NOT_IN_TMUX':
    case 'NOT_FOREGROUND':
    case 'AMBIGUOUS':
      return 'not_in_tmux'
    case 'PROVIDER_UNSUPPORTED':
      return 'provider_unsupported'
    case 'CONVERSATION_CHANGED':
    case 'IDENTITY_UNVERIFIED':
    case 'NOT_EXTERNAL':
      return 'agent_changed'
    case 'NOT_CONFIGURED':
    case 'TMUX_VERSION_UNSUPPORTED':
    case 'TMUX_UNAVAILABLE':
    case 'GRANTS_UNAVAILABLE':
      return 'host_not_ready'
    default:
      return 'other'
  }
}
