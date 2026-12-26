import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import Reanimated, { runOnJS } from 'react-native-reanimated'
import { useKeyboardHandler } from 'react-native-keyboard-controller'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useIsFocused, useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import { useConversation } from '@/hooks/useConversations'
import { useConversationStream } from '@/hooks/useConversationStream'
import { useSessionActions } from '@/hooks/useSessionActions'
import { useQuestionAnswer } from '@/hooks/useQuestionAnswer'
import { useChatAboutQuestion } from '@/hooks/useChatAboutQuestion'
import { useQuestionCancel } from '@/hooks/useQuestionCancel'
import { isPromptPendingError } from '@/services/api-client'
import { useSessionDetail } from '@/hooks/useSession'
import { useTerminalStream } from '@/hooks/useTerminalStream'
import { usePromptSuggestion } from '@/hooks/usePromptSuggestion'
import { useComposerState } from '@/hooks/useComposerState'
import { useFileMentions } from '@/hooks/useFileMentions'
import { useKeyboardInset } from '@/hooks/useKeyboardInset'
import { MessageItem } from '@/components/conversation/MessageItem'
import { MessageQuoteContext } from '@/components/conversation/MessageContextMenu'
import { HistoryLoadBoundary } from '@/components/conversation/HistoryLoadBoundary'
import { InheritedHistoryDivider } from '@/components/conversation/InheritedHistoryDivider'
import { ThinkingBubble, useHoldQuestionHost } from '@/components/conversation/ThinkingBubble'
import { stripAnsi } from '@/utils/stripAnsi'
import { stripBoxDrawing } from '@/utils/stripBoxDrawing'
import { foldAnsweredQuestions } from '@/utils/foldAnsweredQuestions'
import { dropSeenLive, mergeLiveMessages, resolveToolNames } from '@/utils/mergeLiveMessages'
import { ChatComposer } from '@/components/conversation/ChatComposer'
import { SlashCommandBoard } from '@/components/shared/SlashCommandBoard'
import { SlashCommandArgModal } from '@/components/shared/SlashCommandArgModal'
import { wsManager } from '@/services/ws-client'
import { markSessionUsed } from '@/lib/sessionUsage'
import type { Message, Session } from '@/types/api'
import { useTheme } from '@/contexts/ThemeContext'
import { webSheetWidth } from '@/lib/webModal'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { COPILOT_PROVIDER, type ProviderName } from '@/constants/providers'
import { pendingSendsKey, usePendingSendsStore, type PendingSend } from '@/stores/pendingSends'
import { preferRawTerminal } from '@/lib/renderConfidence'
import { deriveSessionPresentation, isWorkingTurn } from '@/lib/sessionPresentation'
import { RenderErrorBoundary } from '@/components/RenderErrorBoundary'
import { SESSION_HISTORY_MAX_BYTES } from '@/constants/sessionHistory'
import { useInitialScrollToEnd } from '@/hooks/useInitialScrollToEnd'
import { CHAT_ANCHOR, MESSAGE_LIST_PROPS, useVirtualizedMessageList } from '@/hooks/useVirtualizedMessageList'
import { generateUUID } from '@/services/device-id'
import { countAgentRepliesAfter, latestTimestamp } from '@/utils/countAgentReplies'
import { ArrowClockwise, CaretDown, Question, WarningCircle, X } from 'phosphor-react-native'

interface Props {
  serverId: string
  sessionId: string
  conversationId: string
  provider?: ProviderName | string | null
  /** Session cwd on the streamer's machine; `@` mentions list files relative to it. */
  projectPath?: string | null
  /** The session's extra directories, offered by the `@` picker. */
  additionalPaths?: readonly string[]
  /** Disable the composer while the session's PTY is still waking up. */
  disabled?: boolean
  /** The raw-keys row, when open; rides the keyboard with the composer. */
  composerAccessory?: React.ReactNode
  /** Prefer raw terminal when chat normalization looks unreliable. */
  onPreferRawTerminal?: () => void
}

// Concatenate a user message's text blocks. Used for display (RenderErrorBoundary's
// rawFallback) as well as echo matching below — keep it exact/unnormalized.
function userMessageText(m: Message): string {
  return m.content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim()
}

