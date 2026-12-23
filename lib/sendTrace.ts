// QA-only timing for the composer send tap. A tap opens a 4 s window; marks along
// the send path, memo runs, renders, first commits and JS-thread stalls inside it
// are printed as one table and sent to Sentry (log, span and metrics). Store builds
// pay one boolean check per call.
//
// What it cannot see: native touch-to-JS latency (the window opens when onPress
// reaches JS) and UI-thread work after the commit. The nested requestAnimationFrame
// after the first commit is only a proxy for "painted".

import { logBackSwipeTrace, logSendTapTrace, startSendTapSpan } from '@/services/sentry'

const ENABLED = process.env.EXPO_PUBLIC_BUILD_CHANNEL === 'QA'

const WINDOW_MS = 4000
const TICK_MS = 32
const STALL_MS = 100
export const SEND_TRACE_LIVE_VIEW = 'LiveConversationView'
export const SEND_TRACE_COMPOSER = 'ChatComposer'

type MemoDep = object | boolean | number | undefined

interface MemoRun {
  at: number
  ms: number
  historical: number
  live: number
  pending: number
  out: number
  changed: string[]
}

interface SendWindow {
  t0: number
  draftChars: number
  attachments: number
  marks: { name: string; at: number; note?: string }[]
  memos: MemoRun[]
  renders: Record<string, number>
  commits: Record<string, number>
  stalls: { at: number; ms: number }[]
  timer: ReturnType<typeof setTimeout>
  tick: ReturnType<typeof setInterval>
  lastTick: number
  endSpan: (attributes: Record<string, number>) => void
}

let win: SendWindow | null = null
let taps = 0
let prevDeps: Record<string, MemoDep> | null = null
let prevPending: number | null = null

const now = () => performance.now()

export function sendTapStart(draftChars: number, attachments: number) {
  if (!ENABLED) return
  if (win) finish('superseded')
  taps += 1
  const t0 = now()
  win = {
    t0,
    draftChars,
    attachments,
    marks: [{ name: 'tap', at: 0 }],
    memos: [],
    renders: {},
    commits: {},
    stalls: [],
    timer: setTimeout(() => finish('window'), WINDOW_MS),
    tick: setInterval(() => {
      if (!win) return
      const t = now()
      const late = t - win.lastTick - TICK_MS
      win.lastTick = t
      if (late >= STALL_MS) win.stalls.push({ at: t - win.t0, ms: late })
    }, TICK_MS),
    lastTick: t0,
    endSpan: startSendTapSpan(),
  }
}

export function sendTapMark(name: string, note?: string) {
  if (!win) return
  win.marks.push({ name, at: now() - win.t0, note })
}

export function sendTapRender(component: string) {
  if (!win) return
  win.renders[component] = (win.renders[component] ?? 0) + 1
}

/** Call from a layout effect with no deps: records the first commit of each component after the tap. */
export function sendTapCommit(component: string) {
  if (!win || win.commits[component] !== undefined) return
  const w = win
  w.commits[component] = now() - w.t0
  sendTapMark(`commit:${component}`)
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (win !== w) return
      sendTapMark(`frame:${component}`)
      if (component !== SEND_TRACE_LIVE_VIEW) return
      w.endSpan({
        tap_to_commit_ms: w.commits[component] ?? NaN,
        tap_to_frame_ms: now() - w.t0,
        memo_runs: w.memos.length,
        stalls: w.stalls.length,
      })
    }),
  )
}

/**
 * Runs on every recompute of the message list memo, in or out of a window, so the
 * dependency diff of the first run after a tap is against the real previous run.
 */
export function sendTapMemo(
  run: Omit<MemoRun, 'at' | 'changed'>,
  deps: Record<string, MemoDep>,
) {
  if (!ENABLED) return
  const changed = Object.keys(deps).filter((k) => !prevDeps || deps[k] !== prevDeps[k])
  prevDeps = deps
  const echoed = prevPending !== null && run.pending < prevPending
  prevPending = run.pending
  if (!win) return
  win.memos.push({ ...run, at: now() - win.t0, changed })
  if (echoed) sendTapMark('echo.landed')
}

export function sendTapNow() {
  return now()
}

