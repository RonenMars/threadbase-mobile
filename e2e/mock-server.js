#!/usr/bin/env node
'use strict'

const http = require('http')
const fs = require('fs')
const path = require('path')
const { WebSocketServer } = require('ws')
const { attemptOutput, eventsFor, foldRun, frameFor, questionFrame, stopEvents } = require('./recorded-run')

// Comma-separated list of ports; first is primary, additional ports serve the
// same fixtures so e2e flows can pair multiple servers.
const PORTS = (process.env.MOCK_PORTS ?? process.env.MOCK_PORT ?? '7071')
  .split(',')
  .map((p) => parseInt(p.trim(), 10))
  .filter((p) => Number.isFinite(p))
const FIXTURES = path.join(__dirname, 'fixtures')

// The anchored window the streamer returns around a resolved search target.
// Skewed backwards because the anchor is usually read with its lead-up: these
// two put anchor 210 at [150,250), the window 06_search_anchor documents.
const ANCHOR_WINDOW_BEFORE = 60
const ANCHOR_WINDOW_AFTER = 40

function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8')
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('Invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function makeHandler() {
  return (req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('mock-server error:', err)
      json(res, 500, { error: 'Internal mock server error' })
    })
  }
}

// Live sockets, so POST /api/sessions/:id/input can echo the prompt back the way
// a real streamer does — the PTY receives the input and the output returns on the
// socket, not in the HTTP reply. Module scope because both handleRequest and the
// upgrade handler below need it.
const liveSockets = new Set()

// Reply the next POST /permission/answer should give. Set by the test-control
// route below so a flow can drive the closed-gate and retryable branches, which
// are otherwise unreachable against a mock that always succeeds.
let nextAnswerReply = { status: 200, reason: null }

// Every body POSTed to /api/sessions/:id/input, oldest first. A permission-gate
// answer that leaks onto this route is raw keystrokes in the PTY, which the
// terminal then types as chat text — nothing on screen distinguishes that from
// an echo, so a flow reads the log through POST /__test__/inputs instead.
const inputLog = []

// Every body POSTed to /api/sessions/:id/answer, oldest first, read through
// POST /__test__/answers. The card's ghost proves an answer went out, not what it said.
const answerLog = []

// ── terminal-scrollback scenario ────────────────────────────────────────────
// Claude Code wipes its whole scrollback (ESC[2J ESC[3J ESC[H) whenever a live
// frame taller than the viewport changes above it, then repaints only the
// current frame. The app must keep earlier turns visible through that, which
// no fixture can show on its own: it takes a replay, then a clear over the
// live socket. Subscribing to SCROLLBACK_SESSION_ID gets exactly that.
//
// The replay still carries the prompt row, so the client anchors its live
// region on it; the repaint after the clear does not — the same shape a real
// long turn produces — so the client has to fall back to the transcript for
// everything before the frame. Both branches of the join get exercised.
const SCROLLBACK_SESSION_ID = 'session-scrollback'
let termSeq = 1000
const SCROLLBACK_CLEAR_DELAY_MS = 2500
const SCROLLBACK_REPLAY = {
  type: 'terminal_replay',
  sessionId: SCROLLBACK_SESSION_ID,
  lines: [
    '❯ now run the whole suite',
    '⏺ Running the suite.',
    '  Ran 1 shell command',
    '✳ Brewing… (1m 1s · ↓ 2.1k tokens)',
  ],
  userMessages: [
    { text: 'add a health endpoint', ts: 1 },
    { text: 'write a test for it', ts: 2 },
    { text: 'now run the whole suite', ts: 3 },
  ],
  seq: 1,
  cols: 120,
  rows: 40,
}
// Claude Code's full reset, byte for byte (see FS1/fb1 in its renderer),
// followed by the repainted frame. Only the frame — nothing above it is sent
// again, and the prompt row is gone with the rest of the scrollback.
const SCROLLBACK_CLEAR_FRAME =
  '\x1b[2J\x1b[3J\x1b[H' +
  '⏺ Running the suite.\r\n' +
  '  Ran 2 shell commands\r\n' +
  '✳ Brewing… (1m 12s · ↓ 2.4k tokens)\r\n'

// A clear follows every replay. The replay carries the pre-clear frame, so a
// subscriber that arrives after a one-off clear (the terminal surface mounts
// on a chip tap since chat became the default view) would be left on that
// stale frame with nothing to replace it.
function handleSubscribeScrollback(ws) {
  ws.send(JSON.stringify(SCROLLBACK_REPLAY))
  setTimeout(() => {
    try {
      ws.send(JSON.stringify({
        type: 'terminal_output',
        sessionId: SCROLLBACK_SESSION_ID,
        data: SCROLLBACK_CLEAR_FRAME,
        seq: 2,
      }))
    } catch { /* socket closed mid-flight */ }
  }, SCROLLBACK_CLEAR_DELAY_MS)
}

// Folder listings for the `@` file-mention picker, keyed by absolute path. The
// session fixtures session-mentions*.json have projectPath /workspace/mentions-demo.
const MENTIONS_TREE = {
  '/workspace/mentions-demo': {
    path: '/workspace/mentions-demo',
    directories: [{ name: '.git' }, { name: 'src' }],
    files: [{ name: 'README.md' }, { name: 'package.json' }],
  },
  '/workspace/mentions-demo/src': {
    path: '/workspace/mentions-demo/src',
    directories: [{ name: 'components' }],
    files: [{ name: 'app.ts' }, { name: 'index.ts' }],
  },
}

// The `/` skills picker's list (skill_mentions.yaml), the shape the streamer's
// GET /api/sessions/:id/skills returns.
const SKILLS = [
  { name: 'tdd', description: 'Test-driven development.', source: 'user' },
  { name: 'ship', description: 'Ship the current branch.', source: 'project' },
  { name: 'ponytail:ponytail-audit', description: 'Audit for over-engineering.', source: 'plugin' },
]