// Echo-matching key only (never display): the optimistic bubble shows the typed
// caption alone, but a send with an attachment echoes back as `@path/to/file
// caption` — strip the @refs so both sides compare on the same substance, and
// collapse whitespace so incidental differences don't strand the bubble.
// Fallback only: a streamer that echoes clientMessageId matches by id first.
// ponytail: exact-text matching, so on an older server a normalization this
// doesn't anticipate (e.g. leftover input-box text in front of the prompt) can
// still leave a pending bubble stuck until reload.
function echoMatchKey(m: Message): string {
  return userMessageText(m)
    .replace(/@\S+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const MIRRORED_LINE_CAP = 5

function assistantTextLines(m: Message): string[] {
  if (m.role !== 'assistant') return []
  return m.content.flatMap((block) =>
    block.type === 'text' ? block.text.split(/\r?\n/) : [],
  )
}

// Distance from the end, in px, within which the reader counts as following the
// conversation rather than reading back through it.
const FOLLOW_TAIL_THRESHOLD_PX = 100

// A sent prompt with no transcript echo by now gets "Not confirmed". The
// streamer's own Enter resend fires at 1.5 s, so this sits well past it.
const UNCONFIRMED_AFTER_MS = 10_000
const NO_PENDING: PendingSend[] = []

// Ids outlive the process (pending sends persist), so a bare counter would
// collide with a bubble restored from the last run.
let optimisticSeq = 0
function newOptimisticId(): string {
  optimisticSeq += 1
  return `optimistic-${Date.now()}-${optimisticSeq}`
}
function optimisticMessage({ id, text, clientMessageId }: PendingSend): Message {
  return {
    id,
    clientMessageId,
    uuid: null,
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp: '',
    is_sidechain: false,
    parent_uuid: null,
  }
}

export function LiveConversationView({
  serverId,
  sessionId,
  conversationId,
  provider,
  projectPath = null,
  additionalPaths,
  disabled = false,
  composerAccessory = null,
  onPreferRawTerminal,
}: Props) {
  const theme = useTheme()
  const { t } = useTranslation('conversation')
  const { t: tTerminal } = useTranslation('terminal')
  const styles = makeStyles(theme)
  const listRef = useRef<FlashListRef<Message>>(null)
  const { stickToEnd, releasePin, noteScrollOffset, repin } = useInitialScrollToEnd(listRef, true)
  const qc = useQueryClient()
  const router = useRouter()
  const isFocused = useIsFocused()
  const leaveToHome = useCallback(() => router.replace('/'), [router])
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)
  // A turn finished while the reader was scrolled away from the tail.
  const [newResponseBelow, setNewResponseBelow] = useState(false)
  // Timestamp of the last message the reader had seen when they left the tail;
  // the pill counts the agent's replies after it.
  const [awayFromTs, setAwayFromTs] = useState<string | null>(null)
  const latestTsRef = useRef<string | null>(null)
  const keyboardInset = useKeyboardInset()
  // The list opens pinned to the end (useInitialScrollToEnd).
  const followingTailRef = useRef(true)
  const wasFollowingTailRef = useRef(true)

  // Optimistic user turns: shown immediately on send so the bubble doesn't
  // wait for the JSONL to round-trip back over the WS. Cleared per id once the
  // matching echo arrives in the historical/live stream (matched on text).
  // Persisted: a reload must not hide a message the agent may never have got.
  const pendingKey = pendingSendsKey(serverId, sessionId)
  const pending = usePendingSendsStore((s) => s.byKey[pendingKey]) ?? NO_PENDING
  const addPending = usePendingSendsStore((s) => s.add)
  const updatePending = usePendingSendsStore((s) => s.update)
  const removePending = usePendingSendsStore((s) => s.remove)
  const markSent = usePendingSendsStore((s) => s.markSent)
  const pendingSends = useMemo(() => pending.map(optimisticMessage), [pending])
  // Sends made while a turn was already in flight. Decided at send time: a first
  // message also sees the status flip to running right after it, and must not
  // jump below the reply it started.
  const [queuedSendIds, setQueuedSendIds] = useState<string[]>([])
  // A provider with no transcript (Copilot) never echoes the user's text back, so a
  // pending send is not a reliable "turn still open" signal. It only counts until the
  // turn it started has run and ended.
  const [awaitingTurn, setAwaitingTurn] = useState(false)
  const sawRunning = useRef(false)

  // Historical messages (REST). Bounded by SESSION_HISTORY_MAX_BYTES so a huge
  // conversation doesn't seed the whole heap on open — the rest pages in on
  // backward scroll via onStartReached below (see docs/superpowers/specs/
  // 2026-08-15-session-history-byte-budget-design.md).
  const { data, isLoading: isHistoryLoading, fetchNextPage, hasNextPage, isFetchingNextPage } = useConversation(serverId, conversationId, {
    maxBytes: SESSION_HISTORY_MAX_BYTES,
    drainEnabled: isFocused,
  })
  const inheritedHistory = data?.inheritedHistory
  // Matched against the rendered rows, so the seam appears as soon as the page
  // carrying the boundary message loads.
  const forkSeam = inheritedHistory?.kind === 'divider' ? inheritedHistory : undefined
  const { onStartReached } = useVirtualizedMessageList({
    older: { hasMore: Boolean(hasNextPage), isFetching: isFetchingNextPage, fetch: fetchNextPage },
  })

  // Live appended messages (WS)
  const { liveMessages } = useConversationStream(serverId, sessionId, conversationId)

  // Session status for thinking indicator and the queued-send placement
  const { data: session } = useSessionDetail(serverId, sessionId)
  const turnInFlight = isWorkingTurn(session)

  const unconfirmedIds = useMemo(
    () => new Set(pending.filter((p) => p.unconfirmed).map((p) => p.id)),
    [pending],
  )

  // Memoized so `data` keeps its identity across unrelated re-renders.
  // FlashList runs its autoscroll-to-bottom check on every `data` identity
  // change, so a fresh array from e.g. the jump-to-latest FAB toggling
  // snapped a reader who had scrolled up a few lines back to the tail.
  const { allMessages, queuedIds, thinkingMessageLines, echoedIds } = useMemo(() => {
    const historicalMessages: Message[] = data?.messages ?? []
    // Historical carries a server message_index; live WS messages do not (yet —
    // real indexes arrive with the WS-resume follow-up). Order historical by
    // index; live messages keep arrival order after history. Never assign a
    // synthetic index to a live message and never write one back to the query
    // cache — the derived cursor must stay "max index over server-indexed
    // messages" so it can't be advanced by a client-guessed value.
    const orderedHistorical = [...historicalMessages].sort((a, b) => {
      const ai = a.messageIndex ?? Number.MAX_SAFE_INTEGER
      const bi = b.messageIndex ?? Number.MAX_SAFE_INTEGER
      return ai - bi
    })

    // Deduplicate live messages against historical by uuid, then messageIndex
    // (id never matches across REST/WS: REST uses index-based ids, WS uses uuid/timestamp).
    const newLive = dropSeenLive(orderedHistorical, liveMessages)

    // Drop optimistic turns whose echo has landed, one-for-one: by the
    // clientMessageId the streamer echoes back, else by text (older servers,
    // and providers whose lines the streamer does not tag).
    const allStreamed = [...orderedHistorical, ...newLive]
    const liveAssistantLines = turnInFlight ? newLive.flatMap(assistantTextLines) : []
    const echoes = allStreamed.filter((m) => m.role === 'user')
    const stillPending = (() => {
      const remaining = [...pendingSends]
      for (const echo of echoes) {
        let idx = echo.clientMessageId
          ? remaining.findIndex((m) => m.clientMessageId === echo.clientMessageId)
          : -1
        if (idx === -1) {
          const key = echoMatchKey(echo)
          idx = remaining.findIndex((m) => echoMatchKey(m) === key)
        }
        if (idx !== -1) remaining.splice(idx, 1)
      }
      return remaining
    })()

    // A send made mid-turn waits behind the reply in progress, so it goes after
    // the live messages; once the turn ends it falls back to the inline slot.
    const queued = turnInFlight
      ? stillPending.filter((m) => queuedSendIds.includes(m.id) && !unconfirmedIds.has(m.id))
      : []
    const inline = stillPending.filter((m) => !queued.includes(m))

    // Order: historical → optimistic user bubble → live WS messages → queued sends.
    // Dedup by uuid, messageIndex, then id (shared with the read-only conversation view).
    // newLive above is recomputed inside the helper — kept local here only for the echo matching.
    return {
      allMessages: [
        ...foldAnsweredQuestions(resolveToolNames(mergeLiveMessages(orderedHistorical, liveMessages, inline))),
        ...queued,
      ],
      queuedIds: new Set(queued.map((m) => m.id)),
      thinkingMessageLines: liveAssistantLines,
      echoedIds: pendingSends.filter((m) => !stillPending.includes(m)).map((m) => m.id),
    }
  }, [data?.messages, liveMessages, pendingSends, queuedSendIds, turnInFlight, unconfirmedIds])

  useEffect(() => {
    if (echoedIds.length) removePending(pendingKey, echoedIds)
  }, [echoedIds, pendingKey, removePending])

  // Copilot never echoes, so all its sends would be flagged. A working agent holds
  // the message in its own queue, so the window starts only once the turn is over.
  const confirmsByEcho = provider !== COPILOT_PROVIDER
  useEffect(() => {
    if (!confirmsByEcho || turnInFlight) return
    const timers = pending
      .filter((p) => p.sentAt !== undefined && !p.unconfirmed)
      .map((p) => setTimeout(() => updatePending(pendingKey, p.id, { unconfirmed: true }), UNCONFIRMED_AFTER_MS))
    return () => timers.forEach(clearTimeout)
  }, [confirmsByEcho, turnInFlight, pending, pendingKey, updatePending])

  // The streamer's verdict on the latest send carrying that prompt count. The
  // session record holds it, so it also survives a reload or a missed frame.
  const notSubmitted = session?.inputNotSubmitted
  const notSubmittedAt = typeof notSubmitted?.promptCount === 'number' ? notSubmitted.at : undefined
  const notSentIndex = (() => {
    if (notSubmittedAt === undefined) return -1
    let i = pending.length - 1
    while (i >= 0 && pending[i].promptCount !== notSubmitted?.promptCount) i--
    return i >= 0 && pending[i].retriedFor !== notSubmittedAt ? i : -1
  })()
  const notSentId = notSentIndex >= 0 ? pending[notSentIndex].id : undefined
  // Enter would submit whatever sits in the box now, which is the newer send.
  const retryBlocked = notSentIndex >= 0 && notSentIndex < pending.length - 1
  // Keep session status fresh: subscribe to WS session_update so the cache
  // updates immediately when the agent finishes (status: running → idle).
  // Without this, useSessionDetail has no refetchInterval and the thinking
  // bubble would stay visible until something else invalidates the query.
  useEffect(() => {
    const client = wsManager.getClient(serverId)
    if (!client) return
    return client.on('session_update', (msg) => {
      if (msg.type !== 'session_update' || msg.session?.id !== sessionId) return
      // Merge, never replace: effort/permissionMode/model are REST-only and absent from
      // every frame. Merging also makes a field latch when a frame omits it, so a field
      // that must clear needs an explicit null from the server (threadbase-streamer#538).
      qc.setQueryData<Session>(['session', serverId, sessionId], (prev) =>
        prev ? { ...prev, ...msg.session } : msg.session,
      )
    })
  }, [serverId, sessionId, qc])

  // A session_update emitted while the app is backgrounded (socket
  // suspended) is lost forever — reconnect re-auths but never replays it.
  // Refetch on every reconnect so a missed status flip (e.g. running → idle
  // while backgrounded) doesn't strand the thinking bubble indefinitely.
  useEffect(() => {
    return wsManager.onStatusChange(serverId, (s) => {
      if (s === 'connected') {
        qc.invalidateQueries({ queryKey: ['session', serverId, sessionId] })
      }
    })
  }, [serverId, sessionId, qc])

  // PTY lines shown inside the thinking bubble while agent is running
  const { suggestion, chipSuggestion, dismiss: dismissSuggestion } = usePromptSuggestion(serverId, sessionId)
  const { lines: ptyLines, parseConfidence } = useTerminalStream(
    serverId,
    sessionId,
    false,
    provider,
    suggestion,
  )
  // Display-only: the bubble scrapes questions from `ptyLines` alone, so
  // model-authored text can never raise a card that sends keystrokes. The PTY
  // echoes the same reply behind a glyph, hence the substring dedupe; the cap
  // keeps a long reply from pushing the PTY tail out of the 60-line window.
  const mirroredLines = useMemo(
    () =>
      thinkingMessageLines
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !ptyLines.some((p) => p.includes(line)))
        .slice(-MIRRORED_LINE_CAP),
    [ptyLines, thinkingMessageLines],
  )

  useEffect(() => {
    // A resumed session's PTY replay lands immediately while REST history is
    // still in flight, so allMessages.length reads 0 the same way a genuinely
    // empty chat would. Wait for history to settle before trusting "0
    // messages" as a real chat_empty_pty_active signal — otherwise this fires
    // on the loading race, not on an actual parse problem, and forceRawTerminal
    // has no way back.
    if (isHistoryLoading) return
    const decision = preferRawTerminal({
      sessionView: 'chat',
      hasConversationId: true,
      conversationMessageCount: allMessages.length,
      ptyVisibleLineCount: ptyLines.length,
      parseConfidence,
    })
    if (decision.mode === 'terminal' && !decision.chatAuthoritative) {
      onPreferRawTerminal?.()
    }
  }, [isHistoryLoading, allMessages.length, ptyLines.length, parseConfidence, onPreferRawTerminal])

  // Show the thinking bubble only while the badge would say Working.
  // Mid-turn assistant messages (interim replies, sub-agent dispatches) land
  // while Claude is still working — gating on "last message isn't assistant"
  // hid the bubble for the rest of the turn. A gate holds `status: running`
  // with `hasOpenPrompt`, which presents as Needs you; raw status would leave
  // the scanner up beside that badge. The last-message gate stays only for
  // the optimistic-send window, where status lags behind the echo.
  const lastMessage = allMessages[allMessages.length - 1]
  const isAgentThinking =
    isWorkingTurn(session)
    || (awaitingTurn && pendingSends.length > 0 && lastMessage?.role !== 'assistant')

  useEffect(() => {
    if (!awaitingTurn) return
    if (session?.status === 'running') sawRunning.current = true
    else if (sawRunning.current) {
      sawRunning.current = false
      setAwaitingTurn(false) // eslint-disable-line react-hooks/set-state-in-effect
    }
  }, [awaitingTurn, session?.status])

  // 'hidden' → 'thinking' (agent running) → 'fading' (agent done) → 'hidden'
  const [thinkingState, setThinkingState] = useState<'hidden' | 'thinking' | 'fading'>('hidden')

  useEffect(() => {
    if (isAgentThinking) {
      setThinkingState('thinking') // eslint-disable-line react-hooks/set-state-in-effect
    } else if (thinkingState === 'thinking') {
      setThinkingState('fading') // eslint-disable-line react-hooks/set-state-in-effect
    }
  }, [isAgentThinking, thinkingState])

  useEffect(() => {
    latestTsRef.current = latestTimestamp(allMessages)
  }, [allMessages])

  const wasThinkingRef = useRef(false)
  useEffect(() => {
    if (wasThinkingRef.current && !isAgentThinking && !followingTailRef.current) {
      setNewResponseBelow(true) // eslint-disable-line react-hooks/set-state-in-effect
    }
    wasThinkingRef.current = isAgentThinking
  }, [isAgentThinking])

  const handleFadeOutComplete = useCallback(() => setThinkingState('hidden'), [])

  // Phase comes gated on `presentation.live` — never re-derive liveness here.
  const agentPhase = session ? deriveSessionPresentation(session).subStatus : null

  const { sendInput, sendKeys, sendRawKey, respondToQuestion, answerPermission, answerPrompt } = useSessionActions(serverId, sessionId)
  const {
    activeQuestion,
    answerPhase,
    answerBusy,
    clearQuestion,
    handleAnswerPermission,
    handleAnswerQuestion,
    handleAnswerPrompt,
    handleAnswerForm,
    answerFormVerdict,
    answerNeedsTerminal,
    handleAnswerPromptRow,
    answerErrorMessage,
    answerNoticeMessage,
  } = useQuestionAnswer({
    serverId,
    sessionId,
    respondToQuestion,
    answerPermission,
    answerPrompt,
    onSessionQuit: leaveToHome,
  })
  const { cancelQuestion, cancelErrorMessage, cancelNoticeMessage } =
    useQuestionCancel({ serverId, activeQuestion, clearQuestion, sendKeys, sendRawKey })
  const [scrapedCardShown, setScrapedCardShown] = useState(false)

  // A question arrives on the running → waiting_input edge, which is exactly the
  // edge that retires the thinking bubble. Mount on the question too, or a card
  // that lands a beat later has no host left to render in. Stay mounted briefly
  // after an answer too: unmounting a presented full-screen card while the next
  // one presents left iOS on a black, untouchable window.
  const holdQuestionHost = useHoldQuestionHost(activeQuestion)
  const showThinkingFooter = activeQuestion !== null || holdQuestionHost || thinkingState !== 'hidden'

  // A question is asynchronous state: it never moves the reader. When one is
  // waiting off-screen the jump control says so instead.
  const questionWaiting = activeQuestion !== null && showJumpToLatest
  const showNewResponseBadge = newResponseBelow && showJumpToLatest
  // A turn that ended on tool calls alone has no reply to count, but the turn
  // still ended, so the pill reads as one new response.
  const newReplyCount = Math.max(1, awayFromTs ? countAgentRepliesAfter(allMessages, awayFromTs) : 0)
  const jumpLabel = questionWaiting
    ? t('action.questionWaiting')
    : showNewResponseBadge ? t('action.newResponse', { count: newReplyCount }) : t('action.scrollToBottom')
  const showJumpPill = questionWaiting || showNewResponseBadge
  const jumpTone = questionWaiting ? theme.status.waiting : theme.text.accent


  // Await, then transition. The card stays exactly where it is until the server
  // has taken the answer, so a tap on a gate that has already closed clears the
  // card with a calm notice instead of leaving it up and tappable — the server
  // has just said the gate is not open, so a second tap cannot succeed either.
  //
  // Classified by code, never by status class. Only the three closed reasons
  // clear; anything else keeps the card so the user can try again. Two of those
  // three arrive with no `permission_cancelled` alongside them, which makes this
  // the only thing that takes the card down for them.

  const isConnected = () => wsManager.getClient(serverId)?.status() === 'connected'

  const jumpToLatest = useCallback(() => {
    listRef.current?.scrollToEnd({ animated: true })
    setShowJumpToLatest(false)
    setNewResponseBelow(false)
    setAwayFromTs(null)
  }, [])

  // Append the user's own message optimistically and fire the send. The
  // optimistic bubble shows what the user typed; the payload may also carry
  // attachment @refs. Composer text/attachments stay until this resolves —
  // a failed send must not wipe what the user typed.
  const send = async (payload: string, optimisticText: string) => {
    if (!isConnected()) {
      Alert.alert(t('connection.notConnectedTitle'), t('connection.notConnectedMessage'))
      throw new Error('not-connected')
    }
    markSessionUsed(sessionId)
    // Sending is a return to the conversation: re-arm the pin so the tail is
    // chased through the optimistic row's and the thinking bubble's layout.
    repin()
    jumpToLatest()
    const clientMessageId = optimisticText ? generateUUID() : undefined
    const optimisticId = clientMessageId ? newOptimisticId() : undefined
    if (optimisticId) {
      addPending(pendingKey, {
        id: optimisticId,
        text: optimisticText,
        payload: payload === optimisticText ? undefined : payload,
        clientMessageId,
      })
      if (turnInFlight) setQueuedSendIds((prev) => [...prev, optimisticId])
      sawRunning.current = false
      setAwaitingTurn(true)
    }
    try {
      const reply = await sendInput.mutateAsync(clientMessageId ? { input: payload, clientMessageId } : payload)
      if (optimisticId) {
        markSent(pendingKey, optimisticId, typeof reply?.promptCount === 'number' ? reply.promptCount : undefined)
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch (err) {
      if (optimisticId) removePending(pendingKey, [optimisticId])
      // A prompt is open and the server refused the text. The card is the
      // list footer, so jump back to it; the server's message shows inline via
      // sendError. No alert: a modal would take the focus this is trying to
      // hand to the card. The rethrow keeps the draft.
      if (isPromptPendingError(err instanceof Error ? err : null)) {
        jumpToLatest()
        throw err
      }
      Alert.alert(tTerminal('dialog.sendFailedTitle'), err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  // Enter only: the text is already in the agent's box, so resending it would
  // type it twice. The bubble stays pending until its echo lands.
  const sendKeysAsync = sendKeys.mutateAsync
  const retryNotSent = useCallback(async () => {
    if (!notSentId || retryBlocked || notSubmittedAt === undefined) return
    updatePending(pendingKey, notSentId, { retriedFor: notSubmittedAt, sentAt: Date.now(), unconfirmed: false })
    try {
      await sendKeysAsync('\r')
    } catch (err) {
      updatePending(pendingKey, notSentId, { retriedFor: undefined })
      Alert.alert(tTerminal('dialog.sendFailedTitle'), err instanceof Error ? err.message : String(err))
    }
  }, [notSentId, retryBlocked, notSubmittedAt, pendingKey, updatePending, sendKeysAsync, tTerminal])

  // A ref keeps `resendLost` stable, so renderItem does not change on every render.
  const sendRef = useRef(send)
  useEffect(() => {
    sendRef.current = send
  })
  // The transcript never got it, so the whole message is posted again.
  const resendLost = useCallback(
    async (id: string) => {
      const lost = usePendingSendsStore.getState().byKey[pendingKey]?.find((p) => p.id === id)
      if (!lost) return
      removePending(pendingKey, [id])
      try {
        await sendRef.current(lost.payload ?? lost.text, lost.text)
      } catch {
        // send() has already told the user why.
        addPending(pendingKey, lost)
      }
    },
    [pendingKey, removePending, addPending],
  )

  const {
    inputText,
    handleInputChange,
    handleSend,
    sending,
    slashBoardVisible,
    pendingArgCommand,
    setPendingArgCommand,
    handleSlashCommandSelect,
    handleSlashArgConfirm,
    attachments,
    isUploading,
    attachError,
    handleAttach,
    attachFiles,
    cancelUpload,
    removeAttachment,
    voice,
    micGranted,
    handleToggleMic,
    quote,
    setQuote,
  } = useComposerState({ serverId, sessionId, onSend: send })
  const fileMentions = useFileMentions({
    serverId,
    projectPath,
    additionalPaths,
    provider,
    sessionId,
    text: inputText,
    onChangeText: handleInputChange,
  })

  // The server closes the question's menu on its own (common, self-healing —
  // it also broadcasts question_cancelled, which dismisses the card), so that
  // case reads as a calm notice rather than a failure the user must act on.
  // A prompt-pending refusal while the ghost (`'pending'`) is still in flight
  // means the answer we just sent hasn't closed the gate on the server yet —
  // the server's message describes a wrong-answer/still-open case that isn't
  // true here, so show a local line instead. Every other phase, including
  // `'active'`, keeps the server's wording unchanged.
  const sendInputErrorMessage = sendInput.isError
    ? sendInput.error instanceof Error
      ? isPromptPendingError(sendInput.error) && answerPhase === 'pending'
        ? tTerminal('answer.sendPending')
        : sendInput.error.message
      : tTerminal('dialog.sendFailedGeneric')
    : null
  const sendErrorMessage = sendInputErrorMessage ?? answerErrorMessage ?? cancelErrorMessage
  const chatAbout = useChatAboutQuestion(serverId)
  const sendNoticeMessage = answerNoticeMessage ?? cancelNoticeMessage

  // The prompt_pending refusal is server-side and applies to `{ input }` only;
  // `{ keys }` is deliberately not arbitrated there, because Escape and arrow
  // keys are how a picker is dismissed. When the card is gone (closed itself,
  // or the user dismissed it) but the server still refuses text, this is the
  // only way left to get a key to the PTY from the phone (#947/#948). Mirrors
  // TerminalView's sendEscapeAction — this tab hits the same refusal.
  const sendEscapeAction =
    sendInput.isError && isPromptPendingError(sendInput.error) && answerPhase !== 'pending'
      ? { label: tTerminal('answer.sendEscape'), onPress: () => sendKeys.mutate('\x1b') }
      : null

  // The server marks the terminal unavailable after a partly answered form, so
  // the only way to finish it is the terminal tab.
  const sendNoticeAction =
    answerNeedsTerminal && onPreferRawTerminal
      ? { label: tTerminal('answer.openTerminal'), onPress: onPreferRawTerminal }
      : null

  // One definition of "following the latest" for the screen: it drives the
  // jump-to-latest FAB and the keyboard's follow decision below.
  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent
    noteScrollOffset(contentOffset.y)
    const atEnd =
      contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_TAIL_THRESHOLD_PX
    followingTailRef.current = atEnd
    setShowJumpToLatest(!atEnd)
    if (atEnd) {
      setNewResponseBelow(false)
      setAwayFromTs(null)
    } else {
      setAwayFromTs((prev) => prev ?? latestTsRef.current)
    }
  }, [noteScrollOffset])

  // Taken when the keyboard starts moving, not when it settles: the lift shrinks
  // the viewport as it animates, so by then the tail has left the screen and a
  // follower would read as someone who had scrolled away.
  const snapshotFollowing = useCallback(() => {
    wasFollowingTailRef.current = followingTailRef.current
  }, [])
  const followIfWasAtTail = useCallback(() => {
    if (wasFollowingTailRef.current) jumpToLatest()
  }, [jumpToLatest])

  // A question card renders as the list's ListFooterComponent, and flash-list's
  // autoscroll cannot see it: `getChildContainerDimensions()` excludes header and
  // footer (RecyclerViewManager.ts:160), so the card counts towards neither the
  // content length `checkBounds` measures nor the `contentHeight` that re-runs
  // that check (useBoundDetection.ts). Nothing scrolls, and a card landing while
  // the keyboard is up opens with its lower options behind the composer, out of
  // reach — the transcript will not scroll far enough to expose them.
  //
  // Same snapshot idiom as the keyboard above, on a different event: the verdict
  // comes from `followingTailRef` as it stood *before* the card arrived. Measuring
  // after is useless — one option label is a whole command line, so appending the
  // card instantly puts the tail hundreds of px away and any distance rule
  // declines. Re-pinning rather than firing one `scrollToEnd` is what lands on the
  // true bottom: the card lays out over several frames.
  const hadQuestionRef = useRef(false)

  // The thinking bubble is a footer too, so flash-list's autoscroll never sees
  // it either. While the transcript is shorter than the viewport nothing
  // overflows, so nothing scrolls, and the bubble's lower edge — where the
  // scanner sits — lands behind the composer. It also grows as PTY lines
  // stream in. Follow it only while the reader is at the tail.
  // A layout-driven scroll event can report a gap past FOLLOW_TAIL_THRESHOLD_PX
  // while the footer is still growing, clearing followingTailRef for a reader
  // who never touched the list. The pin is only released by a drag, so it is
  // the reliable "reader has not left the tail" signal.
  const followWorkingBubble = useCallback(() => {
    const follow = () => {
      if (followingTailRef.current) listRef.current?.scrollToEnd({ animated: false })
      else stickToEnd()
    }
    follow()
    // The footer's height reaches the native scroll view a frame after onLayout,
    // so a single scrollToEnd lands short and leaves the card under the composer.
    requestAnimationFrame(follow)
  }, [stickToEnd])
  useEffect(() => {
    const hasQuestion = activeQuestion !== null || scrapedCardShown
    const arrived = hasQuestion && !hadQuestionRef.current
    hadQuestionRef.current = hasQuestion
    if (arrived && followingTailRef.current) repin()
  }, [activeQuestion, scrapedCardShown, repin])

  // The keyboard changes layout; it never decides scroll position. Only a reader
  // who was already at the tail is carried along, and only when the keyboard is
  // opening. Both hops land on the JS thread in the order they were queued, so
  // the snapshot still precedes anything the animation causes. New-message
  // scrolling stays with FlashList's maintainVisibleContentPosition (CHAT_ANCHOR).
  useKeyboardHandler({
    onStart: () => {
      'worklet'
      runOnJS(snapshotFollowing)()
    },
    onEnd: (e) => {
      'worklet'
      if (e.height > 0) runOnJS(followIfWasAtTail)()
    },
  }, [snapshotFollowing, followIfWasAtTail])

  // Memoized: FlashList's ViewHolder memo compares renderItem by identity, so
  // an inline closure re-rendered every mounted row on every parent render —
  // and this view re-renders on each PTY chunk while the agent is working.
  // Keyed on the tail id rather than the index so a new message moves `isLast`
  // without the closure depending on the array itself.
  const lastMessageId = lastMessage?.id
  const renderItem = useCallback(
    ({ item }: { item: Message }) => {
      const row = (
        <RenderErrorBoundary
          tag="message_item"
          rawFallback={userMessageText(item) || item.role}
        >
          <MessageItem message={item} isLast={item.id === lastMessageId} queued={queuedIds.has(item.id)} />
        </RenderErrorBoundary>
      )
      const notSent = item.id === notSentId
      return (
        <>
          {forkSeam && item.messageIndex === forkSeam.beforeMessageIndex ? (
            <InheritedHistoryDivider seam={forkSeam} />
          ) : null}
          {notSent || unconfirmedIds.has(item.id) ? (
            // Keyed: the list recycles rows, and an open sheet must not move with one.
            <NotDelivered
              key={item.id}
              disabled={notSent && retryBlocked}
              onResend={() => void (notSent ? retryNotSent() : resendLost(item.id))}
            >
              {row}
            </NotDelivered>
          ) : (
            row
          )}
        </>
      )
    },
    [forkSeam, lastMessageId, queuedIds, notSentId, retryNotSent, retryBlocked, resendLost, unconfirmedIds],
  )

  return (
    <Reanimated.View style={[styles.container, keyboardInset]}>
      {/* The FAB is absolute: this wrapper ends where the composer starts, so it
          rides the keyboard lift instead of sitting behind the keyboard. */}
      <MessageQuoteContext.Provider value={setQuote}>
      <View style={styles.transcript}>
      <FlashList
        ref={listRef}
        testID="live-conversation-list"
        {...MESSAGE_LIST_PROPS}
        data={allMessages}
        renderItem={renderItem}
        maintainVisibleContentPosition={CHAT_ANCHOR}
        // The question card is the list footer. With RN's default ('never') the
        // first tap on it while the keyboard is up only dismisses the keyboard.
        // 'handled' lets controls act at once; a tap on empty space still dismisses.
        keyboardShouldPersistTaps="handled"
        onScroll={handleScroll}
        onLoad={stickToEnd}
        onContentSizeChange={stickToEnd}
        onScrollBeginDrag={releasePin}
        onStartReached={onStartReached}
        ListHeaderComponent={
          <>
            {inheritedHistory?.kind === 'unavailable' ? (
              <InheritedHistoryDivider seam={inheritedHistory} />
            ) : null}
            <HistoryLoadBoundary hasOlder={Boolean(hasNextPage)} isFetching={isFetchingNextPage} />
          </>
        }
        ListEmptyComponent={
          // A freshly-started / waiting_input session has no JSONL yet, so there
          // are no conversation messages (REST) and no conversation_event (WS).
          // The PTY is still streaming live output, though — surface it so the
          // chat isn't blank until the first message lands, then bubbles take over.
          <LivePtyPlaceholder lines={ptyLines} theme={theme} />
        }
        ListFooterComponent={showThinkingFooter ? (
          <ThinkingBubble
            lines={ptyLines}
            mirroredLines={mirroredLines}
            fadingOut={thinkingState === 'fading'}
            onFadeOutComplete={handleFadeOutComplete}
            onSendKeys={(keys) => sendKeys.mutate(keys)}
            activeQuestion={activeQuestion}
            subStatus={agentPhase}
            onAnswer={handleAnswerQuestion}
            onChatAbout={chatAbout.onChatAbout}
            onAnswerPermission={handleAnswerPermission}
            onAnswerPrompt={handleAnswerPrompt}
            onAnswerForm={handleAnswerForm}
            formVerdict={answerFormVerdict}
            onAnswerPromptRow={handleAnswerPromptRow}
            answerPhase={answerPhase}
            answerBusy={answerBusy}
            onCancelQuestion={cancelQuestion}
            onScrapedCardChange={setScrapedCardShown}
            onSessionQuit={leaveToHome}
            onWorkingLayout={followWorkingBubble}
          />
        ) : null}
      />
      {showJumpToLatest ? (
        <TouchableOpacity
          style={[
            styles.jumpToLatest,
            showJumpPill && styles.jumpToLatestPill,
            showJumpPill && { borderColor: `${jumpTone}8c`, shadowColor: jumpTone },
          ]}
          onPress={jumpToLatest}
          accessibilityLabel={jumpLabel}
          accessibilityRole="button"
          testID={questionWaiting ? 'chat-question-waiting' : 'chat-jump-to-latest'}
        >
          {questionWaiting ? (
            <Question size={18} color={jumpTone} weight="bold" />
          ) : (
            <CaretDown size={18} color={showJumpPill ? jumpTone : theme.text.primary} weight="bold" />
          )}
          {showJumpPill ? (
            <Text
              style={[styles.jumpToLatestLabel, { color: jumpTone }]}
              testID={showNewResponseBadge ? 'chat-new-response-badge' : undefined}
            >
              {jumpLabel}
            </Text>
          ) : null}
        </TouchableOpacity>
      ) : null}
      </View>
      </MessageQuoteContext.Provider>
      <ChatComposer
        value={inputText}
        onChangeText={handleInputChange}
        onSend={() => {
          chatAbout.clear()
          handleSend(fileMentions.skillPayload)
        }}
        placeholder={chatAbout.placeholder}
        focusRequest={chatAbout.focusRequest}
        // Send only, and only while the card is answerable. A pending ghost
        // blocks nothing, so an answer the server never confirms cannot strand
        // the composer — which is what makes the five exits from `active` a
        // safety net rather than the only thing standing between the user and
        // a locked app. A scraped card has no phase but is just as open: the
        // terminal scrape takes over from a server card dropped on a status flip.
        sendDisabled={answerPhase === 'active' || scrapedCardShown}
        sending={sending}
        onAttach={handleAttach}
        onPasteFiles={attachFiles}
        onCancelUpload={cancelUpload}
        attachments={attachments}
        onRemoveAttachment={removeAttachment}
        quote={quote}
        onClearQuote={() => setQuote(null)}
        isUploading={isUploading}
        attachError={attachError}
        sendError={sendErrorMessage}
        sendErrorAction={sendEscapeAction}
        sendNotice={sendNoticeMessage}
        sendNoticeAction={sendNoticeAction}
        disabled={disabled}
        voice={voice}
        micGranted={micGranted}
        onToggleMic={handleToggleMic}
        promptSuggestion={chipSuggestion}
        onSendSuggestion={(text) => {
          dismissSuggestion()
          chatAbout.clear()
          handleSend(text)
        }}
        onFillSuggestion={(text) => {
          dismissSuggestion()
          handleInputChange(text)
        }}
        accessory={composerAccessory}
        mention={fileMentions.mention}
        selection={fileMentions.selection}
        onSelectionChange={fileMentions.onSelectionChange}
        slash={fileMentions.slash}
        skill={fileMentions.skill}
        peerMarks={fileMentions.peerMarks}
        onClearSkill={fileMentions.clearSkill}
      />

      <SlashCommandBoard
        visible={slashBoardVisible}
        query={inputText.startsWith('/') ? inputText.slice(1) : ''}
        onSelect={handleSlashCommandSelect}
        onDismiss={() => handleInputChange('')}
      />

      <SlashCommandArgModal
        command={pendingArgCommand}
        onConfirm={handleSlashArgConfirm}
        onDismiss={() => setPendingArgCommand(null)}
      />


    </Reanimated.View>
  )
}

// Live PTY output shown while a session has no conversation messages yet
// (fresh / waiting_input session, JSONL not written). Renders nothing until
// the PTY produces output, then yields to message bubbles once any land.
function LivePtyPlaceholder({ lines, theme }: { lines: string[]; theme: Theme }) {
  const visibleLines = lines
    .slice(-200)
    .map((l) => stripBoxDrawing(stripAnsi(l)))
    .filter((l) => l.length > 0)
  if (visibleLines.length === 0) return null
  const styles = makeStyles(theme)
  return (
    <FlashList
      data={visibleLines}
      keyExtractor={(item, index) => `${index}:${item.slice(0, 24)}`}
      renderItem={({ item }) => (
        <Text style={styles.ptyLine} numberOfLines={1}>
          {item}
        </Text>
      )}
      style={styles.ptyContainer}
      contentContainerStyle={styles.ptyContent}
    />
  )
}

/** A send the agent does not have: a mark beside the bubble that offers Resend. */
function NotDelivered({
  children,
  onResend,
  disabled,
}: {
  children: React.ReactNode
  onResend: () => void
  disabled: boolean
}) {
  const theme = useTheme()
  const { t } = useTranslation(['conversation', 'common'])
  const styles = makeStyles(theme)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <View style={styles.undeliveredRow}>
      <View style={styles.undeliveredMessage}>{children}</View>
      <TouchableOpacity
        testID="pending-send-not-delivered"
        style={[styles.notDeliveredMark, disabled && styles.markDisabled]}
        onPress={() => setOpen(true)}
        disabled={disabled}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={t('message.notDelivered')}
        accessibilityState={{ disabled }}
      >
        <WarningCircle size={22} color={theme.text.danger} weight="fill" />
      </TouchableOpacity>
      <Modal visible={open} transparent animationType="slide" onRequestClose={close}>
        <Pressable style={styles.sheetBackdrop} onPress={close} />
        <View style={styles.sheet}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{t('message.notDelivered')}</Text>
            <Pressable onPress={close} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('common:button.cancel')}>
              <X size={18} color={theme.text.secondary} weight="bold" />
            </Pressable>
          </View>
          <Pressable
            testID="pending-send-resend"
            style={styles.sheetRow}
            accessibilityRole="button"
            onPress={() => {
              close()
              onResend()
            }}
          >
            <Text style={styles.sheetRowText}>{t('message.resend')}</Text>
            <ArrowClockwise size={18} color={theme.text.primary} weight="bold" />
          </Pressable>
        </View>
      </Modal>
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.bg.primary },
    ptyContainer: { flex: 1, paddingHorizontal: 12 },
    ptyContent: { paddingVertical: 12 },
    ptyLine: {
      fontFamily: 'monospace',
      fontSize: 11,
      color: theme.text.secondary,
      lineHeight: 16,
    },
    transcript: { flex: 1 },
    undeliveredRow: { flexDirection: 'row', alignItems: 'center' },
    undeliveredMessage: { flex: 1 },
    notDeliveredMark: { marginEnd: spacing.sm },
    markDisabled: { opacity: 0.4 },
    sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
    sheet: {
      ...webSheetWidth,
      backgroundColor: theme.bg.secondary,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      padding: spacing.md,
      paddingBottom: spacing.xl,
      gap: spacing.md,
    },
    sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    sheetTitle: { flex: 1, color: theme.text.primary, fontSize: font.base, fontWeight: '600' },
    sheetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: spacing.md,
      borderRadius: radius.md,
      backgroundColor: theme.bg.primary,
    },
    sheetRowText: { color: theme.text.primary, fontSize: font.base },
    jumpToLatest: {
      position: 'absolute',
      end: spacing.md,
      bottom: spacing.md,
      minWidth: 40,
      height: 40,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.bg.card,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.25,
      shadowRadius: 4,
      elevation: 4,
    },
    jumpToLatestPill: {
      height: 36,
      paddingStart: 12,
      paddingEnd: 14,
      gap: 8,
      backgroundColor: theme.bg.secondary,
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.35,
      shadowRadius: 10,
    },
    jumpToLatestLabel: { fontSize: 13, fontWeight: '600' },
  })
}
