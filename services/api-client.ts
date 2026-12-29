import { readApiJson } from './api-payload-diagnostics'
import { useQueryRecoveryStore } from '@/stores/query-recovery'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { getDeviceClientId } from './device-id'
import { clientLog } from '@/lib/clientLog'
import { getServerWarmupState, getWarmingMarker, WARMING_HEADER } from './server-warmup'
import { mark as traceMark, isTracing } from '@/lib/openTrace'
import { isProviderName, type ProviderName } from '@/constants/providers'
import type {
  AttemptOutput,
  CacheAlert,
  CacheAlertResolveAction,
  ClaudeFlagsConfig,
  ClaudeFlagValues,
  FeatureFlagsConfig,
  FlowsResponse,
  RunState,
  ServerWarmupState,
} from '@/types/api'
import type { FlowDefinition } from '@threadbase-sh/agent-types'
import { pendingRequests, type StartAnswer, type StartRequest } from './run-requests'
import { authedFetch, selectCredential, AuthError, EnvelopeError, serverUrl } from './authed-fetch'

export { AuthError }

export class NetworkError extends Error {
  code?: string
  warmupState?: ServerWarmupState
  /** The HTTP status the server actually returned, when there was one — undefined for a request that never reached the server. */
  status?: number
  /** How long the server asked the client to wait before retrying (429 `SESSION_BUSY`). */
  retryAfterMs?: number
  constructor(message: string, code?: string, warmupState?: ServerWarmupState, status?: number) {
    super(message)
    this.name = 'NetworkError'
    this.code = code
    this.warmupState = warmupState
    this.status = status
  }
}

export class NotFoundError extends Error {
  /** Always 404 — carried so `classifyError` can reach its 404 branch. Without it a
   * NotFoundError fell through to the generic default, and a missing conversation was
   * reported as "Retry usually fixes it" with an empty error-code row. */
  readonly status = 404
  readonly code = 'HTTP_404'
  /** The request path, kept as a field so callers can log it without parsing `message`. */
  readonly path: string
  constructor(path: string) {
    super(`Not found: ${path}`)
    this.name = 'NotFoundError'
    this.path = path
  }
}

export class SessionNotFoundError extends Error {
  constructor(public sessionId: string) {
    super(`Session not found: ${sessionId}`)
    this.name = 'SessionNotFoundError'
  }
}

/**
 * Which signals the server used to decide a conversation is busy. `file_handle`
 * is the Codex exact-rollout probe: another process holds the session's JSONL
 * open right now.
 */
export type ConversationBusyDetectedBy =
  | 'jsonl_mtime'
  | 'process_argv'
  | 'process_cwd'
  | 'file_handle'

/** Provider-specific cause of the collision, when the server names one. */
export type ConversationBusyReasonCode = 'CODEX_SESSION_ACTIVE' | 'MUSE_SESSION_ACTIVE'

/**
 * Soft 409 from `POST /api/sessions/resume`: the conversation looks like it may
 * still be open elsewhere (e.g. an external CLI writing its JSONL). Carries the
 * structured payload so callers can name what was detected and offer only the
 * recovery actions the server actually allows.
 *
 * `canForce` / `canTakeOver` / `canFork` are authoritative when the server sends
 * them. Older streamers omit them, so the defaults reproduce the Claude Code
 * flow that shipped before they existed: force allowed, take-over only when a
 * real process was matched, no fork. A malformed (non-boolean) field falls back
 * to the same default rather than being read as permission.
 */
export class ConversationBusyError extends Error {
  detectedBy: ConversationBusyDetectedBy[]
  lastActivityMs: number | null
  likelyOwner: 'external' | 'unknown'
  reasonCode: ConversationBusyReasonCode | null
  provider: ProviderName | null
  canForce: boolean
  canTakeOver: boolean
  canFork: boolean
  constructor(
    message: string,
    payload: {
      detectedBy?: unknown
      lastActivityMs?: unknown
      likelyOwner?: unknown
      reasonCode?: unknown
      provider?: unknown
      canForce?: unknown
      canTakeOver?: unknown
      canFork?: unknown
    } = {},
  ) {
    super(message)
    this.name = 'ConversationBusyError'
    this.detectedBy = Array.isArray(payload.detectedBy)
      ? (payload.detectedBy.filter((d) => typeof d === 'string') as ConversationBusyDetectedBy[])
      : []
    this.lastActivityMs = typeof payload.lastActivityMs === 'number' ? payload.lastActivityMs : null
    this.likelyOwner = payload.likelyOwner === 'external' ? 'external' : 'unknown'
    this.reasonCode =
      payload.reasonCode === 'CODEX_SESSION_ACTIVE' || payload.reasonCode === 'MUSE_SESSION_ACTIVE'
        ? payload.reasonCode
        : null
    this.provider =
      typeof payload.provider === 'string' && isProviderName(payload.provider)
        ? payload.provider
        : null
    this.canForce = typeof payload.canForce === 'boolean' ? payload.canForce : true
    this.canTakeOver =
      typeof payload.canTakeOver === 'boolean'
        ? payload.canTakeOver
        : this.likelyOwner === 'external'
    this.canFork = typeof payload.canFork === 'boolean' ? payload.canFork : false
  }
}

