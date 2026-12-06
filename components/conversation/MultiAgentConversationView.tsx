import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import Reanimated from 'react-native-reanimated'
import { FlashList } from '@shopify/flash-list'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { PaperPlaneRight } from 'phosphor-react-native'
import { useConversation } from '@/hooks/useConversations'
import { useSessionActions } from '@/hooks/useSessionActions'
import { useQuestionAnswer } from '@/hooks/useQuestionAnswer'
import { useKeyboardInset } from '@/hooks/useKeyboardInset'
import { CHAT_ANCHOR, VIRTUALIZED_LIST_PROPS, useVirtualizedMessageList } from '@/hooks/useVirtualizedMessageList'
import { MessageItem } from '@/components/conversation/MessageItem'
import { HistoryLoadBoundary } from '@/components/conversation/HistoryLoadBoundary'
import { QuestionCard } from '@/components/terminal/QuestionCard'
import { createApiForServer, NetworkError } from '@/services/api-client'
import { wsManager } from '@/services/ws-client'
import { SESSION_HISTORY_MAX_BYTES } from '@/constants/sessionHistory'
import { useTheme } from '@/contexts/ThemeContext'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import type { Message } from '@/types/api'

interface Props {
  serverId: string
  sessionId: string
}

type Row =
  | { kind: 'message'; id: string; message: Message }
  | { kind: 'failure'; id: string; reason: string }

type SendError = 'busy' | 'historyFull' | 'failed'

const DEFAULT_RETRY_AFTER_MS = 1000

function textMessage(id: string, role: Message['role'], text: string): Message {
  return { id, role, content: [{ type: 'text', text }], timestamp: new Date().toISOString() }
}

