import { isExternalLive } from '@/lib/externalSession'
import type { AgentPhase, Session, SessionLifecycle, SessionStatus, UnavailableReason } from '@/types/api'

/**
 * Wire statuses this build knows how to render. Wider than `SessionStatus`:
 * the streamer also emits the terminal/hold values below, which
 * `deriveSessionPresentation` handles explicitly.
 */
const UNDERSTOOD_STATUSES: readonly string[] = [
  'running',
  'waiting_input',
  'idle',
  'on_hold',
  'completed',
  'failed',
]

/**
 * A server can emit a status this build has never heard of (CLAUDE.md →
 * "Server contract — degrade, don't break"). Flatten anything unrecognised to
 * `idle` at the parsing boundary so it never reaches code that assumes the
 * union is exhaustive. The cast covers the values above that the declared
 * three-value union does not yet name.
 */
export function narrowSessionStatus(status: string): SessionStatus {
  return (UNDERSTOOD_STATUSES.includes(status) ? status : 'idle') as SessionStatus
}

/**
 * Canonical session/conversation presentation kinds for hub rows, badges, and
 * the session status bar. Derived only from existing wire fields — no private API.
 */
export type SessionKind =
  | 'managed_live'
  | 'external_live'
  | 'historical'
  | 'resumed'
  | 'on_hold'
  | 'completed'
  | 'starting'
  | 'unavailable'
  | 'stale'
  | 'idle'

export type SessionColorToken = 'running' | 'waiting' | 'completed' | 'idle' | 'failed'

/**
 * The five words a list row may render (docs/design/session-list). The 15
 * `SessionStatusLabel` values remain for filter sheets and other 15-word copy.
 */
export type SessionTier = 'needsYou' | 'working' | 'resumable' | 'cantResume' | 'external'

export type SessionConfidence = 'process' | 'jsonl' | 'status' | 'unknown'

export interface SessionCapabilities {
  canSendInput: boolean
  canCancel: boolean
  canOvertake: boolean
  canResume: boolean
  isExternalOnly: boolean
}

export type SessionStatusLabel =
  | 'running'
  | 'waiting'
  | 'idle'
  | 'externalLive'
  | 'historical'
  | 'interrupted'
  | 'interruptedWaiting'
  | 'resumed'
  | 'onHold'
  | 'completed'
  | 'failed'
  | 'unavailablePath'
  | 'unavailableWorktree'
  | 'stale'
  | 'starting'

export type ExternalTurnState = 'working' | 'waiting' | 'idle'

export interface SessionPresentation {
  kind: SessionKind
  statusLabel: SessionStatusLabel
  live: boolean
  externalLive: boolean
  colorToken: SessionColorToken
  tier: SessionTier
  confidence: SessionConfidence
  activityAt: string | null
  capabilities: SessionCapabilities
  /** Server-derived agent phase, already gated on `live`. Null when there is none. */
  subStatus: AgentPhase | null
  /** What a live External session's agent is doing; null when not known. */
  externalTurnState: ExternalTurnState | null
}

/** Fields the presentation helper needs from a session (or session-like) row. */
export type SessionPresentationInput = {
  /** Runtime may still emit legacy / on_hold values not in SessionStatus. */
  status: string
  ownership?: 'managed' | 'external' | 'historical'
  processLiveness?: 'alive' | 'gone' | 'unknown'
  interruptedStatus?: 'running' | 'waiting_input'
  activity?: { state: 'active_writing' | 'quiet'; lastEventAt: string; source: 'jsonl' }
  pid?: number
  ptyAttached?: boolean
  resumedFromConversationId?: string | null
  completedAt?: string
  failureReason?: string
  /** Process-lifetime axis from the streamer. Additive; older servers omit it. */
  lifecycle?: SessionLifecycle
  externalTurn?: Session['externalTurn']
  /** Agent phase within a running turn. Optional here: session-like rows omit it. */
  subStatus?: AgentPhase | null
  /**
   * True while a permission or question gate is open. Additive; absent or
   * anything but `true` means today's behavior (status alone decides waiting).
   */
  hasOpenPrompt?: boolean
}

export interface ConversationPresentationInput {
  resumable?: boolean | null
  unavailableReason?: UnavailableReason | null
}

function isExternalSession(s: Pick<SessionPresentationInput, 'ownership'>): boolean {
  return s.ownership === 'external'
}

