import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import Reanimated from 'react-native-reanimated'
import { FlashList } from '@shopify/flash-list'
import type { RerunChoice, RunEnding } from '@threadbase-sh/agent-types'
import { useQueryClient } from '@tanstack/react-query'
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { PaperPlaneRight } from 'phosphor-react-native'
import { useConversation } from '@/hooks/useConversations'
import { useSessionDetail } from '@/hooks/useSession'
import { useSessionActions } from '@/hooks/useSessionActions'
import { useQuestionAnswer } from '@/hooks/useQuestionAnswer'
import { runStateKey, useAttemptOutput, useRunState, type RunRead } from '@/hooks/useRunState'
import { useKeyboardInset } from '@/hooks/useKeyboardInset'
import { CHAT_ANCHOR, VIRTUALIZED_LIST_PROPS, useVirtualizedMessageList } from '@/hooks/useVirtualizedMessageList'
import { AttemptCard } from '@/components/conversation/AttemptCard'
import { HideKeyboardButton } from '@/components/conversation/HideKeyboardButton'
import { RunEndedRow } from '@/components/conversation/RunEndedRow'
import { RunStepStrip } from '@/components/conversation/RunStepStrip'
import { MessageItem } from '@/components/conversation/MessageItem'
import { HistoryLoadBoundary } from '@/components/conversation/HistoryLoadBoundary'
import { QuestionCard } from '@/components/terminal/QuestionCard'
import { createApiForServer, NetworkError } from '@/services/api-client'
import { wsManager } from '@/services/ws-client'
import { SESSION_HISTORY_MAX_BYTES } from '@/constants/sessionHistory'
import { useTheme } from '@/contexts/ThemeContext'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useAppDirection } from '@/lib/rtl'
import { stepLabel } from '@/lib/stepLabel'
import type { LiveRunState, Message, RunAttempt } from '@/types/api'

interface Props {
  serverId: string
  sessionId: string
}

type MessageRow = { kind: 'message'; id: string; message: Message; turnId?: string }
type AttemptRow = { kind: 'attempt'; id: string; attempt: RunAttempt; label: string; sentBackBy?: string; hasOutput: boolean }
type EndedRow = {
  kind: 'ended'
  id: string
  ending: RunEnding
  failedStep?: string
  reason?: string | null
  overruled?: string[]
  continueFrom?: string
}
type Row = MessageRow | AttemptRow | EndedRow | { kind: 'failure'; id: string; reason: string | null }

/** A turn this view saw start: from our own accepted POST, or a stage frame. */
interface OpenTurn {
  turnId: string | null
  stage?: string
  reworkAttempt?: number
}

type SendError = 'busy' | 'historyFull' | 'failed'

const DEFAULT_RETRY_AFTER_MS = 1000

// Live failure reasons by `${serverId}:${sessionId}`, outside the component so a
// remount still shows them. The streamer does not persist them, so an app reload
// falls back to the generic "ended without an answer" row. A null is a run that was
// stopped: the run state only tells so until the next run starts.
const failureReasonsBySession = new Map<string, ReadonlyMap<string, string | null>>()

export function __resetFailureReasonsForTests() {
  failureReasonsBySession.clear()
}

// The streamer writes each message uuid as `${turnId}-${role}`; Message has no turnId field.
function turnIdOf(message: Message): string | undefined {
  return message.uuid?.match(/^(.+)-(?:user|assistant)$/)?.[1]
}

function textMessage(id: string, role: Message['role'], text: string): Message {
  return { id, role, content: [{ type: 'text', text }], timestamp: new Date().toISOString() }
}

function stageLabel(turn: OpenTurn | null, t: TFunction<'conversation'>): string {
  switch (turn?.stage) {
    case 'queued':
      return t('multiAgent.stage.queued')
    case 'review':
      return t('multiAgent.stage.review')
    case 'rework':
      return typeof turn.reworkAttempt === 'number'
        ? t('multiAgent.stage.reworkAttempt', { attempt: turn.reworkAttempt })
        : t('multiAgent.stage.rework')
    default:
      // thinking, processing, sign-off, and any stage this build does not know.
      return t('multiAgent.stage.working')
  }
}