function messageText(message: Message): string {
  return message.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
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

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useConversation(serverId, sessionId, {
    maxBytes: SESSION_HISTORY_MAX_BYTES,
  })
  const { onStartReached } = useVirtualizedMessageList({
    older: { hasMore: Boolean(hasNextPage), isFetching: isFetchingNextPage, fetch: fetchNextPage },
  })
  const [live, setLive] = useState<Row[]>([])

  const refetchHistory = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['conversation', serverId, sessionId] })
  }, [qc, serverId, sessionId])

  // There is no PTY, so useTerminalStream never subscribes; without this, a late
  // join never gets the open sign-off gate replayed and the card stays hidden.
  useEffect(() => {
    wsManager.acquireSession(serverId, sessionId)
    return () => wsManager.releaseSession(serverId, sessionId)
  }, [serverId, sessionId])

  useEffect(() => {
    const client = wsManager.getClient(serverId)
    if (!client) return
    const unsubOutput = client.on('agent_output', (msg) => {
      // Worker drafts and reviewer notes are internal; only the done answer is the reply.
      if (msg.type !== 'agent_output' || msg.sessionId !== sessionId || msg.stage !== 'done') return
      setLive((prev) => [
        ...prev,
        { kind: 'message', id: `live-${msg.turnId}`, message: textMessage(`live-${msg.turnId}`, 'assistant', msg.content) },
      ])
      refetchHistory()
    })
    const unsubFailure = client.on('turn_failure', (msg) => {
      if (msg.type !== 'turn_failure' || msg.sessionId !== sessionId) return
      setLive((prev) => [...prev, { kind: 'failure', id: `failure-${msg.turnId}`, reason: msg.reason }])
      refetchHistory()
    })
    return () => {
      unsubOutput()
      unsubFailure()
    }
  }, [serverId, sessionId, refetchHistory])

  const rows = useMemo<Row[]>(() => {
    const history = [...(data?.messages ?? [])].sort(
      (a, b) => (a.messageIndex ?? Number.MAX_SAFE_INTEGER) - (b.messageIndex ?? Number.MAX_SAFE_INTEGER),
    )
    // ponytail: dedupe by role+text, so a repeated identical prompt hides its echo until the refetch lands.
    const seen = new Set(history.map((m) => `${m.role}:${messageText(m)}`))
    const pending = live.filter((r) => r.kind === 'failure' || !seen.has(`${r.message.role}:${messageText(r.message)}`))
    return [...history.map((m): Row => ({ kind: 'message', id: m.id, message: m })), ...pending]
  }, [data?.messages, live])

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<SendError | null>(null)

  const send = useCallback(async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    setSendError(null)
    const api = createApiForServer(serverId)
    const post = () => api.post(`/api/sessions/${sessionId}/input`, { text })
    try {
      try {
        await post()
      } catch (err) {
        if (!(err instanceof NetworkError && err.code === 'SESSION_BUSY')) throw err
        await new Promise((resolve) => setTimeout(resolve, err.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS))
        await post()
      }
      setDraft('')
      const id = `sent-${Date.now()}`
      setLive((prev) => [...prev, { kind: 'message', id, message: textMessage(id, 'user', text) }])
      refetchHistory()
    } catch (err) {
      const code = err instanceof NetworkError ? err.code : undefined
      setSendError(code === 'SESSION_BUSY' ? 'busy' : code === 'SESSION_HISTORY_FULL' ? 'historyFull' : 'failed')
    } finally {
      setSending(false)
    }
  }, [draft, sending, serverId, sessionId, refetchHistory])

  const { respondToQuestion, answerPermission, answerPrompt } = useSessionActions(serverId, sessionId)
  const { activeQuestion, answerBusy, handleAnswerPermission, handleAnswerQuestion, answerErrorMessage } =
    useQuestionAnswer({ serverId, sessionId, respondToQuestion, answerPermission, answerPrompt, ignorePromptContract: true })

  const selectOption = useCallback(
    (questionIndex: number, optionIndex: number) => {
      if (!activeQuestion) return
      if (activeQuestion.source === 'permission') {
        void handleAnswerPermission(optionIndex)
        return
      }
      if (!activeQuestion.toolUseId) return
      const q = activeQuestion.questions[questionIndex]
      void handleAnswerQuestion(activeQuestion.toolUseId, { [q.question]: q.options[optionIndex].label })
    },
    [activeQuestion, handleAnswerPermission, handleAnswerQuestion],
  )

  const renderItem = useCallback(
    ({ item }: { item: Row }) =>
      item.kind === 'failure' ? (
        <View style={styles.failure} testID="multi-agent-turn-failure">
          <Text style={styles.failureTitle}>{t('multiAgent.turnFailed')}</Text>
          <Text style={styles.failureReason}>{item.reason}</Text>
        </View>
      ) : (
        <MessageItem message={item.message} isLast={false} />
      ),
    [styles, t],
  )

  const errorText = sendError ? sendErrorText(sendError, t) : (answerErrorMessage ?? null)

  return (
    <Reanimated.View style={[styles.container, keyboardInset]} testID="multi-agent-conversation">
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
        ListFooterComponent={
          activeQuestion ? <QuestionCard block={activeQuestion} onSelect={selectOption} busy={answerBusy} /> : null
        }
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
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder={t('multiAgent.placeholder')}
          placeholderTextColor={theme.text.secondary}
          multiline
          testID="multi-agent-input"
        />
        <TouchableOpacity
          onPress={() => void send()}
          disabled={sending || !draft.trim()}
          accessibilityRole="button"
          accessibilityLabel={t('multiAgent.send')}
          style={[styles.sendButton, (sending || !draft.trim()) && styles.sendDisabled]}
          testID="multi-agent-send"
        >
          <PaperPlaneRight size={20} color={theme.text.onAccent} weight="fill" />
        </TouchableOpacity>
      </View>
    </Reanimated.View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: theme.bg.primary },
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
    errorRow: { paddingHorizontal: spacing.md, paddingTop: spacing.sm, gap: spacing.xs },
    errorText: { color: theme.text.danger, fontSize: font.sm },
    errorAction: { color: theme.text.accent, fontSize: font.sm, fontWeight: '600' },
    composer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: spacing.sm,
      padding: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.border,
    },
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