const EXTERNAL_ONLY: SessionCapabilities = {
  canSendInput: false,
  canCancel: false,
  canOvertake: false,
  canResume: false,
  isExternalOnly: true,
}

const MANAGED_LIVE_CAPS: SessionCapabilities = {
  canSendInput: true,
  canCancel: true,
  canOvertake: false,
  canResume: false,
  isExternalOnly: false,
}

const IDLE_MANAGED_CAPS: SessionCapabilities = {
  canSendInput: false,
  canCancel: false,
  canOvertake: false,
  canResume: false,
  isExternalOnly: false,
}

function confidenceFor(session: SessionPresentationInput): SessionConfidence {
  if (session.processLiveness === 'alive' || session.processLiveness === 'gone') return 'process'
  if (session.activity?.source === 'jsonl') return 'jsonl'
  if (session.status) return 'status'
  return 'unknown'
}

function activityAtFor(session: SessionPresentationInput): string | null {
  return session.activity?.lastEventAt ?? session.completedAt ?? null
}

const AGENT_PHASES: AgentPhase[] = ['thinking', 'streaming', 'hooks', 'acting', 'working']

/**
 * `promptCount` only counts prompts sent through the app, so it is 0 for a
 * session started elsewhere. Servers that keep `messageCount` current send the
 * real total; older ones fall back to the prompt count.
 */
export function sessionMessageCount(session: Pick<Session, 'messageCount' | 'promptCount'>): number {
  return session.messageCount ?? session.promptCount
}

export function isAgentPhase(value: string | null | undefined): value is AgentPhase {
  return value != null && (AGENT_PHASES as string[]).includes(value)
}

/**
 * Chat thinking indicator: a live turn the badge would call Working.
 *
 * `status: running` is not enough. A permission or question gate holds status
 * at `running` so the finished push does not fire mid-turn, and `hasOpenPrompt`
 * is what makes the badge say Needs you. The indicator follows that tier.
 */
export function isWorkingTurn(session: SessionPresentationInput | null | undefined): boolean {
  if (session?.status !== 'running') return false
  return deriveSessionPresentation(session).tier === 'working'
}

/**
 * Derive a single presentation model for badges, live pills, and action gates.
 */
export function deriveSessionPresentation(
  session: SessionPresentationInput,
): SessionPresentation {
  const presentation = classifySession(session)
  // Gate the phase on `live` here, so no caller re-derives liveness and no phase
  // can render beside a badge that says Idle / External / Stale. An unrecognised
  // value from a newer server means "no phase" — never coerce it.
  return {
    ...presentation,
    tier: tierFor(presentation),
    subStatus:
      presentation.live && isAgentPhase(session.subStatus) ? session.subStatus : null,
    externalTurnState: presentation.externalLive
      ? externalTurnStateFor(session.externalTurn?.state)
      : null,
  }
}

// Matched by equality, so a state a newer server sends reads as not known.
function externalTurnStateFor(state: string | undefined): ExternalTurnState | null {
  if (state === 'busy' || state === 'shell') return 'working'
  if (state === 'waiting' || state === 'idle') return state
  return null
}

function tierFor(
  p: Pick<SessionPresentation, 'kind' | 'live' | 'externalLive' | 'colorToken'>,
): SessionTier {
  if (p.externalLive) return 'external'
  if (p.kind === 'unavailable' || p.colorToken === 'failed') return 'cantResume'
  if (p.live) return p.colorToken === 'waiting' ? 'needsYou' : 'working'
  // Pre-attach: the process is being spawned, so it belongs with Working.
  if (p.kind === 'starting') return 'working'
  return 'resumable'
}

export function tierColorToken(tier: SessionTier): SessionColorToken {
  switch (tier) {
    case 'needsYou':
      return 'waiting'
    case 'working':
      return 'running'
    case 'external':
      return 'completed'
    case 'cantResume':
      return 'failed'
    case 'resumable':
      return 'idle'
  }
}