/**
 * Reason POST /api/sessions/:id/answer sends on a 409 when the question's menu
 * already closed on the host (streamer commit bbc1568) — the common, benign
 * case: the server also broadcasts `question_cancelled`, which dismisses the
 * question card on its own. That endpoint sends `reason`, not `code`; folded
 * into `code` below (see the reason fallback in request()) so callers only
 * ever need to check one field.
 */
export const QUESTION_GONE_CODE = 'question_gone'

/**
 * Every reason POST /answer gives for "this question can no longer be
 * answered". They differ only in how the server noticed — the menu closed
 * (`question_gone`), the pending entry was already dropped
 * (`no_pending_question`), or the client answered with a stale id
 * (`tool_use_mismatch`) — and mean one thing to the user.
 *
 * Retrying any of them is pointless, and worse than pointless: the server drops
 * the pending question on the first 409, so a retry answers `no_pending_question`
 * and the settled error no longer says why it actually failed.
 */
const QUESTION_CLOSED_CODES: readonly string[] = [
  QUESTION_GONE_CODE,
  'no_pending_question',
  'tool_use_mismatch',
]

export function isQuestionClosedError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code !== undefined && QUESTION_CLOSED_CODES.includes(err.code)
}

/**
 * Every reason POST /api/sessions/:id/permission/answer gives for "this gate can
 * no longer be answered": no gate is open (`gate_closed`), one is open but its
 * contentKey differs (`gate_mismatch`), or the index is out of range for the
 * open gate (`unknown_option`). Sent as `reason`, folded into `code` by
 * request(), exactly like the /answer route above.
 *
 * Membership in this list is the whole classification — never the status class,
 * and never merely that a `reason` came back. The 400 the route sends for a
 * malformed body carries a free-text `reason` rather than one of these, so it
 * falls through to retryable by construction. That is the safe direction: the
 * expensive mistake is dismissing a card whose gate is genuinely still open,
 * not leaving up a card whose gate has closed. An unrecognised code keeps the
 * card.
 *
 * This list decides only whether to retry: all three are deterministic for the
 * payload sent. Whether the card comes down is isPermissionGateClosedError.
 */
const PERMISSION_REJECTED_CODES: readonly string[] = [
  'gate_closed',
  'gate_mismatch',
  'unknown_option',
]

export function isPermissionAnswerRejectedError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code !== undefined && PERMISSION_REJECTED_CODES.includes(err.code)
}

// The streamer deletes its pendingPermission — the gate that makes /input answer
// 409 prompt_pending — only on `gate_closed` (sessions.handlers.ts gateClosed()).
// On `gate_mismatch` and `unknown_option` it keeps that gate open, broadcasts
// nothing, and tells the requesting client to clear its card. Both sides agreed
// that contract and it was wrong: the card went, the gate stayed, and /input
// kept refusing with nothing left on screen to answer (#954). So only this code
// may clear and suppress the card; for the other two useQuestionAnswer fetches
// the live gate instead.
export function isPermissionGateClosedError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code === 'gate_closed'
}

/**
 * Reason POST /api/sessions/:id/input gives on a 409 when composer text was
 * refused because a permission gate or AskUserQuestion is open: the PTY's
 * cursor is on the picker, so the text would have committed the highlighted
 * option. Zero bytes were written. Retrying cannot help — the card has to be
 * answered or dismissed first — and the draft must stay in the composer.
 */
export const PROMPT_PENDING_CODE = 'prompt_pending'

export function isPromptPendingError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code === PROMPT_PENDING_CODE
}