function finish(reason: 'window' | 'superseded') {
  const w = win
  if (!w) return
  win = null
  clearTimeout(w.timer)
  clearInterval(w.tick)

  const first = (name: string) => w.marks.find((m) => m.name === name)?.at ?? NaN
  const count = (name: string) => w.marks.filter((m) => m.name === name).length
  const memoMs = w.memos.map((m) => m.ms)
  const stallMs = w.stalls.map((s) => s.ms)
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const lastMemo = w.memos[w.memos.length - 1]

  const fields = {
    tap_n: taps,
    window_closed_by_new_tap: reason === 'superseded' ? 1 : 0,
    draft_chars: w.draftChars,
    attachments: w.attachments,
    tap_to_composer_entered_ms: first('composer.enter'),
    tap_to_send_entered_ms: first('send.enter'),
    tap_to_optimistic_set_ms: first('send.optimisticSet'),
    tap_to_post_start_ms: first('post.start'),
    tap_to_post_done_ms: first('post.done'),
    post_ms: first('post.done') - first('post.start'),
    tap_to_composer_reset_ms: first('composer.reset'),
    tap_to_commit_live_ms: w.commits[SEND_TRACE_LIVE_VIEW] ?? NaN,
    tap_to_commit_composer_ms: w.commits[SEND_TRACE_COMPOSER] ?? NaN,
    tap_to_frame_live_ms: first(`frame:${SEND_TRACE_LIVE_VIEW}`),
    tap_to_session_update_ms: first('ws.session_update'),
    tap_to_echo_ms: first('echo.landed'),
    drains: count('drain.runDelta'),
    memo_runs: w.memos.length,
    memo_total_ms: sum(memoMs),
    memo_max_ms: memoMs.length ? Math.max(...memoMs) : NaN,
    memo_first_ms: memoMs[0] ?? NaN,
    historical_messages: lastMemo?.historical ?? NaN,
    live_messages: lastMemo?.live ?? NaN,
    output_messages: lastMemo?.out ?? NaN,
    renders_live: w.renders[SEND_TRACE_LIVE_VIEW] ?? 0,
    renders_composer: w.renders[SEND_TRACE_COMPOSER] ?? 0,
    stalls: w.stalls.length,
    stall_total_ms: sum(stallMs),
    stall_max_ms: stallMs.length ? Math.max(...stallMs) : NaN,
  }

  const f = (n: number) => String(Math.round(n)).padStart(6)
  let prev = 0
  const markLines = w.marks.map((m) => {
    const line = `  ${m.name.padEnd(28)} ${f(m.at)} ms  (+${f(m.at - prev)})${m.note ? `  ${m.note}` : ''}`
    prev = m.at
    return line
  })
  const memoLines = w.memos.length
    ? w.memos.map(
        (m) =>
          `  at +${f(m.at)} ms  ${m.ms.toFixed(1).padStart(7)} ms  hist ${m.historical} live ${m.live} pending ${m.pending} -> ${m.out}  changed: ${m.changed.join(',') || 'none'}`,
      )
    : ['  none']
  const stallLines = w.stalls.length
    ? w.stalls.map((s) => `  at +${f(s.at)} ms  JS thread blocked ${Math.round(s.ms)} ms`)
    : [`  none over ${STALL_MS} ms`]

  // eslint-disable-next-line no-console
  console.log(
    `\n[send-trace] tap #${taps} — closed by ${reason}, draft ${w.draftChars} chars\n` +
      `${markLines.join('\n')}\n` +
      `  renders: ${JSON.stringify(w.renders)}\n` +
      `  allMessages memo (${w.memos.length} runs):\n${memoLines.join('\n')}\n` +
      `  JS-thread stalls (${w.stalls.length}):\n${stallLines.join('\n')}\n`,
  )
  logSendTapTrace(fields)
}

/** QA-only: why the iOS edge-swipe back does or does not fire. Console line plus a Sentry log. */
export function backSwipeTrace(event: string, fields: Record<string, string | number | boolean>) {
  if (!ENABLED) return
  console.log(`[back-trace] +${Math.round(now())}ms ${event} ${JSON.stringify(fields)}`)
  logBackSwipeTrace(event, fields)
}

/** QA-only: logs every JS-thread block of STALL_MS or more while a screen is mounted. Returns the stop function. */
export function startStallWatch(screen: string): () => void {
  if (!ENABLED) return () => {}
  let last = now()
  const id = setInterval(() => {
    const t = now()
    const blocked = t - last - TICK_MS
    last = t
    if (blocked >= STALL_MS) backSwipeTrace('stall', { screen, ms: Math.round(blocked) })
  }, TICK_MS)
  return () => clearInterval(id)
}