function classifySession(
  session: SessionPresentationInput,
): Omit<SessionPresentation, 'subStatus' | 'tier' | 'externalTurnState'> {
  const external = isExternalSession(session)
  const externalAlive = external && isExternalLive(session)
  const status = session.status
  const confidence = confidenceFor(session)
  const activityAt = activityAtFor(session)
  const resumed = Boolean(session.resumedFromConversationId)

  // Pre-attach: the streamer has the session but no PTY yet, so its `status`
  // is still `idle`. Without this branch it reads as a plain idle row.
  if (session.lifecycle === 'starting') {
    return {
      kind: 'starting',
      statusLabel: 'starting',
      live: false,
      externalLive: false,
      colorToken: 'running',
      confidence,
      activityAt,
      capabilities: IDLE_MANAGED_CAPS,
    }
  }

  if (status === 'on_hold') {
    return {
      kind: 'on_hold',
      statusLabel: 'onHold',
      live: false,
      externalLive: false,
      colorToken: 'waiting',
      confidence,
      activityAt,
      capabilities: { ...IDLE_MANAGED_CAPS, canSendInput: false, canCancel: true },
    }
  }

  // Prefer streamer `lifecycle` when present — `completedAt` is stamped on both
  // a real exit and a hold, so it cannot separate these two branches.
  if (session.lifecycle === 'completed' || session.lifecycle === 'failed') {
    return {
      kind: 'completed',
      statusLabel:
        session.lifecycle === 'failed' || session.failureReason
          ? 'failed'
          : 'completed',
      live: false,
      externalLive: false,
      colorToken:
        session.lifecycle === 'failed' || session.failureReason ? 'failed' : 'completed',
      confidence,
      activityAt,
      capabilities: IDLE_MANAGED_CAPS,
    }
  }

  if (status === 'completed' || status === 'failed') {
    if (status === 'failed' || session.failureReason) {
      return {
        kind: 'completed',
        statusLabel: 'failed',
        live: false,
        externalLive: false,
        colorToken: 'failed',
        confidence,
        activityAt,
        capabilities: IDLE_MANAGED_CAPS,
      }
    }
    return {
      kind: 'completed',
      statusLabel: 'completed',
      live: false,
      externalLive: false,
      colorToken: 'completed',
      confidence,
      activityAt,
      capabilities: IDLE_MANAGED_CAPS,
    }
  }

  if (externalAlive) {
    return {
      kind: 'external_live',
      statusLabel: 'externalLive',
      live: true,
      externalLive: true,
      colorToken: 'completed',
      confidence: session.processLiveness ? 'process' : confidence,
      activityAt,
      capabilities: EXTERNAL_ONLY,
    }
  }

  if (external && session.processLiveness === 'gone') {
    return {
      kind: 'stale',
      statusLabel: 'stale',
      live: false,
      externalLive: false,
      colorToken: 'idle',
      confidence: 'process',
      activityAt,
      capabilities: EXTERNAL_ONLY,
    }
  }

  // Held / rehydrated / historical: no live process, resume from conversation.
  // `lifecycle: "resumable"` is the streamer's signal for a hold (and for
  // rehydrated stubs); do not conflate it with `completed` / `failed`.
  if (
    session.lifecycle === 'resumable' ||
    session.ownership === 'historical' ||
    (external && !externalAlive)
  ) {
    // A rehydrated stub's `status` had to flatten to `idle`; `interruptedStatus`
    // is the streamer telling us what it was actually doing when it stopped it.
    // Label only — kind, colour and capabilities stay put, so the row is still
    // idle and still needs a resume tap.
    const historicalStatusLabel: SessionStatusLabel =
      session.interruptedStatus === 'running'
        ? 'interrupted'
        : session.interruptedStatus === 'waiting_input'
          ? 'interruptedWaiting'
          : 'historical'
    return {
      kind: 'historical',
      statusLabel: historicalStatusLabel,
      live: false,
      externalLive: false,
      colorToken: 'idle',
      confidence,
      activityAt,
      capabilities: {
        ...EXTERNAL_ONLY,
        canResume: true,
      },
    }
  }

  if (status === 'running' || status === 'waiting_input') {
    // A permission/question gate holds `status: running` open for the duration
    // of the turn (#962: the "finished" push must not fire mid-turn), so the
    // turn axis alone cannot say "needs you". `hasOpenPrompt` is the session
    // object's own signal for that — fold it in here so label, colour and tier
    // (derived from colorToken below) agree.
    const gated = session.hasOpenPrompt === true
    const waiting = status === 'waiting_input' || gated
    if (resumed) {
      // A resumed session otherwise always reads "Resumed" (unlike managed_live,
      // it doesn't switch to "waiting" on status alone) — only an actual gate
      // overrides that label, so a plain waiting_input resume is unaffected.
      return {
        kind: 'resumed',
        statusLabel: gated ? 'waiting' : 'resumed',
        live: true,
        externalLive: false,
        colorToken: waiting ? 'waiting' : 'running',
        confidence,
        activityAt,
        capabilities: MANAGED_LIVE_CAPS,
      }
    }
    return {
      kind: 'managed_live',
      statusLabel: waiting ? 'waiting' : 'running',
      live: true,
      externalLive: false,
      colorToken: waiting ? 'waiting' : 'running',
      confidence,
      activityAt,
      capabilities: MANAGED_LIVE_CAPS,
    }
  }

  return {
    kind: 'idle',
    statusLabel: 'idle',
    live: false,
    externalLive: false,
    colorToken: 'idle',
    confidence,
    activityAt,
    capabilities: IDLE_MANAGED_CAPS,
  }
}