function messageText(message: Message): string {
  return message.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
}

function closeTurn(prev: OpenTurn | null, turnId: string): OpenTurn | null {
  return prev && (prev.turnId == null || prev.turnId === turnId) ? null : prev
}

function sendErrorText(error: SendError, t: TFunction<'conversation'>): string {
  switch (error) {
    case 'busy':
      return t('multiAgent.busy')
    case 'historyFull':
      return t('multiAgent.historyFull')
    case 'failed':
      return t('multiAgent.sendFailed')
  }
}

function stepName(run: LiveRunState, id: string, language: string): string {
  return stepLabel(run.steps.find((step) => step.id === id) ?? { id }, language)
}

function stepKind(run: LiveRunState, id: string) {
  return run.steps.find((step) => step.id === id)?.kind
}

/** The attempt whose rejection the open question is about. */
function rejectedAttempt(run: LiveRunState | undefined): RunAttempt | undefined {
  const card = run?.card
  return card && run.attempts.find((a) => a.step === card.step && a.attempt === card.attempt && a.approved === false)
}

/** The run's attempts as rows. The notes of a rejection that waits for a person are not in the run: they are that check's output. */
function attemptRows(run: LiveRunState, rejectionNotes: string | undefined, language: string): AttemptRow[] {
  const labelOf = (id: string) => stepName(run, id, language)
  const rejected = rejectedAttempt(run)
  return run.attempts.map((attempt) => ({
    kind: 'attempt',
    id: `attempt-${run.turnId}-${attempt.step}-${attempt.attempt}`,
    attempt: attempt === rejected ? { ...attempt, notes: rejectionNotes } : attempt,
    label: labelOf(attempt.step),
    sentBackBy: attempt.sentBackBy ? labelOf(attempt.sentBackBy) : undefined,
    hasOutput: stepKind(run, attempt.step) !== 'decision',
  }))
}

/** How the run ended, or nothing while it has not. */
function endedRow(run: RunRead, reason: string | null | undefined, language: string): EndedRow | undefined {
  if (!run.ending) return undefined
  const row: EndedRow = { kind: 'ended', id: `ended-${run.turnId}`, ending: run.ending, reason }
  if (run.stale) return row
  const failed = run.attempts.find((attempt) => attempt.status === 'failed')
  const last = run.attempts.at(-1)?.step
  // The worker keeps results to continue from only past the first step, and only while it still answers for the run.
  const canRerun =
    (run.ending === 'stopped' || run.ending === 'failed') &&
    !run.outOfDate &&
    run.steps.findIndex((step) => step.id === last) > 0
  return {
    ...row,
    failedStep: failed && stepName(run, failed.step, language),
    overruled: run.overruled.map((id) => stepName(run, id, language)),
    continueFrom: canRerun && last ? stepName(run, last, language) : undefined,
  }
}

/**
 * A multi-agent session has no PTY: the conversation is its only surface. History
 * comes from the conversation endpoint, so a phone that joins after the turn ended
 * still sees the answer; live `agent_output` / `turn_failure` frames layer on top
 * until the next history fetch carries them.
 *
 * History is read by session id, not `session.conversationId`: the streamer writes
 * every turn to `<sessionId>.jsonl`, and a resumed session keeps the old
 * conversationId, which would show the old turns and never the new ones.
 */