/**
 * Reasons POST /answer gives on a 400 for an answer this client cannot give in
 * a shape the server will write: a multi-question form or multi-select
 * question (`unsupported_prompt_shape`), or a missing answer
 * (`incomplete_answer`). The question is still open — it can be answered in the
 * terminal — so these are deliberately NOT closed codes: the card stays up and
 * `message` carries the server's guidance. They are deterministic, so a retry
 * only delays the message.
 */
const ANSWER_REFUSED_CODES: readonly string[] = [
  'unsupported_prompt_shape',
  'incomplete_answer',
  // "Type something." text the server will not type: empty, too long, or
  // holding a control character. Nothing was written.
  'invalid_text',
  // 409: the field never took the cursor or the text never painted, so Enter
  // was not sent and the card is still open. Retrying is the user's call, with
  // their text still in the card.
  'text_field_timeout',
]

export function isAnswerRefusedError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code !== undefined && ANSWER_REFUSED_CODES.includes(err.code)
}

/**
 * POST /api/sessions/:id/prompt/answer — the provider-neutral route — answers
 * every refusal as `{ ok: false, code }`; `code` is folded into NetworkError.code
 * like `reason` is for the legacy routes. Three verdicts:
 *
 * closed — the prompt can no longer be answered by anyone: the card comes down
 * with a calm notice. `prompt_not_found` is here because it is also what an
 * answer retry gets once the server has pruned the record.
 *
 * stale — the answer targeted a prompt or option that has since changed
 * (`prompt_revision_mismatch`, or an id the server no longer knows). The prompt
 * itself is still open; the newer revision has already replaced the card, so
 * it stays up and the user answers again.
 *
 * Neither is retried: both are deterministic for the payload that was sent,
 * and the idempotency key makes a network retry a replay, not a second answer.
 */
const PROMPT_CLOSED_CODES: readonly string[] = [
  'already_resolved',
  'prompt_expired',
  'prompt_cancelled',
  'prompt_unavailable',
  'prompt_not_found',
]

const PROMPT_STALE_CODES: readonly string[] = [
  'prompt_revision_mismatch',
  'unknown_question',
  'unknown_option',
  'incomplete_answer',
  'unsupported_prompt_shape',
]

export function isPromptClosedError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code !== undefined && PROMPT_CLOSED_CODES.includes(err.code)
}

export function isPromptStaleError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code !== undefined && PROMPT_STALE_CODES.includes(err.code)
}

// A multi-question form answers with two more verdicts, both 409 and neither
// closed nor stale. form_not_ready wrote nothing and the prompt stays open, so
// trying again is the user's call. partly_answered wrote some keys and the
// server has marked the terminal unavailable: a second send would type into a
// half-answered form, so it is never offered and never retried.
export function isPromptFormNotReadyError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code === 'form_not_ready'
}

export function isPromptPartlyAnsweredError(err: Error | null): boolean {
  return err instanceof NetworkError && err.code === 'partly_answered'
}

const REQUEST_TIMEOUT_MS = 15000
// First attempt fails over to the silent retry sooner — a stalled connection
// shouldn't burn the full 15 s before the retry even starts.
const FIRST_ATTEMPT_TIMEOUT_MS = 8000

// Splits "response headers back" from "body read + parsed" for the conversation
// detail fetch — the two are one await in every caller, and only the trace
// needs them apart.
function isConversationDetail(path: string): boolean {
  return isTracing() && /^\/api\/conversations\/[^/?]+(\?|$)/.test(path)
}

function isWarmupFetchEndpoint(method: string, path: string): boolean {
  if (method !== 'GET') return false
  const pathname = path.split('?')[0]
  return pathname === '/api/sessions' ||
    pathname === '/api/sessions/count' ||
    pathname === '/api/sessions/recents' ||
    /^\/api\/sessions\/[^/]+$/.test(pathname) ||
    pathname === '/api/conversations' ||
    pathname === '/api/conversations/count' ||
    /^\/api\/conversations\/[^/]+$/.test(pathname)
}

function recordWarmupError(serverId: string, errorBody: unknown): ServerWarmupState | undefined {
  const warmupState = getServerWarmupState(errorBody) ?? undefined
  if (warmupState) {
    useServerFetchStatusStore.getState().recordWarmingUp(serverId, warmupState)
  }
  return warmupState
}

function recordWarmupOutcome(
  serverId: string,
  response: Response,
  body: { warming?: string } | null,
): void {
  const warming = getWarmingMarker(response.headers.get(WARMING_HEADER), body)
  if (warming) useServerFetchStatusStore.getState().recordWarmingUp(serverId, warming)
  else useServerFetchStatusStore.getState().recordReady(serverId)
}