// Sessions pushed through /__test__/session-update. The list route replays them,
// because the client refetches the list when a frame names a session it has not
// seen, and a fixtures-only reply would undo every update sent before it.
const sessionUpdates = new Map()

function listSessions() {
  const fixtures = JSON.parse(readFixture('sessions.json'))
  const known = new Set(fixtures.map((s) => s.id))
  return [
    ...fixtures.map((s) => sessionUpdates.get(s.id) ?? s),
    ...[...sessionUpdates.values()].filter((s) => !known.has(s.id)),
  ]
}

function broadcast(frame) {
  for (const ws of liveSockets) {
    try {
      ws.send(JSON.stringify(frame))
    } catch { /* socket closed mid-flight */ }
  }
}

// The streamer derives contentKey from the gate's content, so deriving it here
// too keeps a fixture from describing a gate the real server could not produce —
// a key that says one thing while the prompt and detail say another.
function gateContentKey({ prompt, detail, options }) {
  return `${prompt ?? ''}::${detail ?? ''}::${options.map((o) => `${o.index}.${o.label}`).join(',')}`
}

const DEFAULT_GATE_OPTIONS = [
  { index: 1, label: 'Yes' },
  { index: 2, label: "Yes, and don't ask again" },
  { index: 3, label: 'No' },
]

// ── multi-agent runs ─────────────────────────────────────────────────────────
// POST /api/sessions/start with a flow makes the one session here, and each
// message plays the recorded build-feature run, pausing at the spec decision
// and the database question. The recording holds only the approved path.
// The session stays out of GET /api/sessions, so the flows that run after this
// one still see the hub they expect.
const RUN_SESSION_ID = 'sess-build-feature'
const RUN_EVENT_MS = 300
const FLOWS = [
  {
    name: 'default',
    description: 'One agent plans, one builds and one reviews.',
    steps: [
      { id: 'plan', role: 'thinker' },
      { id: 'build', role: 'weaver' },
      { id: 'review', kind: 'check', role: 'reviewer', onReject: { backTo: 'build', max: 2 } },
    ],
  },
  {
    name: 'build-feature',
    version: 1,
    description: 'Spec, design, build, review and verify one feature.',
    steps: foldRun(eventsFor({ sessionId: RUN_SESSION_ID, turnId: 'flow' })).steps,
  },
]
let runSession = null
let runCount = 0

function updateRunSession(changes) {
  Object.assign(runSession.session, changes)
  broadcast({ type: 'session_update', session: runSession.session })
}

function startRunSession(body) {
  clearTimeout(runSession?.timer)
  runSession = {
    session: {
      id: RUN_SESSION_ID,
      status: 'waiting_input',
      ptyAttached: false,
      multiAgent: true,
      conversationId: RUN_SESSION_ID,
      projectPath: body.path,
      projectName: body.projectName ?? path.basename(body.path),
      elapsedMs: 0,
      promptCount: 0,
      startedAt: new Date().toISOString(),
      flow: { name: body.flow },
      currentTurnId: null,
    },
    messages: [],
    events: [],
    sent: [],
    timer: null,
  }
}

function saveRunMessage(turnId, role, text) {
  runSession.messages.push({
    message_index: runSession.messages.length,
    uuid: `${turnId}-${role}`,
    role,
    timestamp: new Date().toISOString(),
    text,
  })
}

function sendRunEvent(event) {
  const previous = runSession.sent.at(-1)
  runSession.sent.push(event)
  if (event.type === 'gate_open' && event.payload.intent === 'question') broadcast(questionFrame(event))
  if (event.type === 'gate_closed' && previous?.payload?.intent === 'question') broadcast(questionFrame(previous, 'resolved'))
  broadcast(frameFor(event))
  if (event.type === 'gate_open') updateRunSession({ status: 'waiting_input' })
  if (event.type === 'gate_closed') updateRunSession({ status: 'running' })
  if (event.ending) {
    if (event.payload.content) saveRunMessage(event.turnId, 'assistant', event.payload.content)
    updateRunSession({ status: 'waiting_input', currentTurnId: null })
  }
}

function playRun() {
  runSession.timer = setTimeout(() => {
    const event = runSession.events[runSession.sent.length]
    sendRunEvent(event)
    if (event.type !== 'gate_open' && !event.ending) playRun()
  }, RUN_EVENT_MS)
}

function startRun(text) {
  const turnId = `turn-build-feature-${++runCount}`
  runSession.events = eventsFor({ sessionId: RUN_SESSION_ID, turnId })
  runSession.sent = []
  saveRunMessage(turnId, 'user', text)
  updateRunSession({ status: 'running', currentTurnId: turnId })
  playRun()
  return turnId
}

function stopRun() {
  if (!runSession.session.currentTurnId) return
  clearTimeout(runSession.timer)
  // Stopped before its first event, a run has nothing to fold yet.
  if (runSession.sent.length === 0) sendRunEvent(runSession.events[0])
  stopEvents(runSession.sent).forEach(sendRunEvent)
}

let pendingStart = null

