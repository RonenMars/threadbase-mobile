import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { NetworkError, isPermissionAnswerRejectedError, isPermissionGateClosedError, isPromptClosedError, isPromptFormNotReadyError, isPromptPartlyAnsweredError, isPromptStaleError, isQuestionClosedError } from '@/services/api-client'
import { generateUUID } from '@/services/device-id'
import { useActiveQuestion } from '@/hooks/useActiveQuestion'
import type { useSessionActions } from '@/hooks/useSessionActions'
import type { QuestionAnswers } from '@/types/api'
import type { FormVerdict } from '@/components/terminal/QuestionFormCarousel'
import type { FormResponse } from '@/utils/questionForm'
import { isCodexTrustQuitOption } from '@/utils/parseQuestionBlock'
import { NoteUnsupportedError, permissionAnswerKeys } from '@/utils/permissionAnswerKeys'

type SessionActions = ReturnType<typeof useSessionActions>

interface Params {
  serverId: string
  sessionId: string
  /**
   * Taken as arguments rather than by calling useSessionActions() here, and the
   * distinction is load-bearing rather than stylistic. Both views already hold
   * their own instance for sendInput/sendKeys; a second one created in here
   * would carry its own mutation state, so `answerBusy` would read `isPending`
   * off the instance the answer did NOT go through. The rows would unlock while
   * the request was still out, or stay locked after it landed — and neither
   * looks wrong on screen, which is the failure shape this whole feature keeps
   * producing.
   */
  respondToQuestion: SessionActions['respondToQuestion']
  answerPermission: SessionActions['answerPermission']
  answerPrompt: SessionActions['answerPrompt']
  /** Codex directory-trust "No, quit" kills the PTY — leave the empty idle screen. */
  onSessionQuit?: () => void
  /** See useActiveQuestion. */
  ignorePromptContract?: boolean
}

/**
 * The answer half of a live session's question card: which card is up, what
 * phase it is in, and what a tap does to it.
 *
 * This lived as a byte-identical copy in both live views, which is a defect
 * this pair has already shipped once (#803 fixed the permission handler in
 * ThinkingBubble and left TerminalOutput stale, with nothing catching it until
 * #807). One copy also means the end-to-end seam test covers both views by
 * construction rather than by 120 lines of duplicated mock scaffolding.
 */