export type FailureTitleKind = 'failedToStart' | 'endedWithError'

/**
 * "Failed to start" is only true of a session that never took a prompt.
 * A session that ran and then died still carries a `failureReason` (and older
 * streamers also keep a cleared Codex usage-limit reason) — that session ended
 * with an error, it did not fail to start. Semantic only; the caller resolves
 * the copy with `t()`.
 */
export function failureTitleKind(promptCount: number | undefined): FailureTitleKind {
  return !promptCount ? 'failedToStart' : 'endedWithError'
}

export function deriveConversationPresentation(
  conversation: ConversationPresentationInput,
): SessionPresentation | null {
  if (conversation.resumable === false && conversation.unavailableReason) {
    return {
      kind: 'unavailable',
      statusLabel:
        conversation.unavailableReason === 'worktree_removed'
          ? 'unavailableWorktree'
          : 'unavailablePath',
      live: false,
      externalLive: false,
      colorToken: 'failed',
      tier: 'cantResume',
      confidence: 'status',
      activityAt: null,
      capabilities: {
        canSendInput: false,
        canCancel: false,
        canOvertake: false,
        canResume: false,
        isExternalOnly: true,
      },
      subStatus: null,
      externalTurnState: null,
    }
  }
  return null
}

/** Shared “is this row live?” including external-alive. */
export function isPresentationLive(session: SessionPresentationInput): boolean {
  return deriveSessionPresentation(session).live
}

export type SessionPhase = 'starting' | 'live' | 'ended' | 'resumable'

/**
 * Coarse client phase derived from the streamer's `lifecycle` when present.
 *
 * `ptyAttached === false && status === 'idle'` is ambiguous on its own: it is
 * equally true of a held (still-resumable) session and one that has genuinely
 * ended, and `completedAt` is stamped on both. Prefer `lifecycle`.
 *
 * Without `lifecycle`, fall back to attach/status only — never to `completedAt`.
 */
export function sessionPhase(s: SessionPresentationInput): SessionPhase {
  switch (s.lifecycle) {
    case 'attached':
    case 'detached':
    case 'orphaned':
      return 'live'
    case 'resumable':
      return 'resumable'
    case 'completed':
    case 'failed':
      return 'ended'
    default:
      break
  }
  if (s.ptyAttached) return 'live'
  return s.status === 'idle' ? 'starting' : 'live'
}

/**
 * Conversation history is the right surface when there is no live process to
 * attach to — both a genuine end and a hold/rehydrate (resume lives there).
 */
export function sessionOpensAsHistory(s: SessionPresentationInput): boolean {
  if (s.lifecycle != null) {
    const phase = sessionPhase(s)
    return phase === 'ended' || phase === 'resumable'
  }
  return s.ptyAttached === false && s.status === 'idle'
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The conversation a session opens as, or null when the session screen is the
 * right surface. Shared by the session screen and the push tap so both agree.
 *
 * External sessions always open as their conversation, as the list does: the
 * streamer reports them `detached`, which reads as live, yet there is no PTY
 * here to show, so the session screen fell through to "Session ended".
 *
 * A managed session opens as history only when it has a conversation, not by
 * promptCount, which counts only prompts sent through the app.
 */
export function historyConversationIdFor(
  s: SessionPresentationInput & {
    id: string
    boundConversationId?: string | null
    conversationId?: string | null
  },
): string | null {
  const convId = s.boundConversationId ?? s.conversationId ?? s.id
  if (!UUID_RE.test(convId)) return null
  if (s.ownership === 'external') return convId
  const hasConversation = !!(s.boundConversationId ?? s.conversationId)
  return hasConversation && sessionOpensAsHistory(s) ? convId : null
}