async function request<T>(
  method: string,
  path: string,
  body: unknown | undefined,
  serverId: string,
  options: RequestOptions = {},
  retried = false,
): Promise<T> {
  try {
    return await sendRequest<T>(method, path, body, serverId, options, retried)
  } catch (error) {
    useQueryRecoveryStore.getState().noteFailedRequest({ serverId, method, path })
    throw error
  }
}

async function sendRequest<T>(
  method: string,
  path: string,
  body: unknown | undefined,
  serverId: string,
  options: RequestOptions = {},
  retried = false,
): Promise<T> {
  const server = useServersStore.getState().getServer(serverId)
  if (!server) throw new NetworkError(`Unknown server: ${serverId}`)

  const url = serverUrl(server, path)
  if (options.deviceOnly && selectCredential(server).kind !== 'device') {
    throw new Error('A paired device is required')
  }
  const isStartSession =
    path === '/api/sessions/start' ||
    path.startsWith('/api/sessions/start?') ||
    path === '/api/sessions/resume'

  // Combine the caller's signal (from React Query) with a per-request timeout
  // so a single hung page can't strand the eager-pagination loop. A caller can
  // override the timeout for slow endpoints (e.g. multi-server session fetch).
  const timeoutController = new AbortController()
  const timeoutMs = options.timeoutMs ?? (retried ? REQUEST_TIMEOUT_MS : FIRST_ATTEMPT_TIMEOUT_MS)
  const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs)
  const onCallerAbort = () => timeoutController.abort()
  if (options.signal) {
    if (options.signal.aborted) timeoutController.abort()
    else options.signal.addEventListener('abort', onCallerAbort)
  }

  const clientId = await getDeviceClientId()
  if (isStartSession) {
    clientLog.info('startSession', 'start request → server', {
      method,
      path,
      serverId,
      url,
      body,
      timeoutMs,
      retry: options.retry,
      retried,
      clientId,
    })
  }
  let response: Response
  const t0 = Date.now()
  const traced = isConversationDetail(path)
  if (traced) traceMark('request', `${path.split('?')[1] ?? 'no query params'}`)
  try {
    response = await authedFetch(server, path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Client-Id': clientId,
        ...options.headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: timeoutController.signal,
      cancelSignal: options.signal,
    })
  } catch (err) {
    // A rejected credential is not a network failure: retrying presents the
    // same key, and the retry would mask the AuthError as a NetworkError.
    if (err instanceof AuthError) throw err
    if (err instanceof EnvelopeError) throw err
    if (isStartSession) {
      clientLog.info('startSession', 'start request failed (network)', {
        method,
        path,
        serverId,
        url,
        elapsedMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
        aborted: timeoutController.signal.aborted,
        callerAborted: !!options.signal?.aborted,
        retried,
      })
    }
    // Don't retry if the caller aborted — that's an intentional cancellation.
    if (options.signal?.aborted) {
      throw new NetworkError('Request cancelled')
    }
    // Session start/resume are non-idempotent — retrying a timed-out request
    // spawns a second PTY. Callers of those endpoints pass retry: false.
    if (!retried && options.retry !== false) {
      return sendRequest(method, path, body, serverId, options, true)
    }
    // timeoutController (not a caller abort) fired — this was OUR timeout, not
    // a generic fetch failure. Tag it so callers can show a specific message
    // instead of a raw "fetch failed" string.
    const code = timeoutController.signal.aborted ? 'TIMEOUT' : undefined
    throw new NetworkError(`Failed to reach ${url}: ${String(err)}`, code)
  } finally {
    clearTimeout(timeoutId)
    options.signal?.removeEventListener('abort', onCallerAbort)
  }

  if (isStartSession) {
    clientLog.info('startSession', 'start response ← server', {
      method,
      path,
      serverId,
      status: response.status,
      ok: response.ok,
      elapsedMs: Date.now() - t0,
    })
  }

  if (response.status === 404) throw new NotFoundError(path)
  if (!response.ok) {
    let detail = ''
    let code: string | undefined
    let warmupState: ServerWarmupState | undefined
    // Hoisted out of the try so the 409 handler below can read the structured
    // collision payload, not just the flattened detail/code strings.
    let errBody: Record<string, unknown> | undefined
    try {
      errBody = await response.json()
      if (errBody?.error) detail = errBody.error as string
      if (errBody?.code) code = errBody.code as string
      else if (errBody?.reason) code = errBody.reason as string
      if (isWarmupFetchEndpoint(method, path)) warmupState = recordWarmupError(serverId, errBody)
      if (isStartSession) {
        clientLog.info('startSession', 'start response error body', {
          status: response.status,
          detail,
          code,
          errBody,
        })
      }
    } catch {}
    // Soft resume-collision: surface the structured payload as a typed error so
    // the caller can name what was detected and offer a force-override retry.
    if (response.status === 409 && code === 'CONVERSATION_BUSY') {
      throw new ConversationBusyError(detail || 'Conversation is busy', errBody ?? {})
    }
    const error = new NetworkError(detail || `Server returned ${response.status}`, code, warmupState, response.status)
    if (typeof errBody?.retryAfterMs === 'number') error.retryAfterMs = errBody.retryAfterMs
    throw error
  }

  // A 204 has no body, so response.json() would throw on a request that succeeded.
  if (response.status === 204) return undefined as T

  if (traced) traceMark('response', `HTTP ${response.status}`)
  const json = await readApiJson<T>(response, path)
  if (traced) traceMark('parsed')
  if (isWarmupFetchEndpoint(method, path)) {
    recordWarmupOutcome(serverId, response, json as { warming?: string } | null)
  }
  if (isStartSession) {
    const keys = json && typeof json === 'object' ? Object.keys(json as object) : []
    clientLog.info('startSession', 'start response body', {
      method,
      path,
      serverId,
      status: response.status,
      elapsedMs: Date.now() - t0,
      keys,
      body: json,
    })
  }
  return json
}