export function useQuestionAnswer({ serverId, sessionId, respondToQuestion, answerPermission, answerPrompt, onSessionQuit, ignorePromptContract }: Params) {
  const { t } = useTranslation('terminal')
  const {
    question: activeQuestion,
    clear: clearQuestion,
    resetAndUnsuppress,
    requestReplay,
    markPending,
    phase: answerPhase,
    questionKey,
  } = useActiveQuestion(serverId, sessionId, ignorePromptContract)

  // The gate's identity is captured here, at tap time, and handed back to
  // markPending so the confirmation binds to the gate it was given for. The
  // POST is not instant — the server re-scrapes the screen before accepting —
  // so a second gate can arrive while this is in flight, and confirming
  // "whatever is active now" would ghost one the user never answered.
  //
  // The key, not the block: a repaint that only moves the cursor replaces the
  // block while the gate stays the same one, and rejecting that confirmation
  // strands the card in `active` with send disabled.
  const handleAnswerPermission = useCallback(async (optionIndex: number, text?: string) => {
    const answered = activeQuestion
    const answeredKey = questionKey
    if (!answered) return
    try {
      await answerPermission.mutateAsync({
        contentKey: answered.permissionContentKey,
        gateId: answered.permissionGateId,
        optionIndex,
        keys: permissionAnswerKeys(answered, optionIndex),
        text,
      })
      markPending(answeredKey)
      if (isCodexTrustQuitOption(answered, optionIndex)) onSessionQuit?.()
    } catch (err) {
      const error = err instanceof Error ? err : null
      if (isPermissionGateClosedError(error)) {
        clearQuestion()
      } else if (isPermissionAnswerRejectedError(error)) {
        // The card is a stale copy of a gate the server still holds open and will
        // not rebroadcast, and a re-tap would send the same identity and be
        // refused again. Drop it and ask for the live gate, which also brings
        // unknown_option's options back fresh. Unsuppressed, never clear(): on
        // unknown_option the replay is this same gate, and a dismissedKey equal
        // to its key would swallow it. The terminal_replay the same subscribe
        // sends is dropped by useTerminalStream once history has been fed.
        resetAndUnsuppress()
        requestReplay()
      }
    }
  }, [activeQuestion, answerPermission, clearQuestion, markPending, onSessionQuit, questionKey, requestReplay, resetAndUnsuppress])

  // Resolves true once the server wrote the answer, so a caller can act on it
  // landing ("Chat about this" focuses the composer); a failure resolves false.
  const handleAnswerQuestion = useCallback(async (toolUseId: string, answers: QuestionAnswers): Promise<boolean> => {
    const answeredKey = questionKey
    if (!activeQuestion) return false
    try {
      await respondToQuestion.mutateAsync({ toolUseId, answers })
      markPending(answeredKey)
      return true
    } catch (err) {
      if (isQuestionClosedError(err instanceof Error ? err : null)) clearQuestion()
      return false
    }
  }, [activeQuestion, clearQuestion, markPending, questionKey, respondToQuestion])

  // Provider-neutral card. Everything the answer needs is on the block the
  // server built — ids, revision — so a card the mapper marked unsupported has
  // no optionId to send and this returns without touching the network.
  const handleAnswerPrompt = useCallback(async (optionIndex: number) => {
    const answered = activeQuestion
    const answeredKey = questionKey
    if (!answered || answered.source !== 'prompt') return
    const question = answered.questions[0]
    const option = question?.options[optionIndex]
    if (
      answered.promptId === undefined ||
      answered.promptRevision === undefined ||
      question?.questionId === undefined ||
      option?.optionId === undefined
    ) return
    try {
      await answerPrompt.mutateAsync({
        promptId: answered.promptId,
        revision: answered.promptRevision,
        questionId: question.questionId,
        optionId: option.optionId,
        idempotencyKey: generateUUID(),
      })
      markPending(answeredKey)
    } catch (err) {
      if (isPromptClosedError(err instanceof Error ? err : null)) clearQuestion()
    }
  }, [activeQuestion, answerPrompt, clearQuestion, markPending, questionKey])

  // One request carries every answer. The key is minted per tap, so a manual
  // "Try again" after form_not_ready is a new attempt, while the two network
  // retries inside the mutation replay this one. Never retried here: both
  // form verdicts are decisions for the user, not for the client.
  const handleAnswerForm = useCallback(async (responses: FormResponse[]) => {
    const answered = activeQuestion
    const answeredKey = questionKey
    if (!answered?.form || answered.promptId === undefined || answered.promptRevision === undefined) return
    try {
      await answerPrompt.mutateAsync({
        promptId: answered.promptId,
        revision: answered.promptRevision,
        responses,
        idempotencyKey: generateUUID(),
      })
      markPending(answeredKey)
    } catch (err) {
      if (isPromptClosedError(err instanceof Error ? err : null)) clearQuestion()
    }
  }, [activeQuestion, answerPrompt, clearQuestion, markPending, questionKey])

  // "Type something." and "Chat about this" on a prompt card. Resolves true once
  // the server took the answer, like handleAnswerQuestion, so "Chat about this"
  // can focus the composer only when it landed.
  const handleAnswerPromptRow = useCallback(async (row: { text: string } | { chatAbout: true }): Promise<boolean> => {
    const answered = activeQuestion
    const answeredKey = questionKey
    if (!answered || answered.source !== 'prompt') return false
    const question = answered.questions[0]
    if (
      answered.promptId === undefined ||
      answered.promptRevision === undefined ||
      question?.questionId === undefined ||
      !question.allowOther
    ) return false
    try {
      await answerPrompt.mutateAsync({
        promptId: answered.promptId,
        revision: answered.promptRevision,
        responses: [{ questionId: question.questionId, ...row }],
        idempotencyKey: generateUUID(),
      })
      markPending(answeredKey)
      return true
    } catch (err) {
      if (isPromptClosedError(err instanceof Error ? err : null)) clearQuestion()
      return false
    }
  }, [activeQuestion, answerPrompt, clearQuestion, markPending, questionKey])

  const isQuestionGoneError = isQuestionClosedError(respondToQuestion.error)
  // Same split for the gate route, and the same reason: a gate the server says
  // is closed is not a failure the user must act on, it is the prompt going
  // away. The two rejected codes swap in the live gate instead (see
  // handleAnswerPermission); anything else is a real error and keeps the card up.
  const isGateClosedError = isPermissionGateClosedError(answerPermission.error)
  // gate_mismatch / unknown_option: the gate is still open, but the 409 carries
  // only a reason, so the error's own message would read "Server returned 409".
  const isGateRejectedError = !isGateClosedError && isPermissionAnswerRejectedError(answerPermission.error)
  // The prompt route adds a third verdict: stale. The prompt is still open and
  // the newer revision has already replaced the card, so it is a notice to look
  // again, not a failure and not a close.
  const isPromptClosed = isPromptClosedError(answerPrompt.error)
  const isPromptStale = isPromptStaleError(answerPrompt.error)
  // Read off the persisted mutation error, not the card: the server marks the
  // terminal unavailable after partly_answered, and an unavailable prompt event
  // removes the card, which would take a card-held notice with it.
  const isFormNotReady = isPromptFormNotReadyError(answerPrompt.error)
  const isFormPartlyAnswered = isPromptPartlyAnsweredError(answerPrompt.error)
  const answerFormVerdict: FormVerdict | null = isFormPartlyAnswered ? 'partly_answered' : isFormNotReady ? 'form_not_ready' : null
  const answerFailure = respondToQuestion.isError && !isQuestionGoneError
    ? respondToQuestion.error
    : answerPermission.isError && !isGateClosedError
      ? answerPermission.error
      : answerPrompt.isError && !isPromptClosed && !isPromptStale && !answerFormVerdict
        ? answerPrompt.error
        : null
  // The free-text refusals carry a reason and no message, like the gate ones.
  const freeTextRefusal = answerFailure === respondToQuestion.error && answerFailure instanceof NetworkError
    ? answerFailure.code
    : undefined
  const answerErrorMessage = answerFailure
    ? answerFailure === answerPermission.error && isGateRejectedError
      ? t('answer.promptChanged')
      : freeTextRefusal === 'invalid_text'
        ? t('answer.invalidText')
        : freeTextRefusal === 'text_field_timeout'
          ? t('answer.textFieldTimeout')
          : answerFailure instanceof NoteUnsupportedError
            ? t('answer.noteUnsupported')
          : answerFailure instanceof Error
        ? answerFailure.message
        : t('answer.failed')
    : null
  const answerNoticeMessage =
    (respondToQuestion.isError && isQuestionGoneError) || isGateClosedError || isPromptClosed
      ? t('answer.questionClosed')
      : isPromptStale
        ? t('answer.promptChanged')
        : isFormPartlyAnswered
          ? t('answer.formPartlyAnswered')
          : null

  return {
    activeQuestion,
    answerPhase,
    answerBusy: answerPermission.isPending || respondToQuestion.isPending || answerPrompt.isPending,
    clearQuestion,
    handleAnswerPermission,
    handleAnswerQuestion,
    handleAnswerPrompt,
    handleAnswerForm,
    answerFormVerdict,
    answerNeedsTerminal: isFormPartlyAnswered,
    handleAnswerPromptRow,
    answerErrorMessage,
    answerNoticeMessage,
  }
}