async function handleRequest(req, res) {
  const method = req.method
  const host = req.headers.host ?? 'localhost'
  const url = new URL(req.url, `http://${host}`)
  const p = url.pathname

  console.log(`${method} ${p}`)

  // A browser build (`npm run web`) is a cross-origin caller: every request
  // carries Authorization, so each one is preflighted, and the preflight itself
  // has no token. Maestro's native app sends no Origin and skips all of this.
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? 'Authorization, Content-Type')
    res.setHeader('Access-Control-Expose-Headers', 'ETag')
  }
  if (method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }

  // `pt_` pair-token exchange: unauthenticated by design (no credential exists
  // yet) and answered with the api key sealed to the client's ephemeral key.
  if (method === 'POST' && p === '/api/pair/exchange') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    if (typeof body?.token !== 'string' || !body.token.startsWith('pt_') || body.token.startsWith('pt_bad')) {
      return json(res, 401, { error: 'Pair token rejected' })
    }
    const nacl = require('tweetnacl')
    const util = require('tweetnacl-util')
    const eph = nacl.box.keyPair()
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const sealed = nacl.box(
      util.decodeUTF8('mock-key-123'),
      nonce,
      util.decodeBase64(body.clientPublicKey),
      eph.secretKey,
    )
    return json(res, 200, {
      ciphertext: util.encodeBase64(sealed),
      nonce: util.encodeBase64(nonce),
      ephemeralPublicKey: util.encodeBase64(eph.publicKey),
      machineName: 'Mock Mac',
    })
  }

  const auth = req.headers['authorization'] ?? ''
  const bearerToken = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  // A fixed bad-token value lets e2e flows deterministically exercise the
  // "invalid credentials" path (any other non-empty token is accepted).
  if (bearerToken === '' || bearerToken === 'wrong-token-000') {
    return json(res, 401, { error: 'Unauthorized' })
  }

  if (method === 'POST' && p === '/__test__/run-request') {
    const { clear } = await readJsonBody(req)
    pendingStart = clear ? null : {
      requestId: 'review-demo',
      status: 'awaiting_approval',
      projectPath: '/workspace/demo',
      message: 'Review the release notes',
      expiresAt: Date.now() + 1800000,
      flow: { name: 'review' },
      definition: {
        name: 'review',
        steps: [{ id: 'read', kind: 'agent', role: 'reviewer', instructions: 'Check the version number.' }],
      },
    }
    broadcast({ type: 'run_request_changed', requestId: 'review-demo' })
    return json(res, 200, { ok: true })
  }

  if (method === 'GET' && p === '/api/run-requests') {
    return json(res, 200, { requests: pendingStart ? [pendingStart] : [] })
  }

  // The Maestro setup signs in with a shared key.
  if (method === 'POST' && p === '/api/run-requests/review-demo/answer') {
    return json(res, 403, { code: 'PAIRED_DEVICE_REQUIRED' })
  }

  if (method === 'GET' && p === '/api/flows') {
    return json(res, 200, { flows: FLOWS, roles: [] })
  }

  if (method === 'POST' && p === '/api/sessions/start') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    if (typeof body?.path !== 'string' || !FLOWS.some((flow) => flow.name === body.flow)) {
      return json(res, 400, { error: 'The mock only starts a multi-agent session: { path, flow }' })
    }
    startRunSession(body)
    const turnId = typeof body.message === 'string' ? startRun(body.message) : undefined
    return json(res, 200, { id: RUN_SESSION_ID, sessionId: RUN_SESSION_ID, conversationId: RUN_SESSION_ID, status: 'running', turnId })
  }

  // Everything about the started session. Its two other writes, the prompt and
  // the answer, stay in the routes every session uses.
  if (runSession) {
    if (method === 'GET' && p === `/api/conversations/${RUN_SESSION_ID}`) {
      const { projectName, projectPath, startedAt } = runSession.session
      return json(res, 200, {
        meta: {
          id: RUN_SESSION_ID,
          project_name: projectName,
          project_path: projectPath,
          last_updated_at: startedAt,
          message_count: runSession.messages.length,
        },
        messages: runSession.messages,
      })
    }
    const runPath = p.startsWith(`/api/sessions/${RUN_SESSION_ID}`) ? p.slice(`/api/sessions/${RUN_SESSION_ID}`.length) : null
    if (method === 'GET' && runPath === '') return json(res, 200, runSession.session)
    if (method === 'GET' && runPath === '/run') {
      json(res, 200, { run: runSession.sent.length > 0 ? foldRun(runSession.sent) : null })
      // A read brings back the card that is still open, for an app that missed it.
      const last = runSession.sent.at(-1)
      if (last?.type === 'gate_open') {
        if (last.payload.intent === 'question') broadcast(questionFrame(last))
        broadcast(frameFor(last))
      }
      return
    }
    const attempt = runPath?.match(/^\/run\/attempts\/([^/]+)\/(\d+)$/)
    if (method === 'GET' && attempt) {
      const output = attemptOutput(runSession.sent, attempt[1], Number(attempt[2]))
      if (output === undefined) return json(res, 404, { error: 'No such attempt', code: 'ATTEMPT_NOT_FOUND' })
      return json(res, 200, { turnId: runSession.sent[0].turnId, step: attempt[1], attempt: Number(attempt[2]), output })
    }
    if (method === 'POST' && runPath === '/prompt/answer') {
      const last = runSession.sent.at(-1)
      if (last?.type !== 'gate_open' || last.payload.intent !== 'question') return json(res, 409, { code: 'prompt_closed' })
      const { prompt } = questionFrame(last)
      const body = await readJsonBody(req)
      const response = body.responses?.[0]
      const question = prompt.questions[0]
      if (body.promptId !== prompt.promptId || body.revision !== prompt.revision ||
          response?.questionId !== question.questionId ||
          !(response.text?.trim() || question.options.some(o => o.optionId === response.optionIds?.[0]))) {
        return json(res, 400, { code: 'invalid_answer' })
      }
      playRun()
      return json(res, 200, { ok: true })
    }
    if (method === 'POST' && runPath === '/cancel') {
      stopRun()
      return json(res, 200, { ok: true })
    }
    if (method === 'POST' && runPath === '/stop') {
      stopRun()
      updateRunSession({ status: 'idle' })
      return json(res, 200, { event: 'stopped' })
    }
  }

  // The flow picker's other half: a folder's unfinished runs. The mock has none.
  if (method === 'GET' && p === '/api/sessions' && url.searchParams.has('unfinishedIn')) {
    return json(res, 200, [])
  }

  if (method === 'GET' && p === '/api/sessions') {
    const sessions = listSessions()
    const hasPaginationParams =
      url.searchParams.has('limit') ||
      url.searchParams.has('cursor') ||
      url.searchParams.has('sortBy') ||
      url.searchParams.has('order') ||
      url.searchParams.has('status')
    if (!hasPaginationParams) {
      return json(res, 200, sessions)
    }
    // Mock streamer always returns one full page (the fixture is small).
    return json(res, 200, {
      sessions,
      nextCursor: null,
      total: sessions.length,
    })
  }

  if (method === 'GET' && p === '/api/conversations') {
    const project = url.searchParams.get('project')
    const all = JSON.parse(readFixture('conversations.json'))
    // The grouped views fetch one project at a time (?project=<path>), so the
    // mock has to filter like the real streamer or every group would show the
    // whole fixture. Exact path match, newest first — same contract.
    if (project) {
      const rows = all
        .filter((c) => c.projectPath === project)
        .sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity))
      return json(res, 200, {
        conversations: rows,
        hasMore: false,
        offset: 0,
        total: rows.length,
      })
    }
    return json(res, 200, all)
  }

  // Project summaries — the group list the tree/hub build their structure from.
  // Aggregated from the same fixture the conversation list serves, so a group's
  // count always matches the page behind it (the real server's guarantee).
  if (method === 'GET' && p === '/api/projects/summary') {
    const byPath = new Map()
    for (const c of JSON.parse(readFixture('conversations.json'))) {
      const entry = byPath.get(c.projectPath) ?? { count: 0, lastActivity: '' }
      entry.count += 1
      if (c.lastActivity > entry.lastActivity) entry.lastActivity = c.lastActivity
      byPath.set(c.projectPath, entry)
    }
    const projects = [...byPath.entries()]
      .map(([projectPath, { count, lastActivity }]) => ({
        path: projectPath,
        name: projectPath.split('/').filter(Boolean).pop() ?? projectPath,
        conversationCount: count,
        lastActivity,
      }))
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity) || a.path.localeCompare(b.path))
    return json(res, 200, { projects, total: projects.length, offset: 0, hasMore: false })
  }

  // Search: metadata-only match list, mirroring the real streamer's
  // /api/search contract (no message-level index — see search-target below).
  if (method === 'GET' && p === '/api/search') {
    return json(res, 200, readFixture('search-results.json'))
  }

  // Search-target resolver: HTTP QUERY (RFC 10008) — the query travels as a
  // JSON body ({ q }) instead of a URL param, matching the real streamer.
  // The search-anchor e2e flow's fixture conversation resolves "idempotency" to
  // message_index 210 (the last of two matches). Everything else 404s with
  // the real streamer's error shape.
  const searchTargetMatch = p.match(/^\/api\/conversations\/([^/]+)\/search-target$/)
  if (method === 'QUERY' && searchTargetMatch) {
    const contentType = (req.headers['content-type'] ?? '').split(';')[0].trim()
    if (contentType && contentType !== 'application/json') {
      res.setHeader('Accept-Query', 'application/json')
      return json(res, 415, { error: 'Unsupported Content-Type; expected application/json', code: 'unsupported_media_type' })
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      res.setHeader('Accept-Query', 'application/json')
      return json(res, 422, { error: 'Malformed JSON body', code: 'invalid_query' })
    }
    const q = typeof body.q === 'string' ? body.q.trim() : ''
    if (!q) {
      res.setHeader('Accept-Query', 'application/json')
      return json(res, 422, { error: 'Missing or empty query field: q', code: 'invalid_query' })
    }
    res.setHeader('Accept-Query', 'application/json')
    if (searchTargetMatch[1] === 'conv-search-anchor' && q === 'idempotency') {
      return json(res, 200, readFixture('conv-search-target.json'))
    }
    return json(res, 404, { error: 'No message body matches query', code: 'search_target_not_found' })
  }

  // Conversation detail.
  // - bug6 fixture (`conversation-detail-many.json`) has 30 messages to force
  //   vertical scroll past the bottom action bar.
  // - feat2 fixture (`conversation-detail.json`) is a minimal payload for the
  //   export-in-info-shelf flow.
  // - search-anchor fixture (`conv-search-anchor.json`) has 250 messages;
  //   serves the window around whichever anchor_index is asked for, otherwise
  //   the plain last-80-message tail like a real streamer would.
  // - Unknown ids get an empty body — the screen renders the empty-state copy.
  const conversationMatch = p.match(/^\/api\/conversations\/([^/]+)$/)
  if (method === 'GET' && conversationMatch) {
    if (conversationMatch[1] === 'conv-q1152') {
      return json(res, 200, readFixture('conv-q1152.json'))
    }
    // A multi-agent session's history lives under its session id. The fixture's
    // conversationId stays different, as on a resumed session, so fetching by it
    // would get the empty body.
    if (conversationMatch[1] === 'session-multi-agent') {
      return json(res, 200, readFixture('conv-multi-agent.json'))
    }
    if (conversationMatch[1] === 'conv-scrollback') {
      return json(res, 200, readFixture('conv-scrollback.json'))
    }
    // chat_markdown.yaml: one assistant message carrying every markdown shape
    // ChatMarkdown renders, so the flow can assert on rendered text and absent markers.
    if (conversationMatch[1] === 'conv-markdown') {
      return json(res, 200, readFixture('conv-markdown.json'))
    }
    if (conversationMatch[1] === 'conv-many-messages') {
      return json(res, 200, readFixture('conversation-detail-many.json'))
    }
    // Perf-repro fixtures: code-heavy vs text-only first page (80 messages each).
    if (conversationMatch[1] === 'conv-code-heavy') {
      return json(res, 200, readFixture('conv-code-heavy.json'))
    }
    if (conversationMatch[1] === 'conv-text-only') {
      return json(res, 200, readFixture('conv-text-only.json'))
    }
    if (conversationMatch[1] === 'conv-111') {
      return json(res, 200, readFixture('conversation-detail.json'))
    }
    if (conversationMatch[1] === 'conv-codex-1') {
      return json(res, 200, readFixture('codex-conversation-detail.json'))
    }
    // Scroll-gaps regression fixture (07_conversation_scroll_gaps.yaml): row
    // heights mirroring the real conversation that reproduced the blank-gap
    // bug — two ~3,000pt markdown-table answers and a tall code fence between
    // 50-350pt rows. The delta poll's after_index window is served with the
    // real streamer's INCLUSIVE [after_index, after_index + limit) semantics:
    // a client that resumes from its max held index re-downloads the tail row
    // every poll (the duplicate-append bug this fixture regression-tests),
    // while a client that resumes from maxHeld + 1 gets an empty page.
    if (conversationMatch[1] === 'conv-scroll-gaps') {
      // readFixture returns the raw string; this route needs the parsed object.
      const fixture = JSON.parse(readFixture('conv-scroll-gaps.json'))
      if (url.searchParams.has('after_index')) {
        const total = fixture.message_pagination.total
        const limit = Math.max(1, parseInt(url.searchParams.get('msg_limit') ?? '80', 10) || 80)
        const from = Math.min(Math.max(parseInt(url.searchParams.get('after_index'), 10) || 0, 0), total)
        const to = Math.min(total, from + limit)
        return json(res, 200, {
          meta: fixture.meta,
          messages: fixture.messages.slice(from, to),
          message_pagination: {
            total,
            before_index: to,
            from_index: from,
            has_more_older: from > 0,
            next_before_index: from > 0 ? from : null,
            has_more_newer: to < total,
            next_after_index: to < total ? to : null,
          },
        })
      }
      return json(res, 200, fixture)
    }
    if (conversationMatch[1] === 'conv-search-anchor') {
      if (url.searchParams.has('anchor_index')) {
        // Sliced per request, not served whole: stepping Previous re-anchors to
        // message 15, and a fixed [150,250) window answers that with the same
        // page it already had — the re-anchor path the flow exists to exercise
        // would pass against a client that never re-fetched at all.
        const fixture = JSON.parse(readFixture('conv-search-anchor.json'))
        const total = fixture.message_pagination.total
        const anchor = Math.min(Math.max(parseInt(url.searchParams.get('anchor_index'), 10) || 0, 0), total - 1)
        const from = Math.max(0, anchor - ANCHOR_WINDOW_BEFORE)
        const to = Math.min(total, anchor + ANCHOR_WINDOW_AFTER)
        return json(res, 200, {
          meta: fixture.meta,
          messages: fixture.messages.slice(from, to),
          message_pagination: {
            total,
            before_index: to,
            from_index: from,
            has_more_older: from > 0,
            next_before_index: from > 0 ? from : null,
            anchor_index: anchor,
            has_more_newer: to < total,
            next_after_index: to < total ? to : null,
          },
        })
      }
      // Non-anchored requests (tail view, or an older mobile build that never
      // sends anchor_index) get an empty-but-valid tail so the screen doesn't
      // depend on this fixture outside the search-anchor flow.
      return json(res, 200, {
        meta: { id: conversationMatch[1], project_name: 'ledger-api', message_count: 250 },
        messages: [],
        message_pagination: { total: 250, before_index: 250, from_index: 250, has_more_older: false, next_before_index: null },
      })
    }
    return json(res, 200, {
      meta: { id: conversationMatch[1], project_name: 'Empty conversation' },
      messages: [],
      message_pagination: { total: 0, before_index: -1, from_index: 0, has_more_older: false, next_before_index: null },
    })
  }

  // Must precede the /api/sessions/:id wildcard. Without this, `names` is
  // served as a session record; useFetchSessionNames' query key starts with
  // `session` so a real 404 here is classified as "Session details failed to
  // load" and leaves the red status pill over marketing shots.
  if (method === 'GET' && p === '/api/sessions/names') {
    const sessions = JSON.parse(readFixture('sessions.json'))
    const names = {}
    for (const session of sessions) {
      names[session.id] = session.projectName || session.id
    }
    const extra = JSON.parse(readFixture('session-external.json'))
    names[extra.id] = extra.projectName || extra.id
    return json(res, 200, names)
  }

  const sessionMatch = p.match(/^\/api\/sessions\/([^/]+)$/)
  if (method === 'GET' && sessionMatch) {
    if (sessionMatch[1] === 'session-missing-path') {
      return json(res, 200, readFixture('session-missing-path.json'))
    }
    // waiting_input status enables the input bar without a live WS
    // (used by the keyboard-layout e2e flow).
    if (sessionMatch[1] === 'session-waiting') {
      return json(res, 200, readFixture('session-waiting-input.json'))
    }
    // multiAgent: true, no PTY — the multi_agent_session flow (#1629).
    if (sessionMatch[1] === 'session-multi-agent') {
      return json(res, 200, readFixture('session-multi-agent.json'))
    }
    if (sessionMatch[1] === 'session-first-run') {
      return json(res, 200, readFixture('session-first-run.json'))
    }
    // ownership: 'external' — a CLI the streamer discovered but does not own,
    // for ExternalSessionBanner (used by the marketing take-over screenshot).
    if (sessionMatch[1] === 'session-external') {
      return json(res, 200, readFixture('session-external.json'))
    }
    // A live Claude session with a transcript behind it, mid-turn — the
    // terminal-scrollback flow (see the subscribe_session handler below).
    if (sessionMatch[1] === SCROLLBACK_SESSION_ID) {
      return json(res, 200, readFixture('session-scrollback.json'))
    }
    if (sessionMatch[1] === 'session-mentions') {
      return json(res, 200, readFixture('session-mentions.json'))
    }
    if (sessionMatch[1] === 'session-mentions-codex') {
      return json(res, 200, readFixture('session-mentions-codex.json'))
    }
    if (sessionMatch[1] === 'session-q1152') {
      return json(res, 200, readFixture('session-q1152.json'))
    }
    if (sessionMatch[1] === 'session-markdown') {
      return json(res, 200, readFixture('session-markdown.json'))
    }
    return json(res, 200, readFixture('session-detail.json'))
  }

  const outputMatch = p.match(/^\/api\/sessions\/([^/]+)\/output$/)
  if (method === 'GET' && outputMatch) {
    return json(res, 200, readFixture('terminal-output.json'))
  }

  const uploadMatch = p.match(/^\/api\/sessions\/([^/]+)\/files$/)
  if (method === 'POST' && uploadMatch) {
    let text = ''
    req.on('data', (chunk) => (text += chunk))
    req.on('end', () => {
      const { filename, mimeType, dataBase64 } = JSON.parse(text)
      json(res, 200, {
        id: `up_${filename}`,
        path: `/tmp/.threadbase-uploads/${filename}`,
        originalName: filename,
        mimeType,
        sizeBytes: Buffer.from(dataBase64, 'base64').length,
      })
    })
    return
  }

  // Stub info endpoint — used by the app on connect
  if (method === 'GET' && p === '/api/info') {
    return json(res, 200, {
      version: '0.0.0-mock',
      machineName: 'ci-linux-eu-west-2',
      platform: 'linux',
      activeSessions: 1,
      // Without this the grouped views treat the mock as a pre-summary
      // streamer and render the upgrade prompt instead of a tree.
      projectSummary: true,
      // Offers Claude's "Type something." and "Chat about this" rows on question cards.
      questionOther: true,
      flows: true,
    })
  }

  // Stub provider health — GET /api/providers (C2). The Browse screen's
  // useProviderHealth asks for this on mount; without it the 404 became a
  // global "Something went wrong" recovery sheet over otherwise-healthy
  // screens, which failed session_lifecycle on iOS run 33959431171.
  //
  // Capability values mirror the real streamer's CLAUDE_CODE_CAPABILITIES and
  // CODEX_CLI_CAPABILITIES (services/providers/capabilities.ts) — a payload
  // that parses but misstates capabilities would hide or offer the wrong
  // actions in the flows that read them.
  if (method === 'GET' && p === '/api/providers') {
    return json(res, 200, {
      providers: [
        {
          name: 'claude-code',
          available: true,
          version: '2.0.0-mock',
          verifiedAgainst: { min: '1.0.0', captured: ['2.0.0-mock'] },
          capabilities: {
            freshSessionId: 'explicit',
            resume: 'native',
            systemPrompt: 'flag',
            structuredQuestions: true,
            permissionGates: true,
            liveControl: true,
          },
          warnings: [],
        },
        {
          name: 'codex-cli',
          available: true,
          version: '0.9.0-mock',
          verifiedAgainst: { min: '0.1.0', captured: ['0.9.0-mock'] },
          capabilities: {
            freshSessionId: 'late-bound',
            resume: 'native',
            systemPrompt: 'positional',
            structuredQuestions: false,
            permissionGates: true,
            liveControl: true,
          },
          warnings: [],
        },
        {
          name: 'cursor',
          available: true,
          version: '2026.1.0-mock',
          verifiedAgainst: { min: '2026.1.0', captured: ['2026.1.0-mock'] },
          capabilities: {
            freshSessionId: 'late-bound',
            resume: 'native',
            systemPrompt: 'positional',
            structuredQuestions: false,
            permissionGates: false,
            liveControl: true,
          },
          warnings: [],
        },
        {
          name: 'copilot',
          available: true,
          version: null,
          verifiedAgainst: { captured: [] },
          capabilities: {
            freshSessionId: 'explicit',
            resume: 'native',
            systemPrompt: 'unsupported',
            structuredQuestions: false,
            permissionGates: false,
            liveControl: true,
          },
          warnings: [],
        },
        {
          name: 'grok-build',
          available: true,
          version: '2.0.25-mock',
          verifiedAgainst: { captured: [] },
          capabilities: {
            freshSessionId: 'explicit',
            resume: 'native',
            systemPrompt: 'flag',
            structuredQuestions: false,
            permissionGates: false,
            liveControl: true,
            multiDirectory: true,
          },
          warnings: [],
        },
      ],
    })
  }

  // Stub profiles endpoint — used by useTBPair during onboarding handshake
  // in production builds. Returning 200 with an empty profile is enough for
  // the pair flow to advance past `handshake` into `paired`.
  if (method === 'GET' && p === '/api/profiles') {
    return json(res, 200, { profiles: [] })
  }

  // Stub conversations count
  if (method === 'GET' && p === '/api/conversations/count') {
    return json(res, 200, { count: 2 })
  }

  // Stub sessions count
  if (method === 'GET' && p === '/api/sessions/count') {
    return json(res, 200, { count: 3 })
  }

  // Stub browse — returns no subdirectories for any `path` except the
  // MENTIONS_TREE folders, which feed the composer's `@` picker
  // (file_mentions.yaml). Other flows only need the breadcrumb row to render
  // the requested cwd.
  if (method === 'GET' && /^\/api\/sessions\/[^/]+\/skills$/.test(p)) {
    return json(res, 200, { skills: SKILLS })
  }

  if (method === 'GET' && p === '/api/browse') {
    const listing = MENTIONS_TREE[url.searchParams.get('path')]
    return json(res, 200, listing ?? { directories: [] })
  }

  // One registered token, so app/notification-health.tsx has a row to render.
  // An emulator without google-services.json cannot mint a real Expo push token,
  // so the row is seeded here rather than created by POST /api/push/register.
  if (method === 'GET' && p === '/api/push/health') {
    return json(res, 200, {
      available: true,
      tokens: [
        {
          platform: 'android',
          deviceId: 'e2e-device',
          registeredAt: Date.parse('2026-11-01T09:00:00Z'),
          lastSuccessAt: null,
          lastFailureAt: null,
          lastFailureCode: null,
          failureStreak: 0,
          revokedAt: null,
          state: 'never-delivered',
        },
      ],
    })
  }

  // Stub paired devices — two active devices with distinct capabilities, so
  // app/paired-devices.tsx has more than one card to render (used by the
  // multi-machine promo screenshot).
  if (method === 'GET' && p === '/api/devices') {
    return json(res, 200, {
      available: true,
      devices: [
        {
          deviceId: 'device-macbook-pro',
          name: 'MacBook Pro',
          capabilities: ['history:read', 'session:control', 'notifications'],
          createdAt: Date.parse('2026-06-02T09:00:00Z'),
          lastSeenAt: Date.parse('2026-09-06T18:30:00Z'),
          revokedAt: null,
        },
        {
          deviceId: 'device-ipad-pro',
          name: 'iPad Pro',
          capabilities: ['history:read', 'fs:browse'],
          createdAt: Date.parse('2026-07-14T14:00:00Z'),
          lastSeenAt: Date.parse('2026-09-05T08:15:00Z'),
          revokedAt: null,
        },
      ],
    })
  }

  // Prompt submission. The app POSTs here from the composer; a real streamer
  // writes the prompt into the PTY and the output comes back over the socket,
  // so the mock echoes it as terminal_output rather than in the HTTP reply.
  const inputMatch = p.match(/^\/api\/sessions\/([^/]+)\/input$/)
  if (method === 'POST' && inputMatch) {
    const sessionId = inputMatch[1]
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    inputLog.push({ sessionId, ...body })
    const text = typeof body?.input === 'string' ? body.input : (body?.text ?? '')
    if (sessionId === RUN_SESSION_ID && runSession) {
      return json(res, 202, { turnId: startRun(body?.rerun ? 'build-feature' : text), status: 'queued' })
    }
    // A multi-agent streamer accepts the prompt as a queued turn; the app opens its indicator on it.
    json(res, 200, sessionId === 'session-multi-agent' ? { turnId: 'turn-2', status: 'queued' } : { ok: true })

    // Echo on a later tick: the app is still processing the 200 when this runs,
    // and a real PTY never answers inside the request either.
    //
    // Leading CRLF matters: the last replay line has no trailing newline, so
    // without it the echo concatenates onto it as "Waiting for input> hello...".
    // That is a rendering fidelity issue, not an assertion one — the flow's
    // regex tolerates a prefix. A real PTY echoes the input on its own line.
    setTimeout(() => {
      for (const ws of liveSockets) {
        try {
          ws.send(JSON.stringify({ type: 'terminal_output', sessionId, data: `\r\n${text}\r\n`, seq: Date.now() }))
        } catch { /* socket closed mid-flight */ }
      }
    }, 100)
    return
  }

  // ── test controls ──────────────────────────────────────────────────────────
  // Only the mock has these. A permission gate is drawn by Claude and scraped
  // from the PTY by the streamer, so nothing an e2e flow can do makes one
  // appear — without a trigger the whole question-card lifecycle is
  // unreachable from Maestro.

  if (method === 'POST' && p === '/__test__/gate') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const sessionId = body?.sessionId ?? 'sess-1'
    if (body?.cancel) {
      broadcast({ type: 'permission_cancelled', sessionId })
      return json(res, 200, { ok: true, cancelled: true })
    }
    const gate = {
      prompt: body?.prompt ?? 'Do you want to proceed?',
      detail: body?.detail ?? 'Bash command\nrm -rf ./build',
      options: Array.isArray(body?.options) ? body.options : DEFAULT_GATE_OPTIONS,
    }
    // `contentKey: null` in the body asks for an old streamer that never sends
    // one, which is what drives the client onto its keystroke fallback.
    const contentKey = body?.contentKey === null ? undefined : (body?.contentKey ?? gateContentKey(gate))
    broadcast({ type: 'permission', sessionId, ...gate, cursor: body?.cursor, ...(contentKey === undefined ? {} : { contentKey }) })
    return json(res, 200, { ok: true, contentKey: contentKey ?? null })
  }

  // Pushes a session_update frame: the body is merged over the session with the
  // same id, or sent as a whole new session when none matches. Lasts until restart.
  if (method === 'POST' && p === '/__test__/session-update') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const session = { ...listSessions().find((s) => s.id === body?.id), ...body }
    sessionUpdates.set(session.id, session)
    broadcast({ type: 'session_update', session })
    return json(res, 200, { ok: true, session })
  }

  // Pushes an agent_output frame, the way a multi-agent streamer broadcasts a
  // stage of a turn. Only the `done` stage is the reply the app shows.
  if (method === 'POST' && p === '/__test__/agent-output') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    broadcast({
      type: 'agent_output',
      sessionId: body?.sessionId ?? 'session-multi-agent',
      turnId: body?.turnId ?? 'turn-1',
      role: body?.role ?? 'signoff',
      stage: body?.stage ?? 'done',
      content: body?.content ?? '',
    })
    return json(res, 200, { ok: true })
  }

  if (method === 'POST' && p === '/__test__/question') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const sessionId = body?.sessionId ?? 'sess-1'
    const toolUseId = body?.toolUseId ?? 'tool-1'
    if (body?.cancel) {
      broadcast({ type: 'question_cancelled', sessionId, toolUseId })
      return json(res, 200, { ok: true, cancelled: true })
    }
    broadcast({
      type: 'question',
      sessionId,
      toolUseId,
      questions: body?.questions ?? [{
        question: 'Which approach should I take?',
        header: 'Approach',
        multiSelect: false,
        options: [
          { label: 'Refactor first', description: 'Slower, safer' },
          { label: 'Patch in place', description: 'Faster, riskier' },
        ],
      }],
    })
    return json(res, 200, { ok: true, toolUseId })
  }

  if (method === 'POST' && p === '/__test__/terminal') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const sessionId = body?.sessionId ?? 'session-q1152'
    termSeq += 1
    broadcast({ type: 'terminal_output', sessionId, data: body?.data ?? '', seq: termSeq })
    return json(res, 200, { ok: true, seq: termSeq })
  }

  // Returns the /input log; { reset: true } clears it after reading.
  if (method === 'POST' && p === '/__test__/inputs') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const inputs = inputLog.slice()
    if (body?.reset) inputLog.length = 0
    return json(res, 200, { ok: true, inputs })
  }

  // Returns the /answer log; { reset: true } clears it after reading.
  if (method === 'POST' && p === '/__test__/answers') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    const answers = answerLog.slice()
    if (body?.reset) answerLog.length = 0
    return json(res, 200, { ok: true, answers })
  }

  // Arms the next /permission/answer reply, e.g. { status: 409, reason: 'gate_mismatch' }.
  if (method === 'POST' && p === '/__test__/answer-reply') {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    nextAnswerReply = { status: body?.status ?? 200, reason: body?.reason ?? null }
    return json(res, 200, { ok: true, ...nextAnswerReply })
  }

  // ── the validated answer route ─────────────────────────────────────────────
  const permissionAnswerMatch = p.match(/^\/api\/sessions\/([^/]+)\/permission\/answer$/)
  if (method === 'POST' && permissionAnswerMatch) {
    const sessionId = permissionAnswerMatch[1]
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { ok: false, reason: 'Invalid JSON body' })
    }
    if (typeof body?.contentKey !== 'string' || !Number.isInteger(body?.optionIndex)) {
      return json(res, 400, { ok: false, reason: 'Expected { contentKey: string, optionIndex: number }' })
    }
    const { status, reason } = nextAnswerReply
    nextAnswerReply = { status: 200, reason: null }
    if (status === 200) {
      if (sessionId === RUN_SESSION_ID && runSession?.sent.at(-1)?.type === 'gate_open') playRun()
      return json(res, 200, { ok: true })
    }
    // Only gate_closed is accompanied by a broadcast on the real server: the
    // other two leave a live gate on screen for every other client watching the
    // session, so it deliberately says nothing and the reason code is the only
    // thing that clears the card.
    if (reason === 'gate_closed') broadcast({ type: 'permission_cancelled', sessionId })
    return json(res, status, { ok: false, reason })
  }

  const answerMatch = p.match(/^\/api\/sessions\/([^/]+)\/answer$/)
  if (method === 'POST' && answerMatch) {
    let body
    try {
      body = await readJsonBody(req)
    } catch {
      return json(res, 400, { error: 'Invalid JSON body' })
    }
    if (typeof body?.toolUseId !== 'string') {
      return json(res, 400, { error: 'Expected { toolUseId, answers }' })
    }
    answerLog.push(body)
    return json(res, 200, { ok: true })
  }

  json(res, 404, { error: 'Not found' })
}