// Ends a running PTY session via POST /api/sessions/:id/stop (SIGINT), or
// /kill (SIGKILL) when `force` is set. `delete` also soft-deletes the cached
// conversation once the process is gone; the JSONL on disk is never touched.
// The server streams ndjson progress (`stopping` then `stopped`/`timeout`) for
// a live session, or returns plain JSON `{ status: "already_idle" }` if it was
// already stopped. Uses a direct fetch rather than request<T>() because that
// helper parses the body as JSON and throws on the ndjson stream. WS
// `session_update` drives the status to idle afterwards — callers should not
// set status locally.
export async function stopSession(
  serverId: string,
  sessionId: string,
  opts: { force?: boolean; delete?: boolean } = {},
): Promise<'stopped' | 'timeout' | 'already_idle'> {
  const server = useServersStore.getState().getServer(serverId)
  if (!server) throw new NetworkError(`Unknown server: ${serverId}`)

  const route = opts.force ? 'kill' : 'stop'
  // eslint-disable-next-line i18next/no-literal-string -- URL query, never rendered
  const query = opts.delete ? '?delete=true' : ''
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/${route}${query}`
  let response: Response
  try {
    response = await authedFetch(server, path, { method: 'POST' })
  } catch (err) {
    if (err instanceof AuthError) throw err
    if (err instanceof EnvelopeError) throw err
    throw new NetworkError(`Failed to reach ${serverUrl(server, path)}: ${String(err)}`)
  }

  if (response.status === 404) throw new SessionNotFoundError(sessionId)
  if (!response.ok) throw new NetworkError(`stop failed: ${response.status}`)

  const text = await response.text()

  if (response.headers.get('content-type')?.includes('application/json')) {
    const body = JSON.parse(text) as { status?: string }
    if (body.status === 'already_idle') return 'already_idle'
  }

  const last = text.trim().split('\n').filter(Boolean).at(-1)
  if (!last) return 'stopped'
  const event = JSON.parse(last) as { event?: string }
  return event.event === 'timeout' ? 'timeout' : 'stopped'
}

export type StopWhenIdleResult =
  | { status: 'armed' }
  | { status: 'killed' }
  | { status: 'watchers_present'; watcherCount: number }

// POST /api/sessions/:id/stop?when=idle: ends the session after the current
// turn instead of cutting it. Without `ignoreWatchers` the server refuses to arm
// while any socket (this phone's included) is subscribed, and a socket that
// subscribes later cancels the armed latch; with it, neither happens.
export async function stopSessionWhenIdle(
  serverId: string,
  sessionId: string,
  opts: { ignoreWatchers?: boolean } = {},
): Promise<StopWhenIdleResult> {
  // eslint-disable-next-line i18next/no-literal-string -- URL query, never rendered
  const query = opts.ignoreWatchers ? '?when=idle&ignoreWatchers=true' : '?when=idle'
  const body = await request<{ status?: string; watcherCount?: number }>(
    'POST',
    `/api/sessions/${encodeURIComponent(sessionId)}/stop${query}`,
    undefined,
    serverId,
    { retry: false },
  )
  if (body?.status === 'armed' || body?.status === 'killed') return { status: body.status }
  if (body?.status === 'watchers_present' && typeof body.watcherCount === 'number') {
    return { status: 'watchers_present', watcherCount: body.watcherCount }
  }
  throw new NetworkError(`stop when idle: unexpected response ${JSON.stringify(body)}`)
}

export interface HandoffResult {
  status: 'handed_off'
  /** Absent when the server has no tmux and resumed the agent straight in a terminal app. */
  tmuxSession?: string
  window?: string
  attachCommand?: string
  /** Present only when openTerminal was requested. */
  terminalOpened?: boolean
}

// POST /api/sessions/:id/handoff: the server stops the PTY and resumes the
// conversation in tmux. Not retried: a replay after the stop would find the
// session gone, and the server needs up to ~11 s for SIGINT, SIGKILL, the
// pane check and a terminal launch.
export async function handoffSession(
  serverId: string,
  sessionId: string,
  opts: { openTerminal?: boolean } = {},
): Promise<HandoffResult> {
  return createApiForServer(serverId).post<HandoffResult>(
    `/api/sessions/${encodeURIComponent(sessionId)}/handoff`,
    opts,
    { retry: false, timeoutMs: 15_000 },
  )
}

export async function listRunRequests(serverId: string): Promise<StartRequest[]> {
  try {
    return pendingRequests(await createApiForServer(serverId).get<{ requests: StartRequest[] }>('/api/run-requests'))
  } catch (error) {
    if (error instanceof NotFoundError) return []
    throw error
  }
}

export function answerRunRequest(serverId: string, requestId: string, answer: 'approve' | 'refuse') {
  return createApiForServer(serverId).post<StartAnswer>(
    `/api/run-requests/${encodeURIComponent(requestId)}/answer`,
    { answer },
    { retry: false, deviceOnly: true },
  )
}

// GET /api/flows. Any failure throws: the picker says the list could not be read
// and offers the default flow, so a 404 is not a separate case.
export async function getFlows(serverId: string): Promise<FlowDefinition[]> {
  return (await createApiForServer(serverId).get<FlowsResponse>('/api/flows')).flows
}

// GET /api/sessions/:id/run. Null when the session has no run, and when the
// server predates the route.
export async function getRunState(serverId: string, sessionId: string): Promise<RunState | null> {
  try {
    const api = createApiForServer(serverId)
    return (await api.get<{ run: RunState | null }>(`/api/sessions/${encodeURIComponent(sessionId)}/run`)).run
  } catch (e) {
    if (e instanceof NotFoundError) return null
    throw e
  }
}

export function getAttemptOutput(
  serverId: string,
  sessionId: string,
  step: string,
  attempt: number,
): Promise<AttemptOutput> {
  return createApiForServer(serverId).get<AttemptOutput>(
    `/api/sessions/${encodeURIComponent(sessionId)}/run/attempts/${encodeURIComponent(step)}/${attempt}`,
  )
}

// POST /api/sessions/:id/cancel ends the run and keeps the session. `/stop` would
// end the session, so the two must never be swapped. Stopping twice is harmless
// on the server, so this keeps the default retry after a lost connection.
export async function cancelRun(serverId: string, sessionId: string): Promise<void> {
  await createApiForServer(serverId).post(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`, {})
}

