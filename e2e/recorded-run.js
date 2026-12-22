'use strict'

// The worker's recorded build-feature run, played the way the worker and the
// streamer would: the run state the worker keeps, and the frame the streamer
// sends for each event. The mock server and RecordedRun.test.tsx both use it, so
// the frames the Maestro flow sees are the ones the unit test checked.

const RECORDING = require('@threadbase-sh/agent-types/fixtures/build-feature-run.json')

const attemptKey = (step) => `${step.id}#${step.attempt}`

const STEPS = [...new Map(RECORDING.filter((e) => e.step).map((e) => [e.step.id, e.step])).values()]
  .map(({ id, label, kind, role }) => ({ id, label, kind, ...(role && { role }) }))

// No frame says whether a check approved. One followed by an earlier step did not.
const starts = RECORDING.filter((e) => e.type === 'stage_transition' && e.step)
const REJECTED = new Set(
  starts.flatMap((e, i) => (starts[i + 1]?.step.position < e.step.position ? [attemptKey(e.step)] : [])),
)

/** The recording as one run of one session. Ids differ per run, as the worker's would. */
function eventsFor({ sessionId, turnId }) {
  return RECORDING.map((event) => ({
    ...event,
    sessionId,
    turnId,
    ...(event.payload?.gateId && { payload: { ...event.payload, gateId: `${turnId}-${event.payload.gateId}` } }),
  }))
}

/** What the worker sends when a person stops a run that sent `events`. */
function stopEvents(events) {
  const last = events[events.length - 1]
  const { card } = foldRun(events)
  return [
    ...(card
      ? [{ ...last, type: 'gate_closed', payload: { gateId: card.gateId, optionIndex: card.options.findIndex(label => label === 'Stop' || label === 'Stop the run'), timedOut: false } }]
      : []),
    { ...last, type: 'agent_output', stage: 'done', step: undefined, payload: { content: '' }, ending: 'stopped' },
  ]
}

/** The run state the worker holds once it sent `events`. */
function foldRun(events) {
  const run = { turnId: events[0].turnId, stale: false, flow: events[0].flow, steps: STEPS, attempts: [], overruled: [] }
  const outputs = new Map()
  const attemptOf = (step) => run.attempts.find((a) => a.step === step.id && a.attempt === step.attempt)
  for (const { type, step, payload, ending } of events) {
    if (type === 'stage_transition' && step) {
      const previous = run.attempts[run.attempts.length - 1]
      run.attempts.push({
        step: step.id,
        attempt: step.attempt,
        status: 'running',
        ...(previous?.approved === false && { sentBackBy: previous.step, notes: outputs.get(`${previous.step}#${previous.attempt}`) }),
      })
    } else if (type === 'agent_output' && step) {
      outputs.set(attemptKey(step), payload.content)
      Object.assign(attemptOf(step), { status: 'done' }, step.kind === 'check' && { approved: !REJECTED.has(attemptKey(step)) })
    } else if (type === 'gate_open') {
      run.card = { ...(payload.intent && { intent: payload.intent }), step: step.id, attempt: step.attempt, gateId: payload.gateId, question: payload.prompt, options: payload.options }
    } else if (type === 'gate_closed') {
      delete run.card
      if (step.kind === 'decision') attemptOf(step).status = 'done'
    }
    if (ending) {
      run.ending = ending
      for (const attempt of run.attempts) if (attempt.status === 'running') attempt.status = 'stopped'
    }
  }
  return run
}

/** One attempt's output, or undefined while it has none. */
function attemptOutput(events, step, attempt) {
  return events.find((e) => e.type === 'agent_output' && e.step?.id === step && e.step.attempt === attempt)?.payload.content
}

/** A question also arrives through the prompt registry. Stop is a run action. */
function questionFrame(event, state = 'open') {
  const { sessionId, payload, seq } = event
  const options = payload.options.slice(0, -1).map((label, i) => ({ optionId: `option-${i}`, label }))
  return {
    type: 'prompt_event', sessionId, sequence: seq,
    prompt: {
      schemaVersion: 1, sessionId, promptId: `prompt-${payload.gateId}`, revision: 1,
      state, intent: 'question', title: 'Question', message: payload.prompt,
      questions: [{
        questionId: 'database', text: payload.prompt, header: 'Question',
        inputMode: options.length ? 'single' : 'text', options, allowOther: true, secret: 'unknown',
      }],
      answerRequirement: 'unknown', expiresAt: null,
      provenance: { source: 'provider', confidence: 'authoritative' },
    },
  }
}

/** The frame the streamer sends to the app for one event. */
function frameFor({ type, sessionId, turnId, stage, reworkAttempt, payload, flow, step, ending }) {
  const relay = { flow, ...(step && { step }), ...(ending && { ending }) }
  switch (type) {
    case 'stage_transition':
      return { type: 'session_update', sessionId, turnId, stage, reworkAttempt, stalledSinceMs: 0, ...relay }
    case 'agent_output':
      return { type: 'agent_output', sessionId, turnId, role: step?.role ?? 'signoff', content: payload.content, stage, reworkAttempt, ...relay }
    case 'gate_open':
      return {
        type: 'permission',
        sessionId,
        prompt: payload.prompt,
        options: payload.options.map((label, i) => ({
          index: i + 1,
          label: payload.intent === 'question' && i === payload.options.length - 1 ? 'Stop' : label,
          ...(payload.noteOptions?.includes(i) && { acceptsNote: true }),
        })),
        gateId: payload.gateId,
        contentKey: payload.gateId,
        ...relay,
      }
    case 'gate_closed':
      return { type: 'permission_cancelled', sessionId }
    default:
      throw new Error(`the recording has an event this module cannot relay: ${type}`)
  }
}

module.exports = { attemptOutput, eventsFor, foldRun, frameFor, questionFrame, stopEvents }