for (const port of PORTS) {
  const server = http.createServer(makeHandler())

  // The app opens ws://host/ws?key=<apiKey> for live session updates
  // (services/ws-client.ts). Without a handler the socket never opens and the
  // hub shows "Disconnected — showing cached sessions", which fails the live
  // flows. Accept the upgrade, keep the socket open, and push an initial
  // session_list so the hub renders live data.
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url || !req.url.startsWith('/ws')) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const sessions = JSON.parse(readFixture('sessions.json'))
      ws.send(JSON.stringify({ type: 'session_list', sessions }))
      ws.send(JSON.stringify({ type: 'cache_ready' }))
      liveSockets.add(ws)
      ws.on('close', () => liveSockets.delete(ws))
      // Client messages (register, hold/subscribe) need no reply, except a
      // subscribe to the scrollback scenario's session.
      ws.on('message', (raw) => {
        let msg
        try {
          msg = JSON.parse(String(raw))
        } catch {
          return
        }
        if (msg?.type === 'subscribe_session' && msg.sessionId === SCROLLBACK_SESSION_ID) {
          handleSubscribeScrollback(ws)
        }
        if (msg?.type === 'subscribe_session' && msg.sessionId === 'session-q1152') {
          ws.send(JSON.stringify({
            type: 'terminal_replay',
            sessionId: 'session-q1152',
            lines: ['❯ tidy the checkout retry code', '⏺ Looking at the retry helper.'],
            userMessages: [{ text: 'tidy the checkout retry code', ts: 1 }],
            seq: 1,
            cols: 120,
            rows: 40,
          }))
        }
      })
    })
  })

  // Bind IPv4 only. listen(port) dual-stacks on macOS and fires this callback
  // twice (once per family), which reads as two servers per port.
  server.listen(port, '127.0.0.1', () => {
    console.log(`Mock server listening on http://localhost:${port}`)
  })
}