// Conditional GET that surfaces the response status + ETag to the caller.
// Used for the conversation-detail freshness check: send `If-None-Match` and
// short-circuit on `304 Not Modified` (empty body) so the cached copy is kept.
// Unlike request<T>(), a 304 is NOT an error — it returns { status: 304,
// body: null }. Degrades gracefully against servers that don't emit ETag:
// `etag` is simply null and callers send no `If-None-Match` next time.
async function requestWithMeta<T>(
  path: string,
  serverId: string,
  options: RequestOptions = {},
  retried = false,
): Promise<{ status: number; etag: string | null; body: T | null }> {
  const server = useServersStore.getState().getServer(serverId)
  if (!server) throw new NetworkError(`Unknown server: ${serverId}`)

  const url = serverUrl(server, path)

  const timeoutController = new AbortController()
  const timeoutMs = retried ? REQUEST_TIMEOUT_MS : FIRST_ATTEMPT_TIMEOUT_MS
  const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs)
  const onCallerAbort = () => timeoutController.abort()
  if (options.signal) {
    if (options.signal.aborted) timeoutController.abort()
    else options.signal.addEventListener('abort', onCallerAbort)
  }

  let response: Response
  const traced = isConversationDetail(path)
  if (traced) traceMark('request', `${path.split('?')[1] ?? 'no query params'}`)
  try {
    response = await authedFetch(server, path, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...options.headers,
      },
      signal: timeoutController.signal,
      cancelSignal: options.signal,
    })
  } catch (err) {
    if (err instanceof AuthError) throw err
    if (err instanceof EnvelopeError) throw err
    if (options.signal?.aborted) {
      throw new NetworkError('Request cancelled')
    }
    if (!retried) {
      return requestWithMeta<T>(path, serverId, options, true)
    }
    throw new NetworkError(`Failed to reach ${url}: ${String(err)}`)
  } finally {
    clearTimeout(timeoutId)
    options.signal?.removeEventListener('abort', onCallerAbort)
  }

  const etag = response.headers.get('etag')

  // 304: the cached copy is current. fetch() resolves (does not throw); the
  // body is empty, so don't call response.json().
  if (response.status === 304) {
    recordWarmupOutcome(serverId, response, null)
    if (traced) {
      traceMark('response', 'HTTP 304')
      traceMark('parsed', 'no body — cached page reused')
    }
    return { status: 304, etag, body: null }
  }

  // No 401 branch: authedFetch throws AuthError before returning, so a 401
  // never reaches here. The check that used to sit here was unreachable from
  // the moment every request started going through authedFetch (#701).
  if (response.status === 404) throw new NotFoundError(path)
  if (!response.ok) {
    let detail = ''
    let code: string | undefined
    let warmupState: ServerWarmupState | undefined
    try {
      const errBody = await response.json()
      if (errBody?.error) detail = errBody.error
      if (errBody?.code) code = errBody.code
      warmupState = recordWarmupError(serverId, errBody)
    } catch {}
    throw new NetworkError(detail || `Server returned ${response.status}`, code, warmupState, response.status)
  }

  recordWarmupOutcome(serverId, response, null)
  if (traced) traceMark('response', `HTTP ${response.status}`)
  const parsed = await readApiJson<T>(response, path)
  if (traced) traceMark('parsed')
  return { status: response.status, etag, body: parsed }
}