export function MultiAgentConversationView({ serverId, sessionId }: Props) {
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const { t } = useTranslation('conversation')
  const qc = useQueryClient()
  const router = useRouter()
  const keyboardInset = useKeyboardInset()

  const isFocused = useIsFocused()
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useConversation(serverId, sessionId, {
    maxBytes: SESSION_HISTORY_MAX_BYTES,
    drainEnabled: isFocused,
  })
  const { onStartReached } = useVirtualizedMessageList({
    older: { hasMore: Boolean(hasNextPage), isFetching: isFetchingNextPage, fetch: fetchNextPage },
  })
  const { data: session } = useSessionDetail(serverId, sessionId)
  const { language } = useAppDirection()
  const { data: run } = useRunState(serverId, sessionId)
  const liveRun = run && !run.stale ? run : undefined
  const rejected = rejectedAttempt(liveRun)
  const { data: rejectionNotes } = useAttemptOutput(
    liveRun && rejected
      ? { serverId, sessionId, turnId: liveRun.turnId, step: rejected.step, attempt: rejected.attempt }
      : undefined,
  )
  const [live, setLive] = useState<MessageRow[]>([])
  const [open, setOpen] = useState<OpenTurn | null>(null)
  const sessionKey = `${serverId}:${sessionId}`
  const [failureReasons, setFailureReasons] = useState<ReadonlyMap<string, string | null>>(
    () => failureReasonsBySession.get(sessionKey) ?? new Map(),
  )
  useEffect(() => {
    failureReasonsBySession.set(sessionKey, failureReasons)
  }, [sessionKey, failureReasons])
  const stoppedTurn = run?.ending === 'stopped' ? run.turnId : undefined
  if (stoppedTurn && !failureReasons.has(stoppedTurn)) {
    setFailureReasons(new Map(failureReasons).set(stoppedTurn, null))
  }
  // False until history and session state were fetched after mount: the persisted
  // history may predate an answer, which would read as a turn that ended without one.
  const [fresh, setFresh] = useState(false)

  const refetchHistory = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['conversation', serverId, sessionId] })
  }, [qc, serverId, sessionId])

  const refetchRun = useCallback(() => {
    void qc.invalidateQueries({ queryKey: runStateKey(serverId, sessionId) })
  }, [qc, serverId, sessionId])

  const resync = useCallback(
    () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['conversation', serverId, sessionId] }),
        qc.invalidateQueries({ queryKey: ['session', serverId, sessionId] }),
        // Also what brings a lost sign-off card back: the streamer sends an open one again on this read.
        qc.invalidateQueries({ queryKey: runStateKey(serverId, sessionId) }),
      ]),
    [qc, serverId, sessionId],
  )

  // A reconnect may have dropped the done/turn_failure frame, so the local flag is
  // dropped and the turn re-derived from fresh history and session state.
  useEffect(() => {
    let alive = true
    void resync().finally(() => {
      if (alive) setFresh(true)
    })
    const unsub = wsManager.onAnyStatusChange((id, status) => {
      if (id !== serverId || status !== 'connected') return
      // Cleared only once fresh state is in: clearing first lets the stale cached
      // status read as at rest, flashing a failure row and re-enabling send.
      void resync().finally(() => setOpen(null))
    })
    return () => {
      alive = false
      unsub()
    }
  }, [serverId, resync])

  // There is no PTY, so useTerminalStream never subscribes; without this, a late
  // join never gets the open sign-off gate replayed and the card stays hidden.
  useFocusEffect(
    useCallback(() => {
      wsManager.acquireSession(serverId, sessionId)
      return () => wsManager.releaseSession(serverId, sessionId)
    }, [serverId, sessionId]),
  )


  const messageRows = useMemo<MessageRow[]>(() => {
    const history = [...(data?.messages ?? [])].sort(
      (a, b) => (a.messageIndex ?? Number.MAX_SAFE_INTEGER) - (b.messageIndex ?? Number.MAX_SAFE_INTEGER),
    )
    // ponytail: dedupe by role+text, so a repeated identical prompt hides its echo until the refetch lands.
    const seen = new Set(history.map((m) => `${m.role}:${messageText(m)}`))
    const pending = live.filter((r) => !seen.has(`${r.message.role}:${messageText(r.message)}`))
    return [...history.map((m): MessageRow => ({ kind: 'message', id: m.id, message: m, turnId: turnIdOf(m) })), ...pending]
  }, [data?.messages, live])

  const { respondToQuestion, answerPermission, answerPrompt, cancelRun } = useSessionActions(serverId, sessionId)
  const { activeQuestion, answerBusy, handleAnswerPermission, handleAnswerQuestion, handleAnswerPrompt, handleAnswerPromptRow, answerErrorMessage } =
    useQuestionAnswer({ serverId, sessionId, respondToQuestion, answerPermission, answerPrompt, multiAgent: true })

  const answeredTurns = useMemo(
    () => new Set(messageRows.flatMap((r) => (r.message.role !== 'user' && r.turnId ? [r.turnId] : []))),
    [messageRows],
  )
  const endedRun = run?.ending ? run.turnId : undefined
  const isEnded = useCallback(
    (turnId: string | null | undefined) =>
      turnId != null && (answeredTurns.has(turnId) || failureReasons.has(turnId) || turnId === endedRun),
    [answeredTurns, failureReasons, endedRun],
  )
  const last = messageRows.at(-1)
  const lastPrompt = last?.message.role === 'user' ? last : undefined
  // The session's own turn lock, when the streamer sends it: a turn id while a turn
  // holds the lock (the sign-off card included), null when none is in flight.
  // undefined means no field (older streamer), and the derivation below applies.
  const lock = session?.currentTurnId
  // Late join without the field: the stage frames so far were missed, so an
  // unanswered last prompt counts as open while the session is not at rest. The
  // sign-off card sets status waiting_input while the streamer still holds the lock.
  const joinedOpen =
    lock !== undefined
      ? typeof lock === 'string' && !isEnded(lock)
      : lastPrompt != null &&
        !isEnded(lastPrompt.turnId) &&
        (session?.status === 'running' || activeQuestion != null)
  const turnOpen = (open != null && !isEnded(open.turnId)) || joinedOpen
  const currentTurnId =
    open?.turnId ?? (joinedOpen ? (typeof lock === 'string' ? lock : lastPrompt?.turnId) : undefined) ?? null
  const atRest = (lock !== undefined || session?.status === 'waiting_input') && !turnOpen && activeQuestion == null
  const busy = turnOpen || activeQuestion != null

  const turnRef = useRef({ currentTurnId, isEnded })
  useEffect(() => {
    turnRef.current = { currentTurnId, isEnded }
  })

  useEffect(() => {
    let unsubs: (() => void)[] = []
    const bind = () => {
      unsubs.forEach((u) => u())
      const client = wsManager.getClient(serverId)
      if (!client) {
        unsubs = []
        return
      }
      unsubs = [
        client.on('agent_output', (msg) => {
          if (msg.type !== 'agent_output' || msg.sessionId !== sessionId) return
          refetchRun()
          // Worker drafts and reviewer notes are internal; only the done answer is the reply.
          if (msg.stage !== 'done') return
          // A stopped run has no answer.
          if (msg.content) setLive((prev) => [...prev, { kind: 'message', id: `live-${msg.turnId}`, turnId: msg.turnId, message: textMessage(`live-${msg.turnId}`, 'assistant', msg.content) }])
          if (msg.ending === 'stopped') setFailureReasons((prev) => new Map(prev).set(msg.turnId, null))
          setOpen((prev) => closeTurn(prev, msg.turnId))
          refetchHistory()
        }),
        client.on('turn_failure', (msg) => {
          if (msg.type !== 'turn_failure' || msg.sessionId !== sessionId) return
          setFailureReasons((prev) => new Map(prev).set(msg.turnId, msg.reason))
          setOpen((prev) => closeTurn(prev, msg.turnId))
          refetchHistory()
          refetchRun()
        }),
        // Stage frames carry no session object. Only the current turn moves the label;
        // a frame for a turn that already ended changes nothing. Frames that do carry the
        // session must not read the run again: the streamer sends one on every such read.
        client.on('session_update', (msg) => {
          if (msg.type !== 'session_update' || msg.session || msg.sessionId !== sessionId) return
          if (typeof msg.turnId !== 'string' || typeof msg.stage !== 'string') return
          refetchRun()
          if (msg.stage === 'done') return
          const { currentTurnId, isEnded } = turnRef.current
          if (isEnded(msg.turnId) || (currentTurnId != null && msg.turnId !== currentTurnId)) return
          setOpen({ turnId: msg.turnId, stage: msg.stage, reworkAttempt: msg.reworkAttempt })
        }),
      ]
    }
    bind()
    // On a cold start the client is created after this effect ran.
    const unsubStatus = wsManager.onAnyStatusChange((id, status) => {
      if (id === serverId && status === 'connected') bind()
    })
    return () => {
      unsubs.forEach((u) => u())
      unsubStatus()
    }
  }, [serverId, sessionId, refetchHistory, refetchRun])

  // Each failure sits right after its own prompt. Position decides which prompt
  // went unanswered; the turnId (from the uuid) only looks up a live reason.
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    let attempts = liveRun ? attemptRows(liveRun, rejectionNotes ?? undefined, language) : []
    const placeAttempts = () => {
      out.push(...attempts)
      attempts = []
    }
    const savedReason = messageRows.find((row) => row.message.failed === true && row.turnId === run?.turnId)
    // The line about the run's ending says what a failure row would.
    const ended =
      run &&
      endedRow(run, failureReasons.get(run.turnId) ?? (savedReason && messageText(savedReason.message)), language)
    const placeMessage = (row: MessageRow, i: number) => {
      const ofRun = row.turnId != null && row.turnId === run?.turnId
      // The attempts follow the run's prompt, and come before its answer when the prompt is on an older page.
      if (ofRun && row.message.role !== 'user') placeAttempts()
      // A persisted failure is the failure row; it already follows its own prompt.
      if (row.message.failed === true) {
        if (!(ofRun && ended)) out.push({ kind: 'failure', id: `failure-${row.id}`, reason: messageText(row.message) || null })
        return
      }
      out.push(row)
      if (row.message.role !== 'user') return
      if (ofRun) placeAttempts()
      // An assistant row after the prompt (answer or failed) means no live or generic row.
      const next = messageRows[i + 1]
      if (next && next.message.role !== 'user') return
      if (ofRun && ended) return
      const reason = row.turnId ? failureReasons.get(row.turnId) : undefined
      if (reason === null) {
        out.push({ kind: 'ended', id: `ended-${row.id}`, ending: 'stopped' })
        return
      }
      if (next || reason != null || (atRest && fresh)) {
        out.push({ kind: 'failure', id: `failure-${row.id}`, reason: reason ?? null })
      }
    }
    const lastOfRun = messageRows.map((row) => row.turnId != null && row.turnId === run?.turnId).lastIndexOf(true)
    messageRows.forEach((row, i) => {
      placeMessage(row, i)
      if (ended && i === lastOfRun) out.push(ended)
    })
    placeAttempts()
    if (ended && lastOfRun === -1) out.push(ended)
    return out
  }, [messageRows, failureReasons, atRest, fresh, run, liveRun, rejectionNotes, language])

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<SendError | null>(null)

  const startTurn = useCallback(async (body: { text: string } | { rerun: RerunChoice }) => {
    if (sending) return
    setSending(true)
    setSendError(null)
    const api = createApiForServer(serverId)
    const post = () => api.post<{ turnId?: string } | undefined>(`/api/sessions/${sessionId}/input`, body)
    try {
      let res
      try {
        res = await post()
      } catch (err) {
        if (!(err instanceof NetworkError && err.code === 'SESSION_BUSY')) throw err
        await new Promise((resolve) => setTimeout(resolve, err.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS))
        res = await post()
      }
      const turnId = typeof res?.turnId === 'string' ? res.turnId : null
      setOpen({ turnId })
      // The streamer writes the line of a rerun itself.
      if ('text' in body) {
        const id = turnId ? `${turnId}-user` : `sent-${Date.now()}`
        setDraft('')
        setLive((prev) => [...prev, { kind: 'message', id, turnId: turnId ?? undefined, message: textMessage(id, 'user', body.text) }])
      }
      // No frame announces the new turn's lock, and the stop button goes by it.
      void resync()
    } catch (err) {
      const code = err instanceof NetworkError ? err.code : undefined
      setSendError(code === 'SESSION_BUSY' ? 'busy' : code === 'SESSION_HISTORY_FULL' ? 'historyFull' : 'failed')
    } finally {
      setSending(false)
    }
  }, [sending, serverId, sessionId, resync])

  const send = () => {
    const text = draft.trim()
    if (text) void startTurn({ text })
  }

  const selectOption = useCallback(
    (questionIndex: number, optionIndex: number, note?: string) => {
      if (!activeQuestion) return
      if (activeQuestion.source === 'prompt') {
        void handleAnswerPrompt(optionIndex)
        return
      }
      if (activeQuestion.source === 'permission') {
        void handleAnswerPermission(optionIndex, note)
        return
      }
      if (!activeQuestion.toolUseId) return
      const q = activeQuestion.questions[questionIndex]
      void handleAnswerQuestion(activeQuestion.toolUseId, { [q.question]: q.options[optionIndex].label })
    },
    [activeQuestion, handleAnswerPermission, handleAnswerPrompt, handleAnswerQuestion],
  )

  const runTurnId = run?.turnId
  const renderItem = useCallback(
    ({ item }: { item: Row }) => {
      switch (item.kind) {
        case 'failure':
          return (
            <View style={styles.failure} testID="multi-agent-turn-failure">
              <Text style={styles.failureTitle}>{t('multiAgent.turnFailed')}</Text>
              <Text style={styles.failureReason}>{item.reason ?? t('multiAgent.turnEndedWithoutAnswer')}</Text>
            </View>
          )
        case 'ended':
          return (
            <RunEndedRow
              ending={item.ending}
              failedStep={item.failedStep}
              reason={item.reason}
              overruled={item.overruled}
              continueFrom={item.continueFrom}
              disabled={busy || sending}
              onRerun={(choice) => {
                if (runTurnId) void startTurn({ rerun: { choice, runId: runTurnId } })
              }}
            />
          )
        case 'attempt':
          return (
            <AttemptCard
              attempt={item.attempt}
              label={item.label}
              sentBackBy={item.sentBackBy}
              onPress={
                item.hasOutput
                  ? () =>
                      router.push({
                        pathname: '/session/attempt',
                        params: {
                          server: serverId,
                          session: sessionId,
                          turn: runTurnId,
                          step: item.attempt.step,
                          attempt: String(item.attempt.attempt),
                          label: item.label,
                        },
                      })
                  : undefined
              }
            />
          )
        case 'message':
          return <MessageItem message={item.message} isLast={false} />
      }
    },
    [styles, t, router, serverId, sessionId, runTurnId, busy, sending, startTurn],
  )

  const runningStep = liveRun?.attempts.find((a) => a.status === 'running')?.step
  // No event of this turn yet: nothing has picked it up, as far as anyone can tell.
  const awaitingWorker =
    currentTurnId != null &&
    open?.stage === undefined &&
    liveRun?.turnId !== currentTurnId &&
    (open != null || run?.stale === true)
  const runningLabel = awaitingWorker
    ? t('multiAgent.waitingForWorker')
    : liveRun && runningStep
      ? t('multiAgent.runningStep', { step: stepName(liveRun, runningStep, language) })
      : stageLabel(open, t)
  const footer = activeQuestion ? (
    // A run can ask the same question twice; the key drops the note typed for the last one.
    <QuestionCard
      key={activeQuestion.promptId ?? activeQuestion.permissionGateId}
      block={activeQuestion}
      onSelect={selectOption}
      busy={answerBusy || cancelRun.isPending}
      onSubmitOther={activeQuestion.source === 'prompt' ? (_, text) => { void handleAnswerPromptRow({ text }) } : undefined}
      onStopRun={activeQuestion.source === 'prompt' ? () => cancelRun.mutate() : undefined}
    />
  ) : turnOpen ? (
    <View style={styles.working} testID="multi-agent-working">
      <ActivityIndicator size="small" color={theme.text.secondary} />
      <Text style={styles.workingText}>{runningLabel}</Text>
    </View>
  ) : null
  const placeholder = busy ? t('multiAgent.waitForTurn') : t('multiAgent.placeholder')
  const sendDisabled = sending || busy || !draft.trim()

  // A restarted streamer forgets the session's flow; the saved conversation still names it.
  const hadSteps = Boolean(session?.flow ?? data?.flow)
  const errorText = activeQuestion?.source === 'prompt' && cancelRun.isError
    ? t('multiAgent.stopFailed')
    : sendError ? sendErrorText(sendError, t) : (answerErrorMessage ?? null)

  return (
    <Reanimated.View style={[styles.container, keyboardInset]} testID="multi-agent-conversation">
      {liveRun ? <RunStepStrip run={liveRun} /> : null}
      {liveRun?.outOfDate && !liveRun.ending ? (
        <Text style={styles.runNote} testID="run-out-of-date">{t('multiAgent.outOfDate')}</Text>
      ) : null}
      {run?.stale && hadSteps && !turnOpen ? (
        <Text style={styles.runNote} testID="run-steps-gone">{t('multiAgent.stepsGone')}</Text>
      ) : null}
      <FlashList
        {...VIRTUALIZED_LIST_PROPS}
        testID="multi-agent-conversation-list"
        data={rows}
        keyExtractor={(row) => row.id}
        getItemType={(row) => row.kind}
        renderItem={renderItem}
        maintainVisibleContentPosition={CHAT_ANCHOR}
        keyboardShouldPersistTaps="handled"
        onStartReached={onStartReached}
        ListHeaderComponent={<HistoryLoadBoundary hasOlder={Boolean(hasNextPage)} isFetching={isFetchingNextPage} />}
        ListFooterComponent={footer}
      />
      {errorText ? (
        <View style={styles.errorRow}>
          <Text style={styles.errorText} testID="multi-agent-send-error">{errorText}</Text>
          {sendError === 'historyFull' ? (
            <TouchableOpacity onPress={() => router.push('/browse')} testID="multi-agent-new-conversation">
              <Text style={styles.errorAction}>{t('multiAgent.newConversation')}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      <View style={styles.composer}>
        <HideKeyboardButton />
        <View style={styles.composerRow}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder={placeholder}
            placeholderTextColor={theme.text.secondary}
            multiline
            testID="multi-agent-input"
          />
          <TouchableOpacity
            onPress={send}
            disabled={sendDisabled}
            accessibilityRole="button"
            accessibilityLabel={t('multiAgent.send')}
            style={[styles.sendButton, sendDisabled && styles.sendDisabled]}
            testID="multi-agent-send"
          >
            <PaperPlaneRight size={20} color={theme.text.onAccent} weight="fill" />
          </TouchableOpacity>
        </View>
      </View>
    </Reanimated.View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.bg.primary },
    runNote: { color: theme.text.secondary, fontSize: font.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
    failure: {
      marginHorizontal: spacing.md,
      marginVertical: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.text.danger,
    },
    failureTitle: { color: theme.text.danger, fontSize: font.sm, fontWeight: '600' },
    failureReason: { color: theme.text.secondary, fontSize: font.sm, marginTop: spacing.xs },
    working: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginHorizontal: spacing.md,
      marginVertical: spacing.sm,
    },
    workingText: { color: theme.text.secondary, fontSize: font.sm },
    errorRow: { paddingHorizontal: spacing.md, paddingTop: spacing.sm, gap: spacing.xs },
    errorText: { color: theme.text.danger, fontSize: font.sm },
    errorAction: { color: theme.text.accent, fontSize: font.sm, fontWeight: '600' },
    composer: {
      gap: spacing.sm,
      padding: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
    },
    composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
    input: {
      flex: 1,
      maxHeight: 120,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.bg.secondary,
      color: theme.text.primary,
      fontSize: font.base,
      textAlign: 'auto',
    },
    sendButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.text.accent,
    },
    sendDisabled: { opacity: 0.4 },
  })
}