export interface RequestOptions {
  deviceOnly?: boolean
  signal?: AbortSignal
  /** Extra request headers, e.g. `If-None-Match` for conditional GETs. */
  headers?: Record<string, string>
  /**
   * Per-request timeout override (ms) for slow endpoints. When set it replaces
   * both the first-attempt and retry timeouts. Defaults to the shared
   * FIRST_ATTEMPT_TIMEOUT_MS / REQUEST_TIMEOUT_MS otherwise.
   */
  timeoutMs?: number
  /**
   * Set false to disable the automatic retry-once-on-network-failure behavior.
   * Required for non-idempotent requests (session start/resume) — a retry
   * after a timeout would spawn a second PTY server-side.
   */
  retry?: boolean
}

export interface ResponseWithMeta<T> {
  status: number
  etag: string | null
  body: T | null
}

export type ResolveCacheAlertResult =
  | { ok: true; action: CacheAlertResolveAction; pruned?: number; backupPath?: string }
  | { ok: true; alreadyResolved: true }
  | { ok: false; conflict: true; currentFingerprint: string }

// GET /api/cache/alert. A 404 means the server predates this feature — treat
// as "no alert" rather than an error (see cache-integrity-alert contract).
export async function getCacheAlert(serverId: string): Promise<CacheAlert | null> {
  try {
    const api = createApiForServer(serverId)
    const { pending } = await api.get<{ pending: CacheAlert | null }>('/api/cache/alert')
    return pending
  } catch (e) {
    if (e instanceof NotFoundError) return null
    throw e
  }
}

// GET /api/config/claude-flags. A 404 means the server predates this feature —
// return null so the UI hides the section entirely rather than erroring (same
// contract as getCacheAlert above).
export async function getClaudeFlags(serverId: string): Promise<ClaudeFlagsConfig | null> {
  try {
    const api = createApiForServer(serverId)
    return await api.get<ClaudeFlagsConfig>('/api/config/claude-flags')
  } catch (e) {
    if (e instanceof NotFoundError) return null
    throw e
  }
}

// GET /api/config/feature-flags. Read-only — the streamer resolves these at
// boot and ships no PUT. A 404 means the server predates feature flags; null
// lets the caller decide what a silent server implies rather than guessing here.
export async function getFeatureFlags(serverId: string): Promise<FeatureFlagsConfig | null> {
  try {
    const api = createApiForServer(serverId)
    return await api.get<FeatureFlagsConfig>('/api/config/feature-flags')
  } catch (e) {
    if (e instanceof NotFoundError) return null
    throw e
  }
}

// PUT /api/config/claude-flags. Full replace, not a patch: the server has no
// per-key delete semantics, so the client always sends the complete set.
export async function updateClaudeFlags(
  serverId: string,
  values: ClaudeFlagValues,
  extraArgs?: string,
): Promise<ClaudeFlagsConfig> {
  const api = createApiForServer(serverId)
  return await api.put<ClaudeFlagsConfig>('/api/config/claude-flags', {
    values,
    ...(extraArgs ? { extraArgs } : {}),
  })
}

// POST /api/cache/alert/resolve. Uses a direct fetch rather than request<T>()
// because a 409 fingerprint_mismatch is an expected outcome (not an error) and
// request<T>() only surfaces non-ok responses by throwing NetworkError.
export async function resolveCacheAlert(
  serverId: string,
  body: { fingerprint: string; action: CacheAlertResolveAction; ids?: string[] },
): Promise<ResolveCacheAlertResult> {
  const server = useServersStore.getState().getServer(serverId)
  if (!server) throw new NetworkError(`Unknown server: ${serverId}`)

  const path = '/api/cache/alert/resolve'
  let response: Response
  try {
    response = await authedFetch(server, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (err) {
    if (err instanceof AuthError) throw err
    if (err instanceof EnvelopeError) throw err
    throw new NetworkError(`Failed to reach ${serverUrl(server, path)}: ${String(err)}`)
  }

  if (response.status === 409) {
    const { currentFingerprint } = await response.json() as { currentFingerprint: string }
    return { ok: false, conflict: true, currentFingerprint }
  }
  if (!response.ok) throw new NetworkError(`resolve failed: ${response.status}`)

  return await response.json() as ResolveCacheAlertResult
}

export interface ServerApi {
  get: <T>(path: string, options?: RequestOptions) => Promise<T>
  /** Conditional GET exposing status + ETag; `body` is null on 304. */
  getWithMeta: <T>(path: string, options?: RequestOptions) => Promise<ResponseWithMeta<T>>
  /** HTTP QUERY (RFC 10008) — safe/idempotent/cacheable like GET, JSON body like POST. */
  query: <T>(path: string, body: unknown, options?: RequestOptions) => Promise<T>
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => Promise<T>
  /** Full replace. Used by the server-config endpoints, which have no per-key delete. */
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => Promise<T>
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) => Promise<T>
  /**
   * A body is optional but real: `DELETE /api/push/register` identifies the token
   * to drop in the body, so a bodiless delete there answers 400.
   */
  delete: <T>(path: string, body?: unknown, options?: RequestOptions) => Promise<T>
}

export function createApiForServer(serverId: string): ServerApi {
  return {
    get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, serverId, options),
    getWithMeta: <T>(path: string, options?: RequestOptions) => requestWithMeta<T>(path, serverId, options),
    query: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>('QUERY', path, body, serverId, options),
    post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, serverId, options),
    put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, serverId, options),
    patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, serverId, options),
    delete: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('DELETE', path, body, serverId, options),
  }
}

/** @deprecated Use createApiForServer(serverId) instead. */
export const api: ServerApi = {
  get: <T>(path: string, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('GET', path, undefined, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  getWithMeta: <T>(path: string, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? requestWithMeta<T>(path, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  query: <T>(path: string, body: unknown, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('QUERY', path, body, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('POST', path, body, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  put: <T>(path: string, body?: unknown, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('PUT', path, body, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('PATCH', path, body, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
  delete: <T>(path: string, body?: unknown, options?: RequestOptions) => {
    const first = useServersStore.getState().activeServerIds[0]
    return first ? request<T>('DELETE', path, body, first, options) : Promise.reject(new NetworkError('No servers configured'))
  },
}
